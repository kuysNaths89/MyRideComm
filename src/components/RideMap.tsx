import { useEffect, useRef } from 'react';
import {
  AdvancedMarker,
  Map as GoogleMap,
  useMap,
  useMapsLibrary,
} from '@vis.gl/react-google-maps';
import { Flag } from 'lucide-react';
import type { Destination, LatLng, RiderState, TravelMode } from '../../shared/types.ts';

export interface RouteSummary {
  distanceMeters: number;
  durationMillis: number;
}

interface RideMapProps {
  riders: RiderState[];
  selfId: string;
  selfLocation: LatLng | null;
  destination: Destination | null;
  travelMode: TravelMode;
  pickMode?: boolean;
  cameraCommand?: { type: 'self' | 'pack' | 'destination'; seq: number } | null;
  onMapPickDestination?: (latLng: LatLng) => void;
  onRouteSummary?: (summary: RouteSummary | null) => void;
  onSelectRider?: (rider: RiderState) => void;
  interactive?: boolean;
}

const DEFAULT_CENTER: LatLng = { lat: 37.7749, lng: -122.4194 };

type ComputeRoutesPromise = ReturnType<
  typeof google.maps.routes.Route.computeRoutes
>;

function RouteLayer({
  origin,
  destination,
  travelMode,
  onRouteSummary,
}: {
  origin: LatLng | null;
  destination: Destination | null;
  travelMode: TravelMode;
  onRouteSummary?: (summary: RouteSummary | null) => void;
}) {
  const map = useMap();
  const routesLib = useMapsLibrary('routes');

  const polylinesRef = useRef<google.maps.Polyline[]>([]);
  const lastFetchedKeyRef = useRef<string | null>(null);
  const inFlightRef = useRef<{ key: string; promise: ComputeRoutesPromise } | null>(null);
  const onRouteSummaryRef = useRef(onRouteSummary);

  useEffect(() => {
    onRouteSummaryRef.current = onRouteSummary;
  });

  // Bucket origin coordinates to ~150m grid so driving updates don't spam Routes quota
  const originKey = origin
    ? `${origin.lat.toFixed(3)},${origin.lng.toFixed(3)}`
    : '';
  const destinationKey = destination
    ? `${destination.lat.toFixed(4)},${destination.lng.toFixed(4)}`
    : '';

  useEffect(() => {
    if (!originKey || !destinationKey || !origin || !destination) {
      polylinesRef.current.forEach((p) => p.setMap(null));
      polylinesRef.current = [];
      lastFetchedKeyRef.current = null;
      inFlightRef.current = null;
      onRouteSummaryRef.current?.(null);
      return;
    }

    if (!routesLib || !map) return;

    const requestKey = `${originKey}->${destinationKey}:${travelMode}`;
    if (lastFetchedKeyRef.current === requestKey) {
      polylinesRef.current.forEach((p) => {
        if (p.getMap() !== map) p.setMap(map);
      });
      return;
    }

    let cancelled = false;
    let activePromise: ComputeRoutesPromise;

    if (inFlightRef.current?.key === requestKey) {
      activePromise = inFlightRef.current.promise;
    } else {
      polylinesRef.current.forEach((p) => p.setMap(null));
      polylinesRef.current = [];
      const request: google.maps.routes.ComputeRoutesRequest = {
        origin: { lat: origin.lat, lng: origin.lng },
        destination: { lat: destination.lat, lng: destination.lng },
        travelMode,
        fields: ['path', 'distanceMeters', 'durationMillis', 'viewport'],
      };
      activePromise = routesLib.Route.computeRoutes(request);
      inFlightRef.current = { key: requestKey, promise: activePromise };
    }

    activePromise
      .then(({ routes }) => {
        if (cancelled) return;
        if (inFlightRef.current?.key === requestKey) {
          inFlightRef.current = null;
        }
        lastFetchedKeyRef.current = requestKey;
        const primaryRoute = routes?.[0];
        if (!primaryRoute) {
          onRouteSummaryRef.current?.(null);
          return;
        }
        const newPolylines = primaryRoute.createPolylines();
        newPolylines.forEach((poly: google.maps.Polyline) => {
          poly.setOptions({
            strokeColor: '#FF6B1A',
            strokeOpacity: 0.92,
            strokeWeight: 5,
          });
          poly.setMap(map);
        });
        polylinesRef.current = newPolylines;
        onRouteSummaryRef.current?.({
          distanceMeters: primaryRoute.distanceMeters ?? 0,
          durationMillis: primaryRoute.durationMillis ?? 0,
        });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (inFlightRef.current?.key === requestKey) {
          inFlightRef.current = null;
        }
        lastFetchedKeyRef.current = requestKey;
        const msg = err instanceof Error ? err.message : String(err);
        if (
          msg.includes('RESOURCE_EXHAUSTED') ||
          msg.includes('OVER_QUERY_LIMIT') ||
          msg.includes('429')
        ) {
          window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
        }
        console.warn('Route calculation skipped:', msg);
        onRouteSummaryRef.current?.(null);
      });

    return () => {
      cancelled = true;
    };
  }, [routesLib, map, originKey, destinationKey, travelMode]);

  useEffect(() => {
    return () => {
      polylinesRef.current.forEach((p) => p.setMap(null));
      polylinesRef.current = [];
    };
  }, []);

  return null;
}

function CameraController({
  riders,
  selfLocation,
  destination,
  cameraCommand,
}: {
  riders: RiderState[];
  selfLocation: LatLng | null;
  destination: Destination | null;
  cameraCommand?: { type: 'self' | 'pack' | 'destination'; seq: number } | null;
}) {
  const map = useMap();
  const hasCenteredOnceRef = useRef(false);
  const lastSeqRef = useRef<number>(0);

  // One-time initial fit to destination/riders/self
  useEffect(() => {
    if (!map || hasCenteredOnceRef.current) return;
    const pts: LatLng[] = [];
    if (selfLocation) pts.push(selfLocation);
    if (destination) pts.push({ lat: destination.lat, lng: destination.lng });
    for (const r of riders) {
      if (r.online && r.lat != null && r.lng != null) {
        pts.push({ lat: r.lat, lng: r.lng });
      }
    }
    if (pts.length === 0) return;

    hasCenteredOnceRef.current = true;
    if (pts.length === 1) {
      map.panTo(pts[0]);
      map.setZoom(14);
    } else {
      const bounds = new google.maps.LatLngBounds();
      pts.forEach((p) => bounds.extend(p));
      map.fitBounds(bounds, { top: 110, right: 60, bottom: 180, left: 60 });
    }
  }, [map, selfLocation, destination, riders]);

  // Explicit user camera buttons
  useEffect(() => {
    if (!map || !cameraCommand || cameraCommand.seq === lastSeqRef.current) return;
    lastSeqRef.current = cameraCommand.seq;

    if (cameraCommand.type === 'self' && selfLocation) {
      map.panTo(selfLocation);
      if ((map.getZoom() ?? 0) < 14) map.setZoom(15);
    } else if (cameraCommand.type === 'destination' && destination) {
      map.panTo({ lat: destination.lat, lng: destination.lng });
      map.setZoom(14);
    } else if (cameraCommand.type === 'pack') {
      const bounds = new google.maps.LatLngBounds();
      let count = 0;
      if (selfLocation) {
        bounds.extend(selfLocation);
        count++;
      }
      if (destination) {
        bounds.extend({ lat: destination.lat, lng: destination.lng });
        count++;
      }
      for (const r of riders) {
        if (r.lat != null && r.lng != null) {
          bounds.extend({ lat: r.lat, lng: r.lng });
          count++;
        }
      }
      if (count > 1) {
        map.fitBounds(bounds, { top: 120, right: 64, bottom: 190, left: 64 });
      } else if (selfLocation) {
        map.panTo(selfLocation);
        map.setZoom(14);
      } else if (destination) {
        map.panTo({ lat: destination.lat, lng: destination.lng });
        map.setZoom(14);
      }
    }
  }, [map, cameraCommand, selfLocation, destination, riders]);

  return null;
}

export function RideMap({
  riders,
  selfId,
  selfLocation,
  destination,
  travelMode,
  pickMode = false,
  cameraCommand,
  onMapPickDestination,
  onRouteSummary,
  onSelectRider,
  interactive = true,
}: RideMapProps) {
  const initialCenter = selfLocation ?? (destination ? { lat: destination.lat, lng: destination.lng } : DEFAULT_CENTER);

  return (
    <div className="relative h-full w-full bg-[#0B0D10]">
      <GoogleMap
        mapId="DEMO_MAP_ID"
        colorScheme="DARK"
        defaultCenter={initialCenter}
        defaultZoom={12}
        gestureHandling={interactive ? 'greedy' : 'none'}
        disableDefaultUI
        clickableIcons={false}
        internalUsageAttributionIds={['gmp_mcp_codeassist_v1_aistudio']}
        style={{ width: '100%', height: '100%' }}
        onClick={(e) => {
          if (!pickMode || !onMapPickDestination || !e.detail.latLng) return;
          onMapPickDestination({
            lat: e.detail.latLng.lat,
            lng: e.detail.latLng.lng,
          });
        }}
      >
        <RouteLayer
          origin={selfLocation}
          destination={destination}
          travelMode={travelMode}
          onRouteSummary={onRouteSummary}
        />

        <CameraController
          riders={riders}
          selfLocation={selfLocation}
          destination={destination}
          cameraCommand={cameraCommand}
        />

        {destination && (
          <AdvancedMarker
            position={{ lat: destination.lat, lng: destination.lng }}
            title={destination.name}
            zIndex={50}
          >
            <div className="flex flex-col items-center">
              <div className="mb-1 max-w-[160px] truncate rounded-md bg-[#0B0D10]/90 px-2 py-0.5 text-[11px] font-semibold text-[#F4F6F8] border border-[#FF6B1A]/60 shadow-lg">
                {destination.name}
              </div>
              <div className="flex h-10 w-10 items-center justify-center rounded-full bg-[#FF6B1A] text-[#0B0D10] shadow-[0_0_24px_rgba(255,107,26,0.5)] border-2 border-[#0B0D10]">
                <Flag size={18} strokeWidth={2.5} />
              </div>
            </div>
          </AdvancedMarker>
        )}

        {riders.map((rider) => {
          const isSelf = rider.id === selfId;
          const lat = isSelf && selfLocation ? selfLocation.lat : rider.lat;
          const lng = isSelf && selfLocation ? selfLocation.lng : rider.lng;
          if (lat == null || lng == null) return null;
          const heading = isSelf && selfLocation ? null : rider.heading;
          const initial = (rider.name || '?').trim().charAt(0).toUpperCase();
          const isSpeaking = rider.speaking || rider.ptt;

          return (
            <AdvancedMarker
              key={rider.id}
              position={{ lat, lng }}
              title={rider.name}
              zIndex={isSpeaking ? 80 : isSelf ? 60 : 40}
              onClick={() => onSelectRider?.(rider)}
            >
              <div className="relative flex flex-col items-center cursor-pointer">
                <div
                  className={`relative flex items-center justify-center rounded-full transition-transform ${
                    isSelf ? 'h-11 w-11' : 'h-10 w-10'
                  } ${
                    isSpeaking
                      ? 'ring-4 ring-[#FF6B1A] scale-110'
                      : rider.online
                      ? 'ring-2 ring-white/80'
                      : 'opacity-45 ring-2 ring-white/30'
                  }`}
                  style={{
                    backgroundColor: isSelf ? '#F4F6F8' : rider.color,
                  }}
                >
                  {isSpeaking && (
                    <span className="pointer-events-none absolute inset-0 rounded-full border-2 border-[#FF6B1A] animate-ptt-ring" />
                  )}
                  <span className="font-display text-lg font-extrabold leading-none text-[#0B0D10]">
                    {initial}
                  </span>
                  {heading != null && Number.isFinite(heading) && (
                    <span
                      className="pointer-events-none absolute -top-2.5 h-0 w-0 border-x-[5px] border-b-[8px] border-x-transparent border-b-white"
                      style={{
                        transform: `rotate(${heading}deg)`,
                        transformOrigin: '50% 24px',
                      }}
                    />
                  )}
                </div>
                <div
                  className={`mt-1 max-w-[96px] truncate rounded px-1.5 py-0.5 text-[10px] font-semibold leading-none ${
                    isSpeaking
                      ? 'bg-[#FF6B1A] text-[#0B0D10]'
                      : 'bg-[#0B0D10]/85 text-[#F4F6F8] border border-white/10'
                  }`}
                >
                  {isSelf ? 'You' : rider.name}
                </div>
              </div>
            </AdvancedMarker>
          );
        })}
      </GoogleMap>

      {pickMode && (
        <div className="pointer-events-none absolute inset-x-0 top-20 z-20 flex justify-center px-4">
          <div className="rounded-xl bg-[#FF6B1A] px-4 py-2 text-sm font-bold text-[#0B0D10] shadow-xl">
            Tap anywhere on the map to set the destination
          </div>
        </div>
      )}
    </div>
  );
}
