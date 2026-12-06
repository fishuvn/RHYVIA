import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import {
  buildPasswordRecoveryRedirectUrl,
  buildRecoveryCallbackUrl,
  classifyCallbackExchangeError,
  classifyRecoveryError,
  isPasswordRecoveryPath,
  mapPasswordUpdateError,
} from '@/lib/auth/recovery';
import { PRIVATE_NO_STORE_CACHE_CONTROL } from '@/lib/security/cache';

const mockCreateServerSupabaseClient = vi.fn();
const mockRedirect = vi.fn((url: string) => {
  const err = new Error(`NEXT_REDIRECT:${url}`) as Error & { digest?: string };
  err.digest = `NEXT_REDIRECT;replace;${url};307;`;
  throw err;
});
const mockVerifyTurnstileToken = vi.fn();

vi.mock('@/lib/supabase/server', () => ({
  createServerSupabaseClient: (...args: unknown[]) => mockCreateServerSupabaseClient(...args),
}));

vi.mock('next/navigation', () => ({
  redirect: (url: string) => mockRedirect(url),
}));

vi.mock('next/headers', () => ({
  headers: async () => new Headers(),
}));

vi.mock('@/lib/security/turnstile', () => ({
  extractTrustedClientIp: () => '203.0.113.10',
  verifyTurnstileToken: (...args: unknown[]) => mockVerifyTurnstileToken(...args),
}));

import { requestPasswordResetAction } from '@/actions/auth';
import { GET as authCallbackGet } from '@/app/auth/callback/route';
import ResetPasswordPage from '@/app/auth/reset-password/page';

function makeSupabaseMock(overrides: {
  maintenanceActive?: boolean;
  resetPasswordForEmail?: ReturnType<typeof vi.fn>;
  exchangeCodeForSession?: ReturnType<typeof vi.fn>;
  getUser?: ReturnType<typeof vi.fn>;
} = {}) {
  return {
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: {
              maintenance_active: overrides.maintenanceActive ?? false,
              maintenance_message: null,
            },
            error: null,
          }),
        }),
      }),
    }),
    auth: {
      resetPasswordForEmail:
        overrides.resetPasswordForEmail ?? vi.fn().mockResolvedValue({ data: {}, error: null }),
      exchangeCodeForSession:
        overrides.exchangeCodeForSession ?? vi.fn().mockResolvedValue({ data: {}, error: null }),
      getUser:
        overrides.getUser ??
        vi.fn().mockResolvedValue({ data: { user: { id: 'user-1' } }, error: null }),
    },
  };
}

describe('Password recovery helpers', () => {
  it('builds canonical callback redirect URLs and classifies recovery errors safely', () => {
    expect(buildPasswordRecoveryRedirectUrl('https://rhyvia.app')).toBe(
      'https://rhyvia.app/auth/callback?next=%2Fauth%2Freset-password'
    );
    expect(buildRecoveryCallbackUrl({ code: 'abc123', flowId: 'flow_01234567' })).toBe(
      '/auth/callback?code=abc123&next=%2Fauth%2Freset-password&sb_flow_id=flow_01234567'
    );
    expect(buildRecoveryCallbackUrl({ code: 'abc123' })).toBe(
      '/auth/callback?code=abc123&next=%2Fauth%2Freset-password'
    );
    expect(isPasswordRecoveryPath('/auth/reset-password')).toBe(true);
    expect(isPasswordRecoveryPath('/auth/reset-password?tab=1')).toBe(true);
    expect(isPasswordRecoveryPath('/auth/login')).toBe(false);
    expect(isPasswordRecoveryPath('https://evil.example/auth/reset-password')).toBe(false);
    expect(isPasswordRecoveryPath('//evil.example/auth/reset-password')).toBe(false);
    expect(classifyRecoveryError({ errorCode: 'otp_expired' })).toBe('expired');
    expect(classifyRecoveryError({ error: 'recovery_link_expired' })).toBe('expired');
    expect(classifyRecoveryError({ error: 'recovery_link_invalid' })).toBe('invalid');
    expect(classifyRecoveryError({})).toBeNull();
    expect(classifyCallbackExchangeError({ code: 'otp_expired' })).toBe('recovery_link_expired');
    expect(classifyCallbackExchangeError({ message: 'Auth code expired' })).toBe(
      'recovery_link_expired'
    );
    expect(classifyCallbackExchangeError({ message: 'PKCE code verifier not found' })).toBe(
      'recovery_link_invalid'
    );
    expect(mapPasswordUpdateError({ code: 'same_password' }).requiresNewLink).toBe(false);
    expect(mapPasswordUpdateError({ code: 'weak_password' }).requiresNewLink).toBe(false);
    expect(mapPasswordUpdateError({ message: 'Auth session missing!' }).requiresNewLink).toBe(true);
  });
});

describe('requestPasswordResetAction', () => {
  const prevSiteUrl = process.env.NEXT_PUBLIC_SITE_URL;
  const prevSupabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const prevSupabaseKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NEXT_PUBLIC_SITE_URL = 'https://rhyvia.app';
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-key';
    mockVerifyTurnstileToken.mockResolvedValue({ ok: true, skipped: true });
  });

  afterEach(() => {
    if (prevSiteUrl !== undefined) process.env.NEXT_PUBLIC_SITE_URL = prevSiteUrl;
    else delete process.env.NEXT_PUBLIC_SITE_URL;
    if (prevSupabaseUrl !== undefined) process.env.NEXT_PUBLIC_SUPABASE_URL = prevSupabaseUrl;
    else delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    if (prevSupabaseKey !== undefined) process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = prevSupabaseKey;
    else delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  });

  it('rejects invalid email addresses before calling Turnstile or Supabase', async () => {
    const formData = new FormData();
    formData.set('email', 'not-an-email');

    const result = await requestPasswordResetAction(null, formData);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('VALIDATION_ERROR');
      expect(result.fieldErrors?.email?.[0]).toContain('valid email');
    }
    expect(mockVerifyTurnstileToken).not.toHaveBeenCalled();
    expect(mockCreateServerSupabaseClient).not.toHaveBeenCalled();
  });

  it('sends recovery emails via /auth/callback?next=/auth/reset-password and returns a generic success message', async () => {
    const resetSpy = vi.fn().mockResolvedValue({ data: {}, error: null });
    mockCreateServerSupabaseClient.mockResolvedValue(
      makeSupabaseMock({ resetPasswordForEmail: resetSpy })
    );

    const formData = new FormData();
    formData.set('email', '  player@example.com  ');

    const result = await requestPasswordResetAction(null, formData);
    expect(result).toEqual({
      ok: true,
      data: {
        message: 'If an account exists for that email, a password reset link has been sent.',
      },
    });
    expect(resetSpy).toHaveBeenCalledTimes(1);
    expect(resetSpy).toHaveBeenCalledWith('player@example.com', {
      redirectTo: 'https://rhyvia.app/auth/callback?next=%2Fauth%2Freset-password',
    });
  });

  it('masks Supabase provider errors behind the generic anti-enumeration message', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const resetSpy = vi.fn().mockResolvedValue({
      data: null,
      error: { message: 'User not found or rate limited', status: 429 },
    });
    mockCreateServerSupabaseClient.mockResolvedValue(
      makeSupabaseMock({ resetPasswordForEmail: resetSpy })
    );

    const formData = new FormData();
    formData.set('email', 'unknown@example.com');

    const result = await requestPasswordResetAction(null, formData);
    expect(result).toEqual({
      ok: true,
      data: {
        message: 'If an account exists for that email, a password reset link has been sent.',
      },
    });
    expect(consoleErrorSpy).toHaveBeenCalled();
    consoleErrorSpy.mockRestore();
  });

  it('returns a safe INTERNAL_ERROR without leaking details when the auth client throws', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const resetSpy = vi.fn().mockRejectedValue(new Error('ECONNREFUSED internal-smtp:587'));
    mockCreateServerSupabaseClient.mockResolvedValue(
      makeSupabaseMock({ resetPasswordForEmail: resetSpy })
    );

    const formData = new FormData();
    formData.set('email', 'player@example.com');

    const result = await requestPasswordResetAction(null, formData);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('INTERNAL_ERROR');
      expect(result.message).not.toContain('ECONNREFUSED');
      expect(result.message).not.toContain('smtp');
    }
    consoleErrorSpy.mockRestore();
  });

  it('returns FORBIDDEN when Turnstile verification fails', async () => {
    mockVerifyTurnstileToken.mockResolvedValue({
      ok: false,
      reason: 'TURNSTILE_REJECTED',
      message: 'Complete the security check and try again.',
      status: 403,
    });

    const formData = new FormData();
    formData.set('email', 'player@example.com');

    const result = await requestPasswordResetAction(null, formData);
    expect(result).toEqual({
      ok: false,
      code: 'FORBIDDEN',
      message: 'Complete the security check and try again.',
    });
    expect(mockCreateServerSupabaseClient).not.toHaveBeenCalled();
  });

  it('returns UNCONFIGURED when Supabase is unavailable', async () => {
    mockCreateServerSupabaseClient.mockResolvedValue(null);

    const formData = new FormData();
    formData.set('email', 'player@example.com');

    const result = await requestPasswordResetAction(null, formData);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('UNCONFIGURED');
    }
  });
});

describe('PKCE /auth/callback and /auth/reset-password server flow', () => {
  const prevSiteUrl = process.env.NEXT_PUBLIC_SITE_URL;
  const prevSupabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const prevSupabaseKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NEXT_PUBLIC_SITE_URL = 'https://rhyvia.app';
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-key';
  });

  afterEach(() => {
    if (prevSiteUrl !== undefined) process.env.NEXT_PUBLIC_SITE_URL = prevSiteUrl;
    else delete process.env.NEXT_PUBLIC_SITE_URL;
    if (prevSupabaseUrl !== undefined) process.env.NEXT_PUBLIC_SUPABASE_URL = prevSupabaseUrl;
    else delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    if (prevSupabaseKey !== undefined) process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = prevSupabaseKey;
    else delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  });

  it('exchanges PKCE code exactly once with sb_flow_id and redirects cleanly to /auth/reset-password', async () => {
    const exchangeSpy = vi.fn().mockResolvedValue({ data: { session: {} }, error: null });
    mockCreateServerSupabaseClient.mockResolvedValue(
      makeSupabaseMock({ exchangeCodeForSession: exchangeSpy })
    );

    const req = new NextRequest(
      'https://rhyvia.app/auth/callback?code=pkce-code-123&sb_flow_id=flow_12345678&next=%2Fauth%2Freset-password'
    );
    const res = await authCallbackGet(req);

    expect(exchangeSpy).toHaveBeenCalledTimes(1);
    expect(exchangeSpy).toHaveBeenCalledWith('pkce-code-123', { flowId: 'flow_12345678' });
    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toBe('https://rhyvia.app/auth/reset-password');
    expect(res.headers.get('Cache-Control')).toBe(PRIVATE_NO_STORE_CACHE_CONTROL);
    expect(res.headers.get('Vary')).toContain('Cookie');
  });

  it('redirects expired recovery links to /auth/reset-password?error=recovery_link_expired', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const exchangeSpy = vi.fn().mockResolvedValue({
      data: { session: null },
      error: { code: 'otp_expired', message: 'Email link is invalid or has expired' },
    });
    mockCreateServerSupabaseClient.mockResolvedValue(
      makeSupabaseMock({ exchangeCodeForSession: exchangeSpy })
    );

    const req = new NextRequest(
      'https://rhyvia.app/auth/callback?code=expired-code&next=%2Fauth%2Freset-password'
    );
    const res = await authCallbackGet(req);

    expect(exchangeSpy).toHaveBeenCalledTimes(1);
    expect(exchangeSpy).toHaveBeenCalledWith('expired-code');
    expect(res.headers.get('location')).toBe(
      'https://rhyvia.app/auth/reset-password?error=recovery_link_expired'
    );
    expect(res.headers.get('Cache-Control')).toBe(PRIVATE_NO_STORE_CACHE_CONTROL);
    consoleErrorSpy.mockRestore();
  });

  it('does not call exchangeCodeForSession when GoTrue returns provider error params on recovery callback', async () => {
    const exchangeSpy = vi.fn();
    mockCreateServerSupabaseClient.mockResolvedValue(
      makeSupabaseMock({ exchangeCodeForSession: exchangeSpy })
    );

    const req = new NextRequest(
      'https://rhyvia.app/auth/callback?error=access_denied&error_code=otp_expired&next=%2Fauth%2Freset-password'
    );
    const res = await authCallbackGet(req);

    expect(exchangeSpy).not.toHaveBeenCalled();
    expect(res.headers.get('location')).toBe(
      'https://rhyvia.app/auth/reset-password?error=recovery_link_expired'
    );
  });

  it('handles already-consumed or missing-verifier recovery codes safely without crashing', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const exchangeSpy = vi.fn().mockResolvedValue({
      data: { session: null },
      error: { message: 'PKCE code verifier not found in storage.' },
    });
    mockCreateServerSupabaseClient.mockResolvedValue(
      makeSupabaseMock({ exchangeCodeForSession: exchangeSpy })
    );

    const req = new NextRequest(
      'https://rhyvia.app/auth/callback?code=used-code&next=%2Fauth%2Freset-password'
    );
    const res = await authCallbackGet(req);

    expect(exchangeSpy).toHaveBeenCalledTimes(1);
    expect(res.headers.get('location')).toBe(
      'https://rhyvia.app/auth/reset-password?error=recovery_link_invalid'
    );
    consoleErrorSpy.mockRestore();
  });

  it('preserves OAuth callback failure redirect and blocks open-redirect next paths', async () => {
    const req = new NextRequest(
      'https://rhyvia.app/auth/callback?next=https%3A%2F%2Fevil.example%2Fphish'
    );
    const res = await authCallbackGet(req);

    expect(res.headers.get('location')).toBe(
      'https://rhyvia.app/auth/login?error=oauth_callback_failed&next=%2Fmap'
    );
  });

  it('redirects direct /auth/reset-password?code=... hits to /auth/callback without exchanging in the page component', async () => {
    const exchangeSpy = vi.fn();
    mockCreateServerSupabaseClient.mockResolvedValue(
      makeSupabaseMock({ exchangeCodeForSession: exchangeSpy })
    );

    await expect(
      ResetPasswordPage({
        searchParams: Promise.resolve({ code: 'direct-code-99', sb_flow_id: 'flow_abcdef12' }),
      })
    ).rejects.toThrow(
      'NEXT_REDIRECT:/auth/callback?code=direct-code-99&next=%2Fauth%2Freset-password&sb_flow_id=flow_abcdef12'
    );

    expect(mockRedirect).toHaveBeenCalledWith(
      '/auth/callback?code=direct-code-99&next=%2Fauth%2Freset-password&sb_flow_id=flow_abcdef12'
    );
    expect(exchangeSpy).not.toHaveBeenCalled();
  });

  it('handles duplicate searchParams arrays on /auth/reset-password safely without throwing', async () => {
    const exchangeSpy = vi.fn();
    mockCreateServerSupabaseClient.mockResolvedValue(
      makeSupabaseMock({ exchangeCodeForSession: exchangeSpy })
    );

    await expect(
      ResetPasswordPage({
        searchParams: Promise.resolve({
          code: ['first-code', 'second-code'],
          sb_flow_id: ['flow_first123', 'flow_second456'],
        }),
      })
    ).rejects.toThrow(
      'NEXT_REDIRECT:/auth/callback?code=first-code&next=%2Fauth%2Freset-password&sb_flow_id=flow_first123'
    );
    expect(exchangeSpy).not.toHaveBeenCalled();
  });
});
