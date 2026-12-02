import { NextResponse, type NextRequest } from 'next/server';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { resolveRequestOrigin } from '@/lib/auth/origin';
import { sanitizeNextPath } from '@/lib/auth/safe-next';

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
        return NextResponse.redirect(new URL(nextPath, origin));
      }
    }
  }

  return NextResponse.redirect(
    new URL(`/auth/login?error=oauth_callback_failed&next=${encodeURIComponent(nextPath)}`, origin)
  );
}
