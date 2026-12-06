'use client';

import { useState } from 'react';
import { ImageOff } from 'lucide-react';
import type { MediaImageVariant, MediaVariantMap } from '@/lib/media/types';
import { isSafeMediaHttpsUrl } from '@/lib/media/validation';
import { pickDisplayMediaUrl } from '@/lib/media/variants';

export interface MediaImageProps {
  variants?: MediaVariantMap | null;
  fallbackUrl?: string | null;
  preferred: MediaImageVariant;
  alt: string;
  width: number;
  height: number;
  className?: string;
  fallbackLabel?: string;
}

/**
 * Layout-shift-free, variant-aware image display with explicit loading, missing,
 * and error states (never renders broken browser icons or unsafe URLs).
 */
export function MediaImage({
  variants,
  fallbackUrl,
  preferred,
  alt,
  width,
  height,
  className = 'h-full w-full object-cover',
  fallbackLabel = 'Image unavailable',
}: MediaImageProps) {
  const resolved = pickDisplayMediaUrl({ variants, fallbackUrl, preferred });
  const safeSrc = resolved && isSafeMediaHttpsUrl(resolved) ? resolved : null;
  const [failedSrc, setFailedSrc] = useState<string | null>(null);

  if (!safeSrc || failedSrc === safeSrc) {
    return (
      <div
        role="img"
        aria-label={alt || fallbackLabel}
        className="flex h-full w-full flex-col items-center justify-center gap-1.5 bg-subtle px-3 text-center text-xs text-ink-muted"
      >
        <ImageOff className="h-5 w-5" aria-hidden="true" />
        <span>{fallbackLabel}</span>
      </div>
    );
  }

  return (
    /* eslint-disable-next-line @next/next/no-img-element */
    <img
      src={safeSrc}
      alt={alt}
      width={width}
      height={height}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFailedSrc(safeSrc)}
      className={className}
    />
  );
}
