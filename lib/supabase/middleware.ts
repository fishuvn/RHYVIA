import { createServerClient, type CookieOptions } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';
import { getPublicEnv } from '@/lib/env';
import {
  evaluateRouteAccess,
  normalizeRoutePathname,
  type UserRole,
} from '@/lib/auth/route-policy';
import {
  getCachedMaintenanceState,
  shouldBypassMaintenanceCache,
} from '@/lib/maintenance/server';
import {
  DEFAULT_MAINTENANCE_MESSAGE,
  evaluateMaintenanceGate,
  isMaintenanceExemptPath,
  MAINTENANCE_NO_STORE_CACHE_CONTROL,
  MAINTENANCE_PAGE_HEADER,
} from '@/lib/maintenance/status';
import {
  hasSupabaseAuthCookie,
  isPrivateOrAccountPath,
  mergeVaryHeader,
  PRIVATE_NO_STORE_CACHE_CONTROL,
} from '@/lib/security/cache';

/**
 * Refresh buffer (seconds) before JWT/session expiry when middleware proactively
 * runs `supabase.auth.getUser()` on public HTML routes so `@supabase/ssr` can
 * persist refreshed `Set-Cookie` headers (Server Components cannot mutate cookies).
 * Never used as an authorization signal — protected routes, `/auth/*`, and active
 * maintenance always call `auth.getUser()` + `profiles` unconditionally.
 */
export const SESSION_REFRESH_BUFFER_SECONDS = 300;

const CHUNKED_COOKIE_RE = /^(.+)\.(\d+)$/;
const BASE64URL_SEGMENT_RE = /^[A-Za-z0-9_-]+$/;

function matchesNormalizedPrefix(normalized: string, prefix: string): boolean {
  return normalized === prefix || normalized.startsWith(`${prefix}/`);
}

function isMiddlewareAuthGuardedPath(pathname: string): boolean {
  const normalized = normalizeRoutePathname(pathname);
  return (
    matchesNormalizedPrefix(normalized, '/mod') ||
    matchesNormalizedPrefix(normalized, '/venues/new') ||
    matchesNormalizedPrefix(normalized, '/profile') ||
    matchesNormalizedPrefix(normalized, '/auth')
  );
}

function isCookieLessPublicApiPath(pathname: string): boolean {
  const normalized = normalizeRoutePathname(pathname);
  return (
    normalized === '/api/v1/meta' ||
    normalized === '/api/v1/health' ||
    normalized === '/api/songs' ||
    normalized === '/api/geocode' ||
    matchesNormalizedPrefix(normalized, '/api/venues')
  );
}

function decodeBase64UrlUtf8(input: string): string | null {
  if (!BASE64URL_SEGMENT_RE.test(input) || input.length % 4 === 1) {
    return null;
  }
  try {
    const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
    const padLength = (4 - (normalized.length % 4)) % 4;
    const padded = normalized + '='.repeat(padLength);
    const binary = atob(padded);
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

function parseJwtExpSeconds(token: unknown): number | null {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [headerPart, payloadPart, signaturePart] = parts;
  if (
    !headerPart ||
    !payloadPart ||
    !signaturePart ||
    !BASE64URL_SEGMENT_RE.test(signaturePart) ||
    signaturePart.length % 4 === 1
  ) {
    return null;
  }
  const decodedHeader = decodeBase64UrlUtf8(headerPart);
  const decodedPayload = decodeBase64UrlUtf8(payloadPart);
  if (!decodedHeader || !decodedPayload) return null;
  try {
    const header = JSON.parse(decodedHeader) as unknown;
    if (!header || typeof header !== 'object' || Array.isArray(header)) {
      return null;
    }
    const payload = JSON.parse(decodedPayload) as { exp?: unknown };
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return null;
    }
    return typeof payload.exp === 'number' && Number.isFinite(payload.exp) ? payload.exp : null;
  } catch {
    return null;
  }
}

/**
 * Inspects Supabase SSR auth-token cookies strictly as a token-refresh hint for
 * public HTML pages when maintenance is inactive. Fails closed to `true` (run
 * `auth.getUser()` in middleware) on any missing, malformed, chunk-corrupted,
 * expiring, or unparseable cookie. Never used for access control.
 */
export function shouldRefreshSupabaseSessionCookie(
  cookies: ReadonlyArray<{ name: string; value: string }>,
  nowSeconds = Math.floor(Date.now() / 1000)
): boolean {
  const tokenCookies = cookies.filter(
    (c) =>
      c.name.startsWith('sb-') &&
      c.name.includes('-auth-token') &&
      !c.name.endsWith('-code-verifier')
  );
  if (tokenCookies.length === 0) {
    return false;
  }

  const families = new Map<string, Map<number, string>>();
  const singleValues = new Map<string, string>();

  for (const cookie of tokenCookies) {
    const chunkMatch = CHUNKED_COOKIE_RE.exec(cookie.name);
    if (chunkMatch) {
      const baseName = chunkMatch[1];
      const idx = Number.parseInt(chunkMatch[2], 10);
      if (!Number.isInteger(idx) || idx < 0 || chunkMatch[2] !== String(idx)) return true;
      const chunks = families.get(baseName) ?? new Map<number, string>();
      if (chunks.has(idx)) return true;
      chunks.set(idx, cookie.value);
      families.set(baseName, chunks);
    } else {
      if (singleValues.has(cookie.name)) return true;
      singleValues.set(cookie.name, cookie.value);
    }
  }

  const distinctFamilies = new Set<string>([...families.keys(), ...singleValues.keys()]);
  if (distinctFamilies.size !== 1) {
    return true;
  }

  const [familyName] = distinctFamilies;
  let combined: string;
  if (singleValues.has(familyName)) {
    if (families.has(familyName)) return true;
    combined = singleValues.get(familyName) ?? '';
  } else {
    const chunks = families.get(familyName);
    if (!chunks || chunks.size === 0) return true;
    const parts: string[] = [];
    for (let i = 0; i < chunks.size; i += 1) {
      const part = chunks.get(i);
      if (part === undefined) return true;
      parts.push(part);
    }
    combined = parts.join('');
  }

  if (!combined) return true;

  let jsonText: string | null = combined;
  if (combined.startsWith('base64-')) {
    jsonText = decodeBase64UrlUtf8(combined.slice('base64-'.length));
  } else if (combined.startsWith('%7B') || combined.startsWith('%7b')) {
    try {
      jsonText = decodeURIComponent(combined);
    } catch {
      return true;
    }
  }

  if (!jsonText) return true;

  let parsed: { expires_at?: unknown; access_token?: unknown };
  try {
    parsed = JSON.parse(jsonText) as { expires_at?: unknown; access_token?: unknown };
  } catch {
    return true;
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return true;

  const jwtExp = parseJwtExpSeconds(parsed.access_token);
  if (jwtExp === null) {
    // Require a valid 3-part JWT access_token with finite numeric exp; fail closed
    // whenever access_token is missing, non-JWT, or malformed.
    return true;
  }

  let expiresAt: number | null = null;
  if (parsed.expires_at !== undefined) {
    if (typeof parsed.expires_at !== 'number' || !Number.isFinite(parsed.expires_at)) {
      return true;
    }
    expiresAt = parsed.expires_at;
  }
  const effectiveExp = expiresAt !== null ? Math.min(expiresAt, jwtExp) : jwtExp;

  return effectiveExp <= nowSeconds + SESSION_REFRESH_BUFFER_SECONDS;
}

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

  const pathname = request.nextUrl.pathname;
  const requestCookies = request.cookies.getAll();
  const cookieNames = requestCookies.map((c) => c.name);
  const hasAuthCookie = hasSupabaseAuthCookie(cookieNames);
  const bypassMaintenanceCache = shouldBypassMaintenanceCache(pathname);

  let user: { id: string } | null = null;
  let sessionState: { authenticated: boolean; role: UserRole; isBanned: boolean } | null = null;
  const maintenance = await getCachedMaintenanceState({ bypassCache: bypassMaintenanceCache });

  const method = request.method.toUpperCase();
  const isReadMethod = method === 'GET' || method === 'HEAD';
  const hasNextAction = request.headers.has('next-action');
  const needsMaintenanceAdminCheck =
    maintenance.active && (!isMaintenanceExemptPath(pathname) || !isReadMethod || hasNextAction);
  const needsMiddlewareAuthDecision =
    isMiddlewareAuthGuardedPath(pathname) || needsMaintenanceAdminCheck;
  const needsPublicCookieRefresh =
    !needsMiddlewareAuthDecision &&
    !isCookieLessPublicApiPath(pathname) &&
    shouldRefreshSupabaseSessionCookie(requestCookies);

  if (hasAuthCookie && (needsMiddlewareAuthDecision || needsPublicCookieRefresh)) {
    const supabase = createServerClient(supabaseUrl, supabaseAnonKey, {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet: Array<{ name: string; value: string; options?: CookieOptions }>) {
          const previousResponse = response;
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          response = NextResponse.next({
            request: { headers: buildSanitizedRequestHeaders(request) },
          });
          copyResponseCookies(previousResponse, response);
          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options)
          );
        },
      },
    });

    const authResult = await supabase.auth.getUser().catch(() => ({ data: { user: null } }));
    user = authResult.data.user;

    if (user && needsMiddlewareAuthDecision) {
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
