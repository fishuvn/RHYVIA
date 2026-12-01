/**
 * Bounded, process-local sliding-window IP rate limiter for public venue endpoints.
 *
 * IMPORTANT ARCHITECTURAL LIMITATION:
 * This limiter uses an in-memory `Map` scoped to a single Node.js / Edge isolate.
 * In multi-instance serverless deployments (Vercel, Cloudflare Workers/OpenNext),
 * each warm isolate enforces its own independent counter — limits are NOT globally
 * distributed across regions or cold starts.
 *
 * Upgrade path for distributed enforcement:
 * Swap the backing store in `checkVenueRateLimit` to Upstash Redis, Vercel KV,
 * Cloudflare Rate Limiting binding, or Cloudflare Durable Objects when production
 * traffic requires globally consistent quotas.
 */

export const VENUE_RATE_LIMIT_WINDOW_MS = 60_000;
export const VENUE_RATE_LIMIT_MAX_REQUESTS = 60;
export const VENUE_RATE_LIMIT_MAX_CLIENTS = 5_000;
const MAX_IP_LENGTH = 64;

export interface RateLimitDecision {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSec: number;
}

const clientRequestLog = new Map<string, number[]>();

function extractRightmostIp(headerValue: string | null): string | null {
  if (!headerValue) return null;
  const parts = headerValue
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (parts.length === 0) return null;
  return parts[parts.length - 1].slice(0, MAX_IP_LENGTH);
}

/**
 * Extracts client IP preferring single-value edge headers before rightmost X-Forwarded-For.
 */
export function getVenueClientIp(request: Request): string {
  const trustedHeaders = ['cf-connecting-ip', 'x-vercel-forwarded-for', 'x-real-ip'] as const;
  for (const headerName of trustedHeaders) {
    const candidate = extractRightmostIp(request.headers.get(headerName));
    if (candidate) return candidate;
  }

  const forwarded = extractRightmostIp(request.headers.get('x-forwarded-for'));
  if (forwarded) return forwarded;

  return 'unknown';
}

export function checkVenueRateLimit(
  request: Request,
  options?: {
    bucket?: string;
    now?: number;
    maxRequests?: number;
    windowMs?: number;
  }
): RateLimitDecision {
  const now = options?.now ?? Date.now();
  const maxRequests = options?.maxRequests ?? VENUE_RATE_LIMIT_MAX_REQUESTS;
  const windowMs = options?.windowMs ?? VENUE_RATE_LIMIT_WINDOW_MS;
  const bucket = options?.bucket ?? 'venues';
  const key = `${bucket}:${getVenueClientIp(request)}`;
  const windowStart = now - windowMs;

  const existing = clientRequestLog.get(key) ?? [];
  const recent = existing.filter((ts) => ts > windowStart);

  if (recent.length >= maxRequests) {
    clientRequestLog.delete(key);
    clientRequestLog.set(key, recent);
    const oldest = recent[0] ?? now;
    const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
    return {
      allowed: false,
      limit: maxRequests,
      remaining: 0,
      retryAfterSec,
    };
  }

  recent.push(now);
  clientRequestLog.delete(key);
  clientRequestLog.set(key, recent);

  if (clientRequestLog.size > VENUE_RATE_LIMIT_MAX_CLIENTS) {
    for (const [entryKey, timestamps] of clientRequestLog.entries()) {
      const pruned = timestamps.filter((ts) => ts > windowStart);
      if (pruned.length === 0) {
        clientRequestLog.delete(entryKey);
      } else {
        clientRequestLog.set(entryKey, pruned);
      }
      if (clientRequestLog.size <= VENUE_RATE_LIMIT_MAX_CLIENTS) break;
    }

    while (clientRequestLog.size > VENUE_RATE_LIMIT_MAX_CLIENTS) {
      const oldestKey = clientRequestLog.keys().next().value;
      if (oldestKey === undefined) break;
      clientRequestLog.delete(oldestKey);
    }
  }

  return {
    allowed: true,
    limit: maxRequests,
    remaining: Math.max(0, maxRequests - recent.length),
    retryAfterSec: 0,
  };
}

/**
 * Test helper to isolate process-local rate limit state between test cases.
 */
export function resetVenueRateLimitStore(): void {
  clientRequestLog.clear();
}
