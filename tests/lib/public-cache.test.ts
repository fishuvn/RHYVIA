// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mockUpdateTag = vi.fn();
const mockRevalidateTag = vi.fn();
const mockRevalidatePath = vi.fn();
const mockUnstableCache = vi.fn();
const mockIsSupabaseConfigured = vi.fn<() => boolean>();
const mockCreatePublicSupabaseClient = vi.fn();
const mockCreateServerSupabaseClient = vi.fn();
const mockGetCurrentUserWithProfile = vi.fn();
const mockCreateSsrServerClient = vi.fn();

vi.mock('next/cache', () => ({
  updateTag: (...args: unknown[]) => mockUpdateTag(...args),
  revalidateTag: (...args: unknown[]) => mockRevalidateTag(...args),
  revalidatePath: (...args: unknown[]) => mockRevalidatePath(...args),
  unstable_cache: (...args: unknown[]) => mockUnstableCache(...args),
}));

vi.mock('@/lib/env', () => ({
  isSupabaseConfigured: () => mockIsSupabaseConfigured(),
  getPublicEnv: () => ({
    supabaseUrl: 'https://example.supabase.co',
    supabaseAnonKey: 'anon-key',
    mapStyleUrl: 'https://tiles.openfreemap.org/styles/liberty',
    customMapStyleUrl: null,
    siteUrl: 'https://rhyvia.app',
    supportUrl: null,
    supportEmail: null,
  }),
}));

vi.mock('@/lib/supabase/public', () => ({
  createPublicSupabaseClient: () => mockCreatePublicSupabaseClient(),
}));

vi.mock('@/lib/supabase/server', () => ({
  createServerSupabaseClient: () => mockCreateServerSupabaseClient(),
  getCurrentUserWithProfile: () => mockGetCurrentUserWithProfile(),
}));

vi.mock('@supabase/ssr', () => ({
  createServerClient: (...args: unknown[]) => mockCreateSsrServerClient(...args),
}));

vi.mock('@/lib/security/turnstile', () => ({
  extractTrustedClientIp: () => '203.0.113.10',
  verifyTurnstileToken: async () => ({ ok: true, hostname: 'rhyvia.app', action: 'problem_report' }),
}));

vi.mock('next/headers', () => ({
  headers: async () => new Headers(),
}));

import {
  CACHE_TAGS,
  cachedPublic,
  forumThreadTag,
  invalidatePublicTags,
  invalidatePublicTagsInRouteHandler,
  venueTag,
} from '@/lib/cache/public-cache';
import {
  getCachedMaintenanceState,
  MAINTENANCE_CACHE_TTL_MS,
  resetMaintenanceStateCacheForTests,
} from '@/lib/maintenance/server';
import { updateSessionAndGuard } from '@/lib/supabase/middleware';
import { PRIVATE_NO_STORE_CACHE_CONTROL } from '@/lib/security/cache';
import { resetVenueRateLimitStore } from '@/lib/venues/rate-limit';
import { GET as getSongs } from '@/app/api/songs/route';
import { GET as getBounds } from '@/app/api/venues/bounds/route';
import { GET as getVenueBySlug } from '@/app/api/venues/[slug]/route';
import { getForumCategories, getForumThreadDetail, listForumThreads } from '@/lib/data/forum';
import { getCachedPublicVenueDetail, getPublicVenueDetailBySlug } from '@/lib/data/venue-detail';
import { getHomeDiscoveryData } from '@/lib/data/home';
import { getActiveSongGames, getSongFacets, searchSongs } from '@/lib/data/songs';
import { getActiveGames } from '@/lib/data/venues';
import { createForumThreadAction } from '@/actions/forum';
import { submitProblemReportAction } from '@/actions/reports';
import {
  bulkImportSongsAction,
  resolveContentFlagAction,
  upsertGameAction,
  upsertSongAction,
} from '@/actions/moderation';

const THREAD_UUID = '11111111-1111-4111-8111-111111111111';
const CATEGORY_UUID = '22222222-2222-4222-8222-222222222222';
const VENUE_UUID = '33333333-3333-4333-8333-333333333333';
const USER_UUID = '44444444-4444-4444-8444-444444444444';
const MOD_UUID = '55555555-5555-4555-8555-555555555555';
const POST_UUID = '66666666-6666-4666-8666-666666666666';

function makePublicAppConfigClient(
  result:
    | { data: { maintenance_active: boolean; maintenance_message: string | null } | null; error: unknown }
    | { throwError: Error }
) {
  const maybeSingle = vi.fn(async () => {
    if ('throwError' in result) {
      throw result.throwError;
    }
    return result;
  });
  return {
    maybeSingle,
    client: {
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle,
          }),
        }),
      }),
    },
  };
}

describe('lib/cache/public-cache helpers', () => {
  const originalVitest = process.env.VITEST;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.VITEST = originalVitest;
  });

  afterEach(() => {
    if (originalVitest !== undefined) process.env.VITEST = originalVitest;
    else delete process.env.VITEST;
  });

  it('produces canonical normalized tags and deduplicates invalidatePublicTags calls', () => {
    expect(venueTag('  Round1-Shibuya ')).toBe('venue:round1-shibuya');
    expect(forumThreadTag(THREAD_UUID)).toBe(`forum-thread:${THREAD_UUID}`);

    invalidatePublicTags([CACHE_TAGS.HOME, 'home', '', '  ', venueTag('GiGO-Ikebukuro')]);
    expect(mockUpdateTag).toHaveBeenCalledTimes(2);
    expect(mockUpdateTag).toHaveBeenNthCalledWith(1, 'home');
    expect(mockUpdateTag).toHaveBeenNthCalledWith(2, 'venue:gigo-ikebukuro');
  });

  it('falls back directly to fn when VITEST=true or when unstable_cache throws incrementalCache missing (E469)', async () => {
    const fn = vi.fn(async (x: number) => x * 2);
    const wrapped = cachedPublic(fn, ['test:double'], {
      revalidate: 60,
      tags: [CACHE_TAGS.HOME],
    });

    // Under VITEST=true, bypasses unstable_cache directly
    await expect(wrapped(21)).resolves.toBe(42);
    expect(mockUnstableCache).not.toHaveBeenCalled();

    // Outside VITEST, falls back cleanly when incrementalCache missing (E469) is thrown
    delete process.env.VITEST;
    mockUnstableCache.mockImplementationOnce(() => async () => {
      throw new Error('Invariant: incrementalCache missing in test context (E469)');
    });
    const wrappedNonVitest = cachedPublic(fn, ['test:double-fallback'], {
      revalidate: 60,
      tags: [CACHE_TAGS.HOME],
    });
    await expect(wrappedNonVitest(10)).resolves.toBe(20);
    expect(mockUnstableCache).toHaveBeenCalledTimes(1);
  });

  it('falls back to revalidateTag(tag, { expire: 0 }) on Next.js E872 Server-Action-only errors and supports invalidatePublicTagsInRouteHandler', () => {
    const e872Error = Object.assign(
      new Error('updateTag can only be called from within a Server Action'),
      { __NEXT_ERROR_CODE: 'E872' }
    );
    mockUpdateTag.mockImplementation(() => {
      throw e872Error;
    });

    invalidatePublicTags([CACHE_TAGS.VENUES, 'venues', CACHE_TAGS.HOME]);
    expect(mockUpdateTag).toHaveBeenCalledTimes(2);
    expect(mockRevalidateTag).toHaveBeenCalledTimes(2);
    expect(mockRevalidateTag).toHaveBeenNthCalledWith(1, 'venues', { expire: 0 });
    expect(mockRevalidateTag).toHaveBeenNthCalledWith(2, 'home', { expire: 0 });

    vi.clearAllMocks();
    invalidatePublicTagsInRouteHandler([CACHE_TAGS.VENUES, ' ', CACHE_TAGS.VENUES, venueTag('GiGO')]);
    expect(mockUpdateTag).not.toHaveBeenCalled();
    expect(mockRevalidateTag).toHaveBeenCalledTimes(2);
    expect(mockRevalidateTag).toHaveBeenNthCalledWith(1, 'venues', { expire: 0 });
    expect(mockRevalidateTag).toHaveBeenNthCalledWith(2, 'venue:gigo', { expire: 0 });
  });
});

describe('Public API cache cardinality & auth cookie isolation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetVenueRateLimitStore();
    mockIsSupabaseConfigured.mockReturnValue(true);
  });

  it('enforces Cache-Control on /api/songs: no-store for free-text q, public for catalog filters, private no-store + Vary: Cookie for auth cookies', async () => {
    mockCreatePublicSupabaseClient.mockReturnValue({
      rpc: vi.fn().mockResolvedValue({ data: [], error: null }),
    });

    const freeTextRes = await getSongs(
      new Request('https://rhyvia.app/api/songs?q=freedom', {
        headers: { 'cf-connecting-ip': '198.51.100.11' },
      })
    );
    expect(freeTextRes.status).toBe(200);
    expect(freeTextRes.headers.get('Cache-Control')).toBe('no-store');

    const catalogRes = await getSongs(
      new Request('https://rhyvia.app/api/songs?game=maimai-dx', {
        headers: { 'cf-connecting-ip': '198.51.100.12' },
      })
    );
    expect(catalogRes.status).toBe(200);
    expect(catalogRes.headers.get('Cache-Control')).toBe(
      'public, max-age=15, s-maxage=60, stale-while-revalidate=120'
    );
    expect(catalogRes.headers.get('Vary')).toBeNull();

    const authedRes = await getSongs(
      new Request('https://rhyvia.app/api/songs?game=maimai-dx', {
        headers: {
          'cf-connecting-ip': '198.51.100.13',
          cookie: 'theme=dark; sb-prod-auth-token=secret-session',
        },
      })
    );
    expect(authedRes.status).toBe(200);
    expect(authedRes.headers.get('Cache-Control')).toBe(PRIVATE_NO_STORE_CACHE_CONTROL);
    expect(authedRes.headers.get('Vary')).toContain('Cookie');

    // Arbitrary genre, version, non-allowlisted difficulty, unknown valid-format game slug,
    // unknown query params, duplicate keys, non-canonical includeFacets, high-precision floats,
    // leading zeros, whitespace/case padding, deep page > 20, non-24 limit -> no-store
    for (const [idx, url] of [
      'https://rhyvia.app/api/songs?genre=ANIME',
      'https://rhyvia.app/api/songs?version=PRiSM',
      'https://rhyvia.app/api/songs?difficulty=CUSTOM_NONSTANDARD',
      'https://rhyvia.app/api/songs?game=invented-rhythm-game',
      'https://rhyvia.app/api/songs?game=maimai-dx&cb=cachebust123',
      'https://rhyvia.app/api/songs?foo=bar',
      'https://rhyvia.app/api/songs?game=maimai-dx&game=chunithm',
      'https://rhyvia.app/api/songs?game=maimai-dx&includeFacets=random-bust',
      'https://rhyvia.app/api/songs?minLevel=12.1000001',
      'https://rhyvia.app/api/songs?maxLevel=1.4e1',
      'https://rhyvia.app/api/songs?minLevel=00012',
      'https://rhyvia.app/api/songs?page=00001',
      'https://rhyvia.app/api/songs?limit=00024',
      'https://rhyvia.app/api/songs?game=%20%20%20',
      'https://rhyvia.app/api/songs?game=%20maimai-dx',
      'https://rhyvia.app/api/songs?difficulty=%20MASTER',
      'https://rhyvia.app/api/songs?sort=%20title_asc',
      'https://rhyvia.app/api/songs?page=21',
      'https://rhyvia.app/api/songs?limit=12',
    ].entries()) {
      const res = await getSongs(
        new Request(url, {
          headers: { 'cf-connecting-ip': `198.51.100.${50 + idx}` },
        })
      );
      expect(res.status, url).toBe(200);
      expect(res.headers.get('Cache-Control'), url).toBe('no-store');
    }

    // Standard catalog browse (allowlisted difficulty, page 20, default limit 24) stays publicly cacheable
    const standardBrowseRes = await getSongs(
      new Request(
        'https://rhyvia.app/api/songs?game=maimai-dx&difficulty=MASTER&sort=level_desc&page=20',
        { headers: { 'cf-connecting-ip': '198.51.100.59' } }
      )
    );
    expect(standardBrowseRes.status).toBe(200);
    expect(standardBrowseRes.headers.get('Cache-Control')).toBe(
      'public, max-age=15, s-maxage=60, stale-while-revalidate=120'
    );

    // Unconfigured response must NOT be publicly cached
    mockIsSupabaseConfigured.mockReturnValue(false);
    const unconfiguredRes = await getSongs(
      new Request('https://rhyvia.app/api/songs?game=maimai-dx', {
        headers: { 'cf-connecting-ip': '198.51.100.60' },
      })
    );
    expect(unconfiguredRes.status).toBe(200);
    expect(unconfiguredRes.headers.get('Cache-Control')).toBe('no-store');
    mockIsSupabaseConfigured.mockReturnValue(true);

    // Authenticated error response -> private no-store + Vary: Cookie
    const authedBadRes = await getSongs(
      new Request('https://rhyvia.app/api/songs?sort=invalid', {
        headers: {
          'cf-connecting-ip': '198.51.100.61',
          cookie: 'sb-prod-auth-token=secret-session',
        },
      })
    );
    expect(authedBadRes.status).toBe(400);
    expect(authedBadRes.headers.get('Cache-Control')).toBe(PRIVATE_NO_STORE_CACHE_CONTROL);
    expect(authedBadRes.headers.get('Vary')).toContain('Cookie');
  });

  it('enforces Cache-Control cardinality guards on /api/venues/bounds', async () => {
    mockCreatePublicSupabaseClient.mockReturnValue({
      rpc: vi.fn().mockResolvedValue({ data: [], error: null }),
    });

    // Normalized 2-decimal unauth bbox -> public cache
    const normalizedRes = await getBounds(
      new Request(
        'https://rhyvia.app/api/venues/bounds?minLat=35.12&minLng=139.65&maxLat=35.89&maxLng=140.10',
        { headers: { 'cf-connecting-ip': '198.51.100.21' } }
      )
    );
    expect(normalizedRes.status).toBe(200);
    expect(normalizedRes.headers.get('Cache-Control')).toBe(
      'public, s-maxage=30, stale-while-revalidate=120'
    );

    // High-precision float bbox -> private no-store
    const highPrecisionRes = await getBounds(
      new Request(
        'https://rhyvia.app/api/venues/bounds?minLat=35.123456&minLng=139.65&maxLat=35.89&maxLng=140.10',
        { headers: { 'cf-connecting-ip': '198.51.100.22' } }
      )
    );
    expect(highPrecisionRes.status).toBe(200);
    expect(highPrecisionRes.headers.get('Cache-Control')).toBe(PRIVATE_NO_STORE_CACHE_CONTROL);

    // Free-text q -> private no-store
    const queryRes = await getBounds(
      new Request(
        'https://rhyvia.app/api/venues/bounds?minLat=35.12&minLng=139.65&maxLat=35.89&maxLng=140.10&q=shibuya',
        { headers: { 'cf-connecting-ip': '198.51.100.23' } }
      )
    );
    expect(queryRes.status).toBe(200);
    expect(queryRes.headers.get('Cache-Control')).toBe(PRIVATE_NO_STORE_CACHE_CONTROL);

    // Normalized 2-decimal unauth bbox with canonical games -> public cache
    const canonicalGamesRes = await getBounds(
      new Request(
        'https://rhyvia.app/api/venues/bounds?minLat=35.12&minLng=139.65&maxLat=35.89&maxLng=140.10&games=maimai-dx,chunithm',
        { headers: { 'cf-connecting-ip': '198.51.100.25' } }
      )
    );
    expect(canonicalGamesRes.status).toBe(200);
    expect(canonicalGamesRes.headers.get('Cache-Control')).toBe(
      'public, s-maxage=30, stale-while-revalidate=120'
    );

    // Unknown query params, duplicate params (including games), empty/padded/duplicate/unknown games,
    // and non-canonical values on verifiedOnly/workingOnly/minCabinets/limit/status -> private no-store
    for (const [idx, url] of [
      'https://rhyvia.app/api/venues/bounds?minLat=35.12&minLng=139.65&maxLat=35.89&maxLng=140.10&cb=999',
      'https://rhyvia.app/api/venues/bounds?minLat=35.12&minLat=35.13&minLng=139.65&maxLat=35.89&maxLng=140.10',
      'https://rhyvia.app/api/venues/bounds?minLat=35.12&minLng=139.65&maxLat=35.89&maxLng=140.10&games=invented-rhythm-game',
      'https://rhyvia.app/api/venues/bounds?minLat=35.12&minLng=139.65&maxLat=35.89&maxLng=140.10&games=maimai-dx,invented-game',
      'https://rhyvia.app/api/venues/bounds?minLat=35.12&minLng=139.65&maxLat=35.89&maxLng=140.10&games=maimai-dx,BAD!!',
      'https://rhyvia.app/api/venues/bounds?minLat=35.12&minLng=139.65&maxLat=35.89&maxLng=140.10&games=maimai-dx&games=chunithm',
      'https://rhyvia.app/api/venues/bounds?minLat=35.12&minLng=139.65&maxLat=35.89&maxLng=140.10&games=',
      'https://rhyvia.app/api/venues/bounds?minLat=35.12&minLng=139.65&maxLat=35.89&maxLng=140.10&games=maimai-dx,,,',
      'https://rhyvia.app/api/venues/bounds?minLat=35.12&minLng=139.65&maxLat=35.89&maxLng=140.10&games=maimai-dx,maimai-dx',
      'https://rhyvia.app/api/venues/bounds?minLat=35.12&minLng=139.65&maxLat=35.89&maxLng=140.10&games=%20maimai-dx',
      'https://rhyvia.app/api/venues/bounds?minLat=35.12&minLng=139.65&maxLat=35.89&maxLng=140.10&verifiedOnly=cachebust123',
      'https://rhyvia.app/api/venues/bounds?minLat=35.12&minLng=139.65&maxLat=35.89&maxLng=140.10&minCabinets=1.23456',
      'https://rhyvia.app/api/venues/bounds?minLat=35.12&minLng=139.65&maxLat=35.89&maxLng=140.10&limit=999999',
      'https://rhyvia.app/api/venues/bounds?minLat=35.12&minLng=139.65&maxLat=35.89&maxLng=140.10&status=%20ACTIVE%20',
    ].entries()) {
      const res = await getBounds(
        new Request(url, {
          headers: { 'cf-connecting-ip': `198.51.100.${70 + idx}` },
        })
      );
      expect(res.status, url).toBe(200);
      expect(res.headers.get('Cache-Control'), url).toBe(PRIVATE_NO_STORE_CACHE_CONTROL);
    }

    // Authenticated cookie -> private no-store + Vary: Cookie
    const authRes = await getBounds(
      new Request(
        'https://rhyvia.app/api/venues/bounds?minLat=35.12&minLng=139.65&maxLat=35.89&maxLng=140.10',
        {
          headers: {
            'cf-connecting-ip': '198.51.100.24',
            cookie: 'sb-rhyvia-auth-token.0=chunk0',
          },
        }
      )
    );
    expect(authRes.status).toBe(200);
    expect(authRes.headers.get('Cache-Control')).toBe(PRIVATE_NO_STORE_CACHE_CONTROL);
    expect(authRes.headers.get('Vary')).toContain('Cookie');
  });

  it('serves /api/venues/[slug] via cookie-less client and sets private no-store + Vary: Cookie when auth cookie is present', async () => {
    mockCreatePublicSupabaseClient.mockReturnValue({
      rpc: vi.fn().mockResolvedValue({ data: [], error: null }),
      from: (table: string) => {
        if (table === 'venues') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    id: VENUE_UUID,
                    slug: 'round1-shibuya',
                    name: 'Round1 Shibuya',
                    address: '1-12-10 Udagawacho',
                    city: 'Tokyo',
                    region: 'Tokyo',
                    country_code: 'JP',
                    lat: 35.6619,
                    lng: 139.6987,
                    hours_text: null,
                    website_url: null,
                    notes: null,
                    status: 'active',
                    is_verified: true,
                    verified_at: null,
                    updated_at: '2026-12-01T00:00:00Z',
                  },
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === 'venue_cabinets') {
          return {
            select: () => ({
              eq: () => ({
                order: async () => ({ data: [], error: null }),
              }),
            }),
          };
        }
        if (table === 'venue_photos') {
          return {
            select: () => ({
              eq: () => ({
                order: () => ({
                  order: () => ({
                    limit: async () => ({ data: [], error: null }),
                  }),
                }),
              }),
            }),
          };
        }
        throw new Error(`Unexpected table ${table}`);
      },
    });

    const anonRes = await getVenueBySlug(
      new Request('https://rhyvia.app/api/venues/round1-shibuya', {
        headers: { 'cf-connecting-ip': '198.51.100.31' },
      }),
      { params: Promise.resolve({ slug: 'round1-shibuya' }) }
    );
    expect(anonRes.status).toBe(200);
    expect(anonRes.headers.get('Cache-Control')).toBe(
      'public, s-maxage=30, stale-while-revalidate=120'
    );
    expect(mockCreateServerSupabaseClient).not.toHaveBeenCalled();

    const authedRes = await getVenueBySlug(
      new Request('https://rhyvia.app/api/venues/round1-shibuya', {
        headers: {
          'cf-connecting-ip': '198.51.100.32',
          cookie: 'sb-rhyvia-auth-token=jwt',
        },
      }),
      { params: Promise.resolve({ slug: 'round1-shibuya' }) }
    );
    expect(authedRes.status).toBe(200);
    expect(authedRes.headers.get('Cache-Control')).toBe(PRIVATE_NO_STORE_CACHE_CONTROL);
    expect(authedRes.headers.get('Vary')).toContain('Cookie');

    // Query-string cache-busters (including empty-segment ?&&&) & non-canonical slug casing/padding -> no-store
    for (const [idx, [reqUrl, rawSlug]] of (
      [
        ['https://rhyvia.app/api/venues/round1-shibuya?cb=random123', 'round1-shibuya'],
        ['https://rhyvia.app/api/venues/round1-shibuya?&&&', 'round1-shibuya'],
        ['https://rhyvia.app/api/venues/ROUND1-SHIBUYA', 'ROUND1-SHIBUYA'],
        ['https://rhyvia.app/api/venues/%20round1-shibuya%20', ' round1-shibuya '],
      ] as const
    ).entries()) {
      const res = await getVenueBySlug(
        new Request(reqUrl, {
          headers: { 'cf-connecting-ip': `198.51.100.${33 + idx}` },
        }),
        { params: Promise.resolve({ slug: rawSlug }) }
      );
      expect(res.status, reqUrl).toBe(200);
      expect(res.headers.get('Cache-Control'), reqUrl).toBe('no-store');
    }

    // Unexpected thrown exception in /api/venues/[slug] returns 500 with private no-store + Vary: Cookie when authed
    mockCreatePublicSupabaseClient.mockImplementationOnce(() => {
      throw new Error('boom');
    });
    const thrownAuthedRes = await getVenueBySlug(
      new Request('https://rhyvia.app/api/venues/round1-shibuya', {
        headers: {
          'cf-connecting-ip': '198.51.100.39',
          cookie: 'sb-rhyvia-auth-token=jwt',
        },
      }),
      { params: Promise.resolve({ slug: 'round1-shibuya' }) }
    );
    expect(thrownAuthedRes.status).toBe(500);
    expect(thrownAuthedRes.headers.get('Cache-Control')).toBe(PRIVATE_NO_STORE_CACHE_CONTROL);
    expect(thrownAuthedRes.headers.get('Vary')).toContain('Cookie');
    expect(thrownAuthedRes.headers.get('X-Request-Id')).toBeTruthy();
    await expect(thrownAuthedRes.json()).resolves.toEqual({ error: 'Failed to load venue detail.' });

    // Unexpected thrown exception in /api/venues/[slug] when unauthenticated returns 500 with no-store (never public cached, no raw error leak)
    mockCreatePublicSupabaseClient.mockImplementationOnce(() => {
      throw new Error('unexpected-internal-failure');
    });
    const thrownAnonRes = await getVenueBySlug(
      new Request('https://rhyvia.app/api/venues/round1-shibuya', {
        headers: {
          'cf-connecting-ip': '198.51.100.40',
        },
      }),
      { params: Promise.resolve({ slug: 'round1-shibuya' }) }
    );
    expect(thrownAnonRes.status).toBe(500);
    expect(thrownAnonRes.headers.get('Cache-Control')).toBe('no-store');
    expect(thrownAnonRes.headers.get('Vary')).toBeNull();
    expect(thrownAnonRes.headers.get('X-Request-Id')).toBeTruthy();
    await expect(thrownAnonRes.json()).resolves.toEqual({ error: 'Failed to load venue detail.' });
  });
});

describe('Middleware anonymous fast-path & cached maintenance state', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockIsSupabaseConfigured.mockReturnValue(true);
    resetMaintenanceStateCacheForTests();
  });

  afterEach(() => {
    resetMaintenanceStateCacheForTests();
  });

  it('skips SSR client creation and auth.getUser() completely when request has no Supabase auth cookie', async () => {
    const pub = makePublicAppConfigClient({
      data: { maintenance_active: false, maintenance_message: null },
      error: null,
    });
    mockCreatePublicSupabaseClient.mockReturnValue(pub.client);

    const res = await updateSessionAndGuard(
      new NextRequest('https://rhyvia.app/map', {
        headers: { cookie: 'theme=dark' },
      })
    );

    expect(res.status).toBe(200);
    expect(mockCreateSsrServerClient).not.toHaveBeenCalled();
    expect(pub.maybeSingle).toHaveBeenCalledTimes(1);
    expect(res.headers.get('Cache-Control')).toBeNull();
  });

  it('runs full server-authoritative auth.getUser() + profiles ban/role verification when Supabase auth cookie is present', async () => {
    const pub = makePublicAppConfigClient({
      data: { maintenance_active: false, maintenance_message: null },
      error: null,
    });
    mockCreatePublicSupabaseClient.mockReturnValue(pub.client);

    const getUserSpy = vi.fn().mockResolvedValue({ data: { user: { id: MOD_UUID } } });
    const profileMaybeSingle = vi.fn().mockResolvedValue({
      data: { role: 'moderator', is_banned: false },
      error: null,
    });

    mockCreateSsrServerClient.mockReturnValue({
      auth: { getUser: getUserSpy },
      from: (table: string) => {
        expect(table).toBe('profiles');
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: profileMaybeSingle,
            }),
          }),
        };
      },
    });

    const res = await updateSessionAndGuard(
      new NextRequest('https://rhyvia.app/mod', {
        headers: { cookie: 'sb-rhyvia-auth-token=valid-session' },
      })
    );

    expect(res.status).toBe(200);
    expect(mockCreateSsrServerClient).toHaveBeenCalledTimes(1);
    expect(getUserSpy).toHaveBeenCalledTimes(1);
    expect(profileMaybeSingle).toHaveBeenCalledTimes(1);
    expect(res.headers.get('Cache-Control')).toBe(PRIVATE_NO_STORE_CACHE_CONTROL);
    expect(res.headers.get('Vary')).toContain('Cookie');
  });

  it('caches successful maintenance reads for 5s, bypasses on /maintenance, /api/v1/health, and /api/v1/meta, and never caches error fallbacks', async () => {
    resetMaintenanceStateCacheForTests({ enableCache: true });

    let nowMs = 1_000_000;
    const now = () => nowMs;

    // 1. Error fallback must NOT be cached
    const errClient = makePublicAppConfigClient({
      data: null,
      error: { message: 'transient timeout' },
    });
    mockCreatePublicSupabaseClient.mockReturnValueOnce(errClient.client);
    await expect(getCachedMaintenanceState({ now })).resolves.toEqual({
      active: false,
      message: null,
    });
    expect(errClient.maybeSingle).toHaveBeenCalledTimes(1);

    // Immediate subsequent call recovers immediately because error wasn't cached
    const okClient = makePublicAppConfigClient({
      data: { maintenance_active: true, maintenance_message: 'Upgrading DB' },
      error: null,
    });
    mockCreatePublicSupabaseClient.mockReturnValue(okClient.client);

    await expect(getCachedMaintenanceState({ now })).resolves.toEqual({
      active: true,
      message: 'Upgrading DB',
    });
    expect(okClient.maybeSingle).toHaveBeenCalledTimes(1);

    // Within 5s TTL -> cache hit (no new DB query)
    nowMs += MAINTENANCE_CACHE_TTL_MS - 1;
    await expect(getCachedMaintenanceState({ now })).resolves.toEqual({
      active: true,
      message: 'Upgrading DB',
    });
    expect(okClient.maybeSingle).toHaveBeenCalledTimes(1);

    // Bypass cache explicitly (as middleware does for /maintenance, /api/v1/health, /api/v1/meta)
    await expect(getCachedMaintenanceState({ bypassCache: true, now })).resolves.toEqual({
      active: true,
      message: 'Upgrading DB',
    });
    expect(okClient.maybeSingle).toHaveBeenCalledTimes(2);

    // Verify middleware bypasses maintenance cache on /maintenance, /api/v1/health, and /api/v1/meta
    for (const bypassUrl of [
      'https://rhyvia.app/maintenance',
      'https://rhyvia.app/api/v1/health',
      'https://rhyvia.app/api/v1/meta',
    ]) {
      const beforeCalls = okClient.maybeSingle.mock.calls.length;
      await updateSessionAndGuard(new NextRequest(bypassUrl));
      expect(
        okClient.maybeSingle.mock.calls.length,
        `${bypassUrl} must bypass maintenance cache`
      ).toBe(beforeCalls + 1);
    }

    // After TTL expires -> refreshes from DB
    nowMs += 2;
    await expect(getCachedMaintenanceState({ now })).resolves.toEqual({
      active: true,
      message: 'Upgrading DB',
    });
    expect(okClient.maybeSingle).toHaveBeenCalledTimes(6);
  });
});

describe('Failed mutations never invalidate public cache tags', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('never calls updateTag on auth denial, validation failure, or DB error, and calls updateTag only on success', async () => {
    // 1. Auth denial (unauthenticated)
    mockGetCurrentUserWithProfile.mockResolvedValue({ profile: null });
    const unauthRes = await createForumThreadAction({
      categoryId: CATEGORY_UUID,
      title: 'Valid Thread Title',
      body: 'This is a valid discussion body.',
    });
    expect(unauthRes.ok).toBe(false);
    expect(mockUpdateTag).not.toHaveBeenCalled();

    // 2. Validation error (short title)
    mockGetCurrentUserWithProfile.mockResolvedValue({
      profile: { id: USER_UUID, role: 'user', is_banned: false },
    });
    const invalidRes = await createForumThreadAction({
      categoryId: CATEGORY_UUID,
      title: 'ab',
      body: 'short',
    });
    expect(invalidRes.ok).toBe(false);
    expect(mockUpdateTag).not.toHaveBeenCalled();

    // 3. DB error during insert
    mockCreateServerSupabaseClient.mockResolvedValue({
      from: (table: string) => {
        if (table === 'forum_categories') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: { id: CATEGORY_UUID }, error: null }),
              }),
            }),
          };
        }
        return {
          insert: () => ({
            select: () => ({
              single: async () => ({ data: null, error: { code: '50000', message: 'db error' } }),
            }),
          }),
        };
      },
    });
    const dbErrRes = await createForumThreadAction({
      categoryId: CATEGORY_UUID,
      title: 'Valid Thread Title',
      body: 'This is a valid discussion body.',
    });
    expect(dbErrRes.ok).toBe(false);
    expect(mockUpdateTag).not.toHaveBeenCalled();

    // 4. DB error on submitProblemReportAction -> no updateTag
    mockCreateServerSupabaseClient.mockResolvedValue({
      from: () => ({
        insert: () => ({
          select: () => ({
            single: async () => ({ data: null, error: { message: 'insert failed' } }),
          }),
        }),
      }),
    });
    const reportErr = await submitProblemReportAction({
      venueId: VENUE_UUID,
      venueSlug: 'round1-shibuya',
      category: 'hardware_issue',
      severity: 'medium',
      title: 'Sticking button',
      description: 'Button 4 sticks on P1 side.',
    });
    expect(reportErr.ok).toBe(false);
    expect(mockUpdateTag).not.toHaveBeenCalled();

    // 5. Non-admin denied on upsertGameAction & non-mod denied on upsertSongAction -> no updateTag
    const modDeniedGame = await upsertGameAction({
      slug: 'maimai-dx',
      name: 'maimai DX',
      shortName: 'maimai',
      publisher: 'SEGA',
      isActive: true,
      sortOrder: 1,
    });
    expect(modDeniedGame.ok).toBe(false);
    const modDeniedSong = await upsertSongAction({});
    expect(modDeniedSong.ok).toBe(false);
    expect(mockUpdateTag).not.toHaveBeenCalled();

    // 6. Successful mutation DOES call updateTag with expected tags
    mockCreateServerSupabaseClient.mockResolvedValue({
      from: (table: string) => {
        if (table === 'forum_categories') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: { id: CATEGORY_UUID }, error: null }),
              }),
            }),
          };
        }
        return {
          insert: () => ({
            select: () => ({
              single: async () => ({ data: { id: THREAD_UUID }, error: null }),
            }),
          }),
        };
      },
    });
    const okRes = await createForumThreadAction({
      categoryId: CATEGORY_UUID,
      venueId: VENUE_UUID,
      title: 'Shibuya maimai meetup',
      body: 'Meeting up at 3F rhythm aisle this Saturday.',
    });
    expect(okRes).toEqual({ ok: true, data: { id: THREAD_UUID } });
    expect(mockUpdateTag).toHaveBeenCalledWith(CACHE_TAGS.FORUM_THREADS);
    expect(mockUpdateTag).toHaveBeenCalledWith(CACHE_TAGS.HOME);
    expect(mockUpdateTag).toHaveBeenCalledWith(CACHE_TAGS.VENUES);
    expect(mockRevalidatePath).toHaveBeenCalledWith('/');
  });
});

describe('Forum public vs. moderator data separation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockIsSupabaseConfigured.mockReturnValue(true);
  });

  function makeForumListSupabaseMock(trackEq: Array<[string, unknown]>) {
    const queryBuilder = {
      eq(col: string, val: unknown) {
        trackEq.push([col, val]);
        return queryBuilder;
      },
      ilike() {
        return queryBuilder;
      },
      order() {
        return queryBuilder;
      },
      range: async () => ({ data: [], count: 0, error: null }),
    };

    return {
      from: () => ({
        select: () => queryBuilder,
      }),
      rpc: async () => ({ data: [], error: null }),
    };
  }

  it('uses cookie-less public client with explicit is_hidden=false for non-mod listForumThreads and bypasses via cookie-authed client for moderators and free-text search', async () => {
    const publicEqs: Array<[string, unknown]> = [];
    const serverEqs: Array<[string, unknown]> = [];

    mockCreatePublicSupabaseClient.mockReturnValue(makeForumListSupabaseMock(publicEqs));
    mockCreateServerSupabaseClient.mockResolvedValue(makeForumListSupabaseMock(serverEqs));

    // Anonymous / non-mod listing without search query -> public cookie-less client with is_hidden=false
    await listForumThreads({ page: 1, limit: 20 });
    expect(mockCreatePublicSupabaseClient).toHaveBeenCalledTimes(1);
    expect(mockCreateServerSupabaseClient).not.toHaveBeenCalled();
    expect(publicEqs).toContainEqual(['is_hidden', false]);

    vi.clearAllMocks();
    publicEqs.length = 0;
    serverEqs.length = 0;

    // Moderator listing -> bypasses public cache, uses cookie-authed server client without is_hidden=false filter
    await listForumThreads({ page: 1, limit: 20, isModOrAdmin: true, viewerRole: 'moderator' });
    expect(mockCreateServerSupabaseClient).toHaveBeenCalledTimes(1);
    expect(mockCreatePublicSupabaseClient).not.toHaveBeenCalled();
    expect(serverEqs).not.toContainEqual(['is_hidden', false]);

    vi.clearAllMocks();
    publicEqs.length = 0;
    serverEqs.length = 0;

    // Non-mod with free-text search query -> bypasses public cache, uses server client
    await listForumThreads({ page: 1, limit: 20, q: 'shibuya' });
    expect(mockCreateServerSupabaseClient).toHaveBeenCalledTimes(1);
    expect(mockCreatePublicSupabaseClient).not.toHaveBeenCalled();
  });

  it('uses cookie-less public client for anonymous/non-mod getForumThreadDetail (plus viewer vote overlay) and cookie-authed bypass for moderators', async () => {
    const publicEqs: Array<[string, unknown]> = [];
    const serverEqs: Array<[string, unknown]> = [];

    const makeThreadDetailClient = (eqLog: Array<[string, unknown]>, includeHidden: boolean) => ({
      rpc: async () => ({
        data: [{ id: USER_UUID, username: 'arcade_fan', display_name: 'Arcade Fan' }],
        error: null,
      }),
      from: (table: string) => {
        if (table === 'forum_threads') {
          const chain = {
            eq(col: string, val: unknown) {
              eqLog.push([`thread:${col}`, val]);
              return chain;
            },
            maybeSingle: async () => ({
              data: {
                id: THREAD_UUID,
                author_id: USER_UUID,
                title: 'Cabinet thread',
                body: 'Details here',
                is_pinned: false,
                is_locked: false,
                is_hidden: includeHidden,
                reply_count: 1,
                last_activity_at: '2026-12-01T00:00:00Z',
                created_at: '2026-12-01T00:00:00Z',
                updated_at: '2026-12-01T00:00:00Z',
                forum_categories: { id: CATEGORY_UUID, slug: 'general', name: 'General' },
                venues: null,
                games: null,
              },
              error: null,
            }),
          };
          return { select: () => chain };
        }
        if (table === 'forum_posts') {
          const chain = {
            eq(col: string, val: unknown) {
              eqLog.push([`post:${col}`, val]);
              return chain;
            },
            order: async () => ({
              data: [
                {
                  id: POST_UUID,
                  thread_id: THREAD_UUID,
                  parent_id: null,
                  author_id: USER_UUID,
                  body: 'First reply',
                  is_hidden: includeHidden,
                  created_at: '2026-12-01T01:00:00Z',
                  updated_at: '2026-12-01T01:00:00Z',
                },
              ],
              error: null,
            }),
          };
          return { select: () => chain };
        }
        if (table === 'forum_votes') {
          const chain = {
            eq() {
              return chain;
            },
            in() {
              return chain;
            },
            maybeSingle: async () => ({ data: { user_id: USER_UUID }, error: null }),
            then: (resolve: (val: unknown) => void) =>
              resolve({ data: [{ target_id: POST_UUID }], count: 3, error: null }),
          };
          return { select: () => chain };
        }
        throw new Error(`Unexpected table ${table}`);
      },
    });

    mockCreatePublicSupabaseClient.mockReturnValue(makeThreadDetailClient(publicEqs, false));
    mockCreateServerSupabaseClient.mockResolvedValue(makeThreadDetailClient(serverEqs, true));

    // 1. Anonymous viewer (e.g. generateMetadata) -> public client only, zero server client calls
    const anonDetail = await getForumThreadDetail(THREAD_UUID, null);
    expect(anonDetail?.thread.title).toBe('Cabinet thread');
    expect(anonDetail?.thread.user_has_voted).toBe(false);
    expect(mockCreatePublicSupabaseClient).toHaveBeenCalledTimes(1);
    expect(mockCreateServerSupabaseClient).not.toHaveBeenCalled();
    expect(publicEqs).toContainEqual(['thread:is_hidden', false]);
    expect(publicEqs).toContainEqual(['post:is_hidden', false]);

    vi.clearAllMocks();
    publicEqs.length = 0;
    serverEqs.length = 0;

    // 2. Signed-in regular user -> public client for thread/posts + server client ONLY for viewer vote overlay
    const userDetail = await getForumThreadDetail(THREAD_UUID, {
      id: USER_UUID,
      username: 'arcade_fan',
      display_name: 'Arcade Fan',
      avatar_url: null,
      bio: null,
      home_country: null,
      role: 'user',
      is_banned: false,
      created_at: '2026-12-01T00:00:00Z',
    });
    expect(userDetail?.thread.user_has_voted).toBe(true);
    expect(userDetail?.posts[0]?.user_has_voted).toBe(true);
    expect(mockCreatePublicSupabaseClient).toHaveBeenCalledTimes(1);
    expect(mockCreateServerSupabaseClient).toHaveBeenCalledTimes(1);

    vi.clearAllMocks();
    publicEqs.length = 0;
    serverEqs.length = 0;

    // 3. Active moderator -> bypasses public client completely and reads hidden content via server client
    const modDetail = await getForumThreadDetail(THREAD_UUID, {
      id: MOD_UUID,
      username: 'mod_one',
      display_name: 'Mod One',
      avatar_url: null,
      bio: null,
      home_country: null,
      role: 'moderator',
      is_banned: false,
      created_at: '2026-12-01T00:00:00Z',
    });
    expect(modDetail?.thread.is_hidden).toBe(true);
    expect(modDetail?.permissions.canModerate).toBe(true);
    expect(mockCreatePublicSupabaseClient).not.toHaveBeenCalled();
    expect(mockCreateServerSupabaseClient).toHaveBeenCalledTimes(1);
    expect(serverEqs).not.toContainEqual(['thread:is_hidden', false]);
    expect(serverEqs).not.toContainEqual(['post:is_hidden', false]);
  });

  it('prevents banned moderators from viewing hidden threads, enforces is_hidden=false on non-mod search, and bypasses cache for invalid slugs', async () => {
    const publicEqs: Array<[string, unknown]> = [];
    const serverEqs: Array<[string, unknown]> = [];

    mockCreatePublicSupabaseClient.mockReturnValue(makeForumListSupabaseMock(publicEqs));
    mockCreateServerSupabaseClient.mockResolvedValue(makeForumListSupabaseMock(serverEqs));

    // Banned moderator: isModOrAdmin: false takes precedence over viewerRole: 'moderator'
    await listForumThreads({
      page: 1,
      limit: 20,
      isModOrAdmin: false,
      viewerRole: 'moderator',
    });
    expect(mockCreatePublicSupabaseClient).toHaveBeenCalledTimes(1);
    expect(mockCreateServerSupabaseClient).not.toHaveBeenCalled();
    expect(publicEqs).toContainEqual(['is_hidden', false]);

    vi.clearAllMocks();
    publicEqs.length = 0;
    serverEqs.length = 0;

    // Non-mod free-text search MUST enforce is_hidden=false
    await listForumThreads({
      page: 1,
      limit: 20,
      q: 'shibuya',
      isModOrAdmin: false,
      viewerRole: 'moderator',
    });
    expect(mockCreateServerSupabaseClient).toHaveBeenCalledTimes(1);
    expect(serverEqs).toContainEqual(['is_hidden', false]);

    vi.clearAllMocks();
    publicEqs.length = 0;
    serverEqs.length = 0;

    // Invalid category/game slugs return empty without touching public cache or DB
    const invalidSlugResult = await listForumThreads({
      categorySlug: 'Invalid Slug!!',
      gameSlug: 'bad__slug',
    });
    expect(invalidSlugResult.threads).toEqual([]);
    expect(mockCreatePublicSupabaseClient).not.toHaveBeenCalled();
    expect(mockCreateServerSupabaseClient).not.toHaveBeenCalled();
  });
});

describe('Transient DB errors, invalid/missing venue slugs, and partial-failure invalidations', () => {
  const originalVitest = process.env.VITEST;

  beforeEach(() => {
    vi.clearAllMocks();
    mockIsSupabaseConfigured.mockReturnValue(true);
    process.env.VITEST = originalVitest;
  });

  afterEach(() => {
    if (originalVitest !== undefined) process.env.VITEST = originalVitest;
    else delete process.env.VITEST;
  });

  it('never caches transient DB errors or invalid/missing venue slugs in unstable_cache', async () => {
    delete process.env.VITEST;
    const cacheStore = new Map<string, unknown>();
    mockUnstableCache.mockImplementation(
      <TArgs extends unknown[], TRes>(
        fn: (...args: TArgs) => Promise<TRes>,
        keyParts: string[]
      ) =>
        async (...args: TArgs): Promise<TRes> => {
          const key = JSON.stringify([keyParts, args]);
          if (cacheStore.has(key)) {
            return cacheStore.get(key) as TRes;
          }
          const value = await fn(...args);
          cacheStore.set(key, value);
          return value;
        }
    );

    // 1. Invalid venue slugs never invoke unstable_cache or Supabase
    await expect(getCachedPublicVenueDetail('Bad_Slug!!')).resolves.toBeNull();
    await expect(getPublicVenueDetailBySlug('Bad_Slug!!')).resolves.toEqual({ status: 'not_found' });
    expect(mockUnstableCache).not.toHaveBeenCalled();
    expect(mockCreatePublicSupabaseClient).not.toHaveBeenCalled();

    // 2. Nonexistent venue slug throws sentinel inside cachedPublic so cacheStore stays empty
    mockCreatePublicSupabaseClient.mockReturnValue({
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: null, error: null }),
          }),
        }),
      }),
    });
    await expect(getCachedPublicVenueDetail('missing-arcade')).resolves.toBeNull();
    await expect(getPublicVenueDetailBySlug('missing-arcade')).resolves.toEqual({
      status: 'not_found',
    });
    expect(cacheStore.size).toBe(0);

    // 3. Transient sub-query DB error on venue detail is NOT cached
    mockCreatePublicSupabaseClient.mockReturnValue({
      rpc: async () => ({ data: null, error: { message: 'rpc timeout' } }),
      from: (table: string) => {
        if (table === 'venues') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    id: VENUE_UUID,
                    slug: 'round1-shibuya',
                    name: 'Round1 Shibuya',
                  },
                  error: null,
                }),
              }),
            }),
          };
        }
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                order: () => ({
                  order: () => ({
                    limit: async () => ({ data: [], error: null }),
                  }),
                }),
              }),
              order: () => ({
                order: () => ({
                  limit: async () => ({ data: [], error: null }),
                }),
                then: (resolve: (val: unknown) => void) => resolve({ data: [], error: null }),
              }),
            }),
          }),
        };
      },
    });
    await expect(getCachedPublicVenueDetail('round1-shibuya')).resolves.toBeNull();
    expect(cacheStore.size).toBe(0);

    // 4. Transient DB errors in forum categories, active games, song facets, active song games, and home discovery are NOT cached
    const failingClient = {
      rpc: async () => ({ data: null, error: { message: 'db timeout' } }),
      from: () => {
        const chain = {
          select: () => chain,
          eq: () => chain,
          neq: () => chain,
          order: () => chain,
          limit: () => chain,
          maybeSingle: async () => ({ data: null, error: { message: 'db timeout' } }),
          then: (resolve: (val: unknown) => void) =>
            resolve({ data: null, count: null, error: { message: 'db timeout' } }),
        };
        return chain;
      },
    };
    mockCreatePublicSupabaseClient.mockReturnValue(failingClient);

    const categories = await getForumCategories();
    expect(categories.length).toBeGreaterThan(0);
    const activeGames = await getActiveGames();
    expect(activeGames.length).toBeGreaterThan(0);
    const activeSongGames = await getActiveSongGames();
    expect(activeSongGames.length).toBeGreaterThan(0);
    const facets = await getSongFacets('maimai-dx');
    expect(facets).toEqual({ genres: [], versions: [] });
    const homeData = await getHomeDiscoveryData();
    expect(homeData.venueCount).toBe(0);
    expect(cacheStore.size).toBe(0);

    // 5. High-cardinality song search (genre/version/custom difficulty) bypasses unstable_cache
    mockUnstableCache.mockClear();
    mockCreatePublicSupabaseClient.mockReturnValue({
      rpc: vi.fn().mockResolvedValue({ data: [], error: null }),
    });
    await searchSongs({
      game: 'maimai-dx',
      q: null,
      genre: 'ANIME',
      difficulty: null,
      minLevel: null,
      maxLevel: null,
      version: null,
      sort: 'release_date_desc',
      page: 1,
      limit: 24,
    });
    expect(mockUnstableCache).not.toHaveBeenCalled();
  });

  it('invalidates public cache on partial failure in resolveContentFlagAction and skips revalidatePath on zero-import bulkImportSongsAction', async () => {
    mockGetCurrentUserWithProfile.mockResolvedValue({
      profile: { id: MOD_UUID, role: 'moderator', is_banned: false },
    });

    // Step 1 hides forum_threads (succeeds), Step 2 updates content_flags (fails) -> MUST still invalidate
    mockCreateServerSupabaseClient.mockResolvedValue({
      from: (table: string) => {
        if (table === 'content_flags') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    id: POST_UUID,
                    target_type: 'thread',
                    target_id: THREAD_UUID,
                    status: 'open',
                  },
                  error: null,
                }),
              }),
            }),
            update: () => ({
              eq: async () => ({ error: { message: 'flag update failed' } }),
            }),
          };
        }
        if (table === 'forum_threads') {
          return {
            update: () => ({
              eq: async () => ({ error: null }),
            }),
          };
        }
        throw new Error(`Unexpected table ${table}`);
      },
    });

    const partialFail = await resolveContentFlagAction({
      flagId: POST_UUID,
      status: 'resolved',
      hideTarget: true,
    });
    expect(partialFail.ok).toBe(false);
    expect(mockUpdateTag).toHaveBeenCalledWith(CACHE_TAGS.FORUM_THREADS);
    expect(mockUpdateTag).toHaveBeenCalledWith(CACHE_TAGS.FORUM_ALL);
    expect(mockUpdateTag).toHaveBeenCalledWith(CACHE_TAGS.HOME);
    expect(mockUpdateTag).toHaveBeenCalledWith(CACHE_TAGS.VENUES);
    expect(mockRevalidatePath).toHaveBeenCalledWith('/forum');
    expect(mockRevalidatePath).toHaveBeenCalledWith('/');

    // Zero-import bulkImportSongsAction must skip BOTH updateTag and revalidatePath
    vi.clearAllMocks();
    mockGetCurrentUserWithProfile.mockResolvedValue({
      profile: { id: MOD_UUID, role: 'moderator', is_banned: false },
    });
    mockCreateServerSupabaseClient.mockResolvedValue({
      from: (table: string) => {
        if (table === 'songs') {
          return {
            select: () => ({
              eq: () => ({
                in: async () => ({ data: [], error: null }),
              }),
            }),
            insert: () => ({
              select: async () => ({ data: null, error: { message: 'insert failed' } }),
            }),
          };
        }
        throw new Error(`Unexpected table ${table}`);
      },
    });

    const zeroImportRes = await bulkImportSongsAction({
      gameId: CATEGORY_UUID,
      rawJsonText: JSON.stringify({
        songs: [
          {
            songId: 'ext-1',
            title: 'Test Track',
            artist: 'Test Artist',
            category: 'ORIGINAL',
            sheets: [{ type: 'std', difficulty: 'MASTER', level: '13' }],
          },
        ],
      }),
    });
    expect(zeroImportRes.ok).toBe(true);
    if (zeroImportRes.ok) {
      expect(zeroImportRes.data.importedCount).toBe(0);
    }
    expect(mockUpdateTag).not.toHaveBeenCalled();
    expect(mockRevalidatePath).not.toHaveBeenCalled();
  });

  it('never caches nonexistent valid-format forum filters, deep forum pages (>20), or unknown valid-format song game slugs, and resolves authoritative venue slugs in report actions', async () => {
    delete process.env.VITEST;
    const cacheStore = new Map<string, unknown>();
    mockUnstableCache.mockImplementation(
      <TArgs extends unknown[], TRes>(
        fn: (...args: TArgs) => Promise<TRes>,
        keyParts: string[]
      ) =>
        async (...args: TArgs): Promise<TRes> => {
          const key = JSON.stringify([keyParts, args]);
          if (cacheStore.has(key)) {
            return cacheStore.get(key) as TRes;
          }
          const value = await fn(...args);
          cacheStore.set(key, value);
          return value;
        }
    );

    // 1. Forum nonexistent categorySlug / venueId throws inside cachedPublic (cacheStore stays empty)
    let forumFilterHits = 0;
    mockCreatePublicSupabaseClient.mockReturnValue({
      from: (table: string) => {
        forumFilterHits += 1;
        if (table === 'forum_categories' || table === 'games' || table === 'venues') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: null, error: null }),
              }),
            }),
          };
        }
        if (table === 'forum_threads') {
          const chain: Record<string, unknown> = {
            eq: () => chain,
            order: () => chain,
            range: async () => ({ data: [], count: 0, error: null }),
          };
          return { select: () => chain };
        }
        throw new Error(`Should not query ${table} when filter lookup misses`);
      },
    });

    const missingCat = await listForumThreads({ categorySlug: 'nonexistent-category' });
    expect(missingCat.threads).toEqual([]);
    expect(missingCat.supabaseConfigured).toBe(true);
    expect(forumFilterHits).toBe(1);
    expect(cacheStore.size).toBe(0);

    const missingVenue = await listForumThreads({ venueId: VENUE_UUID });
    expect(missingVenue.threads).toEqual([]);
    expect(missingVenue.activeVenue).toBeNull();
    expect(forumFilterHits).toBe(2);
    expect(cacheStore.size).toBe(0);

    // Deep forum page (>20) must bypass unstable_cache completely
    const unstableCallsBeforeDeepPage = mockUnstableCache.mock.calls.length;
    const deepForumPage = await listForumThreads({ page: 21 });
    expect(deepForumPage.threads).toEqual([]);
    expect(deepForumPage.page).toBe(21);
    expect(mockUnstableCache.mock.calls.length).toBe(unstableCallsBeforeDeepPage);
    expect(cacheStore.size).toBe(0);

    // 2. Song catalog unknown valid-format game slug bypasses cachedCatalogSongSearch completely,
    //    and a deactivated canonical game throws SongGameNotFoundError inside cachedPublic (cacheStore stays empty)
    let songGameLookupCalls = 0;
    mockCreatePublicSupabaseClient.mockReturnValue({
      rpc: async () => ({ data: [], error: null }),
      from: (table: string) => {
        if (table === 'games') {
          songGameLookupCalls += 1;
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => ({ data: null, error: null }),
                }),
              }),
            }),
          };
        }
        throw new Error(`Unexpected table ${table}`);
      },
    });

    const unstableCallsBeforeUnknownGame = mockUnstableCache.mock.calls.length;
    const missingGameSongs = await searchSongs({
      game: 'invented-rhythm-game',
      q: null,
      genre: null,
      difficulty: null,
      minLevel: null,
      maxLevel: null,
      version: null,
      sort: 'release_date_desc',
      page: 1,
      limit: 24,
    });
    expect(missingGameSongs.songs).toEqual([]);
    expect(missingGameSongs.configured).toBe(true);
    expect(mockUnstableCache.mock.calls.length).toBe(unstableCallsBeforeUnknownGame);
    expect(songGameLookupCalls).toBe(0);
    expect(cacheStore.size).toBe(0);

    // Canonical game slug that is inactive/missing in DB throws SongGameNotFoundError -> cacheStore stays empty
    const inactiveCanonicalGameSongs = await searchSongs({
      game: 'wacca',
      q: null,
      genre: null,
      difficulty: null,
      minLevel: null,
      maxLevel: null,
      version: null,
      sort: 'release_date_desc',
      page: 1,
      limit: 24,
    });
    expect(inactiveCanonicalGameSongs.songs).toEqual([]);
    expect(inactiveCanonicalGameSongs.configured).toBe(true);
    expect(songGameLookupCalls).toBe(1);
    expect(cacheStore.size).toBe(0);

    // 3. submitProblemReportAction resolves authoritative DB venue slug instead of trusting malformed caller slug
    vi.clearAllMocks();
    mockGetCurrentUserWithProfile.mockResolvedValue({
      profile: { id: USER_UUID, role: 'user', is_banned: false },
    });
    mockCreateServerSupabaseClient.mockResolvedValue({
      from: (table: string) => {
        if (table === 'problem_reports') {
          return {
            insert: () => ({
              select: () => ({
                single: async () => ({ data: { id: POST_UUID }, error: null }),
              }),
            }),
          };
        }
        if (table === 'venues') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: { slug: 'real-shibuya-arcade' }, error: null }),
              }),
            }),
          };
        }
        throw new Error(`Unexpected table ${table}`);
      },
    });

    const reportRes = await submitProblemReportAction({
      venueId: VENUE_UUID,
      venueSlug: '../spoofed-slug',
      category: 'hardware_issue',
      severity: 'medium',
      title: 'Button 3 sticking intermittently',
      description: 'Observed on cabinet 1 during play tonight.',
    });
    expect(reportRes.ok).toBe(true);
    expect(mockUpdateTag).toHaveBeenCalledWith(venueTag('real-shibuya-arcade'));
    expect(mockUpdateTag).not.toHaveBeenCalledWith(venueTag('../spoofed-slug'));
    expect(mockRevalidatePath).toHaveBeenCalledWith('/venues/real-shibuya-arcade');
    expect(mockRevalidatePath).not.toHaveBeenCalledWith('/venues/../spoofed-slug');
  });
});
