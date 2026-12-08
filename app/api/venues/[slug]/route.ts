import { NextResponse } from 'next/server';
import { getPublicVenueDetailBySlug, isValidVenueSlug } from '@/lib/data/venue-detail';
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

export async function GET(
  request: Request,
  context: { params: Promise<{ slug: string }> }
): Promise<NextResponse> {
  const requestId = resolveRequestId(request);
  const hasAuthCookie = hasSupabaseAuthCookie(
    parseCookieNamesFromHeader(request.headers.get('cookie'))
  );

  try {
    const rateCheck = checkVenueRateLimit(request, { bucket: 'venues-detail' });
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

    const { slug: rawSlug } = await context.params;
    const slug = rawSlug.trim().toLowerCase();

    if (!isValidVenueSlug(slug)) {
      return NextResponse.json(
        { error: 'Invalid venue slug. Expected 1-80 lowercase alphanumeric characters and hyphens.' },
        { status: 400, headers: buildErrorHeaders(requestId, hasAuthCookie) }
      );
    }

    const result = await getPublicVenueDetailBySlug(slug);

    if (result.status === 'unconfigured') {
      return NextResponse.json(
        { error: 'Venue service is not configured.' },
        { status: 503, headers: buildErrorHeaders(requestId, hasAuthCookie) }
      );
    }

    if (result.status === 'not_found') {
      return NextResponse.json(
        { error: 'Venue not found.' },
        { status: 404, headers: buildErrorHeaders(requestId, hasAuthCookie) }
      );
    }

    if (result.status === 'error') {
      logOpsEvent('error', 'api_venue_detail_query_error', {
        requestId,
        httpStatus: 500,
        slug,
        errorCode: extractSafeErrorCode(result.error, 'VENUE_DETAIL_QUERY_ERROR'),
      });
      return NextResponse.json(
        { error: 'Failed to load venue detail.' },
        { status: 500, headers: buildErrorHeaders(requestId, hasAuthCookie) }
      );
    }

    const isNonCanonicalSlug = rawSlug !== slug;
    const hasUnexpectedQueryString =
      request.url.includes('?') || new URL(request.url).search.length > 0;
    const responseHeaders: Record<string, string> = {
      'Cache-Control': hasAuthCookie
        ? PRIVATE_NO_STORE_CACHE_CONTROL
        : isNonCanonicalSlug || hasUnexpectedQueryString
          ? 'no-store'
          : PUBLIC_CACHE_CONTROL,
      [REQUEST_ID_HEADER]: requestId,
    };
    if (hasAuthCookie) {
      responseHeaders.Vary = 'Cookie';
    }

    return NextResponse.json(result.data, {
      status: 200,
      headers: responseHeaders,
    });
  } catch (err) {
    logOpsEvent('error', 'api_venue_detail_exception', {
      requestId,
      httpStatus: 500,
      errorCode: extractSafeErrorCode(err, 'VENUE_DETAIL_EXCEPTION'),
    });
    return NextResponse.json(
      { error: 'Failed to load venue detail.' },
      { status: 500, headers: buildErrorHeaders(requestId, hasAuthCookie) }
    );
  }
}
