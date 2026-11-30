'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  BadgeCheck,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Crosshair,
  Filter,
  List,
  Loader2,
  LocateFixed,
  Map as MapIcon,
  MapPin,
  Navigation,
  Plus,
  Search,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import {
  RhyviaMap,
  type MapFlyToTarget,
  type UserGpsLocation,
} from '@/components/map/RhyviaMap';
import { Badge } from '@/components/ui/Badge';
import { Button, buttonLinkClasses } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import type { ActiveGameOption, MapVenueItem } from '@/lib/data/venues';
import { haversineDistanceKm, type ViewportBounds } from '@/lib/geo/bounds';
import { cn, countryCodeToName } from '@/lib/utils';

export interface MapExplorerInitialFilters {
  games: string[];
  verifiedOnly: boolean;
  workingOnly: boolean;
  autoNearby: boolean;
  query: string;
  radiusKm: number;
}

export interface MapExplorerProps {
  games: ActiveGameOption[];
  supabaseConfigured: boolean;
  initialFilters: MapExplorerInitialFilters;
}

interface GeocodeSuggestion {
  label: string;
  lat: number;
  lng: number;
  city?: string;
  countryCode?: string;
}

const RADIUS_OPTIONS = [5, 15, 50, 100] as const;

function formatDistance(km: number): string {
  if (km < 1) {
    return `${Math.round(km * 1000)} m`;
  }
  return `${km < 10 ? km.toFixed(1) : Math.round(km)} km`;
}

function geolocationErrorMessage(error: GeolocationPositionError): string {
  switch (error.code) {
    case error.PERMISSION_DENIED:
      return 'Location permission was denied. Enable browser location access or search by city above.';
    case error.POSITION_UNAVAILABLE:
      return 'Your current position could not be determined. Try moving outdoors or searching by city.';
    case error.TIMEOUT:
      return 'Location request timed out. Try again or search by city above.';
    default:
      return 'Unable to read GPS coordinates right now.';
  }
}

export function MapExplorer({
  games,
  supabaseConfigured,
  initialFilters,
}: MapExplorerProps) {
  const [selectedGames, setSelectedGames] = useState<string[]>(initialFilters.games);
  const [verifiedOnly, setVerifiedOnly] = useState<boolean>(initialFilters.verifiedOnly);
  const [workingOnly, setWorkingOnly] = useState<boolean>(initialFilters.workingOnly);
  const [radiusKm, setRadiusKm] = useState<number>(initialFilters.radiusKm);
  const [keywordFilter, setKeywordFilter] = useState<string>(initialFilters.query);

  // Place/city search autocomplete state
  const [searchInput, setSearchInput] = useState<string>(initialFilters.query);
  const [suggestions, setSuggestions] = useState<GeocodeSuggestion[]>([]);
  const [suggestionsOpen, setSuggestionsOpen] = useState(false);
  const [geocodingLoading, setGeocodingLoading] = useState(false);
  const [geocodeError, setGeocodeError] = useState<string | null>(null);
  const [highlightedIndex, setHighlightedIndex] = useState<number>(-1);
  const [activePlaceLabel, setActivePlaceLabel] = useState<string | null>(null);

  // Live GPS state (transient client-only state; coordinates are never persisted)
  const [gpsStatus, setGpsStatus] = useState<'idle' | 'locating' | 'active' | 'error'>('idle');
  const [gpsError, setGpsError] = useState<string | null>(null);
  const [userLocation, setUserLocation] = useState<UserGpsLocation | null>(null);
  // Quantized query origin updated only when user moves >= 100m to prevent jitter refetches
  const [nearbyQueryOrigin, setNearbyQueryOrigin] = useState<{ lat: number; lng: number } | null>(
    null
  );
  const watchIdRef = useRef<number | null>(null);
  const hasCenteredOnFirstGpsFixRef = useRef(false);

  // Map & venue query state
  const [bounds, setBounds] = useState<ViewportBounds | null>(null);
  const [venues, setVenues] = useState<MapVenueItem[]>([]);
  const [venuesLoading, setVenuesLoading] = useState(false);
  const [venuesError, setVenuesError] = useState<string | null>(null);
  const [selectedVenueId, setSelectedVenueId] = useState<string | null>(null);
  const [flyToTarget, setFlyToTarget] = useState<MapFlyToTarget | null>(null);

  // Responsive drawer & game chip expansion (show map first on mobile)
  const [mobilePanelOpen, setMobilePanelOpen] = useState(false);
  const [showAllGames, setShowAllGames] = useState(false);

  const searchContainerRef = useRef<HTMLDivElement | null>(null);

  const isNearbyMode = gpsStatus === 'active' && userLocation !== null;

  const triggerFlyTo = useCallback((lat: number, lng: number, zoom?: number) => {
    setFlyToTarget({
      lat,
      lng,
      zoom,
      nonce: Date.now() + Math.random(),
    });
  }, []);

  // Stop active GPS watcher
  const stopLiveGps = useCallback(() => {
    if (watchIdRef.current !== null && typeof navigator !== 'undefined' && navigator.geolocation) {
      navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
    }
    hasCenteredOnFirstGpsFixRef.current = false;
    setUserLocation(null);
    setNearbyQueryOrigin(null);
    setGpsStatus('idle');
    setGpsError(null);
  }, []);

  // Start live GPS via navigator.geolocation.watchPosition
  const startLiveGps = useCallback(() => {
    if (typeof window !== 'undefined' && window.isSecureContext === false) {
      setUserLocation(null);
      setNearbyQueryOrigin(null);
      hasCenteredOnFirstGpsFixRef.current = false;
      setGpsStatus('error');
      setGpsError(
        'Live GPS requires HTTPS (or localhost). Search by city above while testing on a local network.'
      );
      setMobilePanelOpen(true);
      return;
    }

    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setUserLocation(null);
      setNearbyQueryOrigin(null);
      hasCenteredOnFirstGpsFixRef.current = false;
      setGpsStatus('error');
      setGpsError('Geolocation is not supported in this browser. Search by city instead.');
      setMobilePanelOpen(true);
      return;
    }

    if (watchIdRef.current !== null) {
      navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
    }

    setGpsStatus('locating');
    setGpsError(null);
    setActivePlaceLabel(null);
    hasCenteredOnFirstGpsFixRef.current = false;

    watchIdRef.current = navigator.geolocation.watchPosition(
      (position) => {
        const lat = position.coords.latitude;
        const lng = position.coords.longitude;
        const accuracyMeters = Number.isFinite(position.coords.accuracy)
          ? Math.round(position.coords.accuracy)
          : null;

        if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;

        setUserLocation({ lat, lng, accuracyMeters });
        setNearbyQueryOrigin((prev) => {
          if (!prev) return { lat, lng };
          return haversineDistanceKm(prev, { lat, lng }) >= 0.1 ? { lat, lng } : prev;
        });
        setGpsStatus('active');
        setGpsError(null);

        if (!hasCenteredOnFirstGpsFixRef.current) {
          hasCenteredOnFirstGpsFixRef.current = true;
          const zoomForRadius = radiusKm <= 5 ? 13 : radiusKm <= 15 ? 11.5 : radiusKm <= 50 ? 10 : 8.5;
          triggerFlyTo(lat, lng, zoomForRadius);
        }
      },
      (error) => {
        if (watchIdRef.current !== null) {
          navigator.geolocation.clearWatch(watchIdRef.current);
          watchIdRef.current = null;
        }
        setUserLocation(null);
        setNearbyQueryOrigin(null);
        hasCenteredOnFirstGpsFixRef.current = false;
        setGpsStatus('error');
        setGpsError(geolocationErrorMessage(error));
      },
      {
        enableHighAccuracy: true,
        maximumAge: 15000,
        timeout: 12000,
      }
    );
  }, [radiusKm, triggerFlyTo]);

  // Auto-trigger live GPS when arriving with ?nearby=1, and clean up watcher on unmount
  useEffect(() => {
    let startTimer: ReturnType<typeof setTimeout> | null = null;
    if (initialFilters.autoNearby) {
      startTimer = setTimeout(() => {
        startLiveGps();
      }, 0);
    }
    return () => {
      if (startTimer !== null) {
        clearTimeout(startTimer);
      }
      if (watchIdRef.current !== null && typeof navigator !== 'undefined' && navigator.geolocation) {
        navigator.geolocation.clearWatch(watchIdRef.current);
        watchIdRef.current = null;
      }
    };
    // Run only on initial mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Sync key filters (games, verified, working) to URL query string cleanly
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const url = new URL(window.location.href);

    if (selectedGames.length > 0) {
      url.searchParams.set('games', selectedGames.join(','));
    } else {
      url.searchParams.delete('games');
    }

    if (verifiedOnly) {
      url.searchParams.set('verified', '1');
    } else {
      url.searchParams.delete('verified');
      url.searchParams.delete('verifiedOnly');
    }

    if (workingOnly) {
      url.searchParams.set('working', '1');
    } else {
      url.searchParams.delete('working');
      url.searchParams.delete('workingOnly');
    }

    if (keywordFilter.trim().length > 0) {
      url.searchParams.set('q', keywordFilter.trim());
    } else {
      url.searchParams.delete('q');
    }

    const nextPath = `${url.pathname}${url.search}${url.hash}`;
    const currentPath = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (nextPath !== currentPath) {
      window.history.replaceState(window.history.state, '', nextPath);
    }
  }, [selectedGames, verifiedOnly, workingOnly, keywordFilter]);

  // Close autocomplete dropdown on outside click
  useEffect(() => {
    function handleOutsideClick(event: MouseEvent) {
      if (
        searchContainerRef.current &&
        !searchContainerRef.current.contains(event.target as Node)
      ) {
        setSuggestionsOpen(false);
      }
    }
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, []);

  // Debounced geocode autocomplete via /api/geocode (only when dropdown is open)
  useEffect(() => {
    const trimmed = searchInput.trim();
    if (trimmed.length < 2 || !suggestionsOpen) {
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setGeocodingLoading(true);
      setGeocodeError(null);
      try {
        const res = await fetch(`/api/geocode?q=${encodeURIComponent(trimmed)}`, {
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;

        const data = (await res.json()) as {
          results?: GeocodeSuggestion[];
          error?: string;
        };
        if (controller.signal.aborted) return;

        if (!res.ok) {
          setSuggestions([]);
          setGeocodeError(data.error ?? 'Place search is temporarily unavailable.');
        } else {
          setSuggestions(Array.isArray(data.results) ? data.results : []);
          setHighlightedIndex(-1);
        }
      } catch (error) {
        if (controller.signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
          return;
        }
        setSuggestions([]);
        setGeocodeError('Place search is temporarily unavailable.');
      } finally {
        if (!controller.signal.aborted) {
          setGeocodingLoading(false);
        }
      }
    }, 300);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [searchInput, suggestionsOpen]);

  // Build stable fetch endpoint so panning in nearby mode or <100m GPS jitter never triggers redundant refetches
  const venuesEndpoint = useMemo(() => {
    if (!supabaseConfigured) return null;

    const qs = new URLSearchParams();
    if (selectedGames.length > 0) qs.set('games', selectedGames.join(','));
    if (verifiedOnly) qs.set('verifiedOnly', 'true');
    if (workingOnly) qs.set('workingOnly', 'true');
    if (keywordFilter.trim().length > 0) qs.set('q', keywordFilter.trim());

    if (isNearbyMode) {
      if (!nearbyQueryOrigin) return null;
      qs.set('lat', String(nearbyQueryOrigin.lat));
      qs.set('lng', String(nearbyQueryOrigin.lng));
      qs.set('radiusKm', String(radiusKm));
      return `/api/venues/nearby?${qs.toString()}`;
    }

    if (!bounds) return null;
    qs.set('minLat', String(bounds.minLat));
    qs.set('minLng', String(bounds.minLng));
    qs.set('maxLat', String(bounds.maxLat));
    qs.set('maxLng', String(bounds.maxLng));
    return `/api/venues/bounds?${qs.toString()}`;
  }, [
    supabaseConfigured,
    isNearbyMode,
    nearbyQueryOrigin,
    radiusKm,
    bounds,
    selectedGames,
    verifiedOnly,
    workingOnly,
    keywordFilter,
  ]);

  // Fetch venues (either nearby via PostGIS ST_DWithin or viewport bounds)
  useEffect(() => {
    if (!supabaseConfigured || !venuesEndpoint) {
      return;
    }

    const endpoint = venuesEndpoint;
    const controller = new AbortController();

    async function loadVenues() {
      setVenuesLoading(true);
      setVenuesError(null);

      try {
        const res = await fetch(endpoint, { signal: controller.signal });
        if (controller.signal.aborted) return;

        const body = (await res.json()) as {
          venues?: MapVenueItem[];
          error?: string;
        };
        if (controller.signal.aborted) return;

        if (!res.ok) {
          setVenuesError(body.error ?? 'Failed to load arcades.');
          return;
        }

        setVenues(Array.isArray(body.venues) ? body.venues : []);
      } catch (error) {
        if (controller.signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
          return;
        }
        setVenuesError('Could not load arcades. Please try again.');
      } finally {
        if (!controller.signal.aborted) {
          setVenuesLoading(false);
        }
      }
    }

    void loadVenues();
    return () => controller.abort();
  }, [supabaseConfigured, venuesEndpoint]);

  const sortedVenues = useMemo(() => {
    const list = venues.map((venue) => {
      if (typeof venue.distance_km === 'number' && Number.isFinite(venue.distance_km)) {
        return venue;
      }
      if (userLocation && Number.isFinite(venue.lat) && Number.isFinite(venue.lng)) {
        return {
          ...venue,
          distance_km: haversineDistanceKm(userLocation, {
            lat: venue.lat,
            lng: venue.lng,
          }),
        };
      }
      return venue;
    });

    if (isNearbyMode || userLocation) {
      return [...list].sort((a, b) => {
        const da = a.distance_km ?? Number.POSITIVE_INFINITY;
        const db = b.distance_km ?? Number.POSITIVE_INFINITY;
        if (da !== db) return da - db;
        return a.name.localeCompare(b.name);
      });
    }

    return list;
  }, [venues, isNearbyMode, userLocation]);

  const toggleGame = (slug: string) => {
    setSelectedGames((prev) =>
      prev.includes(slug) ? prev.filter((item) => item !== slug) : [...prev, slug]
    );
  };

  const handleSelectSuggestion = (place: GeocodeSuggestion) => {
    // Switching to an explicit place jump exits active GPS nearby lock so viewport matches the place
    if (isNearbyMode) {
      stopLiveGps();
    }
    setSearchInput(place.label);
    setActivePlaceLabel(place.label);
    setKeywordFilter('');
    setSuggestionsOpen(false);
    triggerFlyTo(place.lat, place.lng, 12);
  };

  const handleApplyKeywordFilter = () => {
    setKeywordFilter(searchInput.trim());
    setSuggestionsOpen(false);
  };

  const handleClearSearch = () => {
    setSearchInput('');
    setKeywordFilter('');
    setActivePlaceLabel(null);
    setSuggestions([]);
    setSuggestionsOpen(false);
  };

  const handleResetFilters = () => {
    setSelectedGames([]);
    setVerifiedOnly(false);
    setWorkingOnly(false);
    setKeywordFilter('');
    setSearchInput('');
    setActivePlaceLabel(null);
  };

  const handleSelectVenueFromList = (venue: MapVenueItem) => {
    setSelectedVenueId(venue.id);
    triggerFlyTo(venue.lat, venue.lng, 14);
    if (typeof window !== 'undefined' && window.innerWidth < 1024) {
      setMobilePanelOpen(false);
    }
  };

  const hasActiveFilters =
    selectedGames.length > 0 || verifiedOnly || workingOnly || keywordFilter.trim().length > 0;

  const visibleGames = showAllGames ? games : games.slice(0, 7);

  return (
    <section
      aria-label="Global arcade map explorer"
      className="relative flex h-[calc(100dvh-4rem)] flex-col lg:flex-row w-full overflow-hidden bg-ground"
    >
      {/* Mobile Map / Directory switcher bar */}
      <div className="relative z-30 flex shrink-0 items-center justify-between gap-2 border-b border-line bg-surface px-4 py-2.5 lg:hidden">
        <div className="flex items-center gap-2 min-w-0">
          <h1 className="font-display text-base font-bold tracking-tight text-ink truncate">
            Arcade Map
          </h1>
          <span className="font-mono text-xs tabular-nums text-ink-muted">
            ({sortedVenues.length})
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <Button
            variant={isNearbyMode ? 'cobalt' : 'secondary'}
            size="sm"
            onClick={isNearbyMode ? stopLiveGps : startLiveGps}
            disabled={gpsStatus === 'locating'}
          >
            {gpsStatus === 'locating' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <LocateFixed className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {isNearbyMode ? 'GPS On' : 'Nearby'}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setMobilePanelOpen((prev) => !prev)}
            aria-expanded={mobilePanelOpen}
            aria-controls="map-explorer-drawer"
          >
            {mobilePanelOpen ? (
              <>
                <MapIcon className="h-3.5 w-3.5" aria-hidden="true" />
                Map
              </>
            ) : (
              <>
                <List className="h-3.5 w-3.5" aria-hidden="true" />
                Filters &amp; List
              </>
            )}
          </Button>
        </div>
      </div>

      {/* Left Side Drawer (Desktop) / Overlay Sheet (Mobile) */}
      <aside
        id="map-explorer-drawer"
        aria-label="Arcade search and filters"
        className={cn(
          'flex flex-col border-r border-line bg-surface lg:static lg:z-20 lg:w-[420px] xl:w-[440px] lg:shrink-0 lg:h-full',
          mobilePanelOpen
            ? 'rhyvia-panel-enter absolute inset-x-0 top-[53px] bottom-0 z-30 pb-[env(safe-area-inset-bottom)] lg:animate-none lg:pb-0'
            : 'hidden lg:flex'
        )}
      >
        {/* Top Controls Header */}
        <div className="shrink-0 space-y-3 border-b border-line bg-surface p-4">
          <div className="hidden lg:flex items-center justify-between gap-2">
            <h1 className="font-display text-xl font-bold tracking-[-0.02em] text-ink">
              Global Arcade Map
            </h1>
            <Link href="/venues/new" className={buttonLinkClasses('secondary', 'sm')}>
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              Add Arcade
            </Link>
          </div>

          {/* Place / City Geocode Autocomplete + Venue Filter */}
          <div ref={searchContainerRef} className="relative">
            <label htmlFor="map-place-search" className="sr-only">
              Search city, station, or arcade name
            </label>
            <div className="relative flex items-center">
              <Search
                className="pointer-events-none absolute left-3 h-4 w-4 text-ink-muted"
                aria-hidden="true"
              />
              <Input
                id="map-place-search"
                type="text"
                role="combobox"
                aria-expanded={suggestionsOpen}
                aria-controls="geocode-suggestions-list"
                aria-autocomplete="list"
                aria-activedescendant={
                  highlightedIndex >= 0 ? `geocode-option-${highlightedIndex}` : undefined
                }
                value={searchInput}
                onChange={(e) => {
                  const nextVal = e.target.value;
                  setSearchInput(nextVal);
                  if (nextVal.trim().length < 2) {
                    setSuggestions([]);
                    setGeocodeError(null);
                    setGeocodingLoading(false);
                    setSuggestionsOpen(false);
                  } else {
                    setSuggestionsOpen(true);
                  }
                }}
                onFocus={() => {
                  if (searchInput.trim().length >= 2) {
                    setSuggestionsOpen(true);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    setSuggestionsOpen(true);
                    setHighlightedIndex((prev) =>
                      suggestions.length > 0 ? (prev + 1) % suggestions.length : -1
                    );
                  } else if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    setHighlightedIndex((prev) =>
                      suggestions.length > 0
                        ? (prev - 1 + suggestions.length) % suggestions.length
                        : -1
                    );
                  } else if (e.key === 'Enter') {
                    e.preventDefault();
                    if (highlightedIndex >= 0 && suggestions[highlightedIndex]) {
                      handleSelectSuggestion(suggestions[highlightedIndex]);
                    } else {
                      handleApplyKeywordFilter();
                    }
                  } else if (e.key === 'Escape') {
                    setSuggestionsOpen(false);
                  }
                }}
                placeholder="Search city, district, or arcade..."
                className="pl-9 pr-9"
              />
              {searchInput.length > 0 ? (
                <button
                  type="button"
                  onClick={handleClearSearch}
                  aria-label="Clear search"
                  className="absolute right-2.5 rounded p-1 text-ink-muted hover:bg-subtle hover:text-ink cursor-pointer"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              ) : null}
            </div>

            {suggestionsOpen && searchInput.trim().length >= 2 ? (
              <div
                id="geocode-suggestions-list"
                role="listbox"
                aria-label="Matching places"
                className="absolute left-0 right-0 top-full z-30 mt-1.5 overflow-hidden rounded-lg border border-line-strong bg-surface shadow-lg"
              >
                {geocodingLoading ? (
                  <div className="flex items-center gap-2 px-3 py-2.5 text-xs text-ink-secondary">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    Searching places...
                  </div>
                ) : null}

                {!geocodingLoading && geocodeError ? (
                  <div className="px-3 py-2 text-xs text-minor bg-minor-bg/70">
                    {geocodeError}
                  </div>
                ) : null}

                {!geocodingLoading &&
                  suggestions.map((place, index) => (
                    <button
                      key={`${place.label}-${place.lat}-${place.lng}`}
                      id={`geocode-option-${index}`}
                      type="button"
                      role="option"
                      aria-selected={highlightedIndex === index}
                      onClick={() => handleSelectSuggestion(place)}
                      className={cn(
                        'flex w-full items-start gap-2.5 px-3 py-2 text-left text-sm transition-colors cursor-pointer',
                        highlightedIndex === index
                          ? 'bg-cobalt-soft text-ink'
                          : 'text-ink hover:bg-subtle'
                      )}
                    >
                      <MapPin
                        className="mt-0.5 h-4 w-4 shrink-0 text-cobalt"
                        aria-hidden="true"
                      />
                      <span className="min-w-0 flex-1 truncate">{place.label}</span>
                      {place.countryCode ? (
                        <span className="shrink-0 font-mono text-[11px] uppercase text-ink-muted">
                          {place.countryCode}
                        </span>
                      ) : null}
                    </button>
                  ))}

                <button
                  type="button"
                  onClick={handleApplyKeywordFilter}
                  className="flex w-full items-center gap-2 border-t border-line bg-ground/70 px-3 py-2 text-left text-xs font-medium text-ink-secondary hover:bg-subtle hover:text-ink cursor-pointer"
                >
                  <Filter className="h-3.5 w-3.5 shrink-0 text-vermilion" aria-hidden="true" />
                  Filter arcade names containing &ldquo;{searchInput.trim()}&rdquo;
                </button>
              </div>
            ) : null}
          </div>

          {/* Live GPS Controls & Radius Selector */}
          <div className="rounded-lg border border-line bg-ground p-2.5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              {!isNearbyMode ? (
                <Button
                  variant="cobalt"
                  size="sm"
                  onClick={startLiveGps}
                  disabled={gpsStatus === 'locating'}
                  className="flex-1 sm:flex-none"
                >
                  {gpsStatus === 'locating' ? (
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  ) : (
                    <Navigation className="h-4 w-4" aria-hidden="true" />
                  )}
                  {gpsStatus === 'locating' ? 'Locating GPS...' : 'Find Nearby (Live GPS)'}
                </Button>
              ) : (
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge variant="cobalt" className="font-mono tabular-nums">
                    <LocateFixed className="h-3 w-3" aria-hidden="true" />
                    Live GPS
                    {userLocation.accuracyMeters !== null
                      ? ` ±${userLocation.accuracyMeters}m`
                      : ''}
                  </Badge>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => triggerFlyTo(userLocation.lat, userLocation.lng, 13)}
                    aria-label="Recenter map on your live GPS location"
                  >
                    <Crosshair className="h-3.5 w-3.5" aria-hidden="true" />
                    Recenter
                  </Button>
                  <Button variant="ghost" size="sm" onClick={stopLiveGps}>
                    Stop GPS
                  </Button>
                </div>
              )}

              {activePlaceLabel && !isNearbyMode ? (
                <span className="truncate text-xs text-ink-secondary" title={activePlaceLabel}>
                  Near {activePlaceLabel}
                </span>
              ) : null}
            </div>

            {isNearbyMode ? (
              <div className="flex items-center justify-between gap-2 pt-0.5">
                <span className="text-xs font-medium text-ink-secondary">Search radius</span>
                <div
                  role="group"
                  aria-label="Nearby search radius"
                  className="inline-flex rounded-md border border-line bg-surface p-0.5"
                >
                  {RADIUS_OPTIONS.map((km) => {
                    const active = radiusKm === km;
                    return (
                      <button
                        key={km}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setRadiusKm(km)}
                        className={cn(
                          'rounded px-2 py-1 font-mono text-xs font-medium tabular-nums transition-colors cursor-pointer',
                          active
                            ? 'bg-cobalt text-white'
                            : 'text-ink-secondary hover:bg-subtle hover:text-ink'
                        )}
                      >
                        {km}km
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}

            {gpsError ? (
              <p
                role="alert"
                className="flex items-start gap-1.5 rounded-md border border-broken/25 bg-broken-bg px-2.5 py-1.5 text-xs text-broken"
              >
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{gpsError}</span>
              </p>
            ) : null}
          </div>

          {/* Status Toggles */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              aria-pressed={verifiedOnly}
              onClick={() => setVerifiedOnly((prev) => !prev)}
              className={cn(
                'inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors cursor-pointer',
                verifiedOnly
                  ? 'border-working/40 bg-working-bg text-working'
                  : 'border-line-strong bg-surface text-ink-secondary hover:bg-subtle hover:text-ink'
              )}
            >
              <BadgeCheck className="h-3.5 w-3.5" aria-hidden="true" />
              Verified only
            </button>

            <button
              type="button"
              aria-pressed={workingOnly}
              onClick={() => setWorkingOnly((prev) => !prev)}
              className={cn(
                'inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors cursor-pointer',
                workingOnly
                  ? 'border-working/40 bg-working-bg text-working'
                  : 'border-line-strong bg-surface text-ink-secondary hover:bg-subtle hover:text-ink'
              )}
            >
              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
              Working only
            </button>

            {hasActiveFilters ? (
              <button
                type="button"
                onClick={handleResetFilters}
                className="ml-auto text-xs font-medium text-vermilion hover:underline cursor-pointer"
              >
                Clear all
              </button>
            ) : null}
          </div>

          {/* Rhythm-Game Multi-Select Filter Chips */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-ink-secondary">
                <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                Rhythm games
                {selectedGames.length > 0 ? (
                  <span className="font-mono tabular-nums text-vermilion">
                    ({selectedGames.length})
                  </span>
                ) : null}
              </span>
              {games.length > 7 ? (
                <button
                  type="button"
                  onClick={() => setShowAllGames((prev) => !prev)}
                  className="inline-flex items-center gap-0.5 text-xs font-medium text-cobalt hover:underline cursor-pointer"
                >
                  {showAllGames ? (
                    <>
                      Show less <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                    </>
                  ) : (
                    <>
                      All {games.length} <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                    </>
                  )}
                </button>
              ) : null}
            </div>

            <div
              role="group"
              aria-label="Filter by rhythm game"
              className="flex flex-wrap gap-1.5"
            >
              {visibleGames.map((game) => {
                const active = selectedGames.includes(game.slug);
                return (
                  <button
                    key={game.slug}
                    type="button"
                    aria-pressed={active}
                    onClick={() => toggleGame(game.slug)}
                    className={cn(
                      'inline-flex h-7 items-center rounded-md border px-2.5 text-xs font-medium transition-colors cursor-pointer',
                      active
                        ? 'border-vermilion bg-vermilion text-white'
                        : 'border-line bg-ground text-ink-secondary hover:border-line-strong hover:text-ink'
                    )}
                  >
                    {game.short_name}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Results Status Bar */}
        <div
          aria-live="polite"
          className="flex shrink-0 items-center justify-between border-b border-line bg-subtle/60 px-4 py-2 text-xs text-ink-secondary"
        >
          <span className="font-medium">
            {venuesLoading ? (
              <span className="inline-flex items-center gap-1.5">
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                Searching arcades...
              </span>
            ) : isNearbyMode ? (
              <>
                <span className="font-mono font-semibold tabular-nums text-ink">
                  {sortedVenues.length}
                </span>{' '}
                {sortedVenues.length === 1 ? 'arcade' : 'arcades'} within{' '}
                <span className="font-mono tabular-nums">{radiusKm} km</span>
              </>
            ) : (
              <>
                <span className="font-mono font-semibold tabular-nums text-ink">
                  {sortedVenues.length}
                </span>{' '}
                {sortedVenues.length === 1 ? 'arcade' : 'arcades'} in map view
              </>
            )}
          </span>
          {keywordFilter.trim().length > 0 ? (
            <span className="truncate max-w-[160px] text-ink-muted">
              Query: {keywordFilter}
            </span>
          ) : null}
        </div>

        {/* Scrollable Venue List */}
        <div className="flex-1 overflow-y-auto overscroll-contain divide-y divide-line bg-surface">
          {!supabaseConfigured ? (
            <div className="p-6 text-center space-y-3">
              <p className="font-display text-sm font-bold text-ink">
                Database connection not configured yet
              </p>
              <p className="text-xs leading-relaxed text-ink-secondary">
                Set <code className="font-mono">NEXT_PUBLIC_SUPABASE_URL</code> and{' '}
                <code className="font-mono">NEXT_PUBLIC_SUPABASE_ANON_KEY</code> to query PostGIS
                venues. The vector map, live GPS beacon, and city search are ready to test now.
              </p>
            </div>
          ) : venuesError ? (
            <div role="alert" className="m-4 rounded-lg border border-broken/25 bg-broken-bg p-3.5">
              <p className="text-xs font-medium text-broken">{venuesError}</p>
            </div>
          ) : !venuesLoading && sortedVenues.length === 0 ? (
            <div className="p-6 text-center space-y-3">
              <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-full bg-subtle text-ink-secondary">
                <MapPin className="h-5 w-5" aria-hidden="true" />
              </div>
              <div className="space-y-1">
                <h2 className="font-display text-base font-bold text-ink">
                  {isNearbyMode
                    ? `No arcades found within ${radiusKm} km`
                    : 'No arcades in this area yet'}
                </h2>
                <p className="text-xs leading-relaxed text-ink-secondary">
                  {hasActiveFilters
                    ? 'Try widening your search area or clearing one of your active game or status filters.'
                    : 'RHYVIA is community-built from the ground up. Know a rhythm-game arcade here?'}
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                {hasActiveFilters ? (
                  <Button variant="secondary" size="sm" onClick={handleResetFilters}>
                    Clear filters
                  </Button>
                ) : null}
                <Link href="/venues/new" className={buttonLinkClasses('primary', 'sm')}>
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  Add an arcade
                </Link>
              </div>
            </div>
          ) : (
            <ul aria-label="Matching arcades" className="divide-y divide-line">
              {sortedVenues.map((venue) => {
                const isSelected = selectedVenueId === venue.id;
                const totalCabs = venue.games.reduce((sum, g) => sum + g.cabinet_count, 0);
                const workingCabs = venue.games.reduce((sum, g) => sum + g.working_count, 0);

                return (
                  <li
                    key={venue.id}
                    className={cn(
                      'p-4 transition-colors',
                      isSelected ? 'bg-cobalt-soft/55' : 'hover:bg-ground/80'
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <Link
                          href={`/venues/${encodeURIComponent(venue.slug)}`}
                          className="font-display text-base font-bold leading-snug text-ink hover:text-cobalt focus-visible:outline-2 focus-visible:outline-cobalt"
                        >
                          {venue.name}
                        </Link>
                        <p className="mt-0.5 text-xs text-ink-secondary">
                          {venue.city}
                          {venue.region ? `, ${venue.region}` : ''} ·{' '}
                          {countryCodeToName(venue.country_code)}
                        </p>
                        <p className="mt-0.5 text-xs text-ink-muted line-clamp-1">
                          {venue.address}
                        </p>
                      </div>

                      {typeof venue.distance_km === 'number' &&
                      Number.isFinite(venue.distance_km) ? (
                        <span className="shrink-0 rounded-md bg-cobalt-soft px-2 py-0.5 font-mono text-xs font-semibold tabular-nums text-cobalt">
                          {formatDistance(venue.distance_km)}
                        </span>
                      ) : null}
                    </div>

                    {/* Status badges */}
                    <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                      {venue.is_verified ? (
                        <Badge variant="verified">
                          <BadgeCheck className="h-3 w-3" aria-hidden="true" />
                          Verified
                        </Badge>
                      ) : null}

                      {totalCabs > 0 ? (
                        <Badge variant={workingCabs > 0 ? 'working' : 'neutral'}>
                          <span className="font-mono tabular-nums">
                            {workingCabs}/{totalCabs}
                          </span>{' '}
                          working
                        </Badge>
                      ) : null}

                      {venue.open_reports_count > 0 ? (
                        <Badge variant="minor">
                          <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                          <span className="font-mono tabular-nums">{venue.open_reports_count}</span>{' '}
                          {venue.open_reports_count === 1 ? 'issue' : 'issues'}
                        </Badge>
                      ) : null}
                    </div>

                    {/* Games present at venue */}
                    {venue.games.length > 0 ? (
                      <div className="mt-2 flex flex-wrap gap-1">
                        {venue.games.slice(0, 5).map((g) => (
                          <span
                            key={g.slug}
                            className="inline-flex items-center gap-1 rounded border border-line bg-ground px-1.5 py-0.5 text-[11px] font-medium text-ink"
                          >
                            {g.short_name}
                            <span className="font-mono text-[10px] tabular-nums text-ink-muted">
                              {g.working_count}/{g.cabinet_count}
                            </span>
                          </span>
                        ))}
                        {venue.games.length > 5 ? (
                          <span className="self-center text-[11px] text-ink-muted">
                            +{venue.games.length - 5} more
                          </span>
                        ) : null}
                      </div>
                    ) : null}

                    {/* Card Actions */}
                    <div className="mt-3 flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => handleSelectVenueFromList(venue)}
                        className="inline-flex items-center gap-1 text-xs font-semibold text-ink-secondary hover:text-cobalt cursor-pointer"
                      >
                        <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
                        Focus on map
                      </button>

                      <Link
                        href={`/venues/${encodeURIComponent(venue.slug)}`}
                        className="text-xs font-semibold text-cobalt hover:underline"
                      >
                        View cabinets &amp; reports
                      </Link>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </aside>

      {/* Main MapLibre GL Viewport — absolute inset-0 prevents iOS Safari 0px flex collapse */}
      <div className="relative flex-1 min-h-0 w-full">
        <div className="absolute inset-0">
          <RhyviaMap
            venues={sortedVenues}
            selectedVenueId={selectedVenueId}
            onSelectVenue={setSelectedVenueId}
            onBoundsChange={setBounds}
            userLocation={userLocation}
            flyToTarget={flyToTarget}
          />
        </div>
      </div>
    </section>
  );
}
