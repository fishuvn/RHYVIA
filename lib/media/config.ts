import type { MediaProviderName } from '@/lib/media/types';

export interface CloudflareR2Config {
  provider: 'cloudflare_r2';
  accountId: string;
  bucket: string;
  privateBucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  endpoint: string;
  publicBaseUrl: string | null;
  imagesTransformEnabled: boolean;
  imagesTransformBaseUrl: string | null;
  uploadTtlSeconds: number;
  signedReadTtlSeconds: number;
  requestTimeoutMs: number;
  maxRetries: number;
}

export type MediaConfigValidationResult =
  | { ok: true; config: CloudflareR2Config }
  | { ok: false; missing: string[]; message: string };

const DEFAULT_UPLOAD_TTL_SECONDS = 300;
const DEFAULT_SIGNED_READ_TTL_SECONDS = 300;
const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_RETRIES = 2;

const PRIVATE_HOST_PATTERN =
  /^(localhost|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|169\.254\.\d+\.\d+|172\.(1[6-9]|2\d|3[0-1])\.\d+\.\d+|\[::1\]|0\.0\.0\.0)$/i;

function clean(value: string | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function parseBoundedInt(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number
): number {
  const cleaned = clean(raw);
  if (!cleaned || !/^\d+$/.test(cleaned)) return fallback;
  const parsed = Number.parseInt(cleaned, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

export function isSafePublicMediaOrigin(raw: string | null): boolean {
  if (!raw) return false;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    if (PRIVATE_HOST_PATTERN.test(parsed.hostname)) return false;
    if (parsed.search || parsed.hash) return false;
    return true;
  } catch {
    return false;
  }
}

export function isValidR2EndpointUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    if (parsed.username || parsed.password) return false;
    // Allow http only for local mock/emulator endpoints during tests; require https otherwise
    if (parsed.protocol === 'http:' && !/^(127\.0\.0\.1|localhost)$/i.test(parsed.hostname)) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function getConfiguredMediaProviderName(
  source: Record<string, string | undefined> = process.env
): MediaProviderName {
  const raw = clean(source.RHYVIA_MEDIA_PROVIDER)?.toLowerCase();
  if (raw === 'supabase_storage') return 'supabase_storage';
  return 'cloudflare_r2';
}

/**
 * Validates server-only Cloudflare R2 configuration.
 * Fails closed with exact missing variable names — never silently falls back to another provider.
 */
export function validateCloudflareR2Config(
  source: Record<string, string | undefined> = process.env
): MediaConfigValidationResult {
  const missing: string[] = [];

  const accountId = clean(source.CLOUDFLARE_R2_ACCOUNT_ID);
  const bucket = clean(source.CLOUDFLARE_R2_BUCKET);
  const privateBucket = clean(source.CLOUDFLARE_R2_PRIVATE_BUCKET);
  const accessKeyId = clean(source.CLOUDFLARE_R2_ACCESS_KEY_ID);
  const secretAccessKey = clean(source.CLOUDFLARE_R2_SECRET_ACCESS_KEY);

  if (!accountId) missing.push('CLOUDFLARE_R2_ACCOUNT_ID');
  if (!bucket) missing.push('CLOUDFLARE_R2_BUCKET');
  if (!privateBucket) missing.push('CLOUDFLARE_R2_PRIVATE_BUCKET');
  if (!accessKeyId) missing.push('CLOUDFLARE_R2_ACCESS_KEY_ID');
  if (!secretAccessKey) missing.push('CLOUDFLARE_R2_SECRET_ACCESS_KEY');

  if (missing.length > 0) {
    return {
      ok: false,
      missing,
      message: `Cloudflare R2 storage is not configured. Missing server env vars: ${missing.join(', ')}.`,
    };
  }

  if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket!)) {
    return {
      ok: false,
      missing: ['CLOUDFLARE_R2_BUCKET'],
      message:
        'CLOUDFLARE_R2_BUCKET must be a valid lowercase S3/R2 bucket name (3-63 chars, lowercase alphanumeric and hyphens).',
    };
  }

  if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(privateBucket!)) {
    return {
      ok: false,
      missing: ['CLOUDFLARE_R2_PRIVATE_BUCKET'],
      message:
        'CLOUDFLARE_R2_PRIVATE_BUCKET must be a valid lowercase S3/R2 bucket name (3-63 chars, lowercase alphanumeric and hyphens).',
    };
  }

  if (privateBucket!.toLowerCase() === bucket!.toLowerCase()) {
    return {
      ok: false,
      missing: ['CLOUDFLARE_R2_PRIVATE_BUCKET'],
      message:
        'CLOUDFLARE_R2_PRIVATE_BUCKET must be a dedicated private bucket distinct from CLOUDFLARE_R2_BUCKET.',
    };
  }

  const endpointOverride = clean(source.CLOUDFLARE_R2_ENDPOINT);
  const endpoint = (endpointOverride ?? `https://${accountId!}.r2.cloudflarestorage.com`).replace(
    /\/+$/,
    ''
  );
  if (!isValidR2EndpointUrl(endpoint)) {
    return {
      ok: false,
      missing: ['CLOUDFLARE_R2_ENDPOINT'],
      message: 'CLOUDFLARE_R2_ENDPOINT must be a valid HTTPS URL (without credentials).',
    };
  }

  const publicBaseRaw = clean(source.CLOUDFLARE_R2_PUBLIC_BASE_URL)?.replace(/\/+$/, '') ?? null;
  if (publicBaseRaw && !isSafePublicMediaOrigin(publicBaseRaw)) {
    return {
      ok: false,
      missing: ['CLOUDFLARE_R2_PUBLIC_BASE_URL'],
      message: 'CLOUDFLARE_R2_PUBLIC_BASE_URL must be a safe public HTTPS origin without credentials or query parameters.',
    };
  }

  const imagesTransformEnabled = clean(source.CLOUDFLARE_IMAGES_ENABLED)?.toLowerCase() === 'true';
  const transformBaseRaw =
    clean(source.CLOUDFLARE_IMAGES_TRANSFORM_BASE_URL)?.replace(/\/+$/, '') ?? publicBaseRaw;
  if (imagesTransformEnabled && !isSafePublicMediaOrigin(transformBaseRaw)) {
    return {
      ok: false,
      missing: ['CLOUDFLARE_IMAGES_TRANSFORM_BASE_URL'],
      message: 'CLOUDFLARE_IMAGES_ENABLED=true requires a valid public HTTPS CLOUDFLARE_IMAGES_TRANSFORM_BASE_URL or CLOUDFLARE_R2_PUBLIC_BASE_URL.',
    };
  }

  return {
    ok: true,
    config: {
      provider: 'cloudflare_r2',
      accountId: accountId!,
      bucket: bucket!,
      privateBucket: privateBucket!,
      accessKeyId: accessKeyId!,
      secretAccessKey: secretAccessKey!,
      endpoint,
      publicBaseUrl: publicBaseRaw,
      imagesTransformEnabled,
      imagesTransformBaseUrl: transformBaseRaw,
      uploadTtlSeconds: parseBoundedInt(
        source.RHYVIA_MEDIA_UPLOAD_TTL_SECONDS,
        DEFAULT_UPLOAD_TTL_SECONDS,
        60,
        900
      ),
      signedReadTtlSeconds: parseBoundedInt(
        source.RHYVIA_MEDIA_SIGNED_READ_TTL_SECONDS,
        DEFAULT_SIGNED_READ_TTL_SECONDS,
        60,
        900
      ),
      requestTimeoutMs: parseBoundedInt(
        source.RHYVIA_MEDIA_TIMEOUT_MS,
        DEFAULT_REQUEST_TIMEOUT_MS,
        1_000,
        30_000
      ),
      maxRetries: parseBoundedInt(source.RHYVIA_MEDIA_MAX_RETRIES, DEFAULT_MAX_RETRIES, 0, 5),
    },
  };
}

export function isCloudflareR2Configured(
  source: Record<string, string | undefined> = process.env
): boolean {
  return validateCloudflareR2Config(source).ok;
}
