import { CACHE_TAGS, cachedPublic } from '@/lib/cache/public-cache';
import { isSupabaseConfigured } from '@/lib/env';
import { createPublicSupabaseClient } from '@/lib/supabase/public';
import { CANONICAL_RHYTHM_GAMES } from '@/lib/data/games-catalog';
import { deriveInventoryStatus } from '@/lib/venues/cluster-engine';
import type {
  BoundsVenueRow,
  InventoryStatus,
  NearbyVenueRow,
  VenueGameAggregate,
  VenueStatus,
} from '@/lib/types/database';

const GAME_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_GAME_FILTERS = 30;
const MAX_QUERY_LENGTH = 100;
const DEFAULT_RADIUS_KM = 25;
const MIN_RADIUS_KM = 1;
const MAX_RADIUS_KM = 250;
const DEFAULT_LIMIT = 50;
const MIN_LIMIT = 1;
const MAX_LIMIT = 100;
const DEFAULT_BOUNDS_LIMIT = 500;
const MIN_BOUNDS_LIMIT = 1;
const MAX_BOUNDS_LIMIT = 500;
const MAX_OFFSET = 10000;
const MAX_MIN_CABINETS = 10000;

const ALLOWED_STATUSES: ReadonlySet<string> = new Set([
  'active',
  'temporarily_closed',
  'permanently_closed',
  'all',
]);

const ALLOWED_INVENTORY_STATUSES: ReadonlySet<string> = new Set([
  'confirmed',
  'zero_confirmed',
  'unknown',
]);

export type ParseResult<T> = { ok: true; data: T } | { ok: false; error: string };

export interface NearbySearchParams {
  lat: number;
  lng: number;
  radiusKm: number;
  games: string[];
  verifiedOnly: boolean;
  workingOnly: boolean;
  minCabinets: number;
  q: string | null;
  status: VenueStatus | 'all' | null;
  limit: number;
  offset: number;
}

export interface BoundsSearchParams {
  minLat: number;
  minLng: number;
  maxLat: number;
  maxLng: number;
  games: string[];
  verifiedOnly: boolean;
  workingOnly: boolean;
  minCabinets: number;
  status: VenueStatus | 'all' | null;
  limit: number;
  q: string | null;
}

export interface ActiveGameOption {
  slug: string;
  name: string;
  short_name: string;
  publisher: string;
  accent_color: string | null;
}

export interface MapVenueItem extends BoundsVenueRow {
  distance_km?: number;
}

export interface VenueQueryResult<T> {
  venues: T[];
  configured: boolean;
  error?: string;
}

export interface BoundsVenueQueryResult extends VenueQueryResult<BoundsVenueRow> {
  totalInBounds: number;
  truncated: boolean;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function parseRequiredFiniteNumber(raw: string | null): number | null {
  if (raw === null) return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : null;
}

function parseOptionalFiniteNumber(raw: string | null, fallback: number): number | null {
  if (raw === null) return fallback;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return fallback;
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : null;
}

function parseBooleanFlag(raw: string | null): boolean {
  if (!raw) return false;
  const normalized = raw.trim().toLowerCase();
  return normalized === 'true' || normalized === '1' || normalized === 'yes';
}

function parseGameSlugs(params: URLSearchParams): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  for (const rawEntry of params.getAll('games')) {
    for (const piece of rawEntry.split(',')) {
      const slug = piece.trim().toLowerCase();
      if (
        slug.length > 0 &&
        slug.length <= 64 &&
        GAME_SLUG_PATTERN.test(slug) &&
        !seen.has(slug)
      ) {
        seen.add(slug);
        result.push(slug);
        if (result.length >= MAX_GAME_FILTERS) {
          return result;
        }
      }
    }
  }

  return result;
}

function parseQueryString(raw: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  return trimmed.slice(0, MAX_QUERY_LENGTH);
}

function parseOptionalVenueStatus(raw: string | null): ParseResult<VenueStatus | 'all' | null> {
  if (raw === null) return { ok: true, data: null };
  const normalized = raw.trim().toLowerCase();
  if (normalized.length === 0) return { ok: true, data: null };
  if (!ALLOWED_STATUSES.has(normalized)) {
    return {
      ok: false,
      error: 'status must be one of active, temporarily_closed, permanently_closed, or all.',
    };
  }
  return { ok: true, data: normalized as VenueStatus | 'all' };
}

function parseMinCabinetsParam(raw: string | null): ParseResult<number> {
  const parsed = parseOptionalFiniteNumber(raw, 0);
  if (parsed === null || parsed < 0) {
    return { ok: false, error: 'minCabinets must be a non-negative integer.' };
  }
  return { ok: true, data: clamp(Math.trunc(parsed), 0, MAX_MIN_CABINETS) };
}

export function parseNearbySearchParams(
  params: URLSearchParams
): ParseResult<NearbySearchParams> {
  const lat = parseRequiredFiniteNumber(params.get('lat'));
  const lng = parseRequiredFiniteNumber(params.get('lng'));

  if (lat === null || lng === null) {
    return { ok: false, error: 'Valid finite lat and lng parameters are required.' };
  }

  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    return {
      ok: false,
      error: 'Coordinates out of range: lat must be in [-90, 90] and lng in [-180, 180].',
    };
  }

  const rawRadius = parseOptionalFiniteNumber(params.get('radiusKm'), DEFAULT_RADIUS_KM);
  if (rawRadius === null) {
    return { ok: false, error: 'radiusKm must be a finite number.' };
  }
  const radiusKm = clamp(rawRadius, MIN_RADIUS_KM, MAX_RADIUS_KM);

  const rawLimit = parseOptionalFiniteNumber(params.get('limit'), DEFAULT_LIMIT);
  if (rawLimit === null) {
    return { ok: false, error: 'limit must be a finite number.' };
  }
  const limit = clamp(Math.trunc(rawLimit), MIN_LIMIT, MAX_LIMIT);

  const rawOffset = parseOptionalFiniteNumber(params.get('offset'), 0);
  if (rawOffset === null) {
    return { ok: false, error: 'offset must be a finite number.' };
  }
  const offset = clamp(Math.trunc(rawOffset), 0, MAX_OFFSET);

  const statusResult = parseOptionalVenueStatus(params.get('status'));
  if (!statusResult.ok) {
    return statusResult;
  }

  const minCabinetsResult = parseMinCabinetsParam(params.get('minCabinets'));
  if (!minCabinetsResult.ok) {
    return minCabinetsResult;
  }

  const verifiedOnly = parseBooleanFlag(
    params.get('verifiedOnly') ?? params.get('verified')
  );
  const workingOnly = parseBooleanFlag(
    params.get('workingOnly') ?? params.get('working')
  );

  return {
    ok: true,
    data: {
      lat,
      lng,
      radiusKm,
      games: parseGameSlugs(params),
      verifiedOnly,
      workingOnly,
      minCabinets: minCabinetsResult.data,
      q: parseQueryString(params.get('q')),
      status: statusResult.data,
      limit,
      offset,
    },
  };
}

export function parseBoundsSearchParams(
  params: URLSearchParams
): ParseResult<BoundsSearchParams> {
  const minLat = parseRequiredFiniteNumber(params.get('minLat'));
  const minLng = parseRequiredFiniteNumber(params.get('minLng'));
  const maxLat = parseRequiredFiniteNumber(params.get('maxLat'));
  const maxLng = parseRequiredFiniteNumber(params.get('maxLng'));

  if (minLat === null || minLng === null || maxLat === null || maxLng === null) {
    return {
      ok: false,
      error: 'Valid finite minLat, minLng, maxLat, and maxLng parameters are required.',
    };
  }

  if (minLat < -90 || minLat > 90 || maxLat < -90 || maxLat > 90) {
    return { ok: false, error: 'Latitude bounds must be within [-90, 90].' };
  }

  if (minLat > maxLat) {
    return { ok: false, error: 'minLat must be less than or equal to maxLat.' };
  }

  // Longitudes may be antimeridian-crossing (minLng > maxLng) or MapLibre-unwrapped
  // (e.g. 175 to 205); reject absurd magnitudes while preserving full multi-world pans.
  if (Math.abs(minLng) > 1080 || Math.abs(maxLng) > 1080) {
    return { ok: false, error: 'Longitude bounds are out of supported range.' };
  }

  const statusResult = parseOptionalVenueStatus(params.get('status'));
  if (!statusResult.ok) {
    return statusResult;
  }

  const minCabinetsResult = parseMinCabinetsParam(params.get('minCabinets'));
  if (!minCabinetsResult.ok) {
    return minCabinetsResult;
  }

  const rawLimit = parseOptionalFiniteNumber(params.get('limit'), DEFAULT_BOUNDS_LIMIT);
  if (rawLimit === null) {
    return { ok: false, error: 'limit must be a finite number.' };
  }
  const limit = clamp(Math.trunc(rawLimit), MIN_BOUNDS_LIMIT, MAX_BOUNDS_LIMIT);

  const verifiedOnly = parseBooleanFlag(
    params.get('verifiedOnly') ?? params.get('verified')
  );
  const workingOnly = parseBooleanFlag(
    params.get('workingOnly') ?? params.get('working')
  );

  return {
    ok: true,
    data: {
      minLat,
      minLng,
      maxLat,
      maxLng,
      games: parseGameSlugs(params),
      verifiedOnly,
      workingOnly,
      minCabinets: minCabinetsResult.data,
      status: statusResult.data,
      limit,
      q: parseQueryString(params.get('q')),
    },
  };
}

function normalizeVenueGames(raw: unknown): VenueGameAggregate[] {
  if (!Array.isArray(raw)) return [];
  const items: VenueGameAggregate[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    if (typeof obj.slug !== 'string' || typeof obj.name !== 'string') continue;
    items.push({
      slug: obj.slug,
      name: obj.name,
      short_name: typeof obj.short_name === 'string' ? obj.short_name : obj.name,
      accent_color: typeof obj.accent_color === 'string' ? obj.accent_color : null,
      cabinet_count: Number.isFinite(Number(obj.cabinet_count))
        ? Math.max(0, Math.trunc(Number(obj.cabinet_count)))
        : 0,
      working_count: Number.isFinite(Number(obj.working_count))
        ? Math.max(0, Math.trunc(Number(obj.working_count)))
        : 0,
    });
  }
  return items;
}

export function normalizeBoundsRow(row: Record<string, unknown>): BoundsVenueRow {
  const games = normalizeVenueGames(row.games);
  const isVerified = Boolean(row.is_verified);
  const derivedCabinetTotal = games.reduce((sum, game) => sum + game.cabinet_count, 0);
  const rawTotal = row.total_cabinet_count;
  const totalCabinetCount =
    rawTotal !== undefined && rawTotal !== null && Number.isFinite(Number(rawTotal))
      ? Math.max(0, Math.trunc(Number(rawTotal)))
      : derivedCabinetTotal;

  const rawInventoryStatus =
    typeof row.inventory_status === 'string' ? row.inventory_status.trim() : '';
  const inventoryStatus: InventoryStatus = ALLOWED_INVENTORY_STATUSES.has(rawInventoryStatus)
    ? (rawInventoryStatus as InventoryStatus)
    : deriveInventoryStatus(totalCabinetCount, isVerified);

  return {
    id: String(row.id ?? ''),
    slug: String(row.slug ?? ''),
    name: String(row.name ?? ''),
    address: String(row.address ?? ''),
    city: String(row.city ?? ''),
    region: typeof row.region === 'string' ? row.region : null,
    country_code: String(row.country_code ?? '').trim(),
    lat: Number(row.lat),
    lng: Number(row.lng),
    status: (row.status as VenueStatus) ?? 'active',
    is_verified: isVerified,
    verified_at: typeof row.verified_at === 'string' ? row.verified_at : null,
    last_inventory_confirmed_at:
      typeof row.last_inventory_confirmed_at === 'string'
        ? row.last_inventory_confirmed_at
        : null,
    total_cabinet_count: totalCabinetCount,
    inventory_status: inventoryStatus,
    games,
    open_reports_count: Number.isFinite(Number(row.open_reports_count))
      ? Math.max(0, Math.trunc(Number(row.open_reports_count)))
      : 0,
  };
}

export function normalizeNearbyRow(row: Record<string, unknown>): NearbyVenueRow {
  const base = normalizeBoundsRow(row);
  return {
    ...base,
    distance_km: Number.isFinite(Number(row.distance_km)) ? Number(row.distance_km) : 0,
  };
}

export async function searchNearbyVenues(
  params: NearbySearchParams
): Promise<VenueQueryResult<NearbyVenueRow>> {
  if (!isSupabaseConfigured()) {
    return { venues: [], configured: false };
  }

  const supabase = createPublicSupabaseClient();
  if (!supabase) {
    return { venues: [], configured: false };
  }

  const { data, error } = await supabase.rpc('search_nearby_venues', {
    p_lat: params.lat,
    p_lng: params.lng,
    p_radius_km: params.radiusKm,
    p_game_slugs: params.games.length > 0 ? params.games : null,
    p_status: params.status,
    p_verified_only: params.verifiedOnly,
    p_working_only: params.workingOnly,
    p_query: params.q,
    p_limit: params.limit,
    p_offset: params.offset,
    p_min_cabinets: params.minCabinets,
  });

  if (error) {
    return { venues: [], configured: true, error: error.message };
  }

  const rows = Array.isArray(data)
    ? data.map((row) => normalizeNearbyRow(row as Record<string, unknown>))
    : [];

  return { venues: rows, configured: true };
}

export async function getVenuesInBounds(
  params: BoundsSearchParams
): Promise<BoundsVenueQueryResult> {
  if (!isSupabaseConfigured()) {
    return { venues: [], configured: false, totalInBounds: 0, truncated: false };
  }

  const supabase = createPublicSupabaseClient();
  if (!supabase) {
    return { venues: [], configured: false, totalInBounds: 0, truncated: false };
  }

  const { data, error } = await supabase.rpc('get_venues_in_bounds', {
    p_min_lat: params.minLat,
    p_min_lng: params.minLng,
    p_max_lat: params.maxLat,
    p_max_lng: params.maxLng,
    p_game_slugs: params.games.length > 0 ? params.games : null,
    p_verified_only: params.verifiedOnly,
    p_working_only: params.workingOnly,
    p_query: params.q,
    p_status: params.status,
    p_min_cabinets: params.minCabinets,
    p_limit: params.limit,
  });

  if (error) {
    return {
      venues: [],
      configured: true,
      totalInBounds: 0,
      truncated: false,
      error: error.message,
    };
  }

  const rawRows = Array.isArray(data) ? (data as Record<string, unknown>[]) : [];
  const rows = rawRows.map((row) => normalizeBoundsRow(row));
  const rawTotalInBounds = rawRows[0]?.total_in_bounds;
  const totalInBounds =
    rawTotalInBounds !== undefined &&
    rawTotalInBounds !== null &&
    Number.isFinite(Number(rawTotalInBounds))
      ? Math.max(rows.length, Math.trunc(Number(rawTotalInBounds)))
      : rows.length;
  const truncated = totalInBounds > rows.length;

  return {
    venues: rows,
    configured: true,
    totalInBounds,
    truncated,
  };
}

function fallbackGames(): ActiveGameOption[] {
  return CANONICAL_RHYTHM_GAMES.map((game) => ({
    slug: game.slug,
    name: game.name,
    short_name: game.short_name,
    publisher: game.publisher,
    accent_color: null,
  }));
}

class VenuesTransientError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VenuesTransientError';
  }
}

const cachedActiveGames = cachedPublic(
  async (): Promise<ActiveGameOption[]> => {
    const supabase = createPublicSupabaseClient();
    if (!supabase) {
      throw new VenuesTransientError('Supabase client unavailable');
    }

    const { data, error } = await supabase
      .from('games')
      .select('slug, name, short_name, publisher, accent_color')
      .eq('is_active', true)
      .order('sort_order', { ascending: true })
      .order('name', { ascending: true });

    if (error) {
      throw new VenuesTransientError(error.message);
    }

    if (!data || data.length === 0) {
      return fallbackGames();
    }

    return data.map((row) => ({
      slug: String(row.slug),
      name: String(row.name),
      short_name: String(row.short_name || row.name),
      publisher: String(row.publisher || ''),
      accent_color: typeof row.accent_color === 'string' ? row.accent_color : null,
    }));
  },
  ['public:active-games'],
  { revalidate: 3600, tags: [CACHE_TAGS.GAMES] }
);

export async function getActiveGames(): Promise<ActiveGameOption[]> {
  if (!isSupabaseConfigured()) {
    return fallbackGames();
  }

  try {
    return await cachedActiveGames();
  } catch {
    return fallbackGames();
  }
}
