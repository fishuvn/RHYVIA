'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import type maplibregl from 'maplibre-gl';
import type { GeoJSONSource, Map as MapLibreMap, Marker, Popup } from 'maplibre-gl';
import { AlertTriangle, MapPinOff, X } from 'lucide-react';
import { getMapStyleUrlForTheme } from '@/lib/env';
import { wrapLongitude, type ViewportBounds } from '@/lib/geo/bounds';
import type { MapVenueItem } from '@/lib/data/venues';
import { useTheme } from '@/components/theme/ThemeProvider';
import { cn } from '@/lib/utils';

export interface UserGpsLocation {
  lat: number;
  lng: number;
  accuracyMeters: number | null;
}

export interface MapFlyToTarget {
  lat: number;
  lng: number;
  zoom?: number;
  nonce: number;
}

export interface RhyviaMapProps {
  venues: MapVenueItem[];
  selectedVenueId: string | null;
  onSelectVenue: (venueId: string | null) => void;
  onBoundsChange?: (bounds: ViewportBounds) => void;
  userLocation: UserGpsLocation | null;
  flyToTarget: MapFlyToTarget | null;
  className?: string;
}

const DEFAULT_CENTER: [number, number] = [15, 24];
const DEFAULT_ZOOM = 2.1;
const MOVEEND_DEBOUNCE_MS = 250;
const FALLBACK_WORLD_BOUNDS: ViewportBounds = {
  minLat: -85,
  minLng: -180,
  maxLat: 85,
  maxLng: 180,
};

const SOURCE_VENUES = 'rhyvia-venues';
const LAYER_CLUSTERS = 'rhyvia-venue-clusters';
const LAYER_CLUSTER_COUNT = 'rhyvia-venue-cluster-count';
const LAYER_WARNING_RING = 'rhyvia-venue-warning-ring';
const LAYER_PINS = 'rhyvia-venue-pins';

const SOURCE_GPS_ACCURACY = 'rhyvia-gps-accuracy';
const LAYER_GPS_ACCURACY_FILL = 'rhyvia-gps-accuracy-fill';
const LAYER_GPS_ACCURACY_LINE = 'rhyvia-gps-accuracy-line';

function hasWebGLSupport(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  try {
    const canvas = document.createElement('canvas');
    const gl =
      canvas.getContext('webgl2') ||
      canvas.getContext('webgl') ||
      canvas.getContext('experimental-webgl');
    return Boolean(gl);
  } catch {
    return false;
  }
}

function clampLat(lat: number): number {
  return Math.min(Math.max(lat, -90), 90);
}

function normalizeMapBounds(map: MapLibreMap): ViewportBounds {
  const b = map.getBounds();
  const minLat = clampLat(b.getSouth());
  const maxLat = clampLat(b.getNorth());
  const rawMinLng = b.getWest();
  const rawMaxLng = b.getEast();

  if (Math.abs(maxLat - minLat) < 0.0001 || Math.abs(rawMaxLng - rawMinLng) < 0.0001) {
    return FALLBACK_WORLD_BOUNDS;
  }

  if (rawMaxLng - rawMinLng >= 360) {
    return { minLat, minLng: -180, maxLat, maxLng: 180 };
  }

  return {
    minLat,
    minLng: wrapLongitude(rawMinLng),
    maxLat,
    maxLng: wrapLongitude(rawMaxLng),
  };
}

function buildVenuesGeoJson(
  venues: MapVenueItem[]
): GeoJSON.FeatureCollection<GeoJSON.Point> {
  const features: Array<GeoJSON.Feature<GeoJSON.Point>> = [];

  for (const venue of venues) {
    if (!Number.isFinite(venue.lat) || !Number.isFinite(venue.lng)) continue;
    features.push({
      type: 'Feature',
      geometry: {
        type: 'Point',
        coordinates: [venue.lng, venue.lat],
      },
      properties: {
        id: venue.id,
        slug: venue.slug,
        open_reports_count: venue.open_reports_count,
        is_verified: venue.is_verified,
      },
    });
  }

  return {
    type: 'FeatureCollection',
    features,
  };
}

function buildAccuracyCircleGeoJson(
  location: UserGpsLocation | null
): GeoJSON.FeatureCollection<GeoJSON.Polygon> {
  if (
    !location ||
    !Number.isFinite(location.lat) ||
    !Number.isFinite(location.lng) ||
    location.accuracyMeters === null ||
    !Number.isFinite(location.accuracyMeters) ||
    location.accuracyMeters <= 0
  ) {
    return { type: 'FeatureCollection', features: [] };
  }

  const clampedMeters = Math.min(Math.max(location.accuracyMeters, 15), 5000);
  const steps = 48;
  const earthRadiusMeters = 6371008.8;
  const latRad = (location.lat * Math.PI) / 180;
  const lngRad = (location.lng * Math.PI) / 180;
  const angularDistance = clampedMeters / earthRadiusMeters;

  const ring: Array<[number, number]> = [];
  for (let i = 0; i <= steps; i += 1) {
    const bearing = (i / steps) * 2 * Math.PI;
    const destLatRad = Math.asin(
      Math.sin(latRad) * Math.cos(angularDistance) +
        Math.cos(latRad) * Math.sin(angularDistance) * Math.cos(bearing)
    );
    const destLngRad =
      lngRad +
      Math.atan2(
        Math.sin(bearing) * Math.sin(angularDistance) * Math.cos(latRad),
        Math.cos(angularDistance) - Math.sin(latRad) * Math.sin(destLatRad)
      );
    ring.push([(destLngRad * 180) / Math.PI, (destLatRad * 180) / Math.PI]);
  }

  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: {},
        geometry: {
          type: 'Polygon',
          coordinates: [ring],
        },
      },
    ],
  };
}

function formatDistanceLabel(km: number): string {
  if (km < 1) {
    return `${Math.round(km * 1000)} m away`;
  }
  return `${km < 10 ? km.toFixed(1) : Math.round(km)} km away`;
}

/**
 * Builds an XSS-safe DOM tree for a MapLibre popup using strictly createElement + textContent.
 * Never uses innerHTML or template-interpolated HTML strings.
 */
function buildSafeVenuePopupNode(venue: MapVenueItem): HTMLDivElement {
  const root = document.createElement('div');
  root.className = 'min-w-[220px] max-w-[280px] space-y-2 text-left';

  const header = document.createElement('div');
  header.className = 'flex items-start justify-between gap-2 pr-4';

  const title = document.createElement('h3');
  title.className = 'font-display text-sm font-bold leading-snug text-ink';
  title.textContent = venue.name;
  header.appendChild(title);

  if (venue.is_verified) {
    const verified = document.createElement('span');
    verified.className =
      'shrink-0 rounded-full border border-working/30 bg-working-bg px-2 py-0.5 text-[11px] font-medium text-working';
    verified.textContent = 'Verified';
    header.appendChild(verified);
  }
  root.appendChild(header);

  const locationParts = [venue.city, venue.region, venue.country_code].filter(
    (part): part is string => Boolean(part && part.trim().length > 0)
  );
  if (locationParts.length > 0) {
    const loc = document.createElement('p');
    loc.className = 'text-xs font-medium text-ink-secondary';
    loc.textContent = locationParts.join(', ');
    root.appendChild(loc);
  }

  if (venue.address) {
    const address = document.createElement('p');
    address.className = 'text-xs text-ink-muted leading-snug';
    address.textContent = venue.address;
    root.appendChild(address);
  }

  if (typeof venue.distance_km === 'number' && Number.isFinite(venue.distance_km)) {
    const dist = document.createElement('p');
    dist.className = 'font-mono text-xs font-medium tabular-nums text-cobalt';
    dist.textContent = formatDistanceLabel(venue.distance_km);
    root.appendChild(dist);
  }

  if (venue.games.length > 0) {
    const chips = document.createElement('div');
    chips.className = 'flex flex-wrap gap-1 pt-0.5';

    const visibleGames = venue.games.slice(0, 4);
    for (const game of visibleGames) {
      const chip = document.createElement('span');
      chip.className =
        'inline-flex items-center rounded-md border border-line bg-ground px-1.5 py-0.5 text-[11px] font-medium text-ink';
      chip.textContent = `${game.short_name} ${game.working_count}/${game.cabinet_count}`;
      chips.appendChild(chip);
    }

    if (venue.games.length > 4) {
      const more = document.createElement('span');
      more.className = 'text-[11px] font-medium text-ink-muted self-center pl-0.5';
      more.textContent = `+${venue.games.length - 4} more`;
      chips.appendChild(more);
    }

    root.appendChild(chips);
  }

  if (venue.open_reports_count > 0) {
    const alert = document.createElement('p');
    alert.className =
      'rounded-md border border-minor/25 bg-minor-bg px-2 py-1 text-[11px] font-medium text-minor';
    alert.textContent = `${venue.open_reports_count} open ${
      venue.open_reports_count === 1 ? 'issue report' : 'issue reports'
    }`;
    root.appendChild(alert);
  }

  const footer = document.createElement('div');
  footer.className = 'pt-1 border-t border-line';

  const link = document.createElement('a');
  link.setAttribute('href', `/venues/${encodeURIComponent(venue.slug)}`);
  link.className =
    'inline-flex items-center text-xs font-semibold text-cobalt hover:underline focus-visible:outline-2 focus-visible:outline-cobalt';
  link.textContent = 'Open venue details';
  footer.appendChild(link);
  root.appendChild(footer);

  return root;
}

function buildGpsMarkerElement(): HTMLDivElement {
  const wrapper = document.createElement('div');
  wrapper.className = 'relative flex h-6 w-6 items-center justify-center';
  wrapper.setAttribute('role', 'img');
  wrapper.setAttribute('aria-label', 'Your live GPS location');

  const pulse = document.createElement('span');
  pulse.className =
    'rhyvia-gps-ring absolute inline-flex h-6 w-6 rounded-full bg-cobalt/40';
  wrapper.appendChild(pulse);

  const dot = document.createElement('span');
  dot.className =
    'relative inline-flex h-3.5 w-3.5 rounded-full border-2 border-surface bg-cobalt shadow-sm';
  wrapper.appendChild(dot);

  return wrapper;
}

export function RhyviaMap({
  venues,
  selectedVenueId,
  onSelectVenue,
  onBoundsChange,
  userLocation,
  flyToTarget,
  className,
}: RhyviaMapProps) {
  const { resolvedTheme } = useTheme();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const maplibreModuleRef = useRef<typeof maplibregl | null>(null);
  const currentStyleUrlRef = useRef<string | null>(null);
  const resolvedThemeRef = useRef(resolvedTheme);
  const userLocationRef = useRef<UserGpsLocation | null>(userLocation);
  const popupRef = useRef<Popup | null>(null);
  const popupCloseHandlerRef = useRef<(() => void) | null>(null);
  const gpsMarkerRef = useRef<Marker | null>(null);
  const venuesByIdRef = useRef<Map<string, MapVenueItem>>(new Map());
  const onSelectVenueRef = useRef(onSelectVenue);
  const onBoundsChangeRef = useRef(onBoundsChange);
  const selectedVenueIdRef = useRef(selectedVenueId);

  const [mapReady, setMapReady] = useState(false);
  const [webglUnavailable, setWebglUnavailable] = useState(false);
  const [tileNotice, setTileNotice] = useState<string | null>(null);

  const selectedVenue = useMemo(
    () => (selectedVenueId ? venues.find((v) => v.id === selectedVenueId) ?? null : null),
    [venues, selectedVenueId]
  );

  useEffect(() => {
    onSelectVenueRef.current = onSelectVenue;
  }, [onSelectVenue]);

  useEffect(() => {
    onBoundsChangeRef.current = onBoundsChange;
  }, [onBoundsChange]);

  useEffect(() => {
    selectedVenueIdRef.current = selectedVenueId;
  }, [selectedVenueId]);

  useEffect(() => {
    resolvedThemeRef.current = resolvedTheme;
  }, [resolvedTheme]);

  useEffect(() => {
    userLocationRef.current = userLocation;
  }, [userLocation]);

  useEffect(() => {
    const nextMap = new Map<string, MapVenueItem>();
    for (const v of venues) {
      nextMap.set(v.id, v);
    }
    venuesByIdRef.current = nextMap;
  }, [venues]);

  // Initialize MapLibre GL client-only
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let cancelled = false;
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    let initialBoundsTimer: ReturnType<typeof setTimeout> | null = null;
    let emittedInitialBounds = false;
    let mapInstance: MapLibreMap | null = null;
    let resizeObserver: ResizeObserver | null = null;

    const emitBounds = (nextBounds: ViewportBounds) => {
      emittedInitialBounds = true;
      if (initialBoundsTimer) {
        clearTimeout(initialBoundsTimer);
        initialBoundsTimer = null;
      }
      onBoundsChangeRef.current?.(nextBounds);
    };

    // Never leave the venue list stuck at 0 if vector style/tiles take >2s on mobile networks
    initialBoundsTimer = setTimeout(() => {
      if (!cancelled && !emittedInitialBounds) {
        emitBounds(FALLBACK_WORLD_BOUNDS);
      }
    }, 2000);

    async function initMap() {
      if (!hasWebGLSupport()) {
        if (!cancelled) {
          setWebglUnavailable(true);
          emitBounds(FALLBACK_WORLD_BOUNDS);
        }
        return;
      }
      try {
        const mod = await import('maplibre-gl');
        const maplibregl = mod.default;
        if (cancelled || !container) return;

        maplibreModuleRef.current = maplibregl;
        const initialStyleUrl = getMapStyleUrlForTheme(resolvedThemeRef.current);
        currentStyleUrlRef.current = initialStyleUrl;

        mapInstance = new maplibregl.Map({
          container,
          style: initialStyleUrl,
          center: DEFAULT_CENTER,
          zoom: DEFAULT_ZOOM,
          minZoom: 1,
          maxZoom: 19,
          attributionControl: { compact: true },
        });

        mapRef.current = mapInstance;

        if (typeof ResizeObserver !== 'undefined') {
          resizeObserver = new ResizeObserver(() => {
            if (!cancelled && mapInstance) {
              mapInstance.resize();
            }
          });
          resizeObserver.observe(container);
        }

        mapInstance.addControl(new maplibregl.NavigationControl({ showCompass: true }), 'top-right');
        mapInstance.addControl(
          new maplibregl.ScaleControl({ maxWidth: 120, unit: 'metric' }),
          'bottom-left'
        );

        mapInstance.on('error', () => {
          if (!cancelled) {
            setTileNotice(
              'Map tiles encountered a loading issue. The arcade list and filters remain fully functional.'
            );
          }
        });

        const ensureSourcesAndLayers = () => {
          if (cancelled || !mapInstance) return;
          const isDark = resolvedThemeRef.current === 'dark';

          if (!mapInstance.getSource(SOURCE_GPS_ACCURACY)) {
            mapInstance.addSource(SOURCE_GPS_ACCURACY, {
              type: 'geojson',
              data: buildAccuracyCircleGeoJson(userLocationRef.current),
            });
          }

          if (!mapInstance.getLayer(LAYER_GPS_ACCURACY_FILL)) {
            mapInstance.addLayer({
              id: LAYER_GPS_ACCURACY_FILL,
              type: 'fill',
              source: SOURCE_GPS_ACCURACY,
              paint: {
                'fill-color': isDark ? '#4D88FF' : '#1756D6',
                'fill-opacity': isDark ? 0.16 : 0.12,
              },
            });
          }

          if (!mapInstance.getLayer(LAYER_GPS_ACCURACY_LINE)) {
            mapInstance.addLayer({
              id: LAYER_GPS_ACCURACY_LINE,
              type: 'line',
              source: SOURCE_GPS_ACCURACY,
              paint: {
                'line-color': isDark ? '#4D88FF' : '#1756D6',
                'line-opacity': 0.5,
                'line-width': 1.5,
              },
            });
          }

          if (!mapInstance.getSource(SOURCE_VENUES)) {
            mapInstance.addSource(SOURCE_VENUES, {
              type: 'geojson',
              data: buildVenuesGeoJson(Array.from(venuesByIdRef.current.values())),
              cluster: true,
              clusterMaxZoom: 13,
              clusterRadius: 50,
            });
          }

          if (!mapInstance.getLayer(LAYER_CLUSTERS)) {
            mapInstance.addLayer({
              id: LAYER_CLUSTERS,
              type: 'circle',
              source: SOURCE_VENUES,
              filter: ['has', 'point_count'],
              paint: {
                'circle-color': isDark ? '#F1EFEA' : '#12151C',
                'circle-radius': ['step', ['get', 'point_count'], 16, 10, 21, 50, 27],
                'circle-stroke-width': 2.5,
                'circle-stroke-color': isDark ? '#0E1117' : '#FFFFFF',
              },
            });
          }

          if (!mapInstance.getLayer(LAYER_CLUSTER_COUNT)) {
            mapInstance.addLayer({
              id: LAYER_CLUSTER_COUNT,
              type: 'symbol',
              source: SOURCE_VENUES,
              filter: ['has', 'point_count'],
              layout: {
                'text-field': ['get', 'point_count_abbreviated'],
                'text-size': 12,
              },
              paint: {
                'text-color': isDark ? '#0E1117' : '#FFFFFF',
              },
            });
          }

          if (!mapInstance.getLayer(LAYER_WARNING_RING)) {
            mapInstance.addLayer({
              id: LAYER_WARNING_RING,
              type: 'circle',
              source: SOURCE_VENUES,
              filter: [
                'all',
                ['!', ['has', 'point_count']],
                ['>', ['get', 'open_reports_count'], 0],
              ],
              paint: {
                'circle-radius': 14,
                'circle-color': isDark ? 'rgba(251, 191, 36, 0.2)' : 'rgba(154, 91, 0, 0.16)',
                'circle-stroke-width': 2,
                'circle-stroke-color': isDark ? '#FBBF24' : '#9A5B00',
              },
            });
          }

          if (!mapInstance.getLayer(LAYER_PINS)) {
            mapInstance.addLayer({
              id: LAYER_PINS,
              type: 'circle',
              source: SOURCE_VENUES,
              filter: ['!', ['has', 'point_count']],
              paint: {
                'circle-color': [
                  'case',
                  ['==', ['get', 'id'], selectedVenueIdRef.current ?? ''],
                  isDark ? '#4D88FF' : '#1756D6',
                  isDark ? '#E0462E' : '#D9361F',
                ],
                'circle-radius': [
                  'case',
                  ['==', ['get', 'id'], selectedVenueIdRef.current ?? ''],
                  10,
                  8,
                ],
                'circle-stroke-width': 2.5,
                'circle-stroke-color': isDark ? '#0E1117' : '#FFFFFF',
              },
            });
          }
        };

        mapInstance.on('style.load', ensureSourcesAndLayers);

        mapInstance.on('load', () => {
          if (cancelled || !mapInstance) return;
          ensureSourcesAndLayers();

          // Cluster click: smoothly zoom into cluster
          mapInstance.on('click', LAYER_CLUSTERS, async (e) => {
            if (!mapInstance) return;
            const features = mapInstance.queryRenderedFeatures(e.point, {
              layers: [LAYER_CLUSTERS],
            });
            const cluster = features[0];
            if (!cluster || cluster.geometry.type !== 'Point') return;
            const clusterId = Number(cluster.properties?.cluster_id);
            if (!Number.isFinite(clusterId)) return;

            const source = mapInstance.getSource(SOURCE_VENUES) as GeoJSONSource | undefined;
            if (!source) return;
            try {
              const zoom = await source.getClusterExpansionZoom(clusterId);
              if (cancelled || !mapInstance) return;
              const [lng, lat] = cluster.geometry.coordinates;
              mapInstance.easeTo({
                center: [lng, lat],
                zoom: Math.min(zoom, 17),
                duration: 380,
              });
            } catch {
              // Ignore transient cluster expansion errors during fast pan
            }
          });

          // Pin click: select venue and open XSS-safe DOM popup
          mapInstance.on('click', LAYER_PINS, (e) => {
            if (!mapInstance) return;
            const feature = e.features?.[0];
            const id = typeof feature?.properties?.id === 'string' ? feature.properties.id : null;
            if (!id) return;
            onSelectVenueRef.current(id);
          });

          for (const interactiveLayer of [LAYER_CLUSTERS, LAYER_PINS]) {
            mapInstance.on('mouseenter', interactiveLayer, () => {
              if (mapInstance) mapInstance.getCanvas().style.cursor = 'pointer';
            });
            mapInstance.on('mouseleave', interactiveLayer, () => {
              if (mapInstance) mapInstance.getCanvas().style.cursor = '';
            });
          }

          setMapReady(true);
          mapInstance.resize();

          // Emit initial normalized viewport bounds immediately
          emitBounds(normalizeMapBounds(mapInstance));
        });

        mapInstance.on('moveend', () => {
          if (cancelled || !mapInstance) return;
          if (debounceTimer) clearTimeout(debounceTimer);
          debounceTimer = setTimeout(() => {
            if (!cancelled && mapInstance) {
              emitBounds(normalizeMapBounds(mapInstance));
            }
          }, MOVEEND_DEBOUNCE_MS);
        });
      } catch {
        if (!cancelled) {
          setWebglUnavailable(true);
          emitBounds(FALLBACK_WORLD_BOUNDS);
        }
      }
    }

    void initMap();

    return () => {
      cancelled = true;
      resizeObserver?.disconnect();
      resizeObserver = null;
      if (initialBoundsTimer) clearTimeout(initialBoundsTimer);
      if (debounceTimer) clearTimeout(debounceTimer);
      if (popupRef.current) {
        if (popupCloseHandlerRef.current) {
          popupRef.current.off('close', popupCloseHandlerRef.current);
          popupCloseHandlerRef.current = null;
        }
        popupRef.current.remove();
        popupRef.current = null;
      }
      gpsMarkerRef.current?.remove();
      gpsMarkerRef.current = null;
      mapInstance?.remove();
      mapRef.current = null;
      setMapReady(false);
    };
  }, []);

  // Live-switch MapLibre basemap between Daylight (liberty) and Night (dark) when theme changes
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const nextStyleUrl = getMapStyleUrlForTheme(resolvedTheme);
    if (currentStyleUrlRef.current !== nextStyleUrl) {
      currentStyleUrlRef.current = nextStyleUrl;
      map.setStyle(nextStyleUrl);
    }
  }, [mapReady, resolvedTheme]);

  // Sync venues GeoJSON source when venues list changes
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const source = map.getSource(SOURCE_VENUES) as GeoJSONSource | undefined;
    if (source) {
      source.setData(buildVenuesGeoJson(venues));
    }
  }, [venues, mapReady]);

  // Sync selected pin highlight styling
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !map.getLayer(LAYER_PINS)) return;

    const activeId = selectedVenueId ?? '';
    const isDark = resolvedTheme === 'dark';
    map.setPaintProperty(LAYER_PINS, 'circle-color', [
      'case',
      ['==', ['get', 'id'], activeId],
      isDark ? '#4D88FF' : '#1756D6',
      isDark ? '#E0462E' : '#D9361F',
    ]);
    map.setPaintProperty(LAYER_PINS, 'circle-radius', [
      'case',
      ['==', ['get', 'id'], activeId],
      10,
      8,
    ]);
  }, [selectedVenueId, mapReady, resolvedTheme]);

  // Sync XSS-safe DOM popup with proper close-listener detachment so refetches never wipe selection
  useEffect(() => {
    const map = mapRef.current;
    const maplibregl = maplibreModuleRef.current;
    if (!map || !mapReady || !maplibregl) return;

    if (!selectedVenue || !Number.isFinite(selectedVenue.lat) || !Number.isFinite(selectedVenue.lng)) {
      return;
    }

    const popupNode = buildSafeVenuePopupNode(selectedVenue);
    const popup = new maplibregl.Popup({
      offset: 14,
      closeButton: true,
      closeOnClick: false,
      maxWidth: '300px',
    })
      .setLngLat([selectedVenue.lng, selectedVenue.lat])
      .setDOMContent(popupNode)
      .addTo(map);

    const handleClose = () => {
      if (selectedVenueIdRef.current === selectedVenue.id) {
        onSelectVenueRef.current(null);
      }
    };

    popup.on('close', handleClose);
    popupRef.current = popup;
    popupCloseHandlerRef.current = handleClose;

    return () => {
      popup.off('close', handleClose);
      popup.remove();
      if (popupRef.current === popup) {
        popupRef.current = null;
        popupCloseHandlerRef.current = null;
      }
    };
  }, [selectedVenue, mapReady]);

  // Sync live GPS pulsing Cobalt marker & accuracy circle
  useEffect(() => {
    const map = mapRef.current;
    const maplibregl = maplibreModuleRef.current;
    if (!map || !mapReady || !maplibregl) return;

    const accuracySource = map.getSource(SOURCE_GPS_ACCURACY) as GeoJSONSource | undefined;
    if (accuracySource) {
      accuracySource.setData(buildAccuracyCircleGeoJson(userLocation));
    }

    if (!userLocation) {
      gpsMarkerRef.current?.remove();
      gpsMarkerRef.current = null;
      return;
    }

    if (!gpsMarkerRef.current) {
      gpsMarkerRef.current = new maplibregl.Marker({
        element: buildGpsMarkerElement(),
        anchor: 'center',
      })
        .setLngLat([userLocation.lng, userLocation.lat])
        .addTo(map);
    } else {
      gpsMarkerRef.current.setLngLat([userLocation.lng, userLocation.lat]);
    }
  }, [userLocation, mapReady]);

  // Handle explicit camera flyTo requests (place search, GPS recenter, venue selection)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !flyToTarget) return;
    if (!Number.isFinite(flyToTarget.lat) || !Number.isFinite(flyToTarget.lng)) return;

    map.flyTo({
      center: [flyToTarget.lng, flyToTarget.lat],
      zoom: flyToTarget.zoom ?? Math.max(map.getZoom(), 12),
      duration: 650,
      essential: true,
    });
  }, [flyToTarget, mapReady]);

  if (webglUnavailable) {
    return (
      <div
        role="region"
        aria-label="Map canvas fallback"
        className={cn(
          'flex h-full w-full flex-col items-center justify-center bg-ground px-6 py-12 text-center',
          className
        )}
      >
        <div className="max-w-md rounded-xl border border-line bg-surface p-6 shadow-xs">
          <div className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-subtle text-ink-secondary">
            <MapPinOff className="h-5 w-5" aria-hidden="true" />
          </div>
          <h2 className="font-display text-lg font-bold text-ink">
            Interactive map unavailable on this browser
          </h2>
          <p className="mt-2 text-sm leading-relaxed text-ink-secondary">
            WebGL rendering is disabled or unsupported in this environment. You can still search by
            city, use live GPS nearby search, filter rhythm games, and browse every arcade in the
            directory panel.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className={cn('relative h-full w-full bg-subtle', className)}>
      <div
        ref={containerRef}
        className="h-full w-full"
        style={{ width: '100%', height: '100%' }}
        role="region"
        aria-label="Interactive global rhythm-game arcade map"
      />

      {tileNotice ? (
        <div
          role="status"
          className="absolute left-3 right-14 top-3 z-20 flex items-center justify-between gap-2 rounded-lg border border-minor/30 bg-minor-bg px-3 py-2 text-xs font-medium text-minor shadow-sm"
        >
          <span className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
            {tileNotice}
          </span>
          <button
            type="button"
            onClick={() => setTileNotice(null)}
            aria-label="Dismiss map notice"
            className="rounded p-1 hover:bg-minor/10 cursor-pointer"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      ) : null}
    </div>
  );
}
