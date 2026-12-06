import { createServerClient, type CookieOptions } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';
import { getPublicEnv } from '@/lib/env';
import {
  evaluateRouteAccess,
  normalizeRoutePathname,
  type UserRole,
} from '@/lib/auth/route-policy';
import { readMaintenanceState } from '@/lib/maintenance/server';
import {
  DEFAULT_MAINTENANCE_MESSAGE,
  evaluateMaintenanceGate,
  MAINTENANCE_NO_STORE_CACHE_CONTROL,
  MAINTENANCE_PAGE_HEADER,
} from '@/lib/maintenance/status';
import {
  hasSupabaseAuthCookie,
  isPrivateOrAccountPath,
  mergeVaryHeader,
  PRIVATE_NO_STORE_CACHE_CONTROL,
} from '@/lib/security/cache';

function buildSanitizedRequestHeaders(request: NextRequest, isMaintenancePage = false): Headers {
  const headers = new Headers(request.headers);
  headers.delete(MAINTENANCE_PAGE_HEADER);
  const serializedCookies = request.cookies.toString();
  if (serializedCookies) {
    headers.set('cookie', serializedCookies);
  } else {
    headers.delete('cookie');
  }
  if (isMaintenancePage) {
    headers.set(MAINTENANCE_PAGE_HEADER, '1');
  }
  return headers;
}

function copyResponseCookies(source: NextResponse, target: NextResponse): void {
  source.cookies.getAll().forEach((cookie) => {
    target.cookies.set(cookie);
  });
}

function finalizeResponseCacheHeaders(
  response: NextResponse,
  request: NextRequest,
  authenticated: boolean,
  forceNoStore = false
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
  } else if (forceNoStore) {
    response.headers.set('Cache-Control', MAINTENANCE_NO_STORE_CACHE_CONTROL);
    response.headers.set('Vary', mergeVaryHeader(response.headers.get('Vary'), ['Cookie']));
  }

  return response;
}

export async function updateSessionAndGuard(request: NextRequest): Promise<NextResponse> {
  let response = NextResponse.next({
    request: { headers: buildSanitizedRequestHeaders(request) },
  });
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
        response = NextResponse.next({
          request: { headers: buildSanitizedRequestHeaders(request) },
        });
        cookiesToSet.forEach(({ name, value, options }) =>
          response.cookies.set(name, value, options)
        );
      },
    },
  });

  const [authResult, maintenance] = await Promise.all([
    supabase.auth.getUser().catch(() => ({ data: { user: null } })),
    readMaintenanceState(supabase),
  ]);
  const user = authResult.data.user;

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

  const maintenanceDecision = evaluateMaintenanceGate(
    request.nextUrl.pathname,
    maintenance,
    sessionState,
    {
      method: request.method,
      hasNextActionHeader: request.headers.has('next-action'),
    }
  );

  if (maintenanceDecision.action === 'api_unavailable') {
    const unavailableResponse = NextResponse.json(
      {
        error: {
          code: 'MAINTENANCE_MODE',
          message: maintenance.message ?? DEFAULT_MAINTENANCE_MESSAGE,
          retryable: true,
        },
        maintenance: {
          active: true,
          message: maintenance.message,
        },
      },
      { status: 503 }
    );
    copyResponseCookies(response, unavailableResponse);
    return finalizeResponseCacheHeaders(unavailableResponse, request, Boolean(user), true);
  }

  if (maintenanceDecision.action === 'rewrite_maintenance') {
    const rewriteResponse = NextResponse.rewrite(new URL('/maintenance', request.url), {
      status: 503,
      request: { headers: buildSanitizedRequestHeaders(request, true) },
    });
    copyResponseCookies(response, rewriteResponse);
    return finalizeResponseCacheHeaders(rewriteResponse, request, Boolean(user), true);
  }

  const decision = evaluateRouteAccess(
    request.nextUrl.pathname,
    sessionState,
    request.nextUrl.search
  );
  if (!decision.allow) {
    const redirectResponse = NextResponse.redirect(new URL(decision.redirectTo, request.url));
    copyResponseCookies(response, redirectResponse);
    return finalizeResponseCacheHeaders(
      redirectResponse,
      request,
      Boolean(user),
      maintenance.active
    );
  }

  // If an active admin previews /maintenance directly while maintenance is active,
  // suppress the redundant top banner in RootLayout.
  if (maintenance.active && normalizeRoutePathname(request.nextUrl.pathname) === '/maintenance') {
    const previewResponse = NextResponse.next({
      request: { headers: buildSanitizedRequestHeaders(request, true) },
    });
    copyResponseCookies(response, previewResponse);
    return finalizeResponseCacheHeaders(previewResponse, request, Boolean(user), true);
  }

  return finalizeResponseCacheHeaders(response, request, Boolean(user), maintenance.active);
}
