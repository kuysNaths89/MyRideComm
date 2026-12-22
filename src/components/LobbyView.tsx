import { useState } from 'react';
import { Bike, Navigation, QrCode, ArrowRight, Volume2 } from 'lucide-react';
import type { Destination, TravelMode } from '../../shared/types.ts';
import { DestinationPicker } from './DestinationPicker.tsx';
import { QrScannerModal } from './QrScannerModal.tsx';

interface LobbyViewProps {
  initialJoinCode?: string;
  initialRiderName: string;
  onStartRide: (params: {
    riderName: string;
    rideName: string;
    travelMode: TravelMode;
    destination: Destination | null;
  }) => Promise<void>;
  onJoinRide: (params: { riderName: string; code: string }) => Promise<void>;
  busy: boolean;
  error: string | null;
  onClearError: () => void;
}

export function LobbyView({
  initialJoinCode = '',
  initialRiderName,
  onStartRide,
  onJoinRide,
  busy,
  error,
  onClearError,
}: LobbyViewProps) {
  const [mode, setMode] = useState<'join' | 'start'>(initialJoinCode ? 'join' : 'start');
  const [riderName, setRiderName] = useState(initialRiderName);
  const [rideName, setRideName] = useState('');
  const [travelMode, setTravelMode] = useState<TravelMode>('DRIVING');
  const [destination, setDestination] = useState<Destination | null>(null);
  const [joinCode, setJoinCode] = useState(initialJoinCode.toUpperCase().slice(0, 6));
  const [scannerOpen, setScannerOpen] = useState(false);

  const handleStart = (e: React.FormEvent) => {
    e.preventDefault();
    onClearError();
    void onStartRide({
      riderName: riderName.trim() || 'Leader',
      rideName: rideName.trim() || (destination ? `Ride to ${destination.name}` : 'Group Ride'),
      travelMode,
      destination,
    });
  };

  const handleJoin = (e: React.FormEvent) => {
    e.preventDefault();
    onClearError();
    void onJoinRide({
      riderName: riderName.trim() || 'Rider',
      code: joinCode.trim().toUpperCase(),
    });
  };

  return (
    <div className="min-h-full w-full bg-[#0B0D10] text-[#F4F6F8] flex flex-col pt-safe pb-safe">
      {/* Compact single-row brand mark */}
      <header className="flex items-center justify-between px-5 pt-5 pb-3 max-w-2xl w-full mx-auto">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-[#FF6B1A] text-[#0B0D10]">
            <Navigation size={19} strokeWidth={2.5} />
          </div>
          <span className="font-display text-3xl font-extrabold tracking-wide text-white leading-none">
            Packline
          </span>
        </div>
        <button
          type="button"
          onClick={() => setScannerOpen(true)}
          className="flex min-h-[44px] items-center gap-2 rounded-xl border border-white/15 bg-[#14181E] px-3.5 text-sm font-semibold text-white hover:bg-[#1C2129] whitespace-nowrap"
        >
          <QrCode size={18} />
          <span>Scan QR</span>
        </button>
      </header>

      <main className="flex-1 flex flex-col justify-center px-5 py-6 max-w-2xl w-full mx-auto">
        <div className="mb-7">
          <h1 className="font-display text-5xl sm:text-6xl font-extrabold tracking-tight text-white leading-[0.95] text-balance">
            Ride together. Talk hands-free.
          </h1>
          <p className="mt-3 text-base text-[#9AA4B2] max-w-md">
            One shared destination, live pack map, and hands-free voice with push-to-talk
            override.
          </p>
        </div>

        {/* Mode segmented control */}
        <div className="grid grid-cols-2 gap-1 rounded-2xl bg-[#14181E] p-1 mb-5">
          <button
            type="button"
            onClick={() => {
              setMode('start');
              onClearError();
            }}
            className={`min-h-[48px] rounded-xl text-sm font-bold transition-colors ${
              mode === 'start' ? 'bg-[#F4F6F8] text-[#0B0D10]' : 'text-[#9AA4B2] hover:text-white'
            }`}
          >
            Start a ride
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('join');
              onClearError();
            }}
            className={`min-h-[48px] rounded-xl text-sm font-bold transition-colors ${
              mode === 'join' ? 'bg-[#F4F6F8] text-[#0B0D10]' : 'text-[#9AA4B2] hover:text-white'
            }`}
          >
            Join a ride
          </button>
        </div>

        {error && (
          <div
            role="alert"
            className="mb-4 rounded-xl border border-red-500/40 bg-red-950/50 px-4 py-3 text-sm text-red-200"
          >
            {error}
          </div>
        )}

        {mode === 'start' ? (
          <form onSubmit={handleStart} className="space-y-4">
            <div>
              <label
                htmlFor="leader-name"
                className="mb-1.5 block text-xs font-semibold text-[#9AA4B2]"
              >
                Your rider name
              </label>
              <input
                id="leader-name"
                type="text"
                maxLength={28}
                value={riderName}
                onChange={(e) => setRiderName(e.target.value)}
                placeholder="e.g. Marco"
                className="h-14 w-full rounded-xl border border-white/15 bg-[#14181E] px-4 text-base text-white placeholder:text-[#9AA4B2]/60 focus:border-[#FF6B1A] focus:outline-none"
              />
            </div>

            <div>
              <span className="mb-1.5 block text-xs font-semibold text-[#9AA4B2]">
                Shared destination (you can also set or change it on the map)
              </span>
              <DestinationPicker
                currentDestination={destination}
                onSelect={setDestination}
                placeholder="Search destination or stop"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="ride-title"
                  className="mb-1.5 block text-xs font-semibold text-[#9AA4B2]"
                >
                  Ride name (optional)
                </label>
                <input
                  id="ride-title"
                  type="text"
                  maxLength={50}
                  value={rideName}
                  onChange={(e) => setRideName(e.target.value)}
                  placeholder="e.g. Sunday Coast Loop"
                  className="h-14 w-full rounded-xl border border-white/15 bg-[#14181E] px-4 text-base text-white placeholder:text-[#9AA4B2]/60 focus:border-[#FF6B1A] focus:outline-none"
                />
              </div>

              <div>
                <span className="mb-1.5 block text-xs font-semibold text-[#9AA4B2]">
                  Ride type
                </span>
                <div className="grid grid-cols-2 gap-1 rounded-xl border border-white/15 bg-[#14181E] p-1 h-14">
                  <button
                    type="button"
                    onClick={() => setTravelMode('DRIVING')}
                    className={`flex items-center justify-center gap-1.5 rounded-lg text-sm font-semibold transition-colors ${
                      travelMode === 'DRIVING'
                        ? 'bg-[#1C2129] text-white'
                        : 'text-[#9AA4B2] hover:text-white'
                    }`}
                  >
                    <Navigation size={15} />
                    <span>Moto</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setTravelMode('BICYCLING')}
                    className={`flex items-center justify-center gap-1.5 rounded-lg text-sm font-semibold transition-colors ${
                      travelMode === 'BICYCLING'
                        ? 'bg-[#1C2129] text-white'
                        : 'text-[#9AA4B2] hover:text-white'
                    }`}
                  >
                    <Bike size={16} />
                    <span>Bike</span>
                  </button>
                </div>
              </div>
            </div>

            <button
              type="submit"
              disabled={busy}
              className="mt-2 flex h-16 w-full items-center justify-center gap-3 rounded-2xl bg-[#FF6B1A] px-6 text-lg font-extrabold text-[#0B0D10] transition-colors hover:bg-[#FF7E36] active:scale-[0.99] disabled:opacity-60"
            >
              <Volume2 size={22} />
              <span>{busy ? 'Starting ride...' : 'Start Ride & Enable Audio'}</span>
              <ArrowRight size={20} />
            </button>
          </form>
        ) : (
          <form onSubmit={handleJoin} className="space-y-4">
            <div>
              <label
                htmlFor="join-code"
                className="mb-1.5 block text-xs font-semibold text-[#9AA4B2]"
              >
                6-character ride code
              </label>
              <input
                id="join-code"
                type="text"
                maxLength={6}
                autoCapitalize="characters"
                autoComplete="off"
                value={joinCode}
                onChange={(e) =>
                  setJoinCode(
                    e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6)
                  )
                }
                placeholder="K7M4P2"
                className="h-16 w-full rounded-xl border border-white/15 bg-[#14181E] px-4 text-center font-mono-code text-3xl font-bold tracking-[0.22em] text-white placeholder:text-[#9AA4B2]/35 focus:border-[#FF6B1A] focus:outline-none uppercase"
              />
            </div>

            <div>
              <label
                htmlFor="join-name"
                className="mb-1.5 block text-xs font-semibold text-[#9AA4B2]"
              >
                Your rider name
              </label>
              <input
                id="join-name"
                type="text"
                maxLength={28}
                value={riderName}
                onChange={(e) => setRiderName(e.target.value)}
                placeholder="e.g. Elena"
                className="h-14 w-full rounded-xl border border-white/15 bg-[#14181E] px-4 text-base text-white placeholder:text-[#9AA4B2]/60 focus:border-[#FF6B1A] focus:outline-none"
              />
            </div>

            <button
              type="submit"
              disabled={busy || joinCode.trim().length < 4}
              className="mt-2 flex h-16 w-full items-center justify-center gap-3 rounded-2xl bg-[#FF6B1A] px-6 text-lg font-extrabold text-[#0B0D10] transition-colors hover:bg-[#FF7E36] active:scale-[0.99] disabled:opacity-50"
            >
              <Volume2 size={22} />
              <span>{busy ? 'Joining...' : 'Join Ride & Enable Audio'}</span>
              <ArrowRight size={20} />
            </button>

            <button
              type="button"
              onClick={() => setScannerOpen(true)}
              className="flex h-14 w-full items-center justify-center gap-2 rounded-2xl border border-white/15 bg-[#14181E] text-sm font-semibold text-white hover:bg-[#1C2129]"
            >
              <QrCode size={18} />
              <span>Scan leader’s QR code instead</span>
            </button>
          </form>
        )}

        <p className="mt-6 text-center text-xs text-[#9AA4B2]">
          Audio starts on your tap so the voice intercom plays reliably without browser blocks.
        </p>
      </main>

      {scannerOpen && (
        <QrScannerModal
          onCodeDetected={(code) => {
            setScannerOpen(false);
            setJoinCode(code);
            setMode('join');
            onClearError();
          }}
          onSwitchToManual={() => {
            setScannerOpen(false);
            setMode('join');
          }}
          onClose={() => setScannerOpen(false)}
        />
      )}
    </div>
  );
}
