import { NextResponse, type NextRequest } from 'next/server';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { resolveRequestOrigin } from '@/lib/auth/origin';
import { sanitizeNextPath } from '@/lib/auth/safe-next';
import { PRIVATE_NO_STORE_CACHE_CONTROL } from '@/lib/security/cache';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;
  const origin = await resolveRequestOrigin();
  const code = searchParams.get('code');
  const nextPath = sanitizeNextPath(searchParams.get('next'), '/map');

  if (code) {
    const supabase = await createServerSupabaseClient();
    if (supabase) {
      const { error } = await supabase.auth.exchangeCodeForSession(code);
      if (!error) {
        const res = NextResponse.redirect(new URL(nextPath, origin));
        res.headers.set('Cache-Control', PRIVATE_NO_STORE_CACHE_CONTROL);
        res.headers.set('Vary', 'Cookie');
        return res;
      }
    }
  }

  const res = NextResponse.redirect(
    new URL(`/auth/login?error=oauth_callback_failed&next=${encodeURIComponent(nextPath)}`, origin)
  );
  res.headers.set('Cache-Control', PRIVATE_NO_STORE_CACHE_CONTROL);
  res.headers.set('Vary', 'Cookie');
  return res;
}
