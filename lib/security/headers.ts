export interface SecurityHeaderEntry {
  key: string;
  value: string;
}

function extractSafeOrigin(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    if (parsed.username || parsed.password) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

/**
 * Builds RHYVIA's Content-Security-Policy header.
 *
 * Documented exceptions:
 * - `script-src 'self' 'unsafe-inline'`: Required for Next.js App Router RSC
 *   hydration inline scripts and the synchronous pre-paint `THEME_INIT_SCRIPT`
 *   in `app/layout.tsx` without forcing dynamic nonce rendering on static routes.
 *   `unsafe-eval` is intentionally disallowed.
 * - `style-src 'self' 'unsafe-inline'`: Required by MapLibre GL JS runtime
 *   canvas/marker styling and Tailwind runtime utilities.
 * - `worker-src 'self' blob:` / `child-src 'self' blob:`: Required by MapLibre
 *   GL JS web workers.
 */
export function buildContentSecurityPolicy(
  source: Record<string, string | undefined> = process.env
): string {
  const connectSources = new Set<string>([
    "'self'",
    'https://*.supabase.co',
    'wss://*.supabase.co',
    'https://tiles.openfreemap.org',
    'https://*.r2.cloudflarestorage.com',
    'https://*.r2.dev',
    'https://challenges.cloudflare.com',
  ]);

  const imgSources = new Set<string>(["'self'", 'data:', 'blob:', 'https:']);

  for (const key of [
    'NEXT_PUBLIC_SUPABASE_URL',
    'NEXT_PUBLIC_MAP_STYLE_URL',
    'CLOUDFLARE_R2_PUBLIC_BASE_URL',
    'CLOUDFLARE_R2_ENDPOINT',
    'CLOUDFLARE_IMAGES_TRANSFORM_BASE_URL',
  ] as const) {
    const origin = extractSafeOrigin(source[key]);
    if (origin) {
      connectSources.add(origin);
      if (key === 'NEXT_PUBLIC_SUPABASE_URL' && origin.startsWith('https://')) {
        connectSources.add(origin.replace(/^https:\/\//, 'wss://'));
      }
      if (origin.startsWith('http://')) {
        imgSources.add(origin);
      }
    }
  }

  const directives = [
    "default-src 'self'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "object-src 'none'",
    "script-src 'self' 'unsafe-inline' https://challenges.cloudflare.com",
    "style-src 'self' 'unsafe-inline'",
    "frame-src 'self' https://challenges.cloudflare.com",
    "font-src 'self' data: https://tiles.openfreemap.org",
    `img-src ${Array.from(imgSources).join(' ')}`,
    `connect-src ${Array.from(connectSources).join(' ')}`,
    "worker-src 'self' blob:",
    "child-src 'self' blob:",
  ];

  // Only emit upgrade-insecure-requests on HTTPS deployments (never break http://127.0.0.1 E2E)
  const siteUrl = source.NEXT_PUBLIC_SITE_URL?.trim() ?? '';
  if (siteUrl.startsWith('https://') || source.VERCEL === '1') {
    directives.push('upgrade-insecure-requests');
  }

  return directives.join('; ');
}

export function buildSecurityHeaders(
  source: Record<string, string | undefined> = process.env
): SecurityHeaderEntry[] {
  return [
    { key: 'Content-Security-Policy', value: buildContentSecurityPolicy(source) },
    { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' },
    { key: 'X-Frame-Options', value: 'DENY' },
    { key: 'X-Content-Type-Options', value: 'nosniff' },
    { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
    { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(self)' },
  ];
}
