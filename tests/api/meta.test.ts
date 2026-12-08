import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const mockIsConfigured = vi.fn<() => boolean>();
const mockCreateClient = vi.fn();

vi.mock('@/lib/env', () => ({
  isSupabaseConfigured: () => mockIsConfigured(),
}));

vi.mock('@/lib/supabase/public', () => ({
  createPublicSupabaseClient: () => mockCreateClient(),
}));

import { GET } from '@/app/api/v1/meta/route';

describe('GET /api/v1/meta', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns canonical defaults with configured=false when Supabase is unconfigured', async () => {
    mockIsConfigured.mockReturnValue(false);

    const res = await GET();
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store, max-age=0');
    expect(json).toMatchObject({
      apiVersion: 1,
      canonicalDomain: 'https://rhyvia.fishu.io.vn',
      configured: false,
      minVersion: { androidVersionCode: 1, iosBuild: 1 },
      recommendedVersion: { androidVersionCode: 1, iosBuild: 1 },
      maintenance: { active: false, message: null },
      mapStyles: {
        light: 'https://tiles.openfreemap.org/styles/liberty',
        dark: 'https://tiles.openfreemap.org/styles/dark',
      },
      featureFlags: {
        notificationsEnabled: true,
        mobileModerationEnabled: true,
        videoReportsEnabled: false,
      },
    });
  });

  it('maps public.app_config row into canonical v1 contract matching golden fixture keys', async () => {
    mockIsConfigured.mockReturnValue(true);
    mockCreateClient.mockReturnValue({
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: {
                min_android_version_code: 10200,
                recommended_android_version_code: 10300,
                min_ios_build: 12,
                recommended_ios_build: 15,
                maintenance_active: false,
                maintenance_message: null,
                map_style_light_url: 'https://tiles.openfreemap.org/styles/liberty',
                map_style_dark_url: 'https://tiles.openfreemap.org/styles/dark',
                feature_flags: {
                  notifications_enabled: true,
                  mobile_moderation_enabled: false,
                  video_reports_enabled: true,
                },
                updated_at: '2026-12-01T00:00:00.000Z',
              },
              error: null,
            }),
          }),
        }),
      }),
    });

    const res = await GET();
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.canonicalDomain).toBe('https://rhyvia.fishu.io.vn');
    expect(json.configured).toBe(true);
    expect(json.minVersion).toEqual({ androidVersionCode: 10200, iosBuild: 12 });
    expect(json.recommendedVersion).toEqual({ androidVersionCode: 10300, iosBuild: 15 });
    expect(json.featureFlags).toEqual({
      notificationsEnabled: true,
      mobileModerationEnabled: false,
      videoReportsEnabled: true,
    });

    const fixturePath = path.resolve(__dirname, '../../docs/api/fixtures/meta.v1.json');
    const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));
    expect(fixture.canonicalDomain).toBe('https://rhyvia.fishu.io.vn');
    expect(Object.keys(json).sort()).toEqual(Object.keys(fixture).sort());
  });

  it('returns active maintenance with no-store Cache-Control when maintenance_active is true', async () => {
    mockIsConfigured.mockReturnValue(true);
    mockCreateClient.mockReturnValue({
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: {
                min_android_version_code: 1,
                recommended_android_version_code: 1,
                min_ios_build: 1,
                recommended_ios_build: 1,
                maintenance_active: true,
                maintenance_message: '  Database upgrade in progress.  ',
                map_style_light_url: 'https://tiles.openfreemap.org/styles/liberty',
                map_style_dark_url: 'https://tiles.openfreemap.org/styles/dark',
                feature_flags: null,
                updated_at: '2026-12-05T00:00:00.000Z',
              },
              error: null,
            }),
          }),
        }),
      }),
    });

    const res = await GET();
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store, max-age=0');
    expect(json.maintenance).toEqual({
      active: true,
      message: 'Database upgrade in progress.',
    });
  });

  it('fails open with no-store Cache-Control when app_config row is missing or query fails, and clears stale inactive message', async () => {
    mockIsConfigured.mockReturnValue(true);

    // Missing row (data: null, error: null)
    mockCreateClient.mockReturnValueOnce({
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: null, error: null }),
          }),
        }),
      }),
    });
    const missingRes = await GET();
    const missingJson = await missingRes.json();
    expect(missingRes.status).toBe(200);
    expect(missingRes.headers.get('Cache-Control')).toBe('no-store, max-age=0');
    expect(missingJson.maintenance).toEqual({ active: false, message: null });

    // Query error
    mockCreateClient.mockReturnValueOnce({
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: null, error: { message: 'db down' } }),
          }),
        }),
      }),
    });
    const errRes = await GET();
    const errJson = await errRes.json();
    expect(errRes.status).toBe(200);
    expect(errRes.headers.get('Cache-Control')).toBe('no-store, max-age=0');
    expect(errJson.maintenance).toEqual({ active: false, message: null });

    // Thrown network error
    mockCreateClient.mockImplementationOnce(() => {
      throw new Error('network down');
    });
    const throwRes = await GET();
    const throwJson = await throwRes.json();
    expect(throwRes.status).toBe(200);
    expect(throwRes.headers.get('Cache-Control')).toBe('no-store, max-age=0');
    expect(throwJson.maintenance).toEqual({ active: false, message: null });

    // Inactive maintenance clears stale DB message and preserves public cache header
    mockCreateClient.mockReturnValueOnce({
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: {
                min_android_version_code: 1,
                recommended_android_version_code: 1,
                min_ios_build: 1,
                recommended_ios_build: 1,
                maintenance_active: false,
                maintenance_message: 'Old stale message',
                map_style_light_url: 'https://tiles.openfreemap.org/styles/liberty',
                map_style_dark_url: 'https://tiles.openfreemap.org/styles/dark',
                feature_flags: null,
                updated_at: '2026-12-05T00:00:00.000Z',
              },
              error: null,
            }),
          }),
        }),
      }),
    });
    const inactiveRes = await GET();
    const inactiveJson = await inactiveRes.json();
    expect(inactiveRes.status).toBe(200);
    expect(inactiveRes.headers.get('Cache-Control')).toContain('s-maxage=60');
    expect(inactiveJson.maintenance).toEqual({ active: false, message: null });
  });

  it('sets private no-store + Vary: Cookie on all authenticated requests including normal, error, and unconfigured responses', async () => {
    const authReq = () =>
      new Request('https://rhyvia.app/api/v1/meta', {
        headers: { cookie: 'theme=dark; sb-prod-auth-token=jwt' },
      });

    // 1. Unconfigured + auth cookie
    mockIsConfigured.mockReturnValue(false);
    const unconfRes = await GET(authReq());
    expect(unconfRes.status).toBe(200);
    expect(unconfRes.headers.get('Cache-Control')).toBe('private, no-store, max-age=0');
    expect(unconfRes.headers.get('Vary')).toContain('Cookie');

    // 2. Normal healthy response + auth cookie
    mockIsConfigured.mockReturnValue(true);
    mockCreateClient.mockReturnValueOnce({
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: {
                min_android_version_code: 1,
                recommended_android_version_code: 1,
                min_ios_build: 1,
                recommended_ios_build: 1,
                maintenance_active: false,
                maintenance_message: null,
                map_style_light_url: 'https://tiles.openfreemap.org/styles/liberty',
                map_style_dark_url: 'https://tiles.openfreemap.org/styles/dark',
                feature_flags: null,
                updated_at: '2026-12-05T00:00:00.000Z',
              },
              error: null,
            }),
          }),
        }),
      }),
    });
    const okRes = await GET(authReq());
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get('Cache-Control')).toBe('private, no-store, max-age=0');
    expect(okRes.headers.get('Vary')).toContain('Cookie');

    // 3. Query error + auth cookie
    mockCreateClient.mockReturnValueOnce({
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: null, error: { message: 'db down' } }),
          }),
        }),
      }),
    });
    const errRes = await GET(authReq());
    expect(errRes.status).toBe(200);
    expect(errRes.headers.get('Cache-Control')).toBe('private, no-store, max-age=0');
    expect(errRes.headers.get('Vary')).toContain('Cookie');

    // 4. Anonymous request with unexpected query-string cache-buster -> no-store (never public CDN cached)
    mockCreateClient.mockReturnValueOnce({
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: {
                min_android_version_code: 1,
                recommended_android_version_code: 1,
                min_ios_build: 1,
                recommended_ios_build: 1,
                maintenance_active: false,
                maintenance_message: null,
                map_style_light_url: 'https://tiles.openfreemap.org/styles/liberty',
                map_style_dark_url: 'https://tiles.openfreemap.org/styles/dark',
                feature_flags: null,
                updated_at: '2026-12-05T00:00:00.000Z',
              },
              error: null,
            }),
          }),
        }),
      }),
    });
    const queryBustRes = await GET(new Request('https://rhyvia.app/api/v1/meta?cb=12345'));
    expect(queryBustRes.status).toBe(200);
    expect(queryBustRes.headers.get('Cache-Control')).toBe('no-store, max-age=0');

    // 5. Anonymous request with empty-segment query string (?&&&) -> no-store
    mockCreateClient.mockReturnValueOnce({
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: {
                min_android_version_code: 1,
                recommended_android_version_code: 1,
                min_ios_build: 1,
                recommended_ios_build: 1,
                maintenance_active: false,
                maintenance_message: null,
                map_style_light_url: 'https://tiles.openfreemap.org/styles/liberty',
                map_style_dark_url: 'https://tiles.openfreemap.org/styles/dark',
                feature_flags: null,
                updated_at: '2026-12-05T00:00:00.000Z',
              },
              error: null,
            }),
          }),
        }),
      }),
    });
    const emptyQueryBustRes = await GET(new Request('https://rhyvia.app/api/v1/meta?&&&'));
    expect(emptyQueryBustRes.status).toBe(200);
    expect(emptyQueryBustRes.headers.get('Cache-Control')).toBe('no-store, max-age=0');
  });

  it('fails closed to no-store (and private no-store + Vary: Cookie when authenticated) when request.url cannot be parsed', async () => {
    mockIsConfigured.mockReturnValue(true);

    const makeOkConfigClient = () => ({
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: {
                min_android_version_code: 1,
                recommended_android_version_code: 1,
                min_ios_build: 1,
                recommended_ios_build: 1,
                maintenance_active: false,
                maintenance_message: null,
                map_style_light_url: 'https://tiles.openfreemap.org/styles/liberty',
                map_style_dark_url: 'https://tiles.openfreemap.org/styles/dark',
                feature_flags: null,
                updated_at: '2026-12-05T00:00:00.000Z',
              },
              error: null,
            }),
          }),
        }),
      }),
    });

    // 1. Anonymous request with malformed URL (no '?' so it reaches new URL() catch fallback)
    mockCreateClient.mockReturnValueOnce(makeOkConfigClient());
    const anonMalformedReq = {
      url: 'not-a-valid-url',
      headers: new Headers(),
    } as unknown as Request;
    const anonRes = await GET(anonMalformedReq);
    expect(anonRes.status).toBe(200);
    expect(anonRes.headers.get('Cache-Control')).toBe('no-store, max-age=0');
    expect(anonRes.headers.get('X-Request-Id')).toBeTruthy();

    // 2. Authenticated request with malformed URL -> private, no-store + Vary: Cookie
    mockCreateClient.mockReturnValueOnce(makeOkConfigClient());
    const authedMalformedReq = {
      url: 'not-a-valid-url',
      headers: new Headers({ cookie: 'sb-rhyvia-auth-token=secret-jwt' }),
    } as unknown as Request;
    const authedRes = await GET(authedMalformedReq);
    expect(authedRes.status).toBe(200);
    expect(authedRes.headers.get('Cache-Control')).toBe('private, no-store, max-age=0');
    expect(authedRes.headers.get('Vary')).toContain('Cookie');
    expect(authedRes.headers.get('X-Request-Id')).toBeTruthy();
  });
});
