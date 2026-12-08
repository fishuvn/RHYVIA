import { isSupabaseConfigured } from '@/lib/env';
import { createPublicSupabaseClient } from '@/lib/supabase/public';
import { CACHE_TAGS, cachedPublic } from '@/lib/cache/public-cache';
import {
  CANONICAL_GAME_SLUGS,
  CANONICAL_RHYTHM_GAMES,
  type CanonicalGameItem,
} from '@/lib/data/games-catalog';
import { GAME_SONG_PRESETS } from '@/lib/songs/game-presets';
import {
  ALLOWED_SONG_SORTS,
  DEFAULT_SONGS_LIMIT,
  MAX_LEVEL_FILTER,
  MAX_SONGS_LIMIT,
  type ParseSongSearchParamsResult,
  type SongFacets,
  type SongSearchParams,
  type SongSearchResult,
} from '@/lib/songs/search-types';
import type { SearchSongRow, SongChartAggregate, SongSortOption } from '@/lib/types/database';

export {
  ALLOWED_SONG_SORTS,
  DEFAULT_SONGS_LIMIT,
  MAX_LEVEL_FILTER,
  MAX_SONGS_LIMIT,
  type ParseSongSearchParamsResult,
  type SongFacets,
  type SongSearchParams,
  type SongSearchResult,
};

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const MAX_CACHED_SONG_PAGE = 20;

const BROWSER_DIFFICULTY_TIERS = [
  'BASIC',
  'ADVANCED',
  'EXPERT',
  'MASTER',
  'RE:MASTER',
  'REMASTER',
  'ULTIMA',
  'LUNATIC',
  'NOVICE',
  'EXHAUST',
  'MAXIMUM',
  'HYPER',
  'ANOTHER',
  'ONI',
  'CHALLENGE',
  'EASY',
  'NORMAL',
  'HARD',
] as const;

export const CANONICAL_SONG_DIFFICULTIES: ReadonlySet<string> = new Set<string>([
  ...BROWSER_DIFFICULTY_TIERS,
  ...Object.values(GAME_SONG_PRESETS).flatMap((preset) =>
    preset.difficulties.map((d) => d.trim().toUpperCase())
  ),
]);

export function isCacheableSongSearchParams(params: SongSearchParams): boolean {
  if (params.q && params.q.trim().length > 0) return false;
  if (params.genre && params.genre.trim().length > 0) return false;
  if (params.version && params.version.trim().length > 0) return false;
  if (params.game && !CANONICAL_GAME_SLUGS.has(params.game)) return false;
  if (params.difficulty && !CANONICAL_SONG_DIFFICULTIES.has(params.difficulty)) return false;
  if (params.page > MAX_CACHED_SONG_PAGE) return false;
  if (params.limit !== DEFAULT_SONGS_LIMIT) return false;
  return true;
}

function toFiniteNumberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function recordToURLSearchParams(
  record: Record<string, string | string[] | undefined>
): URLSearchParams {
  const sp = new URLSearchParams();
  for (const [key, value] of Object.entries(record)) {
    if (typeof value === 'string') {
      sp.set(key, value);
    } else if (Array.isArray(value) && value.length > 0 && typeof value[0] === 'string') {
      sp.set(key, value[0]);
    }
  }
  return sp;
}

function parseOptionalBoundedNumber(
  raw: string | null,
  fieldName: string,
  min: number,
  max: number
): { ok: true; value: number | null } | { ok: false; error: string } {
  if (raw === null) {
    return { ok: true, value: null };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: true, value: null };
  }
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
    return {
      ok: false,
      error: `${fieldName} must be a finite number between ${min} and ${max}.`,
    };
  }
  return { ok: true, value: Math.round(parsed * 10) / 10 };
}

function parseOptionalPositiveInt(
  raw: string | null,
  fieldName: string,
  defaultValue: number,
  min: number,
  max: number
): { ok: true; value: number } | { ok: false; error: string } {
  if (raw === null || raw.trim() === '') {
    return { ok: true, value: defaultValue };
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    return {
      ok: false,
      error: `${fieldName} must be an integer between ${min} and ${max}.`,
    };
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    return {
      ok: false,
      error: `${fieldName} must be an integer between ${min} and ${max}.`,
    };
  }
  return { ok: true, value: parsed };
}

export function parseSongSearchParams(params: URLSearchParams): ParseSongSearchParamsResult {
  const rawGame = params.get('game')?.trim().toLowerCase() || null;
  if (rawGame !== null && (rawGame.length > 64 || !SLUG_RE.test(rawGame))) {
    return { ok: false, error: 'Invalid game filter slug.' };
  }

  const rawQuery = params.get('q')?.trim() || null;
  if (rawQuery !== null && rawQuery.length > 120) {
    return { ok: false, error: 'Search query must be 120 characters or fewer.' };
  }

  const rawGenre = params.get('genre')?.trim() || null;
  if (rawGenre !== null && rawGenre.length > 100) {
    return { ok: false, error: 'Genre filter must be 100 characters or fewer.' };
  }

  const rawDifficulty = params.get('difficulty')?.trim().toUpperCase() || null;
  if (rawDifficulty !== null && rawDifficulty.length > 32) {
    return { ok: false, error: 'Difficulty filter must be 32 characters or fewer.' };
  }

  const rawVersion = params.get('version')?.trim() || null;
  if (rawVersion !== null && rawVersion.length > 100) {
    return { ok: false, error: 'Version filter must be 100 characters or fewer.' };
  }

  const minLevelRes = parseOptionalBoundedNumber(
    params.get('minLevel'),
    'minLevel',
    0,
    MAX_LEVEL_FILTER
  );
  if (!minLevelRes.ok) {
    return minLevelRes;
  }

  const maxLevelRes = parseOptionalBoundedNumber(
    params.get('maxLevel'),
    'maxLevel',
    0,
    MAX_LEVEL_FILTER
  );
  if (!maxLevelRes.ok) {
    return maxLevelRes;
  }

  let minLevel = minLevelRes.value;
  let maxLevel = maxLevelRes.value;
  if (minLevel !== null && maxLevel !== null && minLevel > maxLevel) {
    [minLevel, maxLevel] = [maxLevel, minLevel];
  }

  const rawSort = params.get('sort')?.trim() || 'release_date_desc';
  if (!ALLOWED_SONG_SORTS.includes(rawSort as SongSortOption)) {
    return {
      ok: false,
      error: `sort must be one of: ${ALLOWED_SONG_SORTS.join(', ')}.`,
    };
  }
  const sort = rawSort as SongSortOption;

  const pageRes = parseOptionalPositiveInt(params.get('page'), 'page', 1, 1, 10000);
  if (!pageRes.ok) {
    return pageRes;
  }

  const limitRes = parseOptionalPositiveInt(
    params.get('limit'),
    'limit',
    DEFAULT_SONGS_LIMIT,
    1,
    MAX_SONGS_LIMIT
  );
  if (!limitRes.ok) {
    return limitRes;
  }

  return {
    ok: true,
    data: {
      game: rawGame,
      q: rawQuery,
      genre: rawGenre,
      difficulty: rawDifficulty,
      minLevel,
      maxLevel,
      version: rawVersion,
      sort,
      page: pageRes.value,
      limit: limitRes.value,
    },
  };
}

export function defaultSongSearchParams(): SongSearchParams {
  return {
    game: null,
    q: null,
    genre: null,
    difficulty: null,
    minLevel: null,
    maxLevel: null,
    version: null,
    sort: 'release_date_desc',
    page: 1,
    limit: DEFAULT_SONGS_LIMIT,
  };
}

function normalizeCharts(raw: unknown): SongChartAggregate[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw
    .filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
    .map((item) => {
      const parsedNotes = toFiniteNumberOrNull(item.total_notes);
      return {
        id: String(item.id ?? ''),
        chart_type: String(item.chart_type ?? 'STD'),
        difficulty: String(item.difficulty ?? ''),
        level_display: String(item.level_display ?? ''),
        level_value: toFiniteNumberOrNull(item.level_value),
        note_designer: typeof item.note_designer === 'string' ? item.note_designer : null,
        total_notes: parsedNotes !== null ? Math.trunc(parsedNotes) : null,
        youtube_url: typeof item.youtube_url === 'string' ? item.youtube_url : null,
      };
    });
}

async function executeSearchSongs(params: SongSearchParams): Promise<SongSearchResult> {
  if (!isSupabaseConfigured()) {
    return {
      songs: [],
      totalCount: 0,
      page: params.page,
      limit: params.limit,
      totalPages: 0,
      configured: false,
    };
  }

  const supabase = createPublicSupabaseClient();
  if (!supabase) {
    return {
      songs: [],
      totalCount: 0,
      page: params.page,
      limit: params.limit,
      totalPages: 0,
      configured: false,
    };
  }

  const offset = (params.page - 1) * params.limit;

  try {
    const { data, error } = await supabase.rpc('search_songs', {
      p_game_slug: params.game,
      p_query: params.q,
      p_genre: params.genre,
      p_difficulty: params.difficulty,
      p_min_level: params.minLevel,
      p_max_level: params.maxLevel,
      p_version: params.version,
      p_sort: params.sort,
      p_limit: params.limit,
      p_offset: offset,
    });

    if (error || !Array.isArray(data)) {
      return {
        songs: [],
        totalCount: 0,
        page: params.page,
        limit: params.limit,
        totalPages: 0,
        configured: true,
        error: 'Unable to query the song catalog right now. Please try again shortly.',
      };
    }

    const rows = data as Array<Record<string, unknown>>;
    const songs: SearchSongRow[] = rows.map((row) => {
      const parsedTotal = toFiniteNumberOrNull(row.total_count);
      return {
        id: String(row.id ?? ''),
        game_id: String(row.game_id ?? ''),
        game_slug: String(row.game_slug ?? ''),
        game_name: String(row.game_name ?? ''),
        external_id: typeof row.external_id === 'string' ? row.external_id : null,
        title: String(row.title ?? ''),
        artist: String(row.artist ?? ''),
        genre: String(row.genre ?? ''),
        bpm_text: typeof row.bpm_text === 'string' ? row.bpm_text : null,
        version_added: typeof row.version_added === 'string' ? row.version_added : null,
        release_date: typeof row.release_date === 'string' ? row.release_date : null,
        jacket_url: typeof row.jacket_url === 'string' ? row.jacket_url : null,
        youtube_url: typeof row.youtube_url === 'string' ? row.youtube_url : null,
        is_locked: Boolean(row.is_locked),
        charts: normalizeCharts(row.charts),
        max_level: toFiniteNumberOrNull(row.max_level),
        min_level: toFiniteNumberOrNull(row.min_level),
        total_count: parsedTotal !== null && parsedTotal >= 0 ? Math.trunc(parsedTotal) : 0,
      };
    });

    const totalCount = songs.length > 0 ? songs[0].total_count : 0;
    const totalPages = totalCount > 0 ? Math.ceil(totalCount / params.limit) : 0;

    return {
      songs,
      totalCount,
      page: params.page,
      limit: params.limit,
      totalPages,
      configured: true,
    };
  } catch {
    return {
      songs: [],
      totalCount: 0,
      page: params.page,
      limit: params.limit,
      totalPages: 0,
      configured: true,
      error: 'Unable to reach the song catalog service. Please try again shortly.',
    };
  }
}

class SongSearchTransientError extends Error {
  readonly result: SongSearchResult;
  constructor(result: SongSearchResult) {
    super(result.error ?? 'Song search error');
    this.name = 'SongSearchTransientError';
    this.result = result;
  }
}

class SongDataTransientError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SongDataTransientError';
  }
}

class SongGameNotFoundError extends Error {
  constructor() {
    super('SONG_GAME_NOT_FOUND');
    this.name = 'SongGameNotFoundError';
  }
}

const cachedCatalogSongSearch = cachedPublic(
  async (
    game: string | null,
    difficulty: string | null,
    minLevel: number | null,
    maxLevel: number | null,
    sort: SongSortOption,
    page: number,
    limit: number
  ): Promise<SongSearchResult> => {
    const result = await executeSearchSongs({
      game,
      q: null,
      genre: null,
      difficulty,
      minLevel,
      maxLevel,
      version: null,
      sort,
      page,
      limit,
    });
    if (result.error || !result.configured) {
      throw new SongSearchTransientError(result);
    }
    if (game !== null && result.totalCount === 0) {
      const supabase = createPublicSupabaseClient();
      if (supabase && typeof supabase.from === 'function') {
        const { data: gameRow, error: gameLookupError } = await supabase
          .from('games')
          .select('id')
          .eq('slug', game)
          .eq('is_active', true)
          .maybeSingle<{ id: string }>();
        if (gameLookupError) {
          throw new SongSearchTransientError(result);
        }
        if (!gameRow) {
          throw new SongGameNotFoundError();
        }
      }
    }
    return result;
  },
  ['public:songs-search'],
  { revalidate: 120, tags: [CACHE_TAGS.SONGS, CACHE_TAGS.GAMES] }
);

export async function searchSongs(params: SongSearchParams): Promise<SongSearchResult> {
  if (!isSupabaseConfigured()) {
    return {
      songs: [],
      totalCount: 0,
      page: params.page,
      limit: params.limit,
      totalPages: 0,
      configured: false,
    };
  }

  // Never publicly cache free-text queries, high-cardinality filters (genre/version/custom difficulty),
  // deep pages (>20), or non-default page sizes (prevents cache-cardinality explosion).
  if (!isCacheableSongSearchParams(params)) {
    return executeSearchSongs(params);
  }

  try {
    return await cachedCatalogSongSearch(
      params.game,
      params.difficulty,
      params.minLevel,
      params.maxLevel,
      params.sort,
      params.page,
      params.limit
    );
  } catch (error) {
    if (error instanceof SongGameNotFoundError) {
      return {
        songs: [],
        totalCount: 0,
        page: params.page,
        limit: params.limit,
        totalPages: 0,
        configured: true,
      };
    }
    if (error instanceof SongSearchTransientError) {
      return error.result;
    }
    return {
      songs: [],
      totalCount: 0,
      page: params.page,
      limit: params.limit,
      totalPages: 0,
      configured: true,
      error: 'Unable to reach the song catalog service. Please try again shortly.',
    };
  }
}

const cachedSongFacets = cachedPublic(
  async (normalizedGameSlug: string | null): Promise<SongFacets> => {
    const supabase = createPublicSupabaseClient();
    if (!supabase) {
      throw new SongDataTransientError('Supabase client unavailable');
    }

    let gameId: string | null = null;
    if (normalizedGameSlug) {
      const { data: gameRow, error: gameError } = await supabase
        .from('games')
        .select('id')
        .eq('slug', normalizedGameSlug)
        .maybeSingle<{ id: string }>();

      if (gameError) {
        throw new SongDataTransientError(gameError.message);
      }
      if (!gameRow) {
        throw new SongGameNotFoundError();
      }
      gameId = gameRow.id;
    }

    let query = supabase
      .from('songs')
      .select('genre, version_added')
      .eq('is_deleted', false)
      .limit(5000);

    if (gameId) {
      query = query.eq('game_id', gameId);
    }

    const { data, error } = await query;
    if (error || !Array.isArray(data)) {
      throw new SongDataTransientError(error?.message ?? 'Invalid song facets response');
    }

    const genreSet = new Set<string>();
    const versionSet = new Set<string>();

    for (const row of data) {
      if (typeof row.genre === 'string' && row.genre.trim().length > 0) {
        genreSet.add(row.genre.trim());
      }
      if (typeof row.version_added === 'string' && row.version_added.trim().length > 0) {
        versionSet.add(row.version_added.trim());
      }
    }

    return {
      genres: Array.from(genreSet).sort((a, b) => a.localeCompare(b)),
      versions: Array.from(versionSet).sort((a, b) => a.localeCompare(b)),
    };
  },
  ['public:song-facets'],
  { revalidate: 600, tags: [CACHE_TAGS.SONGS, CACHE_TAGS.GAMES] }
);

export async function getSongFacets(gameSlug: string | null): Promise<SongFacets> {
  if (!isSupabaseConfigured()) {
    return { genres: [], versions: [] };
  }

  const normalizedSlug = gameSlug?.trim().toLowerCase() || null;
  if (normalizedSlug && (normalizedSlug.length > 64 || !SLUG_RE.test(normalizedSlug))) {
    return { genres: [], versions: [] };
  }

  try {
    return await cachedSongFacets(normalizedSlug);
  } catch (error) {
    if (error instanceof SongGameNotFoundError || error instanceof SongDataTransientError) {
      return { genres: [], versions: [] };
    }
    return { genres: [], versions: [] };
  }
}

const cachedActiveSongGames = cachedPublic(
  async (): Promise<CanonicalGameItem[]> => {
    const supabase = createPublicSupabaseClient();
    if (!supabase) {
      throw new SongDataTransientError('Supabase client unavailable');
    }

    const { data, error } = await supabase
      .from('games')
      .select('slug, name, short_name, publisher')
      .eq('is_active', true)
      .order('sort_order', { ascending: true });

    if (error) {
      throw new SongDataTransientError(error.message);
    }

    if (!data || data.length === 0) {
      return [...CANONICAL_RHYTHM_GAMES];
    }

    return data as CanonicalGameItem[];
  },
  ['public:active-song-games'],
  { revalidate: 3600, tags: [CACHE_TAGS.GAMES] }
);

export async function getActiveSongGames(): Promise<CanonicalGameItem[]> {
  if (!isSupabaseConfigured()) {
    return [...CANONICAL_RHYTHM_GAMES];
  }

  try {
    return await cachedActiveSongGames();
  } catch {
    return [...CANONICAL_RHYTHM_GAMES];
  }
}
