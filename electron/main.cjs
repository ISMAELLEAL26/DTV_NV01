const { app, BrowserWindow, ipcMain, Menu } = require('electron');
const { autoUpdater } = require('electron-updater');
const path = require('node:path');

const isDev = !app.isPackaged;
let mainWindow = null;
let printWindow = null;
let lastLoadedPayload = null;
let printQueue = Promise.resolve();
let updateDownloaded = false;

function sendUpdateStatus(status, details = {}) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send('app-update-status', { status, ...details });
}

function configureAutoUpdater() {
  if (isDev || process.platform !== 'win32') return;

  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('checking-for-update', () => sendUpdateStatus('checking'));
  autoUpdater.on('update-available', (info) => sendUpdateStatus('available', { version: info.version }));
  autoUpdater.on('download-progress', (progress) =>
    sendUpdateStatus('downloading', { percent: Math.round(progress.percent) })
  );
  autoUpdater.on('update-downloaded', (info) => {
    updateDownloaded = true;
    sendUpdateStatus('downloaded', { version: info.version });
  });

  setTimeout(() => {
    autoUpdater.checkForUpdates().catch(() => undefined);
  }, 3000);
}

function getAssetPath(fileName) {
  const appRoot = isDev ? path.join(__dirname, '..') : app.getAppPath();
  return path.join(appRoot, 'dist', fileName);
}

function prepareLabelStripHtml(html, rollWidthMm = 58) {
  const safeWidthMm =
    Number.isFinite(Number(rollWidthMm)) && Number(rollWidthMm) > 0
      ? Math.max(44, Math.min(110, Number(rollWidthMm)))
      : 58;
  const labelStyle = `<style>
    @page { margin: 0; size: ${safeWidthMm}mm auto; }
    html, body {
      margin: 0 !important;
      padding: 0 !important;
      width: ${safeWidthMm}mm !important;
      max-width: ${safeWidthMm}mm !important;
      box-sizing: border-box !important;
      background: #ffffff !important;
      color: #000000 !important;
    }
    .label-strip, .labels-strip, .etiqueta-tira, .label-item, .etiqueta, .roll-ticket-card {
      page-break-inside: avoid !important;
      break-inside: avoid !important;
    }
  </style>`;

  if (/<\/head>/i.test(html)) {
    return html.replace(/<\/head>/i, `${labelStyle}</head>`);
  }
  return `${labelStyle}${html}`;
}

function preparePrintableHtml(html, isLabel, rollWidthMm = 58) {
  const withoutScripts = html.replace(/<script[\s\S]*?<\/script>/gi, '');
  if (isLabel) return prepareLabelStripHtml(withoutScripts, rollWidthMm);
  return withoutScripts;
}

function getOrCreatePrintWindow() {
  if (printWindow && !printWindow.isDestroyed()) return printWindow;

  printWindow = new BrowserWindow({
    width: 420,
    height: 800,
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      paintWhenInitiallyHidden: true,
      backgroundThrottling: false,
    },
  });

  printWindow.on('closed', () => {
    printWindow = null;
    lastLoadedPayload = null;
  });

  return printWindow;
}

function enqueuePrintJob(job) {
  const next = printQueue.then(job, job);
  printQueue = next.catch(() => undefined);
  return next;
}

function registerIpcHandlers() {
  ipcMain.handle('get-printers', async () => {
    if (!mainWindow || mainWindow.isDestroyed()) return [];
    const printers = await mainWindow.webContents.getPrintersAsync();
    return printers.map((printer) => ({
      name: printer.name,
      displayName: printer.displayName || printer.name,
      isDefault: printer.isDefault,
    }));
  });

  ipcMain.handle('get-app-version', () => app.getVersion());

  ipcMain.handle('install-update', () => {
    if (!updateDownloaded) return false;
    autoUpdater.quitAndInstall(false, true);
    return true;
  });

  ipcMain.handle('print-ticket', async (_event, html, options = {}) => {
    if (typeof html !== 'string' || !html.trim()) throw new Error('El contenido del ticket está vacío.');
    await enqueuePrintJob(() => printHiddenHtml(html, options, false));
  });

  ipcMain.handle('print-labels', async (_event, html, options = {}) => {
    if (typeof html !== 'string' || !html.trim()) throw new Error('El contenido de las etiquetas está vacío.');
    await enqueuePrintJob(() => printHiddenHtml(html, options, true));
  });
}

async function loadHtmlIntoWindow(targetWindow, printableHtml) {
  const dataUrl = `data:text/html;charset=utf-8,${encodeURIComponent(printableHtml)}`;
  if (lastLoadedPayload === dataUrl && !targetWindow.webContents.isLoading()) {
    return;
  }

  await new Promise((resolve, reject) => {
    let settled = false;
    const onFinish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      targetWindow.webContents.removeListener('did-fail-load', onFail);
      lastLoadedPayload = dataUrl;
      resolve();
    };
    const onFail = (_event, errorCode, errorDescription) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      targetWindow.webContents.removeListener('did-finish-load', onFinish);
      reject(new Error(`${errorCode}: ${errorDescription}`));
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      targetWindow.webContents.removeListener('did-finish-load', onFinish);
      targetWindow.webContents.removeListener('did-fail-load', onFail);
      reject(new Error('Tiempo de espera agotado al cargar el documento de impresión.'));
    }, 4000);

    targetWindow.webContents.once('did-finish-load', onFinish);
    targetWindow.webContents.once('did-fail-load', onFail);
    targetWindow.loadURL(dataUrl);
  });
}

async function waitForImagesFast(targetWindow) {
  const hasPendingImages = await targetWindow.webContents
    .executeJavaScript(
      `Array.from(document.images).some((img) => !img.complete)`
    )
    .catch(() => false);

  if (!hasPendingImages) return;

  await Promise.race([
    targetWindow.webContents.executeJavaScript(
      `new Promise((resolve) => {
        const imgs = Array.from(document.images).filter((img) => !img.complete);
        if (!imgs.length) return resolve();
        Promise.all(
          imgs.map((img) =>
            new Promise((r) => {
              img.addEventListener('load', r, { once: true });
              img.addEventListener('error', r, { once: true });
            })
          )
        ).then(() => requestAnimationFrame(resolve));
      })`
    ),
    new Promise((resolve) => setTimeout(resolve, 400)),
  ]);
}

async function printHiddenHtml(html, options, isLabel) {
  const widthMm = Number(options?.width);
  const heightMm = Number(options?.height);
  const effectiveWidthMm =
    Number.isFinite(widthMm) && widthMm > 0
      ? Math.max(44, Math.min(110, widthMm))
      : 58;

  const targetWindow = getOrCreatePrintWindow();
  const printableHtml = preparePrintableHtml(html, Boolean(isLabel), effectiveWidthMm);

  await loadHtmlIntoWindow(targetWindow, printableHtml);
  await waitForImagesFast(targetWindow);

  const hasCustomLabelSize =
    isLabel &&
    Number.isFinite(widthMm) &&
    Number.isFinite(heightMm) &&
    widthMm > 0 &&
    heightMm > 0;

  const labelHeightMm = Number.isFinite(heightMm) && heightMm > 0 ? heightMm : 297;

  const basePrintOptions = {
    printBackground: true,
    margins: { marginType: 'none' },
    scaleFactor: 100,
    pageSize: hasCustomLabelSize
      ? { width: Math.round(widthMm * 1000), height: Math.round(heightMm * 1000) }
      : isLabel
      ? { width: Math.round(effectiveWidthMm * 1000), height: Math.round(labelHeightMm * 1000) }
      : { width: Math.round(effectiveWidthMm * 1000), height: 140000 },
  };

  const rawPrinterName = typeof options?.printerName === 'string' ? options.printerName.trim() : '';
  const cleanPrinterName = rawPrinterName.replace(/\s*\(predeterminada\)\s*$/i, '').trim();

  const executeSilentPrint = () =>
    new Promise((resolve, reject) => {
      let settled = false;
      const done = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(printTimer);
        if (err) reject(err);
        else resolve();
      };
      const printTimer = setTimeout(() => {
        done(new Error('La impresora no confirmó la impresión a tiempo. Revisa su estado o cola.'));
      }, 12000);

      const printOptions = {
        ...basePrintOptions,
        silent: true,
      };
      if (cleanPrinterName) {
        printOptions.deviceName = cleanPrinterName;
      }

      try {
        targetWindow.webContents.print(printOptions, (success, failureReason) => {
          if (success) done();
          else done(new Error(failureReason || 'No se pudo enviar el trabajo a la impresora.'));
        });
      } catch (err) {
        done(err instanceof Error ? err : new Error('Error al invocar la impresión.'));
      }
    });

  await executeSilentPrint();
}

function getIndexHtmlPath() {
  return getAssetPath('index.html');
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    icon: getAssetPath(process.platform === 'win32' ? 'app-icon.ico' : 'app-icon.png'),
    menu: null,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.setMenu(null);
  mainWindow.removeMenu();
  mainWindow.setAutoHideMenuBar(true);
  mainWindow.setMenuBarVisibility(false);
  mainWindow.once('ready-to-show', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.setMenu(null);
    mainWindow.setMenuBarVisibility(false);
  });

  if (isDev && process.env.VITE_DEV_SERVER_URL) mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
  else mainWindow.loadFile(getIndexHtmlPath());

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  registerIpcHandlers();
  createMainWindow();
  configureAutoUpdater();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
});

app.on('window-all-closed', () => {
  if (printWindow && !printWindow.isDestroyed()) printWindow.destroy();
  if (process.platform !== 'darwin') app.quit();
});
