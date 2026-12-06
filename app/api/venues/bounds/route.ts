import { NextResponse } from 'next/server';
import { getVenuesInBounds, parseBoundsSearchParams } from '@/lib/data/venues';
import {
  extractSafeErrorCode,
  logOpsEvent,
  REQUEST_ID_HEADER,
  resolveRequestId,
} from '@/lib/ops/observability';
import { checkVenueRateLimit } from '@/lib/venues/rate-limit';

export const dynamic = 'force-dynamic';

const PUBLIC_CACHE_CONTROL = 'public, s-maxage=30, stale-while-revalidate=120';

export async function GET(request: Request): Promise<NextResponse> {
  const requestId = resolveRequestId(request);
  const rateCheck = checkVenueRateLimit(request, { bucket: 'venues-bounds' });
  if (!rateCheck.allowed) {
    return NextResponse.json(
      { error: 'Rate limit exceeded. Please retry shortly.' },
      {
        status: 429,
        headers: {
          'Retry-After': String(rateCheck.retryAfterSec),
          'Cache-Control': 'no-store',
          [REQUEST_ID_HEADER]: requestId,
        },
      }
    );
  }

  const { searchParams } = new URL(request.url);
  const parsed = parseBoundsSearchParams(searchParams);

  if (!parsed.ok) {
    return NextResponse.json(
      { error: parsed.error },
      { status: 400, headers: { 'Cache-Control': 'no-store', [REQUEST_ID_HEADER]: requestId } }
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
      { status: 500, headers: { 'Cache-Control': 'no-store', [REQUEST_ID_HEADER]: requestId } }
    );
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
      headers: {
        'Cache-Control': result.configured ? PUBLIC_CACHE_CONTROL : 'no-store',
        [REQUEST_ID_HEADER]: requestId,
      },
    }
  );
}
