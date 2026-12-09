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

export function hablarPos(frase: string, rate = 1.05): void {
  if (!vozActiva || typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  try {
    const synth = window.speechSynthesis;
    synth.cancel();

    const utterance = new SpeechSynthesisUtterance(frase);
    utterance.lang = 'es-MX';
    utterance.rate = rate;
    utterance.pitch = 1.0;
    utterance.volume = 1.0;

    const voces = synth.getVoices ? synth.getVoices() : [];
    const vozEs =
      voces.find((v) => v.lang && v.lang.toLowerCase().includes('es-mx')) ||
      voces.find((v) => v.lang && v.lang.toLowerCase().startsWith('es')) ||
      null;
    if (vozEs) {
      utterance.voice = vozEs;
      if (vozEs.lang) utterance.lang = vozEs.lang;
    }

    // Despertar el motor si está pausado y disparar con un pequeño respiro tras cancel()
    if (synth.paused) {
      synth.resume();
    }

    window.setTimeout(() => {
      try {
        if (synth.paused) synth.resume();
        synth.speak(utterance);
      } catch {
        // ignorar
      }
    }, 25);
  } catch {
    // ignorar si el navegador o el equipo no tiene síntesis de voz disponible
  }
}

// Precarga voces al iniciar para evitar que la primera llamada no encuentre voces listas
if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
  try {
    window.speechSynthesis.getVoices();
    if (typeof window.speechSynthesis.addEventListener === 'function') {
      window.speechSynthesis.addEventListener('voiceschanged', () => {
        try {
          window.speechSynthesis.getVoices();
        } catch {
          // ignorar
        }
      });
    }
  } catch {
    // ignorar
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
