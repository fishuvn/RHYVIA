// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { getPublicEnv, isSupabaseConfigured, resolvePublicEnvVar } from '@/lib/env';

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

  it('reads live runtime process.env overrides on the server over stale build-time literals', () => {
    expect(typeof window).toBe('undefined');
    const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const prevKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    try {
      // 1. Runtime value overrides stale build-time literal (e.g. CI placeholder URL)
      process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:41234';
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'runtime-anon-key';
      expect(
        resolvePublicEnvVar('NEXT_PUBLIC_SUPABASE_URL', 'https://playwright-mock.rhyvia.invalid')
      ).toBe('http://127.0.0.1:41234');
      const env = getPublicEnv();
      expect(env.supabaseUrl).toBe('http://127.0.0.1:41234');
      expect(env.supabaseAnonKey).toBe('runtime-anon-key');
      expect(isSupabaseConfigured()).toBe(true);

      // 2. Explicit empty runtime env shadows stale build-time literal
      process.env.NEXT_PUBLIC_SUPABASE_URL = '';
      expect(
        resolvePublicEnvVar('NEXT_PUBLIC_SUPABASE_URL', 'https://playwright-mock.rhyvia.invalid')
      ).toBe('');

      // 3. Unset runtime env falls back to build-time literal
      delete process.env.NEXT_PUBLIC_SUPABASE_URL;
      expect(
        resolvePublicEnvVar('NEXT_PUBLIC_SUPABASE_URL', 'https://playwright-mock.rhyvia.invalid')
      ).toBe('https://playwright-mock.rhyvia.invalid');
    } finally {
      if (prevUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
      else process.env.NEXT_PUBLIC_SUPABASE_URL = prevUrl;
      if (prevKey === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
      else process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = prevKey;
    }
  });
});
