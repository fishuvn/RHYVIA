import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockIsSupabaseConfigured = vi.fn<() => boolean>();
const mockCreatePublicSupabaseClient = vi.fn();

vi.mock('@/lib/env', () => ({
  isSupabaseConfigured: () => mockIsSupabaseConfigured(),
}));

vi.mock('@/lib/supabase/public', () => ({
  createPublicSupabaseClient: () => mockCreatePublicSupabaseClient(),
}));

import { GET as getBounds } from '@/app/api/venues/bounds/route';
import { GET as getNearby } from '@/app/api/venues/nearby/route';
import { GET as getVenueBySlug } from '@/app/api/venues/[slug]/route';
import {
  VENUE_RATE_LIMIT_MAX_REQUESTS,
  resetVenueRateLimitStore,
} from '@/lib/venues/rate-limit';

function makeRequest(url: string, ip = '203.0.113.10'): Request {
  return new Request(url, {
    headers: {
      'cf-connecting-ip': ip,
    },
  });
}

describe('Public venue HTTP API routes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetVenueRateLimitStore();
    mockIsSupabaseConfigured.mockReturnValue(true);
  });

  describe('GET /api/venues/bounds', () => {
    it('returns cabinet-aware venues, truncation metadata, and public cache headers', async () => {
      const rpcMock = vi.fn().mockResolvedValue({
        data: [
          {
            id: '00000000-0000-4000-8000-000000000001',
            slug: 'round1-shibuya',
            name: 'Round1 Shibuya',
            address: '1-12-10 Udagawacho',
            city: 'Tokyo',
            region: 'Tokyo',
            country_code: 'JP',
            lat: 35.6619,
            lng: 139.6987,
            status: 'active',
            is_verified: true,
            verified_at: '2026-10-15T09:30:00Z',
            last_inventory_confirmed_at: '2026-11-28T14:20:00Z',
            total_cabinet_count: 12,
            inventory_status: 'confirmed',
            games: [
              {
                slug: 'maimai-dx',
                name: 'maimai DX',
                short_name: 'maimai',
                accent_color: '#2563eb',
                cabinet_count: 12,
                working_count: 11,
              },
            ],
            open_reports_count: 1,
            total_in_bounds: 620,
          },
        ],
        error: null,
      });
      mockCreatePublicSupabaseClient.mockReturnValue({ rpc: rpcMock });

      const res = await getBounds(
        makeRequest(
          'https://rhyvia.app/api/venues/bounds?minLat=35&minLng=139&maxLat=36&maxLng=140&minCabinets=5&limit=250'
        )
      );

      expect(res.status).toBe(200);
      expect(res.headers.get('Cache-Control')).toBe(
        'public, s-maxage=30, stale-while-revalidate=120'
      );
      expect(rpcMock).toHaveBeenCalledWith('get_venues_in_bounds', {
        p_min_lat: 35,
        p_min_lng: 139,
        p_max_lat: 36,
        p_max_lng: 140,
        p_game_slugs: null,
        p_verified_only: false,
        p_working_only: false,
        p_query: null,
        p_status: null,
        p_min_cabinets: 5,
        p_limit: 250,
      });

      const body = await res.json();
      expect(body.configured).toBe(true);
      expect(body.venues).toHaveLength(1);
      expect(body.venues[0].total_cabinet_count).toBe(12);
      expect(body.venues[0].inventory_status).toBe('confirmed');
      expect(body.venues[0].total_in_bounds).toBeUndefined();
      expect(body.meta).toEqual({
        count: 1,
        totalInBounds: 620,
        truncated: true,
        limit: 250,
      });
    });

    it('returns 400 on invalid query parameters with no-store header', async () => {
      const res = await getBounds(
        makeRequest(
          'https://rhyvia.app/api/venues/bounds?minLat=35&minLng=139&maxLat=36&maxLng=140&status=invalid'
        )
      );
      expect(res.status).toBe(400);
      expect(res.headers.get('Cache-Control')).toBe('no-store');
    });

    it('returns 429 with Retry-After after exceeding per-IP rate limit', async () => {
      mockIsSupabaseConfigured.mockReturnValue(false);
      const url = 'https://rhyvia.app/api/venues/bounds?minLat=35&minLng=139&maxLat=36&maxLng=140';

      for (let i = 0; i < VENUE_RATE_LIMIT_MAX_REQUESTS; i += 1) {
        const okRes = await getBounds(makeRequest(url, '198.51.100.42'));
        expect(okRes.status).toBe(200);
        expect(okRes.headers.get('Cache-Control')).toBe('no-store');
      }

      const limited = await getBounds(makeRequest(url, '198.51.100.42'));
      expect(limited.status).toBe(429);
      expect(Number(limited.headers.get('Retry-After'))).toBeGreaterThanOrEqual(1);
      expect(limited.headers.get('Cache-Control')).toBe('no-store');

      // Independent IP is unaffected
      const otherIp = await getBounds(makeRequest(url, '198.51.100.43'));
      expect(otherIp.status).toBe(200);
    });

    it('rejects >2 decimal precision (35.120000001) and trailing-zero variance (35.120) from public caching and isolates authenticated errors', async () => {
      mockCreatePublicSupabaseClient.mockReturnValue({
        rpc: vi.fn().mockResolvedValue({ data: [], error: null }),
      });

      const highPrecRes = await getBounds(
        makeRequest(
          'https://rhyvia.app/api/venues/bounds?minLat=35.120000001&minLng=139.65&maxLat=35.89&maxLng=140.10',
          '198.51.100.70'
        )
      );
      expect(highPrecRes.status).toBe(200);
      expect(highPrecRes.headers.get('Cache-Control')).toBe('private, no-store, max-age=0');

      const trailingZeroRes = await getBounds(
        makeRequest(
          'https://rhyvia.app/api/venues/bounds?minLat=35.120&minLng=139.65&maxLat=35.89&maxLng=140.10',
          '198.51.100.71'
        )
      );
      expect(trailingZeroRes.status).toBe(200);
      expect(trailingZeroRes.headers.get('Cache-Control')).toBe('private, no-store, max-age=0');

      const authedErrRes = await getBounds(
        new Request(
          'https://rhyvia.app/api/venues/bounds?minLat=35&minLng=139&maxLat=36&maxLng=140&status=invalid',
          {
            headers: {
              'cf-connecting-ip': '198.51.100.72',
              cookie: 'sb-rhyvia-auth-token=jwt',
            },
          }
        )
      );
      expect(authedErrRes.status).toBe(400);
      expect(authedErrRes.headers.get('Cache-Control')).toBe('private, no-store, max-age=0');
      expect(authedErrRes.headers.get('Vary')).toContain('Cookie');
    });
  });

  describe('GET /api/venues/nearby', () => {
    it('passes p_status: null when omitted (matching bounds default) and enforces private no-store cache headers to protect user GPS coordinates', async () => {
      const rpcMock = vi.fn().mockResolvedValue({ data: [], error: null });
      mockCreatePublicSupabaseClient.mockReturnValue({ rpc: rpcMock });

      const res = await getNearby(
        makeRequest(
          'https://rhyvia.app/api/venues/nearby?lat=35.66&lng=139.70&radiusKm=10&minCabinets=4&limit=20&offset=5'
        )
      );

      expect(res.status).toBe(200);
      expect(res.headers.get('Cache-Control')).toBe('private, no-store, max-age=0');
      expect(res.headers.get('Cache-Control')).not.toContain('public');
      expect(res.headers.get('Cache-Control')).not.toContain('s-maxage');
      expect(rpcMock).toHaveBeenCalledWith('search_nearby_venues', {
        p_lat: 35.66,
        p_lng: 139.7,
        p_radius_km: 10,
        p_game_slugs: null,
        p_status: null,
        p_verified_only: false,
        p_working_only: false,
        p_query: null,
        p_limit: 20,
        p_offset: 5,
        p_min_cabinets: 4,
      });

      const body = await res.json();
      expect(body.meta).toEqual({
        lat: 35.66,
        lng: 139.7,
        radiusKm: 10,
        count: 0,
        limit: 20,
        offset: 5,
      });
    });

    it('forwards explicit, mixed (all), and empty status filters identically across nearby and bounds and rejects invalid status with 400', async () => {
      const rpcMock = vi.fn().mockResolvedValue({ data: [], error: null });
      mockCreatePublicSupabaseClient.mockReturnValue({ rpc: rpcMock });

      const cases: Array<[string, string | null]> = [
        ['', null],
        ['&status=', null],
        ['&status=active', 'active'],
        ['&status=temporarily_closed', 'temporarily_closed'],
        ['&status=permanently_closed', 'permanently_closed'],
        ['&status=all', 'all'],
      ];

      for (const [suffix, expectedRpcStatus] of cases) {
        rpcMock.mockClear();
        const nearbyRes = await getNearby(
          makeRequest(`https://rhyvia.app/api/venues/nearby?lat=35.66&lng=139.70${suffix}`)
        );
        expect(nearbyRes.status, `nearby "${suffix}"`).toBe(200);
        expect(rpcMock).toHaveBeenCalledWith(
          'search_nearby_venues',
          expect.objectContaining({ p_status: expectedRpcStatus })
        );

        rpcMock.mockClear();
        const boundsRes = await getBounds(
          makeRequest(
            `https://rhyvia.app/api/venues/bounds?minLat=35&minLng=139&maxLat=36&maxLng=140${suffix}`
          )
        );
        expect(boundsRes.status, `bounds "${suffix}"`).toBe(200);
        expect(rpcMock).toHaveBeenCalledWith(
          'get_venues_in_bounds',
          expect.objectContaining({ p_status: expectedRpcStatus })
        );
      }

      rpcMock.mockClear();
      for (const invalidStatus of ['invalid', 'active,temporarily_closed']) {
        const badNearby = await getNearby(
          makeRequest(
            `https://rhyvia.app/api/venues/nearby?lat=35.66&lng=139.70&status=${encodeURIComponent(invalidStatus)}`
          )
        );
        expect(badNearby.status, `Expected 400 for nearby status="${invalidStatus}"`).toBe(400);
        expect(badNearby.headers.get('Cache-Control')).toBe('private, no-store, max-age=0');
      }
      expect(rpcMock).not.toHaveBeenCalled();
    });

    it('returns 500 on RPC failure without leaking raw database error messages', async () => {
      const rpcMock = vi.fn().mockResolvedValue({
        data: null,
        error: { message: 'secret internal postgres relation error' },
      });
      mockCreatePublicSupabaseClient.mockReturnValue({ rpc: rpcMock });
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      const res = await getNearby(
        makeRequest('https://rhyvia.app/api/venues/nearby?lat=35.66&lng=139.70')
      );
      errSpy.mockRestore();

      expect(res.status).toBe(500);
      expect(res.headers.get('Cache-Control')).toBe('private, no-store, max-age=0');
      const body = await res.json();
      expect(body.error).toBe('Failed to load venues.');
      expect(JSON.stringify(body)).not.toContain('secret internal');
    });

    it('enforces private no-store on unconfigured 200 and 429 rate-limited responses for nearby', async () => {
      mockIsSupabaseConfigured.mockReturnValue(false);
      const url = 'https://rhyvia.app/api/venues/nearby?lat=35.66&lng=139.70';

      for (let i = 0; i < VENUE_RATE_LIMIT_MAX_REQUESTS; i += 1) {
        const okRes = await getNearby(makeRequest(url, '198.51.100.88'));
        expect(okRes.status).toBe(200);
        expect(okRes.headers.get('Cache-Control')).toBe('private, no-store, max-age=0');
      }

      const limited = await getNearby(makeRequest(url, '198.51.100.88'));
      expect(limited.status).toBe(429);
      expect(Number(limited.headers.get('Retry-After'))).toBeGreaterThanOrEqual(1);
      expect(limited.headers.get('Cache-Control')).toBe('private, no-store, max-age=0');
    });
  });

  describe('GET /api/venues/[slug]', () => {
    function buildDetailSupabaseMock(options: {
      venue: Record<string, unknown> | null;
      cabinets?: Record<string, unknown>[];
      reports?: Record<string, unknown>[];
      photos?: Record<string, unknown>[];
    }) {
      return {
        rpc: async (fnName: string) => {
          if (fnName === 'get_public_venue_problem_reports') {
            return { data: options.reports ?? [], error: null };
          }
          throw new Error(`Unexpected rpc query: ${fnName}`);
        },
        from: (table: string) => {
          if (table === 'venues') {
            return {
              select: () => ({
                eq: () => ({
                  maybeSingle: async () => ({ data: options.venue, error: null }),
                }),
              }),
            };
          }
          if (table === 'venue_cabinets') {
            return {
              select: () => ({
                eq: () => ({
                  order: async () => ({ data: options.cabinets ?? [], error: null }),
                }),
              }),
            };
          }
          if (table === 'problem_reports') {
            return {
              select: () => ({
                eq: () => ({
                  in: async () => ({ data: options.reports ?? [], error: null }),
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
                      limit: async () => ({ data: options.photos ?? [], error: null }),
                    }),
                  }),
                }),
              }),
            };
          }
          throw new Error(`Unexpected table query: ${table}`);
        },
      };
    }

    it('returns public cabinet breakdown without reporter or uploader PII', async () => {
      mockCreatePublicSupabaseClient.mockReturnValue(
        buildDetailSupabaseMock({
          venue: {
            id: '00000000-0000-4000-8000-000000000002',
            slug: 'gigo-shibuya',
            name: 'GiGO Shibuya',
            address: '2-24-12 Dogenzaka',
            city: 'Tokyo',
            region: 'Tokyo',
            country_code: 'JP',
            lat: 35.6594,
            lng: 139.7016,
            hours_text: 'Daily 10:00-23:30',
            website_url: 'https://rhyvia.app/venues/gigo-shibuya',
            notes: '3F rhythm aisle',
            status: 'active',
            is_verified: true,
            verified_at: '2026-10-12T08:00:00Z',
            updated_at: '2026-11-29T18:45:00Z',
          },
          cabinets: [
            {
              id: 'cab-1',
              label: 'maimai #1',
              version_edition: 'PRiSM',
              payment_type: 'both',
              price_amount: 100,
              price_currency: 'JPY',
              condition: 'working',
              condition_note: null,
              last_confirmed_at: '2026-11-29T18:45:00Z',
              games: {
                slug: 'maimai-dx',
                name: 'maimai DX',
                short_name: 'maimai',
                publisher: 'SEGA',
                accent_color: '#2563eb',
                sort_order: 1,
              },
            },
            {
              id: 'cab-2',
              label: 'maimai #2',
              version_edition: 'PRiSM',
              payment_type: 'coins',
              price_amount: 100,
              price_currency: 'JPY',
              condition: 'working',
              condition_note: null,
              last_confirmed_at: '2026-11-25T11:10:00Z',
              games: {
                slug: 'maimai-dx',
                name: 'maimai DX',
                short_name: 'maimai',
                publisher: 'SEGA',
                accent_color: '#2563eb',
                sort_order: 1,
              },
            },
          ],
          reports: [
            { cabinet_id: 'cab-2', severity: 'high', status: 'open' },
            { cabinet_id: null, severity: 'low', status: 'acknowledged' },
          ],
          photos: [
            {
              id: 'photo-1',
              cabinet_id: 'cab-1',
              media_url: 'https://rhyvia.app/media/cover.jpg',
              caption: '3F aisle',
              photo_type: 'atmosphere',
              is_cover: true,
              created_at: '2026-11-01T05:00:00Z',
            },
          ],
        })
      );

      const res = await getVenueBySlug(
        makeRequest('https://rhyvia.app/api/venues/gigo-shibuya'),
        { params: Promise.resolve({ slug: 'gigo-shibuya' }) }
      );

      expect(res.status).toBe(200);
      expect(res.headers.get('Cache-Control')).toBe(
        'public, s-maxage=30, stale-while-revalidate=120'
      );

      const body = await res.json();
      expect(body.venue.total_cabinet_count).toBe(2);
      expect(body.venue.working_cabinet_count).toBe(1);
      expect(body.venue.inventory_status).toBe('confirmed');
      expect(body.venue.verified_at).toBe('2026-10-12T08:00:00Z');
      expect(body.venue.last_inventory_confirmed_at).toBe('2026-11-29T18:45:00Z');
      expect(body.venue.open_reports_count).toBe(2);
      expect(body.venue.open_high_severity_reports_count).toBe(1);
      expect(body.games).toEqual([
        {
          slug: 'maimai-dx',
          name: 'maimai DX',
          short_name: 'maimai',
          accent_color: '#2563eb',
          cabinet_count: 2,
          working_count: 1,
        },
      ]);
      expect(body.cabinets[0].is_working).toBe(true);
      expect(body.cabinets[1].is_working).toBe(false);
      expect(body.cabinets[1].has_high_severity_report).toBe(true);

      // Strict PII & internal-metadata absence assertion
      const serialized = JSON.stringify(body);
      for (const forbiddenKey of [
        'reporter_id',
        'reporter_username',
        'uploaded_by',
        'uploader_username',
        'verified_by',
        'created_by',
        'client_request_id',
        'resolution_note',
      ]) {
        expect(serialized).not.toContain(`"${forbiddenKey}"`);
      }
    });

    it('rejects malformed slugs with 400 before touching Supabase', async () => {
      for (const badSlug of ['bad_slug', 'double--hyphen', '-leading', 'trailing-', 'a'.repeat(81)]) {
        const res = await getVenueBySlug(
          makeRequest(`https://rhyvia.app/api/venues/${badSlug}`),
          { params: Promise.resolve({ slug: badSlug }) }
        );
        expect(res.status, `Expected 400 for "${badSlug}"`).toBe(400);
      }
      expect(mockCreatePublicSupabaseClient).not.toHaveBeenCalled();
    });

    it('returns 404 when slug does not exist and 503 when Supabase is unconfigured', async () => {
      mockCreatePublicSupabaseClient.mockReturnValue(buildDetailSupabaseMock({ venue: null }));
      const notFound = await getVenueBySlug(
        makeRequest('https://rhyvia.app/api/venues/non-existent'),
        { params: Promise.resolve({ slug: 'non-existent' }) }
      );
      expect(notFound.status).toBe(404);

      mockIsSupabaseConfigured.mockReturnValue(false);
      const unconfigured = await getVenueBySlug(
        makeRequest('https://rhyvia.app/api/venues/gigo-shibuya'),
        { params: Promise.resolve({ slug: 'gigo-shibuya' }) }
      );
      expect(unconfigured.status).toBe(503);

      // Authenticated error response -> private no-store + Vary: Cookie
      const authedNotFound = await getVenueBySlug(
        new Request('https://rhyvia.app/api/venues/bad_slug', {
          headers: {
            'cf-connecting-ip': '198.51.100.73',
            cookie: 'sb-rhyvia-auth-token=jwt',
          },
        }),
        { params: Promise.resolve({ slug: 'bad_slug' }) }
      );
      expect(authedNotFound.status).toBe(400);
      expect(authedNotFound.headers.get('Cache-Control')).toBe('private, no-store, max-age=0');
      expect(authedNotFound.headers.get('Vary')).toContain('Cookie');
    });
  });
});
