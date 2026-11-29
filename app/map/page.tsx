import type { Metadata } from 'next';
import { isSupabaseConfigured } from '@/lib/env';
import { getActiveGames } from '@/lib/data/venues';
import { MapExplorer } from '@/components/map/MapExplorer';

export const metadata: Metadata = {
  title: 'Arcade Map',
  description:
    'Explore rhythm-game arcades worldwide on an open vector map with live GPS nearby search, multi-game cabinet filters, and verified status.',
};

type SearchParamRecord = Record<string, string | string[] | undefined>;

const ALLOWED_RADII = new Set([5, 15, 50, 100]);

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

export default async function MapPage({
  searchParams,
}: {
  searchParams: Promise<SearchParamRecord>;
}) {
  const [resolvedParams, games] = await Promise.all([searchParams, getActiveGames()]);
  const supabaseConfigured = isSupabaseConfigured();

  const rawRadius = Number(firstParam(resolvedParams.radius));
  const radiusKm = ALLOWED_RADII.has(rawRadius) ? rawRadius : 15;

  const initialFilters = {
    games: parseInitialGames(resolvedParams.games),
    verifiedOnly:
      parseTruthy(firstParam(resolvedParams.verified)) ||
      parseTruthy(firstParam(resolvedParams.verifiedOnly)),
    workingOnly:
      parseTruthy(firstParam(resolvedParams.working)) ||
      parseTruthy(firstParam(resolvedParams.workingOnly)),
    autoNearby: parseTruthy(firstParam(resolvedParams.nearby)),
    query: firstParam(resolvedParams.q).trim().slice(0, 100),
    radiusKm,
  };

  return (
    <MapExplorer
      games={games}
      supabaseConfigured={supabaseConfigured}
      initialFilters={initialFilters}
    />
  );
}
