import { NextResponse } from 'next/server';
import { parseNearbySearchParams, searchNearbyVenues } from '@/lib/data/venues';
import { checkVenueRateLimit } from '@/lib/venues/rate-limit';

export const dynamic = 'force-dynamic';

const PUBLIC_CACHE_CONTROL = 'public, s-maxage=30, stale-while-revalidate=120';

export async function GET(request: Request): Promise<NextResponse> {
  const rateCheck = checkVenueRateLimit(request, { bucket: 'venues-nearby' });
  if (!rateCheck.allowed) {
    return NextResponse.json(
      { error: 'Rate limit exceeded. Please retry shortly.' },
      {
        status: 429,
        headers: {
          'Retry-After': String(rateCheck.retryAfterSec),
          'Cache-Control': 'no-store',
        },
      }
    );
  }

  const { searchParams } = new URL(request.url);
  const parsed = parseNearbySearchParams(searchParams);

  if (!parsed.ok) {
    return NextResponse.json(
      { error: parsed.error },
      { status: 400, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const result = await searchNearbyVenues(parsed.data);

  if (result.error) {
    console.error('[api/venues/nearby] RPC error:', result.error);
    return NextResponse.json(
      { error: 'Failed to load venues.', venues: [], configured: result.configured },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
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
      headers: {
        'Cache-Control': result.configured ? PUBLIC_CACHE_CONTROL : 'no-store',
      },
    }
  );
}
