import { NextResponse } from 'next/server';
import { CANONICAL_GAME_SLUGS } from '@/lib/data/games-catalog';
import { getVenuesInBounds, parseBoundsSearchParams } from '@/lib/data/venues';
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

export const dynamic = 'force-dynamic';

const PUBLIC_CACHE_CONTROL = 'public, s-maxage=30, stale-while-revalidate=120';
const NORMALIZED_COORD_RE = /^-?(?:0|[1-9]\d*)(?:\.\d{1,2})?$/;
const CANONICAL_BOOL_VALUES: ReadonlySet<string> = new Set(['true', 'false', '1', '0']);
const CANONICAL_STATUS_VALUES: ReadonlySet<string> = new Set([
  'active',
  'temporarily_closed',
  'permanently_closed',
  'all',
]);
const CANONICAL_MIN_CABINETS_RE = /^(?:0|[1-9]\d{0,4})$/;
const CANONICAL_LIMIT_RE = /^[1-9]\d{0,2}$/;

const ALLOWED_CACHEABLE_BOUNDS_PARAMS: ReadonlySet<string> = new Set([
  'minLat',
  'minLng',
  'maxLat',
  'maxLng',
  'games',
  'verifiedOnly',
  'verified',
  'workingOnly',
  'working',
  'minCabinets',
  'status',
  'limit',
]);

/**
 * Returns true only when all query parameters belong to the cacheable allowlist
 * (rejecting unknown params and duplicate keys) and every raw value is in canonical
 * form so arbitrary value variants cannot explode CDN cache cardinality.
 */
function hasOnlyAllowedCacheableBoundsParams(searchParams: URLSearchParams): boolean {
  const seenKeys = new Set<string>();
  for (const [key, value] of searchParams.entries()) {
    if (!ALLOWED_CACHEABLE_BOUNDS_PARAMS.has(key) || seenKeys.has(key)) {
      return false;
    }
    seenKeys.add(key);

    if (key === 'minLat' || key === 'minLng' || key === 'maxLat' || key === 'maxLng') {
      if (!NORMALIZED_COORD_RE.test(value)) {
        return false;
      }
      continue;
    }

    if (key === 'verifiedOnly' || key === 'verified' || key === 'workingOnly' || key === 'working') {
      if (!CANONICAL_BOOL_VALUES.has(value)) {
        return false;
      }
      continue;
    }

    if (key === 'minCabinets') {
      if (!CANONICAL_MIN_CABINETS_RE.test(value) || Number(value) > 10_000) {
        return false;
      }
      continue;
    }

    if (key === 'limit') {
      if (!CANONICAL_LIMIT_RE.test(value) || Number(value) > 500) {
        return false;
      }
      continue;
    }

    if (key === 'status') {
      if (!CANONICAL_STATUS_VALUES.has(value)) {
        return false;
      }
      continue;
    }
  }
  return true;
}

/**
 * Returns true only when the optional `games` parameter is either absent or a
 * canonical, deduplicated comma-separated list of lowercase slugs from
 * `CANONICAL_GAME_SLUGS` (no empty segments, padding, uppercase, or duplicates).
 */
function hasOnlyCanonicalGamesParam(
  searchParams: URLSearchParams,
  parsedGames: readonly string[]
): boolean {
  for (const slug of parsedGames) {
    if (!CANONICAL_GAME_SLUGS.has(slug)) {
      return false;
    }
  }
  const rawGamesEntries = searchParams.getAll('games');
  if (rawGamesEntries.length === 0) {
    return true;
  }
  if (rawGamesEntries.length > 1) {
    return false;
  }
  const raw = rawGamesEntries[0] ?? '';
  if (raw.length === 0) {
    return false;
  }
  const seenSlugs = new Set<string>();
  for (const piece of raw.split(',')) {
    const normalized = piece.trim().toLowerCase();
    if (
      piece.length === 0 ||
      piece !== normalized ||
      !CANONICAL_GAME_SLUGS.has(piece) ||
      seenSlugs.has(piece)
    ) {
      return false;
    }
    seenSlugs.add(piece);
  }
  return true;
}

/**
 * Returns true only when all 4 raw bounding-box coordinate strings are present
 * and quantized to at most 2 decimal places, preventing arbitrary floating-point
 * cache-cardinality explosion.
 */
function hasNormalizedBoundsPrecision(searchParams: URLSearchParams): boolean {
  for (const key of ['minLat', 'minLng', 'maxLat', 'maxLng'] as const) {
    const raw = searchParams.get(key);
    if (raw === null || !NORMALIZED_COORD_RE.test(raw)) {
      return false;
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

export async function GET(request: Request): Promise<NextResponse> {
  const requestId = resolveRequestId(request);
  const hasAuthCookie = hasSupabaseAuthCookie(
    parseCookieNamesFromHeader(request.headers.get('cookie'))
  );
  try {
    const rateCheck = checkVenueRateLimit(request, { bucket: 'venues-bounds' });
    if (!rateCheck.allowed) {
      return NextResponse.json(
        { error: 'Rate limit exceeded. Please retry shortly.' },
        {
          status: 429,
          headers: buildErrorHeaders(requestId, hasAuthCookie, {
            'Retry-After': String(rateCheck.retryAfterSec),
          }),
        }
      );
    }

    const { searchParams } = new URL(request.url);
    const parsed = parseBoundsSearchParams(searchParams);

    if (!parsed.ok) {
      return NextResponse.json(
        { error: parsed.error },
        { status: 400, headers: buildErrorHeaders(requestId, hasAuthCookie) }
      );
    }

    const result = await getVenuesInBounds(parsed.data);

    if (result.error) {
      logOpsEvent('error', 'api_venues_bounds_rpc_error', {
        requestId,
        httpStatus: 500,
        errorCode: extractSafeErrorCode(result.error, 'BOUNDS_RPC_ERROR'),
      });
      return NextResponse.json(
        { error: 'Failed to load venues.', venues: [], configured: result.configured },
        { status: 500, headers: buildErrorHeaders(requestId, hasAuthCookie) }
      );
    }

    const isCacheablePublicBounds =
      result.configured &&
      !hasAuthCookie &&
      !parsed.data.q &&
      hasOnlyAllowedCacheableBoundsParams(searchParams) &&
      hasNormalizedBoundsPrecision(searchParams) &&
      hasOnlyCanonicalGamesParam(searchParams, parsed.data.games);

    const responseHeaders: Record<string, string> = {
      'Cache-Control': isCacheablePublicBounds
        ? PUBLIC_CACHE_CONTROL
        : !result.configured && !hasAuthCookie
          ? 'no-store'
          : PRIVATE_NO_STORE_CACHE_CONTROL,
      [REQUEST_ID_HEADER]: requestId,
    };
    if (hasAuthCookie) {
      responseHeaders.Vary = 'Cookie';
    }

    return NextResponse.json(
      {
        venues: result.venues,
        configured: result.configured,
        meta: {
          count: result.venues.length,
          totalInBounds: result.totalInBounds,
          truncated: result.truncated,
          limit: parsed.data.limit,
        },
      },
      {
        status: 200,
        headers: responseHeaders,
      }
    );
  } catch (err) {
    logOpsEvent('error', 'api_venues_bounds_exception', {
      requestId,
      httpStatus: 500,
      errorCode: extractSafeErrorCode(err, 'BOUNDS_UNHANDLED_EXCEPTION'),
    });
    return NextResponse.json(
      { error: 'Failed to load venues.', venues: [], configured: true },
      { status: 500, headers: buildErrorHeaders(requestId, hasAuthCookie) }
    );
  }
}
