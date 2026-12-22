import 'dotenv/config';
import express from 'express';
import http from 'http';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { WebSocketServer, WebSocket } from 'ws';
import {
  PRESET_OPTIONS,
  RIDER_COLORS,
  type ClientWsMessage,
  type Destination,
  type PresetMessage,
  type RideState,
  type RiderState,
  type ServerWsMessage,
  type TravelMode,
} from './shared/types.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

// Unambiguous characters for outdoor reading (no 0/O/1/I/L)
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

interface SocketMeta {
  ws: WebSocket;
  rideCode: string | null;
  riderId: string | null;
  isAlive: boolean;
}

interface InternalRide {
  code: string;
  name: string;
  leaderId: string;
  destination: Destination | null;
  status: 'active' | 'ended';
  travelMode: TravelMode;
  createdAt: number;
  endedAt: number | null;
  riders: Map<string, RiderState>;
  presets: PresetMessage[];
  sockets: Map<string, WebSocket>;
  colorCursor: number;
}

const rides = new Map<string, InternalRide>();

function generateRideCode(): string {
  for (let attempt = 0; attempt < 100; attempt++) {
    let code = '';
    for (let i = 0; i < 6; i++) {
      code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
    }
    if (!rides.has(code)) return code;
  }
  return `R${Date.now().toString(36).slice(-5).toUpperCase()}`;
}

function normalizeCode(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
}

function sanitizeText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().replace(/[\u0000-\u001F\u007F]/g, '').slice(0, maxLen);
}

function isValidLatLng(lat: unknown, lng: unknown): lat is number {
  return (
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

function serializeRide(ride: InternalRide): RideState {
  return {
    code: ride.code,
    name: ride.name,
    leaderId: ride.leaderId,
    destination: ride.destination,
    status: ride.status,
    travelMode: ride.travelMode,
    createdAt: ride.createdAt,
    endedAt: ride.endedAt,
    riders: Array.from(ride.riders.values()),
    presets: [...ride.presets],
    serverTime: Date.now(),
  };
}

function sendJson(ws: WebSocket, msg: ServerWsMessage) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(msg));
  }
}

function broadcast(ride: InternalRide, msg: ServerWsMessage, excludeRiderId?: string) {
  const payload = JSON.stringify(msg);
  for (const [id, socket] of ride.sockets.entries()) {
    if (excludeRiderId && id === excludeRiderId) continue;
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(payload);
    }
  }
}

async function main() {
  const app = express();
  app.use(express.json({ limit: '256kb' }));
  app.set('trust proxy', 1);

  // Health check
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, activeRides: rides.size });
  });

  // Create a new ride room
  app.post('/api/rides', (req, res) => {
    const body = req.body as {
      leaderId?: unknown;
      leaderName?: unknown;
      rideName?: unknown;
      travelMode?: unknown;
      destination?: unknown;
    };

    const leaderId = sanitizeText(body.leaderId, 80);
    const leaderName = sanitizeText(body.leaderName, 32) || 'Leader';
    const rideName = sanitizeText(body.rideName, 60) || 'Group Ride';
    const travelMode: TravelMode = body.travelMode === 'BICYCLING' ? 'BICYCLING' : 'DRIVING';

    if (!leaderId || leaderId.length < 4) {
      res.status(400).json({ error: 'Invalid rider identifier.' });
      return;
    }

    let destination: Destination | null = null;
    if (body.destination && typeof body.destination === 'object') {
      const d = body.destination as Record<string, unknown>;
      if (isValidLatLng(d.lat, d.lng)) {
        destination = {
          name: sanitizeText(d.name, 80) || 'Shared destination',
          address: sanitizeText(d.address, 180),
          lat: Number(d.lat),
          lng: Number(d.lng),
          placeId: typeof d.placeId === 'string' ? sanitizeText(d.placeId, 160) : undefined,
        };
      }
    }

    const code = generateRideCode();
    const now = Date.now();
    const leader: RiderState = {
      id: leaderId,
      name: leaderName,
      role: 'leader',
      color: RIDER_COLORS[0],
      online: true,
      lastSeen: now,
      lat: null,
      lng: null,
      heading: null,
      speed: null,
      accuracy: null,
      speaking: false,
      ptt: false,
      muted: false,
      micActive: false,
      lastPreset: null,
    };

    const ride: InternalRide = {
      code,
      name: rideName,
      leaderId,
      destination,
      status: 'active',
      travelMode,
      createdAt: now,
      endedAt: null,
      riders: new Map([[leaderId, leader]]),
      presets: [],
      sockets: new Map(),
      colorCursor: 1,
    };

    rides.set(code, ride);
    res.status(201).json({ ride: serializeRide(ride) });
  });

  // Lookup ride by code before joining
  app.get('/api/rides/:code', (req, res) => {
    const code = normalizeCode(req.params.code);
    const ride = rides.get(code);
    if (!ride) {
      res.status(404).json({ error: 'Ride not found. Check the 6-character code and try again.' });
      return;
    }
    res.json({
      code: ride.code,
      name: ride.name,
      status: ride.status,
      travelMode: ride.travelMode,
      destination: ride.destination,
      riderCount: ride.riders.size,
      onlineCount: Array.from(ride.riders.values()).filter((r) => r.online).length,
    });
  });

  // HTTP server + WebSocket server attached on port 3000
  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws' });
  const socketMetas = new Set<SocketMeta>();

  // Heartbeat to evict silently dropped mobile connections
  const heartbeatInterval = setInterval(() => {
    for (const meta of socketMetas) {
      if (!meta.isAlive) {
        meta.ws.terminate();
        continue;
      }
      meta.isAlive = false;
      meta.ws.ping();
    }
  }, 25000);

  // Garbage-collect ended/stale rooms every 10 minutes
  const cleanupInterval = setInterval(() => {
    const now = Date.now();
    for (const [code, ride] of rides.entries()) {
      const hasSockets = ride.sockets.size > 0;
      if (ride.status === 'ended' && ride.endedAt && now - ride.endedAt > 2 * 60 * 60 * 1000) {
        rides.delete(code);
      } else if (!hasSockets && now - ride.createdAt > 24 * 60 * 60 * 1000) {
        rides.delete(code);
      }
    }
  }, 10 * 60 * 1000);

  wss.on('close', () => {
    clearInterval(heartbeatInterval);
    clearInterval(cleanupInterval);
  });

  wss.on('connection', (ws) => {
    const meta: SocketMeta = {
      ws,
      rideCode: null,
      riderId: null,
      isAlive: true,
    };
    socketMetas.add(meta);

    ws.on('pong', () => {
      meta.isAlive = true;
    });

    ws.on('message', (raw) => {
      let msg: ClientWsMessage;
      try {
        msg = JSON.parse(String(raw)) as ClientWsMessage;
      } catch {
        return;
      }

      if (msg.type === 'ping') {
        sendJson(ws, { type: 'pong', ts: msg.ts, serverTime: Date.now() });
        return;
      }

      if (msg.type === 'join_ride') {
        const code = normalizeCode(msg.code ?? '');
        const riderId = sanitizeText(msg.riderId, 80);
        const name = sanitizeText(msg.name, 32) || 'Rider';
        const ride = rides.get(code);

        if (!ride) {
          sendJson(ws, {
            type: 'error',
            code: 'RIDE_NOT_FOUND',
            message: 'Ride not found. Check the code and try again.',
          });
          return;
        }

        if (ride.status === 'ended') {
          sendJson(ws, {
            type: 'ride_ended',
            endedAt: ride.endedAt ?? Date.now(),
            endedByName: 'the ride leader',
          });
          return;
        }

        // Detach previous room if socket switched rooms
        if (meta.rideCode && meta.riderId && meta.rideCode !== code) {
          const prevRide = rides.get(meta.rideCode);
          if (prevRide && prevRide.sockets.get(meta.riderId) === ws) {
            prevRide.sockets.delete(meta.riderId);
          }
        }

        meta.rideCode = code;
        meta.riderId = riderId;

        const now = Date.now();
        let rider = ride.riders.get(riderId);
        if (!rider) {
          const color = RIDER_COLORS[ride.colorCursor % RIDER_COLORS.length];
          ride.colorCursor += 1;
          rider = {
            id: riderId,
            name,
            role: riderId === ride.leaderId ? 'leader' : 'rider',
            color,
            online: true,
            lastSeen: now,
            lat: null,
            lng: null,
            heading: null,
            speed: null,
            accuracy: null,
            speaking: false,
            ptt: false,
            muted: false,
            micActive: false,
            lastPreset: null,
          };
          ride.riders.set(riderId, rider);
        } else {
          rider.name = name || rider.name;
          rider.online = true;
          rider.lastSeen = now;
        }

        // Replace stale socket if rider reconnected fast
        const existingSocket = ride.sockets.get(riderId);
        if (existingSocket && existingSocket !== ws && existingSocket.readyState === WebSocket.OPEN) {
          existingSocket.close(4000, 'Reconnected from newer session');
        }
        ride.sockets.set(riderId, ws);

        // Send full authoritative state to joining/reconnecting rider
        sendJson(ws, { type: 'ride_state', state: serializeRide(ride) });
        // Broadcast rider arrival to peers
        broadcast(ride, { type: 'rider_joined', rider: { ...rider } }, riderId);
        return;
      }

      if (!meta.rideCode || !meta.riderId) return;
      const ride = rides.get(meta.rideCode);
      if (!ride || ride.status === 'ended') return;
      const rider = ride.riders.get(meta.riderId);
      if (!rider) return;

      rider.lastSeen = Date.now();

      switch (msg.type) {
        case 'location_update': {
          if (!isValidLatLng(msg.lat, msg.lng)) return;
          rider.lat = msg.lat;
          rider.lng = msg.lng;
          rider.heading =
            typeof msg.heading === 'number' && Number.isFinite(msg.heading) ? msg.heading : null;
          rider.speed =
            typeof msg.speed === 'number' && Number.isFinite(msg.speed) ? msg.speed : null;
          rider.accuracy =
            typeof msg.accuracy === 'number' && Number.isFinite(msg.accuracy) ? msg.accuracy : null;
          rider.online = true;
          broadcast(ride, { type: 'rider_updated', rider: { ...rider } });
          break;
        }

        case 'voice_state': {
          rider.speaking = Boolean(msg.speaking);
          rider.ptt = Boolean(msg.ptt);
          rider.muted = Boolean(msg.muted);
          rider.micActive = Boolean(msg.micActive);
          broadcast(ride, { type: 'rider_updated', rider: { ...rider } });
          break;
        }

        case 'set_destination': {
          if (rider.id !== ride.leaderId) {
            sendJson(ws, {
              type: 'error',
              code: 'LEADER_ONLY',
              message: 'Only the ride leader can change the destination.',
            });
            return;
          }
          if (!msg.destination || !isValidLatLng(msg.destination.lat, msg.destination.lng)) return;
          ride.destination = {
            name: sanitizeText(msg.destination.name, 80) || 'Shared destination',
            address: sanitizeText(msg.destination.address, 180),
            lat: msg.destination.lat,
            lng: msg.destination.lng,
            placeId:
              typeof msg.destination.placeId === 'string'
                ? sanitizeText(msg.destination.placeId, 160)
                : undefined,
          };
          broadcast(ride, {
            type: 'destination_updated',
            destination: ride.destination,
            travelMode: ride.travelMode,
          });
          break;
        }

        case 'set_travel_mode': {
          if (rider.id !== ride.leaderId || !ride.destination) return;
          ride.travelMode = msg.travelMode === 'BICYCLING' ? 'BICYCLING' : 'DRIVING';
          broadcast(ride, {
            type: 'destination_updated',
            destination: ride.destination,
            travelMode: ride.travelMode,
          });
          break;
        }

        case 'preset_send': {
          const option = PRESET_OPTIONS.find((p) => p.kind === msg.kind);
          if (!option) return;
          const presetId = sanitizeText(msg.id, 64) || `${rider.id}-${Date.now()}`;
          if (ride.presets.some((p) => p.id === presetId)) return;
          const preset: PresetMessage = {
            id: presetId,
            kind: option.kind,
            label: option.label,
            riderId: rider.id,
            riderName: rider.name,
            lat: rider.lat,
            lng: rider.lng,
            sentAt: Date.now(),
          };
          ride.presets.unshift(preset);
          if (ride.presets.length > 30) ride.presets.length = 30;
          rider.lastPreset = preset;
          broadcast(ride, { type: 'preset_received', preset });
          break;
        }

        case 'end_ride': {
          if (rider.id !== ride.leaderId) {
            sendJson(ws, {
              type: 'error',
              code: 'LEADER_ONLY',
              message: 'Only the ride leader can end the ride.',
            });
            return;
          }
          ride.status = 'ended';
          ride.endedAt = Date.now();
          broadcast(ride, {
            type: 'ride_ended',
            endedAt: ride.endedAt,
            endedByName: rider.name,
          });
          break;
        }

        case 'leave_ride': {
          rider.online = false;
          rider.speaking = false;
          rider.ptt = false;
          rider.micActive = false;
          if (ride.sockets.get(rider.id) === ws) {
            ride.sockets.delete(rider.id);
          }
          broadcast(ride, {
            type: 'rider_left',
            riderId: rider.id,
            online: false,
          });
          meta.rideCode = null;
          meta.riderId = null;
          break;
        }

        case 'rtc_offer': {
          const target = ride.sockets.get(msg.targetRiderId);
          if (target) {
            sendJson(target, { type: 'rtc_offer', fromRiderId: rider.id, sdp: msg.sdp });
          }
          break;
        }

        case 'rtc_answer': {
          const target = ride.sockets.get(msg.targetRiderId);
          if (target) {
            sendJson(target, { type: 'rtc_answer', fromRiderId: rider.id, sdp: msg.sdp });
          }
          break;
        }

        case 'rtc_ice': {
          const target = ride.sockets.get(msg.targetRiderId);
          if (target) {
            sendJson(target, { type: 'rtc_ice', fromRiderId: rider.id, candidate: msg.candidate });
          }
          break;
        }
      }
    });

    ws.on('close', () => {
      socketMetas.delete(meta);
      if (!meta.rideCode || !meta.riderId) return;
      const ride = rides.get(meta.rideCode);
      if (!ride) return;
      // Only mark offline if this exact socket is still the active one for that rider
      if (ride.sockets.get(meta.riderId) === ws) {
        ride.sockets.delete(meta.riderId);
        const rider = ride.riders.get(meta.riderId);
        if (rider) {
          rider.online = false;
          rider.speaking = false;
          rider.ptt = false;
          rider.lastSeen = Date.now();
        }
        broadcast(ride, {
          type: 'rider_left',
          riderId: meta.riderId,
          online: false,
        });
      }
    });
  });

  // Mount Vite dev middleware or serve static production build
  const distDir = path.resolve(__dirname, 'dist');
  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else if (fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Packline server listening on http://0.0.0.0:${PORT}`);
  });
}

main().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
