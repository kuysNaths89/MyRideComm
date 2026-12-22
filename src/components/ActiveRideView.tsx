import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Compass,
  Crosshair,
  Flag,
  LogOut,
  Maximize2,
  MessageSquareWarning,
  Mic,
  MicOff,
  Pencil,
  Power,
  QrCode,
  Radio,
  Users,
  Volume2,
  X,
} from 'lucide-react';
import type {
  Destination,
  LatLng,
  PresetMessage,
  RideState,
  RiderState,
} from '../../shared/types.ts';
import type { ConnectionStatus } from '../hooks/useRideSocket.ts';
import { VoiceMeshController, type VoiceStateSnapshot } from '../utils/audio.ts';
import {
  bearingDegrees,
  compassDirection,
  formatCodeSpaced,
  formatDistance,
  formatEta,
  formatSpeed,
  haversineMeters,
  requestWakeLock,
} from '../utils/geo.ts';
import { DestinationPicker } from './DestinationPicker.tsx';
import { InviteSheet } from './InviteSheet.tsx';
import { PresetsSheet } from './PresetsSheet.tsx';
import { RideMap, type RouteSummary } from './RideMap.tsx';

interface ActiveRideViewProps {
  ride: RideState;
  selfId: string;
  selfName: string;
  connectionStatus: ConnectionStatus;
  selfLocation: {
    lat: number;
    lng: number;
    heading: number | null;
    speed: number | null;
    accuracy: number | null;
  } | null;
  gpsError: string | null;
  audioUnlocked: boolean;
  voiceController: VoiceMeshController;
  voiceState: VoiceStateSnapshot;
  toastText: string | null;
  activePresetBanner: PresetMessage | null;
  onUnlockAudio: () => void;
  onDismissPresetBanner: () => void;
  onSendDestination: (dest: Destination) => void;
  onSendPreset: Parameters<typeof PresetsSheet>[0]['onSend'];
  onEndRide: () => void;
  onLeaveRide: () => void;
}

export function ActiveRideView({
  ride,
  selfId,
  connectionStatus,
  selfLocation,
  gpsError,
  audioUnlocked,
  voiceController,
  voiceState,
  toastText,
  activePresetBanner,
  onUnlockAudio,
  onDismissPresetBanner,
  onSendDestination,
  onSendPreset,
  onEndRide,
  onLeaveRide,
}: ActiveRideViewProps) {
  const isLeader = ride.leaderId === selfId;

  const [inviteOpen, setInviteOpen] = useState(false);
  const [presetsOpen, setPresetsOpen] = useState(false);
  const [rosterOpen, setRosterOpen] = useState(false);
  const [destEditOpen, setDestEditOpen] = useState(false);
  const [pickOnMap, setPickOnMap] = useState(false);
  const [confirmEndOpen, setConfirmEndOpen] = useState(false);
  const [routeSummary, setRouteSummary] = useState<RouteSummary | null>(null);
  const [cameraCommand, setCameraCommand] = useState<{
    type: 'self' | 'pack' | 'destination';
    seq: number;
  } | null>(null);
  const wakeLockRef = useRef<WakeLockSentinel | null>(null);

  // Keep phone screen awake while riding
  useEffect(() => {
    let active = true;
    const acquire = async () => {
      const lock = await requestWakeLock();
      if (!active) {
        lock?.release().catch(() => {});
      } else {
        wakeLockRef.current = lock;
      }
    };
    void acquire();
    const onVis = () => {
      if (document.visibilityState === 'visible') {
        void acquire();
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', onVis);
      wakeLockRef.current?.release().catch(() => {});
    };
  }, []);

  // Push-to-talk Spacebar support on desktop keyboards
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || e.repeat) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      e.preventDefault();
      if (!audioUnlocked) onUnlockAudio();
      voiceController.setPtt(true);
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code !== 'Space') return;
      voiceController.setPtt(false);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [voiceController, audioUnlocked, onUnlockAudio]);

  const handlePttStart = useCallback(
    (e: React.PointerEvent) => {
      e.preventDefault();
      (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
      if (!audioUnlocked) onUnlockAudio();
      voiceController.setPtt(true);
    },
    [voiceController, audioUnlocked, onUnlockAudio]
  );

  const handlePttEnd = useCallback(
    (e: React.PointerEvent) => {
      e.preventDefault();
      voiceController.setPtt(false);
    },
    [voiceController]
  );

  const handleMapPick = useCallback(
    (latLng: LatLng) => {
      setPickOnMap(false);
      onSendDestination({
        name: 'Pinned Destination',
        address: `${latLng.lat.toFixed(4)}, ${latLng.lng.toFixed(4)}`,
        lat: latLng.lat,
        lng: latLng.lng,
      });
    },
    [onSendDestination]
  );

  const handleSelectRider = useCallback(
    (rider: RiderState) => {
      if (rider.id === selfId) {
        setCameraCommand((prev) => ({ type: 'self', seq: (prev?.seq ?? 0) + 1 }));
      } else {
        setRosterOpen(true);
      }
    },
    [selfId]
  );

  const onlineRiders = useMemo(
    () => ride.riders.filter((r) => r.online),
    [ride.riders]
  );

  const activeSpeakers = useMemo(() => {
    return ride.riders.filter((r) => {
      if (r.id === selfId) return voiceState.speaking || voiceState.ptt;
      return r.online && (r.speaking || r.ptt);
    });
  }, [ride.riders, selfId, voiceState.speaking, voiceState.ptt]);

  // Distance & bearing fallback when Routes API is unavailable or calculating
  const navReadout = useMemo(() => {
    if (!ride.destination) return null;
    if (!selfLocation) {
      return { distance: '—', bearing: '', eta: '' };
    }
    const straightMeters = haversineMeters(selfLocation, ride.destination);
    const deg = bearingDegrees(selfLocation, ride.destination);
    const dir = compassDirection(deg);
    if (routeSummary && routeSummary.distanceMeters > 0) {
      return {
        distance: formatDistance(routeSummary.distanceMeters),
        bearing: dir,
        eta: formatEta(routeSummary.durationMillis),
      };
    }
    return {
      distance: formatDistance(straightMeters),
      bearing: dir,
      eta: '',
    };
  }, [ride.destination, selfLocation, routeSummary]);

  const triggerCamera = (type: 'self' | 'pack' | 'destination') => {
    setCameraCommand((prev) => ({ type, seq: (prev?.seq ?? 0) + 1 }));
  };

  return (
    <div className="relative flex h-full w-full flex-col overflow-hidden bg-[#0B0D10] text-[#F4F6F8]">
      {/* Full-bleed dark map canvas */}
      <div className="absolute inset-0">
        <RideMap
          riders={ride.riders}
          selfId={selfId}
          selfLocation={selfLocation}
          destination={ride.destination}
          travelMode={ride.travelMode}
          pickMode={pickOnMap}
          cameraCommand={cameraCommand}
          onMapPickDestination={handleMapPick}
          onRouteSummary={setRouteSummary}
          onSelectRider={handleSelectRider}
        />
      </div>

      {/* Top high-contrast HUD: Destination, Distance, ETA, Invite, End/Leave */}
      <header className="relative z-20 flex flex-col gap-2 px-3 pt-3 pt-safe pointer-events-none">
        <div className="flex items-start justify-between gap-2">
          {/* Destination & Nav Readout Card */}
          <div className="pointer-events-auto min-w-0 flex-1 max-w-md rounded-2xl border border-white/12 bg-[#0B0D10]/90 px-3.5 py-2.5 backdrop-blur-md shadow-xl">
            {destEditOpen && isLeader ? (
              <DestinationPicker
                currentDestination={ride.destination}
                origin={selfLocation}
                compact
                onSelect={(dest) => {
                  onSendDestination(dest);
                  setDestEditOpen(false);
                  setPickOnMap(false);
                }}
                onPickOnMap={() => {
                  setDestEditOpen(false);
                  setPickOnMap(true);
                }}
                onClose={() => setDestEditOpen(false)}
              />
            ) : (
              <button
                type="button"
                onClick={() => {
                  if (isLeader) setDestEditOpen(true);
                  else if (ride.destination) triggerCamera('destination');
                }}
                className="flex w-full items-center gap-3 text-left"
              >
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#FF6B1A] text-[#0B0D10]">
                  <Flag size={18} strokeWidth={2.5} />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-sm font-bold text-white leading-tight">
                      {ride.destination ? ride.destination.name : 'Set shared destination'}
                    </span>
                    {isLeader && (
                      <Pencil size={12} className="shrink-0 text-[#9AA4B2]" />
                    )}
                  </div>
                  {navReadout ? (
                    <div className="mt-0.5 flex items-baseline gap-2 font-display tabular-nums">
                      <span className="text-2xl font-extrabold leading-none text-white">
                        {navReadout.distance}
                      </span>
                      {navReadout.bearing && (
                        <span className="text-sm font-bold text-[#FF6B1A]">
                          {navReadout.bearing}
                        </span>
                      )}
                      {navReadout.eta && (
                        <span className="text-sm font-semibold text-[#9AA4B2]">
                          · {navReadout.eta}
                        </span>
                      )}
                    </div>
                  ) : (
                    <div className="text-xs text-[#9AA4B2]">
                      {isLeader ? 'Tap to search or pin destination' : 'Waiting for leader'}
                    </div>
                  )}
                </div>
              </button>
            )}
          </div>

          {/* Right compact actions: Invite QR + End/Leave */}
          <div className="pointer-events-auto flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setInviteOpen(true)}
              aria-label="Show invite QR code"
              className="flex h-12 items-center gap-2 rounded-2xl border border-white/15 bg-[#0B0D10]/90 px-3.5 text-sm font-bold text-white backdrop-blur-md shadow-xl hover:border-[#FF6B1A]"
            >
              <QrCode size={18} />
              <span className="hidden sm:inline font-mono-code tracking-wider">
                {formatCodeSpaced(ride.code)}
              </span>
            </button>

            <button
              type="button"
              onClick={() => (isLeader ? setConfirmEndOpen(true) : onLeaveRide())}
              aria-label={isLeader ? 'End ride' : 'Leave ride'}
              className="flex h-12 w-12 items-center justify-center rounded-2xl border border-white/15 bg-[#0B0D10]/90 text-[#9AA4B2] backdrop-blur-md shadow-xl hover:border-red-400/50 hover:text-red-300"
            >
              {isLeader ? <Power size={18} /> : <LogOut size={18} />}
            </button>
          </div>
        </div>

        {/* Conditional live alerts: reconnecting, audio locked, GPS warning, or preset callout */}
        {connectionStatus === 'reconnecting' && (
          <div className="pointer-events-auto mx-auto rounded-xl border border-amber-400/40 bg-amber-950/90 px-3.5 py-2 text-xs font-semibold text-amber-100 backdrop-blur-md">
            Signal lost — reconnecting to ride and voice automatically...
          </div>
        )}

        {!audioUnlocked && (
          <button
            type="button"
            onClick={onUnlockAudio}
            className="pointer-events-auto mx-auto flex min-h-[44px] items-center gap-2 rounded-xl bg-[#FF6B1A] px-4 py-2 text-sm font-bold text-[#0B0D10] shadow-xl"
          >
            <Volume2 size={18} />
            <span>Tap to enable voice audio</span>
          </button>
        )}

        {activePresetBanner && (
          <div
            role="status"
            className="pointer-events-auto mx-auto flex max-w-md w-full items-center justify-between gap-3 rounded-2xl border border-[#FF6B1A]/60 bg-[#0B0D10]/95 px-4 py-3 shadow-2xl backdrop-blur-md"
          >
            <div className="flex min-w-0 items-center gap-2.5">
              <AlertTriangle size={18} className="shrink-0 text-[#FF6B1A]" />
              <div className="min-w-0">
                <div className="truncate text-sm font-bold text-white">
                  {activePresetBanner.riderName}: {activePresetBanner.label}
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={onDismissPresetBanner}
              aria-label="Dismiss alert"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[#9AA4B2] hover:bg-white/10 hover:text-white"
            >
              <X size={16} />
            </button>
          </div>
        )}

        {toastText && !activePresetBanner && (
          <div className="pointer-events-none mx-auto rounded-xl border border-white/12 bg-[#0B0D10]/90 px-3.5 py-1.5 text-xs font-medium text-[#F4F6F8] backdrop-blur-md">
            {toastText}
          </div>
        )}

        {gpsError && connectionStatus === 'connected' && (
          <div className="pointer-events-none mx-auto rounded-lg bg-[#0B0D10]/80 px-3 py-1 text-[11px] text-[#9AA4B2]">
            {gpsError}
          </div>
        )}
      </header>

      {/* Desktop docked left-side rider roster panel */}
      <aside className="pointer-events-auto hidden lg:flex absolute left-3 top-[104px] z-20 w-64 max-h-[calc(100vh-220px)] flex-col rounded-2xl border border-white/12 bg-[#0B0D10]/88 backdrop-blur-md shadow-xl overflow-hidden">
        <div className="flex items-center justify-between border-b border-white/10 px-4 py-3">
          <div>
            <div className="text-xs font-semibold text-[#9AA4B2] truncate max-w-[160px]">
              {ride.name}
            </div>
            <div className="font-display text-xl font-bold text-white leading-tight tabular-nums">
              {onlineRiders.length} Riding
            </div>
          </div>
          {selfLocation?.speed != null && (
            <div className="text-right font-display tabular-nums">
              <div className="text-2xl font-extrabold leading-none text-white">
                {formatSpeed(selfLocation.speed)}
              </div>
              <div className="text-[10px] font-semibold text-[#9AA4B2]">mph</div>
            </div>
          )}
        </div>

        <ul className="flex-1 divide-y divide-white/8 overflow-y-auto px-2 py-1">
          {ride.riders.map((rider) => {
            const isSelf = rider.id === selfId;
            const talking = isSelf
              ? voiceState.speaking || voiceState.ptt
              : rider.online && (rider.speaking || rider.ptt);
            const distFromSelf =
              !isSelf && selfLocation && rider.lat != null && rider.lng != null
                ? formatDistance(haversineMeters(selfLocation, { lat: rider.lat, lng: rider.lng }))
                : null;
            return (
              <li
                key={rider.id}
                className="flex items-center gap-2.5 px-2 py-2.5"
              >
                <div
                  className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-sm font-display font-extrabold text-[#0B0D10] ${
                    talking
                      ? 'ring-3 ring-[#FF6B1A]'
                      : rider.online
                      ? ''
                      : 'opacity-40'
                  }`}
                  style={{ backgroundColor: isSelf ? '#F4F6F8' : rider.color }}
                >
                  {rider.name.charAt(0).toUpperCase()}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-sm font-semibold text-white">
                      {isSelf ? `${rider.name} (You)` : rider.name}
                    </span>
                  </div>
                  <div className="truncate text-[11px] text-[#9AA4B2] tabular-nums">
                    {talking ? (
                      <span className="font-semibold text-[#FF6B1A]">
                        {rider.ptt || (isSelf && voiceState.ptt) ? 'PTT talking' : 'Talking'}
                      </span>
                    ) : !rider.online ? (
                      'Reconnecting...'
                    ) : rider.role === 'leader' ? (
                      'Leader'
                    ) : distFromSelf ? (
                      `${distFromSelf} away`
                    ) : (
                      'Connected'
                    )}
                  </div>
                </div>
                {(rider.muted || (isSelf && voiceState.muted)) && !talking && (
                  <MicOff size={14} className="shrink-0 text-[#9AA4B2]" />
                )}
              </li>
            );
          })}
        </ul>
      </aside>

      {/* Bottom map controls & ALWAYS-REACHABLE oversized Push-to-Talk thumb zone */}
      <div className="relative z-20 mt-auto flex flex-col pb-safe">
        <div className="pointer-events-none flex items-end justify-between gap-3 px-3 pb-4">
          {/* Left side: Roster toggle (mobile), Map camera controls, Mic mute & Quick Callout */}
          <div className="pointer-events-auto flex flex-col gap-2">
            {/* Active speaker badge when roster collapsed on mobile */}
            <button
              type="button"
              onClick={() => setRosterOpen(true)}
              className={`lg:hidden flex h-12 items-center gap-2 rounded-2xl border px-3.5 text-sm font-semibold backdrop-blur-md shadow-xl transition-colors ${
                activeSpeakers.length > 0
                  ? 'border-[#FF6B1A] bg-[#FF6B1A] text-[#0B0D10]'
                  : 'border-white/15 bg-[#0B0D10]/90 text-white'
              }`}
            >
              {activeSpeakers.length > 0 ? (
                <>
                  <Radio size={18} />
                  <span className="max-w-[120px] truncate">
                    {activeSpeakers[0].id === selfId ? 'You' : activeSpeakers[0].name}
                  </span>
                </>
              ) : (
                <>
                  <Users size={18} />
                  <span className="tabular-nums">{onlineRiders.length}</span>
                </>
              )}
            </button>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  if (!audioUnlocked) {
                    onUnlockAudio();
                    return;
                  }
                  voiceController.setMuted(!voiceState.muted);
                }}
                aria-label={voiceState.muted ? 'Unmute open mic' : 'Mute open mic'}
                className={`flex h-14 w-14 items-center justify-center rounded-2xl border backdrop-blur-md shadow-xl transition-colors ${
                  voiceState.muted || voiceState.micPermission === 'denied'
                    ? 'border-white/15 bg-[#14181E]/95 text-[#9AA4B2]'
                    : 'border-white/25 bg-[#0B0D10]/90 text-white'
                }`}
              >
                {voiceState.muted || voiceState.micPermission === 'denied' ? (
                  <MicOff size={22} />
                ) : (
                  <Mic size={22} />
                )}
              </button>

              <button
                type="button"
                onClick={() => setPresetsOpen(true)}
                aria-label="Send quick ride message"
                className="flex h-14 w-14 items-center justify-center rounded-2xl border border-white/15 bg-[#0B0D10]/90 text-white backdrop-blur-md shadow-xl hover:border-[#FF6B1A]"
              >
                <MessageSquareWarning size={22} />
              </button>

              <button
                type="button"
                onClick={() => triggerCamera('pack')}
                aria-label="Fit entire group on map"
                className="flex h-14 w-14 items-center justify-center rounded-2xl border border-white/15 bg-[#0B0D10]/90 text-white backdrop-blur-md shadow-xl hover:border-white/40"
              >
                <Maximize2 size={20} />
              </button>

              {selfLocation && (
                <button
                  type="button"
                  onClick={() => triggerCamera('self')}
                  aria-label="Center on my location"
                  className="hidden sm:flex h-14 w-14 items-center justify-center rounded-2xl border border-white/15 bg-[#0B0D10]/90 text-white backdrop-blur-md shadow-xl hover:border-white/40"
                >
                  <Crosshair size={20} />
                </button>
              )}
            </div>
          </div>

          {/* Right side: OVERSIZED Push-to-Talk thumb button (overrides open channel!) */}
          <div className="pointer-events-auto flex flex-col items-center gap-1.5">
            <button
              type="button"
              onPointerDown={handlePttStart}
              onPointerUp={handlePttEnd}
              onPointerCancel={handlePttEnd}
              onPointerLeave={handlePttEnd}
              onContextMenu={(e) => e.preventDefault()}
              aria-label="Hold to talk"
              aria-pressed={voiceState.ptt}
              className={`no-select relative flex h-[92px] w-[92px] sm:h-[100px] sm:w-[100px] flex-col items-center justify-center rounded-full border-2 transition-transform shadow-2xl ${
                voiceState.ptt
                  ? 'scale-105 border-[#FF6B1A] bg-[#FF6B1A] text-[#0B0D10]'
                  : voiceState.speaking
                  ? 'border-[#FF6B1A] bg-[#14181E]/95 text-[#FF6B1A]'
                  : 'border-white/25 bg-[#14181E]/95 text-white hover:border-[#FF6B1A]/70'
              }`}
            >
              {voiceState.ptt && (
                <span className="pointer-events-none absolute inset-0 rounded-full border-2 border-[#FF6B1A] animate-ptt-ring" />
              )}
              <Mic size={30} strokeWidth={2.4} />
              <span className="mt-0.5 font-display text-sm font-extrabold tracking-wider uppercase leading-none">
                {voiceState.ptt ? 'Talking' : 'Hold Talk'}
              </span>
            </button>
            <span className="rounded bg-[#0B0D10]/80 px-2 py-0.5 text-[10px] font-semibold text-[#9AA4B2] backdrop-blur-sm">
              {voiceState.micPermission === 'denied'
                ? 'Listen only'
                : voiceState.muted
                ? 'Mic muted · Hold to break in'
                : 'Open channel'}
            </span>
          </div>
        </div>
      </div>

      {/* Mobile Rider Roster Drawer */}
      {rosterOpen && (
        <div
          className="fixed inset-0 z-50 flex flex-col justify-end bg-black/70 backdrop-blur-sm lg:hidden"
          onClick={() => setRosterOpen(false)}
          role="dialog"
          aria-modal="true"
          aria-label="Riders in group"
        >
          <div
            className="w-full rounded-t-3xl border-t border-white/12 bg-[#14181E] px-5 pt-3 pb-8 pb-safe"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-white/20" />
            <div className="flex items-center justify-between mb-3">
              <div>
                <h2 className="font-display text-2xl font-bold text-white leading-none">
                  {onlineRiders.length} Riding Now
                </h2>
                <p className="mt-1 text-xs text-[#9AA4B2]">
                  {ride.name} · Code {formatCodeSpaced(ride.code)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setRosterOpen(false)}
                aria-label="Close riders list"
                className="flex h-11 w-11 items-center justify-center rounded-xl border border-white/12 bg-[#1C2129] text-white"
              >
                <X size={20} />
              </button>
            </div>
            <ul className="max-h-72 divide-y divide-white/8 overflow-y-auto">
              {ride.riders.map((rider) => {
                const isSelf = rider.id === selfId;
                const talking = isSelf
                  ? voiceState.speaking || voiceState.ptt
                  : rider.online && (rider.speaking || rider.ptt);
                const distFromSelf =
                  !isSelf && selfLocation && rider.lat != null && rider.lng != null
                    ? `${formatDistance(
                        haversineMeters(selfLocation, { lat: rider.lat, lng: rider.lng })
                      )} · ${compassDirection(
                        bearingDegrees(selfLocation, { lat: rider.lat, lng: rider.lng })
                      )}`
                    : null;
                return (
                  <li key={rider.id} className="flex items-center gap-3 py-3">
                    <div
                      className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full font-display text-lg font-extrabold text-[#0B0D10] ${
                        talking ? 'ring-3 ring-[#FF6B1A]' : !rider.online ? 'opacity-40' : ''
                      }`}
                      style={{ backgroundColor: isSelf ? '#F4F6F8' : rider.color }}
                    >
                      {rider.name.charAt(0).toUpperCase()}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-base font-semibold text-white">
                        {isSelf ? `${rider.name} (You)` : rider.name}
                      </div>
                      <div className="text-xs text-[#9AA4B2] tabular-nums">
                        {talking ? (
                          <span className="font-semibold text-[#FF6B1A]">Speaking now</span>
                        ) : !rider.online ? (
                          'Offline · Reconnecting'
                        ) : distFromSelf ? (
                          distFromSelf
                        ) : rider.role === 'leader' ? (
                          'Ride leader'
                        ) : (
                          'Connected'
                        )}
                      </div>
                    </div>
                    {rider.lat != null && rider.lng != null && !isSelf && (
                      <Compass size={16} className="text-[#9AA4B2]" />
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
      )}

      {/* Hero QR Invite Sheet */}
      {inviteOpen && (
        <InviteSheet
          code={ride.code}
          rideName={ride.name}
          destinationName={ride.destination?.name ?? null}
          riderCount={ride.riders.length}
          onClose={() => setInviteOpen(false)}
        />
      )}

      {/* Quick Preset Callouts Sheet */}
      {presetsOpen && (
        <PresetsSheet
          recentPresets={ride.presets}
          onSend={onSendPreset}
          onClose={() => setPresetsOpen(false)}
        />
      )}

      {/* Leader End Ride Confirmation Modal */}
      {confirmEndOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 px-5 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label="End ride confirmation"
        >
          <div className="w-full max-w-sm rounded-3xl border border-white/15 bg-[#14181E] p-6 shadow-2xl">
            <h2 className="font-display text-3xl font-bold text-white leading-tight">
              End ride for everyone?
            </h2>
            <p className="mt-2 text-sm text-[#9AA4B2]">
              Every rider will leave the live map and voice channel right away.
            </p>
            <div className="mt-6 grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => setConfirmEndOpen(false)}
                className="flex h-14 items-center justify-center rounded-2xl border border-white/15 bg-[#1C2129] text-sm font-semibold text-white"
              >
                Keep riding
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirmEndOpen(false);
                  onEndRide();
                }}
                className="flex h-14 items-center justify-center rounded-2xl bg-[#FF6B1A] text-sm font-extrabold text-[#0B0D10]"
              >
                End ride
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
