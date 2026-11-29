import { NextResponse } from 'next/server';
import { getVenuesInBounds, parseBoundsSearchParams } from '@/lib/data/venues';

export const dynamic = 'force-dynamic';

export async function GET(request: Request): Promise<NextResponse> {
  const { searchParams } = new URL(request.url);
  const parsed = parseBoundsSearchParams(searchParams);

  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }

  const result = await getVenuesInBounds(parsed.data);

  if (result.error) {
    console.error('[api/venues/bounds] RPC error:', result.error);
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
        count: result.venues.length,
      },
    },
    { status: 200 }
  );
}
