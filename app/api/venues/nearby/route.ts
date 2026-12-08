import { NextResponse } from 'next/server';
import { parseNearbySearchParams, searchNearbyVenues } from '@/lib/data/venues';
import {
  extractSafeErrorCode,
  logOpsEvent,
  REQUEST_ID_HEADER,
  resolveRequestId,
} from '@/lib/ops/observability';
import { PRIVATE_NO_STORE_CACHE_CONTROL } from '@/lib/security/cache';
import { checkVenueRateLimit } from '@/lib/venues/rate-limit';

export const dynamic = 'force-dynamic';

// User GPS coordinates (?lat=&lng=) must never be stored in shared/public CDN caches.
function nearbyHeaders(requestId: string, extra?: Record<string, string>) {
  return {
    'Cache-Control': PRIVATE_NO_STORE_CACHE_CONTROL,
    [REQUEST_ID_HEADER]: requestId,
    ...extra,
  };
}

export async function GET(request: Request): Promise<NextResponse> {
  const requestId = resolveRequestId(request);
  const rateCheck = checkVenueRateLimit(request, { bucket: 'venues-nearby' });
  if (!rateCheck.allowed) {
    return NextResponse.json(
      { error: 'Rate limit exceeded. Please retry shortly.' },
      {
        status: 429,
        headers: nearbyHeaders(requestId, {
          'Retry-After': String(rateCheck.retryAfterSec),
        }),
      }
    );
  }

  const { searchParams } = new URL(request.url);
  const parsed = parseNearbySearchParams(searchParams);

  if (!parsed.ok) {
    return NextResponse.json(
      { error: parsed.error },
      { status: 400, headers: nearbyHeaders(requestId) }
    );
  }

  const result = await searchNearbyVenues(parsed.data);

  if (result.error) {
    logOpsEvent('error', 'api_venues_nearby_rpc_error', {
      requestId,
      httpStatus: 500,
      errorCode: extractSafeErrorCode(result.error, 'NEARBY_RPC_ERROR'),
    });
    return NextResponse.json(
      { error: 'Failed to load venues.', venues: [], configured: result.configured },
      { status: 500, headers: nearbyHeaders(requestId) }
    );
  }

  return NextResponse.json(
    {
      venues: result.venues,
      configured: result.configured,
      meta: {
        lat: parsed.data.lat,
        lng: parsed.data.lng,
        radiusKm: parsed.data.radiusKm,
        count: result.venues.length,
        limit: parsed.data.limit,
        offset: parsed.data.offset,
      },
    },
    {
      status: 200,
      headers: nearbyHeaders(requestId),
    }
  );
}
