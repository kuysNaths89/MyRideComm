import { AlertTriangle, Fuel, PauseCircle, CheckCircle2, Users, X } from 'lucide-react';
import { PRESET_OPTIONS, type PresetKind, type PresetMessage } from '../../shared/types.ts';
import { formatTimeAgo } from '../utils/geo.ts';

interface PresetsSheetProps {
  recentPresets: PresetMessage[];
  onSend: (kind: PresetKind) => void;
  onClose: () => void;
}

function PresetIcon({ kind }: { kind: PresetKind }) {
  switch (kind) {
    case 'fuel':
      return <Fuel size={22} />;
    case 'wait':
      return <PauseCircle size={22} />;
    case 'hazard':
      return <AlertTriangle size={22} />;
    case 'pullover':
      return <PauseCircle size={22} />;
    case 'regroup':
      return <Users size={22} />;
    case 'allgood':
      return <CheckCircle2 size={22} />;
  }
}

export function PresetsSheet({ recentPresets, onSend, onClose }: PresetsSheetProps) {
  return (
    <div
      className="fixed inset-0 z-50 flex flex-col justify-end bg-black/70 backdrop-blur-sm"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Quick ride messages"
    >
      <div
        className="w-full max-w-xl mx-auto rounded-t-3xl border-t border-white/12 bg-[#14181E] px-5 pt-3 pb-8 pb-safe"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-white/20" />
        <div className="flex items-center justify-between mb-4">
          <div>
            <h2 className="font-display text-2xl font-bold tracking-wide text-white leading-none">
              Quick Callouts
            </h2>
            <p className="mt-1 text-xs text-[#9AA4B2]">
              One-tap alert sent to every rider when voice is cut out
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close callouts"
            className="flex h-11 w-11 items-center justify-center rounded-xl border border-white/12 bg-[#1C2129] text-white"
          >
            <X size={20} />
          </button>
        </div>

        <div className="grid grid-cols-2 gap-3">
          {PRESET_OPTIONS.map((opt) => (
            <button
              key={opt.kind}
              type="button"
              onClick={() => {
                onSend(opt.kind);
                onClose();
              }}
              className={`flex min-h-[72px] flex-col items-start justify-center gap-1.5 rounded-2xl border px-4 py-3 text-left transition-colors active:scale-[0.98] ${
                opt.urgent
                  ? 'border-[#FF6B1A]/40 bg-[#FF6B1A]/12 text-[#F4F6F8] hover:bg-[#FF6B1A]/20'
                  : 'border-white/12 bg-[#1C2129] text-[#F4F6F8] hover:bg-white/12'
              }`}
            >
              <span className={opt.urgent ? 'text-[#FF6B1A]' : 'text-[#9AA4B2]'}>
                <PresetIcon kind={opt.kind} />
              </span>
              <span className="text-sm font-semibold leading-tight">{opt.label}</span>
            </button>
          ))}
        </div>

        {recentPresets.length > 0 && (
          <div className="mt-6 border-t border-white/10 pt-4">
            <h3 className="text-xs font-semibold text-[#9AA4B2] mb-2">Recent</h3>
            <ul className="max-h-36 space-y-2 overflow-y-auto">
              {recentPresets.slice(0, 6).map((msg) => (
                <li
                  key={msg.id}
                  className="flex items-center justify-between gap-3 text-sm"
                >
                  <span className="truncate text-[#F4F6F8]">
                    <span className="font-semibold">{msg.riderName}</span>
                    <span className="text-[#9AA4B2]"> · {msg.label}</span>
                  </span>
                  <span className="shrink-0 text-xs text-[#9AA4B2] tabular-nums">
                    {formatTimeAgo(msg.sentAt)}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}
