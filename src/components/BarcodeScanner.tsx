import { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, ScanLine, X, AlertTriangle, CheckCircle2 } from 'lucide-react';

type BarcodeFormat = string;
interface BarcodeDetectorResult { rawValue: string; format: string; }
interface BarcodeDetectorConstructor {
  new (options?: { formats?: BarcodeFormat[] }): {
    detect: (source: ImageBitmapSource) => Promise<BarcodeDetectorResult[]>;
  };
}

declare global {
  interface Window { BarcodeDetector?: BarcodeDetectorConstructor; }
}

interface BarcodeScannerProps {
  open: boolean;
  onClose: () => void;
  onDetect: (code: string) => void;
  title?: string;
}

const SUPPORTED_FORMATS = [
  'qr_code', 'ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'code_93', 'codabar', 'itf', 'data_matrix', 'pdf417',
];

function playScanBeep() {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(1046.5, ctx.currentTime);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.12);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.12);
    window.setTimeout(() => { void ctx.close(); }, 180);
  } catch { /* ignore audio errors */ }
}

export default function BarcodeScanner({ open, onClose, onDetect, title = 'Escanear código' }: BarcodeScannerProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const detectedRef = useRef<boolean>(false);
  const [status, setStatus] = useState<'starting' | 'scanning' | 'detected' | 'error' | 'unsupported'>('starting');
  const [message, setMessage] = useState<string>('');
  const [torchOn, setTorchOn] = useState(false);
  const [torchSupported, setTorchSupported] = useState(false);

  const stop = useCallback(() => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setTorchOn(false);
    setTorchSupported(false);
  }, []);

  const start = useCallback(async () => {
    stop();
    detectedRef.current = false;
    setStatus('starting');
    setMessage('');

    if (!navigator.mediaDevices?.getUserMedia) {
      setStatus('unsupported');
      setMessage('Este dispositivo o navegador no permite acceder a la cámara.');
      return;
    }

    try {
      let chosenDeviceId: string | undefined;
      try {
        const devices = await navigator.mediaDevices.enumerateDevices();
        const videoInputs = devices.filter((d) => d.kind === 'videoinput');
        const backCams = videoInputs.filter((d) =>
          /back|rear|environment|trasera|principal|main/i.test(d.label) &&
          !/ultra|wide|gran angular|0\.5|macro|depth/i.test(d.label)
        );
        const candidate =
          backCams[backCams.length - 1] ??
          videoInputs.find((d) => /back|rear|environment|trasera/i.test(d.label)) ??
          videoInputs[videoInputs.length - 1];
        if (candidate?.deviceId) {
          chosenDeviceId = candidate.deviceId;
        }
      } catch {
        // Si enumerateDevices no expone labels aún, usar facingMode environment
      }

      const baseConstraints: MediaTrackConstraints = {
        width: { ideal: 1920 },
        height: { ideal: 1080 },
        ...(chosenDeviceId ? { deviceId: { exact: chosenDeviceId } } : { facingMode: { ideal: 'environment' } }),
      };

      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: baseConstraints,
          audio: false,
        });
      } catch {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false,
        });
      }

      streamRef.current = stream;
      const track = stream.getVideoTracks()[0];
      const capabilities = (track?.getCapabilities?.() ?? {}) as MediaTrackCapabilities & {
        torch?: boolean;
        focusMode?: string[];
      };
      setTorchSupported(Boolean(capabilities.torch));

      // Intentar enfoque continuo si el dispositivo lo soporta para evitar códigos borrosos
      if (track && Array.isArray(capabilities.focusMode) && capabilities.focusMode.includes('continuous')) {
        try {
          await track.applyConstraints({
            advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet],
          });
        } catch { /* ignorar si el driver rechaza el modo */ }
      }

      const videoEl = videoRef.current;
      if (!videoEl) return;
      videoEl.srcObject = stream;
      await videoEl.play();

      const DetectorCtor = window.BarcodeDetector;
      if (!DetectorCtor) {
        setStatus('unsupported');
        setMessage('El lector de códigos no es compatible con este navegador.');
        return;
      }

      let detector: InstanceType<NonNullable<typeof DetectorCtor>>;
      try {
        detector = new DetectorCtor({ formats: SUPPORTED_FORMATS });
      } catch {
        detector = new DetectorCtor();
      }

      setStatus('scanning');
      let busy = false;
      const step = async () => {
        if (detectedRef.current) return;
        const el = videoRef.current;
        if (el && !busy && el.readyState >= 2) {
          busy = true;
          try {
            const list = await detector.detect(el);
            const found = list.find((item) => item.rawValue && item.rawValue.trim())?.rawValue?.trim();
            if (found && !detectedRef.current) {
              detectedRef.current = true;
              setStatus('detected');
              setMessage(found);
              playScanBeep();
              if (navigator.vibrate) navigator.vibrate(120);
              stop();
              onDetect(found);
              onClose();
              return;
            }
          } catch {
            // Ignorar cuadros sin código
          } finally {
            busy = false;
          }
        }
        if (!detectedRef.current) {
          rafRef.current = window.requestAnimationFrame(step);
        }
      };

      rafRef.current = window.requestAnimationFrame(step);
    } catch (err) {
      console.error('camera access failed', err);
      setStatus('error');
      const error = err as DOMException;
      if (error?.name === 'NotAllowedError') setMessage('Permiso de cámara denegado. Habilítalo en la configuración del navegador.');
      else if (error?.name === 'NotFoundError') setMessage('No se encontró ninguna cámara en este dispositivo.');
      else setMessage('No se pudo iniciar la cámara. Verifica los permisos e inténtalo de nuevo.');
    }
  }, [stop, onDetect, onClose]);

  useEffect(() => {
    if (open) void start();
    else stop();
    return () => stop();
  }, [open, start, stop]);

  const toggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track || !torchSupported) return;
    try {
      await track.applyConstraints({ advanced: [{ torch: !torchOn } as MediaTrackConstraintSet] });
      setTorchOn((value) => !value);
    } catch { /* torch toggle unsupported at runtime */ }
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[60] flex flex-col bg-slate-950">
      <div className="flex items-center justify-between bg-slate-900 px-4 py-3 text-white">
        <div className="flex items-center gap-2"><Camera size={20} /><span className="font-semibold">{title}</span></div>
        <button onClick={onClose} className="rounded-lg p-2 text-slate-300 hover:bg-slate-800 hover:text-white" aria-label="Cerrar escáner"><X size={22} /></button>
      </div>

      <div className="relative flex-1 overflow-hidden bg-black">
        <video ref={videoRef} playsInline muted autoPlay className="absolute inset-0 h-full w-full object-cover" />

        {status === 'scanning' && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <div className="relative h-48 w-72 max-w-[80%] rounded-xl border-2 border-white/70 shadow-lg">
              <div className="absolute inset-x-2 top-1/2 h-0.5 animate-scan-line bg-emerald-400 shadow-[0_0_12px_2px] shadow-emerald-400/80" />
            </div>
            <div className="absolute bottom-8 left-0 right-0 text-center text-sm text-white/80">Centra el código dentro del recuadro</div>
          </div>
        )}

        {status === 'detected' && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-emerald-600/20 backdrop-blur-sm">
            <CheckCircle2 size={56} className="text-emerald-400" />
            <div className="rounded-lg bg-white/95 px-4 py-2 font-mono text-base font-bold text-slate-800">{message}</div>
            <p className="text-sm text-white/90">Código detectado</p>
          </div>
        )}

        {(status === 'error' || status === 'unsupported') && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center">
            <AlertTriangle size={48} className="text-amber-400" />
            <p className="max-w-xs text-sm text-white/90">{message}</p>
            <button onClick={() => void start()} className="mt-2 rounded-lg bg-white/10 px-4 py-2 text-sm font-medium text-white hover:bg-white/20">Reintentar</button>
          </div>
        )}

        {status === 'starting' && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-white/80">
            <Camera size={40} className="animate-pulse" />
            <p className="text-sm">Iniciando cámara…</p>
          </div>
        )}
      </div>

      {status === 'scanning' && (
        <div className="flex items-center justify-between bg-slate-900 px-4 py-3">
          <div className="flex items-center gap-1.5 text-xs text-slate-300"><ScanLine size={14} /> Escaneando…</div>
          {torchSupported && (
            <button onClick={() => void toggleTorch()} className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${torchOn ? 'bg-amber-500 text-white' : 'bg-slate-700 text-slate-200 hover:bg-slate-600'}`}>
              Linterna {torchOn ? 'Encendida' : 'Apagada'}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
