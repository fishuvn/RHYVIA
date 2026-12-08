import { CACHE_TAGS, cachedPublic } from '@/lib/cache/public-cache';
import { isSupabaseConfigured } from '@/lib/env';
import { createPublicSupabaseClient } from '@/lib/supabase/public';
import { CANONICAL_RHYTHM_GAMES, type CanonicalGameItem } from '@/lib/data/games-catalog';

export interface HomeThreadSummary {
  id: string;
  title: string;
  reply_count: number;
  last_activity_at: string;
  category_name: string | null;
  venue_name: string | null;
}

export interface HomeReportSummary {
  id: string;
  title: string;
  category: string;
  severity: string;
  created_at: string;
  venue_slug: string | null;
  venue_name: string | null;
}

export interface HomeFeaturedVenue {
  slug: string;
  name: string;
  city: string;
  country_code: string;
  is_verified: boolean;
  games: string[];
  open_reports_count: number;
}

export interface HomeFeaturedSong {
  id: string;
  title: string;
  artist: string;
  game_slug: string;
  game_name: string;
  top_levels: Array<{ difficulty: string; level_display: string }>;
}

export interface HomeDiscoveryData {
  games: CanonicalGameItem[];
  venueCount: number;
  songCount: number;
  recentThreads: HomeThreadSummary[];
  recentReports: HomeReportSummary[];
  featuredVenue: HomeFeaturedVenue | null;
  featuredSong: HomeFeaturedSong | null;
}

const EMPTY_HOME_DATA: HomeDiscoveryData = {
  games: [...CANONICAL_RHYTHM_GAMES],
  venueCount: 0,
  songCount: 0,
  recentThreads: [],
  recentReports: [],
  featuredVenue: null,
  featuredSong: null,
};

class HomeDiscoveryTransientError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'HomeDiscoveryTransientError';
  }
}

async function loadHomeDiscoveryData(): Promise<HomeDiscoveryData> {
  const supabase = createPublicSupabaseClient();
  if (!supabase) {
    throw new HomeDiscoveryTransientError('Supabase client unavailable');
  }

  const [gamesRes, venueCountRes, songCountRes, threadsRes, reportsRes, latestVenueRes, latestSongRes] =
    await Promise.all([
      supabase
        .from('games')
        .select('slug, name, short_name, publisher')
        .eq('is_active', true)
        .order('sort_order', { ascending: true }),
      supabase.from('venues').select('id', { count: 'exact', head: true }),
      supabase.from('songs').select('id', { count: 'exact', head: true }).eq('is_deleted', false),
      supabase
        .from('forum_threads')
        .select('id, title, reply_count, last_activity_at, forum_categories(name), venues(name)')
        .eq('is_hidden', false)
        .order('last_activity_at', { ascending: false })
        .limit(4),
      supabase.rpc('get_recent_public_problem_reports', { p_limit: 4 }),
      supabase
        .from('venues')
        .select('slug, name, city, country_code, is_verified, venue_cabinets(games(short_name))')
        .eq('status', 'active')
        .order('updated_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
      supabase
        .from('songs')
        .select('id, title, artist, games(slug, name), song_charts(difficulty, level_display, level_value)')
        .eq('is_deleted', false)
        .order('release_date', { ascending: false, nullsFirst: false })
        .limit(1)
        .maybeSingle(),
    ]);

  const queryError =
    gamesRes.error ??
    venueCountRes.error ??
    songCountRes.error ??
    threadsRes.error ??
    reportsRes.error ??
    latestVenueRes.error ??
    latestSongRes.error;
  if (queryError) {
    throw new HomeDiscoveryTransientError(
      queryError.message ?? 'Home discovery query failed.'
    );
  }

  const games: CanonicalGameItem[] =
    gamesRes.data && gamesRes.data.length > 0 ? gamesRes.data : [...CANONICAL_RHYTHM_GAMES];

  const recentThreads: HomeThreadSummary[] = (threadsRes.data ?? []).map((row) => {
    const cat = Array.isArray(row.forum_categories) ? row.forum_categories[0] : row.forum_categories;
    const ven = Array.isArray(row.venues) ? row.venues[0] : row.venues;
    return {
      id: row.id,
      title: row.title,
      reply_count: row.reply_count,
      last_activity_at: row.last_activity_at,
      category_name: cat?.name ?? null,
      venue_name: ven?.name ?? null,
    };
  });

  const recentReports: HomeReportSummary[] = (
    (reportsRes.data ?? []) as Array<{
      id: string;
      title: string;
      category: string;
      severity: string;
      created_at: string;
      venue_slug: string | null;
      venue_name: string | null;
    }>
  ).map((row) => ({
    id: row.id,
    title: row.title,
    category: row.category,
    severity: row.severity,
    created_at: row.created_at,
    venue_slug: row.venue_slug ?? null,
    venue_name: row.venue_name ?? null,
  }));

  let featuredVenue: HomeFeaturedVenue | null = null;
  if (latestVenueRes.data) {
    const rawCabs = Array.isArray(latestVenueRes.data.venue_cabinets)
      ? latestVenueRes.data.venue_cabinets
      : [];
    const gameNames = Array.from(
      new Set(
        rawCabs
          .map((c: { games: { short_name?: string } | { short_name?: string }[] | null }) => {
            const g = Array.isArray(c.games) ? c.games[0] : c.games;
            return g?.short_name;
          })
          .filter((x): x is string => Boolean(x))
      )
    );
    featuredVenue = {
      slug: latestVenueRes.data.slug,
      name: latestVenueRes.data.name,
      city: latestVenueRes.data.city,
      country_code: latestVenueRes.data.country_code,
      is_verified: latestVenueRes.data.is_verified,
      games: gameNames,
      open_reports_count: 0,
    };
  }

  let featuredSong: HomeFeaturedSong | null = null;
  if (latestSongRes.data) {
    const g = Array.isArray(latestSongRes.data.games)
      ? latestSongRes.data.games[0]
      : latestSongRes.data.games;
    const charts = Array.isArray(latestSongRes.data.song_charts)
      ? [...latestSongRes.data.song_charts]
          .sort((a, b) => (b.level_value ?? 0) - (a.level_value ?? 0))
          .slice(0, 3)
      : [];
    featuredSong = {
      id: latestSongRes.data.id,
      title: latestSongRes.data.title,
      artist: latestSongRes.data.artist,
      game_slug: g?.slug ?? 'maimai-dx',
      game_name: g?.name ?? 'Rhythm Game',
      top_levels: charts.map((c) => ({
        difficulty: c.difficulty,
        level_display: c.level_display,
      })),
    };
  }

  return {
    games,
    venueCount: venueCountRes.count ?? 0,
    songCount: songCountRes.count ?? 0,
    recentThreads,
    recentReports,
    featuredVenue,
    featuredSong,
  };
}

const cachedHomeDiscoveryData = cachedPublic(
  loadHomeDiscoveryData,
  ['public:home-discovery'],
  {
    revalidate: 60,
    tags: [
      CACHE_TAGS.HOME,
      CACHE_TAGS.GAMES,
      CACHE_TAGS.VENUES,
      CACHE_TAGS.SONGS,
      CACHE_TAGS.FORUM_THREADS,
    ],
  }
);

export async function getHomeDiscoveryData(): Promise<HomeDiscoveryData> {
  if (!isSupabaseConfigured()) {
    return { ...EMPTY_HOME_DATA, games: [...CANONICAL_RHYTHM_GAMES] };
  }
  try {
    return await cachedHomeDiscoveryData();
  } catch {
    return { ...EMPTY_HOME_DATA, games: [...CANONICAL_RHYTHM_GAMES] };
  }
}
