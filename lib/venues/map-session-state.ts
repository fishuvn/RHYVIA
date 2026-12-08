import type { ViewportBounds } from '@/lib/geo/bounds';
import type { VenueStatus } from '@/lib/types/database';

export const MAP_SESSION_STORAGE_KEY = 'rhyvia:map-state:v1';
export const MAP_SESSION_TTL_MS = 30 * 60 * 1000;

const MAX_FUTURE_SKEW_MS = 60_000;
const GAME_SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ALLOWED_STATUSES = new Set<string>([
  'active',
  'temporarily_closed',
  'permanently_closed',
  'all',
]);
const ALLOWED_RADII = new Set<number>([5, 15, 50, 100]);

export type MapCameraProvenance = 'default' | 'restored' | 'user' | 'place' | 'venue' | 'gps';

export interface PersistedMapCamera {
  center: [number, number]; // [lng, lat]
  zoom: number;
}

export interface PersistedMapFilters {
  games: string[];
  verifiedOnly: boolean;
  workingOnly: boolean;
  minCabinets: number;
  status: VenueStatus | 'all' | null;
  query: string;
  activePlaceLabel: string | null;
  radiusKm: 5 | 15 | 50 | 100;
}

export interface PersistedMapState {
  version: 1;
  camera: PersistedMapCamera | null;
  filters: PersistedMapFilters;
  selectedVenueId: string | null;
  savedAt: number;
}

function normalizeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sanitizeCamera(raw: unknown): PersistedMapCamera | null {
  if (!isPlainObject(raw)) return null;
  const center = raw.center;
  const zoom = raw.zoom;
  if (
    !Array.isArray(center) ||
    center.length !== 2 ||
    typeof center[0] !== 'number' ||
    typeof center[1] !== 'number' ||
    !Number.isFinite(center[0]) ||
    !Number.isFinite(center[1]) ||
    typeof zoom !== 'number' ||
    !Number.isFinite(zoom)
  ) {
    return null;
  }

  return {
    center: [
      normalizeZero(clamp(center[0], -180, 180)),
      normalizeZero(clamp(center[1], -85, 85)),
    ],
    zoom: normalizeZero(clamp(zoom, 1, 19)),
  };
}

function sanitizeGames(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const result: string[] = [];

  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const slug = item.trim().toLowerCase();
    if (GAME_SLUG_REGEX.test(slug) && !seen.has(slug)) {
      seen.add(slug);
      result.push(slug);
    }
  }
  return result;
}

function sanitizeRadiusKm(raw: unknown): 5 | 15 | 50 | 100 {
  if (typeof raw === 'number' && ALLOWED_RADII.has(raw)) {
    return raw as 5 | 15 | 50 | 100;
  }
  return 15;
}

function sanitizeFilters(raw: Record<string, unknown>): PersistedMapFilters {
  const minCabinetsRaw = raw.minCabinets;
  const minCabinets =
    typeof minCabinetsRaw === 'number' && Number.isFinite(minCabinetsRaw)
      ? clamp(Math.trunc(minCabinetsRaw), 0, 10000)
      : 0;

  const statusRaw = typeof raw.status === 'string' ? raw.status.trim().toLowerCase() : '';
  const status: VenueStatus | 'all' | null = ALLOWED_STATUSES.has(statusRaw)
    ? (statusRaw as VenueStatus | 'all')
    : null;

  const query = typeof raw.query === 'string' ? raw.query.trim().slice(0, 100) : '';

  const activePlaceRaw =
    typeof raw.activePlaceLabel === 'string' ? raw.activePlaceLabel.trim().slice(0, 160) : '';
  const activePlaceLabel = activePlaceRaw.length > 0 ? activePlaceRaw : null;

  return {
    games: sanitizeGames(raw.games),
    verifiedOnly: raw.verifiedOnly === true,
    workingOnly: raw.workingOnly === true,
    minCabinets,
    status,
    query,
    activePlaceLabel,
    radiusKm: sanitizeRadiusKm(raw.radiusKm),
  };
}

function sanitizeSelectedVenueId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function clearMapSessionState(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(MAP_SESSION_STORAGE_KEY);
  } catch {
    // Ignore storage unavailability / security errors (e.g. restricted private browsing).
  }
}

export function readMapSessionState(now: number = Date.now()): PersistedMapState | null {
  if (typeof window === 'undefined') return null;

  let raw: string | null = null;
  try {
    raw = window.sessionStorage.getItem(MAP_SESSION_STORAGE_KEY);
  } catch {
    return null;
  }

  if (!raw) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    clearMapSessionState();
    return null;
  }

  if (!isPlainObject(parsed)) {
    clearMapSessionState();
    return null;
  }

  if (parsed.version !== 1) {
    clearMapSessionState();
    return null;
  }

  const savedAt = parsed.savedAt;
  if (
    typeof savedAt !== 'number' ||
    !Number.isFinite(savedAt) ||
    now - savedAt > MAP_SESSION_TTL_MS ||
    savedAt > now + MAX_FUTURE_SKEW_MS
  ) {
    clearMapSessionState();
    return null;
  }

  if (!isPlainObject(parsed.filters)) {
    clearMapSessionState();
    return null;
  }

  return {
    version: 1,
    camera: sanitizeCamera(parsed.camera),
    filters: sanitizeFilters(parsed.filters),
    selectedVenueId: sanitizeSelectedVenueId(parsed.selectedVenueId),
    savedAt,
  };
}

export function writeMapSessionState(
  state: Omit<PersistedMapState, 'version' | 'savedAt'>,
  now: number = Date.now()
): void {
  if (typeof window === 'undefined') return;

  const filtersRecord: Record<string, unknown> = isPlainObject(state.filters)
    ? (state.filters as unknown as Record<string, unknown>)
    : {};

  const payload: PersistedMapState = {
    version: 1,
    camera: sanitizeCamera(state.camera),
    filters: sanitizeFilters(filtersRecord),
    selectedVenueId: sanitizeSelectedVenueId(state.selectedVenueId),
    savedAt: Number.isFinite(now) ? now : Date.now(),
  };

  try {
    window.sessionStorage.setItem(MAP_SESSION_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota or private-mode access errors.
  }
}

function roundDown2(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  const scaled = Number((value * 100).toFixed(8));
  return normalizeZero(clamp(Math.floor(scaled) / 100, min, max));
}

function roundUp2(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return max;
  const scaled = Number((value * 100).toFixed(8));
  return normalizeZero(clamp(Math.ceil(scaled) / 100, min, max));
}

/**
 * Quantizes viewport bounds outward to 2 decimal places for low-cardinality
 * public `/api/venues/bounds` cache keys without dropping edge venues.
 */
export function quantizeBoundsForPublicApi(bounds: ViewportBounds): ViewportBounds {
  return {
    minLat: roundDown2(bounds.minLat, -90, 90),
    minLng: roundDown2(bounds.minLng, -180, 180),
    maxLat: roundUp2(bounds.maxLat, -90, 90),
    maxLng: roundUp2(bounds.maxLng, -180, 180),
  };
}
