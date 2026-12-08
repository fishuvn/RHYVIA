import { normalizeRoutePathname } from '@/lib/auth/route-policy';

export const PRIVATE_NO_STORE_CACHE_CONTROL = 'private, no-store, max-age=0';

const PRIVATE_PATH_PREFIXES = [
  '/profile',
  '/mod',
  '/venues/new',
  '/auth',
  '/account',
  '/api/v1/media',
] as const;

export function isPrivateOrAccountPath(pathname: string): boolean {
  const normalized = normalizeRoutePathname(pathname);
  return PRIVATE_PATH_PREFIXES.some(
    (prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`)
  );
}

export function parseCookieNamesFromHeader(cookieHeader: string | null): string[] {
  if (!cookieHeader) return [];
  return cookieHeader
    .split(';')
    .map((part) => part.split('=')[0]?.trim() ?? '')
    .filter(Boolean);
}

export function hasSupabaseAuthCookie(cookieNames: Iterable<string>): boolean {
  for (const name of cookieNames) {
    if (name.startsWith('sb-') && name.includes('-auth-token')) {
      return true;
    }
  }
  return false;
}

export function mergeVaryHeader(existing: string | null, requiredTokens: readonly string[]): string {
  const values = new Map<string, string>();
  if (existing) {
    for (const part of existing.split(',')) {
      const trimmed = part.trim();
      if (trimmed) values.set(trimmed.toLowerCase(), trimmed);
    }
  }
  for (const token of requiredTokens) {
    const trimmed = token.trim();
    if (trimmed) values.set(trimmed.toLowerCase(), trimmed);
  }
  return Array.from(values.values()).join(', ');
}
