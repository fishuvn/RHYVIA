export type MediaProviderName = 'cloudflare_r2' | 'supabase_storage';

export type MediaPurpose = 'venue_photo' | 'avatar' | 'report_media';

export type MediaVisibility = 'public' | 'private';

export type MediaImageVariant = 'thumb' | 'card' | 'detail';

export type MediaProcessingStatus =
  | 'pending_upload'
  | 'processing'
  | 'ready'
  | 'failed'
  | 'pending_delete'
  | 'deleted';

export type MediaDeletionStatus = 'active' | 'queued' | 'deleted' | 'failed';

export type MediaEntityType = 'venue' | 'profile' | 'problem_report' | 'venue_change_request';

export type MediaDeletionReason =
  | 'user_delete'
  | 'mod_delete'
  | 'replace'
  | 'account_delete'
  | 'entity_delete'
  | 'expired_pending'
  | 'failed_processing'
  | 'migration_cleanup';

export type MediaApiErrorCode =
  | 'UNCONFIGURED'
  | 'STORAGE_ROUTE_MISMATCH'
  | 'UNAUTHENTICATED'
  | 'SUSPENDED'
  | 'FORBIDDEN'
  | 'VALIDATION_ERROR'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'RATE_LIMITED'
  | 'UPLOAD_EXPIRED'
  | 'INTERNAL_ERROR';

export interface MediaStorageScope {
  provider: MediaProviderName;
  buckets: readonly string[];
}

export const MEDIA_ALLOWED_IMAGE_MIMES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/avif',
] as const;

export type AllowedMediaImageMime = (typeof MEDIA_ALLOWED_IMAGE_MIMES)[number];

export const MEDIA_VARIANT_MAX_DIMENSION: Record<MediaImageVariant, number> = {
  thumb: 240,
  card: 640,
  detail: 1600,
};

export const MEDIA_VARIANT_QUALITY: Record<MediaImageVariant, number> = {
  thumb: 80,
  card: 82,
  detail: 85,
};

export const MEDIA_PURPOSE_VARIANTS: Record<MediaPurpose, readonly MediaImageVariant[]> = {
  avatar: ['thumb', 'card'],
  venue_photo: ['thumb', 'card', 'detail'],
  report_media: ['card', 'detail'],
};

export const MEDIA_PURPOSE_MAX_BYTES: Record<MediaPurpose, number> = {
  avatar: 4 * 1024 * 1024, // 4 MB
  venue_photo: 8 * 1024 * 1024, // 8 MB
  report_media: 8 * 1024 * 1024, // 8 MB
};

export const MEDIA_MAX_IMAGE_DIMENSION = 8192;
export const MEDIA_MAX_IMAGE_PIXELS = 25_000_000; // 25 MP decompression-bomb ceiling

export const MEDIA_PURPOSE_VISIBILITY: Record<MediaPurpose, MediaVisibility> = {
  avatar: 'public',
  venue_photo: 'public',
  report_media: 'private',
};

export const MEDIA_USER_QUOTA_LIMITS = {
  maxActiveObjectsPerUser: 200,
  maxActiveBytesPerUser: 500 * 1024 * 1024, // 500 MB
  maxAuthorizationsPerWindow: 20,
  authorizationWindowSeconds: 600,
} as const;

export interface MediaVariantMap {
  thumb?: string;
  card?: string;
  detail?: string;
}

export interface MediaObjectRecord {
  id: string;
  ownerId: string | null;
  provider: MediaProviderName;
  bucket: string;
  objectKey: string;
  purpose: MediaPurpose;
  visibility: MediaVisibility;
  mimeType: AllowedMediaImageMime;
  expectedByteSize: number;
  byteSize: number | null;
  width: number | null;
  height: number | null;
  orientation: number | null;
  sha256Checksum: string | null;
  exifStripped: boolean;
  variants: MediaVariantMap;
  status: MediaProcessingStatus;
  deletionStatus: MediaDeletionStatus;
  clientRequestId: string | null;
  entityType: MediaEntityType | null;
  entityId: string | null;
  uploadExpiresAt: string;
  finalizedAt: string | null;
  deletedAt: string | null;
  failureCode: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MediaDeletionOutboxRecord {
  id: string;
  mediaObjectId: string | null;
  provider: MediaProviderName;
  bucket: string;
  objectKey: string;
  reason: MediaDeletionReason;
  status: 'pending' | 'processing' | 'completed' | 'dead_letter';
  attempts: number;
  maxAttempts: number;
  nextAttemptAt: string;
  leaseExpiresAt: string | null;
  lastErrorCode: string | null;
}

export interface AuthorizeUploadResponse {
  mediaId: string;
  objectKey: string;
  provider: MediaProviderName;
  purpose: MediaPurpose;
  visibility: MediaVisibility;
  status: 'pending_upload';
  maxBytes: number;
  upload: {
    method: 'PUT';
    url: string;
    headers: Record<string, string>;
    expiresAt: string;
  };
}

export interface CompleteUploadResponse {
  mediaId: string;
  status: 'ready';
  visibility: MediaVisibility;
  purpose: MediaPurpose;
  mimeType: AllowedMediaImageMime;
  byteSize: number;
  width: number;
  height: number;
  exifStripped: boolean;
  canonicalUrl: string | null;
  variants: MediaVariantMap;
  expiresAt?: string;
  idempotentReplay: boolean;
}

export interface ResolveMediaUrlResponse {
  mediaId: string;
  variant: MediaImageVariant;
  visibility: MediaVisibility;
  url: string;
  cacheControl: string;
  expiresAt?: string;
}

export interface DeleteMediaResponse {
  mediaId: string;
  deletionStatus: 'deleted' | 'queued';
  retryable: boolean;
  idempotentReplay: boolean;
}

export interface MediaErrorResponse {
  code: MediaApiErrorCode;
  error: string;
  retryable: boolean;
}
