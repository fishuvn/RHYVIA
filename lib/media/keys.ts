import type { AllowedMediaImageMime, MediaImageVariant, MediaPurpose } from '@/lib/media/types';

const PURPOSE_SLUG: Record<MediaPurpose, 'vp' | 'av' | 'rm'> = {
  venue_photo: 'vp',
  avatar: 'av',
  report_media: 'rm',
};

const MIME_TO_EXT: Record<AllowedMediaImageMime, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/avif': 'avif',
};

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const OPAQUE_KEY_REGEX =
  /^m\/(vp|av|rm)\/20\d{2}\/(0[1-9]|1[0-2])\/[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/(src|v-thumb|v-card|v-detail)\.(jpg|png|webp|avif)$/;

/**
 * Generates a deterministic, opaque, PII-free object key.
 * Format: m/{vp|av|rm}/{yyyy}/{mm}/{mediaId}/{src|v-variant}.{ext}
 */
export function buildOpaqueMediaObjectKey(input: {
  purpose: MediaPurpose;
  mediaId: string;
  mimeType: AllowedMediaImageMime;
  now?: Date;
  variant?: MediaImageVariant;
}): string {
  const normalizedId = input.mediaId.trim().toLowerCase();
  if (!UUID_REGEX.test(normalizedId)) {
    throw new Error('INVALID_MEDIA_ID');
  }
  const slug = PURPOSE_SLUG[input.purpose];
  const ext = MIME_TO_EXT[input.mimeType];
  if (!slug || !ext) {
    throw new Error('INVALID_MEDIA_PURPOSE_OR_MIME');
  }
  const timestamp = input.now ?? new Date();
  const year = String(timestamp.getUTCFullYear());
  const month = String(timestamp.getUTCMonth() + 1).padStart(2, '0');
  const slot = input.variant ? `v-${input.variant}` : 'src';
  return `m/${slug}/${year}/${month}/${normalizedId}/${slot}.${ext}`;
}

/**
 * Strictly validates an opaque M8 media object key against traversal,
 * control characters, URL injection, and arbitrary client-supplied paths.
 */
export function isValidOpaqueObjectKey(key: string | null | undefined): boolean {
  if (!key || typeof key !== 'string') return false;
  if (key.length > 512) return false;
  if (key.includes('..') || key.includes('\\') || key.includes('?') || key.includes('#')) {
    return false;
  }
  return OPAQUE_KEY_REGEX.test(key);
}

/**
 * Extracts bucket + storage path from a legacy Supabase Storage public URL
 * strictly matching the configured Supabase project origin.
 */
export function parseLegacySupabaseStorageUrl(
  mediaUrl: string | null | undefined,
  supabaseOrigin: string | null | undefined
): { bucket: 'venue-media' | 'report-media'; objectPath: string } | null {
  if (!mediaUrl || !supabaseOrigin) return null;
  const trimmed = mediaUrl.trim();
  if (
    trimmed.includes('..') ||
    /%2e/i.test(trimmed) ||
    trimmed.includes('\\') ||
    trimmed.includes('\0')
  ) {
    return null;
  }
  try {
    const parsedUrl = new URL(trimmed);
    const parsedOrigin = new URL(supabaseOrigin.trim());
    if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') return null;
    if (parsedUrl.origin !== parsedOrigin.origin) return null;

    const match = parsedUrl.pathname.match(
      /^\/storage\/v1\/object\/(?:public|authenticated)\/(venue-media|report-media)\/(.+)$/
    );
    if (!match) return null;

    const bucket = match[1] as 'venue-media' | 'report-media';
    const rawPath = decodeURIComponent(match[2]);
    if (
      !rawPath ||
      rawPath.startsWith('/') ||
      rawPath.includes('..') ||
      rawPath.includes('\\') ||
      rawPath.includes('\0')
    ) {
      return null;
    }

    return { bucket, objectPath: rawPath };
  } catch {
    return null;
  }
}
