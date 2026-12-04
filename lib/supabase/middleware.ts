import { createServerClient, type CookieOptions } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';
import { getPublicEnv } from '@/lib/env';
import { evaluateRouteAccess, type UserRole } from '@/lib/auth/route-policy';
import {
  hasSupabaseAuthCookie,
  isPrivateOrAccountPath,
  mergeVaryHeader,
  PRIVATE_NO_STORE_CACHE_CONTROL,
} from '@/lib/security/cache';

function finalizeResponseCacheHeaders(
  response: NextResponse,
  request: NextRequest,
  authenticated: boolean
): NextResponse {
  const pathname = request.nextUrl.pathname;
  const cookieNames = request.cookies.getAll().map((c) => c.name);
  const responseSetsCookies = response.cookies.getAll().length > 0;
  const shouldPreventSharedCache =
    authenticated ||
    responseSetsCookies ||
    isPrivateOrAccountPath(pathname) ||
    hasSupabaseAuthCookie(cookieNames);

  if (shouldPreventSharedCache) {
    response.headers.set('Cache-Control', PRIVATE_NO_STORE_CACHE_CONTROL);
    response.headers.set('Vary', mergeVaryHeader(response.headers.get('Vary'), ['Cookie']));
  }

  return response;
}

export async function updateSessionAndGuard(request: NextRequest): Promise<NextResponse> {
  let response = NextResponse.next({ request });
  const { supabaseUrl, supabaseAnonKey } = getPublicEnv();

  if (!supabaseUrl || !supabaseAnonKey) {
    const decision = evaluateRouteAccess(
      request.nextUrl.pathname,
      null,
      request.nextUrl.search
    );
    if (!decision.allow) {
      return finalizeResponseCacheHeaders(
        NextResponse.redirect(new URL(decision.redirectTo, request.url)),
        request,
        false
      );
    }
    return finalizeResponseCacheHeaders(response, request, false);
  }

  const supabase = createServerClient(supabaseUrl, supabaseAnonKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet: Array<{ name: string; value: string; options?: CookieOptions }>) {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({ request });
        cookiesToSet.forEach(({ name, value, options }) =>
          response.cookies.set(name, value, options)
        );
      },
    },
  });

  const {
    data: { user },
  } = await supabase.auth.getUser();

  let sessionState: { authenticated: boolean; role: UserRole; isBanned: boolean } | null = null;

  if (user) {
    const { data: profile } = await supabase
      .from('profiles')
      .select('role, is_banned')
      .eq('id', user.id)
      .maybeSingle<{ role: UserRole; is_banned: boolean }>();

    sessionState = {
      authenticated: true,
      role: profile?.role ?? 'user',
      isBanned: profile?.is_banned ?? false,
    };
  }

  const decision = evaluateRouteAccess(
    request.nextUrl.pathname,
    sessionState,
    request.nextUrl.search
  );
  if (!decision.allow) {
    const redirectResponse = NextResponse.redirect(new URL(decision.redirectTo, request.url));
    response.cookies.getAll().forEach((cookie) => {
      redirectResponse.cookies.set(cookie);
    });
    return finalizeResponseCacheHeaders(redirectResponse, request, Boolean(user));
  }

  return finalizeResponseCacheHeaders(response, request, Boolean(user));
}
