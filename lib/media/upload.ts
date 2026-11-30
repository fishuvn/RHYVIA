'use client';

import { createBrowserSupabaseClient } from '@/lib/supabase/client';
import {
  buildUserMediaStoragePath,
  REPORT_MEDIA_BUCKET,
  validateReportMediaFile,
  validateVenuePhotoFile,
  VENUE_MEDIA_BUCKET,
  type ReportMediaKind,
} from '@/lib/media/validation';

export type MediaUploadResult =
  | { ok: true; url: string; mediaType: ReportMediaKind; path: string }
  | { ok: false; message: string };

async function uploadToBucket(
  bucket: string,
  file: File,
  ext: string,
  kind: ReportMediaKind
): Promise<MediaUploadResult> {
  const supabase = createBrowserSupabaseClient();
  if (!supabase) {
    return { ok: false, message: 'Supabase storage is not configured in this environment.' };
  }

  const {
    data: { user },
    error: authErr,
  } = await supabase.auth.getUser();

  if (authErr || !user) {
    return { ok: false, message: 'Sign in before uploading photos or videos.' };
  }

  const path = buildUserMediaStoragePath(user.id, ext);
  const { error: uploadErr } = await supabase.storage.from(bucket).upload(path, file, {
    contentType: file.type,
    cacheControl: '3600',
    upsert: false,
  });

  if (uploadErr) {
    return {
      ok: false,
      message:
        'Upload failed. Ensure migration 202611300001_media_attachments.sql has been applied in Supabase.',
    };
  }

  const { data: publicUrlData } = supabase.storage.from(bucket).getPublicUrl(path);
  return {
    ok: true,
    url: publicUrlData.publicUrl,
    mediaType: kind,
    path,
  };
}

export async function uploadVenuePhotoFile(file: File): Promise<MediaUploadResult> {
  const check = validateVenuePhotoFile(file);
  if (!check.ok) {
    return { ok: false, message: check.message };
  }
  return uploadToBucket(VENUE_MEDIA_BUCKET, file, check.ext, check.kind);
}

export async function uploadReportMediaFile(file: File): Promise<MediaUploadResult> {
  const check = validateReportMediaFile(file);
  if (!check.ok) {
    return { ok: false, message: check.message };
  }
  return uploadToBucket(REPORT_MEDIA_BUCKET, file, check.ext, check.kind);
}
