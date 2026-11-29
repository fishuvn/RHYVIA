import { NextResponse } from 'next/server';
import { parseNearbySearchParams, searchNearbyVenues } from '@/lib/data/venues';

export const dynamic = 'force-dynamic';

export async function GET(request: Request): Promise<NextResponse> {
  const { searchParams } = new URL(request.url);
  const parsed = parseNearbySearchParams(searchParams);

  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }

  const result = await searchNearbyVenues(parsed.data);

  if (result.error) {
    console.error('[api/venues/nearby] RPC error:', result.error);
    return NextResponse.json(
      { error: 'Failed to load venues.', venues: [], configured: result.configured },
      { status: 500 }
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
      },
    },
    { status: 200 }
  );
}
