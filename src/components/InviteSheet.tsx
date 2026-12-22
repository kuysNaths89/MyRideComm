import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Check, Copy, Share2, X } from 'lucide-react';
import { formatCodeSpaced } from '../utils/geo.ts';

interface InviteSheetProps {
  code: string;
  rideName: string;
  destinationName: string | null;
  riderCount: number;
  onClose: () => void;
}

export function InviteSheet({
  code,
  rideName,
  destinationName,
  riderCount,
  onClose,
}: InviteSheetProps) {
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [copied, setCopied] = useState<'code' | 'link' | null>(null);

  const shareUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/?ride=${encodeURIComponent(code)}`
      : `/?ride=${code}`;

  useEffect(() => {
    let active = true;
    QRCode.toDataURL(shareUrl, {
      errorCorrectionLevel: 'M',
      margin: 2,
      width: 560,
      color: {
        dark: '#000000',
        light: '#FFFFFF',
      },
    })
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch((err) => {
        console.error('QR generation failed:', err);
      });
    return () => {
      active = false;
    };
  }, [shareUrl]);

  const copyValue = async (value: string, type: 'code' | 'link') => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(type);
      window.setTimeout(() => setCopied(null), 1800);
    } catch {
      // Clipboard blocked in restricted frames
    }
  };

  const handleNativeShare = async () => {
    if (navigator.share) {
      try {
        await navigator.share({
          title: `Join ${rideName} on Packline`,
          text: `Ride code: ${code}${destinationName ? ` — Destination: ${destinationName}` : ''}`,
          url: shareUrl,
        });
      } catch {
        // User canceled share dialog
      }
    } else {
      await copyValue(shareUrl, 'link');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col bg-[#0B0D10] text-[#F4F6F8] pt-safe pb-safe"
      role="dialog"
      aria-modal="true"
      aria-label="Invite riders"
    >
      <div className="flex items-center justify-between px-5 py-4">
        <div className="min-w-0">
          <h2 className="font-display text-2xl font-bold tracking-wide text-white truncate">
            {rideName}
          </h2>
          <p className="text-xs text-[#9AA4B2] truncate">
            {riderCount} {riderCount === 1 ? 'rider' : 'riders'} in pack
            {destinationName ? ` · To ${destinationName}` : ''}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Back to map"
          className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl border border-white/15 bg-[#14181E] text-white hover:bg-white/10"
        >
          <X size={22} />
        </button>
      </div>

      {/* Hero full-brightness QR code meant to be held up at a meetup point */}
      <div className="flex flex-1 flex-col items-center justify-center px-6 py-4">
        <div className="w-full max-w-[340px] rounded-3xl bg-white p-5 shadow-[0_0_80px_rgba(255,255,255,0.12)]">
          {qrDataUrl ? (
            <img
              src={qrDataUrl}
              alt={`QR code to join ride ${code}`}
              className="aspect-square w-full object-contain"
              style={{ imageRendering: 'pixelated' }}
            />
          ) : (
            <div className="flex aspect-square w-full items-center justify-center text-sm font-medium text-neutral-500">
              Generating QR...
            </div>
          )}
        </div>

        <p className="mt-6 text-xs font-medium tracking-wider text-[#9AA4B2]">
          Scan with any phone camera, or enter code
        </p>

        <div
          className="mt-2 font-mono-code text-5xl sm:text-6xl font-bold tracking-[0.16em] text-white tabular-nums select-all"
          aria-label={`Join code ${code}`}
        >
          {formatCodeSpaced(code)}
        </div>

        <div className="mt-8 grid w-full max-w-[360px] grid-cols-2 gap-3">
          <button
            type="button"
            onClick={() => void copyValue(code, 'code')}
            className="flex h-14 items-center justify-center gap-2 rounded-2xl border border-white/15 bg-[#14181E] px-4 text-sm font-semibold text-white transition-colors hover:bg-[#1C2129] active:scale-[0.98]"
          >
            {copied === 'code' ? <Check size={18} className="text-[#FF6B1A]" /> : <Copy size={18} />}
            <span>{copied === 'code' ? 'Copied' : 'Copy code'}</span>
          </button>

          <button
            type="button"
            onClick={() => void handleNativeShare()}
            className="flex h-14 items-center justify-center gap-2 rounded-2xl bg-[#F4F6F8] px-4 text-sm font-bold text-[#0B0D10] transition-colors hover:bg-white active:scale-[0.98]"
          >
            {copied === 'link' ? <Check size={18} /> : <Share2 size={18} />}
            <span>{copied === 'link' ? 'Link copied' : 'Share link'}</span>
          </button>
        </div>
      </div>

      <div className="px-6 pb-6">
        <button
          type="button"
          onClick={onClose}
          className="flex h-14 w-full max-w-[360px] mx-auto items-center justify-center rounded-2xl border border-white/15 bg-[#14181E] text-base font-semibold text-white hover:bg-[#1C2129]"
        >
          Back to ride map
        </button>
      </div>
    </div>
  );
}
