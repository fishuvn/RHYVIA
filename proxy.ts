import type { NextRequest } from 'next/server';
import { updateSessionAndGuard } from '@/lib/supabase/middleware';

export async function proxy(request: NextRequest) {
  return updateSessionAndGuard(request);
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|\\.well-known/apple-app-site-association$|\\.well-known/assetlinks\\.json$|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ],
};
