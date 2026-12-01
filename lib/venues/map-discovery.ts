import {
  INDIVIDUAL_MIN_ZOOM,
  type ClusterBounds,
  type ClusterMarker,
  type GroupClusterMarker,
} from '@/lib/venues/cluster-engine';
import { haversineDistanceKm, wrapLongitude, type ViewportBounds } from '@/lib/geo/bounds';
import type { InventoryStatus } from '@/lib/types/database';

export interface MarkerGeoJsonProperties {
  kind: 'venue' | 'cluster';
  id: string;
  venueId: string;
  slug: string;
  name: string;
  badgeLabel: string;
  inventoryStatus: InventoryStatus | 'cluster';
  cabinetCount: number;
  venueCount: number;
  unknownInventoryVenueCount: number;
  isColocated: boolean;
  isVerified: boolean;
  openReportsCount: number;
  selected: boolean;
  sizeTier: number;
}

/**
 * Converts deterministic `CabinetClusterEngine` markers into a flat, non-clustered
 * MapLibre GeoJSON FeatureCollection so MapLibre NEVER uses built-in `point_count`.
 */
export function buildMarkersGeoJson(
  markers: readonly ClusterMarker[],
  selectedMarkerId: string | null
): GeoJSON.FeatureCollection<GeoJSON.Point, MarkerGeoJsonProperties> {
  const features: Array<GeoJSON.Feature<GeoJSON.Point, MarkerGeoJsonProperties>> = [];

  for (const marker of markers) {
    if (!Number.isFinite(marker.lat) || !Number.isFinite(marker.lng)) continue;
    const isSelected = selectedMarkerId === marker.id;

    if (marker.kind === 'cluster') {
      const tier =
        marker.totalCabinets >= 100 ? 3 : marker.totalCabinets >= 25 ? 2 : 1;
      features.push({
        type: 'Feature',
        geometry: {
          type: 'Point',
          coordinates: [marker.lng, marker.lat],
        },
        properties: {
          kind: 'cluster',
          id: marker.id,
          venueId: '',
          slug: '',
          name: marker.summaryLabel,
          badgeLabel: marker.badgeLabel,
          inventoryStatus: 'cluster',
          cabinetCount: marker.totalCabinets,
          venueCount: marker.venueCount,
          unknownInventoryVenueCount: marker.unknownInventoryVenueCount,
          isColocated: marker.isColocated,
          isVerified: false,
          openReportsCount: 0,
          selected: isSelected,
          sizeTier: tier,
        },
      });
    } else {
      const numericCount = marker.cabinetCount ?? 0;
      const tier = numericCount >= 20 ? 2 : 1;
      features.push({
        type: 'Feature',
        geometry: {
          type: 'Point',
          coordinates: [marker.lng, marker.lat],
        },
        properties: {
          kind: 'venue',
          id: marker.id,
          venueId: marker.venueId,
          slug: marker.slug,
          name: marker.name,
          badgeLabel: marker.badgeLabel,
          inventoryStatus: marker.inventoryStatus,
          cabinetCount: numericCount,
          venueCount: 1,
          unknownInventoryVenueCount: marker.inventoryStatus === 'unknown' ? 1 : 0,
          isColocated: false,
          isVerified: marker.isVerified,
          openReportsCount: marker.openReportsCount,
          selected: isSelected,
          sizeTier: tier,
        },
      });
    }
  }

  return {
    type: 'FeatureCollection',
    features,
  };
}

function boundsCenter(bounds: ViewportBounds): { lat: number; lng: number; latSpan: number; lngSpan: number } {
  const latSpan = Math.max(0.0001, Math.abs(bounds.maxLat - bounds.minLat));
  const minLng = wrapLongitude(bounds.minLng);
  const maxLng = wrapLongitude(bounds.maxLng);
  const crosses = minLng > maxLng;
  const lngSpan = crosses
    ? Math.max(0.0001, 180 - minLng + (maxLng + 180))
    : Math.max(0.0001, maxLng - minLng);
  const centerLng = crosses
    ? wrapLongitude(minLng + lngSpan / 2)
    : wrapLongitude((minLng + maxLng) / 2);

  return {
    lat: (bounds.minLat + bounds.maxLat) / 2,
    lng: centerLng,
    latSpan,
    lngSpan,
  };
}

/**
 * Determines whether map panning or zooming warrants prompting "Search this area".
 * Prevents noisy prompts/requests on tiny accidental pans or micro-zooms.
 */
export function hasMeaningfulBoundsShift(
  previous: ViewportBounds | null,
  next: ViewportBounds,
  previousZoom: number,
  nextZoom: number
): boolean {
  if (!previous) return false;

  if (Math.abs(nextZoom - previousZoom) >= 1.25) {
    return true;
  }

  const prevMeta = boundsCenter(previous);
  const nextMeta = boundsCenter(next);

  const dLat = Math.abs(nextMeta.lat - prevMeta.lat);
  const rawDLng = Math.abs(nextMeta.lng - prevMeta.lng);
  const dLng = Math.min(rawDLng, 360 - rawDLng);

  // Pan shifted by at least 18% of previous viewport span
  if (dLat >= prevMeta.latSpan * 0.18 || dLng >= prevMeta.lngSpan * 0.18) {
    return true;
  }

  // Fallback for very zoomed-in maps: >= 150m center movement
  if (
    nextZoom >= 14 &&
    haversineDistanceKm(
      { lat: prevMeta.lat, lng: prevMeta.lng },
      { lat: nextMeta.lat, lng: nextMeta.lng }
    ) >= 0.15
  ) {
    return true;
  }

  return false;
}

export interface ClusterZoomPlan {
  lat: number;
  lng: number;
  zoom: number;
  bounds?: ClusterBounds;
}

export function computeClusterZoomPlan(
  cluster: GroupClusterMarker,
  currentZoom: number
): ClusterZoomPlan {
  const nextZoom = Math.min(16, Math.max(Math.round(currentZoom) + 2, INDIVIDUAL_MIN_ZOOM));
  const latSpan = Math.abs(cluster.bounds.maxLat - cluster.bounds.minLat);
  const lngSpan =
    cluster.bounds.minLng > cluster.bounds.maxLng
      ? 180 - cluster.bounds.minLng + (cluster.bounds.maxLng + 180)
      : Math.abs(cluster.bounds.maxLng - cluster.bounds.minLng);

  if (cluster.isColocated || (latSpan < 0.0005 && lngSpan < 0.0005)) {
    return {
      lat: cluster.lat,
      lng: cluster.lng,
      zoom: Math.max(currentZoom, 16),
    };
  }

  return {
    lat: cluster.lat,
    lng: cluster.lng,
    zoom: nextZoom,
    bounds: cluster.bounds,
  };
}

export interface InventoryStatusDescriptor {
  label: string;
  shortLabel: string;
  badgeVariant: 'working' | 'neutral' | 'minor';
}

export function describeInventoryStatus(
  status: InventoryStatus,
  cabinetCount: number | null
): InventoryStatusDescriptor {
  if (status === 'unknown') {
    return {
      label: 'Inventory unconfirmed',
      shortLabel: 'Unknown (?)',
      badgeVariant: 'minor',
    };
  }
  if (status === 'zero_confirmed') {
    return {
      label: 'Moderator verified: 0 cabinets',
      shortLabel: '0 confirmed',
      badgeVariant: 'neutral',
    };
  }
  const count = Math.max(0, Math.trunc(cabinetCount ?? 0));
  return {
    label: `${count} confirmed ${count === 1 ? 'cabinet' : 'cabinets'}`,
    shortLabel: `${count} ${count === 1 ? 'cab' : 'cabs'}`,
    badgeVariant: 'working',
  };
}

export function formatFreshnessTimestamp(
  iso: string | null | undefined,
  now: Date = new Date()
): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;

  const diffMs = now.getTime() - date.getTime();
  if (diffMs >= 0) {
    const diffHours = Math.floor(diffMs / (1000 * 60 * 60));
    if (diffHours < 1) return 'Just now';
    if (diffHours < 24) return `${diffHours}h ago`;
    const diffDays = Math.floor(diffHours / 24);
    if (diffDays === 1) return 'Yesterday';
    if (diffDays < 30) return `${diffDays}d ago`;
  }

  return date.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

export function formatDistanceCompact(km: number): string {
  if (!Number.isFinite(km) || km < 0) return '';
  if (km < 1) {
    return `${Math.round(km * 1000)} m`;
  }
  return `${km < 10 ? km.toFixed(1) : Math.round(km)} km`;
}
