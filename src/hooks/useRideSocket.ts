import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  ClientWsMessage,
  Destination,
  PresetKind,
  PresetMessage,
  RideState,
  RiderState,
  ServerWsMessage,
  TravelMode,
} from '../../shared/types.ts';

export type ConnectionStatus = 'idle' | 'connecting' | 'connected' | 'reconnecting';

export interface UseRideSocketOptions {
  code: string | null;
  riderId: string;
  riderName: string;
  onRtcSignal?: (
    msg:
      | { type: 'rtc_offer'; fromRiderId: string; sdp: RTCSessionDescriptionInit }
      | { type: 'rtc_answer'; fromRiderId: string; sdp: RTCSessionDescriptionInit }
      | { type: 'rtc_ice'; fromRiderId: string; candidate: RTCIceCandidateInit }
  ) => void;
  onNotice?: (text: string) => void;
  onPreset?: (preset: PresetMessage) => void;
  onRideEnded?: (endedByName: string) => void;
  onFatalError?: (message: string) => void;
}

export function useRideSocket(options: UseRideSocketOptions) {
  const { code, riderId, riderName } = options;

  const [ride, setRide] = useState<RideState | null>(null);
  const [status, setStatus] = useState<ConnectionStatus>('idle');
  const [serverClockOffsetMs, setServerClockOffsetMs] = useState(0);
  const [selfLocation, setSelfLocation] = useState<{
    lat: number;
    lng: number;
    heading: number | null;
    speed: number | null;
    accuracy: number | null;
  } | null>(null);
  const [gpsError, setGpsError] = useState<string | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const attemptRef = useRef(0);
  const intentionallyClosedRef = useRef(false);
  const pendingOutboxRef = useRef<ClientWsMessage[]>([]);
  const callbacksRef = useRef(options);

  useEffect(() => {
    callbacksRef.current = options;
  });

  const sendRaw = useCallback((msg: ClientWsMessage) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg));
    } else if (
      msg.type === 'preset_send' ||
      msg.type === 'set_destination'
    ) {
      pendingOutboxRef.current.push(msg);
    }
  }, []);

  const connect = useCallback(() => {
    if (!code) return;
    intentionallyClosedRef.current = false;

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}/ws`;

    setStatus((prev) => (prev === 'idle' ? 'connecting' : 'reconnecting'));
    const ws = new WebSocket(wsUrl);
    wsRef.current = ws;

    ws.onopen = () => {
      attemptRef.current = 0;
      setStatus('connected');
      ws.send(
        JSON.stringify({
          type: 'join_ride',
          code,
          riderId,
          name: riderName,
        } satisfies ClientWsMessage)
      );
      ws.send(JSON.stringify({ type: 'ping', ts: Date.now() } satisfies ClientWsMessage));

      // Flush any queued messages from a brief tunnel/signal drop
      while (pendingOutboxRef.current.length > 0) {
        const queued = pendingOutboxRef.current.shift();
        if (queued) ws.send(JSON.stringify(queued));
      }
    };

    ws.onmessage = (evt) => {
      let msg: ServerWsMessage;
      try {
        msg = JSON.parse(String(evt.data)) as ServerWsMessage;
      } catch {
        return;
      }

      switch (msg.type) {
        case 'pong': {
          const rtt = Date.now() - msg.ts;
          const approxServerNow = msg.serverTime + rtt / 2;
          setServerClockOffsetMs(approxServerNow - Date.now());
          break;
        }

        case 'ride_state': {
          setRide(msg.state);
          setServerClockOffsetMs(msg.state.serverTime - Date.now());
          break;
        }

        case 'rider_joined': {
          setRide((prev) => {
            if (!prev) return prev;
            const exists = prev.riders.some((r) => r.id === msg.rider.id);
            const riders = exists
              ? prev.riders.map((r) => (r.id === msg.rider.id ? msg.rider : r))
              : [...prev.riders, msg.rider];
            return { ...prev, riders };
          });
          callbacksRef.current.onNotice?.(`${msg.rider.name} joined the ride`);
          break;
        }

        case 'rider_updated': {
          setRide((prev) => {
            if (!prev) return prev;
            const exists = prev.riders.some((r) => r.id === msg.rider.id);
            const riders: RiderState[] = exists
              ? prev.riders.map((r) => (r.id === msg.rider.id ? msg.rider : r))
              : [...prev.riders, msg.rider];
            return { ...prev, riders };
          });
          break;
        }

        case 'rider_left': {
          setRide((prev) => {
            if (!prev) return prev;
            const riders = prev.riders.map((r) =>
              r.id === msg.riderId
                ? { ...r, online: msg.online, speaking: false, ptt: false }
                : r
            );
            return { ...prev, riders };
          });
          break;
        }

        case 'destination_updated': {
          setRide((prev) => {
            if (!prev) return prev;
            return {
              ...prev,
              destination: msg.destination,
              travelMode: msg.travelMode ?? prev.travelMode,
            };
          });
          callbacksRef.current.onNotice?.(`Destination set: ${msg.destination.name}`);
          break;
        }

        case 'preset_received': {
          setRide((prev) => {
            if (!prev) return prev;
            if (prev.presets.some((p) => p.id === msg.preset.id)) return prev;
            const riders = prev.riders.map((r) =>
              r.id === msg.preset.riderId ? { ...r, lastPreset: msg.preset } : r
            );
            return {
              ...prev,
              riders,
              presets: [msg.preset, ...prev.presets].slice(0, 30),
            };
          });
          callbacksRef.current.onPreset?.(msg.preset);
          break;
        }

        case 'ride_ended': {
          setRide((prev) =>
            prev
              ? {
                  ...prev,
                  status: 'ended',
                  endedAt: msg.endedAt,
                }
              : prev
          );
          callbacksRef.current.onRideEnded?.(msg.endedByName);
          break;
        }

        case 'rtc_offer':
        case 'rtc_answer':
        case 'rtc_ice': {
          callbacksRef.current.onRtcSignal?.(msg);
          break;
        }

        case 'error': {
          if (msg.code === 'RIDE_NOT_FOUND') {
            callbacksRef.current.onFatalError?.(msg.message);
          } else {
            callbacksRef.current.onNotice?.(msg.message);
          }
          break;
        }
      }
    };

    ws.onclose = () => {
      if (wsRef.current === ws) {
        wsRef.current = null;
      }
      if (intentionallyClosedRef.current) {
        setStatus('idle');
        return;
      }
      setStatus('reconnecting');
      const delay = Math.min(8000, 750 * Math.pow(1.6, attemptRef.current));
      attemptRef.current += 1;
      reconnectTimerRef.current = window.setTimeout(() => {
        connect();
      }, delay);
    };

    ws.onerror = () => {
      ws.close();
    };
  }, [code, riderId, riderName]);

  useEffect(() => {
    if (!code) return;
    connect();

    const handleOnline = () => {
      if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
        if (reconnectTimerRef.current !== null) {
          window.clearTimeout(reconnectTimerRef.current);
          reconnectTimerRef.current = null;
        }
        attemptRef.current = 0;
        connect();
      }
    };

    window.addEventListener('online', handleOnline);

    return () => {
      window.removeEventListener('online', handleOnline);
      intentionallyClosedRef.current = true;
      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, [code, connect]);

  // Continuous live GPS position tracking while in an active ride
  useEffect(() => {
    if (!code) return;
    if (!navigator.geolocation) {
      setGpsError('Location is unavailable on this device.');
      return;
    }

    let lastSentAt = 0;
    const watchId = navigator.geolocation.watchPosition(
      (pos) => {
        setGpsError(null);
        const loc = {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          heading: pos.coords.heading,
          speed: pos.coords.speed,
          accuracy: pos.coords.accuracy,
        };
        setSelfLocation(loc);

        const now = Date.now();
        if (now - lastSentAt >= 1500) {
          lastSentAt = now;
          sendRaw({ type: 'location_update', ...loc });
        }
      },
      (err) => {
        if (err.code === err.PERMISSION_DENIED) {
          setGpsError('Enable location permission to share your live position.');
        } else {
          setGpsError('Waiting for GPS signal...');
        }
      },
      {
        enableHighAccuracy: true,
        maximumAge: 2000,
        timeout: 15000,
      }
    );

    return () => {
      navigator.geolocation.clearWatch(watchId);
    };
  }, [code, sendRaw]);

  const sendLocationNow = useCallback(
    (loc: {
      lat: number;
      lng: number;
      heading: number | null;
      speed: number | null;
      accuracy: number | null;
    }) => {
      sendRaw({ type: 'location_update', ...loc });
    },
    [sendRaw]
  );

  const sendVoiceState = useCallback(
    (voice: { speaking: boolean; ptt: boolean; muted: boolean; micActive: boolean }) => {
      sendRaw({ type: 'voice_state', ...voice });
    },
    [sendRaw]
  );

  const sendDestination = useCallback(
    (destination: Destination) => {
      sendRaw({ type: 'set_destination', destination });
    },
    [sendRaw]
  );

  const sendTravelMode = useCallback(
    (travelMode: TravelMode) => {
      sendRaw({ type: 'set_travel_mode', travelMode });
    },
    [sendRaw]
  );

  const sendPreset = useCallback(
    (kind: PresetKind) => {
      const id = `${riderId}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      sendRaw({ type: 'preset_send', id, kind });
    },
    [riderId, sendRaw]
  );

  const endRide = useCallback(() => {
    sendRaw({ type: 'end_ride' });
  }, [sendRaw]);

  const leaveRide = useCallback(() => {
    intentionallyClosedRef.current = true;
    sendRaw({ type: 'leave_ride' });
    wsRef.current?.close();
    wsRef.current = null;
  }, [sendRaw]);

  return {
    ride,
    status,
    serverClockOffsetMs,
    selfLocation,
    gpsError,
    sendRaw,
    sendLocationNow,
    sendVoiceState,
    sendDestination,
    sendTravelMode,
    sendPreset,
    endRide,
    leaveRide,
  };
}
