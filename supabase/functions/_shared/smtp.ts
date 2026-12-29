export interface EmailAttachment {
  filename: string;
  contentBase64: string; // Base64 limpio, sin prefijo data:...
}

export interface SendEmailOptions {
  user: string;
  password: string; // App Password de Gmail
  to: string[];
  cc?: string[];
  subject: string;
  html: string;
  fromName?: string;
  attachments?: EmailAttachment[];
}

function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim();
}

function wrapBase64(b64: string, lineLength = 76): string {
  const clean = b64.replace(/\s+/g, "");
  const lines: string[] = [];
  for (let i = 0; i < clean.length; i += lineLength) {
    lines.push(clean.slice(i, i + lineLength));
  }
  return lines.join("\r\n");
}

function encodeUtf8Base64(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function encodeSubject(subject: string): string {
  const clean = sanitizeHeaderValue(subject);
  if (!/[^\x00-\x7F]/.test(clean)) return clean;
  return `=?UTF-8?B?${encodeUtf8Base64(clean)}?=`;
}

export async function sendViaGmailSmtp(
  opts: SendEmailOptions,
): Promise<{ ok: boolean; error?: string }> {
  if (!opts.user || !opts.password) {
    return { ok: false, error: "Faltan las credenciales de Gmail." };
  }
  const to = opts.to.map(sanitizeHeaderValue).filter(Boolean);
  const cc = (opts.cc ?? []).map(sanitizeHeaderValue).filter(Boolean);
  if (to.length === 0) {
    return { ok: false, error: "Falta el correo destinatario." };
  }

  let conn: Deno.Conn;
  try {
    conn = await Deno.connect({ hostname: "smtp.gmail.com", port: 587 });
  } catch {
    return { ok: false, error: "No se pudo conectar con Gmail SMTP." };
  }

  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  let buffer = "";

  const readResponse = async (): Promise<string> => {
    let response = "";
    while (true) {
      while (!buffer.includes("\r\n")) {
        const chunk = new Uint8Array(1024);
        const size = await conn.read(chunk);
        if (size === null) return response;
        buffer += decoder.decode(chunk.subarray(0, size));
      }
      const end = buffer.indexOf("\r\n");
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      response += `${line}\n`;
      if (line.length < 4 || line[3] !== "-") return response;
    }
  };

  const send = async (command: string): Promise<void> => {
    const data = encoder.encode(`${command}\r\n`);
    let offset = 0;
    while (offset < data.length) {
      const written = await conn.write(data.subarray(offset));
      if (written <= 0) throw new Error("SMTP connection closed while sending data");
      offset += written;
    }
  };

  try {
    if (!(await readResponse()).startsWith("220")) return { ok: false, error: "Gmail no respondió." };
    await send("EHLO localhost");
    if (!(await readResponse()).startsWith("250")) return { ok: false, error: "Gmail rechazó el saludo." };
    await send("STARTTLS");
    if (!(await readResponse()).startsWith("220")) return { ok: false, error: "TLS no disponible." };

    conn = await Deno.startTls(conn, { hostname: "smtp.gmail.com" });
    buffer = "";

    await send("EHLO localhost");
    if (!(await readResponse()).startsWith("250")) return { ok: false, error: "TLS falló." };
    await send("AUTH LOGIN");
    if (!(await readResponse()).startsWith("334")) return { ok: false, error: "AUTH LOGIN rechazado." };
    await send(btoa(opts.user));
    if (!(await readResponse()).startsWith("334")) return { ok: false, error: "Usuario rechazado." };
    await send(btoa(opts.password));
    if (!(await readResponse()).startsWith("235")) return { ok: false, error: "Contraseña de aplicación incorrecta." };

    await send(`MAIL FROM:<${sanitizeHeaderValue(opts.user)}>`);
    if (!(await readResponse()).startsWith("250")) return { ok: false, error: "Remitente rechazado." };

    for (const addr of to) {
      await send(`RCPT TO:<${addr}>`);
      if (!(await readResponse()).startsWith("250")) return { ok: false, error: `Destinatario rechazado: ${addr}` };
    }
    for (const addr of cc) {
      await send(`RCPT TO:<${addr}>`);
      if (!(await readResponse()).startsWith("250")) return { ok: false, error: `Copia rechazada: ${addr}` };
    }

    await send("DATA");
    if (!(await readResponse()).startsWith("354")) return { ok: false, error: "DATA rechazado." };

    const boundary = `boundary_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const fromName = encodeSubject(opts.fromName ?? opts.user);
    const attachments = opts.attachments ?? [];
    const htmlBase64 = wrapBase64(encodeUtf8Base64(opts.html));

    const headers = [
      `From: ${fromName} <${sanitizeHeaderValue(opts.user)}>`,
      `To: ${to.join(", ")}`,
      ...(cc.length > 0 ? [`Cc: ${cc.join(", ")}`] : []),
      `Subject: ${encodeSubject(opts.subject)}`,
      "MIME-Version: 1.0",
    ];

    let message: string;
    if (attachments.length > 0) {
      const parts = [
        ...headers,
        `Content-Type: multipart/mixed; boundary="${boundary}"`,
        "",
        `--${boundary}`,
        "Content-Type: text/html; charset=UTF-8",
        "Content-Transfer-Encoding: base64",
        "",
        htmlBase64,
        "",
      ];
      for (const att of attachments) {
        const safeName = sanitizeHeaderValue(att.filename).replace(/"/g, "");
        parts.push(
          `--${boundary}`,
          `Content-Type: application/octet-stream; name="${safeName}"`,
          "Content-Transfer-Encoding: base64",
          `Content-Disposition: attachment; filename="${safeName}"`,
          "",
          wrapBase64(att.contentBase64),
          "",
        );
      }
      parts.push(`--${boundary}--`);
      message = parts.join("\r\n");
    } else {
      message = [
        ...headers,
        "Content-Type: text/html; charset=UTF-8",
        "Content-Transfer-Encoding: base64",
        "",
        htmlBase64,
      ].join("\r\n");
    }

    // Escapar puntos al inicio de línea (dot-stuffing) y cerrar con CRLF.CRLF
    const dotStuffed = message.replace(/(^|\r\n)\./g, "$1..");
    await send(`${dotStuffed}\r\n.`);

    const dataResponse = await readResponse();
    if (!dataResponse.startsWith("250")) return { ok: false, error: "Gmail rechazó el envío." };

    await send("QUIT");
    return { ok: true };
  } catch (error) {
    console.error("Gmail SMTP failed", error);
    return { ok: false, error: "Error de conexión con Gmail." };
  } finally {
    try {
      conn.close();
    } catch {
      /* ignore */
    }
  }
}

export function parseRecipients(value: string): string[] {
  return value
    .split(",")
    .map((item) => item.trim())
    .filter((item) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(item));
}
