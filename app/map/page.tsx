import type { Metadata } from 'next';
import { isSupabaseConfigured } from '@/lib/env';
import { getActiveGames } from '@/lib/data/venues';
import { MapExplorer } from '@/components/map/MapExplorer';
import type { VenueStatus } from '@/lib/types/database';

export const metadata: Metadata = {
  title: 'Arcade Map',
  description:
    'Explore rhythm-game arcades worldwide on an open vector map with cabinet-aware clusters, multi-game filters, and verified inventory freshness.',
};

type SearchParamRecord = Record<string, string | string[] | undefined>;

const ALLOWED_RADII = new Set([5, 15, 50, 100]);
const EXPLICIT_FILTER_PARAM_KEYS = [
  'games',
  'verified',
  'verifiedOnly',
  'working',
  'workingOnly',
  'minCabinets',
  'status',
  'q',
  'radius',
] as const;
const ALLOWED_STATUSES = new Set<string>([
  'active',
  'temporarily_closed',
  'permanently_closed',
  'all',
]);

function firstParam(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? '';
  return value ?? '';
}

function parseTruthy(value: string): boolean {
  const norm = value.trim().toLowerCase();
  return norm === '1' || norm === 'true' || norm === 'yes';
}

function parseInitialGames(raw: string | string[] | undefined): string[] {
  const entries = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const seen = new Set<string>();
  const result: string[] = [];

  for (const entry of entries) {
    for (const part of entry.split(',')) {
      const slug = part.trim().toLowerCase();
      if (/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) && !seen.has(slug)) {
        seen.add(slug);
        result.push(slug);
      }
    }
  }
  return result;
}

function parseInitialMinCabinets(raw: string): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(Math.trunc(n), 10000);
}

function parseInitialStatus(raw: string): VenueStatus | 'all' | null {
  const norm = raw.trim().toLowerCase();
  return ALLOWED_STATUSES.has(norm) ? (norm as VenueStatus | 'all') : null;
}

export default async function MapPage({
  searchParams,
}: {
  searchParams: Promise<SearchParamRecord>;
}) {
  const [resolvedParams, games] = await Promise.all([searchParams, getActiveGames()]);
  const supabaseConfigured = isSupabaseConfigured();

  const rawRadius = Number(firstParam(resolvedParams.radius));
  const radiusKm = ALLOWED_RADII.has(rawRadius) ? rawRadius : 15;
  const autoNearby = parseTruthy(firstParam(resolvedParams.nearby));
  const hasExplicitFilterParams =
    EXPLICIT_FILTER_PARAM_KEYS.some((key) => resolvedParams[key] !== undefined) || autoNearby;

  const initialFilters = {
    games: parseInitialGames(resolvedParams.games),
    verifiedOnly:
      parseTruthy(firstParam(resolvedParams.verified)) ||
      parseTruthy(firstParam(resolvedParams.verifiedOnly)),
    workingOnly:
      parseTruthy(firstParam(resolvedParams.working)) ||
      parseTruthy(firstParam(resolvedParams.workingOnly)),
    minCabinets: parseInitialMinCabinets(firstParam(resolvedParams.minCabinets)),
    status: parseInitialStatus(firstParam(resolvedParams.status)),
    autoNearby,
    query: firstParam(resolvedParams.q).trim().slice(0, 100),
    radiusKm,
    hasExplicitFilterParams,
  };

  return (
    <MapExplorer
      games={games}
      supabaseConfigured={supabaseConfigured}
      initialFilters={initialFilters}
    />
  );
}
