import { NextResponse } from 'next/server';
import { CACHE_TAGS, invalidatePublicTagsInRouteHandler } from '@/lib/cache/public-cache';
import {
  createConfiguredMediaService,
  resolveMediaApiActor,
} from '@/lib/media/supabase-repository';
import { PRIVATE_MEDIA_CACHE_CONTROL } from '@/lib/media/variants';

export const dynamic = 'force-dynamic';

const ERROR_HEADERS = {
  'Cache-Control': PRIVATE_MEDIA_CACHE_CONTROL,
  Vary: 'Authorization, Cookie',
};

export async function DELETE(
  request: Request,
  context: { params: Promise<{ mediaId: string }> }
) {
  try {
    const actor = await resolveMediaApiActor(request);
    if (!actor) {
      return NextResponse.json(
        { code: 'UNAUTHENTICATED', error: 'Sign in to delete media.', retryable: false },
        { status: 401, headers: ERROR_HEADERS }
      );
    }

    const configured = createConfiguredMediaService();
    if (!configured.ok) {
      return NextResponse.json(
        {
          code: configured.code,
          error:
            configured.code === 'PRODUCTION_BUCKET_COLLISION'
              ? 'Media storage environment configuration is blocked.'
              : 'Media storage service is temporarily unavailable.',
          retryable: false,
        },
        { status: 503, headers: ERROR_HEADERS }
      );
    }

    const { mediaId } = await context.params;
    const result = await configured.service.deleteMedia(actor, mediaId);
    if (!result.ok) {
      return NextResponse.json(result.error, {
        status: result.httpStatus,
        headers: ERROR_HEADERS,
      });
    }

    invalidatePublicTagsInRouteHandler([CACHE_TAGS.VENUES]);

    return NextResponse.json(result.data, {
      status: result.httpStatus,
      headers: {
        'Cache-Control': result.cacheControl ?? PRIVATE_MEDIA_CACHE_CONTROL,
        Vary: 'Authorization, Cookie',
      },
    });
  } catch {
    return NextResponse.json(
      { code: 'INTERNAL_ERROR', error: 'Could not process media deletion request.', retryable: true },
      { status: 500, headers: ERROR_HEADERS }
    );
  }
}
