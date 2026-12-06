import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { getPublicEnv } from '@/lib/env';

/**
 * Creates a cookie-less, session-less anonymous Supabase client.
 * Ideal for public read endpoints and operational health probes that must NEVER
 * bind caller auth cookies or trigger GoTrue token refreshes.
 */
export function createPublicSupabaseClient(): SupabaseClient | null {
  const { supabaseUrl, supabaseAnonKey } = getPublicEnv();
  if (!supabaseUrl || !supabaseAnonKey) {
    return null;
  }
  return createClient(supabaseUrl, supabaseAnonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}
