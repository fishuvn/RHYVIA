import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { getPublicEnv, isSupabaseConfigured } from '@/lib/env';
import { CANONICAL_RHYTHM_GAMES, type CanonicalGameItem } from '@/lib/data/games-catalog';
import type { SearchSongRow, SongChartAggregate, SongSortOption } from '@/lib/types/database';

export const ALLOWED_SONG_SORTS: readonly SongSortOption[] = [
  'release_date_desc',
  'level_desc',
  'level_asc',
  'title_asc',
] as const;

export const DEFAULT_SONGS_LIMIT = 24;
export const MAX_SONGS_LIMIT = 100;
export const MAX_LEVEL_FILTER = 50;

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export interface SongSearchParams {
  game: string | null;
  q: string | null;
  genre: string | null;
  difficulty: string | null;
  minLevel: number | null;
  maxLevel: number | null;
  version: string | null;
  sort: SongSortOption;
  page: number;
  limit: number;
}

export type ParseSongSearchParamsResult =
  | { ok: true; data: SongSearchParams }
  | { ok: false; error: string };

export interface SongSearchResult {
  songs: SearchSongRow[];
  totalCount: number;
  page: number;
  limit: number;
  totalPages: number;
  configured: boolean;
  error?: string;
}

export interface SongFacets {
  genres: string[];
  versions: string[];
}

/**
 * Cookie-less anonymous Supabase client for public read-only catalog queries
 * so responses never read auth cookies or emit Set-Cookie under public caching.
 */
function createPublicReadSupabaseClient(): SupabaseClient | null {
  const { supabaseUrl, supabaseAnonKey } = getPublicEnv();
  if (!supabaseUrl || !supabaseAnonKey) {
    return null;
  }
  return createClient(supabaseUrl, supabaseAnonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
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

  const supabase = createPublicReadSupabaseClient();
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

export async function getSongFacets(gameSlug: string | null): Promise<SongFacets> {
  if (!isSupabaseConfigured()) {
    return { genres: [], versions: [] };
  }

  const supabase = createPublicReadSupabaseClient();
  if (!supabase) {
    return { genres: [], versions: [] };
  }

  try {
    let gameId: string | null = null;
    if (gameSlug && gameSlug.trim().length > 0) {
      const { data: gameRow } = await supabase
        .from('games')
        .select('id')
        .eq('slug', gameSlug.trim().toLowerCase())
        .maybeSingle<{ id: string }>();

      if (!gameRow) {
        return { genres: [], versions: [] };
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
      return { genres: [], versions: [] };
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
  } catch {
    return { genres: [], versions: [] };
  }
}

export async function getActiveSongGames(): Promise<CanonicalGameItem[]> {
  if (!isSupabaseConfigured()) {
    return [...CANONICAL_RHYTHM_GAMES];
  }

  const supabase = createPublicReadSupabaseClient();
  if (!supabase) {
    return [...CANONICAL_RHYTHM_GAMES];
  }

  try {
    const { data, error } = await supabase
      .from('games')
      .select('slug, name, short_name, publisher')
      .eq('is_active', true)
      .order('sort_order', { ascending: true });

    if (error || !data || data.length === 0) {
      return [...CANONICAL_RHYTHM_GAMES];
    }

    return data as CanonicalGameItem[];
  } catch {
    return [...CANONICAL_RHYTHM_GAMES];
  }
}
