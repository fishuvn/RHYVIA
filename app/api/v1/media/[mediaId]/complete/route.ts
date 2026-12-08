import { NextResponse } from 'next/server';
import { z } from 'zod';
import { CACHE_TAGS, invalidatePublicTagsInRouteHandler } from '@/lib/cache/public-cache';
import {
  MAX_MEDIA_REQUEST_BODY_BYTES,
  readBoundedTextBody,
} from '@/lib/media/request-body';
import {
  createConfiguredMediaService,
  resolveMediaApiActor,
} from '@/lib/media/supabase-repository';
import { PRIVATE_MEDIA_CACHE_CONTROL } from '@/lib/media/variants';

export const dynamic = 'force-dynamic';

const completeBodySchema = z
  .object({
    clientRequestId: z.string().uuid().optional(),
    caption: z.string().trim().max(240).nullable().optional(),
    photoType: z.enum(['cabinet', 'atmosphere', 'entrance', 'other']).optional(),
    cabinetId: z.string().uuid().nullable().optional(),
  })
  .optional();

const ERROR_HEADERS = {
  'Cache-Control': PRIVATE_MEDIA_CACHE_CONTROL,
  Vary: 'Authorization, Cookie',
};

export async function POST(
  request: Request,
  context: { params: Promise<{ mediaId: string }> }
) {
  try {
    const actor = await resolveMediaApiActor(request);
    if (!actor) {
      return NextResponse.json(
        { code: 'UNAUTHENTICATED', error: 'Sign in to complete media upload.', retryable: false },
        { status: 401, headers: ERROR_HEADERS }
      );
    }
    if (actor.is_banned) {
      return NextResponse.json(
        {
          code: 'SUSPENDED',
          error: 'Your account is suspended and cannot finalize media.',
          retryable: false,
        },
        { status: 403, headers: ERROR_HEADERS }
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
    let parsedOptions: z.infer<typeof completeBodySchema>;
    const bodyRead = await readBoundedTextBody(request, MAX_MEDIA_REQUEST_BODY_BYTES);
    if (!bodyRead.ok) {
      return NextResponse.json(
        {
          code: 'VALIDATION_ERROR',
          error: bodyRead.tooLarge
            ? 'Completion payload exceeds maximum allowed size.'
            : 'Invalid JSON request body.',
          retryable: false,
        },
        { status: bodyRead.tooLarge ? 413 : 400, headers: ERROR_HEADERS }
      );
    }
    const rawText = bodyRead.text;
    if (rawText.trim().length > 0) {
      let raw: unknown;
      try {
        raw = JSON.parse(rawText);
      } catch {
        return NextResponse.json(
          { code: 'VALIDATION_ERROR', error: 'Invalid JSON request body.', retryable: false },
          { status: 400, headers: ERROR_HEADERS }
        );
      }
      const check = completeBodySchema.safeParse(raw);
      if (!check.success) {
        return NextResponse.json(
          { code: 'VALIDATION_ERROR', error: 'Invalid completion payload.', retryable: false },
          { status: 400, headers: ERROR_HEADERS }
        );
      }
      parsedOptions = check.data;
    }

    const result = await configured.service.completeUpload(actor, mediaId, {
      caption: parsedOptions?.caption ?? null,
      photoType: parsedOptions?.photoType,
      cabinetId: parsedOptions?.cabinetId ?? null,
    });

    if (!result.ok) {
      return NextResponse.json(result.error, {
        status: result.httpStatus,
        headers: ERROR_HEADERS,
      });
    }

    if (result.data.purpose === 'venue_photo' || result.data.purpose === 'report_media') {
      invalidatePublicTagsInRouteHandler([CACHE_TAGS.VENUES]);
    }

    return NextResponse.json(result.data, {
      status: result.httpStatus,
      headers: {
        'Cache-Control': result.cacheControl ?? PRIVATE_MEDIA_CACHE_CONTROL,
        Vary: 'Authorization, Cookie',
      },
    });
  } catch {
    return NextResponse.json(
      { code: 'INTERNAL_ERROR', error: 'Could not process media completion request.', retryable: true },
      { status: 500, headers: ERROR_HEADERS }
    );
  }
}
