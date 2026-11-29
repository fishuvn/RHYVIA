export const DEFAULT_MAP_STYLE_URL = 'https://tiles.openfreemap.org/styles/liberty';
export const DEFAULT_SITE_URL = 'http://localhost:3000';

export interface PublicEnv {
  supabaseUrl: string | null;
  supabaseAnonKey: string | null;
  mapStyleUrl: string;
  siteUrl: string;
}

function cleanString(value: string | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function getPublicEnv(source: Record<string, string | undefined> = process.env): PublicEnv {
  return {
    supabaseUrl: cleanString(source.NEXT_PUBLIC_SUPABASE_URL),
    supabaseAnonKey: cleanString(source.NEXT_PUBLIC_SUPABASE_ANON_KEY),
    mapStyleUrl: cleanString(source.NEXT_PUBLIC_MAP_STYLE_URL) ?? DEFAULT_MAP_STYLE_URL,
    siteUrl: cleanString(source.NEXT_PUBLIC_SITE_URL) ?? DEFAULT_SITE_URL,
  };
}

export function isSupabaseConfigured(source: Record<string, string | undefined> = process.env): boolean {
  const env = getPublicEnv(source);
  return env.supabaseUrl !== null && env.supabaseAnonKey !== null;
}
