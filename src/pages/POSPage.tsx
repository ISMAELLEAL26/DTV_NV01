let vozActiva = true;

export function configurarVozPos(activa: boolean): void {
  vozActiva = activa;
  if (!activa && typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      // ignorar
    }
  }
}

export function formatearPesosPos(monto: number): string {
  const num = Number(monto) || 0;
  const esEntero = Math.abs(num - Math.round(num)) < 0.001;
  const textoNum = esEntero ? String(Math.round(num)) : num.toFixed(2).replace('.', ' punto ');
  const unidad = Math.abs(num - 1) < 0.001 ? 'peso' : 'pesos';
  return `${textoNum} ${unidad}`;
}

export function hablarPos(frase: string, rate = 1.08): void {
  if (!vozActiva || typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  try {
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(frase);
    utterance.lang = 'es-MX';
    utterance.rate = rate;
    utterance.pitch = 1;

    const voces = window.speechSynthesis.getVoices();
    const vozEs =
      voces.find((v) => v.lang.toLowerCase().includes('es-mx')) ||
      voces.find((v) => v.lang.toLowerCase().startsWith('es'));
    if (vozEs) utterance.voice = vozEs;

    window.speechSynthesis.speak(utterance);
  } catch {
    // ignorar si el navegador no permite audio en ese momento
  }
}

export function hablarProductoPos(nombreProducto: string, precio: number): void {
  hablarPos(`${nombreProducto.trim()}, ${formatearPesosPos(precio)}`);
}

export function hablarTotalPos(total: number): void {
  hablarPos(`Total a pagar: ${formatearPesosPos(total)}`);
}

export function hablarPagoPos(recibido: number, cambio = 0): void {
  const base = `Has recibido ${formatearPesosPos(recibido)}`;
  if (cambio > 0) {
    hablarPos(`${base}, cambio ${formatearPesosPos(cambio)}`);
  } else {
    hablarPos(base);
  }
}

export function hablarGraciasPos(): void {
  hablarPos('Gracias por su venta, vuelva pronto');
}
