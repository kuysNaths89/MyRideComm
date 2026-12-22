import { useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import { CameraOff, Keyboard, X } from 'lucide-react';

interface QrScannerModalProps {
  onCodeDetected: (code: string) => void;
  onSwitchToManual: () => void;
  onClose: () => void;
}

function parseRideCodeFromScan(raw: string): string | null {
  const trimmed = raw.trim();
  if (/^[A-Za-z0-9]{6}$/.test(trimmed)) {
    return trimmed.toUpperCase();
  }
  try {
    const url = new URL(trimmed);
    const rideParam = url.searchParams.get('ride');
    if (rideParam && /^[A-Za-z0-9]{6}$/.test(rideParam.trim())) {
      return rideParam.trim().toUpperCase();
    }
    const lastSeg = url.pathname.split('/').filter(Boolean).pop();
    if (lastSeg && /^[A-Za-z0-9]{6}$/.test(lastSeg)) {
      return lastSeg.toUpperCase();
    }
  } catch {
    const match = trimmed.toUpperCase().match(/\b[A-HJ-NP-Z2-9]{6}\b/);
    if (match) return match[0];
  }
  return null;
}

export function QrScannerModal({
  onCodeDetected,
  onSwitchToManual,
  onClose,
}: QrScannerModalProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const detectedRef = useRef(false);
  const [cameraError, setCameraError] = useState<string | null>(null);

  useEffect(() => {
    let stream: MediaStream | null = null;
    let rafId: number | null = null;
    let active = true;

    const startCamera = async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError('Camera access is not available on this device.');
        return;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false,
        });
        if (!active) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        const video = videoRef.current;
        if (!video) return;
        video.srcObject = stream;
        await video.play();

        const DetectorCtor = (
          window as unknown as {
            BarcodeDetector?: new (opts: { formats: string[] }) => {
              detect: (source: ImageBitmapSource) => Promise<Array<{ rawValue: string }>>;
            };
          }
        ).BarcodeDetector;

        const nativeDetector = DetectorCtor
          ? new DetectorCtor({ formats: ['qr_code'] })
          : null;

        const tick = async () => {
          if (!active || detectedRef.current) return;
          if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
            if (nativeDetector) {
              try {
                const barcodes = await nativeDetector.detect(video);
                for (const b of barcodes) {
                  const code = parseRideCodeFromScan(b.rawValue);
                  if (code) {
                    detectedRef.current = true;
                    onCodeDetected(code);
                    return;
                  }
                }
              } catch {
                // Fall back to jsQR frame scan below
              }
            }

            const canvas = canvasRef.current;
            if (canvas) {
              const w = Math.min(480, video.videoWidth || 480);
              const h = Math.min(
                480,
                Math.round(((video.videoHeight || 480) / (video.videoWidth || 480)) * w)
              );
              canvas.width = w;
              canvas.height = h;
              const ctx = canvas.getContext('2d', { willReadFrequently: true });
              if (ctx) {
                ctx.drawImage(video, 0, 0, w, h);
                const imageData = ctx.getImageData(0, 0, w, h);
                const qr = jsQR(imageData.data, w, h, { inversionAttempts: 'dontInvert' });
                if (qr?.data) {
                  const code = parseRideCodeFromScan(qr.data);
                  if (code) {
                    detectedRef.current = true;
                    onCodeDetected(code);
                    return;
                  }
                }
              }
            }
          }
          rafId = window.setTimeout(tick, 180);
        };

        void tick();
      } catch (err) {
        const name = err instanceof DOMException ? err.name : '';
        if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
          setCameraError('Camera permission denied. Enter the 6-character code by hand instead.');
        } else {
          setCameraError('Could not start camera. Enter the ride code by hand.');
        }
      }
    };

    void startCamera();

    return () => {
      active = false;
      if (rafId !== null) window.clearTimeout(rafId);
      if (stream) stream.getTracks().forEach((t) => t.stop());
    };
  }, [onCodeDetected]);

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col bg-[#0B0D10] pt-safe pb-safe"
      role="dialog"
      aria-modal="true"
      aria-label="Scan ride QR code"
    >
      <div className="flex items-center justify-between px-5 py-4">
        <div>
          <h2 className="font-display text-2xl font-bold tracking-wide text-white">
            Scan Ride QR
          </h2>
          <p className="text-xs text-[#9AA4B2]">Point at the ride leader’s screen</p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close scanner"
          className="flex h-12 w-12 items-center justify-center rounded-xl border border-white/15 bg-[#14181E] text-white"
        >
          <X size={22} />
        </button>
      </div>

      <div className="relative flex flex-1 items-center justify-center overflow-hidden bg-black px-6">
        {cameraError ? (
          <div className="flex max-w-xs flex-col items-center text-center">
            <CameraOff size={44} className="text-[#9AA4B2]" />
            <p className="mt-4 text-sm text-[#F4F6F8]">{cameraError}</p>
            <button
              type="button"
              onClick={onSwitchToManual}
              className="mt-6 flex h-14 w-full items-center justify-center gap-2 rounded-2xl bg-[#F4F6F8] px-6 text-base font-bold text-[#0B0D10]"
            >
              <Keyboard size={20} />
              <span>Enter code by hand</span>
            </button>
          </div>
        ) : (
          <>
            <video
              ref={videoRef}
              playsInline
              muted
              autoPlay
              className="h-full w-full object-cover"
            />
            <canvas ref={canvasRef} className="hidden" />
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <div className="relative h-64 w-64 rounded-3xl border-2 border-[#FF6B1A] shadow-[0_0_0_9999px_rgba(11,13,16,0.58)]" />
            </div>
          </>
        )}
      </div>

      {!cameraError && (
        <div className="bg-[#0B0D10] px-6 py-5">
          <button
            type="button"
            onClick={onSwitchToManual}
            className="flex h-14 w-full items-center justify-center gap-2 rounded-2xl border border-white/15 bg-[#14181E] text-sm font-semibold text-white hover:bg-[#1C2129]"
          >
            <Keyboard size={18} />
            <span>Type ride code instead</span>
          </button>
        </div>
      )}
    </div>
  );
}
