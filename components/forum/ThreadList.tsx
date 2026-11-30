import Link from 'next/link';
import {
  ArrowBigUp,
  EyeOff,
  Gamepad2,
  Lock,
  MapPin,
  MessageSquare,
  Pin,
  Search,
  X,
} from 'lucide-react';
import { Badge } from '@/components/ui/Badge';
import { Button, buttonLinkClasses } from '@/components/ui/Button';
import { Input, Select } from '@/components/ui/Input';
import type {
  ForumGameSummary,
  ForumSortOption,
  ForumThreadListResult,
} from '@/lib/data/forum';
import type { ForumCategory } from '@/lib/types/database';
import { formatRelativeTime } from '@/lib/utils';

interface ThreadListProps {
  categories: ForumCategory[];
  games: ForumGameSummary[];
  result: ForumThreadListResult;
  filters: {
    categorySlug: string | null;
    gameSlug: string | null;
    venueId: string | null;
    q: string;
    sort: ForumSortOption;
  };
}

function buildForumHref(overrides: {
  category?: string | null;
  game?: string | null;
  venue?: string | null;
  q?: string | null;
  sort?: ForumSortOption | null;
  page?: number | null;
}): string {
  const params = new URLSearchParams();
  if (overrides.category) params.set('category', overrides.category);
  if (overrides.game) params.set('game', overrides.game);
  if (overrides.venue) params.set('venue', overrides.venue);
  if (overrides.q && overrides.q.trim().length > 0) params.set('q', overrides.q.trim());
  if (overrides.sort && overrides.sort !== 'latest') params.set('sort', overrides.sort);
  if (overrides.page && overrides.page > 1) params.set('page', String(overrides.page));
  const qs = params.toString();
  return qs ? `/forum?${qs}` : '/forum';
}

export function ThreadList({ categories, games, result, filters }: ThreadListProps) {
  const hasActiveFilters = Boolean(
    filters.categorySlug || filters.gameSlug || filters.venueId || filters.q.trim().length > 0
  );

  return (
    <div className="space-y-6">
      {/* Category Pills */}
      <nav aria-label="Forum categories" className="flex flex-wrap items-center gap-2">
        <Link
          href={buildForumHref({
            category: null,
            game: filters.gameSlug,
            venue: filters.venueId,
            q: filters.q,
            sort: filters.sort,
          })}
          aria-current={!filters.categorySlug ? 'page' : undefined}
          className={`inline-flex h-9 items-center rounded-full border px-3.5 text-sm font-medium transition-colors ${
            !filters.categorySlug
              ? 'border-ink bg-ink text-ink-inverse'
              : 'border-line-strong bg-surface text-ink-secondary hover:bg-subtle hover:text-ink'
          }`}
        >
          All Topics
        </Link>
        {categories.map((cat) => {
          const isActive = filters.categorySlug === cat.slug;
          return (
            <Link
              key={cat.id}
              href={buildForumHref({
                category: cat.slug,
                game: filters.gameSlug,
                venue: filters.venueId,
                q: filters.q,
                sort: filters.sort,
              })}
              aria-current={isActive ? 'page' : undefined}
              className={`inline-flex h-9 items-center rounded-full border px-3.5 text-sm font-medium transition-colors ${
                isActive
                  ? 'border-ink bg-ink text-ink-inverse'
                  : 'border-line-strong bg-surface text-ink-secondary hover:bg-subtle hover:text-ink'
              }`}
            >
              {cat.name}
            </Link>
          );
        })}
      </nav>

      {/* Search, Game, & Sort Controls */}
      <form
        key={`${filters.q}|${filters.gameSlug ?? ''}|${filters.sort}`}
        method="GET"
        action="/forum"
        className="flex flex-col gap-3 rounded-xl border border-line bg-subtle/60 p-3.5 lg:flex-row lg:items-center"
      >
        {filters.categorySlug ? (
          <input type="hidden" name="category" value={filters.categorySlug} />
        ) : null}
        {filters.venueId ? <input type="hidden" name="venue" value={filters.venueId} /> : null}

        <div className="relative flex-1">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted"
            aria-hidden="true"
          />
          <Input
            type="search"
            name="q"
            defaultValue={filters.q}
            maxLength={100}
            placeholder="Search thread titles…"
            aria-label="Search thread titles"
            className="pl-9"
          />
        </div>

        <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
          <Select
            name="game"
            defaultValue={filters.gameSlug ?? ''}
            aria-label="Filter by rhythm game"
            className="sm:w-48"
          >
            <option value="">All rhythm games</option>
            {games.map((game) => (
              <option key={game.slug} value={game.slug}>
                {game.name}
              </option>
            ))}
          </Select>

          <Select
            name="sort"
            defaultValue={filters.sort}
            aria-label="Sort discussions"
            className="sm:w-44"
          >
            <option value="latest">Latest Activity</option>
            <option value="helpful">Most Helpful</option>
          </Select>

          <Button type="submit" variant="secondary" size="md">
            Apply
          </Button>
        </div>
      </form>

      {/* Active Venue Filter Chip */}
      {result.activeVenue ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-cobalt/25 bg-cobalt-soft/60 px-3.5 py-2.5 text-sm">
          <div className="flex items-center gap-2 text-ink">
            <MapPin className="h-4 w-4 text-cobalt shrink-0" aria-hidden="true" />
            <span>
              Filtered to venue:{' '}
              <Link
                href={`/venues/${result.activeVenue.slug}`}
                className="font-semibold text-cobalt hover:underline"
              >
                {result.activeVenue.name}
              </Link>{' '}
              <span className="text-ink-secondary">({result.activeVenue.city})</span>
            </span>
          </div>
          <Link
            href={buildForumHref({
              category: filters.categorySlug,
              game: filters.gameSlug,
              venue: null,
              q: filters.q,
              sort: filters.sort,
            })}
            className="inline-flex items-center gap-1 text-xs font-medium text-ink-secondary hover:text-ink"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
            Clear venue
          </Link>
        </div>
      ) : null}

      {/* Thread Feed */}
      {result.threads.length === 0 ? (
        <div className="rounded-xl border border-line bg-surface px-6 py-12 text-center">
          <MessageSquare
            className="mx-auto h-8 w-8 text-ink-muted"
            strokeWidth={1.6}
            aria-hidden="true"
          />
          <h2 className="mt-3 font-display text-lg font-bold text-ink">
            {hasActiveFilters ? 'No discussions match these filters' : 'No discussions posted yet'}
          </h2>
          <p className="mx-auto mt-1.5 max-w-md text-sm text-ink-secondary">
            {!result.supabaseConfigured
              ? 'Connect your Supabase environment to load and publish live community discussions.'
              : hasActiveFilters
                ? 'Try clearing a filter or broadening your search query to see other threads.'
                : 'Start the first thread to share arcade sightings, cabinet maintenance notes, or meetup plans.'}
          </p>
          {hasActiveFilters ? (
            <div className="mt-5">
              <Link href="/forum" className={buttonLinkClasses('secondary', 'sm')}>
                Clear all filters
              </Link>
            </div>
          ) : null}
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border border-line bg-surface divide-y divide-line">
          {result.threads.map((thread) => {
            const authorLabel = thread.author.display_name || thread.author.username;
            return (
              <article
                key={thread.id}
                className="flex flex-col gap-3 px-5 py-4 transition-colors hover:bg-ground/50 sm:flex-row sm:items-start sm:justify-between"
              >
                <div className="min-w-0 flex-1 space-y-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {thread.is_pinned ? (
                      <Badge variant="vermilion">
                        <Pin className="h-3 w-3" aria-hidden="true" />
                        Pinned
                      </Badge>
                    ) : null}
                    {thread.is_locked ? (
                      <Badge variant="minor">
                        <Lock className="h-3 w-3" aria-hidden="true" />
                        Locked
                      </Badge>
                    ) : null}
                    {thread.is_hidden ? (
                      <Badge variant="broken">
                        <EyeOff className="h-3 w-3" aria-hidden="true" />
                        Hidden
                      </Badge>
                    ) : null}
                    {thread.category ? (
                      <Badge variant="neutral">{thread.category.name}</Badge>
                    ) : null}
                    {thread.game ? (
                      <Badge variant="cobalt">
                        <Gamepad2 className="h-3 w-3" aria-hidden="true" />
                        {thread.game.short_name}
                      </Badge>
                    ) : null}
                    {thread.venue ? (
                      <Link
                        href={`/venues/${thread.venue.slug}`}
                        className="inline-flex items-center gap-1 rounded-full border border-line bg-ground px-2.5 py-0.5 text-xs font-medium text-ink-secondary transition-colors hover:border-cobalt/40 hover:text-cobalt"
                      >
                        <MapPin className="h-3 w-3" aria-hidden="true" />
                        {thread.venue.name}
                      </Link>
                    ) : null}
                  </div>

                  <div>
                    <Link
                      href={`/forum/${thread.id}`}
                      className="font-display text-base font-bold leading-snug text-ink transition-colors hover:text-cobalt"
                    >
                      {thread.title}
                    </Link>
                    <p className="mt-1 line-clamp-2 max-w-[70ch] text-sm text-ink-secondary">
                      {thread.body_excerpt}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-muted">
                    <span className="font-medium text-ink-secondary">{authorLabel}</span>
                    {thread.author.role === 'moderator' || thread.author.role === 'admin' ? (
                      <span className="rounded bg-subtle px-1.5 py-0.5 font-mono text-[11px] font-medium uppercase text-ink">
                        {thread.author.role === 'admin' ? 'Admin' : 'Mod'}
                      </span>
                    ) : null}
                    <span className="font-mono tabular-nums">
                      Active {formatRelativeTime(thread.last_activity_at)}
                    </span>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-4 text-xs text-ink-secondary sm:flex-col sm:items-end sm:gap-1.5 sm:pt-1">
                  <div
                    className="inline-flex items-center gap-1.5 font-mono tabular-nums"
                    title={`${thread.vote_count} helpful votes`}
                  >
                    <ArrowBigUp className="h-4 w-4 text-ink-muted" aria-hidden="true" />
                    <span>{thread.vote_count}</span>
                  </div>
                  <div
                    className="inline-flex items-center gap-1.5 font-mono tabular-nums"
                    title={`${thread.reply_count} replies`}
                  >
                    <MessageSquare className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
                    <span>{thread.reply_count}</span>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Pagination */}
      {result.page > 1 || result.hasMore ? (
        <div className="flex items-center justify-between border-t border-line pt-4 text-sm">
          <span className="font-mono text-xs tabular-nums text-ink-muted">
            Page {result.page} · {result.totalCount} threads
          </span>
          <div className="flex items-center gap-2">
            {result.page > 1 ? (
              <Link
                href={buildForumHref({
                  category: filters.categorySlug,
                  game: filters.gameSlug,
                  venue: filters.venueId,
                  q: filters.q,
                  sort: filters.sort,
                  page: result.page - 1,
                })}
                className={buttonLinkClasses('secondary', 'sm')}
              >
                Previous
              </Link>
            ) : null}
            {result.hasMore ? (
              <Link
                href={buildForumHref({
                  category: filters.categorySlug,
                  game: filters.gameSlug,
                  venue: filters.venueId,
                  q: filters.q,
                  sort: filters.sort,
                  page: result.page + 1,
                })}
                className={buttonLinkClasses('secondary', 'sm')}
              >
                Next
              </Link>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
