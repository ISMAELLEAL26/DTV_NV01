const { app, BrowserWindow, ipcMain, Menu } = require('electron');
const { autoUpdater } = require('electron-updater');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const isDev = !app.isPackaged;
let mainWindow = null;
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
  autoUpdater.on('download-progress', (progress) => sendUpdateStatus('downloading', { percent: Math.round(progress.percent) }));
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

function prepareLabelStripHtml(html) {
  const labelStyle = `<style>
    @page { margin: 0; size: 55mm auto; }
    html, body {
      margin: 0 !important;
      padding: 0 1.5mm !important;
      width: 52mm !important;
      max-width: 52mm !important;
      box-sizing: border-box !important;
      background: #ffffff !important;
      color: #000000 !important;
      overflow-x: hidden !important;
    }
    *, *::before, *::after {
      box-sizing: border-box !important;
      max-width: 52mm !important;
      word-break: break-word !important;
    }
    .label-strip, .labels-strip, .etiqueta-tira, .label-item, .etiqueta {
      width: 52mm !important;
      max-width: 52mm !important;
      page-break-inside: avoid !important;
      break-inside: avoid !important;
    }
  </style>`;

  if (/<\/head>/i.test(html)) {
    return html.replace(/<\/head>/i, `${labelStyle}</head>`);
  }
  return `${labelStyle}${html}`;
}

function preparePrintableHtml(html, isLabel) {
  const withoutScripts = html.replace(/<script[\s\S]*?<\/script>/gi, '');
  if (isLabel) return prepareLabelStripHtml(withoutScripts);

  // Mantener el HTML y CSS del ticket tal como viene de la versión web (46mm)
  return withoutScripts;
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
    await printHiddenHtml(html, options, false);
  });

  ipcMain.handle('print-labels', async (_event, html, options = {}) => {
    if (typeof html !== 'string' || !html.trim()) throw new Error('El contenido de las etiquetas está vacío.');
    await printHiddenHtml(html, options, true);
  });
}

async function printHiddenHtml(html, options, waitForImages) {
  const printWindow = new BrowserWindow({
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  const printableHtml = preparePrintableHtml(html, Boolean(waitForImages));
  const tempFile = path.join(os.tmpdir(), `pos-ticket-${Date.now()}.html`);
  fs.writeFileSync(tempFile, printableHtml, 'utf8');

  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Tiempo de espera agotado al cargar el documento de impresión.')), 4000);
      printWindow.webContents.once('did-finish-load', () => {
        clearTimeout(timer);
        resolve();
      });
      printWindow.webContents.once('did-fail-load', (_event, errorCode, errorDescription) => {
        clearTimeout(timer);
        reject(new Error(`${errorCode}: ${errorDescription}`));
      });
      printWindow.loadFile(tempFile);
    });

    await Promise.race([
      printWindow.webContents.executeJavaScript(
        `Promise.all(Array.from(document.images).map((image) => image.complete ? Promise.resolve() : new Promise((resolve) => { image.addEventListener('load', resolve, { once: true }); image.addEventListener('error', resolve, { once: true }); })))`
      ),
      new Promise((resolve) => setTimeout(resolve, waitForImages ? 800 : 400)),
    ]);
    await new Promise((resolve) => setTimeout(resolve, 40));

    await new Promise((resolve, reject) => {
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
      }, 6000);

      const widthMm = Number(options?.width);
      const heightMm = Number(options?.height);
      const hasCustomLabelSize =
        waitForImages &&
        Number.isFinite(widthMm) &&
        Number.isFinite(heightMm) &&
        widthMm > 0 &&
        heightMm > 0;

      const labelHeightMm =
        Number.isFinite(heightMm) && heightMm > 0 ? heightMm : 297;

      const printOptions = {
        silent: true,
        printBackground: true,
        margins: { marginType: 'none' },
        scaleFactor: 100,
        ...(waitForImages && hasCustomLabelSize
          ? {
              pageSize: {
                width: Math.round(widthMm * 1000),
                height: Math.round(heightMm * 1000),
              },
            }
          : waitForImages
          ? {
              pageSize: {
                width: 55000,
                height: Math.round(labelHeightMm * 1000),
              },
            }
          : {
              pageSize: {
                width: 46000,
                height: 297000,
              },
            }),
      };

      const rawPrinterName = typeof options?.printerName === 'string' ? options.printerName.trim() : '';
      const cleanPrinterName = rawPrinterName.replace(/\s*\(predeterminada\)\s*$/i, '').trim();
      if (cleanPrinterName) printOptions.deviceName = cleanPrinterName;

      try {
        printWindow.webContents.print(printOptions, (success, failureReason) => {
          if (success) done();
          else done(new Error(failureReason || 'No se pudo enviar el trabajo a la impresora.'));
        });
      } catch (err) {
        done(err instanceof Error ? err : new Error('Error al invocar la impresión.'));
      }
    });
  } finally {
    if (!printWindow.isDestroyed()) printWindow.close();
    try { fs.unlinkSync(tempFile); } catch {}
  }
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
  if (process.platform !== 'darwin') app.quit();
});
```[cite: 14]

### Pasos rápidos para probarlo

<Steps>
  <Step subtitle="1 min" title="Borrar y pegar en tu archivo main de Electron">
    Selecciona todo en tu archivo `main.js` (o el archivo principal de Electron), bórralo y pega el bloque de arriba.
    *Verification:* El archivo guarda sin errores de sintaxis y contiene `pageSize: { width: 46000, height: 297000 }`.
  </Step>
  <Step subtitle="2 min" title="Compilar y abrir la versión de Windows">
    Genera tu compilación o instalador de Windows y abre la aplicación.
    *Verification:* La app de Windows arranca con normalidad y carga la interfaz del punto de venta.
  </Step>
  <Step subtitle="1 min" title="Imprimir un ticket de prueba">
    Realiza una venta de prueba desde la versión de Windows y revisa la salida.
    *Verification:* El ticket sale rápido y coincide con el de la página web en logotipo, QR, `GRACIAS POR SU COMPRA` y margen final.
  </Step>
</Steps>

<ElicitationsGroup message="Si al probar este código notas algo en Windows:">
  <Elicitation label="Aún sale diferente" query="Ya pegué ese código en Electron, pero el ticket sigue viéndose distinto a la página web."/>
  <Elicitation label="Sigue tardando" query="Ya pegué ese código en Electron, pero aún tarda en salir el ticket."/>
  <Elicitation label="Ya quedó igual" query="Ya probé ese código en Electron y el ticket ya sale igual y rápido que en la web."/>
</ElicitationsGroup>
