import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { APIProvider } from '@vis.gl/react-google-maps';
import { Flag } from 'lucide-react';
import type { Destination, PresetMessage, TravelMode } from '../shared/types.ts';
import { ActiveRideView } from './components/ActiveRideView.tsx';
import { LobbyView } from './components/LobbyView.tsx';
import { useRideSocket } from './hooks/useRideSocket.ts';
import { VoiceMeshController, type VoiceStateSnapshot } from './utils/audio.ts';
import { getOrCreateRiderId } from './utils/geo.ts';

const MAPS_API_KEY = (import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined) ?? '';
const SESSION_KEY = 'packline_active_ride';
const NAME_KEY = 'packline_rider_name';

interface StoredSession {
  code: string;
  riderName: string;
}

const DEFAULT_VOICE_STATE: VoiceStateSnapshot = {
  speaking: false,
  ptt: false,
  muted: false,
  micActive: false,
  micPermission: 'unknown',
  anyRemoteSpeaking: false,
  localLevel: 0,
  connectedPeers: [],
};

export default function App() {
  const riderId = useMemo(() => getOrCreateRiderId(), []);

  const [quotaExceeded, setQuotaExceeded] = useState(false);
  const [activeCode, setActiveCode] = useState<string | null>(() => {
    try {
      const saved = localStorage.getItem(SESSION_KEY);
      if (saved) {
        const parsed = JSON.parse(saved) as StoredSession;
        if (parsed.code) return parsed.code;
      }
    } catch {}
    return null;
  });

  const [urlRideCode] = useState<string>(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      return (params.get('ride') ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
    } catch {
      return '';
    }
  });

  const [riderName, setRiderName] = useState<string>(() => {
    try {
      return localStorage.getItem(NAME_KEY) || '';
    } catch {
      return '';
    }
  });

  const [busy, setBusy] = useState(false);
  const [lobbyError, setLobbyError] = useState<string | null>(null);
  const [audioUnlocked, setAudioUnlocked] = useState(false);
  const [voiceState, setVoiceState] = useState<VoiceStateSnapshot>(DEFAULT_VOICE_STATE);
  const [toastText, setToastText] = useState<string | null>(null);
  const [activePresetBanner, setActivePresetBanner] = useState<PresetMessage | null>(null);
  const [endedNotice, setEndedNotice] = useState<{ endedByName: string } | null>(null);

  const toastTimerRef = useRef<number | null>(null);
  const presetTimerRef = useRef<number | null>(null);
  const voiceControllerRef = useRef<VoiceMeshController | null>(null);
  const sendRawRef = useRef<(msg: Parameters<ReturnType<typeof useRideSocket>['sendRaw']>[0]) => void>(() => {});
  const sendVoiceStateRef = useRef<(v: { speaking: boolean; ptt: boolean; muted: boolean; micActive: boolean }) => void>(() => {});

  // Demo Key quota defense listener
  useEffect(() => {
    const onQuota = () => setQuotaExceeded(true);
    window.addEventListener('gmp-quota-exceeded', onQuota);
    return () => window.removeEventListener('gmp-quota-exceeded', onQuota);
  }, []);

  // Clear saved session if URL explicitly opens a different invite code
  useEffect(() => {
    if (urlRideCode && urlRideCode !== activeCode) {
      setActiveCode(null);
      try {
        localStorage.removeItem(SESSION_KEY);
      } catch {}
    }
  }, [urlRideCode, activeCode]);

  // Instantiate WebRTC voice controller once
  const voiceController = useMemo(() => {
    if (voiceControllerRef.current) return voiceControllerRef.current;
    const ctrl = new VoiceMeshController(riderId, {
      sendSignal: (sig) => {
        sendRawRef.current(sig);
      },
      onVoiceStateChange: (snapshot) => {
        setVoiceState(snapshot);
        sendVoiceStateRef.current({
          speaking: snapshot.speaking,
          ptt: snapshot.ptt,
          muted: snapshot.muted,
          micActive: snapshot.micActive,
        });
      },
    });
    voiceControllerRef.current = ctrl;
    return ctrl;
  }, [riderId]);

  useEffect(() => {
    return () => {
      voiceControllerRef.current?.destroy();
      voiceControllerRef.current = null;
    };
  }, []);

  const showToast = useCallback((text: string) => {
    setToastText(text);
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToastText(null), 3200);
  }, []);

  const handlePresetReceived = useCallback((preset: PresetMessage) => {
    setActivePresetBanner(preset);
    if (presetTimerRef.current !== null) window.clearTimeout(presetTimerRef.current);
    presetTimerRef.current = window.setTimeout(() => setActivePresetBanner(null), 8000);
  }, []);

  const handleRtcSignal = useCallback(
    (
      msg:
        | { type: 'rtc_offer'; fromRiderId: string; sdp: RTCSessionDescriptionInit }
        | { type: 'rtc_answer'; fromRiderId: string; sdp: RTCSessionDescriptionInit }
        | { type: 'rtc_ice'; fromRiderId: string; candidate: RTCIceCandidateInit }
    ) => {
      if (msg.type === 'rtc_offer') {
        void voiceController.handleOffer(msg.fromRiderId, msg.sdp);
      } else if (msg.type === 'rtc_answer') {
        void voiceController.handleAnswer(msg.fromRiderId, msg.sdp);
      } else {
        void voiceController.handleIce(msg.fromRiderId, msg.candidate);
      }
    },
    [voiceController]
  );

  const handleFatalError = useCallback((message: string) => {
    setActiveCode(null);
    setLobbyError(message);
    try {
      localStorage.removeItem(SESSION_KEY);
    } catch {}
  }, []);

  const handleRideEnded = useCallback(
    (endedByName: string) => {
      voiceController.setPtt(false);
      voiceController.syncPeers([]);
      setEndedNotice({ endedByName });
      try {
        localStorage.removeItem(SESSION_KEY);
      } catch {}
    },
    [voiceController]
  );

  const socket = useRideSocket({
    code: endedNotice ? null : activeCode,
    riderId,
    riderName: riderName || 'Rider',
    onRtcSignal: handleRtcSignal,
    onNotice: showToast,
    onPreset: handlePresetReceived,
    onRideEnded: handleRideEnded,
    onFatalError: handleFatalError,
  });

  useEffect(() => {
    sendRawRef.current = socket.sendRaw;
    sendVoiceStateRef.current = socket.sendVoiceState;
  });

  // Sync WebRTC peers whenever the online rider list changes
  const onlinePeerKey = useMemo(() => {
    if (!socket.ride) return '';
    return socket.ride.riders
      .filter((r) => r.online && r.id !== riderId)
      .map((r) => r.id)
      .sort()
      .join(',');
  }, [socket.ride, riderId]);

  useEffect(() => {
    const ids = onlinePeerKey ? onlinePeerKey.split(',') : [];
    voiceController.syncPeers(ids);
  }, [onlinePeerKey, voiceController]);

  const unlockAudio = useCallback(() => {
    setAudioUnlocked(true);
    void voiceController.unlockAndStartMic().then((perm) => {
      if (perm === 'denied') {
        showToast('Microphone blocked — you are in listen-only mode');
      }
    });
  }, [voiceController, showToast]);

  const persistSession = (code: string, name: string) => {
    try {
      localStorage.setItem(SESSION_KEY, JSON.stringify({ code, riderName: name }));
      localStorage.setItem(NAME_KEY, name);
      const url = new URL(window.location.href);
      url.searchParams.set('ride', code);
      window.history.replaceState({}, '', url.toString());
    } catch {}
  };

  const clearSession = () => {
    try {
      localStorage.removeItem(SESSION_KEY);
      const url = new URL(window.location.href);
      url.searchParams.delete('ride');
      window.history.replaceState({}, '', url.toString());
    } catch {}
  };

  const handleStartRide = async (params: {
    riderName: string;
    rideName: string;
    travelMode: TravelMode;
    destination: Destination | null;
  }) => {
    setBusy(true);
    setLobbyError(null);
    unlockAudio();
    try {
      const resp = await fetch('/api/rides', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          leaderId: riderId,
          leaderName: params.riderName,
          rideName: params.rideName,
          travelMode: params.travelMode,
          destination: params.destination,
        }),
      });
      const data = (await resp.json()) as { ride?: { code: string }; error?: string };
      if (!resp.ok || !data.ride?.code) {
        setLobbyError(data.error || 'Could not start ride. Try again.');
        return;
      }
      setEndedNotice(null);
      setRiderName(params.riderName);
      setActiveCode(data.ride.code);
      persistSession(data.ride.code, params.riderName);
    } catch {
      setLobbyError('Network error starting ride. Check your connection.');
    } finally {
      setBusy(false);
    }
  };

  const handleJoinRide = async (params: { riderName: string; code: string }) => {
    setBusy(true);
    setLobbyError(null);
    unlockAudio();
    const cleanCode = params.code.toUpperCase().replace(/[^A-Z0-9]/g, '');
    try {
      const resp = await fetch(`/api/rides/${encodeURIComponent(cleanCode)}`);
      const data = (await resp.json()) as {
        code?: string;
        status?: string;
        error?: string;
      };
      if (!resp.ok || !data.code) {
        setLobbyError(data.error || 'Ride not found. Check the code.');
        return;
      }
      if (data.status === 'ended') {
        setLobbyError('That ride has already ended.');
        return;
      }
      setEndedNotice(null);
      setRiderName(params.riderName);
      setActiveCode(data.code);
      persistSession(data.code, params.riderName);
    } catch {
      setLobbyError('Network error joining ride. Check your connection.');
    } finally {
      setBusy(false);
    }
  };

  const handleLeaveToLobby = () => {
    socket.leaveRide();
    voiceController.setPtt(false);
    voiceController.syncPeers([]);
    setActiveCode(null);
    setEndedNotice(null);
    setActivePresetBanner(null);
    clearSession();
  };

  return (
    <APIProvider apiKey={MAPS_API_KEY} libraries={['marker', 'places', 'routes']}>
      {quotaExceeded && (
        <div className="bg-amber-50 border-b border-amber-200 text-amber-900 px-4 py-2.5 text-xs md:text-sm text-center sticky top-0 z-50 shadow-sm">
          <span>
            Google Maps Platform quota reached. If you are the app owner, visit{' '}
            <a
              href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
              target="_blank"
              rel="noopener noreferrer"
              className="underline font-semibold text-amber-950 hover:text-amber-800"
            >
              maps developer site
            </a>{' '}
            for instructions to update your account.
          </span>
        </div>
      )}

      <div className="h-full w-full bg-[#0B0D10]">
        {endedNotice ? (
          <div className="flex h-full w-full flex-col items-center justify-center px-6 text-center bg-[#0B0D10]">
            <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-[#14181E] border border-white/12 text-[#FF6B1A]">
              <Flag size={28} />
            </div>
            <h1 className="mt-5 font-display text-4xl font-extrabold text-white">
              Ride ended
            </h1>
            <p className="mt-2 max-w-xs text-sm text-[#9AA4B2]">
              {endedNotice.endedByName} ended the ride. Everyone has exited the map and voice
              channel.
            </p>
            <button
              type="button"
              onClick={handleLeaveToLobby}
              className="mt-8 flex h-14 w-full max-w-xs items-center justify-center rounded-2xl bg-[#FF6B1A] text-base font-extrabold text-[#0B0D10]"
            >
              Back to start
            </button>
          </div>
        ) : activeCode && socket.ride ? (
          <ActiveRideView
            ride={socket.ride}
            selfId={riderId}
            selfName={riderName || 'Rider'}
            connectionStatus={socket.status}
            selfLocation={socket.selfLocation}
            gpsError={socket.gpsError}
            audioUnlocked={audioUnlocked}
            voiceController={voiceController}
            voiceState={voiceState}
            toastText={toastText}
            activePresetBanner={activePresetBanner}
            onUnlockAudio={unlockAudio}
            onDismissPresetBanner={() => setActivePresetBanner(null)}
            onSendDestination={socket.sendDestination}
            onSendPreset={socket.sendPreset}
            onEndRide={socket.endRide}
            onLeaveRide={handleLeaveToLobby}
          />
        ) : activeCode && !socket.ride ? (
          <div className="flex h-full w-full flex-col items-center justify-center px-6 text-center bg-[#0B0D10]">
            <h2 className="font-display text-3xl font-bold text-white">
              Reconnecting to ride {activeCode}
            </h2>
            <p className="mt-2 text-sm text-[#9AA4B2]">
              Restoring live map and voice channel...
            </p>
            <button
              type="button"
              onClick={handleLeaveToLobby}
              className="mt-6 flex h-12 items-center justify-center rounded-xl border border-white/15 bg-[#14181E] px-5 text-sm font-semibold text-white"
            >
              Cancel
            </button>
          </div>
        ) : (
          <LobbyView
            initialJoinCode={urlRideCode}
            initialRiderName={riderName}
            onStartRide={handleStartRide}
            onJoinRide={handleJoinRide}
            busy={busy}
            error={lobbyError}
            onClearError={() => setLobbyError(null)}
          />
        )}
      </div>
    </APIProvider>
  );
}
