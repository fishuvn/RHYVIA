// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  deleteAccountFromBrowser,
  exportAccountDataFromBrowser,
} from '@/lib/account/client';
import { deleteMediaWithM8Lifecycle } from '@/lib/media/client';

const mockGetCurrentUserWithProfile = vi.fn();
const mockCreateServerSupabaseClient = vi.fn();
const mockRedirect = vi.fn();
const mockRevalidatePath = vi.fn();

vi.mock('@/lib/supabase/server', () => ({
  getCurrentUserWithProfile: (...args: unknown[]) => mockGetCurrentUserWithProfile(...args),
  createServerSupabaseClient: (...args: unknown[]) => mockCreateServerSupabaseClient(...args),
}));

vi.mock('next/navigation', () => ({
  redirect: (target: string) => {
    mockRedirect(target);
    throw new Error(`NEXT_REDIRECT:${target}`);
  },
}));

vi.mock('next/cache', () => ({
  revalidatePath: (...args: unknown[]) => mockRevalidatePath(...args),
  updateTag: vi.fn(),
  revalidateTag: vi.fn(),
  unstable_cache: <T extends (...args: unknown[]) => unknown>(fn: T) => fn,
}));

vi.mock('@/lib/security/turnstile', () => ({
  extractTrustedClientIp: () => undefined,
  verifyTurnstileToken: async () => ({ ok: true, hostname: 'rhyvia.app', action: 'problem_report' }),
}));

vi.mock('next/headers', () => ({
  headers: async () => new Headers(),
}));

import { signOutAllSessionsAction } from '@/actions/profile';
import { submitProblemReportAction } from '@/actions/reports';

const TEST_ENV = {
  supabaseUrl: 'https://example.supabase.co',
  supabaseAnonKey: 'anon-public-key',
};

function makeBrowserSupabase(options: {
  accessToken?: string | null;
  userId?: string;
  signOutSpy?: ReturnType<typeof vi.fn>;
}) {
  const signOut = options.signOutSpy ?? vi.fn().mockResolvedValue({ error: null });
  return {
    auth: {
      getSession: vi.fn().mockResolvedValue({
        data: {
          session:
            options.accessToken === null
              ? null
              : {
                  access_token: options.accessToken ?? 'user-jwt-token',
                  user: { id: options.userId ?? '11111111-1111-4111-8111-111111111111' },
                },
        },
        error: null,
      }),
      signOut,
    },
  } as unknown as SupabaseClient;
}

describe('Gate E A3.1 — Web self-service account export & deletion client', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('calls account-export with user JWT + anon key only (zero service_role) and surfaces truncatedTables', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          schemaVersion: '2026-12-01.v1',
          exportedAt: '2026-12-05T00:00:00.000Z',
          user: { id: '11111111-1111-4111-8111-111111111111', email: 'player@example.com' },
          data: {
            profile: { id: '11111111-1111-4111-8111-111111111111', username: 'player' },
            problemReports: [],
            venueChangeRequests: [],
            venuePhotos: [],
            forumThreads: [],
            forumPosts: [],
            forumVotes: [],
            notifications: [],
            notificationPreferences: null,
            registeredDevices: [],
            truncatedTables: ['forumPosts'],
          },
        }),
        {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            'Content-Disposition': 'attachment; filename="rhyvia-account-export-11111111.json"',
          },
        }
      )
    );

    const res = await exportAccountDataFromBrowser({
      supabase: makeBrowserSupabase({}),
      fetchImpl: fetchMock,
      env: TEST_ENV,
    });

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.filename).toBe('rhyvia-account-export-11111111.json');
      expect(res.truncatedTables).toEqual(['forumPosts']);
    }

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://example.supabase.co/functions/v1/account-export');
    const headers = init?.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer user-jwt-token');
    expect(headers.apikey).toBe('anon-public-key');
    expect(JSON.stringify(headers).toLowerCase()).not.toContain('service_role');
  });

  it('fails closed on missing session, unconfigured env, 403 staging guard, 409 sole admin, and 502 retryable cleanup', async () => {
    const noSession = await exportAccountDataFromBrowser({
      supabase: makeBrowserSupabase({ accessToken: null }),
      env: TEST_ENV,
    });
    expect(noSession).toMatchObject({ ok: false, code: 'UNAUTHENTICATED', status: 401 });

    const unconfigured = await exportAccountDataFromBrowser({
      supabase: null,
      env: { supabaseUrl: null, supabaseAnonKey: null },
    });
    expect(unconfigured).toMatchObject({ ok: false, code: 'UNCONFIGURED', status: 503 });

    const fetchSpy = vi.fn<typeof fetch>();
    const badConfirm = await deleteAccountFromBrowser('delete', {
      supabase: makeBrowserSupabase({}),
      fetchImpl: fetchSpy,
      env: TEST_ENV,
    });
    expect(badConfirm).toMatchObject({ ok: false, code: 'VALIDATION_ERROR', status: 400 });
    expect(fetchSpy).not.toHaveBeenCalled();

    const soleAdminSignOut = vi.fn();
    const soleAdmin = await deleteAccountFromBrowser('DELETE', {
      supabase: makeBrowserSupabase({ signOutSpy: soleAdminSignOut }),
      fetchImpl: vi.fn<typeof fetch>().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: 'SOLE_ADMIN_BLOCKED',
            message: 'Assign another active admin before deleting the sole admin account.',
            retryable: false,
          }),
          { status: 409 }
        )
      ),
      env: TEST_ENV,
    });
    expect(soleAdmin).toMatchObject({
      ok: false,
      code: 'SOLE_ADMIN_BLOCKED',
      status: 409,
      retryable: false,
    });
    expect(soleAdminSignOut).not.toHaveBeenCalled();

    const stagingBlocked = await deleteAccountFromBrowser('DELETE', {
      supabase: makeBrowserSupabase({}),
      fetchImpl: vi.fn<typeof fetch>().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: 'STAGING_ACCOUNT_ACTION_BLOCKED',
            message: 'Account lifecycle action is blocked from this staging origin.',
            retryable: false,
          }),
          { status: 403 }
        )
      ),
      env: TEST_ENV,
    });
    expect(stagingBlocked).toMatchObject({
      ok: false,
      code: 'STAGING_ACCOUNT_ACTION_BLOCKED',
      status: 403,
      retryable: false,
    });

    const exportNetErr = await exportAccountDataFromBrowser({
      supabase: makeBrowserSupabase({}),
      fetchImpl: vi.fn<typeof fetch>().mockRejectedValue(new Error('offline')),
      env: TEST_ENV,
    });
    expect(exportNetErr).toMatchObject({ ok: false, code: 'NETWORK_ERROR', status: 0 });

    const deleteNetErr = await deleteAccountFromBrowser('DELETE', {
      supabase: makeBrowserSupabase({}),
      fetchImpl: vi.fn<typeof fetch>().mockRejectedValue(new Error('offline')),
      env: TEST_ENV,
    });
    expect(deleteNetErr).toMatchObject({ ok: false, code: 'NETWORK_ERROR', status: 0, retryable: true });

    const partial502 = await deleteAccountFromBrowser('DELETE', {
      supabase: makeBrowserSupabase({}),
      fetchImpl: vi.fn<typeof fetch>().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: 'PARTIAL_STORAGE_CLEANUP',
            message: 'Some uploaded media could not be removed yet.',
            retryable: true,
          }),
          { status: 502 }
        )
      ),
      env: TEST_ENV,
    });
    expect(partial502).toMatchObject({
      ok: false,
      code: 'PARTIAL_STORAGE_CLEANUP',
      status: 502,
      retryable: true,
    });
  });

  it('clears local auth session after account-delete returns 200 deleted=true, verifies exact request contract, and tolerates signOut errors', async () => {
    const signOutSpy = vi.fn().mockRejectedValue(new Error('cookie already cleared'));
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          deleted: true,
          idempotent: false,
          storageRemoved: { venueMedia: 1, reportMedia: 2 },
        }),
        { status: 200 }
      )
    );
    const res = await deleteAccountFromBrowser('DELETE', {
      supabase: makeBrowserSupabase({ signOutSpy }),
      fetchImpl: fetchMock,
      env: TEST_ENV,
    });

    expect(res).toEqual({
      ok: true,
      idempotent: false,
      storageRemoved: { venueMedia: 1, reportMedia: 2 },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://example.supabase.co/functions/v1/account-delete');
    expect(init?.method).toBe('POST');
    const headers = init?.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer user-jwt-token');
    expect(headers.apikey).toBe('anon-public-key');
    expect(init?.body).toBe(JSON.stringify({ confirmation: 'DELETE' }));
    expect(signOutSpy).toHaveBeenCalledWith({ scope: 'local' });
  });

  it('rejects unsafe Content-Disposition filenames (path traversal / non-json) and falls back cleanly', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          schemaVersion: '2026-12-01.v1',
          exportedAt: '2026-12-05T00:00:00.000Z',
          user: { id: '11111111-1111-4111-8111-111111111111', email: 'player@example.com' },
          data: { truncatedTables: [] },
        }),
        {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            'Content-Disposition': 'attachment; filename="..evil.html"',
          },
        }
      )
    );
    const res = await exportAccountDataFromBrowser({
      supabase: makeBrowserSupabase({}),
      fetchImpl: fetchMock,
      env: TEST_ENV,
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.filename).toBe('rhyvia-account-export-11111111.json');
    }
  });
});

describe('Gate E A3.1 — Push-token cleanup on Web signOutAllSessionsAction', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('deletes user device_push_tokens BEFORE invoking global signOut', async () => {
    const callOrder: string[] = [];
    const deleteEq = vi.fn().mockImplementation(async (col: string, val: string) => {
      callOrder.push(`delete:${col}=${val}`);
      return { error: null };
    });
    const signOut = vi.fn().mockImplementation(async (opts: unknown) => {
      callOrder.push(`signOut:${JSON.stringify(opts)}`);
      return { error: null };
    });

    mockCreateServerSupabaseClient.mockResolvedValue({
      auth: {
        getUser: async () => ({ data: { user: { id: 'user-push-1' } } }),
        signOut,
      },
      from: (table: string) => {
        expect(table).toBe('device_push_tokens');
        return {
          delete: () => ({
            eq: deleteEq,
          }),
        };
      },
    });

    await expect(signOutAllSessionsAction()).rejects.toThrow('NEXT_REDIRECT:/auth/login');
    expect(callOrder).toEqual([
      'delete:user_id=user-push-1',
      'signOut:{"scope":"global"}',
    ]);
  });

  it('continues global signOut cleanly if device_push_tokens cleanup fails transiently', async () => {
    const signOut = vi.fn().mockResolvedValue({ error: null });
    mockCreateServerSupabaseClient.mockResolvedValue({
      auth: {
        getUser: async () => ({ data: { user: { id: 'user-push-2' } } }),
        signOut,
      },
      from: () => ({
        delete: () => ({
          eq: async () => {
            throw new Error('transient network error');
          },
        }),
      }),
    });

    await expect(signOutAllSessionsAction()).rejects.toThrow('NEXT_REDIRECT:/auth/login');
    expect(signOut).toHaveBeenCalledWith({ scope: 'global' });
  });
  it('continues global signOut cleanly if device_push_tokens returns a PostgREST error object', async () => {
    const signOut = vi.fn().mockResolvedValue({ error: null });
    mockCreateServerSupabaseClient.mockResolvedValue({
      auth: {
        getUser: async () => ({ data: { user: { id: 'user-push-3' } } }),
        signOut,
      },
      from: () => ({
        delete: () => ({
          eq: async () => ({ error: { message: 'permission denied' } }),
        }),
      }),
    });

    await expect(signOutAllSessionsAction()).rejects.toThrow('NEXT_REDIRECT:/auth/login');
    expect(signOut).toHaveBeenCalledWith({ scope: 'global' });
  });
});

describe('Gate E A3.1 — Unsubmitted media cleanup & v1 video report rejection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('issues DELETE /api/v1/media/{id} via deleteMediaWithM8Lifecycle, encodes IDs, rejects empty IDs, and treats 404 idempotently', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ deleted: true }), { status: 200 }))
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(new Response(null, { status: 403 }))
      .mockRejectedValueOnce(new Error('offline'));

    await expect(deleteMediaWithM8Lifecycle('', fetchMock)).resolves.toEqual({ ok: false });
    expect(fetchMock).not.toHaveBeenCalled();

    await expect(deleteMediaWithM8Lifecycle('media/123', fetchMock)).resolves.toEqual({ ok: true });
    expect(fetchMock.mock.calls[0][0]).toBe('/api/v1/media/media%2F123');
    expect(fetchMock.mock.calls[0][1]?.method).toBe('DELETE');

    await expect(deleteMediaWithM8Lifecycle('media-404', fetchMock)).resolves.toEqual({ ok: true });
    await expect(deleteMediaWithM8Lifecycle('media-403', fetchMock)).resolves.toEqual({ ok: false });
    await expect(deleteMediaWithM8Lifecycle('media-net', fetchMock)).resolves.toEqual({ ok: false });
  });

  it('rejects problem reports with mediaType="video" for image-only v1', async () => {
    mockGetCurrentUserWithProfile.mockResolvedValue({
      profile: { id: '11111111-1111-4111-8111-111111111111', role: 'user', is_banned: false },
    });

    const res = await submitProblemReportAction({
      venueId: '22222222-2222-4222-8222-222222222222',
      venueSlug: 'round1-shibuya',
      category: 'hardware_issue',
      severity: 'medium',
      title: 'Sticking button on cab 1',
      description: 'Button 3 sticks when pressed rapidly.',
      mediaUrl: 'https://example.supabase.co/storage/v1/object/report-media/u/clip.mp4',
      mediaType: 'video',
    });

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe('VALIDATION_ERROR');
      expect(res.message).toMatch(/video.*disabled/i);
    }
    expect(mockCreateServerSupabaseClient).not.toHaveBeenCalled();
  });
});
