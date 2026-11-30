export const VENUE_MEDIA_BUCKET = 'venue-media';
export const REPORT_MEDIA_BUCKET = 'report-media';

export const MAX_VENUE_IMAGE_BYTES = 8 * 1024 * 1024; // 8 MB
export const MAX_REPORT_IMAGE_BYTES = 8 * 1024 * 1024; // 8 MB
export const MAX_REPORT_VIDEO_BYTES = 25 * 1024 * 1024; // 25 MB

export const ALLOWED_IMAGE_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/avif',
] as const;

export const ALLOWED_VIDEO_MIME_TYPES = [
  'video/mp4',
  'video/webm',
  'video/quicktime',
] as const;

const MIME_TO_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/avif': 'avif',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
};

export type ReportMediaKind = 'image' | 'video';

export interface MediaFileLike {
  name: string;
  type: string;
  size: number;
}

export type MediaValidationResult =
  | { ok: true; kind: ReportMediaKind; ext: string }
  | { ok: false; message: string };

export function validateVenuePhotoFile(file: MediaFileLike): MediaValidationResult {
  const mime = file.type.trim().toLowerCase();
  if (!(ALLOWED_IMAGE_MIME_TYPES as readonly string[]).includes(mime)) {
    return {
      ok: false,
      message: 'Venue photos must be JPG, PNG, WebP, or AVIF images.',
    };
  }
  if (file.size <= 0 || file.size > MAX_VENUE_IMAGE_BYTES) {
    return {
      ok: false,
      message: 'Venue photo must be smaller than 8 MB.',
    };
  }
  return { ok: true, kind: 'image', ext: MIME_TO_EXT[mime] ?? 'jpg' };
}

export function validateReportMediaFile(file: MediaFileLike): MediaValidationResult {
  const mime = file.type.trim().toLowerCase();
  if ((ALLOWED_IMAGE_MIME_TYPES as readonly string[]).includes(mime)) {
    if (file.size <= 0 || file.size > MAX_REPORT_IMAGE_BYTES) {
      return { ok: false, message: 'Report image must be smaller than 8 MB.' };
    }
    return { ok: true, kind: 'image', ext: MIME_TO_EXT[mime] ?? 'jpg' };
  }

  if ((ALLOWED_VIDEO_MIME_TYPES as readonly string[]).includes(mime)) {
    if (file.size <= 0 || file.size > MAX_REPORT_VIDEO_BYTES) {
      return { ok: false, message: 'Report video must be smaller than 25 MB.' };
    }
    return { ok: true, kind: 'video', ext: MIME_TO_EXT[mime] ?? 'mp4' };
  }

  return {
    ok: false,
    message: 'Attachments must be JPG, PNG, WebP, AVIF images or MP4, WebM, MOV videos.',
  };
}

export function isSafeMediaHttpsUrl(raw: string | null | undefined): boolean {
  if (!raw) return false;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 500 || /\s/.test(trimmed)) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    return /^https:\/\/[^\s/@]+(?:\/[^\s]*)?$/i.test(trimmed);
  } catch {
    return false;
  }
}

export function buildUserMediaStoragePath(userId: string, ext: string): string {
  const safeExt = ext.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'bin';
  const id =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  return `${userId}/${id}.${safeExt}`;
}
