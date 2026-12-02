import { NextResponse } from 'next/server';
import { getSongFacets, parseSongSearchParams, searchSongs } from '@/lib/data/songs';

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const parsed = parseSongSearchParams(searchParams);

    if (!parsed.ok) {
      return NextResponse.json(
        { error: parsed.error },
        { status: 400, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const includeFacetsParam = searchParams.get('includeFacets');
    const includeFacets = includeFacetsParam === '1' || includeFacetsParam === 'true';

    const [result, facets] = await Promise.all([
      searchSongs(parsed.data),
      includeFacets ? getSongFacets(parsed.data.game) : Promise.resolve(null),
    ]);

    if (result.error) {
      return NextResponse.json(
        { error: result.error },
        { status: 503, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    return NextResponse.json(facets ? { ...result, facets } : result, {
      status: 200,
      headers: {
        'Cache-Control': 'public, max-age=15, stale-while-revalidate=60',
      },
    });
  } catch {
    return NextResponse.json(
      { error: 'Song catalog service unavailable.' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}
