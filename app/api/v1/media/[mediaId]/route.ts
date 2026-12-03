import { NextResponse } from 'next/server';
import {
  createConfiguredMediaService,
  resolveMediaApiActor,
} from '@/lib/media/supabase-repository';
import { PRIVATE_MEDIA_CACHE_CONTROL } from '@/lib/media/variants';

export const dynamic = 'force-dynamic';

export async function DELETE(
  request: Request,
  context: { params: Promise<{ mediaId: string }> }
) {
  const actor = await resolveMediaApiActor(request);
  if (!actor) {
    return NextResponse.json(
      { code: 'UNAUTHENTICATED', error: 'Sign in to delete media.', retryable: false },
      { status: 401, headers: { 'Cache-Control': PRIVATE_MEDIA_CACHE_CONTROL } }
    );
  }

  const configured = createConfiguredMediaService();
  if (!configured.ok) {
    return NextResponse.json(
      { code: configured.code, error: configured.message, retryable: false },
      { status: 503, headers: { 'Cache-Control': PRIVATE_MEDIA_CACHE_CONTROL } }
    );
  }

  const { mediaId } = await context.params;
  const result = await configured.service.deleteMedia(actor, mediaId);
  if (!result.ok) {
    return NextResponse.json(result.error, {
      status: result.httpStatus,
      headers: { 'Cache-Control': PRIVATE_MEDIA_CACHE_CONTROL },
    });
  }

  return NextResponse.json(result.data, {
    status: result.httpStatus,
    headers: { 'Cache-Control': result.cacheControl ?? PRIVATE_MEDIA_CACHE_CONTROL },
  });
}
