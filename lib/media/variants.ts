import { isSafePublicMediaOrigin } from '@/lib/media/config';
import { isValidOpaqueObjectKey } from '@/lib/media/keys';
import {
  MEDIA_PURPOSE_VARIANTS,
  MEDIA_VARIANT_MAX_DIMENSION,
  MEDIA_VARIANT_QUALITY,
  type MediaImageVariant,
  type MediaPurpose,
  type MediaVariantMap,
  type MediaVisibility,
} from '@/lib/media/types';

export const PUBLIC_MEDIA_CACHE_CONTROL = 'public, max-age=31536000, immutable';
export const PRIVATE_MEDIA_CACHE_CONTROL = 'private, no-store, max-age=0';

export interface VariantDeliveryOptions {
  objectKey: string;
  purpose: MediaPurpose;
  visibility: MediaVisibility;
  publicBaseUrl: string | null;
  imagesTransformEnabled: boolean;
  imagesTransformBaseUrl: string | null;
  sourceWidth?: number | null;
  sourceHeight?: number | null;
}

export function isApprovedMediaVariant(value: string | null | undefined): value is MediaImageVariant {
  return value === 'thumb' || value === 'card' || value === 'detail';
}

export function getAllowedVariantsForPurpose(purpose: MediaPurpose): readonly MediaImageVariant[] {
  return MEDIA_PURPOSE_VARIANTS[purpose];
}

/**
 * Resolves a single approved public variant URL.
 * - Rejects non-opaque keys and private media (fail closed).
 * - Never emits arbitrary width/height/quality parameters.
 * - Never upscales small images unnecessarily (`fit=scale-down`, skips Cloudflare transform
 *   if source is already within target bounds and transform is unnecessary when desired,
 *   or uses `fit=scale-down,format=auto,metadata=none` when Cloudflare Images is enabled).
 */
export function resolvePublicVariantUrl(
  options: VariantDeliveryOptions,
  variant: MediaImageVariant
): string | null {
  if (options.visibility !== 'public') return null;
  if (!isValidOpaqueObjectKey(options.objectKey)) return null;

  const allowed = getAllowedVariantsForPurpose(options.purpose);
  if (!allowed.includes(variant)) return null;

  const publicOrigin = options.publicBaseUrl?.replace(/\/+$/, '') ?? null;
  if (!publicOrigin || !isSafePublicMediaOrigin(publicOrigin)) return null;

  if (options.imagesTransformEnabled) {
    const transformOrigin = (options.imagesTransformBaseUrl ?? publicOrigin).replace(/\/+$/, '');
    if (!isSafePublicMediaOrigin(transformOrigin)) return null;

    const maxDim = MEDIA_VARIANT_MAX_DIMENSION[variant];
    const quality = MEDIA_VARIANT_QUALITY[variant];
    // Fixed, non-arbitrary Cloudflare Images transform directives:
    // fit=scale-down guarantees small source images are never upscaled;
    // format=auto negotiates AVIF/WebP with safe fallback; metadata=none strips EXIF.
    const directives = [
      `width=${maxDim}`,
      `height=${maxDim}`,
      'fit=scale-down',
      'format=auto',
      `quality=${quality}`,
      'metadata=none',
    ].join(',');
    return `${transformOrigin}/cdn-cgi/image/${directives}/${options.objectKey}`;
  }

  return `${publicOrigin}/${options.objectKey}`;
}

/**
 * Builds the approved variant map for a public media object.
 * Private media returns an empty map because private objects must be resolved
 * per-request through authorized short-lived signed URLs.
 */
export function buildPublicVariantMap(options: VariantDeliveryOptions): MediaVariantMap {
  if (options.visibility !== 'public') {
    return {};
  }

  const map: MediaVariantMap = {};
  for (const variant of getAllowedVariantsForPurpose(options.purpose)) {
    const url = resolvePublicVariantUrl(options, variant);
    if (url) {
      map[variant] = url;
    }
  }
  return map;
}

/**
 * Selects the optimal approved variant URL for a client UI display context,
 * gracefully falling back to canonical/legacy `mediaUrl` when variants are absent.
 */
export function pickDisplayMediaUrl(input: {
  variants?: MediaVariantMap | null;
  fallbackUrl?: string | null;
  preferred: MediaImageVariant;
}): string | null {
  const variants = input.variants;
  if (variants) {
    if (input.preferred === 'thumb') {
      return variants.thumb ?? variants.card ?? variants.detail ?? input.fallbackUrl ?? null;
    }
    if (input.preferred === 'card') {
      return variants.card ?? variants.detail ?? variants.thumb ?? input.fallbackUrl ?? null;
    }
    return variants.detail ?? variants.card ?? variants.thumb ?? input.fallbackUrl ?? null;
  }
  return input.fallbackUrl ?? null;
}
