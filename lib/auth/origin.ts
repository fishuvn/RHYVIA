import { headers } from 'next/headers';
import { CANONICAL_PRODUCTION_SITE_URL, DEFAULT_SITE_URL, getPublicEnv } from '@/lib/env';

const SAFE_HOST_RE = /^[a-zA-Z0-9.-]+(?::\d{1,5})?$/;
const LOCALHOST_RE = /^(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)$/i;

/**
 * Pure canonical-origin resolver used by both server actions and OAuth callbacks.
 * In production, never falls back to http://localhost:3000 and requires HTTPS on a non-loopback host.
 */
export function resolveConfiguredSiteOrigin(
  source?: Record<string, string | undefined>,
  nodeEnv: string | undefined = process.env.NODE_ENV
): string | null {
  const { siteUrl } = getPublicEnv(source);
  const rawConfigured =
    source !== undefined
      ? source.NEXT_PUBLIC_SITE_URL?.trim() ?? ''
      : process.env.NEXT_PUBLIC_SITE_URL?.trim() ?? '';
  const isProd = nodeEnv === 'production';

  if (rawConfigured.length > 0) {
    try {
      const parsed = new URL(siteUrl);
      if (parsed.username || parsed.password) {
        return isProd ? CANONICAL_PRODUCTION_SITE_URL : DEFAULT_SITE_URL;
      }
      if (isProd) {
        if (parsed.protocol === 'https:' && !LOCALHOST_RE.test(parsed.hostname)) {
          return parsed.origin;
        }
        return CANONICAL_PRODUCTION_SITE_URL;
      }
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return parsed.origin;
      }
    } catch {
      return isProd ? CANONICAL_PRODUCTION_SITE_URL : DEFAULT_SITE_URL;
    }
    return isProd ? CANONICAL_PRODUCTION_SITE_URL : DEFAULT_SITE_URL;
  }

  if (isProd) {
    return CANONICAL_PRODUCTION_SITE_URL;
  }

  return null;
}

/**
 * Resolves the canonical request origin for OAuth and email auth redirects.
 * Always prefers validated NEXT_PUBLIC_SITE_URL (and canonical HTTPS production
 * default in production) to prevent Host-header poisoning and localhost leaks;
 * only reads request headers in local dev.
 */
export async function resolveRequestOrigin(): Promise<string> {
  const configured = resolveConfiguredSiteOrigin();
  if (configured) {
    return configured;
  }

  const headerList = await headers();
  const rawHost = headerList.get('host')?.trim() ?? '';
  const rawProto = headerList.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
  const proto = rawProto === 'https' ? 'https' : 'http';

  if (rawHost && SAFE_HOST_RE.test(rawHost) && !rawHost.includes('..')) {
    return `${proto}://${rawHost}`;
  }

  return DEFAULT_SITE_URL;
}
