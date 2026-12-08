// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { evaluateRouteAccess, normalizeRoutePathname } from '@/lib/auth/route-policy';
import {
  DEFAULT_MAINTENANCE_MESSAGE,
  evaluateMaintenanceGate,
  isMaintenanceExemptPath,
  MAINTENANCE_NO_STORE_CACHE_CONTROL,
  MAINTENANCE_PAGE_HEADER,
  MAX_MAINTENANCE_MESSAGE_LENGTH,
  normalizeMaintenanceMessage,
  parseMaintenanceRow,
} from '@/lib/maintenance/status';
import {
  getCachedMaintenanceState,
  getMaintenanceState,
  readMaintenanceState,
  resetMaintenanceStateCacheForTests,
  type AppConfigQueryClient,
} from '@/lib/maintenance/server';
import { PRIVATE_NO_STORE_CACHE_CONTROL } from '@/lib/security/cache';

const mockCreateServerClient = vi.fn();
const mockGetServerSupabaseClient = vi.fn();
const mockCreatePublicSupabaseClient = vi.fn();

vi.mock('@supabase/ssr', () => ({
  createServerClient: (...args: unknown[]) => mockCreateServerClient(...args),
}));

vi.mock('@/lib/supabase/server', () => ({
  createServerSupabaseClient: (...args: unknown[]) => mockGetServerSupabaseClient(...args),
}));

vi.mock('@/lib/supabase/public', () => ({
  createPublicSupabaseClient: (...args: unknown[]) => mockCreatePublicSupabaseClient(...args),
}));

vi.mock('@/lib/security/turnstile', () => ({
  verifyTurnstileToken: async () => ({ ok: true, hostname: 'rhyvia.app', action: 'register' }),
}));

vi.mock('next/headers', () => ({
  headers: async () => new Headers(),
}));

import {
  SESSION_REFRESH_BUFFER_SECONDS,
  shouldRefreshSupabaseSessionCookie,
  updateSessionAndGuard,
} from '@/lib/supabase/middleware';
import { requestPasswordResetAction, signUpWithEmailAction } from '@/actions/auth';

function makeAppConfigClient(
  result:
    | { data: { maintenance_active?: boolean | null; maintenance_message?: string | null } | null; error: unknown }
    | { throwError: Error }
): AppConfigQueryClient {
  return {
    from: (table: string) => {
      expect(table).toBe('app_config');
      return {
        select: (cols: string) => {
          expect(cols).toContain('maintenance_active');
          expect(cols).toContain('maintenance_message');
          return {
            eq: (col: string, val: unknown) => {
              expect(col).toBe('id');
              expect(val).toBe(1);
              return {
                maybeSingle: async () => {
                  if ('throwError' in result) {
                    throw result.throwError;
                  }
                  return result;
                },
              };
            },
          };
        },
      };
    },
  } as unknown as AppConfigQueryClient;
}

describe('lib/maintenance/status & canonical route normalization', () => {
  it('normalizes paths consistently across route policy and maintenance gate', () => {
    expect(normalizeRoutePathname('//API//Songs/')).toBe('/api/songs');
    expect(normalizeRoutePathname('/MOD/')).toBe('/mod');
    expect(normalizeRoutePathname('/PROFILE')).toBe('/profile');
    expect(normalizeRoutePathname('///')).toBe('/');

    expect(evaluateRouteAccess('/MOD', null)).toEqual({
      allow: false,
      redirectTo: '/auth/login?next=%2FMOD',
      reason: 'unauthenticated',
    });
    expect(evaluateRouteAccess('/PROFILE', null)).toEqual({
      allow: false,
      redirectTo: '/auth/login?next=%2FPROFILE',
      reason: 'unauthenticated',
    });
  });

  it('normalizes maintenance messages by trimming, stripping control chars, and bounding length', () => {
    expect(normalizeMaintenanceMessage(null)).toBeNull();
    expect(normalizeMaintenanceMessage(undefined)).toBeNull();
    expect(normalizeMaintenanceMessage('   \n\t  ')).toBeNull();
    expect(normalizeMaintenanceMessage('  Upgrading database\u0000\u0007 now.  ')).toBe(
      'Upgrading database now.'
    );
    const oversized = 'a'.repeat(MAX_MAINTENANCE_MESSAGE_LENGTH + 40);
    expect(normalizeMaintenanceMessage(oversized)).toHaveLength(MAX_MAINTENANCE_MESSAGE_LENGTH);
  });

  it('parses app_config rows cleanly and clears stale message when disabled', () => {
    expect(parseMaintenanceRow(null)).toEqual({ active: false, message: null });
    expect(parseMaintenanceRow(undefined)).toEqual({ active: false, message: null });
    expect(
      parseMaintenanceRow({
        maintenance_active: false,
        maintenance_message: 'Old message that should not leak',
      })
    ).toEqual({ active: false, message: null });
    expect(
      parseMaintenanceRow({
        maintenance_active: true,
        maintenance_message: '  Scheduled upgrade in progress.  ',
      })
    ).toEqual({ active: true, message: 'Scheduled upgrade in progress.' });
    expect(
      parseMaintenanceRow({
        maintenance_active: true,
        maintenance_message: '   ',
      })
    ).toEqual({ active: true, message: null });
  });

  it('exempts exact legal, account-deletion, sign-in, profile, and operational paths without over-matching', () => {
    for (const exempt of [
      '/privacy',
      '/privacy/',
      '/PRIVACY',
      '/terms',
      '/account/delete',
      '/profile',
      '/auth/login',
      '/auth/callback',
      '/.well-known/apple-app-site-association',
      '/.well-known/assetlinks.json',
      '/api/v1/meta',
      '/api/v1/media/internal/outbox-drain',
    ]) {
      expect(isMaintenanceExemptPath(exempt), `${exempt} should be exempt`).toBe(true);
    }

    for (const gated of [
      '/',
      '/map',
      '/songs',
      '/forum',
      '/forum/123',
      '/venues/round1-shinjuku',
      '/venues/new',
      '/mod',
      '/maintenance',
      '/auth/register',
      '/auth/reset-password',
      '/privacy/nonexistent',
      '/privacy-evil',
      '/terms/extra',
      '/account/other',
      '/profiles',
      '/accountant',
      '/api/songs',
      '//api/songs',
      '/api/geocode',
      '/api/venues/nearby',
      '/api/v1/media/upload-authorizations',
    ]) {
      expect(isMaintenanceExemptPath(gated), `${gated} should NOT be exempt`).toBe(false);
    }
  });

  it('evaluates maintenance gate for GET, POST/Next-Action, direct /maintenance, APIs, and roles', () => {
    const inactive = { active: false, message: null };
    const active = { active: true, message: 'DB maintenance' };

    expect(evaluateMaintenanceGate('/map', inactive, null)).toEqual({ action: 'allow' });
    expect(evaluateMaintenanceGate('/api/songs', inactive, null)).toEqual({ action: 'allow' });

    // Non-exempt GET pages and direct /maintenance rewrite to 503 maintenance; APIs return 503 JSON.
    expect(evaluateMaintenanceGate('/', active, null)).toEqual({ action: 'rewrite_maintenance' });
    expect(evaluateMaintenanceGate('/map', active, null)).toEqual({ action: 'rewrite_maintenance' });
    expect(evaluateMaintenanceGate('/maintenance', active, null)).toEqual({
      action: 'rewrite_maintenance',
    });
    expect(evaluateMaintenanceGate('/auth/register', active, null)).toEqual({
      action: 'rewrite_maintenance',
    });
    expect(evaluateMaintenanceGate('/auth/reset-password', active, null)).toEqual({
      action: 'rewrite_maintenance',
    });
    expect(evaluateMaintenanceGate('/api/songs', active, null)).toEqual({ action: 'api_unavailable' });
    expect(evaluateMaintenanceGate('//api/songs', active, null)).toEqual({
      action: 'api_unavailable',
    });

    // POST and Next-Action requests NEVER rewrite into /maintenance (prevents handleAction forwarding loop).
    for (const path of ['/forum', '/venues/new', '/profile', '/privacy', '/terms', '/account/delete', '/maintenance', '/mod']) {
      expect(
        evaluateMaintenanceGate(path, active, null, { method: 'POST', hasNextActionHeader: true }),
        `POST+Next-Action on ${path} must fail with api_unavailable`
      ).toEqual({ action: 'api_unavailable' });
      expect(
        evaluateMaintenanceGate(path, active, null, { method: 'POST' }),
        `POST on ${path} must fail with api_unavailable`
      ).toEqual({ action: 'api_unavailable' });
    }

    // Operational worker POST and /auth/login POST stay reachable during maintenance.
    expect(
      evaluateMaintenanceGate('/api/v1/media/internal/outbox-drain', active, null, {
        method: 'POST',
      })
    ).toEqual({ action: 'allow' });
    expect(
      evaluateMaintenanceGate('/auth/login', active, null, {
        method: 'POST',
        hasNextActionHeader: true,
      })
    ).toEqual({ action: 'allow' });

    // Exempt GET paths stay reachable.
    expect(evaluateMaintenanceGate('/privacy', active, null)).toEqual({ action: 'allow' });
    expect(evaluateMaintenanceGate('/terms', active, null)).toEqual({ action: 'allow' });
    expect(evaluateMaintenanceGate('/account/delete', active, null)).toEqual({ action: 'allow' });
    expect(evaluateMaintenanceGate('/auth/login', active, null)).toEqual({ action: 'allow' });
    expect(evaluateMaintenanceGate('/auth/callback', active, null)).toEqual({ action: 'allow' });
    expect(evaluateMaintenanceGate('/api/v1/meta', active, null)).toEqual({ action: 'allow' });

    // Unauthenticated operator navigating to /mod or /MOD passes to auth redirect.
    expect(evaluateMaintenanceGate('/mod', active, null)).toEqual({ action: 'allow' });
    expect(evaluateMaintenanceGate('/MOD', active, null)).toEqual({ action: 'allow' });

    // Active non-banned admin bypasses gate across web, API, and Server Actions.
    const activeAdmin = { authenticated: true, role: 'admin' as const, isBanned: false };
    expect(evaluateMaintenanceGate('/map', active, activeAdmin)).toEqual({ action: 'allow' });
    expect(evaluateMaintenanceGate('/mod', active, activeAdmin)).toEqual({ action: 'allow' });
    expect(
      evaluateMaintenanceGate('/mod', active, activeAdmin, {
        method: 'POST',
        hasNextActionHeader: true,
      })
    ).toEqual({ action: 'allow' });

    // Banned admin and active moderator do NOT get admin maintenance bypass.
    const bannedAdmin = { authenticated: true, role: 'admin' as const, isBanned: true };
    const activeMod = { authenticated: true, role: 'moderator' as const, isBanned: false };
    expect(evaluateMaintenanceGate('/map', active, bannedAdmin)).toEqual({
      action: 'rewrite_maintenance',
    });
    expect(evaluateMaintenanceGate('/mod', active, bannedAdmin)).toEqual({
      action: 'rewrite_maintenance',
    });
    expect(evaluateMaintenanceGate('/mod', active, activeMod)).toEqual({
      action: 'rewrite_maintenance',
    });
  });
});

describe('lib/maintenance/server & auth write guards', () => {
  const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const prevKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    if (prevUrl !== undefined) process.env.NEXT_PUBLIC_SUPABASE_URL = prevUrl;
    else delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    if (prevKey !== undefined) process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = prevKey;
    else delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  });

  it('reads active maintenance state from app_config id=1', async () => {
    const client = makeAppConfigClient({
      data: { maintenance_active: true, maintenance_message: 'Applying schema updates.' },
      error: null,
    });
    await expect(readMaintenanceState(client)).resolves.toEqual({
      active: true,
      message: 'Applying schema updates.',
    });
  });

  it('returns inactive state when disabled, missing row, DB error, thrown error, or null client', async () => {
    await expect(readMaintenanceState(null)).resolves.toEqual({ active: false, message: null });
    await expect(
      readMaintenanceState(
        makeAppConfigClient({
          data: { maintenance_active: false, maintenance_message: 'ignored' },
          error: null,
        })
      )
    ).resolves.toEqual({ active: false, message: null });
    await expect(
      readMaintenanceState(makeAppConfigClient({ data: null, error: null }))
    ).resolves.toEqual({ active: false, message: null });
    await expect(
      readMaintenanceState(makeAppConfigClient({ data: null, error: { message: 'timeout' } }))
    ).resolves.toEqual({ active: false, message: null });
    await expect(
      readMaintenanceState(makeAppConfigClient({ throwError: new Error('ENOTFOUND') }))
    ).resolves.toEqual({ active: false, message: null });
  });

  it('short-circuits getMaintenanceState when Supabase is unconfigured and fails open on client errors', async () => {
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    await expect(getMaintenanceState()).resolves.toEqual({ active: false, message: null });
    expect(mockCreatePublicSupabaseClient).not.toHaveBeenCalled();

    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-key';
    mockCreatePublicSupabaseClient.mockImplementationOnce(() => {
      throw new Error('public client unavailable');
    });
    await expect(getMaintenanceState()).resolves.toEqual({ active: false, message: null });
  });

  it('blocks signUpWithEmailAction and requestPasswordResetAction during active maintenance via cookie-less public client', async () => {
    const signUpSpy = vi.fn();
    const resetSpy = vi.fn();
    const serverFromSpy = vi.fn();
    mockCreatePublicSupabaseClient.mockReturnValue({
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: { maintenance_active: true, maintenance_message: 'Account writes paused.' },
              error: null,
            }),
          }),
        }),
      }),
    });
    mockGetServerSupabaseClient.mockResolvedValue({
      from: serverFromSpy,
      auth: {
        signUp: signUpSpy,
        resetPasswordForEmail: resetSpy,
      },
    });

    const regForm = new FormData();
    regForm.set('email', 'player@example.com');
    regForm.set('password', 'StrongPass123!');
    regForm.set('username', 'player_one');
    const regResult = await signUpWithEmailAction(null, regForm);
    expect(regResult).toEqual({
      ok: false,
      code: 'FORBIDDEN',
      message: 'Account writes paused.',
    });
    expect(signUpSpy).not.toHaveBeenCalled();
    expect(serverFromSpy).not.toHaveBeenCalled();

    const resetForm = new FormData();
    resetForm.set('email', 'player@example.com');
    const resetResult = await requestPasswordResetAction(null, resetForm);
    expect(resetResult).toEqual({
      ok: false,
      code: 'FORBIDDEN',
      message: 'Account writes paused.',
    });
    expect(resetSpy).not.toHaveBeenCalled();
    expect(serverFromSpy).not.toHaveBeenCalled();
  });

  it('coalesces concurrent getCachedMaintenanceState reads after cache expiry to prevent stampedes', async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-key';
    resetMaintenanceStateCacheForTests({ enableCache: true });

    let resolveQuery!: (val: {
      data: { maintenance_active: boolean; maintenance_message: string | null };
      error: null;
    }) => void;
    const maybeSingleSpy = vi.fn(
      () =>
        new Promise<{
          data: { maintenance_active: boolean; maintenance_message: string | null };
          error: null;
        }>((resolve) => {
          resolveQuery = resolve;
        })
    );
    mockCreatePublicSupabaseClient.mockReturnValue({
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: maybeSingleSpy,
          }),
        }),
      }),
    });

    const now = () => 2_000_000;
    const p1 = getCachedMaintenanceState({ now });
    const p2 = getCachedMaintenanceState({ now });
    const p3 = getCachedMaintenanceState({ now });

    expect(maybeSingleSpy).toHaveBeenCalledTimes(1);
    resolveQuery({
      data: { maintenance_active: true, maintenance_message: 'Coalesced window' },
      error: null,
    });

    const results = await Promise.all([p1, p2, p3]);
    expect(results).toEqual([
      { active: true, message: 'Coalesced window' },
      { active: true, message: 'Coalesced window' },
      { active: true, message: 'Coalesced window' },
    ]);
    resetMaintenanceStateCacheForTests();
  });
});

describe('updateSessionAndGuard maintenance enforcement', () => {
  const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const prevKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-key';
  });

  afterEach(() => {
    if (prevUrl !== undefined) process.env.NEXT_PUBLIC_SUPABASE_URL = prevUrl;
    else delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    if (prevKey !== undefined) process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = prevKey;
    else delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  });

  function mockMiddlewareSupabase(opts: {
    user?: { id: string } | null;
    profile?: { role: 'user' | 'moderator' | 'admin'; is_banned: boolean } | null;
    appConfig?: { maintenance_active: boolean; maintenance_message: string | null } | null;
    appConfigError?: unknown;
    throwAppConfig?: Error;
    refreshCookies?: Array<{ name: string; value: string }>;
  }) {
    mockCreatePublicSupabaseClient.mockReturnValue({
      from: (table: string) => {
        if (table === 'app_config') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => {
                  if (opts.throwAppConfig) throw opts.throwAppConfig;
                  return { data: opts.appConfig ?? null, error: opts.appConfigError ?? null };
                },
              }),
            }),
          };
        }
        throw new Error(`Unexpected public table ${table}`);
      },
    });

    mockCreateServerClient.mockImplementation(
      (
        _url: string,
        _key: string,
        config: {
          cookies: {
            setAll: (items: Array<{ name: string; value: string }>) => void;
          };
        }
      ) => ({
        auth: {
          getUser: async () => {
            if (opts.refreshCookies?.length) {
              config.cookies.setAll(opts.refreshCookies);
            }
            return { data: { user: opts.user ?? null } };
          },
        },
        from: (table: string) => {
          if (table === 'app_config') {
            return {
              select: () => ({
                eq: () => ({
                  maybeSingle: async () => {
                    if (opts.throwAppConfig) throw opts.throwAppConfig;
                    return { data: opts.appConfig ?? null, error: opts.appConfigError ?? null };
                  },
                }),
              }),
            };
          }
          if (table === 'profiles') {
            return {
              select: () => ({
                eq: () => ({
                  maybeSingle: async () => ({ data: opts.profile ?? null, error: null }),
                }),
              }),
            };
          }
          throw new Error(`Unexpected table ${table}`);
        },
      })
    );
  }

  it('rewrites non-exempt GET pages and direct /maintenance to 503 with internal banner-suppression header', async () => {
    mockMiddlewareSupabase({
      user: null,
      appConfig: { maintenance_active: true, maintenance_message: 'Planned service window.' },
    });

    for (const url of ['https://rhyvia.app/map', 'https://rhyvia.app/maintenance']) {
      const res = await updateSessionAndGuard(new NextRequest(url));
      expect(res.status).toBe(503);
      expect(res.headers.get('x-middleware-rewrite')).toBe('https://rhyvia.app/maintenance');
      expect(res.headers.get(`x-middleware-request-${MAINTENANCE_PAGE_HEADER}`)).toBe('1');
      expect(res.headers.get('Cache-Control')).toBe(MAINTENANCE_NO_STORE_CACHE_CONTROL);
      expect(res.headers.get('Vary')).toContain('Cookie');
    }
  });

  it('propagates refreshed Supabase cookies to both Set-Cookie and downstream RSC request headers on 503', async () => {
    mockMiddlewareSupabase({
      user: { id: 'user-1' },
      profile: { role: 'user', is_banned: false },
      appConfig: { maintenance_active: true, maintenance_message: 'Maintenance active.' },
      refreshCookies: [{ name: 'sb-test-auth-token', value: 'refreshed-jwt' }],
    });

    const pageRes = await updateSessionAndGuard(
      new NextRequest('https://rhyvia.app/map', {
        headers: { cookie: 'sb-test-auth-token=existing-jwt' },
      })
    );
    expect(pageRes.status).toBe(503);
    expect(pageRes.cookies.get('sb-test-auth-token')?.value).toBe('refreshed-jwt');
    expect(pageRes.headers.get('x-middleware-request-cookie')).toContain(
      'sb-test-auth-token=refreshed-jwt'
    );
    expect(pageRes.headers.get('Cache-Control')).toBe(PRIVATE_NO_STORE_CACHE_CONTROL);

    const apiRes = await updateSessionAndGuard(
      new NextRequest('https://rhyvia.app/forum', {
        method: 'POST',
        headers: {
          'next-action': 'action-id-123',
          cookie: 'sb-test-auth-token=existing-jwt',
        },
      })
    );
    expect(apiRes.status).toBe(503);
    expect(apiRes.headers.get('x-middleware-rewrite')).toBeNull();
    expect(apiRes.cookies.get('sb-test-auth-token')?.value).toBe('refreshed-jwt');
    expect(apiRes.headers.get('Cache-Control')).toBe(PRIVATE_NO_STORE_CACHE_CONTROL);
  });

  it('blocks Server Action POSTs and non-exempt APIs with direct 503 JSON (never rewrites)', async () => {
    mockMiddlewareSupabase({
      user: null,
      appConfig: { maintenance_active: true, maintenance_message: null },
    });

    for (const req of [
      new NextRequest('https://rhyvia.app/api/songs'),
      new NextRequest('https://rhyvia.app//api/songs'),
      new NextRequest('https://rhyvia.app/forum', {
        method: 'POST',
        headers: { 'next-action': 'create-thread' },
      }),
      new NextRequest('https://rhyvia.app/privacy', {
        method: 'POST',
        headers: { 'next-action': 'forged-action' },
      }),
      new NextRequest('https://rhyvia.app/profile', {
        method: 'POST',
        headers: { 'next-action': 'update-profile' },
      }),
    ]) {
      const res = await updateSessionAndGuard(req);
      expect(res.status, `${req.method} ${req.url}`).toBe(503);
      expect(res.headers.get('x-middleware-rewrite')).toBeNull();
      expect(res.headers.get('Cache-Control')).toContain('no-store');
      const body = await res.json();
      expect(body).toEqual({
        error: {
          code: 'MAINTENANCE_MODE',
          message: DEFAULT_MAINTENANCE_MESSAGE,
          retryable: true,
        },
        maintenance: {
          active: true,
          message: null,
        },
      });
    }
  });

  it('preserves legal, account-deletion -> /profile?tab=security, auth login, meta, and outbox-drain while stripping spoofed headers', async () => {
    mockMiddlewareSupabase({
      user: null,
      appConfig: { maintenance_active: true, maintenance_message: 'Maintenance active.' },
    });

    const privacyRes = await updateSessionAndGuard(
      new NextRequest('https://rhyvia.app/privacy', {
        headers: { [MAINTENANCE_PAGE_HEADER]: '1' },
      })
    );
    expect(privacyRes.status).toBe(200);
    expect(privacyRes.headers.get(`x-middleware-request-${MAINTENANCE_PAGE_HEADER}`)).toBeNull();
    expect(privacyRes.headers.get('Cache-Control')).toBe(MAINTENANCE_NO_STORE_CACHE_CONTROL);

    for (const req of [
      new NextRequest('https://rhyvia.app/terms'),
      new NextRequest('https://rhyvia.app/account/delete'),
      new NextRequest('https://rhyvia.app/auth/login'),
      new NextRequest('https://rhyvia.app/auth/login', {
        method: 'POST',
        headers: { 'next-action': 'sign-in-action' },
      }),
      new NextRequest('https://rhyvia.app/api/v1/meta'),
      new NextRequest('https://rhyvia.app/api/v1/media/internal/outbox-drain', { method: 'POST' }),
    ]) {
      const res = await updateSessionAndGuard(req);
      expect(res.status, `${req.method} ${req.url} should stay accessible`).toBe(200);
      expect(res.headers.get('x-middleware-rewrite')).toBeNull();
      expect(res.headers.get('Cache-Control')).toContain('no-store');
    }

    // Unauthenticated visitor to /profile?tab=security or /MOD redirects cleanly to /auth/login.
    const profileUnauth = await updateSessionAndGuard(
      new NextRequest('https://rhyvia.app/profile?tab=security')
    );
    expect(profileUnauth.status).toBe(307);
    expect(profileUnauth.headers.get('location')).toBe(
      'https://rhyvia.app/auth/login?next=%2Fprofile%3Ftab%3Dsecurity'
    );
    expect(profileUnauth.headers.get('Cache-Control')).toBe(PRIVATE_NO_STORE_CACHE_CONTROL);

    const modUnauth = await updateSessionAndGuard(new NextRequest('https://rhyvia.app/MOD'));
    expect(modUnauth.status).toBe(307);
    expect(modUnauth.headers.get('location')).toBe('https://rhyvia.app/auth/login?next=%2FMOD');
    expect(modUnauth.headers.get('Cache-Control')).toBe(PRIVATE_NO_STORE_CACHE_CONTROL);

    // Authenticated non-admin can GET /profile?tab=security for account export/deletion.
    mockMiddlewareSupabase({
      user: { id: 'user-del' },
      profile: { role: 'user', is_banned: false },
      appConfig: { maintenance_active: true, maintenance_message: 'Maintenance active.' },
    });
    const profileAuth = await updateSessionAndGuard(
      new NextRequest('https://rhyvia.app/profile?tab=security', {
        headers: { cookie: 'sb-test-auth-token=user-jwt' },
      })
    );
    expect(profileAuth.status).toBe(200);
    expect(profileAuth.headers.get('x-middleware-rewrite')).toBeNull();
    expect(profileAuth.headers.get('Cache-Control')).toBe(PRIVATE_NO_STORE_CACHE_CONTROL);
  });

  it('allows active non-banned admins through during maintenance while blocking banned admins', async () => {
    mockMiddlewareSupabase({
      user: { id: 'admin-1' },
      profile: { role: 'admin', is_banned: false },
      appConfig: { maintenance_active: true, maintenance_message: 'Maintenance active.' },
    });

    const adminRes = await updateSessionAndGuard(
      new NextRequest('https://rhyvia.app/mod', {
        headers: { cookie: 'sb-test-auth-token=admin-jwt' },
      })
    );
    expect(adminRes.status).toBe(200);
    expect(adminRes.headers.get('x-middleware-rewrite')).toBeNull();
    expect(adminRes.headers.get('Cache-Control')).toBe(PRIVATE_NO_STORE_CACHE_CONTROL);

    // Active admin previewing /maintenance suppresses duplicate banner without 503 rewrite.
    const adminPreviewRes = await updateSessionAndGuard(
      new NextRequest('https://rhyvia.app/maintenance', {
        headers: { cookie: 'sb-test-auth-token=admin-jwt' },
      })
    );
    expect(adminPreviewRes.status).toBe(200);
    expect(adminPreviewRes.headers.get(`x-middleware-request-${MAINTENANCE_PAGE_HEADER}`)).toBe('1');

    mockMiddlewareSupabase({
      user: { id: 'admin-banned' },
      profile: { role: 'admin', is_banned: true },
      appConfig: { maintenance_active: true, maintenance_message: 'Maintenance active.' },
    });

    const bannedAdminRes = await updateSessionAndGuard(
      new NextRequest('https://rhyvia.app/map', {
        headers: { cookie: 'sb-test-auth-token=banned-admin-jwt' },
      })
    );
    expect(bannedAdminRes.status).toBe(503);
    expect(bannedAdminRes.headers.get('x-middleware-rewrite')).toBe('https://rhyvia.app/maintenance');
    expect(bannedAdminRes.headers.get('Cache-Control')).toBe(PRIVATE_NO_STORE_CACHE_CONTROL);
  });

  it('preserves normal behavior when maintenance is disabled, missing, or DB read fails', async () => {
    for (const scenario of [
      { appConfig: { maintenance_active: false, maintenance_message: null } },
      { appConfig: null },
      { appConfig: null, appConfigError: { message: 'rls error' } },
      { throwAppConfig: new Error('network error') },
    ]) {
      mockMiddlewareSupabase({ user: null, ...scenario });
      const res = await updateSessionAndGuard(new NextRequest('https://rhyvia.app/map'));
      expect(res.status).toBe(200);
      expect(res.headers.get('x-middleware-rewrite')).toBeNull();
      expect(res.headers.get('Cache-Control')).toBeNull();
    }
  });

  it('preserves prior response cookies when Supabase SSR calls setAll multiple times', async () => {
    mockCreatePublicSupabaseClient.mockReturnValue({
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: { maintenance_active: false, maintenance_message: null },
              error: null,
            }),
          }),
        }),
      }),
    });

    mockCreateServerClient.mockImplementation(
      (
        _url: string,
        _key: string,
        config: {
          cookies: {
            setAll: (items: Array<{ name: string; value: string }>) => void;
          };
        }
      ) => ({
        auth: {
          getUser: async () => {
            config.cookies.setAll([{ name: 'sb-test-auth-token.0', value: 'chunk-0' }]);
            config.cookies.setAll([{ name: 'sb-test-auth-token.1', value: 'chunk-1' }]);
            return { data: { user: { id: 'user-1' } } };
          },
        },
        from: () => ({
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: { role: 'user', is_banned: false },
                error: null,
              }),
            }),
          }),
        }),
      })
    );

    const res = await updateSessionAndGuard(
      new NextRequest('https://rhyvia.app/map', {
        headers: { cookie: 'sb-test-auth-token=old' },
      })
    );
    expect(res.status).toBe(200);
    expect(res.cookies.get('sb-test-auth-token.0')?.value).toBe('chunk-0');
    expect(res.cookies.get('sb-test-auth-token.1')?.value).toBe('chunk-1');
  });

  it('skips redundant middleware auth.getUser() on public routes with fresh session cookies while keeping protected routes, expiring cookies, and private cache headers strict', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const makeJwt = (payload: Record<string, unknown>, header: Record<string, unknown> = { alg: 'HS256', typ: 'JWT' }) => {
      const h = Buffer.from(JSON.stringify(header), 'utf8').toString('base64url');
      const p = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
      return `${h}.${p}.mock-sig`;
    };
    const encodeCookie = (payload: Record<string, unknown>) =>
      `base64-${Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')}`;

    const freshExp = nowSec + SESSION_REFRESH_BUFFER_SECONDS + 1800;
    const expiringExp = nowSec + SESSION_REFRESH_BUFFER_SECONDS - 10;

    const freshValue = encodeCookie({
      access_token: makeJwt({ sub: 'user-1', exp: freshExp }),
      expires_at: freshExp,
    });
    const expiringValue = encodeCookie({
      access_token: makeJwt({ sub: 'user-1', exp: freshExp }),
      expires_at: expiringExp,
    });
    const jwtShorterThanExpiresAt = encodeCookie({
      access_token: makeJwt({ sub: 'user-1', exp: expiringExp }),
      expires_at: freshExp,
    });
    const jwtOnlyNoExpiresAt = encodeCookie({
      access_token: makeJwt({ sub: 'user-1', exp: freshExp }),
    });
    const missingAccessToken = encodeCookie({
      expires_at: freshExp,
    });
    const nonJwtAccessToken = encodeCookie({
      access_token: 'opaque-non-jwt-token',
      expires_at: freshExp,
    });
    const emptySignatureJwt = encodeCookie({
      access_token: `${Buffer.from('{"alg":"HS256"}').toString('base64url')}.${Buffer.from(JSON.stringify({ exp: freshExp })).toString('base64url')}.`,
      expires_at: freshExp,
    });
    const whitespaceSignatureJwt = encodeCookie({
      access_token: `${Buffer.from('{"alg":"HS256"}').toString('base64url')}.${Buffer.from(JSON.stringify({ exp: freshExp })).toString('base64url')}.   `,
      expires_at: freshExp,
    });
    const nonBase64UrlSigJwt = encodeCookie({
      access_token: `${Buffer.from('{"alg":"HS256"}').toString('base64url')}.${Buffer.from(JSON.stringify({ exp: freshExp })).toString('base64url')}.!@#invalid`,
      expires_at: freshExp,
    });
    const nonNumericExpiresAt = encodeCookie({
      access_token: makeJwt({ sub: 'user-1', exp: freshExp }),
      expires_at: 'not-a-number',
    });
    const nonObjectPayloadJwt = encodeCookie({
      access_token: `${Buffer.from('{"alg":"HS256"}').toString('base64url')}.${Buffer.from('[]').toString('base64url')}.sig`,
      expires_at: freshExp,
    });
    const malformedPayloadJwt = encodeCookie({
      access_token: `${Buffer.from('{"alg":"HS256"}').toString('base64url')}.not-json-payload.sig`,
      expires_at: freshExp,
    });
    const arrayHeaderJwt = encodeCookie({
      access_token: `${Buffer.from('[]').toString('base64url')}.${Buffer.from(JSON.stringify({ exp: freshExp })).toString('base64url')}.sig`,
      expires_at: freshExp,
    });
    const missingJwtExp = encodeCookie({
      access_token: makeJwt({ sub: 'user-1' }),
      expires_at: freshExp,
    });

    // Unit checks on fail-closed JWT cookie refresh hint + min(expires_at, jwt.exp)
    expect(shouldRefreshSupabaseSessionCookie([{ name: 'sb-rhyvia-auth-token', value: freshValue }], nowSec)).toBe(false);
    expect(shouldRefreshSupabaseSessionCookie([{ name: 'sb-rhyvia-auth-token', value: jwtOnlyNoExpiresAt }], nowSec)).toBe(false);
    expect(shouldRefreshSupabaseSessionCookie([{ name: 'sb-rhyvia-auth-token-code-verifier', value: 'verifier' }], nowSec)).toBe(false);
    expect(shouldRefreshSupabaseSessionCookie([{ name: 'sb-rhyvia-auth-token', value: expiringValue }], nowSec)).toBe(true);
    expect(shouldRefreshSupabaseSessionCookie([{ name: 'sb-rhyvia-auth-token', value: jwtShorterThanExpiresAt }], nowSec)).toBe(true);
    expect(shouldRefreshSupabaseSessionCookie([{ name: 'sb-rhyvia-auth-token', value: missingAccessToken }], nowSec)).toBe(true);
    expect(shouldRefreshSupabaseSessionCookie([{ name: 'sb-rhyvia-auth-token', value: nonJwtAccessToken }], nowSec)).toBe(true);
    expect(shouldRefreshSupabaseSessionCookie([{ name: 'sb-rhyvia-auth-token', value: emptySignatureJwt }], nowSec)).toBe(true);
    expect(shouldRefreshSupabaseSessionCookie([{ name: 'sb-rhyvia-auth-token', value: whitespaceSignatureJwt }], nowSec)).toBe(true);
    expect(shouldRefreshSupabaseSessionCookie([{ name: 'sb-rhyvia-auth-token', value: nonBase64UrlSigJwt }], nowSec)).toBe(true);
    expect(shouldRefreshSupabaseSessionCookie([{ name: 'sb-rhyvia-auth-token', value: nonNumericExpiresAt }], nowSec)).toBe(true);
    expect(shouldRefreshSupabaseSessionCookie([{ name: 'sb-rhyvia-auth-token', value: nonObjectPayloadJwt }], nowSec)).toBe(true);
    expect(shouldRefreshSupabaseSessionCookie([{ name: 'sb-rhyvia-auth-token', value: malformedPayloadJwt }], nowSec)).toBe(true);
    expect(shouldRefreshSupabaseSessionCookie([{ name: 'sb-rhyvia-auth-token', value: arrayHeaderJwt }], nowSec)).toBe(true);
    expect(shouldRefreshSupabaseSessionCookie([{ name: 'sb-rhyvia-auth-token', value: missingJwtExp }], nowSec)).toBe(true);
    expect(shouldRefreshSupabaseSessionCookie([{ name: 'sb-rhyvia-auth-token', value: 'malformed-jwt' }], nowSec)).toBe(true);
    // Duplicate cookie names, duplicate chunk index, chunk gap, mixed single+chunked, & leading-zero chunk names fail closed to true
    expect(
      shouldRefreshSupabaseSessionCookie(
        [
          { name: 'sb-rhyvia-auth-token', value: freshValue },
          { name: 'sb-rhyvia-auth-token', value: freshValue },
        ],
        nowSec
      )
    ).toBe(true);
    expect(
      shouldRefreshSupabaseSessionCookie(
        [
          { name: 'sb-rhyvia-auth-token.0', value: freshValue.slice(0, 12) },
          { name: 'sb-rhyvia-auth-token.0', value: freshValue.slice(12) },
        ],
        nowSec
      )
    ).toBe(true);
    expect(
      shouldRefreshSupabaseSessionCookie(
        [
          { name: 'sb-rhyvia-auth-token.0', value: freshValue.slice(0, 12) },
          { name: 'sb-rhyvia-auth-token.2', value: freshValue.slice(12) },
        ],
        nowSec
      )
    ).toBe(true);
    expect(
      shouldRefreshSupabaseSessionCookie(
        [
          { name: 'sb-rhyvia-auth-token', value: freshValue },
          { name: 'sb-rhyvia-auth-token.0', value: freshValue },
        ],
        nowSec
      )
    ).toBe(true);
    expect(
      shouldRefreshSupabaseSessionCookie(
        [{ name: 'sb-rhyvia-auth-token.00', value: freshValue }],
        nowSec
      )
    ).toBe(true);
    expect(
      shouldRefreshSupabaseSessionCookie(
        [
          { name: 'sb-rhyvia-auth-token.0', value: freshValue.slice(0, 12) },
          { name: 'sb-rhyvia-auth-token.1', value: freshValue.slice(12) },
        ],
        nowSec
      )
    ).toBe(false);
    // Missing chunk .0 -> fail closed to true
    expect(
      shouldRefreshSupabaseSessionCookie(
        [{ name: 'sb-rhyvia-auth-token.1', value: freshValue }],
        nowSec
      )
    ).toBe(true);

    const getUserSpy = vi.fn(async () => ({ data: { user: { id: 'user-1' } } }));
    const profileQuerySpy = vi.fn(async () => ({
      data: { role: 'user', is_banned: false },
      error: null,
    }));

    mockCreatePublicSupabaseClient.mockReturnValue({
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: { maintenance_active: false, maintenance_message: null },
              error: null,
            }),
          }),
        }),
      }),
    });
    mockCreateServerClient.mockImplementation(() => ({
      auth: { getUser: getUserSpy },
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: profileQuerySpy,
          }),
        }),
      }),
    }));

    // 1. Fresh cookie on public /songs & cookie-less /api/v1/meta -> skips middleware auth.getUser(),
    //    but STILL enforces private, no-store + Vary: Cookie.
    for (const url of ['https://rhyvia.app/songs', 'https://rhyvia.app/api/v1/meta']) {
      const res = await updateSessionAndGuard(
        new NextRequest(url, {
          headers: { cookie: `sb-rhyvia-auth-token=${freshValue}` },
        })
      );
      expect(res.status, url).toBe(200);
      expect(res.headers.get('Cache-Control'), url).toBe(PRIVATE_NO_STORE_CACHE_CONTROL);
      expect(res.headers.get('Vary'), url).toContain('Cookie');
    }
    expect(getUserSpy).not.toHaveBeenCalled();
    expect(profileQuerySpy).not.toHaveBeenCalled();

    // 2. Near-expiry cookie on /songs -> runs auth.getUser() to refresh cookies without extra profiles query.
    const refreshRes = await updateSessionAndGuard(
      new NextRequest('https://rhyvia.app/songs', {
        headers: { cookie: `sb-rhyvia-auth-token=${expiringValue}` },
      })
    );
    expect(refreshRes.status).toBe(200);
    expect(getUserSpy).toHaveBeenCalledTimes(1);
    expect(profileQuerySpy).not.toHaveBeenCalled();

    // 3. Protected /mod with fresh cookie -> ALWAYS runs auth.getUser() + profiles and redirects non-mod.
    const modRes = await updateSessionAndGuard(
      new NextRequest('https://rhyvia.app/mod', {
        headers: { cookie: `sb-rhyvia-auth-token=${freshValue}` },
      })
    );
    expect(modRes.status).toBe(307);
    expect(modRes.headers.get('location')).toBe('https://rhyvia.app/map');
    expect(getUserSpy).toHaveBeenCalledTimes(2);
    expect(profileQuerySpy).toHaveBeenCalledTimes(1);
  });
});
