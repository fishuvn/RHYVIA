import { NextResponse } from 'next/server';
import { getPublicVenueDetailBySlug, isValidVenueSlug } from '@/lib/data/venue-detail';
import { checkVenueRateLimit } from '@/lib/venues/rate-limit';

export const dynamic = 'force-dynamic';

const PUBLIC_CACHE_CONTROL = 'public, s-maxage=30, stale-while-revalidate=120';

export async function GET(
  request: Request,
  context: { params: Promise<{ slug: string }> }
): Promise<NextResponse> {
  const rateCheck = checkVenueRateLimit(request, { bucket: 'venues-detail' });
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

  const { slug: rawSlug } = await context.params;
  const slug = rawSlug.trim().toLowerCase();

  if (!isValidVenueSlug(slug)) {
    return NextResponse.json(
      { error: 'Invalid venue slug. Expected 1-80 lowercase alphanumeric characters and hyphens.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const result = await getPublicVenueDetailBySlug(slug);

  if (result.status === 'unconfigured') {
    return NextResponse.json(
      { error: 'Venue service is not configured.' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  if (result.status === 'not_found') {
    return NextResponse.json(
      { error: 'Venue not found.' },
      { status: 404, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  if (result.status === 'error') {
    console.error('[api/venues/[slug]] Query error:', result.error);
    return NextResponse.json(
      { error: 'Failed to load venue detail.' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  return NextResponse.json(result.data, {
    status: 200,
    headers: {
      'Cache-Control': PUBLIC_CACHE_CONTROL,
    },
  });
}
