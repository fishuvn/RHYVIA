'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  BadgeCheck,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Crosshair,
  Filter,
  HelpCircle,
  Layers,
  List,
  Loader2,
  LocateFixed,
  Map as MapIcon,
  MapPin,
  Navigation,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import {
  RhyviaMap,
  prefersReducedMotion,
  type MapFlyToTarget,
  type MapViewportSnapshot,
  type UserGpsLocation,
} from '@/components/map/RhyviaMap';
import { VenuePreviewCard } from '@/components/map/VenuePreviewCard';
import { ClusterPreviewCard } from '@/components/map/ClusterPreviewCard';
import { Badge } from '@/components/ui/Badge';
import { Button, buttonLinkClasses } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import type { ActiveGameOption, MapVenueItem } from '@/lib/data/venues';
import {
  haversineDistanceKm,
  wrapLongitude,
  type ViewportBounds,
} from '@/lib/geo/bounds';
import type { VenueStatus } from '@/lib/types/database';
import {
  clusterVenues,
  computeEffectiveCabinetCount,
  formatCabinetBadge,
  quantizeZoom,
  type ClusterFilterOptions,
  type ClusterMarker,
  type GroupClusterMarker,
} from '@/lib/venues/cluster-engine';
import {
  computeClusterZoomPlan,
  describeInventoryStatus,
  formatDistanceCompact,
  formatFreshnessTimestamp,
  hasMeaningfulBoundsShift,
} from '@/lib/venues/map-discovery';
import {
  quantizeBoundsForPublicApi,
  readMapSessionState,
  writeMapSessionState,
  type MapCameraProvenance,
  type PersistedMapCamera,
} from '@/lib/venues/map-session-state';
import { cn, countryCodeToName } from '@/lib/utils';

export interface MapExplorerInitialFilters {
  games: string[];
  verifiedOnly: boolean;
  workingOnly: boolean;
  minCabinets?: number;
  status?: VenueStatus | 'all' | null;
  autoNearby: boolean;
  query: string;
  radiusKm: number;
  hasExplicitFilterParams?: boolean;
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

interface VenueFetchErrorState {
  kind: 'rate_limited' | 'network';
  message: string;
  retryAfterSec: number | null;
}

const RADIUS_OPTIONS = [5, 15, 50, 100] as const;
const MIN_CABINET_OPTIONS = [0, 2, 5, 10] as const;
const VENUE_DETAIL_MIN_ZOOM = 14.5;
const CLUSTER_MEMBER_MIN_ZOOM = 15;
const GPS_PRIVACY_GUARD_KM = 2;
// Standard-accuracy one-shot request suited for 5–100km nearby venue discovery on desktop & mobile.
const GEOLOCATION_REQUEST_OPTIONS: PositionOptions = {
  enableHighAccuracy: false,
  maximumAge: 300_000,
  timeout: 8_000,
};
// Defensive client-side bound strictly above `timeout` in case a browser never invokes either callback.
const GEOLOCATION_WATCHDOG_MS = 9_500;
const GEOLOCATION_CODE_PERMISSION_DENIED = 1;
const GEOLOCATION_CODE_POSITION_UNAVAILABLE = 2;
const GEOLOCATION_CODE_TIMEOUT = 3;

type LocationErrorKind =
  | 'permission_denied'
  | 'position_unavailable'
  | 'timeout'
  | 'insecure_context'
  | 'unsupported'
  | 'invalid_coordinates'
  | 'unknown';

type GeolocationPermissionDiagnostic = PermissionState | 'unavailable';

interface LocationDiagnostics {
  permissionState: GeolocationPermissionDiagnostic;
  errorCode: number | null;
  elapsedMs: number;
}

interface LocationErrorState {
  kind: LocationErrorKind;
  title: string;
  message: string;
  diagnostics?: LocationDiagnostics;
}

function formatDiagnosticElapsed(elapsedMs: number): string {
  const bounded = Math.max(0, Math.round(elapsedMs));
  if (bounded < 1_000) return `${bounded}ms`;
  return `${(bounded / 1_000).toFixed(1)}s`;
}
const STATUS_FILTER_OPTIONS: ReadonlyArray<{
  value: VenueStatus | 'all' | null;
  label: string;
}> = [
  { value: null, label: 'Open & temp closed' },
  { value: 'active', label: 'Active only' },
  { value: 'temporarily_closed', label: 'Temporarily closed' },
  { value: 'all', label: 'Include closed' },
];

function normalizeRadiusKm(value: number): 5 | 15 | 50 | 100 {
  return value === 5 || value === 15 || value === 50 || value === 100 ? value : 15;
}

function deriveCameraFromSnapshot(snapshot: {
  bounds: ViewportBounds;
  zoom: number;
  center?: { lat: number; lng: number };
}): PersistedMapCamera | null {
  if (!Number.isFinite(snapshot.zoom)) return null;
  const zoom = Math.min(Math.max(snapshot.zoom, 1), 19);

  if (
    snapshot.center &&
    Number.isFinite(snapshot.center.lat) &&
    Number.isFinite(snapshot.center.lng)
  ) {
    const wrappedLng =
      snapshot.center.lng >= -180 && snapshot.center.lng <= 180
        ? snapshot.center.lng
        : wrapLongitude(snapshot.center.lng);
    return {
      center: [
        Object.is(wrappedLng, -0) ? 0 : Math.min(Math.max(wrappedLng, -180), 180),
        Math.min(Math.max(snapshot.center.lat, -85), 85),
      ],
      zoom,
    };
  }

  const { minLat, maxLat, minLng, maxLng } = snapshot.bounds;
  if (
    !Number.isFinite(minLat) ||
    !Number.isFinite(maxLat) ||
    !Number.isFinite(minLng) ||
    !Number.isFinite(maxLng)
  ) {
    return null;
  }

  const lat = Math.min(Math.max((minLat + maxLat) / 2, -85), 85);
  const wMin = wrapLongitude(minLng);
  const wMax = wrapLongitude(maxLng);
  const rawLng =
    wMin > wMax
      ? wrapLongitude(wMin + (180 - wMin + (wMax + 180)) / 2)
      : wrapLongitude((wMin + wMax) / 2);
  const lng = Math.min(Math.max(rawLng, -180), 180);

  return {
    center: [lng, lat],
    zoom,
  };
}

function isNearGpsLocation(
  center: { lat: number; lng: number },
  gps: UserGpsLocation | null
): boolean {
  if (!gps) return false;
  if (
    !Number.isFinite(center.lat) ||
    !Number.isFinite(center.lng) ||
    !Number.isFinite(gps.lat) ||
    !Number.isFinite(gps.lng)
  ) {
    return false;
  }
  return haversineDistanceKm(center, { lat: gps.lat, lng: gps.lng }) < GPS_PRIVACY_GUARD_KM;
}

function shouldBlockCameraForGpsPrivacy(
  camera: PersistedMapCamera,
  provenance: MapCameraProvenance,
  gps: UserGpsLocation | null
): boolean {
  if (provenance === 'place' || provenance === 'venue') {
    return false;
  }
  return isNearGpsLocation({ lat: camera.center[1], lng: camera.center[0] }, gps);
}

function classifyGeolocationError(
  error: Pick<GeolocationPositionError, 'code'>,
  diagnostics?: LocationDiagnostics
): LocationErrorState {
  switch (error.code) {
    case GEOLOCATION_CODE_PERMISSION_DENIED:
      return {
        kind: 'permission_denied',
        title: 'Location permission denied',
        message:
          'Allow location access for this site in your browser and OS settings, then retry, or search by city.',
        diagnostics,
      };
    case GEOLOCATION_CODE_POSITION_UNAVAILABLE:
      return {
        kind: 'position_unavailable',
        title: 'Location unavailable',
        message:
          'Your browser could not determine a position from this device right now. Retry or search by city instead.',
        diagnostics,
      };
    case GEOLOCATION_CODE_TIMEOUT:
      return {
        kind: 'timeout',
        title: 'Location timed out',
        message:
          'Location acquisition timed out after permission was granted. Retry or search by city instead.',
        diagnostics,
      };
    default:
      return {
        kind: 'unknown',
        title: 'Location unavailable',
        message: 'Unable to read your location right now. Retry or search by city instead.',
        diagnostics,
      };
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
  const [minCabinets, setMinCabinets] = useState<number>(initialFilters.minCabinets ?? 0);
  const [statusFilter, setStatusFilter] = useState<VenueStatus | 'all' | null>(
    initialFilters.status ?? null
  );
  const [radiusKm, setRadiusKm] = useState<5 | 15 | 50 | 100>(() =>
    normalizeRadiusKm(initialFilters.radiusKm)
  );
  const [keywordFilter, setKeywordFilter] = useState<string>(initialFilters.query);

  // Place/city search autocomplete state
  const [searchInput, setSearchInput] = useState<string>(initialFilters.query);
  const [suggestions, setSuggestions] = useState<GeocodeSuggestion[]>([]);
  const [suggestionsOpen, setSuggestionsOpen] = useState(false);
  const [geocodingLoading, setGeocodingLoading] = useState(false);
  const [geocodeError, setGeocodeError] = useState<string | null>(null);
  const [highlightedIndex, setHighlightedIndex] = useState<number>(-1);
  const [activePlaceLabel, setActivePlaceLabel] = useState<string | null>(null);

  // One-shot foreground location state (no continuous background tracking)
  const [locationStatus, setLocationStatus] = useState<'idle' | 'locating' | 'ready' | 'error'>(
    'idle'
  );
  const [awaitingLocationPermission, setAwaitingLocationPermission] = useState(false);
  const [locationError, setLocationError] = useState<LocationErrorState | null>(null);
  const [userLocation, setUserLocation] = useState<UserGpsLocation | null>(null);
  const [searchMode, setSearchMode] = useState<'bounds' | 'nearby'>('bounds');

  // Viewport & search-area state
  const [liveViewport, setLiveViewport] = useState<{
    bounds: ViewportBounds;
    zoom: number;
    center?: { lat: number; lng: number };
  } | null>(null);
  const [searchedViewport, setSearchedViewport] = useState<{
    bounds: ViewportBounds;
    zoom: number;
  } | null>(null);
  const [areaDirty, setAreaDirty] = useState(false);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [cameraRevision, setCameraRevision] = useState(0);

  // Venue dataset, truncation, freshness & error states
  const [venues, setVenues] = useState<MapVenueItem[]>([]);
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false);
  const [lastFetchedAt, setLastFetchedAt] = useState<string | null>(null);
  const [isStaleData, setIsStaleData] = useState(false);
  const [totalInBounds, setTotalInBounds] = useState<number | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [venuesLoading, setVenuesLoading] = useState(false);
  const [venuesError, setVenuesError] = useState<VenueFetchErrorState | null>(null);

  // Synchronized map + list + preview selection
  const [selectedVenueId, setSelectedVenueId] = useState<string | null>(null);
  const [selectedClusterId, setSelectedClusterId] = useState<string | null>(null);
  const [flyToTarget, setFlyToTarget] = useState<MapFlyToTarget | null>(null);

  // Responsive drawer & game chip expansion (show map first on mobile)
  const [mobilePanelOpen, setMobilePanelOpen] = useState(false);
  const [showAllGames, setShowAllGames] = useState(false);

  const searchContainerRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const searchedViewportRef = useRef<{ bounds: ViewportBounds; zoom: number } | null>(null);
  const searchModeRef = useRef<'bounds' | 'nearby'>(searchMode);
  const userLocationRef = useRef<UserGpsLocation | null>(userLocation);
  const venuesRef = useRef<MapVenueItem[]>(venues);
  const venueListItemRefs = useRef<Map<string, HTMLLIElement>>(new Map());
  const storageHydratedRef = useRef(false);
  const hasUserInteractedRef = useRef(false);
  const lastSafeCameraRef = useRef<PersistedMapCamera | null>(null);
  const cameraProvenanceRef = useRef<MapCameraProvenance>('default');
  const isMountedRef = useRef(true);
  const locationRequestIdRef = useRef(0);
  const locationWatchdogRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const locationPermissionCleanupRef = useRef<(() => void) | null>(null);

  const clearLocationAttemptResources = useCallback(() => {
    if (locationWatchdogRef.current !== null) {
      clearTimeout(locationWatchdogRef.current);
      locationWatchdogRef.current = null;
    }
    if (locationPermissionCleanupRef.current !== null) {
      locationPermissionCleanupRef.current();
      locationPermissionCleanupRef.current = null;
    }
  }, []);

  const invalidatePendingLocationRequest = useCallback(
    (options?: { clearError?: boolean }) => {
      locationRequestIdRef.current += 1;
      clearLocationAttemptResources();
      if (!isMountedRef.current) return;
      setAwaitingLocationPermission(false);
      setLocationStatus((prev) =>
        prev === 'locating' ? (userLocationRef.current ? 'ready' : 'idle') : prev
      );
      if (options?.clearError) {
        setLocationError(null);
      }
    },
    [clearLocationAttemptResources]
  );

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      locationRequestIdRef.current += 1;
      clearLocationAttemptResources();
    };
  }, [clearLocationAttemptResources]);

  const focusCitySearch = useCallback(() => {
    if (typeof window !== 'undefined' && window.innerWidth < 1024) {
      setMobilePanelOpen(true);
    }
    const input = searchInputRef.current;
    if (input) {
      input.focus();
      if (input.value.length > 0 && typeof input.select === 'function') {
        input.select();
      }
    }
  }, []);

  const markUserInteraction = useCallback(() => {
    hasUserInteractedRef.current = true;
  }, []);

  useEffect(() => {
    if (!selectedVenueId) return;
    const el = venueListItemRefs.current.get(selectedVenueId);
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({
        block: 'nearest',
        behavior: prefersReducedMotion() ? 'auto' : 'smooth',
      });
    }
  }, [selectedVenueId]);

  useEffect(() => {
    searchedViewportRef.current = searchedViewport;
  }, [searchedViewport]);

  useEffect(() => {
    searchModeRef.current = searchMode;
  }, [searchMode]);

  useEffect(() => {
    userLocationRef.current = userLocation;
  }, [userLocation]);

  useEffect(() => {
    venuesRef.current = venues;
  }, [venues]);

  const isNearbyMode = searchMode === 'nearby' && userLocation !== null;

  const gameNameBySlug = useMemo(() => {
    const map = new Map<string, string>();
    for (const g of games) {
      map.set(g.slug.toLowerCase(), g.short_name || g.name);
    }
    return map;
  }, [games]);

  const activeGameNames = useMemo(
    () => selectedGames.map((slug) => gameNameBySlug.get(slug.toLowerCase()) ?? slug),
    [selectedGames, gameNameBySlug]
  );

  const resolveInitialCamera = useCallback((): PersistedMapCamera | null => {
    if (initialFilters.autoNearby) {
      return null;
    }
    const saved = readMapSessionState();
    if (!saved?.camera) {
      return null;
    }
    cameraProvenanceRef.current = 'restored';
    lastSafeCameraRef.current = saved.camera;
    return saved.camera;
  }, [initialFilters.autoNearby]);

  // Hydrate non-PII filters & selectedVenueId once on client mount without SSR mismatch
  useEffect(() => {
    let cancelled = false;
    const saved = readMapSessionState();

    if (saved?.camera && lastSafeCameraRef.current === null) {
      lastSafeCameraRef.current = saved.camera;
      if (!initialFilters.autoNearby && cameraProvenanceRef.current === 'default') {
        cameraProvenanceRef.current = 'restored';
      }
    }

    const shouldRestoreFilters = Boolean(
      saved && !initialFilters.hasExplicitFilterParams && !initialFilters.autoNearby
    );
    const shouldRestoreVenue = Boolean(
      saved &&
        !initialFilters.hasExplicitFilterParams &&
        !initialFilters.autoNearby &&
        saved.selectedVenueId
    );

    if (!shouldRestoreFilters && !shouldRestoreVenue) {
      storageHydratedRef.current = true;
      return;
    }

    const validGameSlugs = new Set(games.map((g) => g.slug.toLowerCase()));

    queueMicrotask(() => {
      if (cancelled || !saved) return;
      if (shouldRestoreFilters) {
        const validSavedGames = saved.filters.games.filter((slug) =>
          validGameSlugs.has(slug.toLowerCase())
        );
        setSelectedGames(validSavedGames);
        setVerifiedOnly(saved.filters.verifiedOnly);
        setWorkingOnly(saved.filters.workingOnly);
        setMinCabinets(saved.filters.minCabinets);
        setStatusFilter(saved.filters.status);
        setRadiusKm(saved.filters.radiusKm);
        setKeywordFilter(saved.filters.query);
        setActivePlaceLabel(saved.filters.activePlaceLabel);
        if (saved.filters.query) {
          setSearchInput(saved.filters.query);
        } else if (saved.filters.activePlaceLabel) {
          setSearchInput(saved.filters.activePlaceLabel);
        }
      }
      if (shouldRestoreVenue && saved.selectedVenueId) {
        setSelectedVenueId(saved.selectedVenueId);
      }
      storageHydratedRef.current = true;
    });

    return () => {
      cancelled = true;
    };
    // Run only once on initial mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Persist non-PII map continuity state (NEVER persists GPS/location/nearby coordinates)
  useEffect(() => {
    if (!storageHydratedRef.current || !hasUserInteractedRef.current) return;
    writeMapSessionState({
      camera: lastSafeCameraRef.current,
      filters: {
        games: selectedGames,
        verifiedOnly,
        workingOnly,
        minCabinets,
        status: statusFilter,
        query: keywordFilter,
        activePlaceLabel,
        radiusKm,
      },
      selectedVenueId,
    });
  }, [
    selectedGames,
    verifiedOnly,
    workingOnly,
    minCabinets,
    statusFilter,
    keywordFilter,
    activePlaceLabel,
    radiusKm,
    selectedVenueId,
    cameraRevision,
  ]);

  const triggerFlyTo = useCallback(
    (
      lat: number,
      lng: number,
      options?: { zoom?: number; minZoom?: number; bounds?: MapFlyToTarget['bounds'] }
    ) => {
      setFlyToTarget({
        lat,
        lng,
        zoom: options?.zoom,
        minZoom: options?.minZoom,
        bounds: options?.bounds,
        nonce: Date.now() + Math.random(),
      });
    },
    []
  );

  // Handle debounced map viewport updates: auto-load initial viewport or programmatic jumps,
  // prompt "Search this area" after meaningful manual pans without firing redundant requests.
  const handleViewportChange = useCallback((snapshot: MapViewportSnapshot) => {
    setLiveViewport({
      bounds: snapshot.bounds,
      zoom: snapshot.zoom,
      center: snapshot.center,
    });

    if (snapshot.userInitiated) {
      cameraProvenanceRef.current = 'user';
    }

    const provenance = cameraProvenanceRef.current;
    const isPersistableProvenance =
      provenance === 'place' ||
      provenance === 'venue' ||
      (provenance === 'user' && snapshot.userInitiated);
    const canPersistCamera =
      searchModeRef.current !== 'nearby' &&
      provenance !== 'gps' &&
      isPersistableProvenance;

    if (canPersistCamera) {
      const safeCamera = deriveCameraFromSnapshot(snapshot);
      if (
        safeCamera &&
        !shouldBlockCameraForGpsPrivacy(safeCamera, provenance, userLocationRef.current)
      ) {
        lastSafeCameraRef.current = safeCamera;
        hasUserInteractedRef.current = true;
        setCameraRevision((rev) => rev + 1);
      }
    }

    const prevSearched = searchedViewportRef.current;
    if (!prevSearched) {
      setSearchedViewport({ bounds: snapshot.bounds, zoom: snapshot.zoom });
      setAreaDirty(false);
      return;
    }

    if (!snapshot.userInitiated) {
      // Programmatic jump (place search, cluster zoom) — update bounds if in bounds mode
      if (searchModeRef.current === 'bounds') {
        setSearchedViewport({ bounds: snapshot.bounds, zoom: snapshot.zoom });
        setAreaDirty(false);
      }
      return;
    }

    // Manual pan/zoom past threshold -> surface "Search this area" button cleanly
    if (
      hasMeaningfulBoundsShift(
        prevSearched.bounds,
        snapshot.bounds,
        prevSearched.zoom,
        snapshot.zoom
      )
    ) {
      setAreaDirty(true);
    }
  }, []);

  // Commit current map viewport as the searched area
  const handleSearchThisArea = useCallback(() => {
    if (!liveViewport) return;
    invalidatePendingLocationRequest();
    cameraProvenanceRef.current = 'user';
    searchModeRef.current = 'bounds';
    setSearchMode('bounds');
    setSearchedViewport({ bounds: liveViewport.bounds, zoom: liveViewport.zoom });
    setAreaDirty(false);
    setSelectedClusterId(null);
    const safeCamera = deriveCameraFromSnapshot(liveViewport);
    if (
      safeCamera &&
      !shouldBlockCameraForGpsPrivacy(
        safeCamera,
        cameraProvenanceRef.current,
        userLocationRef.current
      )
    ) {
      lastSafeCameraRef.current = safeCamera;
      hasUserInteractedRef.current = true;
      setCameraRevision((rev) => rev + 1);
    }
    setRefreshNonce((n) => n + 1);
  }, [liveViewport, invalidatePendingLocationRequest]);

  // One-shot foreground Locate Me via navigator.geolocation.getCurrentPosition
  const locateMeOnce = useCallback(() => {
    const requestId = locationRequestIdRef.current + 1;
    locationRequestIdRef.current = requestId;
    clearLocationAttemptResources();

    const revealMobileError = () => {
      if (typeof window !== 'undefined' && window.innerWidth < 1024) {
        setMobilePanelOpen(true);
      }
    };

    if (typeof window !== 'undefined' && window.isSecureContext === false) {
      setAwaitingLocationPermission(false);
      setLocationStatus('error');
      setLocationError({
        kind: 'insecure_context',
        title: 'HTTPS required for location',
        message:
          'Location requires HTTPS (or localhost). Search by city above while testing on a local network.',
      });
      revealMobileError();
      return;
    }

    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setAwaitingLocationPermission(false);
      setLocationStatus('error');
      setLocationError({
        kind: 'unsupported',
        title: 'Location unsupported',
        message: 'Geolocation is not supported in this browser. Search by city instead.',
      });
      revealMobileError();
      return;
    }

    const requestStartedAt = Date.now();
    let acquisitionStartedAt: number | null = null;
    let resolvedPermissionState: GeolocationPermissionDiagnostic | null = null;
    let settled = false;

    const isCurrentAttempt = () =>
      !settled && isMountedRef.current && locationRequestIdRef.current === requestId;

    const armAcquisitionWatchdog = (startedAt: number) => {
      if (locationWatchdogRef.current !== null) {
        clearTimeout(locationWatchdogRef.current);
        locationWatchdogRef.current = null;
      }
      const remainingMs = Math.max(0, GEOLOCATION_WATCHDOG_MS - (Date.now() - startedAt));
      locationWatchdogRef.current = setTimeout(() => {
        if (!isCurrentAttempt()) {
          return;
        }
        settled = true;
        locationRequestIdRef.current += 1;
        clearLocationAttemptResources();
        setAwaitingLocationPermission(false);
        setLocationStatus('error');
        setLocationError(
          classifyGeolocationError(
            { code: GEOLOCATION_CODE_TIMEOUT },
            {
              permissionState: resolvedPermissionState ?? 'granted',
              errorCode: GEOLOCATION_CODE_TIMEOUT,
              elapsedMs: Math.max(0, Math.round(Date.now() - startedAt)),
            }
          )
        );
        revealMobileError();
      }, remainingMs);
    };

    // Preserve current map, viewport, and selected place until valid coordinates arrive.
    setLocationStatus('locating');
    setLocationError(null);
    setAwaitingLocationPermission(false);

    // Observe geolocation permission state concurrently without delaying the synchronous user-gesture call.
    // The client-side acquisition watchdog only arms once permission is confirmed `'granted'` so a slow
    // browser permission prompt never triggers a false acquisition timeout.
    if (typeof navigator.permissions?.query === 'function') {
      try {
        void navigator.permissions
          .query({ name: 'geolocation' })
          .then((permissionStatus) => {
            if (!isCurrentAttempt()) return;
            resolvedPermissionState = permissionStatus.state;

            if (permissionStatus.state === 'granted') {
              setAwaitingLocationPermission(false);
              acquisitionStartedAt = requestStartedAt;
              armAcquisitionWatchdog(requestStartedAt);
              return;
            }

            if (permissionStatus.state === 'prompt') {
              setAwaitingLocationPermission(true);
              if (typeof permissionStatus.addEventListener === 'function') {
                const handlePermissionChange = () => {
                  if (!isCurrentAttempt()) return;
                  resolvedPermissionState = permissionStatus.state;
                  if (permissionStatus.state === 'granted') {
                    setAwaitingLocationPermission(false);
                    const grantedAt = Date.now();
                    acquisitionStartedAt = grantedAt;
                    armAcquisitionWatchdog(grantedAt);
                  } else if (permissionStatus.state === 'denied') {
                    setAwaitingLocationPermission(false);
                    clearLocationAttemptResources();
                  }
                };
                permissionStatus.addEventListener('change', handlePermissionChange);
                locationPermissionCleanupRef.current = () => {
                  permissionStatus.removeEventListener('change', handlePermissionChange);
                };
              }
            }
          })
          .catch(() => {
            if (!isCurrentAttempt()) return;
            resolvedPermissionState = 'unavailable';
          });
      } catch {
        resolvedPermissionState = 'unavailable';
      }
    }

    try {
      navigator.geolocation.getCurrentPosition(
        (position) => {
          if (!isCurrentAttempt()) {
            return;
          }
          settled = true;
          clearLocationAttemptResources();
          setAwaitingLocationPermission(false);

          const lat = position.coords.latitude;
          const lng = position.coords.longitude;
          const accuracyMeters = Number.isFinite(position.coords.accuracy)
            ? Math.round(position.coords.accuracy)
            : null;

          if (
            !Number.isFinite(lat) ||
            !Number.isFinite(lng) ||
            lat < -90 ||
            lat > 90 ||
            lng < -180 ||
            lng > 180
          ) {
            setLocationStatus('error');
            setLocationError({
              kind: 'invalid_coordinates',
              title: 'Location unavailable',
              message: 'Received invalid location coordinates. Retry or search by city instead.',
              diagnostics: {
                permissionState: resolvedPermissionState ?? 'granted',
                errorCode: null,
                elapsedMs: Math.max(
                  0,
                  Math.round(Date.now() - (acquisitionStartedAt ?? requestStartedAt))
                ),
              },
            });
            revealMobileError();
            return;
          }

          const nextLocation: UserGpsLocation = { lat, lng, accuracyMeters };
          cameraProvenanceRef.current = 'gps';
          searchModeRef.current = 'nearby';
          userLocationRef.current = nextLocation;
          setUserLocation(nextLocation);
          setActivePlaceLabel(null);
          setLocationStatus('ready');
          setLocationError(null);
          setSearchMode('nearby');
          setAreaDirty(false);
          setSelectedClusterId(null);

          const zoomForRadius =
            radiusKm <= 5 ? 13 : radiusKm <= 15 ? 11.5 : radiusKm <= 50 ? 10 : 8.5;
          triggerFlyTo(lat, lng, { zoom: zoomForRadius });
        },
        (error) => {
          if (!isCurrentAttempt()) {
            return;
          }
          settled = true;
          clearLocationAttemptResources();
          setAwaitingLocationPermission(false);
          const numericCode =
            typeof error.code === 'number' && Number.isFinite(error.code) ? error.code : null;
          const permissionState: GeolocationPermissionDiagnostic =
            resolvedPermissionState ??
            (numericCode === GEOLOCATION_CODE_PERMISSION_DENIED ? 'denied' : 'unavailable');
          const elapsedOrigin = acquisitionStartedAt ?? requestStartedAt;
          setLocationStatus('error');
          setLocationError(
            classifyGeolocationError(error, {
              permissionState,
              errorCode: numericCode,
              elapsedMs: Math.max(0, Math.round(Date.now() - elapsedOrigin)),
            })
          );
          revealMobileError();
        },
        GEOLOCATION_REQUEST_OPTIONS
      );
    } catch {
      if (!isCurrentAttempt()) {
        return;
      }
      settled = true;
      clearLocationAttemptResources();
      setAwaitingLocationPermission(false);
      setLocationStatus('error');
      setLocationError(
        classifyGeolocationError(
          { code: 0 },
          {
            permissionState: resolvedPermissionState ?? 'unavailable',
            errorCode: null,
            elapsedMs: Math.max(0, Math.round(Date.now() - requestStartedAt)),
          }
        )
      );
      revealMobileError();
    }
  }, [clearLocationAttemptResources, radiusKm, triggerFlyTo]);

  const handleReturnToUserLocation = useCallback(() => {
    if (!userLocation) {
      locateMeOnce();
      return;
    }
    invalidatePendingLocationRequest({ clearError: true });
    cameraProvenanceRef.current = 'gps';
    searchModeRef.current = 'nearby';
    setSearchMode('nearby');
    setAreaDirty(false);
    const zoomForRadius =
      radiusKm <= 5 ? 13 : radiusKm <= 15 ? 11.5 : radiusKm <= 50 ? 10 : 8.5;
    triggerFlyTo(userLocation.lat, userLocation.lng, { zoom: zoomForRadius });
  }, [userLocation, locateMeOnce, invalidatePendingLocationRequest, radiusKm, triggerFlyTo]);

  const handleClearNearbyMode = useCallback(() => {
    invalidatePendingLocationRequest();
    cameraProvenanceRef.current = 'default';
    searchModeRef.current = 'bounds';
    setSearchMode('bounds');
    if (liveViewport) {
      setSearchedViewport({ bounds: liveViewport.bounds, zoom: liveViewport.zoom });
      setAreaDirty(false);
    }
  }, [liveViewport, invalidatePendingLocationRequest]);

  // Auto-trigger one-shot Locate Me when arriving with ?nearby=1
  useEffect(() => {
    if (!initialFilters.autoNearby) return;
    const timer = setTimeout(() => {
      locateMeOnce();
    }, 0);
    return () => clearTimeout(timer);
    // Run only on initial mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Sync key filters to URL query string cleanly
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

    if (minCabinets > 0) {
      url.searchParams.set('minCabinets', String(minCabinets));
    } else {
      url.searchParams.delete('minCabinets');
    }

    if (statusFilter) {
      url.searchParams.set('status', statusFilter);
    } else {
      url.searchParams.delete('status');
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
  }, [selectedGames, verifiedOnly, workingOnly, minCabinets, statusFilter, keywordFilter]);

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

  // Debounced geocode autocomplete via /api/geocode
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

  // Build authoritative M3.2 API query URL
  const venuesEndpoint = useMemo(() => {
    if (!supabaseConfigured) return null;

    const qs = new URLSearchParams();
    if (selectedGames.length > 0) qs.set('games', selectedGames.join(','));
    if (verifiedOnly) qs.set('verifiedOnly', 'true');
    if (workingOnly) qs.set('workingOnly', 'true');
    if (minCabinets > 0) qs.set('minCabinets', String(minCabinets));
    if (statusFilter) qs.set('status', statusFilter);
    if (keywordFilter.trim().length > 0) qs.set('q', keywordFilter.trim());

    if (isNearbyMode && userLocation) {
      qs.set('lat', String(userLocation.lat));
      qs.set('lng', String(userLocation.lng));
      qs.set('radiusKm', String(radiusKm));
      return `/api/venues/nearby?${qs.toString()}`;
    }

    if (!searchedViewport) return null;
    const quantizedBounds = quantizeBoundsForPublicApi(searchedViewport.bounds);
    qs.set('minLat', String(quantizedBounds.minLat));
    qs.set('minLng', String(quantizedBounds.minLng));
    qs.set('maxLat', String(quantizedBounds.maxLat));
    qs.set('maxLng', String(quantizedBounds.maxLng));
    return `/api/venues/bounds?${qs.toString()}`;
  }, [
    supabaseConfigured,
    isNearbyMode,
    userLocation,
    radiusKm,
    searchedViewport,
    selectedGames,
    verifiedOnly,
    workingOnly,
    minCabinets,
    statusFilter,
    keywordFilter,
  ]);

  // Fetch venues with AbortController cancellation + explicit 429, network, stale, and truncation states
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

        if (res.status === 429) {
          const retryRaw = res.headers.get('Retry-After');
          const retryAfterSec =
            retryRaw && Number.isFinite(Number(retryRaw)) ? Number(retryRaw) : null;
          setVenuesError({
            kind: 'rate_limited',
            retryAfterSec,
            message: retryAfterSec
              ? `Rate limit reached. Please wait ${retryAfterSec}s before refreshing.`
              : 'Rate limit reached. Please wait a moment before refreshing.',
          });
          if (venuesRef.current.length > 0) {
            setIsStaleData(true);
          }
          return;
        }

        const body = (await res.json()) as {
          venues?: MapVenueItem[];
          configured?: boolean;
          error?: string;
          meta?: {
            count?: number;
            totalInBounds?: number;
            truncated?: boolean;
          };
        };
        if (controller.signal.aborted) return;

        if (!res.ok) {
          setVenuesError({
            kind: 'network',
            retryAfterSec: null,
            message: body.error ?? 'Failed to load arcades. Please try again.',
          });
          if (venuesRef.current.length > 0) {
            setIsStaleData(true);
          }
          return;
        }

        const nextVenues = Array.isArray(body.venues) ? body.venues : [];
        setVenues(nextVenues);
        setHasLoadedOnce(true);
        setLastFetchedAt(new Date().toISOString());
        setIsStaleData(false);
        setVenuesError(null);

        if (typeof body.meta?.totalInBounds === 'number') {
          setTotalInBounds(body.meta.totalInBounds);
          setTruncated(Boolean(body.meta.truncated));
        } else {
          setTotalInBounds(null);
          setTruncated(false);
        }
      } catch (error) {
        if (controller.signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
          return;
        }
        setVenuesError({
          kind: 'network',
          retryAfterSec: null,
          message: 'Network error while loading arcades. Check your connection and retry.',
        });
        if (venuesRef.current.length > 0) {
          setIsStaleData(true);
        }
      } finally {
        if (!controller.signal.aborted) {
          setVenuesLoading(false);
        }
      }
    }

    void loadVenues();
    return () => controller.abort();
  }, [supabaseConfigured, venuesEndpoint, refreshNonce]);

  const activeClusterFilter = useMemo<ClusterFilterOptions>(
    () => ({
      gameSlugs: selectedGames,
      workingOnly,
      verifiedOnly,
      minCabinets,
      status: statusFilter,
    }),
    [selectedGames, workingOnly, verifiedOnly, minCabinets, statusFilter]
  );

  // Attach distance ONLY when userLocation is available, and filter/sort list consistently
  const sortedVenues = useMemo(() => {
    const qualifying = venues
      .filter((venue) => computeEffectiveCabinetCount(venue, activeClusterFilter).included)
      .map((venue) => {
        if (!userLocation) {
          if (typeof venue.distance_km === 'number') {
            const { distance_km: _ignored, ...rest } = venue;
            void _ignored;
            return rest as MapVenueItem;
          }
          return venue;
        }
        if (typeof venue.distance_km === 'number' && Number.isFinite(venue.distance_km)) {
          return venue;
        }
        if (Number.isFinite(venue.lat) && Number.isFinite(venue.lng)) {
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

    if (userLocation) {
      return [...qualifying].sort((a, b) => {
        const da = a.distance_km ?? Number.POSITIVE_INFINITY;
        const db = b.distance_km ?? Number.POSITIVE_INFINITY;
        if (da !== db) return da - db;
        return a.name.localeCompare(b.name);
      });
    }

    return qualifying;
  }, [venues, activeClusterFilter, userLocation]);

  // Authoritative M3.2 CabinetClusterEngine execution (quantized to 0.5 zoom increments)
  const effectiveZoom = quantizeZoom(liveViewport?.zoom ?? 2.1);

  const clusterOutput = useMemo(
    () =>
      clusterVenues({
        venues: sortedVenues,
        zoom: effectiveZoom,
        filter: activeClusterFilter,
        totalInBounds,
        truncated,
      }),
    [sortedVenues, effectiveZoom, activeClusterFilter, totalInBounds, truncated]
  );

  const venuesById = useMemo(() => {
    const map = new Map<string, MapVenueItem>();
    for (const v of sortedVenues) {
      map.set(v.id, v);
    }
    return map;
  }, [sortedVenues]);

  const selectedVenue = useMemo(
    () => (selectedVenueId ? venuesById.get(selectedVenueId) ?? null : null),
    [selectedVenueId, venuesById]
  );

  const selectedCluster = useMemo<GroupClusterMarker | null>(() => {
    if (!selectedClusterId) return null;
    const found = clusterOutput.markers.find(
      (m): m is GroupClusterMarker => m.kind === 'cluster' && m.id === selectedClusterId
    );
    return found ?? null;
  }, [selectedClusterId, clusterOutput.markers]);

  const selectedClusterMembers = useMemo(() => {
    if (!selectedCluster) return [];
    const list: MapVenueItem[] = [];
    for (const id of selectedCluster.memberVenueIds) {
      const v = venuesById.get(id);
      if (v) list.push(v);
    }
    return list;
  }, [selectedCluster, venuesById]);

  const selectedMarkerId = useMemo(() => {
    if (selectedVenueId) return `venue:${selectedVenueId}`;
    if (selectedCluster) return selectedCluster.id;
    return null;
  }, [selectedVenueId, selectedCluster]);

  const handleSelectMarker = useCallback(
    (marker: ClusterMarker | null) => {
      markUserInteraction();
      if (!marker) {
        setSelectedVenueId(null);
        setSelectedClusterId(null);
        return;
      }
      if (marker.kind === 'cluster') {
        setSelectedVenueId(null);
        setSelectedClusterId(marker.id);
      } else {
        invalidatePendingLocationRequest();
        cameraProvenanceRef.current = 'venue';
        setSelectedClusterId(null);
        setSelectedVenueId(marker.venueId);
        triggerFlyTo(marker.lat, marker.lng, { minZoom: VENUE_DETAIL_MIN_ZOOM });
      }
    },
    [invalidatePendingLocationRequest, markUserInteraction, triggerFlyTo]
  );

  const handleZoomIntoCluster = useCallback(
    (cluster: GroupClusterMarker) => {
      markUserInteraction();
      cameraProvenanceRef.current = 'venue';
      const plan = computeClusterZoomPlan(cluster, liveViewport?.zoom ?? 10);
      setSelectedClusterId(null);
      triggerFlyTo(plan.lat, plan.lng, { zoom: plan.zoom, bounds: plan.bounds });
    },
    [liveViewport?.zoom, markUserInteraction, triggerFlyTo]
  );

  const toggleGame = (slug: string) => {
    markUserInteraction();
    setSelectedGames((prev) =>
      prev.includes(slug) ? prev.filter((item) => item !== slug) : [...prev, slug]
    );
  };

  const handleSelectSuggestion = (place: GeocodeSuggestion) => {
    markUserInteraction();
    invalidatePendingLocationRequest({ clearError: true });
    cameraProvenanceRef.current = 'place';
    searchModeRef.current = 'bounds';
    setSearchMode('bounds');
    setSearchInput(place.label);
    setActivePlaceLabel(place.label);
    setKeywordFilter('');
    setSuggestionsOpen(false);
    setSelectedClusterId(null);
    triggerFlyTo(place.lat, place.lng, { zoom: 12 });
  };

  const handleApplyKeywordFilter = () => {
    markUserInteraction();
    setKeywordFilter(searchInput.trim());
    setSuggestionsOpen(false);
  };

  const handleClearSearch = () => {
    markUserInteraction();
    setSearchInput('');
    setKeywordFilter('');
    setActivePlaceLabel(null);
    setSuggestions([]);
    setSuggestionsOpen(false);
  };

  const handleResetFilters = () => {
    markUserInteraction();
    setSelectedGames([]);
    setVerifiedOnly(false);
    setWorkingOnly(false);
    setMinCabinets(0);
    setStatusFilter(null);
    setKeywordFilter('');
    setSearchInput('');
    setActivePlaceLabel(null);
    setSelectedVenueId(null);
  };

  const handleSelectVenueFromList = (venue: MapVenueItem) => {
    markUserInteraction();
    invalidatePendingLocationRequest();
    cameraProvenanceRef.current = 'venue';
    setSelectedClusterId(null);
    setSelectedVenueId(venue.id);
    triggerFlyTo(venue.lat, venue.lng, { minZoom: VENUE_DETAIL_MIN_ZOOM });
    if (typeof window !== 'undefined' && window.innerWidth < 1024) {
      setMobilePanelOpen(false);
    }
  };

  const handleSelectVenueFromCluster = (venue: MapVenueItem) => {
    markUserInteraction();
    invalidatePendingLocationRequest();
    cameraProvenanceRef.current = 'venue';
    setSelectedClusterId(null);
    setSelectedVenueId(venue.id);
    triggerFlyTo(venue.lat, venue.lng, { minZoom: CLUSTER_MEMBER_MIN_ZOOM });
  };

  const hasActiveFilters =
    selectedGames.length > 0 ||
    verifiedOnly ||
    workingOnly ||
    minCabinets > 0 ||
    statusFilter !== null ||
    keywordFilter.trim().length > 0;

  const visibleGames = showAllGames ? games : games.slice(0, 7);
  const clusterCountOnMap = clusterOutput.markers.filter((m) => m.kind === 'cluster').length;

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
            {clusterOutput.totalCabinets} cabs · {clusterOutput.totalVenues}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <Button
            variant={isNearbyMode ? 'cobalt' : 'secondary'}
            size="sm"
            onClick={locateMeOnce}
            disabled={locationStatus === 'locating'}
          >
            {locationStatus === 'locating' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <LocateFixed className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            Locate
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
                ref={searchInputRef}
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
                  <div className="px-3 py-2 text-xs text-minor bg-minor-bg/70">{geocodeError}</div>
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

          {/* One-Shot Locate Me & Nearby Controls */}
          <div className="rounded-lg border border-line bg-ground p-2.5 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  variant={isNearbyMode ? 'cobalt' : 'secondary'}
                  size="sm"
                  onClick={locateMeOnce}
                  disabled={locationStatus === 'locating'}
                >
                  {locationStatus === 'locating' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Navigation className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  {locationStatus === 'locating' ? 'Locating...' : 'Locate Me'}
                </Button>

                {userLocation ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={handleReturnToUserLocation}
                    aria-label="Return map to my location"
                  >
                    <Crosshair className="h-3.5 w-3.5" aria-hidden="true" />
                    My location
                  </Button>
                ) : null}

                {isNearbyMode ? (
                  <Button variant="ghost" size="sm" onClick={handleClearNearbyMode}>
                    Explore map
                  </Button>
                ) : null}
              </div>

              {activePlaceLabel && !isNearbyMode ? (
                <span className="truncate text-xs text-ink-secondary" title={activePlaceLabel}>
                  Near {activePlaceLabel}
                </span>
              ) : null}
            </div>

            {isNearbyMode ? (
              <div className="flex items-center justify-between gap-2 pt-0.5">
                <span className="text-xs font-medium text-ink-secondary">Nearby radius</span>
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
                        onClick={() => {
                          markUserInteraction();
                          setRadiusKm(km);
                        }}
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

            {locationStatus === 'locating' && awaitingLocationPermission ? (
              <p role="status" className="text-xs text-ink-secondary">
                Waiting for browser location permission...
              </p>
            ) : null}

            {locationError ? (
              <div
                role="alert"
                data-error-kind={locationError.kind}
                data-permission-state={locationError.diagnostics?.permissionState}
                data-error-code={
                  locationError.diagnostics?.errorCode != null
                    ? String(locationError.diagnostics.errorCode)
                    : undefined
                }
                data-elapsed-ms={
                  locationError.diagnostics != null
                    ? String(locationError.diagnostics.elapsedMs)
                    : undefined
                }
                className="space-y-2 rounded-md border border-broken/25 bg-broken-bg px-2.5 py-2 text-xs text-broken"
              >
                <div className="flex items-start gap-1.5">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <div className="space-y-0.5">
                    <p className="font-semibold">{locationError.title}</p>
                    <p>{locationError.message}</p>
                    {locationError.diagnostics ? (
                      <p className="font-mono text-[11px] tabular-nums opacity-85">
                        Permission: {locationError.diagnostics.permissionState}
                        {locationError.diagnostics.errorCode !== null
                          ? ` · Code: ${locationError.diagnostics.errorCode}`
                          : ''}
                        {' · '}
                        {formatDiagnosticElapsed(locationError.diagnostics.elapsedMs)}
                      </p>
                    ) : null}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5 pl-5">
                  {locationError.kind !== 'insecure_context' &&
                  locationError.kind !== 'unsupported' ? (
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={locateMeOnce}
                      disabled={locationStatus === 'locating'}
                      className="h-7 px-2.5 text-xs"
                    >
                      <RefreshCw className="h-3 w-3" aria-hidden="true" />
                      Retry
                    </Button>
                  ) : null}
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={focusCitySearch}
                    className="h-7 px-2.5 text-xs"
                  >
                    <Search className="h-3 w-3" aria-hidden="true" />
                    Search by city
                  </Button>
                </div>
              </div>
            ) : null}
          </div>

          {/* Inventory & Status Filters */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                aria-pressed={verifiedOnly}
                onClick={() => {
                  markUserInteraction();
                  setVerifiedOnly((prev) => !prev);
                }}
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
                onClick={() => {
                  markUserInteraction();
                  setWorkingOnly((prev) => !prev);
                }}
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

            <div className="grid grid-cols-2 gap-2">
              <label className="block space-y-1 text-[11px] font-medium text-ink-secondary">
                <span>Min cabinets</span>
                <select
                  aria-label="Minimum cabinets"
                  value={minCabinets}
                  onChange={(e) => {
                    markUserInteraction();
                    setMinCabinets(Number(e.target.value));
                  }}
                  className="h-8 w-full rounded-md border border-line-strong bg-surface px-2 text-xs text-ink"
                >
                  {MIN_CABINET_OPTIONS.map((count) => (
                    <option key={count} value={count}>
                      {count === 0 ? 'Any count' : `${count}+ cabinets`}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block space-y-1 text-[11px] font-medium text-ink-secondary">
                <span>Venue status</span>
                <select
                  aria-label="Venue status"
                  value={statusFilter ?? ''}
                  onChange={(e) => {
                    markUserInteraction();
                    const val = e.target.value;
                    setStatusFilter(val === '' ? null : (val as VenueStatus | 'all'));
                  }}
                  className="h-8 w-full rounded-md border border-line-strong bg-surface px-2 text-xs text-ink"
                >
                  {STATUS_FILTER_OPTIONS.map((opt) => (
                    <option key={opt.label} value={opt.value ?? ''}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </div>

          {/* Rhythm-Game Multi-Select Filter Chips (Canonical Backend Catalogue) */}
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

            {/* Active filter removable chips */}
            {hasActiveFilters ? (
              <div
                aria-label="Active filters"
                className="flex flex-wrap items-center gap-1 pt-1"
              >
                {selectedGames.map((slug) => (
                  <button
                    key={`active-${slug}`}
                    type="button"
                    onClick={() => toggleGame(slug)}
                    aria-label={`Remove ${gameNameBySlug.get(slug) ?? slug} filter`}
                    className="inline-flex items-center gap-1 rounded-full border border-vermilion/30 bg-vermilion-soft px-2 py-0.5 text-[11px] font-medium text-vermilion-ink cursor-pointer"
                  >
                    {gameNameBySlug.get(slug) ?? slug}
                    <X className="h-3 w-3" aria-hidden="true" />
                  </button>
                ))}
                {minCabinets > 0 ? (
                  <button
                    type="button"
                    onClick={() => {
                      markUserInteraction();
                      setMinCabinets(0);
                    }}
                    aria-label="Remove minimum cabinets filter"
                    className="inline-flex items-center gap-1 rounded-full border border-line-strong bg-subtle px-2 py-0.5 text-[11px] font-medium text-ink cursor-pointer"
                  >
                    {minCabinets}+ cabinets
                    <X className="h-3 w-3" aria-hidden="true" />
                  </button>
                ) : null}
                {statusFilter ? (
                  <button
                    type="button"
                    onClick={() => {
                      markUserInteraction();
                      setStatusFilter(null);
                    }}
                    aria-label="Remove status filter"
                    className="inline-flex items-center gap-1 rounded-full border border-line-strong bg-subtle px-2 py-0.5 text-[11px] font-medium text-ink cursor-pointer"
                  >
                    Status: {statusFilter}
                    <X className="h-3 w-3" aria-hidden="true" />
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>

        {/* Cabinet-Aware Results Status Bar */}
        <div
          aria-live="polite"
          className="flex shrink-0 items-center justify-between gap-2 border-b border-line bg-subtle/60 px-4 py-2 text-xs text-ink-secondary"
        >
          <div className="min-w-0">
            {venuesLoading && !hasLoadedOnce ? (
              <span className="inline-flex items-center gap-1.5 font-medium">
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                Loading arcades...
              </span>
            ) : (
              <span className="font-medium">
                <span className="font-mono font-semibold tabular-nums text-ink">
                  {clusterOutput.totalCabinets}
                </span>{' '}
                {clusterOutput.totalCabinets === 1 ? 'cabinet' : 'cabinets'} ·{' '}
                <span className="font-mono font-semibold tabular-nums text-ink">
                  {clusterOutput.totalVenues}
                </span>{' '}
                {clusterOutput.totalVenues === 1 ? 'venue' : 'venues'}
                {clusterOutput.unknownInventoryVenueCount > 0 ? (
                  <span className="text-minor">
                    {' · '}
                    {clusterOutput.unknownInventoryVenueCount} unknown
                  </span>
                ) : null}
                {isNearbyMode ? ` within ${radiusKm} km` : ' in area'}
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={() => setRefreshNonce((n) => n + 1)}
            disabled={venuesLoading || !supabaseConfigured}
            aria-label="Refresh venues"
            className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-xs font-medium text-cobalt hover:bg-subtle disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw
              className={cn('h-3.5 w-3.5', venuesLoading && 'animate-spin')}
              aria-hidden="true"
            />
            Refresh
          </button>
        </div>

        {/* Truncated Viewport Banner */}
        {truncated ? (
          <div
            role="status"
            className="flex shrink-0 items-start gap-2 border-b border-minor/25 bg-minor-bg px-4 py-2 text-xs text-minor"
          >
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>
              Showing <span className="font-mono tabular-nums">{venues.length}</span> of{' '}
              <span className="font-mono tabular-nums">{totalInBounds ?? venues.length}</span>{' '}
              venues in this area. Zoom in to load all results and exact cluster totals.
            </span>
          </div>
        ) : null}

        {/* Stale Data Banner (when previous results remain visible during/after failed refresh) */}
        {isStaleData && venues.length > 0 ? (
          <div
            role="status"
            className="flex shrink-0 items-center justify-between gap-2 border-b border-minor/25 bg-minor-bg px-4 py-2 text-xs text-minor"
          >
            <span className="inline-flex items-center gap-1.5">
              <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              Stale data
              {lastFetchedAt ? ` (cached ${formatFreshnessTimestamp(lastFetchedAt)})` : ''}. Results
              may be outdated.
            </span>
            <button
              type="button"
              onClick={() => setRefreshNonce((n) => n + 1)}
              className="shrink-0 font-semibold underline cursor-pointer"
            >
              Retry
            </button>
          </div>
        ) : null}

        {/* Scrollable Synchronized Venue List */}
        <div className="flex-1 overflow-y-auto overscroll-contain divide-y divide-line bg-surface">
          {!supabaseConfigured ? (
            <div className="p-6 text-center space-y-3">
              <p className="font-display text-sm font-bold text-ink">
                Database connection not configured yet
              </p>
              <p className="text-xs leading-relaxed text-ink-secondary">
                Set <code className="font-mono">NEXT_PUBLIC_SUPABASE_URL</code> and{' '}
                <code className="font-mono">NEXT_PUBLIC_SUPABASE_ANON_KEY</code> to query PostGIS
                venues. The vector map, Locate Me, and city search are ready to test now.
              </p>
            </div>
          ) : null}

          {supabaseConfigured && venuesError ? (
            <div
              role="alert"
              className="m-4 flex items-start justify-between gap-3 rounded-lg border border-broken/25 bg-broken-bg p-3.5"
            >
              <div className="space-y-1">
                <p className="text-xs font-semibold text-broken">
                  {venuesError.kind === 'rate_limited'
                    ? 'Too many venue requests (429)'
                    : 'Unable to load arcades'}
                </p>
                <p className="text-xs text-broken/90">{venuesError.message}</p>
              </div>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setRefreshNonce((n) => n + 1)}
              >
                Retry
              </Button>
            </div>
          ) : null}

          {supabaseConfigured && !venuesError && !venuesLoading && sortedVenues.length === 0 ? (
            <div className="p-6 text-center space-y-3">
              <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-full bg-subtle text-ink-secondary">
                <MapPin className="h-5 w-5" aria-hidden="true" />
              </div>
              <div className="space-y-1">
                <h2 className="font-display text-base font-bold text-ink">
                  {selectedGames.length > 0
                    ? `No venues with ${activeGameNames.join(', ')} in this area`
                    : isNearbyMode
                      ? `No nearby arcades within ${radiusKm} km`
                      : 'No arcades in this area yet'}
                </h2>
                <p className="text-xs leading-relaxed text-ink-secondary">
                  {hasActiveFilters
                    ? 'Try widening your map view or removing one of your active game or inventory filters.'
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
          ) : null}

          {supabaseConfigured && sortedVenues.length > 0 ? (
            <ul aria-label="Matching arcades" className="divide-y divide-line">
              {sortedVenues.map((venue) => {
                const isSelected = selectedVenueId === venue.id;
                const evalRes = computeEffectiveCabinetCount(venue, activeClusterFilter);
                const badgeLabel = formatCabinetBadge(
                  evalRes.effectiveCount,
                  evalRes.inventoryStatus
                );
                const invDesc = describeInventoryStatus(
                  evalRes.inventoryStatus,
                  evalRes.effectiveCount
                );
                const verifiedText = formatFreshnessTimestamp(venue.verified_at);
                const confirmedText = formatFreshnessTimestamp(venue.last_inventory_confirmed_at);

                return (
                  <li
                    key={venue.id}
                    ref={(node) => {
                      if (node) {
                        venueListItemRefs.current.set(venue.id, node);
                      } else {
                        venueListItemRefs.current.delete(venue.id);
                      }
                    }}
                    data-selected={isSelected ? 'true' : 'false'}
                    className={cn(
                      'p-4 transition-colors',
                      isSelected ? 'bg-cobalt-soft/55' : 'hover:bg-ground/80'
                    )}
                  >
                    <div className="flex items-start gap-3">
                      {/* Prominent cabinet count badge synced with map marker */}
                      <button
                        type="button"
                        onClick={() => handleSelectVenueFromList(venue)}
                        aria-pressed={isSelected}
                        aria-label={`Select ${venue.name}, ${invDesc.label}`}
                        className={cn(
                          'flex h-10 min-w-10 shrink-0 flex-col items-center justify-center rounded-lg border px-1.5 font-mono tabular-nums cursor-pointer',
                          isSelected
                            ? 'border-cobalt bg-cobalt text-white'
                            : evalRes.inventoryStatus === 'unknown'
                              ? 'border-minor/35 bg-minor-bg text-minor'
                              : evalRes.inventoryStatus === 'zero_confirmed'
                                ? 'border-working/35 bg-ground text-ink'
                                : 'border-vermilion/25 bg-vermilion-soft text-vermilion-ink'
                        )}
                      >
                        <span className="text-sm font-bold leading-none">{badgeLabel}</span>
                        <span className="mt-0.5 text-[9px] uppercase">
                          {evalRes.inventoryStatus === 'unknown' ? 'unk' : 'cabs'}
                        </span>
                      </button>

                      <div className="min-w-0 flex-1">
                        <div className="flex items-start justify-between gap-2">
                          <Link
                            href={`/venues/${encodeURIComponent(venue.slug)}`}
                            className="font-display text-base font-bold leading-snug text-ink hover:text-cobalt focus-visible:outline-2 focus-visible:outline-cobalt"
                          >
                            {venue.name}
                          </Link>

                          {userLocation &&
                          typeof venue.distance_km === 'number' &&
                          Number.isFinite(venue.distance_km) ? (
                            <span className="shrink-0 rounded-md bg-cobalt-soft px-2 py-0.5 font-mono text-xs font-semibold tabular-nums text-cobalt">
                              {formatDistanceCompact(venue.distance_km)}
                            </span>
                          ) : null}
                        </div>

                        <p className="mt-0.5 text-xs text-ink-secondary">
                          {venue.city}
                          {venue.region ? `, ${venue.region}` : ''} ·{' '}
                          {countryCodeToName(venue.country_code)}
                        </p>
                        <p className="mt-0.5 text-xs text-ink-muted line-clamp-1">
                          {venue.address}
                        </p>
                      </div>
                    </div>

                    {/* Inventory & Verification Status Badges (never color-only) */}
                    <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                      <Badge variant={invDesc.badgeVariant}>
                        {evalRes.inventoryStatus === 'unknown' ? (
                          <HelpCircle className="h-3 w-3" aria-hidden="true" />
                        ) : (
                          <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                        )}
                        {invDesc.label}
                      </Badge>

                      {venue.is_verified ? (
                        <Badge variant="verified">
                          <BadgeCheck className="h-3 w-3" aria-hidden="true" />
                          Verified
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

                    {/* Separate freshness metadata */}
                    {verifiedText || confirmedText ? (
                      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-ink-muted">
                        {verifiedText ? (
                          <span className="inline-flex items-center gap-1">
                            <ShieldCheck className="h-3 w-3 text-working" aria-hidden="true" />
                            Verified {verifiedText}
                          </span>
                        ) : null}
                        {confirmedText ? (
                          <span className="inline-flex items-center gap-1">
                            <Clock className="h-3 w-3 text-cobalt" aria-hidden="true" />
                            Confirmed {confirmedText}
                          </span>
                        ) : null}
                      </div>
                    ) : null}

                    {/* Games present at venue */}
                    {venue.games.length > 0 ? (
                      <div className="mt-2 flex flex-wrap gap-1">
                        {venue.games.slice(0, 5).map((g) => (
                          <span
                            key={g.slug}
                            className={cn(
                              'inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[11px] font-medium',
                              selectedGames.includes(g.slug.toLowerCase())
                                ? 'border-vermilion/40 bg-vermilion-soft text-vermilion-ink'
                                : 'border-line bg-ground text-ink'
                            )}
                          >
                            {g.short_name}
                            <span className="font-mono text-[10px] tabular-nums opacity-80">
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
                        aria-pressed={isSelected}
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
          ) : null}
        </div>
      </aside>

      {/* Main MapLibre GL Viewport — absolute inset-0 prevents iOS Safari 0px flex collapse */}
      <div className="relative flex-1 min-h-0 w-full">
        <div className="absolute inset-0">
          <RhyviaMap
            markers={clusterOutput.markers}
            selectedMarkerId={selectedMarkerId}
            onSelectMarker={handleSelectMarker}
            onViewportChange={handleViewportChange}
            userLocation={userLocation}
            flyToTarget={flyToTarget}
            resolveInitialCamera={resolveInitialCamera}
          />
        </div>

        {/* Floating Map Top Controls: Search This Area & Current Area Pill */}
        <div className="pointer-events-none absolute inset-x-0 top-3 z-20 flex flex-col items-center gap-2 px-4">
          {areaDirty && supabaseConfigured ? (
            <Button
              variant="primary"
              size="sm"
              onClick={handleSearchThisArea}
              className="pointer-events-auto rounded-full shadow-md"
            >
              <Search className="h-3.5 w-3.5" aria-hidden="true" />
              Search this area
            </Button>
          ) : null}

          {venuesLoading && hasLoadedOnce ? (
            <span
              role="status"
              className="pointer-events-auto inline-flex items-center gap-1.5 rounded-full border border-line bg-surface/95 px-3 py-1 text-xs font-medium text-ink shadow-sm"
            >
              <Loader2 className="h-3.5 w-3.5 animate-spin text-cobalt" aria-hidden="true" />
              Updating area...
            </span>
          ) : null}
        </div>

        {/* Keyboard-Accessible Cluster Selector Bar when clusters exist on map */}
        {clusterCountOnMap > 0 && !selectedVenue && !selectedCluster ? (
          <div className="pointer-events-none absolute left-3 bottom-10 z-20 hidden max-w-[calc(100%-6rem)] sm:flex flex-wrap gap-1.5">
            {clusterOutput.markers
              .filter((m): m is GroupClusterMarker => m.kind === 'cluster')
              .slice(0, 4)
              .map((cluster) => (
                <button
                  key={cluster.id}
                  type="button"
                  onClick={() => handleSelectMarker(cluster)}
                  aria-label={`Inspect cluster: ${cluster.summaryLabel}`}
                  className="pointer-events-auto inline-flex items-center gap-1.5 rounded-full border border-line-strong bg-surface/95 px-2.5 py-1 text-xs font-medium text-ink shadow-sm hover:border-cobalt hover:text-cobalt cursor-pointer"
                >
                  <Layers className="h-3 w-3 text-cobalt" aria-hidden="true" />
                  <span className="font-mono font-bold tabular-nums">{cluster.badgeLabel}</span>
                  <span className="text-ink-secondary">
                    · {cluster.venueCount} {cluster.venueCount === 1 ? 'venue' : 'venues'}
                  </span>
                </button>
              ))}
          </div>
        ) : null}

        {/* Return-to-location floating map action when user location is known */}
        {userLocation ? (
          <div className="absolute right-3 bottom-10 z-20">
            <Button
              variant="secondary"
              size="sm"
              onClick={handleReturnToUserLocation}
              aria-label="Return to my location"
              className="rounded-full shadow-md"
            >
              <Crosshair className="h-3.5 w-3.5 text-cobalt" aria-hidden="true" />
              <span className="hidden sm:inline">My location</span>
            </Button>
          </div>
        ) : null}

        {/* Floating Non-Obscuring Venue or Cluster Preview Card */}
        {selectedVenue ? (
          <div className="pointer-events-none absolute inset-x-3 bottom-3 z-20 flex justify-center sm:justify-start sm:left-4 sm:right-auto sm:bottom-4">
            <div className="pointer-events-auto w-full max-w-[380px]">
              <VenuePreviewCard
                key={selectedVenue.id}
                venue={selectedVenue}
                filter={activeClusterFilter}
                activeGameNames={activeGameNames}
                hasUserLocation={userLocation !== null}
                isStale={isStaleData}
                onClose={() => {
                  markUserInteraction();
                  setSelectedVenueId(null);
                }}
              />
            </div>
          </div>
        ) : selectedCluster ? (
          <div className="pointer-events-none absolute inset-x-3 bottom-3 z-20 flex justify-center sm:justify-start sm:left-4 sm:right-auto sm:bottom-4">
            <div className="pointer-events-auto w-full max-w-[380px]">
              <ClusterPreviewCard
                cluster={selectedCluster}
                memberVenues={selectedClusterMembers}
                filter={activeClusterFilter}
                activeGameNames={activeGameNames}
                hasUserLocation={userLocation !== null}
                truncated={truncated}
                totalInBounds={totalInBounds}
                onSelectVenue={handleSelectVenueFromCluster}
                onZoomIntoCluster={handleZoomIntoCluster}
                onClose={() => setSelectedClusterId(null)}
              />
            </div>
          </div>
        ) : null}
      </div>
    </section>
  );
}
