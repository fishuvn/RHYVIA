import { normalizeRoutePathname, type RouteSessionState } from '@/lib/auth/route-policy';

export interface MaintenanceState {
  active: boolean;
  message: string | null;
}

export interface MaintenanceConfigRow {
  maintenance_active?: boolean | null;
  maintenance_message?: string | null;
}

export interface MaintenanceGateOptions {
  method?: string;
  hasNextActionHeader?: boolean;
}

export type MaintenanceGateDecision =
  | { action: 'allow' }
  | { action: 'rewrite_maintenance' }
  | { action: 'api_unavailable' };

export const INACTIVE_MAINTENANCE_STATE: Readonly<MaintenanceState> = Object.freeze({
  active: false,
  message: null,
});

export const DEFAULT_MAINTENANCE_MESSAGE =
  'RHYVIA is temporarily unavailable while maintenance is in progress. Please check back later.';

export const MAINTENANCE_NO_STORE_CACHE_CONTROL = 'no-store, max-age=0';

export const MAINTENANCE_PAGE_HEADER = 'x-rhyvia-maintenance-page';

export const MAX_MAINTENANCE_MESSAGE_LENGTH = 500;

const MAINTENANCE_EXEMPT_EXACT_PATHS = new Set<string>([
  '/privacy',
  '/terms',
  '/account/delete',
  '/auth/login',
  '/auth/callback',
  '/api/v1/meta',
  '/api/v1/health',
  '/api/v1/media/internal/outbox-drain',
]);

const MAINTENANCE_EXEMPT_PREFIXES = ['/profile', '/.well-known'] as const;

function matchesPathPrefix(pathname: string, prefix: string): boolean {
  const normalized = normalizeRoutePathname(pathname);
  return normalized === prefix || normalized.startsWith(`${prefix}/`);
}

export function normalizeMaintenanceMessage(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  // Strip ASCII control characters except tab/newline, then collapse excess outer whitespace.
  const cleaned = raw.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
  if (!cleaned) {
    return null;
  }
  return cleaned.slice(0, MAX_MAINTENANCE_MESSAGE_LENGTH);
}

export function parseMaintenanceRow(row: MaintenanceConfigRow | null | undefined): MaintenanceState {
  if (!row || row.maintenance_active !== true) {
    return { active: false, message: null };
  }
  return {
    active: true,
    message: normalizeMaintenanceMessage(row.maintenance_message),
  };
}

export function isMaintenanceExemptPath(pathname: string): boolean {
  const normalized = normalizeRoutePathname(pathname);
  if (MAINTENANCE_EXEMPT_EXACT_PATHS.has(normalized)) {
    return true;
  }
  return MAINTENANCE_EXEMPT_PREFIXES.some(
    (prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`)
  );
}

export function evaluateMaintenanceGate(
  pathname: string,
  maintenance: MaintenanceState,
  session: RouteSessionState | null,
  options: MaintenanceGateOptions = {}
): MaintenanceGateDecision {
  if (!maintenance.active) {
    return { action: 'allow' };
  }

  // Active, non-banned admins retain operational access across all routes during maintenance.
  if (session?.authenticated && !session.isBanned && session.role === 'admin') {
    return { action: 'allow' };
  }

  const normalized = normalizeRoutePathname(pathname);
  const method = (options.method ?? 'GET').toUpperCase();
  const isReadMethod = method === 'GET' || method === 'HEAD';
  const isNextAction = Boolean(options.hasNextActionHeader);

  // Operational outbox-drain worker (POST + HMAC/secret auth) stays reachable during maintenance.
  if (normalized === '/api/v1/media/internal/outbox-drain') {
    return { action: 'allow' };
  }

  // Sign-in page allows both GET and POST (Next.js Server Action login) so admins and
  // account-deletion users can authenticate during maintenance.
  if (normalized === '/auth/login' && (isReadMethod || method === 'POST')) {
    return { action: 'allow' };
  }

  // Never rewrite non-GET/HEAD requests or Server Action invocations into /maintenance
  // (rewriting POST + Next-Action enters App Router handleAction forwarding).
  if (!isReadMethod || isNextAction) {
    return { action: 'api_unavailable' };
  }

  // Direct /maintenance visits while active return consistent HTTP 503 via rewrite path.
  if (normalized === '/maintenance') {
    return { action: 'rewrite_maintenance' };
  }

  // Allow unauthenticated operators navigating to /mod to reach the standard auth redirect.
  if (matchesPathPrefix(normalized, '/mod') && (!session || !session.authenticated)) {
    return { action: 'allow' };
  }

  if (isMaintenanceExemptPath(normalized)) {
    return { action: 'allow' };
  }

  if (matchesPathPrefix(normalized, '/api')) {
    return { action: 'api_unavailable' };
  }

  return { action: 'rewrite_maintenance' };
}
