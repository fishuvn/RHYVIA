'use client';

import { useEffect, useRef, useState } from 'react';
import type maplibregl from 'maplibre-gl';
import type { GeoJSONSource, Map as MapLibreMap, Marker } from 'maplibre-gl';
import { AlertTriangle, MapPinOff, X } from 'lucide-react';
import { getMapStyleUrlForTheme } from '@/lib/env';
import {
  haversineDistanceKm,
  wrapLongitude,
  type LatLng,
  type ViewportBounds,
} from '@/lib/geo/bounds';
import type { ClusterBounds, ClusterMarker } from '@/lib/venues/cluster-engine';
import { buildMarkersGeoJson } from '@/lib/venues/map-discovery';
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
  minZoom?: number;
  bounds?: ClusterBounds;
  nonce: number;
}

export interface MapViewportSnapshot {
  bounds: ViewportBounds;
  zoom: number;
  center?: { lat: number; lng: number };
  userInitiated: boolean;
}

export interface RhyviaMapProps {
  markers: ClusterMarker[];
  selectedMarkerId: string | null;
  onSelectMarker: (marker: ClusterMarker | null) => void;
  onViewportChange?: (viewport: MapViewportSnapshot) => void;
  userLocation: UserGpsLocation | null;
  flyToTarget: MapFlyToTarget | null;
  initialCenter?: [number, number];
  initialZoom?: number;
  resolveInitialCamera?: () => { center: [number, number]; zoom: number } | null;
  className?: string;
}

const DEFAULT_CENTER: [number, number] = [15, 24];
const DEFAULT_ZOOM = 2.1;
export const DEFAULT_VENUE_MIN_ZOOM = 14.5;
const MOVEEND_DEBOUNCE_MS = 200;

export interface CameraFlightInput {
  fromCenter: LatLng;
  fromZoom: number;
  toCenter: LatLng;
  toZoom: number;
}

export interface CameraFlightOptions {
  duration: number;
  curve: number;
  easing: (t: number) => number;
}

export interface FitBoundsOptionsInput {
  fromZoom: number;
  targetMaxZoom: number;
  reducedMotion: boolean;
}

export type ComputedFitBoundsOptions =
  | {
      padding: number;
      maxZoom: number;
      animate: false;
    }
  | {
      padding: number;
      maxZoom: number;
      duration: number;
      easing: (t: number) => number;
    };

export function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

export function easeOutCamera(t: number): number {
  const clamped = Math.min(Math.max(t, 0), 1);
  return 1 - Math.pow(1 - clamped, 3);
}

export function resolveTargetZoom(
  currentZoom: number,
  target: Pick<MapFlyToTarget, 'zoom' | 'minZoom'>
): number {
  if (typeof target.zoom === 'number' && Number.isFinite(target.zoom)) {
    return target.zoom;
  }
  const safeCurrent = Number.isFinite(currentZoom) ? currentZoom : DEFAULT_ZOOM;
  const minZoom =
    typeof target.minZoom === 'number' && Number.isFinite(target.minZoom)
      ? target.minZoom
      : DEFAULT_VENUE_MIN_ZOOM;
  return Math.max(safeCurrent, minZoom);
}

export function computeCameraFlightOptions({
  fromCenter,
  fromZoom,
  toCenter,
  toZoom,
}: CameraFlightInput): CameraFlightOptions {
  const zoomDelta =
    Number.isFinite(fromZoom) && Number.isFinite(toZoom)
      ? Math.abs(toZoom - fromZoom)
      : 0;
  const distanceKm =
    Number.isFinite(fromCenter.lat) &&
    Number.isFinite(fromCenter.lng) &&
    Number.isFinite(toCenter.lat) &&
    Number.isFinite(toCenter.lng)
      ? haversineDistanceKm(fromCenter, toCenter)
      : 0;

  const rawDuration = 700 + zoomDelta * 28 + Math.log10(1 + distanceKm) * 75;
  const duration = Math.round(Math.min(Math.max(rawDuration, 700), 1350));

  return {
    duration,
    curve: 1.35,
    easing: easeOutCamera,
  };
}

export function computeFitBoundsOptions({
  fromZoom,
  targetMaxZoom,
  reducedMotion,
}: FitBoundsOptionsInput): ComputedFitBoundsOptions {
  const maxZoom = Math.max(targetMaxZoom, 14);
  if (reducedMotion) {
    return {
      padding: 72,
      maxZoom,
      animate: false,
    };
  }

  const zoomDelta =
    Number.isFinite(fromZoom) && Number.isFinite(maxZoom)
      ? Math.abs(maxZoom - fromZoom)
      : 0;
  const duration = Math.round(Math.min(Math.max(650 + zoomDelta * 45, 650), 1100));

  return {
    padding: 72,
    maxZoom,
    duration,
    easing: easeOutCamera,
  };
}

const FALLBACK_WORLD_BOUNDS: ViewportBounds = {
  minLat: -85,
  minLng: -180,
  maxLat: 85,
  maxLng: 180,
};

const SOURCE_MARKERS = 'rhyvia-cabinet-markers';
const LAYER_CLUSTER_HALO = 'rhyvia-cluster-halo';
const LAYER_CLUSTER_CIRCLE = 'rhyvia-cluster-circle';
const LAYER_CLUSTER_LABEL = 'rhyvia-cluster-label';
const LAYER_VENUE_WARNING_RING = 'rhyvia-venue-warning-ring';
const LAYER_VENUE_CIRCLE = 'rhyvia-venue-circle';
const LAYER_VENUE_LABEL = 'rhyvia-venue-label';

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

function readNormalizedCenter(map: MapLibreMap): { lat: number; lng: number } | undefined {
  if (typeof map.getCenter !== 'function') return undefined;
  const c = map.getCenter();
  if (!c || !Number.isFinite(c.lat) || !Number.isFinite(c.lng)) return undefined;
  const lng =
    c.lng >= -180 && c.lng <= 180 ? (Object.is(c.lng, -0) ? 0 : c.lng) : wrapLongitude(c.lng);
  return {
    lat: clampLat(c.lat),
    lng,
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

function buildGpsMarkerElement(): HTMLDivElement {
  const wrapper = document.createElement('div');
  wrapper.className = 'relative flex h-6 w-6 items-center justify-center';
  wrapper.setAttribute('role', 'img');
  wrapper.setAttribute('aria-label', 'Your current location');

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
  markers,
  selectedMarkerId,
  onSelectMarker,
  onViewportChange,
  userLocation,
  flyToTarget,
  initialCenter,
  initialZoom,
  resolveInitialCamera,
  className,
}: RhyviaMapProps) {
  const { resolvedTheme } = useTheme();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const maplibreModuleRef = useRef<typeof maplibregl | null>(null);
  const currentStyleUrlRef = useRef<string | null>(null);
  const resolvedThemeRef = useRef(resolvedTheme);
  const userLocationRef = useRef<UserGpsLocation | null>(userLocation);
  const gpsMarkerRef = useRef<Marker | null>(null);
  const markersRef = useRef<ClusterMarker[]>(markers);
  const markersByIdRef = useRef<Map<string, ClusterMarker>>(new Map());
  const selectedMarkerIdRef = useRef<string | null>(selectedMarkerId);
  const onSelectMarkerRef = useRef(onSelectMarker);
  const onViewportChangeRef = useRef(onViewportChange);
  const initialCenterRef = useRef<[number, number] | undefined>(initialCenter);
  const initialZoomRef = useRef<number | undefined>(initialZoom);
  const resolveInitialCameraRef = useRef(resolveInitialCamera);

  const [mapReady, setMapReady] = useState(false);
  const [webglUnavailable, setWebglUnavailable] = useState(false);
  const [tileNotice, setTileNotice] = useState<string | null>(null);

  useEffect(() => {
    onSelectMarkerRef.current = onSelectMarker;
  }, [onSelectMarker]);

  useEffect(() => {
    onViewportChangeRef.current = onViewportChange;
  }, [onViewportChange]);

  useEffect(() => {
    selectedMarkerIdRef.current = selectedMarkerId;
  }, [selectedMarkerId]);

  useEffect(() => {
    resolvedThemeRef.current = resolvedTheme;
  }, [resolvedTheme]);

  useEffect(() => {
    userLocationRef.current = userLocation;
  }, [userLocation]);

  useEffect(() => {
    markersRef.current = markers;
    const nextMap = new Map<string, ClusterMarker>();
    for (const m of markers) {
      nextMap.set(m.id, m);
    }
    markersByIdRef.current = nextMap;
  }, [markers]);

  // Initialize MapLibre GL client-only with GeoJSON layers driven strictly by CabinetClusterEngine
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let cancelled = false;
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    let initialBoundsTimer: ReturnType<typeof setTimeout> | null = null;
    let emittedInitialBounds = false;
    let mapInstance: MapLibreMap | null = null;
    let resizeObserver: ResizeObserver | null = null;

    const emitViewport = (
      bounds: ViewportBounds,
      zoom: number,
      userInitiated: boolean,
      center?: { lat: number; lng: number }
    ) => {
      emittedInitialBounds = true;
      if (initialBoundsTimer) {
        clearTimeout(initialBoundsTimer);
        initialBoundsTimer = null;
      }
      onViewportChangeRef.current?.({
        bounds,
        zoom,
        ...(center ? { center } : {}),
        userInitiated,
      });
    };

    initialBoundsTimer = setTimeout(() => {
      if (!cancelled && !emittedInitialBounds) {
        if (mapInstance) {
          try {
            const bounds = normalizeMapBounds(mapInstance);
            const rawZoom =
              typeof mapInstance.getZoom === 'function' ? mapInstance.getZoom() : DEFAULT_ZOOM;
            const zoom = Number.isFinite(rawZoom) ? rawZoom : DEFAULT_ZOOM;
            const center = readNormalizedCenter(mapInstance);
            emitViewport(bounds, zoom, false, center);
            return;
          } catch {
            // Fall through to default world bounds if mapInstance bounds are unavailable
          }
        }
        emitViewport(FALLBACK_WORLD_BOUNDS, DEFAULT_ZOOM, false);
      }
    }, 2000);

    async function initMap() {
      if (!hasWebGLSupport()) {
        if (!cancelled) {
          setWebglUnavailable(true);
          emitViewport(FALLBACK_WORLD_BOUNDS, DEFAULT_ZOOM, false);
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

        const resolvedCamera = resolveInitialCameraRef.current?.() ?? null;
        const candidateCenter = resolvedCamera?.center ?? initialCenterRef.current;
        const candidateZoom = resolvedCamera?.zoom ?? initialZoomRef.current;

        const resolvedCenter: [number, number] =
          candidateCenter &&
          Number.isFinite(candidateCenter[0]) &&
          Number.isFinite(candidateCenter[1])
            ? [
                Math.min(Math.max(candidateCenter[0], -180), 180),
                Math.min(Math.max(candidateCenter[1], -85), 85),
              ]
            : DEFAULT_CENTER;

        const resolvedZoom =
          typeof candidateZoom === 'number' && Number.isFinite(candidateZoom)
            ? Math.min(Math.max(candidateZoom, 1), 19)
            : DEFAULT_ZOOM;

        mapInstance = new maplibregl.Map({
          container,
          style: initialStyleUrl,
          center: resolvedCenter,
          zoom: resolvedZoom,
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

        mapInstance.addControl(
          new maplibregl.NavigationControl({ showCompass: true }),
          'top-right'
        );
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

          // Authoritative CabinetClusterEngine GeoJSON source (cluster: false — never MapLibre point_count)
          if (!mapInstance.getSource(SOURCE_MARKERS)) {
            mapInstance.addSource(SOURCE_MARKERS, {
              type: 'geojson',
              data: buildMarkersGeoJson(markersRef.current, selectedMarkerIdRef.current),
              cluster: false,
            });
          }

          // Cluster outer ring (highlights selected clusters or co-located / unconfirmed clusters)
          if (!mapInstance.getLayer(LAYER_CLUSTER_HALO)) {
            mapInstance.addLayer({
              id: LAYER_CLUSTER_HALO,
              type: 'circle',
              source: SOURCE_MARKERS,
              filter: ['==', ['get', 'kind'], 'cluster'],
              paint: {
                'circle-radius': [
                  '+',
                  ['match', ['get', 'sizeTier'], 3, 27, 2, 23, 19],
                  ['case', ['==', ['get', 'selected'], true], 6, 4],
                ],
                'circle-color': [
                  'case',
                  ['==', ['get', 'selected'], true],
                  isDark ? 'rgba(77, 136, 255, 0.28)' : 'rgba(23, 86, 214, 0.22)',
                  ['>', ['get', 'unknownInventoryVenueCount'], 0],
                  isDark ? 'rgba(251, 191, 36, 0.22)' : 'rgba(154, 91, 0, 0.16)',
                  isDark ? 'rgba(241, 239, 234, 0.14)' : 'rgba(18, 21, 28, 0.12)',
                ],
                'circle-stroke-width': ['case', ['==', ['get', 'selected'], true], 2, 1],
                'circle-stroke-color': [
                  'case',
                  ['==', ['get', 'selected'], true],
                  isDark ? '#4D88FF' : '#1756D6',
                  ['>', ['get', 'unknownInventoryVenueCount'], 0],
                  isDark ? '#FBBF24' : '#9A5B00',
                  isDark ? 'rgba(241, 239, 234, 0.35)' : 'rgba(18, 21, 28, 0.25)',
                ],
              },
            });
          }

          // Cluster circle (distinct dark editorial badge; cobalt when selected)
          if (!mapInstance.getLayer(LAYER_CLUSTER_CIRCLE)) {
            mapInstance.addLayer({
              id: LAYER_CLUSTER_CIRCLE,
              type: 'circle',
              source: SOURCE_MARKERS,
              filter: ['==', ['get', 'kind'], 'cluster'],
              paint: {
                'circle-radius': ['match', ['get', 'sizeTier'], 3, 27, 2, 23, 19],
                'circle-color': [
                  'case',
                  ['==', ['get', 'selected'], true],
                  isDark ? '#4D88FF' : '#1756D6',
                  isDark ? '#F1EFEA' : '#12151C',
                ],
                'circle-stroke-width': 2.5,
                'circle-stroke-color': isDark ? '#0E1117' : '#FFFFFF',
              },
            });
          }

          // Cluster cabinet sum label (NEVER venue count)
          if (!mapInstance.getLayer(LAYER_CLUSTER_LABEL)) {
            mapInstance.addLayer({
              id: LAYER_CLUSTER_LABEL,
              type: 'symbol',
              source: SOURCE_MARKERS,
              filter: ['==', ['get', 'kind'], 'cluster'],
              layout: {
                'text-field': ['get', 'badgeLabel'],
                'text-size': ['match', ['get', 'sizeTier'], 3, 13, 12],
                'text-allow-overlap': true,
                'text-ignore-placement': true,
              },
              paint: {
                'text-color': [
                  'case',
                  ['==', ['get', 'selected'], true],
                  '#FFFFFF',
                  isDark ? '#0E1117' : '#FFFFFF',
                ],
              },
            });
          }

          // Warning halo for individual venues with open problem reports
          if (!mapInstance.getLayer(LAYER_VENUE_WARNING_RING)) {
            mapInstance.addLayer({
              id: LAYER_VENUE_WARNING_RING,
              type: 'circle',
              source: SOURCE_MARKERS,
              filter: [
                'all',
                ['==', ['get', 'kind'], 'venue'],
                ['>', ['get', 'openReportsCount'], 0],
              ],
              paint: {
                'circle-radius': ['case', ['==', ['get', 'selected'], true], 21, 18],
                'circle-color': isDark ? 'rgba(251, 191, 36, 0.22)' : 'rgba(154, 91, 0, 0.16)',
                'circle-stroke-width': 2,
                'circle-stroke-color': isDark ? '#FBBF24' : '#9A5B00',
              },
            });
          }

          // Individual venue marker circle carrying cabinet count
          if (!mapInstance.getLayer(LAYER_VENUE_CIRCLE)) {
            mapInstance.addLayer({
              id: LAYER_VENUE_CIRCLE,
              type: 'circle',
              source: SOURCE_MARKERS,
              filter: ['==', ['get', 'kind'], 'venue'],
              paint: {
                'circle-radius': [
                  'case',
                  ['==', ['get', 'selected'], true],
                  17,
                  ['==', ['get', 'sizeTier'], 2],
                  16,
                  14,
                ],
                'circle-color': [
                  'case',
                  ['==', ['get', 'selected'], true],
                  isDark ? '#4D88FF' : '#1756D6',
                  ['==', ['get', 'inventoryStatus'], 'unknown'],
                  isDark ? '#3F4C63' : '#636978',
                  ['==', ['get', 'inventoryStatus'], 'zero_confirmed'],
                  isDark ? '#1F2633' : '#FFFFFF',
                  isDark ? '#E0462E' : '#D9361F',
                ],
                'circle-stroke-width': ['case', ['==', ['get', 'selected'], true], 3, 2.5],
                'circle-stroke-color': [
                  'case',
                  ['==', ['get', 'selected'], true],
                  isDark ? '#FFFFFF' : '#12151C',
                  ['==', ['get', 'inventoryStatus'], 'zero_confirmed'],
                  isDark ? '#34D399' : '#0C7A4D',
                  isDark ? '#0E1117' : '#FFFFFF',
                ],
              },
            });
          }

          // Individual venue cabinet count label ('12', '4', '0', '?')
          if (!mapInstance.getLayer(LAYER_VENUE_LABEL)) {
            mapInstance.addLayer({
              id: LAYER_VENUE_LABEL,
              type: 'symbol',
              source: SOURCE_MARKERS,
              filter: ['==', ['get', 'kind'], 'venue'],
              layout: {
                'text-field': ['get', 'badgeLabel'],
                'text-size': 11.5,
                'text-allow-overlap': true,
                'text-ignore-placement': true,
              },
              paint: {
                'text-color': [
                  'case',
                  ['==', ['get', 'selected'], true],
                  '#FFFFFF',
                  ['==', ['get', 'inventoryStatus'], 'zero_confirmed'],
                  isDark ? '#F1EFEA' : '#12151C',
                  '#FFFFFF',
                ],
              },
            });
          }
        };

        mapInstance.on('style.load', ensureSourcesAndLayers);

        mapInstance.on('load', () => {
          if (cancelled || !mapInstance) return;
          ensureSourcesAndLayers();

          mapInstance.on('click', (e: maplibregl.MapMouseEvent) => {
            if (!mapInstance) return;
            const activeLayers = [
              LAYER_VENUE_LABEL,
              LAYER_VENUE_CIRCLE,
              LAYER_CLUSTER_LABEL,
              LAYER_CLUSTER_CIRCLE,
            ].filter((id) => Boolean(mapInstance?.getLayer(id)));
            if (activeLayers.length === 0) return;

            const features = mapInstance.queryRenderedFeatures(e.point, {
              layers: activeLayers,
            });
            const topFeature =
              features.find((feature) => feature.properties?.kind === 'venue') ?? features[0];
            const id =
              typeof topFeature?.properties?.id === 'string' ? topFeature.properties.id : null;
            if (!id) return;
            const marker = markersByIdRef.current.get(id) ?? null;
            onSelectMarkerRef.current(marker);
          });

          for (const interactiveLayer of [
            LAYER_CLUSTER_CIRCLE,
            LAYER_CLUSTER_LABEL,
            LAYER_VENUE_CIRCLE,
            LAYER_VENUE_LABEL,
          ]) {
            mapInstance.on('mouseenter', interactiveLayer, () => {
              if (mapInstance) mapInstance.getCanvas().style.cursor = 'pointer';
            });
            mapInstance.on('mouseleave', interactiveLayer, () => {
              if (mapInstance) mapInstance.getCanvas().style.cursor = '';
            });
          }

          setMapReady(true);
          mapInstance.resize();
          emitViewport(
            normalizeMapBounds(mapInstance),
            mapInstance.getZoom(),
            false,
            readNormalizedCenter(mapInstance)
          );
        });

        mapInstance.on('movestart', () => {
          if (debounceTimer) {
            clearTimeout(debounceTimer);
            debounceTimer = null;
          }
        });

        mapInstance.on('moveend', (event?: { rhyviaProgrammatic?: boolean }) => {
          if (cancelled || !mapInstance) return;
          if (typeof mapInstance.isEasing === 'function' && mapInstance.isEasing()) return;
          const wasProgrammatic = Boolean(event?.rhyviaProgrammatic);
          if (debounceTimer) clearTimeout(debounceTimer);
          debounceTimer = setTimeout(() => {
            if (!cancelled && mapInstance) {
              emitViewport(
                normalizeMapBounds(mapInstance),
                mapInstance.getZoom(),
                !wasProgrammatic,
                readNormalizedCenter(mapInstance)
              );
            }
          }, MOVEEND_DEBOUNCE_MS);
        });
      } catch {
        if (!cancelled) {
          setWebglUnavailable(true);
          emitViewport(FALLBACK_WORLD_BOUNDS, DEFAULT_ZOOM, false);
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

  // Sync CabinetClusterEngine markers & selection highlight to GeoJSON source
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const source = map.getSource(SOURCE_MARKERS) as GeoJSONSource | undefined;
    if (source) {
      source.setData(buildMarkersGeoJson(markers, selectedMarkerId));
    }
  }, [markers, selectedMarkerId, mapReady]);

  // Sync one-shot user location dot & accuracy circle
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

  // Handle explicit camera transitions (place search, Locate Me, cluster zoom, venue focus)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !flyToTarget) return;
    if (!Number.isFinite(flyToTarget.lat) || !Number.isFinite(flyToTarget.lng)) return;

    const reducedMotion = prefersReducedMotion();
    const currentZoom = map.getZoom();
    const programmaticEventData = { rhyviaProgrammatic: true };

    if (
      flyToTarget.bounds &&
      flyToTarget.bounds.minLng <= flyToTarget.bounds.maxLng
    ) {
      map.fitBounds(
        [
          [flyToTarget.bounds.minLng, flyToTarget.bounds.minLat],
          [flyToTarget.bounds.maxLng, flyToTarget.bounds.maxLat],
        ],
        computeFitBoundsOptions({
          fromZoom: currentZoom,
          targetMaxZoom: flyToTarget.zoom ?? 15,
          reducedMotion,
        }),
        programmaticEventData
      );
      return;
    }

    const targetZoom = resolveTargetZoom(currentZoom, flyToTarget);
    if (reducedMotion) {
      map.jumpTo(
        {
          center: [flyToTarget.lng, flyToTarget.lat],
          zoom: targetZoom,
        },
        programmaticEventData
      );
      return;
    }

    const center = map.getCenter();
    map.flyTo(
      {
        center: [flyToTarget.lng, flyToTarget.lat],
        zoom: targetZoom,
        ...computeCameraFlightOptions({
          fromCenter: { lat: center.lat, lng: center.lng },
          fromZoom: currentZoom,
          toCenter: { lat: flyToTarget.lat, lng: flyToTarget.lng },
          toZoom: targetZoom,
        }),
      },
      programmaticEventData
    );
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
            city, use Locate Me, filter rhythm games, and browse every arcade with cabinet counts in
            the directory panel.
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

      {!mapReady ? (
        <div
          role="status"
          aria-live="polite"
          className="pointer-events-none absolute inset-x-0 top-4 z-10 flex justify-center px-4"
        >
          <span className="rounded-full border border-line bg-surface/95 px-3.5 py-1.5 text-xs font-medium text-ink-secondary shadow-sm">
            Loading map tiles...
          </span>
        </div>
      ) : null}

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
