import { NextResponse } from 'next/server';
import { z } from 'zod';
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

const authorizeSchema = z.object({
  purpose: z.enum(['venue_photo', 'avatar', 'report_media']),
  mimeType: z.string().min(1).max(100),
  byteSize: z.number().int().positive(),
  clientRequestId: z.string().uuid(),
  entityId: z.string().uuid().nullable().optional(),
});

const ERROR_HEADERS = {
  'Cache-Control': PRIVATE_MEDIA_CACHE_CONTROL,
  Vary: 'Authorization, Cookie',
};

export async function POST(request: Request) {
  try {
    const actor = await resolveMediaApiActor(request);
    if (!actor) {
      return NextResponse.json(
        { code: 'UNAUTHENTICATED', error: 'Sign in to upload media.', retryable: false },
        { status: 401, headers: ERROR_HEADERS }
      );
    }
    if (actor.is_banned) {
      return NextResponse.json(
        {
          code: 'SUSPENDED',
          error: 'Your account is suspended and cannot upload media.',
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

    const bodyRead = await readBoundedTextBody(request, MAX_MEDIA_REQUEST_BODY_BYTES);
    if (!bodyRead.ok) {
      return NextResponse.json(
        {
          code: 'VALIDATION_ERROR',
          error: bodyRead.tooLarge
            ? 'Upload authorization payload exceeds maximum allowed size.'
            : 'Invalid JSON request body.',
          retryable: false,
        },
        { status: bodyRead.tooLarge ? 413 : 400, headers: ERROR_HEADERS }
      );
    }
    if (bodyRead.text.trim().length === 0) {
      return NextResponse.json(
        { code: 'VALIDATION_ERROR', error: 'Invalid JSON request body.', retryable: false },
        { status: 400, headers: ERROR_HEADERS }
      );
    }

    let body: unknown;
    try {
      body = JSON.parse(bodyRead.text);
    } catch {
      return NextResponse.json(
        { code: 'VALIDATION_ERROR', error: 'Invalid JSON request body.', retryable: false },
        { status: 400, headers: ERROR_HEADERS }
      );
    }

    const parsed = authorizeSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        {
          code: 'VALIDATION_ERROR',
          error: 'Unsupported media MIME type or byte size exceeds policy limit.',
          retryable: false,
        },
        { status: 400, headers: ERROR_HEADERS }
      );
    }

    const result = await configured.service.authorizeUpload(actor, parsed.data);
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
      { code: 'INTERNAL_ERROR', error: 'Could not process media upload authorization.', retryable: true },
      { status: 500, headers: ERROR_HEADERS }
    );
  }
}
