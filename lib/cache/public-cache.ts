import * as nextCache from 'next/cache';

/**
 * Canonical cache tags for cookie-less, anonymous public data cached via `cachedPublic`.
 * Never use these helpers for authenticated, role-gated, or user-private data.
 */
export const CACHE_TAGS = {
  GAMES: 'games',
  HOME: 'home',
  SONGS: 'songs',
  VENUES: 'venues',
  FORUM_CATEGORIES: 'forum-categories',
  FORUM_COMPOSER: 'forum-composer',
  FORUM_THREADS: 'forum-threads',
  FORUM_ALL: 'forum-all',
} as const;

export function venueTag(slug: string): string {
  return `venue:${slug.trim().toLowerCase()}`;
}

export function forumThreadTag(id: string): string {
  return `forum-thread:${id}`;
}

export type CachedPublicArg = string | number | boolean | null;

export interface CachedPublicOptions {
  revalidate: number;
  tags: readonly string[];
}

function isIncrementalCacheMissingError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const message = error.message || '';
  return message.includes('incrementalCache missing') || message.includes('E469');
}

function isServerActionOnlyTagError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code = (error as { __NEXT_ERROR_CODE?: unknown }).__NEXT_ERROR_CODE;
  if (code === 'E872') return true;
  const message = error.message || '';
  return (
    message.includes('can only be called from within a Server Action') ||
    message.includes('E872') ||
    message.includes('/route')
  );
}

function normalizeUniqueTags(tags: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const rawTag of tags) {
    const tag = rawTag.trim();
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    result.push(tag);
  }
  return result;
}

function revalidateTagImmediate(tag: string): void {
  const revalidateTagFn = nextCache.revalidateTag;
  if (typeof revalidateTagFn !== 'function') {
    return;
  }

  try {
    revalidateTagFn(tag, { expire: 0 });
  } catch (error) {
    if (isIncrementalCacheMissingError(error) || process.env.VITEST === 'true') {
      return;
    }
    throw error;
  }
}

/**
 * Wraps a cookie-less public data loader with Next.js `unstable_cache`.
 *
 * Falls back directly to `fn(...args)` in Vitest or when Next.js's IncrementalCache
 * is unavailable (e.g. `incrementalCache missing` / `E469`).
 */
export function cachedPublic<TArgs extends readonly CachedPublicArg[], TResult>(
  fn: (...args: TArgs) => Promise<TResult>,
  keyParts: string[],
  options: CachedPublicOptions
): (...args: TArgs) => Promise<TResult> {
  let cachedFn: ((...args: TArgs) => Promise<TResult>) | null = null;

  return async (...args: TArgs): Promise<TResult> => {
    const unstableCacheFn = nextCache.unstable_cache;
    if (process.env.VITEST === 'true' || typeof unstableCacheFn !== 'function') {
      return fn(...args);
    }

    if (!cachedFn) {
      cachedFn = unstableCacheFn(fn, keyParts, {
        revalidate: options.revalidate,
        tags: [...options.tags],
      });
    }

    try {
      return await cachedFn(...args);
    } catch (error) {
      if (isIncrementalCacheMissingError(error)) {
        return fn(...args);
      }
      throw error;
    }
  };
}

/**
 * Immediately invalidates public cache tags from Route Handlers (where Next.js 16
 * `updateTag` throws E872) via `revalidateTag(tag, { expire: 0 })`.
 *
 * Call ONLY after verifying the underlying database mutation succeeded.
 */
export function invalidatePublicTagsInRouteHandler(tags: readonly string[]): void {
  for (const tag of normalizeUniqueTags(tags)) {
    revalidateTagImmediate(tag);
  }
}

/**
 * Immediately invalidates public cache tags for read-your-own-writes Server Actions
 * via Next.js 16 `updateTag`.
 *
 * Falls back cleanly to `revalidateTag(tag, { expire: 0 })` if called from a Route
 * Handler context (`E872` / Server Action only error).
 * Call ONLY after verifying the underlying database mutation succeeded.
 */
export function invalidatePublicTags(tags: readonly string[]): void {
  const updateTagFn = nextCache.updateTag;
  if (typeof updateTagFn !== 'function') {
    return;
  }

  for (const tag of normalizeUniqueTags(tags)) {
    try {
      updateTagFn(tag);
    } catch (error) {
      if (isServerActionOnlyTagError(error)) {
        revalidateTagImmediate(tag);
        continue;
      }
      if (isIncrementalCacheMissingError(error) || process.env.VITEST === 'true') {
        continue;
      }
      throw error;
    }
  }
}
