export type RiderRole = 'leader' | 'rider';
export type TravelMode = 'DRIVING' | 'BICYCLING';
export type RideStatus = 'active' | 'ended';

export interface LatLng {
  lat: number;
  lng: number;
}

export interface Destination {
  name: string;
  address: string;
  lat: number;
  lng: number;
  placeId?: string;
}

export interface RiderState {
  id: string;
  name: string;
  role: RiderRole;
  color: string;
  online: boolean;
  lastSeen: number;
  lat: number | null;
  lng: number | null;
  heading: number | null;
  speed: number | null;
  accuracy: number | null;
  speaking: boolean;
  ptt: boolean;
  muted: boolean;
  micActive: boolean;
  lastPreset: PresetMessage | null;
}

export type PresetKind =
  | 'fuel'
  | 'wait'
  | 'hazard'
  | 'pullover'
  | 'regroup'
  | 'allgood';

export interface PresetMessage {
  id: string;
  kind: PresetKind;
  label: string;
  riderId: string;
  riderName: string;
  lat: number | null;
  lng: number | null;
  sentAt: number;
}

export interface RideState {
  code: string;
  name: string;
  leaderId: string;
  destination: Destination | null;
  status: RideStatus;
  travelMode: TravelMode;
  createdAt: number;
  endedAt: number | null;
  riders: RiderState[];
  presets: PresetMessage[];
  serverTime: number;
}

export const PRESET_OPTIONS: ReadonlyArray<{
  kind: PresetKind;
  label: string;
  shortLabel: string;
  urgent: boolean;
}> = [
  { kind: 'fuel', label: 'Stopping for fuel', shortLabel: 'Fuel', urgent: false },
  { kind: 'wait', label: 'Wait up — falling behind', shortLabel: 'Wait up', urgent: true },
  { kind: 'hazard', label: 'Hazard ahead on road', shortLabel: 'Hazard', urgent: true },
  { kind: 'pullover', label: 'Pulling over now', shortLabel: 'Pulling over', urgent: true },
  { kind: 'regroup', label: 'Regroup at next stop', shortLabel: 'Regroup', urgent: false },
  { kind: 'allgood', label: 'All good — rolling', shortLabel: 'All good', urgent: false },
];

export const RIDER_COLORS = [
  '#E5E7EB',
  '#60A5FA',
  '#34D399',
  '#A78BFA',
  '#FBBF24',
  '#F472B6',
  '#38BDF8',
  '#FB7185',
];

export type ClientWsMessage =
  | {
      type: 'join_ride';
      code: string;
      riderId: string;
      name: string;
    }
  | {
      type: 'location_update';
      lat: number;
      lng: number;
      heading: number | null;
      speed: number | null;
      accuracy: number | null;
    }
  | {
      type: 'voice_state';
      speaking: boolean;
      ptt: boolean;
      muted: boolean;
      micActive: boolean;
    }
  | {
      type: 'set_destination';
      destination: Destination;
    }
  | {
      type: 'set_travel_mode';
      travelMode: TravelMode;
    }
  | {
      type: 'preset_send';
      id: string;
      kind: PresetKind;
    }
  | {
      type: 'end_ride';
    }
  | {
      type: 'leave_ride';
    }
  | {
      type: 'rtc_offer';
      targetRiderId: string;
      sdp: RTCSessionDescriptionInit;
    }
  | {
      type: 'rtc_answer';
      targetRiderId: string;
      sdp: RTCSessionDescriptionInit;
    }
  | {
      type: 'rtc_ice';
      targetRiderId: string;
      candidate: RTCIceCandidateInit;
    }
  | {
      type: 'ping';
      ts: number;
    };

export type ServerWsMessage =
  | {
      type: 'ride_state';
      state: RideState;
    }
  | {
      type: 'rider_updated';
      rider: RiderState;
    }
  | {
      type: 'rider_joined';
      rider: RiderState;
    }
  | {
      type: 'rider_left';
      riderId: string;
      online: boolean;
    }
  | {
      type: 'destination_updated';
      destination: Destination;
      travelMode?: TravelMode;
    }
  | {
      type: 'preset_received';
      preset: PresetMessage;
    }
  | {
      type: 'ride_ended';
      endedAt: number;
      endedByName: string;
    }
  | {
      type: 'rtc_offer';
      fromRiderId: string;
      sdp: RTCSessionDescriptionInit;
    }
  | {
      type: 'rtc_answer';
      fromRiderId: string;
      sdp: RTCSessionDescriptionInit;
    }
  | {
      type: 'rtc_ice';
      fromRiderId: string;
      candidate: RTCIceCandidateInit;
    }
  | {
      type: 'error';
      code: string;
      message: string;
    }
  | {
      type: 'pong';
      ts: number;
      serverTime: number;
    };
