import { headers } from 'next/headers';
import { DEFAULT_SITE_URL, getPublicEnv } from '@/lib/env';

const SAFE_HOST_RE = /^[a-zA-Z0-9.-]+(?::\d{1,5})?$/;

/**
 * Resolves the canonical request origin for OAuth and email auth redirects.
 * Always prefers configured NEXT_PUBLIC_SITE_URL (and production defaults) to
 * prevent Host-header poisoning; only reads request headers in local dev.
 */
export async function resolveRequestOrigin(): Promise<string> {
  const { siteUrl } = getPublicEnv();
  const configuredSiteUrl =
    process.env.NEXT_PUBLIC_SITE_URL && process.env.NEXT_PUBLIC_SITE_URL.trim().length > 0;

  if (configuredSiteUrl || process.env.NODE_ENV === 'production') {
    try {
      const parsed = new URL(siteUrl);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return parsed.origin;
      }
    } catch {
      // Fall through to canonical default below
    }
    return DEFAULT_SITE_URL;
  }

  const headerList = await headers();
  const rawHost = headerList.get('host')?.trim() ?? '';
  const rawProto = headerList.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
  const proto = rawProto === 'https' ? 'https' : 'http';

  if (rawHost && SAFE_HOST_RE.test(rawHost) && !rawHost.includes('..')) {
    return `${proto}://${rawHost}`;
  }

  return siteUrl;
}
