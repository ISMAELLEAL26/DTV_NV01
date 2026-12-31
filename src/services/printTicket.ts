type PrintTicketOptions = {
  printerName?: string;
};

function extractStylesFromDocument(): string {
  const styles: string[] = [];

  document.querySelectorAll('style').forEach((styleEl) => {
    if (styleEl.textContent) {
      styles.push(`<style>${styleEl.textContent}</style>`);
    }
  });

  document.querySelectorAll('link[rel="stylesheet"]').forEach((linkEl) => {
    const href = linkEl.getAttribute('href');
    if (href) {
      const absoluteHref = new URL(href, window.location.href).href;
      styles.push(`<link rel="stylesheet" href="${absoluteHref}" />`);
    }
  });

  return styles.join('\n');
}

export function buildTicketHtmlFromElement(element: HTMLElement, title = 'Ticket'): string {
  const styles = extractStylesFromDocument();
  const bodyHtml = element.outerHTML;

  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>${title}</title>
    ${styles}
    <style>
      html, body {
        margin: 0;
        padding: 0;
        background: #ffffff;
      }
    </style>
  </head>
  <body>
    ${bodyHtml}
  </body>
</html>`;
}

export async function printTicketLikeWeb(
  target: HTMLElement | string,
  options?: PrintTicketOptions
): Promise<void> {
  const html =
    typeof target === 'string'
      ? target
      : buildTicketHtmlFromElement(target);

  if (window.electronAPI?.isElectron && typeof window.electronAPI.printTicket === 'function') {
    await window.electronAPI.printTicket(html, options);
    return;
  }

  const printFrame = document.createElement('iframe');
  printFrame.style.position = 'fixed';
  printFrame.style.right = '0';
  printFrame.style.bottom = '0';
  printFrame.style.width = '0';
  printFrame.style.height = '0';
  printFrame.style.border = '0';
  document.body.appendChild(printFrame);

  const doc = printFrame.contentWindow?.document;
  if (!doc || !printFrame.contentWindow) {
    document.body.removeChild(printFrame);
    window.print();
    return;
  }

  doc.open();
  doc.write(html);
  doc.close();

  await new Promise<void>((resolve) => {
    const finish = () => setTimeout(resolve, 250);
    if (printFrame.contentWindow?.document.readyState === 'complete') {
      finish();
    } else {
      printFrame.addEventListener('load', finish, { once: true });
    }
  });

  printFrame.contentWindow.focus();
  printFrame.contentWindow.print();

  setTimeout(() => {
    if (printFrame.parentNode) {
      printFrame.parentNode.removeChild(printFrame);
    }
  }, 1500);
}
