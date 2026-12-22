import { useCallback, useState } from 'react';
import { useMapsLibrary } from '@vis.gl/react-google-maps';
import { MapPin, Search, X, Crosshair } from 'lucide-react';
import type { Destination, LatLng } from '../../shared/types.ts';
import { useAutocompleteSuggestions } from '../hooks/useAutocompleteSuggestions.ts';

interface DestinationPickerProps {
  currentDestination: Destination | null;
  origin?: LatLng | null;
  onSelect: (destination: Destination) => void;
  onPickOnMap?: () => void;
  onClose?: () => void;
  placeholder?: string;
  compact?: boolean;
}

export function DestinationPicker({
  currentDestination,
  origin,
  onSelect,
  onPickOnMap,
  onClose,
  placeholder = 'Search destination or address',
  compact = false,
}: DestinationPickerProps) {
  const placesLib = useMapsLibrary('places');
  const [query, setQuery] = useState('');
  const [fetchingId, setFetchingId] = useState<string | null>(null);
  const { suggestions, isLoading, error, retry, resetSession } =
    useAutocompleteSuggestions(query, origin ?? undefined);

  const handleChoose = useCallback(
    async (suggestion: google.maps.places.AutocompleteSuggestion) => {
      if (!placesLib || !suggestion.placePrediction) return;
      const pred = suggestion.placePrediction;
      setFetchingId(pred.placeId ?? 'pending');
      try {
        const place = pred.toPlace();
        await place.fetchFields({
          fields: ['displayName', 'formattedAddress', 'location', 'id'],
        });
        const loc = place.location;
        if (!loc) return;
        const destination: Destination = {
          name:
            place.displayName ||
            pred.mainText?.text ||
            pred.text.text.split(',')[0] ||
            'Destination',
          address: place.formattedAddress || pred.text.text || '',
          lat: loc.lat(),
          lng: loc.lng(),
          placeId: place.id || pred.placeId || undefined,
        };
        setQuery('');
        resetSession();
        onSelect(destination);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (
          msg.includes('RESOURCE_EXHAUSTED') ||
          msg.includes('OVER_QUERY_LIMIT') ||
          msg.includes('429')
        ) {
          window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
        }
        console.error('Place fetch failed:', err);
      } finally {
        setFetchingId(null);
      }
    },
    [placesLib, onSelect, resetSession]
  );

  return (
    <div className="w-full">
      <div className="flex items-center gap-2">
        <div className="relative flex-1">
          <Search
            className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-[#9AA4B2]"
            size={18}
          />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={placeholder}
            aria-label={placeholder}
            autoComplete="off"
            className={`w-full rounded-xl border border-white/15 bg-[#14181E] pl-10 pr-10 text-[#F4F6F8] placeholder:text-[#9AA4B2]/70 focus:border-[#FF6B1A] focus:outline-none ${
              compact ? 'h-12 text-sm' : 'h-14 text-base'
            }`}
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                resetSession();
              }}
              aria-label="Clear search"
              className="absolute right-1.5 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-lg text-[#9AA4B2] hover:bg-white/10 hover:text-white"
            >
              <X size={16} />
            </button>
          )}
        </div>

        {onPickOnMap && (
          <button
            type="button"
            onClick={onPickOnMap}
            title="Tap destination on map"
            aria-label="Tap destination on map"
            className={`flex shrink-0 items-center justify-center rounded-xl border border-white/15 bg-[#14181E] px-3.5 text-[#F4F6F8] transition-colors hover:border-[#FF6B1A] hover:text-[#FF6B1A] ${
              compact ? 'h-12 w-12' : 'h-14 gap-2 text-sm font-medium'
            }`}
          >
            <Crosshair size={18} />
            {!compact && <span className="hidden sm:inline whitespace-nowrap">Map pin</span>}
          </button>
        )}

        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close destination picker"
            className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl border border-white/15 bg-[#14181E] text-[#9AA4B2] hover:bg-white/10 hover:text-white"
          >
            <X size={18} />
          </button>
        )}
      </div>

      {currentDestination && !query && (
        <div className="mt-2.5 flex items-center gap-2 text-xs text-[#9AA4B2]">
          <MapPin size={14} className="shrink-0 text-[#FF6B1A]" />
          <span className="truncate text-[#F4F6F8] font-medium">
            {currentDestination.name}
          </span>
          {currentDestination.address && (
            <>
              <span aria-hidden="true">·</span>
              <span className="truncate">{currentDestination.address}</span>
            </>
          )}
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="mt-2 flex items-center justify-between rounded-xl border border-amber-500/30 bg-amber-950/40 px-3.5 py-2.5 text-xs text-amber-200"
        >
          <span>Search unavailable right now.</span>
          <button
            type="button"
            onClick={retry}
            className="font-semibold underline underline-offset-2 hover:text-white"
          >
            Retry
          </button>
        </div>
      )}

      {(isLoading || suggestions.length > 0) && (
        <div className="mt-2 overflow-hidden rounded-xl border border-white/12 bg-[#14181E] shadow-2xl">
          {isLoading && suggestions.length === 0 ? (
            <div className="px-4 py-3 text-sm text-[#9AA4B2]">Searching places...</div>
          ) : (
            <ul className="max-h-64 divide-y divide-white/8 overflow-y-auto">
              {suggestions.map((suggestion) => {
                const pred = suggestion.placePrediction;
                if (!pred) return null;
                const key = pred.placeId || pred.text.text;
                const busy = fetchingId === pred.placeId;
                return (
                  <li key={key}>
                    <button
                      type="button"
                      disabled={Boolean(fetchingId)}
                      onClick={() => void handleChoose(suggestion)}
                      className="flex min-h-[52px] w-full items-center gap-3 px-4 py-2.5 text-left transition-colors hover:bg-white/8 active:bg-white/12 disabled:opacity-60"
                    >
                      <MapPin size={16} className="shrink-0 text-[#FF6B1A]" />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-medium text-[#F4F6F8]">
                          {pred.mainText?.text || pred.text.text}
                        </div>
                        {pred.secondaryText?.text && (
                          <div className="truncate text-xs text-[#9AA4B2]">
                            {pred.secondaryText.text}
                          </div>
                        )}
                      </div>
                      {busy && (
                        <span className="text-xs text-[#9AA4B2]">Setting...</span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
