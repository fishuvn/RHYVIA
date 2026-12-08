export const DEFAULT_MAP_STYLE_URL = 'https://tiles.openfreemap.org/styles/liberty';
export const DEFAULT_DARK_MAP_STYLE_URL = 'https://tiles.openfreemap.org/styles/dark';
export const DEFAULT_SITE_URL = 'http://localhost:3000';
export const CANONICAL_PRODUCTION_SITE_URL = 'https://rhyvia.app';

export interface PublicEnv {
  supabaseUrl: string | null;
  supabaseAnonKey: string | null;
  mapStyleUrl: string;
  customMapStyleUrl: string | null;
  siteUrl: string;
  supportUrl: string | null;
  supportEmail: string | null;
}

function cleanString(value: string | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Reads runtime environment variables on the server via dynamic bracket access so
 * Next.js/Turbopack cannot freeze server-side reads to stale build-time literals.
 * Browser bundles skip this branch and use the statically inlined fallbacks below.
 */
function readServerRuntimeEnv(key: string): { found: true; value: string | undefined } | { found: false } {
  if (typeof window !== 'undefined' || typeof process === 'undefined' || !process.env) {
    return { found: false };
  }
  const runtimeEnv: Record<string, string | undefined> = process.env;
  if (Object.prototype.hasOwnProperty.call(runtimeEnv, key)) {
    return { found: true, value: runtimeEnv[key] };
  }
  return { found: false };
}

export function resolvePublicEnvVar(
  key: string,
  buildTimeValue: string | undefined
): string | undefined {
  const runtime = readServerRuntimeEnv(key);
  return runtime.found ? runtime.value : buildTimeValue;
}

/**
 * Literal process.env.NEXT_PUBLIC_* accesses ensure Next.js statically
 * inlines public variables into browser client bundles, while server runtimes
 * prefer live runtime process.env values when present.
 */
function defaultPublicEnvSource(): Record<string, string | undefined> {
  return {
    NEXT_PUBLIC_SUPABASE_URL: resolvePublicEnvVar(
      'NEXT_PUBLIC_SUPABASE_URL',
      process.env.NEXT_PUBLIC_SUPABASE_URL
    ),
    NEXT_PUBLIC_SUPABASE_ANON_KEY: resolvePublicEnvVar(
      'NEXT_PUBLIC_SUPABASE_ANON_KEY',
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
    ),
    NEXT_PUBLIC_MAP_STYLE_URL: resolvePublicEnvVar(
      'NEXT_PUBLIC_MAP_STYLE_URL',
      process.env.NEXT_PUBLIC_MAP_STYLE_URL
    ),
    NEXT_PUBLIC_SITE_URL: resolvePublicEnvVar(
      'NEXT_PUBLIC_SITE_URL',
      process.env.NEXT_PUBLIC_SITE_URL
    ),
    NEXT_PUBLIC_SUPPORT_URL: resolvePublicEnvVar(
      'NEXT_PUBLIC_SUPPORT_URL',
      process.env.NEXT_PUBLIC_SUPPORT_URL
    ),
    NEXT_PUBLIC_SUPPORT_EMAIL: resolvePublicEnvVar(
      'NEXT_PUBLIC_SUPPORT_EMAIL',
      process.env.NEXT_PUBLIC_SUPPORT_EMAIL
    ),
  };
}

export function getPublicEnv(source?: Record<string, string | undefined>): PublicEnv {
  const env = source ?? defaultPublicEnvSource();
  const customMapStyleUrl = cleanString(env.NEXT_PUBLIC_MAP_STYLE_URL);
  return {
    supabaseUrl: cleanString(env.NEXT_PUBLIC_SUPABASE_URL),
    supabaseAnonKey: cleanString(env.NEXT_PUBLIC_SUPABASE_ANON_KEY),
    mapStyleUrl: customMapStyleUrl ?? DEFAULT_MAP_STYLE_URL,
    customMapStyleUrl,
    siteUrl: cleanString(env.NEXT_PUBLIC_SITE_URL) ?? DEFAULT_SITE_URL,
    supportUrl: cleanString(env.NEXT_PUBLIC_SUPPORT_URL),
    supportEmail: cleanString(env.NEXT_PUBLIC_SUPPORT_EMAIL),
  };
}

export function getMapStyleUrlForTheme(
  theme: 'light' | 'dark',
  source?: Record<string, string | undefined>
): string {
  const { customMapStyleUrl } = getPublicEnv(source);
  if (customMapStyleUrl) {
    return customMapStyleUrl;
  }
  return theme === 'dark' ? DEFAULT_DARK_MAP_STYLE_URL : DEFAULT_MAP_STYLE_URL;
}

export function isSupabaseConfigured(source?: Record<string, string | undefined>): boolean {
  const env = getPublicEnv(source);
  return env.supabaseUrl !== null && env.supabaseAnonKey !== null;
}
