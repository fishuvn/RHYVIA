'use client';

import { uploadMediaWithM8Lifecycle } from '@/lib/media/client';

export type MediaUploadResult =
  | { ok: true; url: string; mediaId: string; mediaType: 'image' }
  | { ok: false; message: string };

/**
 * Legacy direct Supabase Storage uploads have been retired (Gate E1 / F-B11).
 * All web media uploads must use the M8 server-authorized R2 lifecycle with
 * magic-byte validation, EXIF/GPS stripping, and per-user quotas.
 */
export async function uploadVenuePhotoFile(
  file: File,
  venueId?: string | null
): Promise<MediaUploadResult> {
  const res = await uploadMediaWithM8Lifecycle({
    file,
    purpose: 'venue_photo',
    entityId: venueId ?? null,
  });
  if (!res.ok) {
    return { ok: false, message: res.message };
  }
  if (!res.media.canonicalUrl) {
    return { ok: false, message: 'Uploaded venue photo did not return a public URL.' };
  }
  return {
    ok: true,
    url: res.media.canonicalUrl,
    mediaId: res.media.mediaId,
    mediaType: 'image',
  };
}
