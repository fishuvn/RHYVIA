import { describe, it, expect } from 'vitest';
import { getPublicEnv, isSupabaseConfigured } from '@/lib/env';

describe('env config', () => {
  it('returns unconfigured state and default OpenFreeMap style when env vars are absent', () => {
    const env = getPublicEnv({});
    expect(env.supabaseUrl).toBeNull();
    expect(env.supabaseAnonKey).toBeNull();
    expect(env.mapStyleUrl).toBe('https://tiles.openfreemap.org/styles/liberty');
    expect(isSupabaseConfigured({})).toBe(false);
  });

  it('detects configured Supabase env and respects custom map style override', () => {
    const raw = {
      NEXT_PUBLIC_SUPABASE_URL: 'https://abc.supabase.co',
      NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon-key',
      NEXT_PUBLIC_MAP_STYLE_URL: 'https://example.com/style.json',
    };
    expect(isSupabaseConfigured(raw)).toBe(true);
    expect(getPublicEnv(raw).mapStyleUrl).toBe('https://example.com/style.json');
  });

  it('treats blank or whitespace env strings as unconfigured', () => {
    const raw = {
      NEXT_PUBLIC_SUPABASE_URL: '   ',
      NEXT_PUBLIC_SUPABASE_ANON_KEY: '',
    };
    expect(isSupabaseConfigured(raw)).toBe(false);
    expect(getPublicEnv(raw).supabaseUrl).toBeNull();
  });
});
