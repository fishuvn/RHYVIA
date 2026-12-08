import { NextResponse } from 'next/server';
import { CANONICAL_GAME_SLUGS } from '@/lib/data/games-catalog';
import {
  ALLOWED_SONG_SORTS,
  CANONICAL_SONG_DIFFICULTIES,
  DEFAULT_SONGS_LIMIT,
  getSongFacets,
  isCacheableSongSearchParams,
  MAX_CACHED_SONG_PAGE,
  MAX_LEVEL_FILTER,
  parseSongSearchParams,
  searchSongs,
} from '@/lib/data/songs';
import type { SongSortOption } from '@/lib/types/database';
import {
  extractSafeErrorCode,
  logOpsEvent,
  REQUEST_ID_HEADER,
  resolveRequestId,
} from '@/lib/ops/observability';
import {
  hasSupabaseAuthCookie,
  parseCookieNamesFromHeader,
  PRIVATE_NO_STORE_CACHE_CONTROL,
} from '@/lib/security/cache';
import { checkVenueRateLimit } from '@/lib/venues/rate-limit';

const PUBLIC_SONGS_CACHE_CONTROL = 'public, max-age=15, s-maxage=60, stale-while-revalidate=120';

const ALLOWED_CACHEABLE_SONG_PARAMS: ReadonlySet<string> = new Set([
  'game',
  'difficulty',
  'minLevel',
  'maxLevel',
  'sort',
  'page',
  'limit',
  'includeFacets',
]);

const ALLOWED_INCLUDE_FACETS_VALUES: ReadonlySet<string> = new Set(['', '0', '1', 'true', 'false']);
const CANONICAL_LEVEL_RE = /^(?:0|[1-9]\d?)(?:\.\d)?$/;
const CANONICAL_PAGE_RE = /^[1-9]\d?$/;
const ALLOWED_SONG_SORT_SET: ReadonlySet<string> = new Set<string>(ALLOWED_SONG_SORTS);

/**
 * Rejects unknown query parameters, duplicate parameter keys, and non-canonical
 * raw parameter values (e.g. high-precision floats, leading zeros, whitespace/case
 * padding, or unknown game slugs) from public CDN caching to prevent arbitrary
 * query-string cache-cardinality explosion.
 */
function hasOnlyAllowedCacheableSongParams(searchParams: URLSearchParams): boolean {
  const seenKeys = new Set<string>();
  for (const [key, value] of searchParams.entries()) {
    if (!ALLOWED_CACHEABLE_SONG_PARAMS.has(key) || seenKeys.has(key)) {
      return false;
    }
    seenKeys.add(key);

    if (key === 'includeFacets') {
      if (!ALLOWED_INCLUDE_FACETS_VALUES.has(value)) return false;
      continue;
    }
    if (key === 'game') {
      if (value !== '' && !CANONICAL_GAME_SLUGS.has(value)) return false;
      continue;
    }
    if (key === 'difficulty') {
      if (value !== '' && !CANONICAL_SONG_DIFFICULTIES.has(value)) return false;
      continue;
    }
    if (key === 'sort') {
      if (value !== '' && !ALLOWED_SONG_SORT_SET.has(value as SongSortOption)) return false;
      continue;
    }
    if (key === 'minLevel' || key === 'maxLevel') {
      if (value !== '' && (!CANONICAL_LEVEL_RE.test(value) || Number(value) > MAX_LEVEL_FILTER)) {
        return false;
      }
      continue;
    }
    if (key === 'page') {
      if (value !== '' && (!CANONICAL_PAGE_RE.test(value) || Number(value) > MAX_CACHED_SONG_PAGE)) {
        return false;
      }
      continue;
    }
    if (key === 'limit') {
      if (value !== '' && value !== String(DEFAULT_SONGS_LIMIT)) return false;
      continue;
    }
  }
  return true;
}

function buildErrorHeaders(
  requestId: string,
  hasAuthCookie: boolean,
  extra?: Record<string, string>
): Record<string, string> {
  const headers: Record<string, string> = {
    ...extra,
    'Cache-Control': hasAuthCookie ? PRIVATE_NO_STORE_CACHE_CONTROL : 'no-store',
    [REQUEST_ID_HEADER]: requestId,
  };
  if (hasAuthCookie) {
    headers.Vary = 'Cookie';
  }
  return headers;
}

export async function GET(request: Request) {
  const requestId = resolveRequestId(request);
  const hasAuthCookie = hasSupabaseAuthCookie(
    parseCookieNamesFromHeader(request.headers.get('cookie'))
  );
  try {
    const rate = checkVenueRateLimit(request, { bucket: 'songs', maxRequests: 60 });
    if (!rate.allowed) {
      return NextResponse.json(
        { error: 'Rate limit exceeded. Please try again shortly.' },
        {
          status: 429,
          headers: buildErrorHeaders(requestId, hasAuthCookie, {
            'Retry-After': String(rate.retryAfterSec),
          }),
        }
      );
    }

    const { searchParams } = new URL(request.url);
    const parsed = parseSongSearchParams(searchParams);

    if (!parsed.ok) {
      return NextResponse.json(
        { error: parsed.error },
        { status: 400, headers: buildErrorHeaders(requestId, hasAuthCookie) }
      );
    }

    const includeFacetsParam = searchParams.get('includeFacets');
    const includeFacets = includeFacetsParam === '1' || includeFacetsParam === 'true';

    const [result, facets] = await Promise.all([
      searchSongs(parsed.data),
      includeFacets ? getSongFacets(parsed.data.game) : Promise.resolve(null),
    ]);

    if (result.error) {
      logOpsEvent('error', 'api_songs_search_failed', {
        requestId,
        httpStatus: 503,
        errorCode: extractSafeErrorCode(result.error, 'SONG_SEARCH_ERROR'),
      });
      return NextResponse.json(
        { error: result.error },
        { status: 503, headers: buildErrorHeaders(requestId, hasAuthCookie) }
      );
    }

    const isCacheablePublicCatalog =
      result.configured &&
      !hasAuthCookie &&
      hasOnlyAllowedCacheableSongParams(searchParams) &&
      isCacheableSongSearchParams(parsed.data);

    const responseHeaders: Record<string, string> = {
      'Cache-Control': hasAuthCookie
        ? PRIVATE_NO_STORE_CACHE_CONTROL
        : isCacheablePublicCatalog
          ? PUBLIC_SONGS_CACHE_CONTROL
          : 'no-store',
      [REQUEST_ID_HEADER]: requestId,
    };
    if (hasAuthCookie) {
      responseHeaders.Vary = 'Cookie';
    }

    return NextResponse.json(facets ? { ...result, facets } : result, {
      status: 200,
      headers: responseHeaders,
    });
  } catch (err) {
    logOpsEvent('error', 'api_songs_unhandled_error', {
      requestId,
      httpStatus: 503,
      errorCode: extractSafeErrorCode(err, 'SONG_CATALOG_EXCEPTION'),
    });
    return NextResponse.json(
      { error: 'Song catalog service unavailable.' },
      { status: 503, headers: buildErrorHeaders(requestId, hasAuthCookie) }
    );
  }
}
