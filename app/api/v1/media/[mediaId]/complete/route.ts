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

const MAX_COMPLETE_BODY_BYTES = 16_384;

const ERROR_HEADERS = {
  'Cache-Control': PRIVATE_MEDIA_CACHE_CONTROL,
  Vary: 'Authorization, Cookie',
};

async function readBoundedTextBody(
  request: Request,
  maxBytes: number
): Promise<{ ok: true; text: string } | { ok: false; tooLarge: boolean }> {
  const contentLengthHeader = request.headers.get('content-length');
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      return { ok: false, tooLarge: true };
    }
  }
  if (!request.body) {
    return { ok: true, text: '' };
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          // Best-effort stream cancel
        }
        return { ok: false, tooLarge: true };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, tooLarge: false };
  }
  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, text: new TextDecoder('utf-8').decode(combined) };
}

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
    const bodyRead = await readBoundedTextBody(request, MAX_COMPLETE_BODY_BYTES);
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
