import { createServerClient, type CookieOptions } from '@supabase/ssr';
import type { SupabaseClient, User } from '@supabase/supabase-js';
import { cookies } from 'next/headers';
import { getPublicEnv } from '@/lib/env';
import type { UserRole } from '@/lib/auth/route-policy';

export interface ProfileSummary {
  id: string;
  username: string;
  display_name: string | null;
  avatar_url: string | null;
  bio: string | null;
  home_country: string | null;
  role: UserRole;
  is_banned: boolean;
  created_at: string;
}

export async function createServerSupabaseClient(): Promise<SupabaseClient | null> {
  const { supabaseUrl, supabaseAnonKey } = getPublicEnv();
  if (!supabaseUrl || !supabaseAnonKey) {
    return null;
  }

  const cookieStore = await cookies();

  return createServerClient(supabaseUrl, supabaseAnonKey, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet: Array<{ name: string; value: string; options?: CookieOptions }>) {
        try {
          cookiesToSet.forEach(({ name, value, options }) => {
            cookieStore.set(name, value, options);
          });
        } catch {
          // Called from a Server Component where setting cookies is read-only.
        }
      },
    },
  });
}

export async function getCurrentUserWithProfile(): Promise<{
  user: User | null;
  profile: ProfileSummary | null;
}> {
  const supabase = await createServerSupabaseClient();
  if (!supabase) {
    return { user: null, profile: null };
  }

  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();

  if (error || !user) {
    return { user: null, profile: null };
  }

  const { data: profile } = await supabase
    .from('profiles')
    .select('id, username, display_name, avatar_url, bio, home_country, role, is_banned, created_at')
    .eq('id', user.id)
    .maybeSingle<ProfileSummary>();

  return { user, profile: profile ?? null };
}
