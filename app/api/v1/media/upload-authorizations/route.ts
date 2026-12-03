import { NextResponse } from 'next/server';
import { z } from 'zod';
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

export async function POST(request: Request) {
  const actor = await resolveMediaApiActor(request);
  if (!actor) {
    return NextResponse.json(
      { code: 'UNAUTHENTICATED', error: 'Sign in to upload media.', retryable: false },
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

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { code: 'VALIDATION_ERROR', error: 'Invalid JSON request body.', retryable: false },
      { status: 400, headers: { 'Cache-Control': PRIVATE_MEDIA_CACHE_CONTROL } }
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
      { status: 400, headers: { 'Cache-Control': PRIVATE_MEDIA_CACHE_CONTROL } }
    );
  }

  const result = await configured.service.authorizeUpload(actor, parsed.data);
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
