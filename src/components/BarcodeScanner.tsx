import { useCallback, useEffect, useRef, useState } from 'react';
import { X, AlertTriangle, CheckCircle2 } from 'lucide-react';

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
  const runIdRef = useRef<number>(0);
  const onDetectRef = useRef(onDetect);
  const onCloseRef = useRef(onClose);
  onDetectRef.current = onDetect;
  onCloseRef.current = onClose;

  const [status, setStatus] = useState<'scanning' | 'detected' | 'error' | 'unsupported'>('scanning');
  const [message, setMessage] = useState<string>('');

  const stop = useCallback(() => {
    runIdRef.current += 1;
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
  }, []);

  const start = useCallback(async () => {
    stop();
    const currentRunId = runIdRef.current;
    detectedRef.current = false;
    setStatus('scanning');
    setMessage('');

    if (!navigator.mediaDevices?.getUserMedia) {
      if (runIdRef.current === currentRunId) {
        setStatus('unsupported');
        setMessage('Este dispositivo o navegador no permite acceder a la cámara.');
      }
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

      if (runIdRef.current !== currentRunId) return;

      const baseConstraints: MediaTrackConstraints = chosenDeviceId
        ? { deviceId: { exact: chosenDeviceId } }
        : { facingMode: { ideal: 'environment' } };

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

      if (runIdRef.current !== currentRunId) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }

      streamRef.current = stream;
      const track = stream.getVideoTracks()[0];
      const capabilities = (track?.getCapabilities?.() ?? {}) as MediaTrackCapabilities & {
        focusMode?: string[];
      };

      if (track && Array.isArray(capabilities.focusMode) && capabilities.focusMode.includes('continuous')) {
        try {
          await track.applyConstraints({
            advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet],
          });
        } catch { /* ignorar si el driver rechaza el modo */ }
      }

      const videoEl = videoRef.current;
      if (!videoEl || runIdRef.current !== currentRunId) return;
      videoEl.srcObject = stream;
      try {
        await videoEl.play();
      } catch {
        if (runIdRef.current !== currentRunId) return;
      }

      const DetectorCtor = window.BarcodeDetector;
      if (!DetectorCtor) {
        if (runIdRef.current === currentRunId) {
          setStatus('unsupported');
          setMessage('El lector de códigos no es compatible con este navegador.');
        }
        return;
      }

      let detector: InstanceType<NonNullable<typeof DetectorCtor>>;
      try {
        detector = new DetectorCtor({ formats: SUPPORTED_FORMATS });
      } catch {
        detector = new DetectorCtor();
      }

      let busy = false;
      const step = async () => {
        if (runIdRef.current !== currentRunId || detectedRef.current) return;
        const el = videoRef.current;
        if (el && !busy && el.readyState >= 2) {
          busy = true;
          try {
            const list = await detector.detect(el);
            const found = list.find((item) => item.rawValue && item.rawValue.trim())?.rawValue?.trim();
            if (found && !detectedRef.current && runIdRef.current === currentRunId) {
              detectedRef.current = true;
              setStatus('detected');
              setMessage(found);
              playScanBeep();
              if (navigator.vibrate) navigator.vibrate(120);
              const handleDetect = onDetectRef.current;
              const handleClose = onCloseRef.current;
              stop();
              handleDetect(found);
              handleClose();
              return;
            }
          } catch {
            // Ignorar cuadros sin código
          } finally {
            busy = false;
          }
        }
        if (runIdRef.current === currentRunId && !detectedRef.current) {
          rafRef.current = window.requestAnimationFrame(step);
        }
      };

      rafRef.current = window.requestAnimationFrame(step);
    } catch (err) {
      if (runIdRef.current !== currentRunId) return;
      console.error('camera access failed', err);
      setStatus('error');
      const error = err as DOMException;
      if (error?.name === 'NotAllowedError') setMessage('Permiso de cámara denegado. Habilítalo en la configuración del navegador.');
      else if (error?.name === 'NotFoundError') setMessage('No se encontró ninguna cámara en este dispositivo.');
      else setMessage('No se pudo iniciar la cámara. Verifica los permisos e inténtalo de nuevo.');
    }
  }, [stop]);

  useEffect(() => {
    if (open) void start();
    else stop();
    return () => stop();
  }, [open, start, stop]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[60] flex flex-col bg-slate-950">
      <div className="flex items-center justify-between bg-slate-900 px-4 py-3 text-white">
        <span className="font-semibold">{title}</span>
        <button onClick={() => onCloseRef.current()} className="rounded-lg p-2 text-slate-300 hover:bg-slate-800 hover:text-white" aria-label="Cerrar escáner"><X size={22} /></button>
      </div>

      <div className="relative flex-1 overflow-hidden bg-black">
        <video ref={videoRef} playsInline muted autoPlay className="absolute inset-0 h-full w-full object-cover" />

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
      </div>
    </div>
  );
}
