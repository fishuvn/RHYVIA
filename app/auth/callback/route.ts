import { NextResponse, type NextRequest } from 'next/server';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { resolveRequestOrigin } from '@/lib/auth/origin';
import {
  classifyCallbackExchangeError,
  classifyRecoveryError,
  isPasswordRecoveryPath,
  PASSWORD_RESET_PATH,
} from '@/lib/auth/recovery';
import { sanitizeNextPath } from '@/lib/auth/safe-next';
import { PRIVATE_NO_STORE_CACHE_CONTROL } from '@/lib/security/cache';

export const dynamic = 'force-dynamic';

function redirectWithPrivateNoStore(target: URL): NextResponse {
  const res = NextResponse.redirect(target);
  res.headers.set('Cache-Control', PRIVATE_NO_STORE_CACHE_CONTROL);
  res.headers.set('Vary', 'Cookie');
  return res;
}

export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;
  const origin = await resolveRequestOrigin();
  const code = searchParams.get('code')?.trim() || null;
  const flowId = searchParams.get('sb_flow_id')?.trim() || null;
  const providerError = searchParams.get('error')?.trim() || null;
  const providerErrorCode = searchParams.get('error_code')?.trim() || null;
  const providerErrorDescription = searchParams.get('error_description')?.trim() || null;
  const nextPath = sanitizeNextPath(searchParams.get('next'), '/map');
  const isRecovery = isPasswordRecoveryPath(nextPath);

  let exchangeError: { code?: string | null; message?: string | null } | null = null;

  if (code && !providerError && !providerErrorCode) {
    const supabase = await createServerSupabaseClient();
    if (supabase) {
      try {
        const { error } = flowId
          ? await supabase.auth.exchangeCodeForSession(code, { flowId })
          : await supabase.auth.exchangeCodeForSession(code);
        if (!error) {
          return redirectWithPrivateNoStore(new URL(nextPath, origin));
        }
        exchangeError = error;
        console.error('[auth/callback] code exchange failed:', error.code ?? error.message);
      } catch (err) {
        exchangeError = { message: 'exchange_failed' };
        console.error(
          '[auth/callback] unexpected exchange error:',
          err instanceof Error ? err.message : 'unknown error'
        );
      }
    }
  }

  if (isRecovery) {
    const recoveryError =
      providerError || providerErrorCode
        ? classifyRecoveryError({
            error: providerError,
            errorCode: providerErrorCode,
            errorDescription: providerErrorDescription,
          }) === 'expired'
          ? 'recovery_link_expired'
          : 'recovery_link_invalid'
        : classifyCallbackExchangeError(exchangeError);

    return redirectWithPrivateNoStore(
      new URL(`${PASSWORD_RESET_PATH}?error=${encodeURIComponent(recoveryError)}`, origin)
    );
  }

  return redirectWithPrivateNoStore(
    new URL(`/auth/login?error=oauth_callback_failed&next=${encodeURIComponent(nextPath)}`, origin)
  );
}
