import type { InventoryStatus, VenueGameAggregate, VenueStatus } from '@/lib/types/database';

/**
 * Deterministic, cross-platform reference engine for cabinet-aware venue clustering.
 *
 * Parity contract:
 * - Web (TypeScript), Android (Kotlin), and Apple (Swift) MUST match this algorithm
 *   and pass `docs/api/fixtures/venue-clustering-golden.v1.json`.
 * - Pure, side-effect free, locale-independent, and zero-dependency.
 */
export const CLUSTER_ENGINE_VERSION = 1 as const;
export const CLUSTER_PIXEL_RADIUS = 52;
export const INDIVIDUAL_MIN_ZOOM = 14;
export const COLOCATED_DISTANCE_METERS = 15;
export const MAX_MERCATOR_LAT = 85.05112878;
export const MERCATOR_TILE_SIZE = 512;
export const EARTH_RADIUS_METERS = 6371008.8;

export interface ClusterableVenue {
  id: string;
  slug: string;
  name: string;
  lat: number;
  lng: number;
  status: VenueStatus;
  is_verified: boolean;
  total_cabinet_count?: number;
  inventory_status?: InventoryStatus;
  games: readonly VenueGameAggregate[];
  open_reports_count: number;
}

export interface ClusterFilterOptions {
  gameSlugs?: readonly string[];
  workingOnly?: boolean;
  verifiedOnly?: boolean;
  minCabinets?: number;
  status?: VenueStatus | 'all' | null;
}

export interface ClusterInput {
  venues: readonly ClusterableVenue[];
  zoom: number;
  filter?: ClusterFilterOptions;
  radiusPx?: number;
  totalInBounds?: number | null;
  truncated?: boolean;
}

export interface ClusterBounds {
  minLat: number;
  minLng: number;
  maxLat: number;
  maxLng: number;
}

export interface VenueClusterMarker {
  kind: 'venue';
  id: string;
  venueId: string;
  slug: string;
  name: string;
  lat: number;
  lng: number;
  cabinetCount: number | null;
  workingCount: number;
  inventoryStatus: InventoryStatus;
  badgeLabel: string;
  isVerified: boolean;
  openReportsCount: number;
}

export interface GroupClusterMarker {
  kind: 'cluster';
  id: string;
  lat: number;
  lng: number;
  totalCabinets: number;
  venueCount: number;
  unknownInventoryVenueCount: number;
  badgeLabel: string;
  summaryLabel: string;
  isColocated: boolean;
  bounds: ClusterBounds;
  memberVenueIds: string[];
}

export type ClusterMarker = VenueClusterMarker | GroupClusterMarker;

export interface ClusterOutput {
  engineVersion: typeof CLUSTER_ENGINE_VERSION;
  zoom: number;
  effectiveZoom: number;
  totalVenues: number;
  totalCabinets: number;
  unknownInventoryVenueCount: number;
  totalInBounds: number | null;
  truncated: boolean;
  isExhaustive: boolean;
  filteredByGames: string[];
  workingOnly: boolean;
  markers: ClusterMarker[];
}

export interface EffectiveCabinetResult {
  included: boolean;
  effectiveCount: number | null;
  workingCount: number;
  inventoryStatus: InventoryStatus;
}

export interface MercatorPoint {
  x: number;
  y: number;
  worldSize: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function compareCodepoints(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

export function roundCoord(value: number): number {
  const rounded = Math.round(value * 1_000_000) / 1_000_000;
  return rounded === 0 ? 0 : rounded;
}

export function normalizeLongitude(lng: number): number {
  const wrapped = ((((lng + 180) % 360) + 360) % 360) - 180;
  return wrapped === 0 ? 0 : wrapped;
}

export function quantizeZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 0;
  const clamped = clamp(zoom, 0, 22);
  const quantized = Math.round(clamped * 2) / 2;
  return quantized === 0 ? 0 : quantized;
}

export function projectWebMercator(lat: number, lng: number, zoom: number): MercatorPoint {
  const clampedLat = clamp(lat, -MAX_MERCATOR_LAT, MAX_MERCATOR_LAT);
  const normLng = normalizeLongitude(lng);
  const worldSize = MERCATOR_TILE_SIZE * Math.pow(2, zoom);
  const x = ((normLng + 180) / 360) * worldSize;
  const sinLat = Math.sin((clampedLat * Math.PI) / 180);
  const y = (0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI)) * worldSize;
  return { x, y, worldSize };
}

export function haversineDistanceMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const toRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * toRad;
  const dLng = (normalizeLongitude(lng2) - normalizeLongitude(lng1)) * toRad;
  const radLat1 = lat1 * toRad;
  const radLat2 = lat2 * toRad;
  const sinHalfLat = Math.sin(dLat / 2);
  const sinHalfLng = Math.sin(dLng / 2);
  const a =
    sinHalfLat * sinHalfLat +
    Math.cos(radLat1) * Math.cos(radLat2) * sinHalfLng * sinHalfLng;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
  return EARTH_RADIUS_METERS * c;
}

/**
 * 32-bit FNV-1a over UTF-8 bytes, formatted as 8 lowercase hex digits.
 * Produces identical deterministic cluster IDs across TypeScript, Kotlin, and Swift.
 */
export function fnv1a32Hex(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let hash = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i += 1) {
    hash ^= bytes[i];
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

export function deriveInventoryStatus(
  totalCabinetCount: number,
  isVerified: boolean
): InventoryStatus {
  if (totalCabinetCount > 0) return 'confirmed';
  if (isVerified) return 'zero_confirmed';
  return 'unknown';
}

export function formatCabinetBadge(
  count: number | null,
  inventoryStatus: InventoryStatus
): string {
  if (inventoryStatus === 'unknown' || count === null) {
    return '?';
  }
  const safe = Math.max(0, Math.trunc(count));
  if (safe >= 1000) return '999+';
  return String(safe);
}

export function formatClusterBadge(
  totalCabinets: number,
  unknownInventoryVenueCount: number,
  venueCount: number
): string {
  if (totalCabinets === 0 && unknownInventoryVenueCount === venueCount) {
    return '?';
  }
  const safe = Math.max(0, Math.trunc(totalCabinets));
  if (safe >= 1000) return '999+';
  return String(safe);
}

export function formatClusterSummary(
  totalCabinets: number,
  venueCount: number,
  unknownInventoryVenueCount: number
): string {
  const venueWord = venueCount === 1 ? 'venue' : 'venues';
  if (totalCabinets === 0 && unknownInventoryVenueCount === venueCount) {
    return `Unknown cabinets · ${venueCount} ${venueWord}`;
  }
  const cabinetWord = totalCabinets === 1 ? 'cabinet' : 'cabinets';
  const base = `${totalCabinets} ${cabinetWord} · ${venueCount} ${venueWord}`;
  if (unknownInventoryVenueCount > 0) {
    return `${base} (${unknownInventoryVenueCount} unconfirmed)`;
  }
  return base;
}

export function computeEffectiveCabinetCount(
  venue: ClusterableVenue,
  filter?: ClusterFilterOptions
): EffectiveCabinetResult {
  const normalizedGames = Array.from(
    new Set(
      (filter?.gameSlugs ?? [])
        .map((slug) => slug.trim().toLowerCase())
        .filter((slug) => slug.length > 0)
    )
  );
  const selectedGames = new Set(normalizedGames);
  const workingOnly = Boolean(filter?.workingOnly);
  const verifiedOnly = Boolean(filter?.verifiedOnly);
  const minCabinets = Math.max(0, Math.trunc(filter?.minCabinets ?? 0));
  const statusFilter = filter?.status ?? null;

  if (verifiedOnly && !venue.is_verified) {
    return { included: false, effectiveCount: 0, workingCount: 0, inventoryStatus: 'unknown' };
  }

  if (statusFilter && statusFilter !== 'all' && venue.status !== statusFilter) {
    return { included: false, effectiveCount: 0, workingCount: 0, inventoryStatus: 'unknown' };
  }

  const allPhysicalSum = venue.games.reduce(
    (sum, game) => sum + Math.max(0, Math.trunc(game.cabinet_count)),
    0
  );
  const rawTotal =
    typeof venue.total_cabinet_count === 'number' && Number.isFinite(venue.total_cabinet_count)
      ? Math.max(0, Math.trunc(venue.total_cabinet_count))
      : allPhysicalSum;
  const baseStatus: InventoryStatus =
    venue.inventory_status ?? deriveInventoryStatus(rawTotal, venue.is_verified);

  const matchingGames =
    selectedGames.size > 0
      ? venue.games.filter((game) => selectedGames.has(game.slug.toLowerCase()))
      : venue.games;

  const matchedPhysical =
    selectedGames.size === 0 && venue.games.length === 0
      ? rawTotal
      : matchingGames.reduce((sum, game) => sum + Math.max(0, Math.trunc(game.cabinet_count)), 0);
  const matchedWorking = matchingGames.reduce(
    (sum, game) => sum + Math.max(0, Math.trunc(game.working_count)),
    0
  );

  if (selectedGames.size > 0) {
    const activeCount = workingOnly ? matchedWorking : matchedPhysical;
    if (activeCount <= 0 || activeCount < minCabinets) {
      return { included: false, effectiveCount: 0, workingCount: 0, inventoryStatus: baseStatus };
    }
    return {
      included: true,
      effectiveCount: activeCount,
      workingCount: matchedWorking,
      inventoryStatus: 'confirmed',
    };
  }

  if (workingOnly) {
    if (matchedWorking <= 0 || matchedWorking < minCabinets) {
      return { included: false, effectiveCount: 0, workingCount: 0, inventoryStatus: baseStatus };
    }
    return {
      included: true,
      effectiveCount: matchedWorking,
      workingCount: matchedWorking,
      inventoryStatus: 'confirmed',
    };
  }

  if (baseStatus === 'unknown') {
    if (minCabinets > 0) {
      return { included: false, effectiveCount: null, workingCount: 0, inventoryStatus: 'unknown' };
    }
    return {
      included: true,
      effectiveCount: null,
      workingCount: 0,
      inventoryStatus: 'unknown',
    };
  }

  if (matchedPhysical < minCabinets) {
    return { included: false, effectiveCount: 0, workingCount: 0, inventoryStatus: baseStatus };
  }

  return {
    included: true,
    effectiveCount: matchedPhysical,
    workingCount: matchedWorking,
    inventoryStatus: baseStatus,
  };
}

interface ProjectedEntry {
  venue: ClusterableVenue;
  normLat: number;
  normLng: number;
  x: number;
  y: number;
  effectiveCount: number | null;
  workingCount: number;
  inventoryStatus: InventoryStatus;
}

interface InternalCluster {
  anchorX: number;
  anchorY: number;
  anchorLat: number;
  anchorLng: number;
  members: ProjectedEntry[];
}

function computeClusterCentroidAndBounds(members: readonly ProjectedEntry[]): {
  lat: number;
  lng: number;
  bounds: ClusterBounds;
} {
  let latSum = 0;
  let minLat = Infinity;
  let maxLat = -Infinity;
  let rawMinLng = Infinity;
  let rawMaxLng = -Infinity;

  for (const m of members) {
    latSum += m.normLat;
    if (m.normLat < minLat) minLat = m.normLat;
    if (m.normLat > maxLat) maxLat = m.normLat;
    if (m.normLng < rawMinLng) rawMinLng = m.normLng;
    if (m.normLng > rawMaxLng) rawMaxLng = m.normLng;
  }

  const meanLat = latSum / members.length;
  const crossesAntimeridian = rawMaxLng - rawMinLng > 180;

  let meanLng: number;
  let minLng: number;
  let maxLng: number;

  if (crossesAntimeridian) {
    let sinSum = 0;
    let cosSum = 0;
    let westOfDateLineMin = Infinity; // positive longitudes [0..180]
    let eastOfDateLineMax = -Infinity; // negative longitudes [-180..0)

    for (const m of members) {
      const rad = (m.normLng * Math.PI) / 180;
      sinSum += Math.sin(rad);
      cosSum += Math.cos(rad);
      if (m.normLng >= 0) {
        if (m.normLng < westOfDateLineMin) westOfDateLineMin = m.normLng;
      } else if (m.normLng > eastOfDateLineMax) {
        eastOfDateLineMax = m.normLng;
      }
    }

    meanLng = normalizeLongitude((Math.atan2(sinSum, cosSum) * 180) / Math.PI);
    minLng = Number.isFinite(westOfDateLineMin) ? westOfDateLineMin : rawMinLng;
    maxLng = Number.isFinite(eastOfDateLineMax) ? eastOfDateLineMax : rawMaxLng;
  } else {
    let lngSum = 0;
    for (const m of members) {
      lngSum += m.normLng;
    }
    meanLng = lngSum / members.length;
    minLng = rawMinLng;
    maxLng = rawMaxLng;
  }

  return {
    lat: roundCoord(meanLat),
    lng: roundCoord(meanLng),
    bounds: {
      minLat: roundCoord(minLat),
      minLng: roundCoord(minLng),
      maxLat: roundCoord(maxLat),
      maxLng: roundCoord(maxLng),
    },
  };
}

export function clusterVenues(input: ClusterInput): ClusterOutput {
  const effectiveZoom = quantizeZoom(input.zoom);
  const radiusPx =
    typeof input.radiusPx === 'number' && Number.isFinite(input.radiusPx) && input.radiusPx > 0
      ? input.radiusPx
      : CLUSTER_PIXEL_RADIUS;

  const filteredByGames = Array.from(
    new Set(
      (input.filter?.gameSlugs ?? [])
        .map((slug) => slug.trim().toLowerCase())
        .filter((slug) => slug.length > 0)
    )
  ).sort(compareCodepoints);
  const workingOnly = Boolean(input.filter?.workingOnly);

  const qualifying: ProjectedEntry[] = [];
  let worldSize = MERCATOR_TILE_SIZE * Math.pow(2, effectiveZoom);

  for (const venue of input.venues) {
    if (!Number.isFinite(venue.lat) || !Number.isFinite(venue.lng)) continue;
    if (venue.lat < -90 || venue.lat > 90) continue;

    const evaluated = computeEffectiveCabinetCount(venue, input.filter);
    if (!evaluated.included) continue;

    const normLat = clamp(venue.lat, -90, 90);
    const normLng = normalizeLongitude(venue.lng);
    const projected = projectWebMercator(normLat, normLng, effectiveZoom);
    worldSize = projected.worldSize;

    qualifying.push({
      venue,
      normLat,
      normLng,
      x: projected.x,
      y: projected.y,
      effectiveCount: evaluated.effectiveCount,
      workingCount: evaluated.workingCount,
      inventoryStatus: evaluated.inventoryStatus,
    });
  }

  // Deterministic processing order independent of input array order or locale.
  qualifying.sort((a, b) => compareCodepoints(a.venue.id, b.venue.id));

  const useIndividualMode = effectiveZoom >= INDIVIDUAL_MIN_ZOOM;
  const clusters: InternalCluster[] = [];

  for (const entry of qualifying) {
    let bestCluster: InternalCluster | null = null;
    let bestDistance = Infinity;

    for (const cluster of clusters) {
      if (useIndividualMode) {
        const distMeters = haversineDistanceMeters(
          entry.normLat,
          entry.normLng,
          cluster.anchorLat,
          cluster.anchorLng
        );
        if (distMeters <= COLOCATED_DISTANCE_METERS && distMeters < bestDistance) {
          bestDistance = distMeters;
          bestCluster = cluster;
        }
      } else {
        const rawDx = Math.abs(entry.x - cluster.anchorX);
        const dx = Math.min(rawDx, worldSize - rawDx);
        const dy = Math.abs(entry.y - cluster.anchorY);
        const distPx = Math.hypot(dx, dy);
        if (distPx <= radiusPx && distPx < bestDistance) {
          bestDistance = distPx;
          bestCluster = cluster;
        }
      }
    }

    if (bestCluster) {
      bestCluster.members.push(entry);
    } else {
      clusters.push({
        anchorX: entry.x,
        anchorY: entry.y,
        anchorLat: entry.normLat,
        anchorLng: entry.normLng,
        members: [entry],
      });
    }
  }

  let totalCabinets = 0;
  let unknownInventoryVenueCount = 0;

  for (const entry of qualifying) {
    if (entry.inventoryStatus === 'unknown') {
      unknownInventoryVenueCount += 1;
    } else if (entry.effectiveCount !== null) {
      totalCabinets += entry.effectiveCount;
    }
  }

  const markers: ClusterMarker[] = clusters.map((cluster) => {
    if (cluster.members.length === 1) {
      const m = cluster.members[0];
      return {
        kind: 'venue',
        id: `venue:${m.venue.id}`,
        venueId: m.venue.id,
        slug: m.venue.slug,
        name: m.venue.name,
        lat: roundCoord(m.normLat),
        lng: roundCoord(m.normLng),
        cabinetCount: m.effectiveCount,
        workingCount: m.workingCount,
        inventoryStatus: m.inventoryStatus,
        badgeLabel: formatCabinetBadge(m.effectiveCount, m.inventoryStatus),
        isVerified: m.venue.is_verified,
        openReportsCount: m.venue.open_reports_count,
      };
    }

    const memberVenueIds = cluster.members.map((m) => m.venue.id);
    let clusterCabinets = 0;
    let clusterUnknownCount = 0;
    let allColocated = true;

    for (const m of cluster.members) {
      if (m.inventoryStatus === 'unknown') {
        clusterUnknownCount += 1;
      } else if (m.effectiveCount !== null) {
        clusterCabinets += m.effectiveCount;
      }
      if (allColocated) {
        const distM = haversineDistanceMeters(
          m.normLat,
          m.normLng,
          cluster.anchorLat,
          cluster.anchorLng
        );
        if (distM > COLOCATED_DISTANCE_METERS) {
          allColocated = false;
        }
      }
    }

    const { lat, lng, bounds } = computeClusterCentroidAndBounds(cluster.members);
    const id = `cluster:${fnv1a32Hex(memberVenueIds.join(','))}`;

    return {
      kind: 'cluster',
      id,
      lat,
      lng,
      totalCabinets: clusterCabinets,
      venueCount: cluster.members.length,
      unknownInventoryVenueCount: clusterUnknownCount,
      badgeLabel: formatClusterBadge(clusterCabinets, clusterUnknownCount, cluster.members.length),
      summaryLabel: formatClusterSummary(
        clusterCabinets,
        cluster.members.length,
        clusterUnknownCount
      ),
      isColocated: useIndividualMode || allColocated,
      bounds,
      memberVenueIds,
    };
  });

  markers.sort((a, b) => compareCodepoints(a.id, b.id));

  const totalInBounds =
    typeof input.totalInBounds === 'number' && Number.isFinite(input.totalInBounds)
      ? Math.max(0, Math.trunc(input.totalInBounds))
      : null;
  const truncated = Boolean(
    input.truncated || (totalInBounds !== null && totalInBounds > input.venues.length)
  );

  return {
    engineVersion: CLUSTER_ENGINE_VERSION,
    zoom: Number.isFinite(input.zoom) ? input.zoom : 0,
    effectiveZoom,
    totalVenues: qualifying.length,
    totalCabinets,
    unknownInventoryVenueCount,
    totalInBounds,
    truncated,
    isExhaustive: !truncated,
    filteredByGames,
    workingOnly,
    markers,
  };
}
