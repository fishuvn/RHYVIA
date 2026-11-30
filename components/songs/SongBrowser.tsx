'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  Music2,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Upload,
} from 'lucide-react';
import { Button, buttonLinkClasses } from '@/components/ui/Button';
import { FieldLabel, Input, Select } from '@/components/ui/Input';
import { SongCard } from '@/components/songs/SongCard';
import type { CanonicalGameItem } from '@/lib/data/games-catalog';
import {
  MAX_LEVEL_FILTER,
  type SongFacets,
  type SongSearchParams,
  type SongSearchResult,
} from '@/lib/songs/search-types';
import type { SongSortOption } from '@/lib/types/database';
import { cn } from '@/lib/utils';

const DIFFICULTY_TIERS = [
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
] as const;

const SORT_OPTIONS: ReadonlyArray<{ value: SongSortOption; label: string }> = [
  { value: 'release_date_desc', label: 'Newest Added' },
  { value: 'level_desc', label: 'Highest Level' },
  { value: 'level_asc', label: 'Lowest Level' },
  { value: 'title_asc', label: 'Title A–Z' },
];

export interface SongBrowserProps {
  games: CanonicalGameItem[];
  initialParams: SongSearchParams;
  initialResult: SongSearchResult;
  initialFacets: SongFacets;
  canManageSongs: boolean;
}

interface FilterState {
  game: string;
  q: string;
  genre: string;
  difficulty: string;
  minLevel: string;
  maxLevel: string;
  version: string;
  sort: SongSortOption;
  page: number;
}

function toFilterState(params: SongSearchParams): FilterState {
  return {
    game: params.game ?? '',
    q: params.q ?? '',
    genre: params.genre ?? '',
    difficulty: params.difficulty ?? '',
    minLevel: params.minLevel !== null ? String(params.minLevel) : '',
    maxLevel: params.maxLevel !== null ? String(params.maxLevel) : '',
    version: params.version ?? '',
    sort: params.sort,
    page: params.page,
  };
}

function buildQueryString(filters: FilterState, limit: number, includeFacets: boolean): string {
  const sp = new URLSearchParams();
  if (filters.game) sp.set('game', filters.game);
  if (filters.q.trim()) sp.set('q', filters.q.trim());
  if (filters.genre) sp.set('genre', filters.genre);
  if (filters.difficulty) sp.set('difficulty', filters.difficulty);
  if (filters.minLevel.trim()) sp.set('minLevel', filters.minLevel.trim());
  if (filters.maxLevel.trim()) sp.set('maxLevel', filters.maxLevel.trim());
  if (filters.version) sp.set('version', filters.version);
  if (filters.sort !== 'release_date_desc') sp.set('sort', filters.sort);
  if (filters.page > 1) sp.set('page', String(filters.page));
  if (limit !== 24) sp.set('limit', String(limit));
  if (includeFacets) sp.set('includeFacets', '1');
  return sp.toString();
}

export function SongBrowser({
  games,
  initialParams,
  initialResult,
  initialFacets,
  canManageSongs,
}: SongBrowserProps) {
  const [filters, setFilters] = useState<FilterState>(() => toFilterState(initialParams));
  const [searchDraft, setSearchDraft] = useState(initialParams.q ?? '');
  const [minLevelDraft, setMinLevelDraft] = useState(
    initialParams.minLevel !== null ? String(initialParams.minLevel) : ''
  );
  const [maxLevelDraft, setMaxLevelDraft] = useState(
    initialParams.maxLevel !== null ? String(initialParams.maxLevel) : ''
  );
  const [result, setResult] = useState<SongSearchResult>(initialResult);
  const [facets, setFacets] = useState<SongFacets>(initialFacets);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(initialResult.error ?? null);

  const isFirstRender = useRef(true);
  const prevGameRef = useRef(filters.game);
  const abortRef = useRef<AbortController | null>(null);

  // Debounce title/artist text search
  useEffect(() => {
    const trimmed = searchDraft.trim();
    if (trimmed === filters.q) return;
    const timer = window.setTimeout(() => {
      setFilters((prev) => ({ ...prev, q: trimmed, page: 1 }));
    }, 260);
    return () => window.clearTimeout(timer);
  }, [searchDraft, filters.q]);

  // Debounce numeric level range inputs
  useEffect(() => {
    const trimmedMin = minLevelDraft.trim();
    const trimmedMax = maxLevelDraft.trim();
    if (trimmedMin === filters.minLevel && trimmedMax === filters.maxLevel) return;
    const timer = window.setTimeout(() => {
      setFilters((prev) => ({
        ...prev,
        minLevel: trimmedMin,
        maxLevel: trimmedMax,
        page: 1,
      }));
    }, 260);
    return () => window.clearTimeout(timer);
  }, [minLevelDraft, maxLevelDraft, filters.minLevel, filters.maxLevel]);

  const fetchSongs = useCallback(
    async (nextFilters: FilterState, refreshFacets: boolean) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      const browserQs = buildQueryString(nextFilters, initialParams.limit, false);
      const nextUrl = browserQs ? `/songs?${browserQs}` : '/songs';
      window.history.replaceState(null, '', nextUrl);

      const apiQs = buildQueryString(nextFilters, initialParams.limit, refreshFacets);
      setIsLoading(true);
      setErrorMessage(null);

      try {
        const res = await fetch(`/api/songs${apiQs ? `?${apiQs}` : ''}`, {
          signal: controller.signal,
        });
        const body = await res.json();
        if (!res.ok) {
          setErrorMessage(typeof body?.error === 'string' ? body.error : 'Unable to load songs.');
          return;
        }
        setResult({
          songs: Array.isArray(body.songs) ? body.songs : [],
          totalCount: typeof body.totalCount === 'number' ? body.totalCount : 0,
          page: typeof body.page === 'number' ? body.page : nextFilters.page,
          limit: typeof body.limit === 'number' ? body.limit : initialParams.limit,
          totalPages: typeof body.totalPages === 'number' ? body.totalPages : 0,
          configured: Boolean(body.configured),
        });
        if (refreshFacets && body.facets) {
          setFacets({
            genres: Array.isArray(body.facets.genres) ? body.facets.genres : [],
            versions: Array.isArray(body.facets.versions) ? body.facets.versions : [],
          });
        }
      } catch (err) {
        if ((err as Error).name !== 'AbortError') {
          setErrorMessage('Network error while searching songs. Please try again.');
        }
      } finally {
        if (!controller.signal.aborted) {
          setIsLoading(false);
        }
      }
    },
    [initialParams.limit]
  );

  useEffect(() => {
    if (isFirstRender.current) {
      isFirstRender.current = false;
      return;
    }
    const gameChanged = prevGameRef.current !== filters.game;
    prevGameRef.current = filters.game;
    void fetchSongs(filters, gameChanged);
  }, [filters, fetchSongs]);

  const hasActiveFilters = Boolean(
    filters.q ||
      filters.genre ||
      filters.difficulty ||
      filters.minLevel ||
      filters.maxLevel ||
      filters.version ||
      searchDraft.trim() ||
      minLevelDraft.trim() ||
      maxLevelDraft.trim()
  );

  const selectedGameObj = games.find((g) => g.slug === filters.game) ?? null;

  const handleSelectGame = (slug: string) => {
    setFilters((prev) => ({
      ...prev,
      game: slug,
      genre: '',
      version: '',
      page: 1,
    }));
  };

  const handleResetFilters = () => {
    setSearchDraft('');
    setMinLevelDraft('');
    setMaxLevelDraft('');
    setFilters((prev) => ({
      ...prev,
      q: '',
      genre: '',
      difficulty: '',
      minLevel: '',
      maxLevel: '',
      version: '',
      sort: 'release_date_desc',
      page: 1,
    }));
  };

  return (
    <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
      <div className="flex flex-col gap-3 border-b border-line pb-6 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-display text-3xl font-extrabold tracking-tight text-ink sm:text-4xl">
            Song &amp; Chart Database
          </h1>
          <p className="mt-1.5 max-w-2xl text-sm text-ink-secondary">
            Filter charts across rhythm games by title, artist, genre, difficulty tier, numeric
            level, and release version — with one-click YouTube gameplay video lookup.
          </p>
        </div>

        <div className="flex items-center gap-3">
          <div className="rounded-lg border border-line bg-surface px-3 py-1.5 text-xs text-ink-secondary">
            <span className="font-mono font-semibold tabular-nums text-ink">
              {result.totalCount.toLocaleString('en-US')}
            </span>{' '}
            {result.totalCount === 1 ? 'song' : 'songs'}
          </div>
          {canManageSongs ? (
            <Link
              href="/mod?tab=songs"
              className={buttonLinkClasses('secondary', 'sm')}
            >
              <Upload className="h-3.5 w-3.5" aria-hidden="true" />
              Import Songs
            </Link>
          ) : null}
        </div>
      </div>

      {/* Game switcher pills */}
      <section aria-label="Filter by rhythm game" className="mt-5">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            aria-pressed={filters.game === ''}
            onClick={() => handleSelectGame('')}
            className={cn(
              'inline-flex h-9 items-center rounded-full border px-3.5 text-xs font-semibold transition-colors cursor-pointer',
              filters.game === ''
                ? 'border-ink bg-ink text-ink-inverse'
                : 'border-line-strong bg-surface text-ink-secondary hover:bg-subtle hover:text-ink'
            )}
          >
            All Games
          </button>
          {games.map((game) => {
            const active = filters.game === game.slug;
            return (
              <button
                key={game.slug}
                type="button"
                aria-pressed={active}
                onClick={() => handleSelectGame(game.slug)}
                className={cn(
                  'inline-flex h-9 items-center rounded-full border px-3.5 text-xs font-semibold transition-colors cursor-pointer',
                  active
                    ? 'border-vermilion bg-vermilion text-white'
                    : 'border-line-strong bg-surface text-ink-secondary hover:bg-subtle hover:text-ink'
                )}
              >
                {game.short_name}
              </button>
            );
          })}
        </div>
      </section>

      {/* Filter workbench */}
      <section
        aria-label="Song search filters"
        className="mt-5 rounded-xl border border-line bg-subtle/60 p-4"
      >
        <div className="flex items-center justify-between gap-2 pb-3">
          <div className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-ink-secondary">
            <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
            <span>
              {selectedGameObj ? `${selectedGameObj.name} Filters` : 'Catalog Filters'}
            </span>
          </div>
          {hasActiveFilters ? (
            <button
              type="button"
              onClick={handleResetFilters}
              className="inline-flex items-center gap-1 text-xs font-medium text-cobalt hover:underline cursor-pointer"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              Reset filters
            </button>
          ) : null}
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-12">
          <div className="sm:col-span-2 lg:col-span-4">
            <FieldLabel htmlFor="song-search-query">Title or artist</FieldLabel>
            <div className="relative">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted"
                aria-hidden="true"
              />
              <Input
                id="song-search-query"
                type="search"
                value={searchDraft}
                onChange={(e) => setSearchDraft(e.target.value)}
                placeholder="Search title, composer, or CJK..."
                className="pl-9"
              />
            </div>
          </div>

          <div className="lg:col-span-2">
            <FieldLabel htmlFor="song-filter-genre">Genre</FieldLabel>
            <Select
              id="song-filter-genre"
              value={filters.genre}
              onChange={(e) =>
                setFilters((prev) => ({ ...prev, genre: e.target.value, page: 1 }))
              }
            >
              <option value="">All genres</option>
              {facets.genres.map((genre) => (
                <option key={genre} value={genre}>
                  {genre}
                </option>
              ))}
            </Select>
          </div>

          <div className="lg:col-span-2">
            <FieldLabel htmlFor="song-filter-difficulty">Difficulty tier</FieldLabel>
            <Select
              id="song-filter-difficulty"
              value={filters.difficulty}
              onChange={(e) =>
                setFilters((prev) => ({ ...prev, difficulty: e.target.value, page: 1 }))
              }
            >
              <option value="">Any difficulty</option>
              {DIFFICULTY_TIERS.map((diff) => (
                <option key={diff} value={diff}>
                  {diff}
                </option>
              ))}
            </Select>
          </div>

          <div className="grid grid-cols-2 gap-2 lg:col-span-2">
            <div>
              <FieldLabel htmlFor="song-min-level">Min Lv</FieldLabel>
              <Input
                id="song-min-level"
                type="number"
                min={0}
                max={MAX_LEVEL_FILTER}
                step={0.1}
                inputMode="decimal"
                placeholder="0"
                value={minLevelDraft}
                onChange={(e) => setMinLevelDraft(e.target.value)}
                className="font-mono tabular-nums"
              />
            </div>
            <div>
              <FieldLabel htmlFor="song-max-level">Max Lv</FieldLabel>
              <Input
                id="song-max-level"
                type="number"
                min={0}
                max={MAX_LEVEL_FILTER}
                step={0.1}
                inputMode="decimal"
                placeholder={String(MAX_LEVEL_FILTER)}
                value={maxLevelDraft}
                onChange={(e) => setMaxLevelDraft(e.target.value)}
                className="font-mono tabular-nums"
              />
            </div>
          </div>

          <div className="lg:col-span-2">
            <FieldLabel htmlFor="song-filter-version">Version</FieldLabel>
            <Select
              id="song-filter-version"
              value={filters.version}
              onChange={(e) =>
                setFilters((prev) => ({ ...prev, version: e.target.value, page: 1 }))
              }
            >
              <option value="">All versions</option>
              {facets.versions.map((ver) => (
                <option key={ver} value={ver}>
                  {ver}
                </option>
              ))}
            </Select>
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-3">
          <p className="text-xs text-ink-secondary" aria-live="polite">
            {isLoading
              ? 'Updating chart results...'
              : result.totalCount > 0
                ? `Showing ${(result.page - 1) * result.limit + 1}–${Math.min(
                    result.page * result.limit,
                    result.totalCount
                  )} of ${result.totalCount.toLocaleString('en-US')} songs`
                : 'No matching songs'}
          </p>

          <div className="flex items-center gap-2">
            <label htmlFor="song-sort" className="text-xs font-medium text-ink-secondary">
              Sort by
            </label>
            <Select
              id="song-sort"
              value={filters.sort}
              onChange={(e) =>
                setFilters((prev) => ({
                  ...prev,
                  sort: e.target.value as SongSortOption,
                  page: 1,
                }))
              }
              className="h-9 w-44 text-xs"
            >
              {SORT_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          </div>
        </div>
      </section>

      {errorMessage ? (
        <div
          role="alert"
          className="mt-4 flex items-center gap-2 rounded-lg border border-broken/30 bg-broken-bg px-4 py-3 text-sm text-broken"
        >
          <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{errorMessage}</span>
        </div>
      ) : null}

      {/* Results list or honest empty state */}
      <section aria-label="Song results" className="mt-6">
        {result.songs.length > 0 ? (
          <>
            <h2 className="sr-only">Matching Songs</h2>
            <div
              className={cn(
                'grid grid-cols-1 gap-4 transition-opacity duration-150',
                isLoading && 'opacity-60'
              )}
            >
              {result.songs.map((song) => (
                <SongCard
                  key={song.id}
                  song={song}
                  showGameBadge={filters.game === ''}
                />
              ))}
            </div>
          </>
        ) : (
          <div className="rounded-xl border border-line bg-surface px-6 py-12 text-center">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full border border-line bg-subtle text-ink-secondary">
              <Music2 className="h-6 w-6" aria-hidden="true" />
            </div>

            {hasActiveFilters ? (
              <>
                <h2 className="mt-4 font-display text-xl font-bold text-ink">
                  No charts match these filters
                </h2>
                <p className="mx-auto mt-1.5 max-w-md text-sm text-ink-secondary">
                  Try widening your level range, clearing the genre or version selector, or
                  switching to another rhythm game.
                </p>
                <div className="mt-5 flex justify-center">
                  <Button variant="secondary" onClick={handleResetFilters}>
                    <RotateCcw className="h-4 w-4" aria-hidden="true" />
                    Clear all filters
                  </Button>
                </div>
              </>
            ) : (
              <>
                <h2 className="mt-4 font-display text-xl font-bold text-ink">
                  {selectedGameObj
                    ? `No songs imported for ${selectedGameObj.name} yet`
                    : 'No songs in the database yet'}
                </h2>
                <p className="mx-auto mt-1.5 max-w-lg text-sm text-ink-secondary">
                  RHYVIA starts with a clean catalog — no placeholder songs. Moderators and
                  administrators can bulk-import{' '}
                  <span className="font-mono text-xs">arcade-songs.zetaraku.dev</span> JSON or
                  RHYVIA native song files directly from the moderation workspace.
                </p>
                <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
                  <Link
                    href="/mod?tab=songs"
                    className={buttonLinkClasses(canManageSongs ? 'primary' : 'secondary', 'md')}
                  >
                    <Upload className="h-4 w-4" aria-hidden="true" />
                    {canManageSongs
                      ? 'Open Song Importer'
                      : 'Moderators & Admins: Import Songs'}
                  </Link>
                  {filters.game !== '' ? (
                    <Button variant="ghost" onClick={() => handleSelectGame('')}>
                      View all games
                    </Button>
                  ) : null}
                </div>
              </>
            )}
          </div>
        )}
      </section>

      {/* Pagination */}
      {result.totalPages > 1 ? (
        <nav
          aria-label="Song catalog pagination"
          className="mt-6 flex items-center justify-between border-t border-line pt-4"
        >
          <Button
            variant="secondary"
            size="sm"
            disabled={result.page <= 1 || isLoading}
            onClick={() =>
              setFilters((prev) => ({ ...prev, page: Math.max(1, prev.page - 1) }))
            }
          >
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            Previous
          </Button>

          <span className="font-mono text-xs tabular-nums text-ink-secondary">
            Page {result.page} of {result.totalPages}
          </span>

          <Button
            variant="secondary"
            size="sm"
            disabled={result.page >= result.totalPages || isLoading}
            onClick={() =>
              setFilters((prev) => ({
                ...prev,
                page: Math.min(result.totalPages, prev.page + 1),
              }))
            }
          >
            Next
            <ChevronRight className="h-4 w-4" aria-hidden="true" />
          </Button>
        </nav>
      ) : null}
    </div>
  );
}
