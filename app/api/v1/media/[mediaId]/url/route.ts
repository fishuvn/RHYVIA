import { NextResponse } from 'next/server';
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

export async function GET(
  request: Request,
  context: { params: Promise<{ mediaId: string }> }
) {
  try {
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

    const actor = await resolveMediaApiActor(request);
    const { mediaId } = await context.params;
    const variant = new URL(request.url).searchParams.get('variant');

    const result = await configured.service.resolveMediaUrl(actor, mediaId, variant);
    if (!result.ok) {
      return NextResponse.json(result.error, {
        status: result.httpStatus,
        headers: ERROR_HEADERS,
      });
    }

    const cacheControl = result.cacheControl ?? PRIVATE_MEDIA_CACHE_CONTROL;
    const isPrivate =
      cacheControl.toLowerCase().includes('private') ||
      cacheControl.toLowerCase().includes('no-store');

    return NextResponse.json(result.data, {
      status: result.httpStatus,
      headers: {
        'Cache-Control': cacheControl,
        ...(isPrivate ? { Vary: 'Authorization, Cookie' } : {}),
      },
    });
  } catch {
    return NextResponse.json(
      { code: 'INTERNAL_ERROR', error: 'Could not resolve media URL.', retryable: true },
      { status: 500, headers: ERROR_HEADERS }
    );
  }
}
