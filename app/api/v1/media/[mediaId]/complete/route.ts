import { NextResponse } from 'next/server';
import { z } from 'zod';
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

    const configured = createConfiguredMediaService();
    if (!configured.ok) {
      return NextResponse.json(
        { code: configured.code, error: configured.message, retryable: false },
        { status: 503, headers: ERROR_HEADERS }
      );
    }

    const { mediaId } = await context.params;
    let parsedOptions: z.infer<typeof completeBodySchema>;
    const contentLength = request.headers.get('content-length');
    if (contentLength && contentLength !== '0') {
      let raw: unknown;
      try {
        raw = await request.json();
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
