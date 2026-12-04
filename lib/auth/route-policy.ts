export type UserRole = 'user' | 'moderator' | 'admin';

export interface RouteSessionState {
  authenticated: boolean;
  role: UserRole;
  isBanned: boolean;
}

export type RouteAccessDecision =
  | { allow: true }
  | {
      allow: false;
      redirectTo: string;
      reason: 'unauthenticated' | 'banned' | 'forbidden';
    };

export function normalizeRoutePathname(pathname: string): string {
  const trimmed = pathname.trim().toLowerCase().replace(/\/{2,}/g, '/');
  if (!trimmed || trimmed === '/') {
    return '/';
  }
  const withoutTrailingSlash = trimmed.replace(/\/+$/, '');
  return withoutTrailingSlash || '/';
}

function matchesPrefix(pathname: string, prefix: string): boolean {
  const normalized = normalizeRoutePathname(pathname);
  return normalized === prefix || normalized.startsWith(`${prefix}/`);
}

export function evaluateRouteAccess(
  pathname: string,
  session: RouteSessionState | null,
  search = ''
): RouteAccessDecision {
  const isModRoute = matchesPrefix(pathname, '/mod');
  const isNewVenueRoute = matchesPrefix(pathname, '/venues/new');
  const isProfileRoute = matchesPrefix(pathname, '/profile');

  if (!isModRoute && !isNewVenueRoute && !isProfileRoute) {
    return { allow: true };
  }

  if (!session || !session.authenticated) {
    const fullTarget = search ? `${pathname}${search}` : pathname;
    return {
      allow: false,
      redirectTo: `/auth/login?next=${encodeURIComponent(fullTarget)}`,
      reason: 'unauthenticated',
    };
  }

  if (isProfileRoute) {
    return { allow: true };
  }

  if (session.isBanned) {
    return {
      allow: false,
      redirectTo: '/map?notice=suspended',
      reason: 'banned',
    };
  }

  if (isModRoute && session.role !== 'moderator' && session.role !== 'admin') {
    return {
      allow: false,
      redirectTo: '/map',
      reason: 'forbidden',
    };
  }

  return { allow: true };
}
