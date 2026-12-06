import { NextResponse } from 'next/server';
import { getSongFacets, parseSongSearchParams, searchSongs } from '@/lib/data/songs';
import {
  extractSafeErrorCode,
  logOpsEvent,
  REQUEST_ID_HEADER,
  resolveRequestId,
} from '@/lib/ops/observability';
import { checkVenueRateLimit } from '@/lib/venues/rate-limit';

export async function GET(request: Request) {
  const requestId = resolveRequestId(request);
  try {
    const rate = checkVenueRateLimit(request, { bucket: 'songs', maxRequests: 60 });
    if (!rate.allowed) {
      return NextResponse.json(
        { error: 'Rate limit exceeded. Please try again shortly.' },
        {
          status: 429,
          headers: {
            'Cache-Control': 'no-store',
            'Retry-After': String(rate.retryAfterSec),
            [REQUEST_ID_HEADER]: requestId,
          },
        }
      );
    }

    const { searchParams } = new URL(request.url);
    const parsed = parseSongSearchParams(searchParams);

    if (!parsed.ok) {
      return NextResponse.json(
        { error: parsed.error },
        { status: 400, headers: { 'Cache-Control': 'no-store', [REQUEST_ID_HEADER]: requestId } }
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
        { status: 503, headers: { 'Cache-Control': 'no-store', [REQUEST_ID_HEADER]: requestId } }
      );
    }

    return NextResponse.json(facets ? { ...result, facets } : result, {
      status: 200,
      headers: {
        'Cache-Control': 'public, max-age=15, stale-while-revalidate=60',
        [REQUEST_ID_HEADER]: requestId,
      },
    });
  } catch (err) {
    logOpsEvent('error', 'api_songs_unhandled_error', {
      requestId,
      httpStatus: 503,
      errorCode: extractSafeErrorCode(err, 'SONG_CATALOG_EXCEPTION'),
    });
    return NextResponse.json(
      { error: 'Song catalog service unavailable.' },
      { status: 503, headers: { 'Cache-Control': 'no-store', [REQUEST_ID_HEADER]: requestId } }
    );
  }
}
