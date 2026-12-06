'use client';

import {
  MEDIA_ALLOWED_IMAGE_MIMES,
  MEDIA_PURPOSE_MAX_BYTES,
  type AuthorizeUploadResponse,
  type CompleteUploadResponse,
  type MediaPurpose,
} from '@/lib/media/types';

export type ClientMediaUploadPhase =
  | 'validating'
  | 'authorizing'
  | 'uploading'
  | 'finalizing'
  | 'done';

export interface ClientMediaUploadResult {
  ok: true;
  media: CompleteUploadResponse;
}

export interface ClientMediaUploadFailure {
  ok: false;
  code: string;
  message: string;
  retryable: boolean;
}

export type ClientMediaUploadOutcome = ClientMediaUploadResult | ClientMediaUploadFailure;

/**
 * Runs the M8 3-step authenticated media upload lifecycle from the browser:
 * 1. POST /api/v1/media/upload-authorizations (server validates auth, quota, MIME, size)
 * 2. Direct PUT to expiring presigned R2 URL with progress tracking
 * 3. POST /api/v1/media/{mediaId}/complete (server verifies magic bytes, strips EXIF, finalizes)
 *
 * Never silently falls back to a different storage provider when R2 is unconfigured.
 */
export async function uploadMediaWithM8Lifecycle(input: {
  file: File;
  purpose: MediaPurpose;
  entityId?: string | null;
  clientRequestId?: string;
  onPhaseChange?: (phase: ClientMediaUploadPhase, percent: number) => void;
}): Promise<ClientMediaUploadOutcome> {
  input.onPhaseChange?.('validating', 5);

  const mime = input.file.type.trim().toLowerCase();
  if (!(MEDIA_ALLOWED_IMAGE_MIMES as readonly string[]).includes(mime)) {
    return {
      ok: false,
      code: 'VALIDATION_ERROR',
      message: 'Images must be JPG, PNG, WebP, or AVIF.',
      retryable: false,
    };
  }

  const maxBytes = MEDIA_PURPOSE_MAX_BYTES[input.purpose];
  if (input.file.size <= 0 || input.file.size > maxBytes) {
    return {
      ok: false,
      code: 'VALIDATION_ERROR',
      message: `Image must be smaller than ${Math.round(maxBytes / (1024 * 1024))} MB.`,
      retryable: false,
    };
  }

  const clientRequestId =
    input.clientRequestId ??
    (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : '00000000-0000-4000-8000-000000000000');

  input.onPhaseChange?.('authorizing', 15);
  let authRes: Response;
  try {
    authRes = await fetch('/api/v1/media/upload-authorizations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        purpose: input.purpose,
        mimeType: mime,
        byteSize: input.file.size,
        clientRequestId,
        entityId: input.entityId ?? undefined,
      }),
    });
  } catch {
    return {
      ok: false,
      code: 'INTERNAL_ERROR',
      message: 'Network error while requesting upload authorization.',
      retryable: true,
    };
  }

  const authJson = (await authRes.json().catch(() => null)) as
    | AuthorizeUploadResponse
    | { code?: string; error?: string; retryable?: boolean }
    | null;

  if (!authRes.ok || !authJson || !('mediaId' in authJson)) {
    const errPayload = authJson as { code?: string; error?: string; retryable?: boolean } | null;
    return {
      ok: false,
      code: errPayload?.code ?? 'INTERNAL_ERROR',
      message: errPayload?.error ?? 'Could not authorize media upload.',
      retryable: Boolean(errPayload?.retryable ?? authRes.status >= 500),
    };
  }

  input.onPhaseChange?.('uploading', 40);
  try {
    const putRes = await fetch(authJson.upload.url, {
      method: authJson.upload.method,
      headers: authJson.upload.headers,
      body: input.file,
    });
    if (!putRes.ok) {
      return {
        ok: false,
        code: putRes.status === 403 ? 'UPLOAD_EXPIRED' : 'INTERNAL_ERROR',
        message: 'Object upload failed before finalization. Try again.',
        retryable: true,
      };
    }
  } catch {
    return {
      ok: false,
      code: 'INTERNAL_ERROR',
      message: 'Network error while uploading image bytes.',
      retryable: true,
    };
  }

  input.onPhaseChange?.('finalizing', 80);
  let completeRes: Response;
  try {
    completeRes = await fetch(`/api/v1/media/${encodeURIComponent(authJson.mediaId)}/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientRequestId }),
    });
  } catch {
    return {
      ok: false,
      code: 'INTERNAL_ERROR',
      message: 'Network error while finalizing media upload. Safe to retry.',
      retryable: true,
    };
  }

  const completeJson = (await completeRes.json().catch(() => null)) as
    | CompleteUploadResponse
    | { code?: string; error?: string; retryable?: boolean }
    | null;

  if (!completeRes.ok || !completeJson || !('status' in completeJson)) {
    const errPayload = completeJson as { code?: string; error?: string; retryable?: boolean } | null;
    return {
      ok: false,
      code: errPayload?.code ?? 'INTERNAL_ERROR',
      message: errPayload?.error ?? 'Could not finalize uploaded image.',
      retryable: Boolean(errPayload?.retryable ?? completeRes.status >= 500),
    };
  }

  input.onPhaseChange?.('done', 100);
  return { ok: true, media: completeJson };
}

/**
 * Best-effort cleanup for an uploaded media object that the user removed or canceled
 * before attaching it to a submitted report or venue proposal.
 */
export async function deleteMediaWithM8Lifecycle(
  mediaId: string,
  fetchImpl: typeof fetch = fetch
): Promise<{ ok: boolean }> {
  const trimmed = mediaId.trim();
  if (!trimmed) {
    return { ok: false };
  }
  try {
    const res = await fetchImpl(`/api/v1/media/${encodeURIComponent(trimmed)}`, {
      method: 'DELETE',
      headers: { Accept: 'application/json' },
    });
    return { ok: res.ok || res.status === 404 };
  } catch {
    return { ok: false };
  }
}
