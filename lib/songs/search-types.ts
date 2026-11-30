import type { SearchSongRow, SongSortOption } from '@/lib/types/database';

export const ALLOWED_SONG_SORTS: readonly SongSortOption[] = [
  'release_date_desc',
  'level_desc',
  'level_asc',
  'title_asc',
] as const;

export const DEFAULT_SONGS_LIMIT = 24;
export const MAX_SONGS_LIMIT = 100;
export const MAX_LEVEL_FILTER = 50;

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
