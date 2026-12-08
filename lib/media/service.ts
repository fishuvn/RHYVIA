import type { AuthGuardProfile } from '@/lib/errors';
import { LocalSafeImageProcessor, type MediaImageProcessor } from '@/lib/media/image-processor';
import { buildOpaqueMediaObjectKey, isValidOpaqueObjectKey } from '@/lib/media/keys';
import { MediaProviderError, type MediaStorageProvider } from '@/lib/media/provider';
import {
  MEDIA_ALLOWED_IMAGE_MIMES,
  MEDIA_PURPOSE_MAX_BYTES,
  MEDIA_PURPOSE_VISIBILITY,
  MEDIA_USER_QUOTA_LIMITS,
  type AllowedMediaImageMime,
  type AuthorizeUploadResponse,
  type CompleteUploadResponse,
  type DeleteMediaResponse,
  type MediaApiErrorCode,
  type MediaDeletionOutboxRecord,
  type MediaDeletionReason,
  type MediaEntityType,
  type MediaErrorResponse,
  type MediaImageVariant,
  type MediaObjectRecord,
  type MediaProviderName,
  type MediaPurpose,
  type MediaStorageScope,
  type MediaVariantMap,
  type ResolveMediaUrlResponse,
} from '@/lib/media/types';
import {
  buildPublicVariantMap,
  isApprovedMediaVariant,
  PRIVATE_MEDIA_CACHE_CONTROL,
  PUBLIC_MEDIA_CACHE_CONTROL,
  resolvePublicVariantUrl,
} from '@/lib/media/variants';

export type MediaServiceResult<T> =
  | { ok: true; httpStatus: number; data: T; cacheControl?: string }
  | { ok: false; httpStatus: number; error: MediaErrorResponse };

export interface MediaUsageQuotaSnapshot {
  activeObjectCount: number;
  activeTotalBytes: number;
  recentAuthorizations: number;
}

export interface MediaRepository {
  findById(mediaId: string): Promise<MediaObjectRecord | null>;
  findByOwnerAndClientRequestId(
    ownerId: string,
    clientRequestId: string
  ): Promise<MediaObjectRecord | null>;
  getUserQuotaUsage(ownerId: string, windowSeconds: number): Promise<MediaUsageQuotaSnapshot>;
  createPendingMedia(input: {
    id: string;
    ownerId: string;
    provider: MediaObjectRecord['provider'];
    bucket: string;
    objectKey: string;
    purpose: MediaPurpose;
    visibility: MediaObjectRecord['visibility'];
    mimeType: AllowedMediaImageMime;
    expectedByteSize: number;
    clientRequestId: string;
    entityType: MediaEntityType | null;
    entityId: string | null;
    uploadExpiresAt: string;
  }): Promise<MediaObjectRecord>;
  markProcessing(mediaId: string): Promise<boolean>;
  markReady(input: {
    mediaId: string;
    byteSize: number;
    width: number;
    height: number;
    orientation: number;
    sha256Checksum: string;
    exifStripped: boolean;
    variants: MediaVariantMap;
    finalizedAt: string;
  }): Promise<MediaObjectRecord | null>;
  markFailed(mediaId: string, failureCode: string): Promise<void>;
  markDeleted(
    mediaId: string,
    deletedAt: string,
    allowedCurrentStatuses?: readonly MediaObjectRecord['status'][]
  ): Promise<boolean>;
  detachMediaFromEntities(record: MediaObjectRecord): Promise<void>;
  markPendingDeleteAndEnqueue(input: {
    mediaId: string;
    provider: MediaObjectRecord['provider'];
    bucket: string;
    objectKey: string;
    reason: MediaDeletionReason;
    lastErrorCode?: string | null;
    forceEnqueueIfDeleted?: boolean;
  }): Promise<void>;
  claimDeletionJobs(
    limit: number,
    leaseSeconds: number,
    scope: MediaStorageScope
  ): Promise<MediaDeletionOutboxRecord[]>;
  completeDeletionJob(jobId: string, succeeded: boolean, errorCode?: string | null): Promise<void>;
  listExpiredPendingUploads(
    nowIso: string,
    limit: number,
    scope: MediaStorageScope
  ): Promise<MediaObjectRecord[]>;
  attachMediaToEntity?(input: {
    record: MediaObjectRecord;
    actorId: string;
    canonicalUrl: string;
    caption?: string | null;
    photoType?: 'cabinet' | 'atmosphere' | 'entrance' | 'other';
    cabinetId?: string | null;
  }): Promise<void>;
}

export interface MediaDeliveryConfig {
  publicBaseUrl: string | null;
  imagesTransformEnabled: boolean;
  imagesTransformBaseUrl: string | null;
  uploadTtlSeconds: number;
  signedReadTtlSeconds: number;
}

export interface MediaServiceDeps {
  repository: MediaRepository;
  provider: MediaStorageProvider;
  privateProvider?: MediaStorageProvider;
  /**
   * Optional explicit additional storage providers (for example, an operator-authorized
   * multi-bucket cleanup worker). Each route is keyed strictly by (providerName, bucket).
   */
  additionalProviders?: readonly MediaStorageProvider[];
  delivery: MediaDeliveryConfig;
  processor?: MediaImageProcessor;
  now?: () => Date;
  generateId?: () => string;
}

export interface OutboxDrainBatchResult {
  claimed: number;
  completed: number;
  retried: number;
  routingRejected?: number;
  completionErrors?: number;
  budgetExhausted?: boolean;
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function err(
  httpStatus: number,
  code: MediaApiErrorCode,
  message: string,
  retryable = false
): MediaServiceResult<never> {
  return {
    ok: false,
    httpStatus,
    error: { code, error: message, retryable },
  };
}

function mapRepositoryError(
  caught: unknown,
  fallbackMessage: string
): MediaServiceResult<never> {
  if (caught instanceof MediaProviderError) {
    if (caught.code === 'AUTH_ERROR') {
      // Service-role DB permission failures are server-side infrastructure errors,
      // never misleading client 403 authorization rejections.
      return err(503, 'INTERNAL_ERROR', fallbackMessage, false);
    }
    if (caught.code === 'UNCONFIGURED') {
      return err(503, 'UNCONFIGURED', fallbackMessage, false);
    }
    if (caught.code === 'INVALID_INPUT') {
      return err(400, 'VALIDATION_ERROR', fallbackMessage, false);
    }
    if (caught.code === 'CONFLICT') {
      return err(409, 'CONFLICT', fallbackMessage, caught.retryable);
    }
    if (caught.code === 'NOT_FOUND') {
      return err(404, 'NOT_FOUND', fallbackMessage, false);
    }
    if (caught.code === 'RATE_LIMITED') {
      return err(
        caught.httpStatus && caught.httpStatus >= 400 ? caught.httpStatus : 429,
        'RATE_LIMITED',
        'Media storage is temporarily rate limited. Please retry shortly.',
        true
      );
    }
    const status = caught.httpStatus && caught.httpStatus >= 400 ? caught.httpStatus : 503;
    return err(status, 'INTERNAL_ERROR', fallbackMessage, caught.retryable);
  }
  return err(503, 'INTERNAL_ERROR', fallbackMessage, true);
}

function isModOrAdmin(actor: AuthGuardProfile | null): boolean {
  return (
    actor !== null &&
    !actor.is_banned &&
    (actor.role === 'moderator' || actor.role === 'admin')
  );
}

function resolveEntityTypeForPurpose(purpose: MediaPurpose): MediaEntityType {
  if (purpose === 'avatar') return 'profile';
  if (purpose === 'report_media') return 'problem_report';
  return 'venue';
}

export class MediaService {
  private readonly repo: MediaRepository;
  private readonly provider: MediaStorageProvider;
  private readonly privateProvider: MediaStorageProvider;
  private readonly storageRoutes: ReadonlyMap<string, MediaStorageProvider>;
  private readonly registeredProviders: ReadonlySet<MediaProviderName>;
  private readonly delivery: MediaDeliveryConfig;
  private readonly processor: MediaImageProcessor;
  private readonly now: () => Date;
  private readonly generateId: () => string;

  constructor(deps: MediaServiceDeps) {
    this.repo = deps.repository;
    this.provider = deps.provider;
    this.privateProvider = deps.privateProvider ?? deps.provider;
    this.delivery = deps.delivery;
    this.processor = deps.processor ?? new LocalSafeImageProcessor();
    this.now = deps.now ?? (() => new Date());
    this.generateId = deps.generateId ?? (() => crypto.randomUUID());

    const routes = new Map<string, MediaStorageProvider>();
    const providers = new Set<MediaProviderName>();
    const candidates: MediaStorageProvider[] = [
      this.provider,
      this.privateProvider,
      ...(deps.additionalProviders ?? []),
    ];
    for (const candidate of candidates) {
      const bucket = candidate.bucket.trim();
      if (!bucket) continue;
      const routeKey = `${candidate.providerName}:${bucket}`;
      if (!routes.has(routeKey)) {
        routes.set(routeKey, candidate);
      }
      providers.add(candidate.providerName);
    }
    this.storageRoutes = routes;
    this.registeredProviders = providers;
  }

  private storageForVisibility(visibility: MediaObjectRecord['visibility']): MediaStorageProvider {
    return visibility === 'private' ? this.privateProvider : this.provider;
  }

  /**
   * Returns the primary storage scope (provider + owned buckets) registered on this runtime.
   * Used to scope outbox claiming and expired-upload sweeps so staging and production workers
   * sharing one Supabase database never claim or mutate each other's buckets.
   */
  getOwnedStorageScope(): MediaStorageScope {
    const provider = this.provider.providerName;
    const buckets: string[] = [];
    for (const route of this.storageRoutes.values()) {
      const bucket = route.bucket.trim();
      if (route.providerName === provider && bucket && !buckets.includes(bucket)) {
        buckets.push(bucket);
      }
    }
    return { provider, buckets };
  }

  /**
   * Returns all owned storage scopes grouped by providerName, including any explicitly
   * registered `additionalProviders` (e.g., an operator-authorized legacy supabase_storage
   * cleanup worker running alongside cloudflare_r2).
   */
  getOwnedStorageScopes(): MediaStorageScope[] {
    const grouped = new Map<MediaProviderName, string[]>();
    for (const route of this.storageRoutes.values()) {
      const bucket = route.bucket.trim();
      if (!bucket) continue;
      const list = grouped.get(route.providerName) ?? [];
      if (!list.includes(bucket)) {
        list.push(bucket);
      }
      grouped.set(route.providerName, list);
    }
    return [...grouped.entries()].map(([provider, buckets]) => ({ provider, buckets }));
  }

  /**
   * Deterministic, fail-closed storage router (Gate E2.3 — R-01).
   * Matches BOTH exact providerName AND exact bucket name. Never falls back to a default
   * provider or bucket, preventing wrong-bucket 404s from being misinterpreted as deletion.
   */
  resolveStorageRoute(provider: string, bucket: string): MediaStorageProvider {
    const cleanProvider = typeof provider === 'string' ? provider.trim() : '';
    const cleanBucket = typeof bucket === 'string' ? bucket.trim() : '';

    if (!cleanProvider || !cleanBucket) {
      throw new MediaProviderError(
        'UNKNOWN_BUCKET',
        'Media storage identity is incomplete: provider and bucket are required.',
        { retryable: false, httpStatus: 409 }
      );
    }

    if (!this.registeredProviders.has(cleanProvider as MediaProviderName)) {
      throw new MediaProviderError(
        'PROVIDER_MISMATCH',
        `Storage provider "${cleanProvider}" is not registered on this runtime.`,
        { retryable: false, httpStatus: 409 }
      );
    }

    const matched = this.storageRoutes.get(`${cleanProvider}:${cleanBucket}`);
    if (!matched) {
      throw new MediaProviderError(
        'UNKNOWN_BUCKET',
        `Bucket "${cleanBucket}" is not registered for provider "${cleanProvider}" on this runtime.`,
        { retryable: false, httpStatus: 409 }
      );
    }

    if (matched.providerName !== cleanProvider || matched.bucket.trim() !== cleanBucket) {
      throw new MediaProviderError(
        'PROVIDER_MISMATCH',
        'Resolved storage route does not match the requested provider and bucket identity.',
        { retryable: false, httpStatus: 409 }
      );
    }

    return matched;
  }

  private canRouteStorage(provider: string, bucket: string): boolean {
    try {
      this.resolveStorageRoute(provider, bucket);
      return true;
    } catch {
      return false;
    }
  }

  async authorizeUpload(
    actor: AuthGuardProfile | null,
    input: {
      purpose: MediaPurpose;
      mimeType: string;
      byteSize: number;
      clientRequestId: string;
      entityId?: string | null;
    }
  ): Promise<MediaServiceResult<AuthorizeUploadResponse>> {
    if (!actor) {
      return err(401, 'UNAUTHENTICATED', 'Sign in to upload media.');
    }
    if (actor.is_banned) {
      return err(403, 'SUSPENDED', 'Your account is suspended and cannot upload media.');
    }

    if (!['venue_photo', 'avatar', 'report_media'].includes(input.purpose)) {
      return err(400, 'VALIDATION_ERROR', 'Unsupported media purpose.');
    }

    const normalizedMime = input.mimeType.trim().toLowerCase();
    if (!(MEDIA_ALLOWED_IMAGE_MIMES as readonly string[]).includes(normalizedMime)) {
      return err(
        400,
        'VALIDATION_ERROR',
        'Unsupported media MIME type or byte size exceeds policy limit.'
      );
    }
    const mimeType = normalizedMime as AllowedMediaImageMime;

    const maxBytes = MEDIA_PURPOSE_MAX_BYTES[input.purpose];
    if (!Number.isInteger(input.byteSize) || input.byteSize <= 0 || input.byteSize > maxBytes) {
      return err(
        400,
        'VALIDATION_ERROR',
        'Unsupported media MIME type or byte size exceeds policy limit.'
      );
    }

    if (!UUID_REGEX.test(input.clientRequestId)) {
      return err(400, 'VALIDATION_ERROR', 'clientRequestId must be a valid UUID.');
    }

    let entityType: MediaEntityType | null = null;
    let entityId: string | null = null;
    if (input.purpose === 'avatar') {
      if (input.entityId && input.entityId !== actor.id) {
        return err(403, 'FORBIDDEN', 'You can only upload an avatar for your own account.');
      }
      entityType = 'profile';
      entityId = actor.id;
    } else if (input.entityId) {
      if (!UUID_REGEX.test(input.entityId)) {
        return err(400, 'VALIDATION_ERROR', 'entityId must be a valid UUID.');
      }
      entityType = resolveEntityTypeForPurpose(input.purpose);
      entityId = input.entityId;
    }

    const now = this.now();

    // Idempotent retry for matching clientRequestId (only while pending & unexpired)
    let existing: MediaObjectRecord | null;
    try {
      existing = await this.repo.findByOwnerAndClientRequestId(actor.id, input.clientRequestId);
    } catch (caught) {
      return mapRepositoryError(caught, 'Could not verify existing media upload authorization.');
    }
    if (existing) {
      // Fail closed on foreign-bucket/provider records BEFORE inspecting payload fields.
      let existingStorage: MediaStorageProvider;
      try {
        existingStorage = this.resolveStorageRoute(existing.provider, existing.bucket);
      } catch {
        return err(
          409,
          'STORAGE_ROUTE_MISMATCH',
          'Existing upload authorization belongs to a storage bucket not owned by this environment.'
        );
      }
      if (
        existing.purpose !== input.purpose ||
        existing.mimeType !== mimeType ||
        existing.expectedByteSize !== input.byteSize ||
        existing.entityId !== entityId
      ) {
        return err(
          409,
          'CONFLICT',
          'clientRequestId was already used for a different media payload.'
        );
      }
      if (existing.status === 'pending_upload' && new Date(existing.uploadExpiresAt) > now) {
        const remainingSeconds = Math.max(
          60,
          Math.floor((new Date(existing.uploadExpiresAt).getTime() - now.getTime()) / 1000)
        );
        let grant: Awaited<ReturnType<MediaStorageProvider['createPresignedUpload']>>;
        try {
          grant = await existingStorage.createPresignedUpload({
            objectKey: existing.objectKey,
            contentType: existing.mimeType,
            contentLength: existing.expectedByteSize,
            expiresInSeconds: Math.min(this.delivery.uploadTtlSeconds, remainingSeconds),
            now,
          });
        } catch (caught) {
          return mapRepositoryError(caught, 'Could not create presigned upload URL.');
        }
        return {
          ok: true,
          httpStatus: 201,
          cacheControl: PRIVATE_MEDIA_CACHE_CONTROL,
          data: {
            mediaId: existing.id,
            objectKey: existing.objectKey,
            provider: existing.provider,
            purpose: existing.purpose,
            visibility: existing.visibility,
            status: 'pending_upload',
            maxBytes,
            upload: grant,
          },
        };
      }
      return err(
        409,
        'CONFLICT',
        'Upload authorization for this clientRequestId is already finalized or expired.'
      );
    }

    // Per-user rate & storage quota enforcement
    let quota: MediaUsageQuotaSnapshot;
    try {
      quota = await this.repo.getUserQuotaUsage(
        actor.id,
        MEDIA_USER_QUOTA_LIMITS.authorizationWindowSeconds
      );
    } catch (caught) {
      return mapRepositoryError(caught, 'Could not verify account media storage quota.');
    }
    if (quota.recentAuthorizations >= MEDIA_USER_QUOTA_LIMITS.maxAuthorizationsPerWindow) {
      return err(
        429,
        'RATE_LIMITED',
        'Too many upload requests. Wait a few minutes before uploading again.',
        true
      );
    }
    if (
      quota.activeObjectCount >= MEDIA_USER_QUOTA_LIMITS.maxActiveObjectsPerUser ||
      quota.activeTotalBytes + input.byteSize > MEDIA_USER_QUOTA_LIMITS.maxActiveBytesPerUser
    ) {
      return err(
        429,
        'RATE_LIMITED',
        'Account media storage quota reached. Delete unused photos before uploading more.',
        false
      );
    }

    const mediaId = this.generateId().toLowerCase();
    const objectKey = buildOpaqueMediaObjectKey({
      purpose: input.purpose,
      mediaId,
      mimeType,
      now,
    });
    const visibility = MEDIA_PURPOSE_VISIBILITY[input.purpose];
    const targetStorage = this.storageForVisibility(visibility);
    let uploadGrant: Awaited<ReturnType<MediaStorageProvider['createPresignedUpload']>>;
    try {
      uploadGrant = await targetStorage.createPresignedUpload({
        objectKey,
        contentType: mimeType,
        contentLength: input.byteSize,
        expiresInSeconds: this.delivery.uploadTtlSeconds,
        now,
      });
    } catch (caught) {
      return mapRepositoryError(caught, 'Could not create presigned upload URL.');
    }

    let record: MediaObjectRecord;
    try {
      record = await this.repo.createPendingMedia({
        id: mediaId,
        ownerId: actor.id,
        provider: targetStorage.providerName,
        bucket: targetStorage.bucket,
        objectKey,
        purpose: input.purpose,
        visibility,
        mimeType,
        expectedByteSize: input.byteSize,
        clientRequestId: input.clientRequestId,
        entityType,
        entityId,
        uploadExpiresAt: uploadGrant.expiresAt,
      });
    } catch (caught) {
      return mapRepositoryError(caught, 'Could not persist media upload authorization.');
    }

    return {
      ok: true,
      httpStatus: 201,
      cacheControl: PRIVATE_MEDIA_CACHE_CONTROL,
      data: {
        mediaId: record.id,
        objectKey: record.objectKey,
        provider: record.provider,
        purpose: record.purpose,
        visibility: record.visibility,
        status: 'pending_upload',
        maxBytes,
        upload: uploadGrant,
      },
    };
  }

  async completeUpload(
    actor: AuthGuardProfile | null,
    mediaId: string,
    options?: {
      caption?: string | null;
      photoType?: 'cabinet' | 'atmosphere' | 'entrance' | 'other';
      cabinetId?: string | null;
    }
  ): Promise<MediaServiceResult<CompleteUploadResponse>> {
    if (!actor) {
      return err(401, 'UNAUTHENTICATED', 'Sign in to complete media upload.');
    }
    if (actor.is_banned) {
      return err(403, 'SUSPENDED', 'Your account is suspended and cannot finalize media.');
    }
    if (!UUID_REGEX.test(mediaId)) {
      return err(400, 'VALIDATION_ERROR', 'Invalid mediaId.');
    }

    let record: MediaObjectRecord | null;
    try {
      record = await this.repo.findById(mediaId);
    } catch (caught) {
      return mapRepositoryError(caught, 'Could not load media record.');
    }
    if (!record) {
      return err(404, 'NOT_FOUND', 'Media record was not found.');
    }
    if (record.ownerId !== actor.id) {
      return err(403, 'FORBIDDEN', 'You do not own this media object.');
    }
    if (!isValidOpaqueObjectKey(record.objectKey)) {
      return err(400, 'VALIDATION_ERROR', 'Invalid media object key.');
    }

    // Fail closed BEFORE any state transition, expiry enqueue, markProcessing, or
    // private signed-URL replay if this record belongs to a foreign provider/bucket.
    let recordStorage: MediaStorageProvider;
    try {
      recordStorage = this.resolveStorageRoute(record.provider, record.bucket);
    } catch {
      return err(
        409,
        'STORAGE_ROUTE_MISMATCH',
        'Media object belongs to a storage provider or bucket not owned by this environment.'
      );
    }

    const completeReadyReplay = async (
      readyRecord: MediaObjectRecord
    ): Promise<MediaServiceResult<CompleteUploadResponse>> => {
      let replayResponse: CompleteUploadResponse;
      try {
        replayResponse = await this.buildCompleteResponse(readyRecord, true);
      } catch (caught) {
        if (
          caught instanceof MediaProviderError &&
          (caught.code === 'UNKNOWN_BUCKET' || caught.code === 'PROVIDER_MISMATCH')
        ) {
          return err(
            409,
            'STORAGE_ROUTE_MISMATCH',
            'Media object belongs to a storage provider or bucket not owned by this environment.'
          );
        }
        return mapRepositoryError(caught, 'Could not build finalized media response.');
      }

      // Idempotently ensure entity attachment completed (repairs missing attachment if
      // an earlier completion finalized media_objects but failed during attachMediaToEntity).
      if (this.repo.attachMediaToEntity && replayResponse.canonicalUrl) {
        try {
          await this.repo.attachMediaToEntity({
            record: readyRecord,
            actorId: actor.id,
            canonicalUrl: replayResponse.canonicalUrl,
            caption: options?.caption ?? null,
            photoType: options?.photoType,
            cabinetId: options?.cabinetId ?? null,
          });
        } catch (caught) {
          if (caught instanceof MediaProviderError && caught.code === 'CONFLICT') {
            return err(
              409,
              'CONFLICT',
              caught.retryable
                ? 'Target record changed concurrently while attaching media. Please retry.'
                : 'Media object was deleted or superseded and cannot be attached.',
              caught.retryable
            );
          }
          if (caught instanceof MediaProviderError && caught.code === 'INVALID_INPUT') {
            return err(
              400,
              'VALIDATION_ERROR',
              'Could not attach media to the target record because the reference is invalid.',
              false
            );
          }
          return mapRepositoryError(
            caught,
            'Uploaded media was finalized, but attaching it to the target record failed. Please retry.'
          );
        }
      }

      return {
        ok: true,
        httpStatus: 200,
        cacheControl: PRIVATE_MEDIA_CACHE_CONTROL,
        data: replayResponse,
      };
    };

    // Idempotent duplicate completion for already-finalized ready assets
    if (record.status === 'ready' && record.deletionStatus === 'active') {
      return completeReadyReplay(record);
    }

    if (record.status === 'deleted' || record.status === 'pending_delete') {
      return err(409, 'CONFLICT', 'Media object has already been deleted.');
    }
    if (record.status === 'failed') {
      return err(
        409,
        'CONFLICT',
        'This upload failed verification. Request a new upload authorization.'
      );
    }

    const now = this.now();
    if (new Date(record.uploadExpiresAt) <= now) {
      try {
        await this.repo.markPendingDeleteAndEnqueue({
          mediaId: record.id,
          provider: record.provider,
          bucket: record.bucket,
          objectKey: record.objectKey,
          reason: 'expired_pending',
          lastErrorCode: 'UPLOAD_EXPIRED',
        });
      } catch (caught) {
        return mapRepositoryError(
          caught,
          'Upload authorization has expired, but queueing cleanup failed. Please retry.'
        );
      }
      return err(
        410,
        'UPLOAD_EXPIRED',
        'Upload authorization has expired. Request a new upload authorization.',
        true
      );
    }

    // Guard against concurrent double-finalization
    let acquired: boolean;
    try {
      acquired = await this.repo.markProcessing(record.id);
    } catch (caught) {
      return mapRepositoryError(caught, 'Could not acquire media finalization lock.');
    }
    if (!acquired) {
      let latest: MediaObjectRecord | null;
      try {
        latest = await this.repo.findById(record.id);
      } catch (caught) {
        return mapRepositoryError(caught, 'Could not reload media record.');
      }
      if (latest && latest.status === 'ready' && latest.deletionStatus === 'active') {
        return completeReadyReplay(latest);
      }
      if (latest && (latest.status === 'deleted' || latest.status === 'pending_delete')) {
        return err(409, 'CONFLICT', 'Media object has already been deleted.');
      }
      if (latest && latest.status === 'failed') {
        return err(
          409,
          'CONFLICT',
          'This upload failed verification. Request a new upload authorization.'
        );
      }
      return err(409, 'CONFLICT', 'Media upload is already being processed.', true);
    }

    const maxBytes = MEDIA_PURPOSE_MAX_BYTES[record.purpose];

    try {
      const head = await recordStorage.headObject(record.objectKey);
      if (!head) {
        await this.repo.markFailed(record.id, 'OBJECT_NOT_FOUND');
        return err(404, 'NOT_FOUND', 'Uploaded media object was not found in storage.');
      }
      if (head.contentLength <= 0 || head.contentLength > maxBytes) {
        await this.failAndScheduleCleanup(record, 'OVERSIZED');
        return err(
          400,
          'VALIDATION_ERROR',
          'Unsupported media MIME type or byte size exceeds policy limit.'
        );
      }

      const rawBytes = await recordStorage.getObjectBytes(record.objectKey, maxBytes);
      if (!rawBytes) {
        await this.repo.markFailed(record.id, 'OBJECT_NOT_FOUND');
        return err(404, 'NOT_FOUND', 'Uploaded media object was not found in storage.');
      }

      const processed = await this.processor.processImage({
        bytes: rawBytes,
        claimedMimeType: record.mimeType,
        maxBytes,
      });

      if (!processed.ok) {
        await this.failAndScheduleCleanup(record, processed.code);
        return err(400, 'VALIDATION_ERROR', processed.message);
      }

      // Re-check media state immediately before writing sanitized bytes to R2 so a
      // concurrent deleteMedia does not race with putObject and resurrect the object.
      const preWrite = await this.repo.findById(record.id);
      if (preWrite && preWrite.status === 'ready' && preWrite.deletionStatus === 'active') {
        return completeReadyReplay(preWrite);
      }
      if (!preWrite || preWrite.status !== 'processing' || preWrite.deletionStatus !== 'active') {
        if (preWrite?.status === 'failed') {
          return err(
            409,
            'CONFLICT',
            'This upload failed verification. Request a new upload authorization.',
            false
          );
        }
        return err(409, 'CONFLICT', 'Media object has already been deleted.', false);
      }

      // Always persist validated sanitized bytes with explicit authoritative Content-Type
      // and Cache-Control (resolves F-C05: guarantees immutable public caching and private
      // no-store metadata even on EXIF-free uploads).
      await recordStorage.putObject({
        objectKey: record.objectKey,
        body: processed.data.sanitizedBytes,
        contentType: processed.data.mimeType,
        cacheControl:
          record.visibility === 'public'
            ? PUBLIC_MEDIA_CACHE_CONTROL
            : PRIVATE_MEDIA_CACHE_CONTROL,
      });

      const variants = buildPublicVariantMap({
        objectKey: record.objectKey,
        purpose: record.purpose,
        visibility: record.visibility,
        publicBaseUrl: this.delivery.publicBaseUrl,
        imagesTransformEnabled: this.delivery.imagesTransformEnabled,
        imagesTransformBaseUrl: this.delivery.imagesTransformBaseUrl,
        sourceWidth: processed.data.width,
        sourceHeight: processed.data.height,
      });

      const finalized = await this.repo.markReady({
        mediaId: record.id,
        byteSize: processed.data.byteSize,
        width: processed.data.width,
        height: processed.data.height,
        orientation: processed.data.orientation,
        sha256Checksum: processed.data.sha256Checksum,
        exifStripped: processed.data.exifStripped,
        variants,
        finalizedAt: now.toISOString(),
      });

      if (!finalized) {
        // Lost concurrency race (e.g. concurrent deleteMedia transitioned status out of
        // 'processing'). Clean up any just-written storage object and NEVER attach it.
        let cleanupConfirmedOrQueued = false;
        try {
          const cleanupOutcome = await recordStorage.deleteObject(record.objectKey);
          if (cleanupOutcome.deleted) {
            cleanupConfirmedOrQueued = true;
          } else {
            await this.repo.markPendingDeleteAndEnqueue({
              mediaId: record.id,
              provider: record.provider,
              bucket: record.bucket,
              objectKey: record.objectKey,
              reason: 'failed_processing',
              lastErrorCode: 'RACE_CLEANUP_UNCONFIRMED',
              forceEnqueueIfDeleted: true,
            });
            cleanupConfirmedOrQueued = true;
          }
        } catch {
          try {
            await this.repo.markPendingDeleteAndEnqueue({
              mediaId: record.id,
              provider: record.provider,
              bucket: record.bucket,
              objectKey: record.objectKey,
              reason: 'failed_processing',
              lastErrorCode: 'RACE_CLEANUP_FAILED',
              forceEnqueueIfDeleted: true,
            });
            cleanupConfirmedOrQueued = true;
          } catch {
            cleanupConfirmedOrQueued = false;
          }
        }
        if (!cleanupConfirmedOrQueued) {
          return err(
            503,
            'INTERNAL_ERROR',
            'Media upload was superseded while finalizing, and storage cleanup could not be queued. Please retry deletion.',
            true
          );
        }
        return err(
          409,
          'CONFLICT',
          'Media upload was deleted or superseded while finalizing.',
          false
        );
      }

      let response: CompleteUploadResponse;
      try {
        response = await this.buildCompleteResponse(finalized, false);
      } catch (caught) {
        return mapRepositoryError(caught, 'Could not build finalized media response.');
      }

      if (this.repo.attachMediaToEntity && response.canonicalUrl) {
        try {
          await this.repo.attachMediaToEntity({
            record: finalized,
            actorId: actor.id,
            canonicalUrl: response.canonicalUrl,
            caption: options?.caption ?? null,
            photoType: options?.photoType,
            cabinetId: options?.cabinetId ?? null,
          });
        } catch (caught) {
          if (caught instanceof MediaProviderError && caught.code === 'CONFLICT') {
            return err(
              409,
              'CONFLICT',
              caught.retryable
                ? 'Target record changed concurrently while attaching media. Please retry.'
                : 'Media object was deleted or superseded and cannot be attached.',
              caught.retryable
            );
          }
          if (caught instanceof MediaProviderError && caught.code === 'INVALID_INPUT') {
            return err(
              400,
              'VALIDATION_ERROR',
              'Could not attach media to the target record because the reference is invalid.',
              false
            );
          }
          return mapRepositoryError(
            caught,
            'Uploaded media was finalized, but attaching it to the target record failed. Please retry.'
          );
        }
      }

      return {
        ok: true,
        httpStatus: 200,
        cacheControl: PRIVATE_MEDIA_CACHE_CONTROL,
        data: response,
      };
    } catch (caught) {
      const failureCode = caught instanceof MediaProviderError ? caught.code : 'PROCESSING_ERROR';
      // Always schedule durable R2 cleanup when finalizing fails so uploaded/oversized
      // objects are never orphaned, and NEVER return retryable: true on a terminal
      // 'failed'/'pending_delete'/'deleted' record whose next /complete call would hit 409.
      try {
        await this.failAndScheduleCleanup(record, failureCode);
      } catch {
        // Best-effort cleanup; do not mask the structured error response on DB outage
      }
      if (caught instanceof MediaProviderError) {
        if (caught.code === 'PAYLOAD_TOO_LARGE') {
          return err(
            400,
            'VALIDATION_ERROR',
            'Unsupported media MIME type or byte size exceeds policy limit.',
            false
          );
        }
        if (caught.code === 'INVALID_INPUT') {
          return err(
            400,
            'VALIDATION_ERROR',
            'Uploaded media metadata failed validation. Request a new upload authorization.',
            false
          );
        }
        if (caught.code === 'CONFLICT') {
          return err(
            409,
            'CONFLICT',
            'Media upload conflicted with an existing state. Request a new upload authorization.',
            false
          );
        }
        if (caught.code === 'RATE_LIMITED') {
          return err(
            caught.httpStatus && caught.httpStatus >= 400 ? caught.httpStatus : 429,
            'RATE_LIMITED',
            'Media storage is temporarily rate limited. Request a new upload authorization shortly.',
            false
          );
        }
        if (caught.code === 'AUTH_ERROR') {
          return err(503, 'INTERNAL_ERROR', 'Media storage or database authorization failed.', false);
        }
        if (caught.code === 'UNCONFIGURED') {
          return err(503, 'UNCONFIGURED', 'Media storage service is unavailable.', false);
        }
        return err(
          caught.httpStatus && caught.httpStatus >= 400 ? caught.httpStatus : 502,
          'INTERNAL_ERROR',
          'Could not finalize uploaded media. Request a new upload authorization.',
          false
        );
      }
      return err(
        500,
        'INTERNAL_ERROR',
        'Could not finalize uploaded media. Request a new upload authorization.',
        false
      );
    }
  }

  async resolveMediaUrl(
    actor: AuthGuardProfile | null,
    mediaId: string,
    requestedVariant: string | null | undefined
  ): Promise<MediaServiceResult<ResolveMediaUrlResponse>> {
    if (!UUID_REGEX.test(mediaId)) {
      return err(400, 'VALIDATION_ERROR', 'Invalid mediaId.');
    }

    const variant: MediaImageVariant =
      requestedVariant == null || requestedVariant === ''
        ? 'card'
        : isApprovedMediaVariant(requestedVariant)
          ? requestedVariant
          : (null as unknown as MediaImageVariant);

    if (!variant) {
      return err(
        400,
        'VALIDATION_ERROR',
        'Variant must be one of the approved presets: thumb, card, or detail.'
      );
    }

    let record: MediaObjectRecord | null;
    try {
      record = await this.repo.findById(mediaId);
    } catch (caught) {
      return mapRepositoryError(caught, 'Could not load media asset.');
    }
    if (!record || record.status !== 'ready' || record.deletionStatus !== 'active') {
      return err(404, 'NOT_FOUND', 'Media asset is unavailable.');
    }

    if (record.visibility === 'private') {
      if (!actor || actor.is_banned) {
        return err(403, 'FORBIDDEN', 'Private media access denied.');
      }
      if (record.ownerId !== actor.id && !isModOrAdmin(actor)) {
        return err(403, 'FORBIDDEN', 'Private media access denied.');
      }
      let privateStorage: MediaStorageProvider;
      try {
        privateStorage = this.resolveStorageRoute(record.provider, record.bucket);
      } catch {
        return err(
          409,
          'STORAGE_ROUTE_MISMATCH',
          'Private media object belongs to a storage provider or bucket not owned by this environment.'
        );
      }
      let signed: Awaited<ReturnType<MediaStorageProvider['createPresignedDownload']>>;
      try {
        signed = await privateStorage.createPresignedDownload({
          objectKey: record.objectKey,
          expiresInSeconds: this.delivery.signedReadTtlSeconds,
          responseCacheControl: PRIVATE_MEDIA_CACHE_CONTROL,
          now: this.now(),
        });
      } catch (caught) {
        return mapRepositoryError(caught, 'Could not create signed download URL.');
      }
      return {
        ok: true,
        httpStatus: 200,
        cacheControl: PRIVATE_MEDIA_CACHE_CONTROL,
        data: {
          mediaId: record.id,
          variant,
          visibility: 'private',
          url: signed.url,
          cacheControl: PRIVATE_MEDIA_CACHE_CONTROL,
          expiresAt: signed.expiresAt,
        },
      };
    }

    const publicUrl =
      record.variants[variant] ??
      resolvePublicVariantUrl(
        {
          objectKey: record.objectKey,
          purpose: record.purpose,
          visibility: record.visibility,
          publicBaseUrl: this.delivery.publicBaseUrl,
          imagesTransformEnabled: this.delivery.imagesTransformEnabled,
          imagesTransformBaseUrl: this.delivery.imagesTransformBaseUrl,
          sourceWidth: record.width,
          sourceHeight: record.height,
        },
        variant
      );

    if (!publicUrl) {
      return err(
        400,
        'VALIDATION_ERROR',
        `Variant "${variant}" is not approved for ${record.purpose} media.`
      );
    }

    return {
      ok: true,
      httpStatus: 200,
      cacheControl: 'public, max-age=300',
      data: {
        mediaId: record.id,
        variant,
        visibility: 'public',
        url: publicUrl,
        cacheControl: PUBLIC_MEDIA_CACHE_CONTROL,
      },
    };
  }

  async deleteMedia(
    actor: AuthGuardProfile | null,
    mediaId: string,
    reasonOverride?: MediaDeletionReason
  ): Promise<MediaServiceResult<DeleteMediaResponse>> {
    if (!actor) {
      return err(401, 'UNAUTHENTICATED', 'Sign in to delete media.');
    }
    if (actor.is_banned) {
      return err(403, 'SUSPENDED', 'Your account is suspended and cannot delete media.');
    }
    if (!UUID_REGEX.test(mediaId)) {
      return err(400, 'VALIDATION_ERROR', 'Invalid mediaId.');
    }

    let record: MediaObjectRecord | null;
    try {
      record = await this.repo.findById(mediaId);
    } catch (caught) {
      return mapRepositoryError(caught, 'Could not look up media record for deletion.');
    }
    if (!record) {
      return err(404, 'NOT_FOUND', 'Media record was not found.');
    }

    const isOwner = record.ownerId === actor.id;
    const isMod = isModOrAdmin(actor);
    if (!isOwner && !isMod) {
      return err(403, 'FORBIDDEN', 'You do not own this media object.');
    }

    // Fail closed BEFORE any storage call, state transition, or entity-table cleanup
    // (including already-deleted replays) if this record belongs to a foreign bucket/provider.
    let recordStorage: MediaStorageProvider;
    try {
      recordStorage = this.resolveStorageRoute(record.provider, record.bucket);
    } catch {
      return err(
        409,
        'STORAGE_ROUTE_MISMATCH',
        'Media object belongs to a storage provider or bucket not owned by this environment.'
      );
    }

    if (record.deletionStatus === 'deleted' || record.status === 'deleted') {
      // Idempotently ensure linked entity references are cleaned up even if a prior
      // deletion removed storage and marked media_objects deleted before cleanup completed.
      try {
        await this.repo.detachMediaFromEntities(record);
      } catch (caught) {
        return mapRepositoryError(
          caught,
          'Media object was already deleted from storage, but cleaning up linked entity references failed. Retry deletion to finish cleanup.'
        );
      }
      return {
        ok: true,
        httpStatus: 200,
        cacheControl: PRIVATE_MEDIA_CACHE_CONTROL,
        data: {
          mediaId: record.id,
          deletionStatus: 'deleted',
          retryable: false,
          idempotentReplay: true,
        },
      };
    }

    const reason: MediaDeletionReason = reasonOverride ?? (isOwner ? 'user_delete' : 'mod_delete');

    // If an upload is still 'pending_upload' or actively 'processing', transition it
    // durably to 'pending_delete' + enqueue outbox cleanup BEFORE any storage deletion.
    // This prevents a concurrent completeUpload from racing markProcessing -> putObject ->
    // markReady after deleteObject and leaving an orphaned R2 object.
    if (record.status === 'pending_upload' || record.status === 'processing') {
      try {
        await this.repo.markPendingDeleteAndEnqueue({
          mediaId: record.id,
          provider: record.provider,
          bucket: record.bucket,
          objectKey: record.objectKey,
          reason,
          lastErrorCode:
            record.status === 'processing' ? 'DELETE_DURING_PROCESSING' : 'DELETE_PENDING_UPLOAD',
        });
        await this.repo.detachMediaFromEntities(record);
      } catch (caught) {
        return mapRepositoryError(
          caught,
          'Could not queue media deletion while upload is pending or finalizing. Please retry.'
        );
      }
      return {
        ok: true,
        httpStatus: 202,
        cacheControl: PRIVATE_MEDIA_CACHE_CONTROL,
        data: {
          mediaId: record.id,
          deletionStatus: 'queued',
          retryable: true,
          idempotentReplay: false,
        },
      };
    }

    // 1. Execute remote object deletion independently from database state & entity cleanup
    //    so database errors are never misclassified as storage failures.
    let storageDeleted = false;
    let alreadyMissing = false;
    let storageErrorCode: string | null = null;
    try {
      const outcome = await recordStorage.deleteObject(record.objectKey);
      storageDeleted = outcome.deleted;
      alreadyMissing = outcome.alreadyMissing;
      if (!storageDeleted) {
        storageErrorCode = 'DELETE_UNCONFIRMED';
      }
    } catch (caught) {
      storageDeleted = false;
      storageErrorCode = caught instanceof MediaProviderError ? caught.code : 'DELETE_FAILED';
    }

    // 2A. Storage delete confirmed: conditionally mark media_objects deleted (guarding against
    //     overwriting a concurrent pending_upload/processing transition) BEFORE detaching entity
    //     references so database deletion triggers observe deletion_status = 'deleted'
    //     and do not enqueue a redundant outbox job.
    if (storageDeleted) {
      let marked = false;
      try {
        marked = await this.repo.markDeleted(record.id, this.now().toISOString(), [
          'ready',
          'failed',
          'pending_delete',
          'deleted',
        ]);
      } catch (caught) {
        return mapRepositoryError(
          caught,
          'Media object was removed from storage, but finalizing database cleanup failed. Retry deletion to complete cleanup.'
        );
      }
      if (!marked) {
        // State changed concurrently (e.g. pending_upload/processing); fall back to durable outbox
        // rather than reporting 200 deleted over an unconfirmed state transition.
        try {
          await this.repo.markPendingDeleteAndEnqueue({
            mediaId: record.id,
            provider: record.provider,
            bucket: record.bucket,
            objectKey: record.objectKey,
            reason,
            lastErrorCode: 'MARK_DELETED_STATE_CONFLICT',
            forceEnqueueIfDeleted: true,
          });
          await this.repo.detachMediaFromEntities(record);
        } catch (caught) {
          return mapRepositoryError(
            caught,
            'Media deletion encountered a concurrent state change and cleanup could not be queued. Please retry.'
          );
        }
        return {
          ok: true,
          httpStatus: 202,
          cacheControl: PRIVATE_MEDIA_CACHE_CONTROL,
          data: {
            mediaId: record.id,
            deletionStatus: 'queued',
            retryable: true,
            idempotentReplay: false,
          },
        };
      }
      try {
        await this.repo.detachMediaFromEntities(record);
      } catch (caught) {
        // Enqueue durable best-effort cleanup so outbox-drain removes lingering entity refs even
        // if the client never retries DELETE. Still NEVER return 200 deleted on detach failure.
        try {
          await this.repo.markPendingDeleteAndEnqueue({
            mediaId: record.id,
            provider: record.provider,
            bucket: record.bucket,
            objectKey: record.objectKey,
            reason,
            lastErrorCode: 'ENTITY_DETACH_FAILED',
            forceEnqueueIfDeleted: true,
          });
        } catch {
          // Caller still receives structured non-2xx error below; never claims deletion succeeded.
        }
        return mapRepositoryError(
          caught,
          'Media object was removed from storage, but cleaning up linked entity references failed. Retry deletion to complete cleanup.'
        );
      }
      return {
        ok: true,
        httpStatus: 200,
        cacheControl: PRIVATE_MEDIA_CACHE_CONTROL,
        data: {
          mediaId: record.id,
          deletionStatus: 'deleted',
          retryable: false,
          idempotentReplay: alreadyMissing,
        },
      };
    }

    // 2B. Storage delete failed or unconfirmed: persist durable outbox job first, then
    //     detach entity references so callers never see dangling media links while queued.
    try {
      await this.repo.markPendingDeleteAndEnqueue({
        mediaId: record.id,
        provider: record.provider,
        bucket: record.bucket,
        objectKey: record.objectKey,
        reason,
        lastErrorCode: storageErrorCode ?? 'DELETE_UNCONFIRMED',
      });
      await this.repo.detachMediaFromEntities(record);
    } catch (caught) {
      return mapRepositoryError(
        caught,
        'Could not queue media deletion or clean up linked entity references. Please retry.'
      );
    }

    // Never claim deletion succeeded while the object may remain in storage
    return {
      ok: true,
      httpStatus: 202,
      cacheControl: PRIVATE_MEDIA_CACHE_CONTROL,
      data: {
        mediaId: record.id,
        deletionStatus: 'queued',
        retryable: true,
        idempotentReplay: false,
      },
    };
  }

  /**
   * Drains durable deletion outbox jobs safely and idempotently.
   * Claims strictly within this runtime's owned (provider, buckets) scope(s) and
   * validates exact deterministic routing before issuing any storage DELETE.
   * Separates object deletion from database completion so a DB completion failure
   * never misclassifies an already-deleted object as DELETE_FAILED or strands
   * remaining claimed jobs in the batch.
   */
  async processDeletionOutboxBatch(
    limit = 25,
    leaseSeconds = 60,
    options?: { deadlineMs?: number; maxDurationMs?: number; claimBatchSize?: number }
  ): Promise<OutboxDrainBatchResult> {
    const scopes = this.getOwnedStorageScopes();
    const deadlineMs =
      options?.deadlineMs ??
      (options?.maxDurationMs !== undefined
        ? this.now().getTime() + Math.max(0, options.maxDurationMs)
        : undefined);
    // When a wall-clock execution deadline is enforced, claim in bounded micro-batches
    // (default 1 job per claim) so a slow R2 timeout can never strand dozens of already-claimed
    // jobs in 'processing' when the execution budget runs out.
    const claimChunkSize = Math.max(
      1,
      Math.min(options?.claimBatchSize ?? (deadlineMs !== undefined ? 1 : limit), Math.max(1, limit))
    );

    let claimed = 0;
    let completed = 0;
    let retried = 0;
    let routingRejected = 0;
    let completionErrors = 0;
    let budgetExhausted = false;
    let remaining = limit;

    const recordCompletion = async (
      jobId: string,
      succeeded: boolean,
      errorCode: string | null
    ): Promise<boolean> => {
      try {
        await this.repo.completeDeletionJob(jobId, succeeded, errorCode);
        return true;
      } catch (caught) {
        if (
          caught instanceof MediaProviderError &&
          (caught.code === 'AUTH_ERROR' || caught.code === 'UNCONFIGURED')
        ) {
          throw caught;
        }
        completionErrors += 1;
        return false;
      }
    };

    const processSingleJob = async (job: MediaDeletionOutboxRecord): Promise<void> => {
      let jobStorage: MediaStorageProvider;
      try {
        jobStorage = this.resolveStorageRoute(job.provider, job.bucket);
      } catch (caught) {
        const errorCode =
          caught instanceof MediaProviderError ? caught.code : 'UNKNOWN_BUCKET';
        routingRejected += 1;
        const persisted = await recordCompletion(job.id, false, errorCode);
        if (persisted) retried += 1;
        return;
      }

      // 1. Execute remote object deletion independently from DB completion
      let deleteSucceeded = false;
      let deleteErrorCode: string | null = null;
      try {
        const outcome = await jobStorage.deleteObject(job.objectKey);
        if (outcome.deleted) {
          deleteSucceeded = true;
        } else {
          deleteErrorCode = 'DELETE_UNCONFIRMED';
        }
      } catch (caught) {
        deleteErrorCode = caught instanceof MediaProviderError ? caught.code : 'DELETE_FAILED';
      }

      // 2. Always attempt idempotent entity-reference detachment whenever mediaObjectId is
      //    present—even if remote R2 deletion failed—so deleted/moderated media never remains
      //    visibly linked during prolonged R2 outages or after dead-lettering.
      let detachSucceeded = true;
      let detachErrorCode: string | null = null;
      if (job.mediaObjectId) {
        try {
          const mediaRecord = await this.repo.findById(job.mediaObjectId);
          if (mediaRecord) {
            await this.repo.detachMediaFromEntities(mediaRecord);
          }
        } catch (caught) {
          if (
            caught instanceof MediaProviderError &&
            (caught.code === 'AUTH_ERROR' || caught.code === 'UNCONFIGURED')
          ) {
            throw caught;
          }
          detachSucceeded = false;
          detachErrorCode = 'ENTITY_DETACH_FAILED';
        }
      }

      const jobSucceeded = deleteSucceeded && detachSucceeded;
      const finalErrorCode = deleteSucceeded
        ? detachErrorCode
        : (deleteErrorCode ?? detachErrorCode);

      // 3. Persist job completion independently; transient single-job DB completion
      //    errors do not misreport a succeeded deletion as DELETE_FAILED or abort
      //    remaining claimed jobs in the batch.
      const persisted = await recordCompletion(job.id, jobSucceeded, finalErrorCode);
      if (persisted) {
        if (jobSucceeded) completed += 1;
        else retried += 1;
      }
    };

    for (const scope of scopes) {
      while (remaining > 0) {
        if (deadlineMs !== undefined && this.now().getTime() >= deadlineMs) {
          budgetExhausted = true;
          break;
        }
        const toClaim = Math.min(remaining, claimChunkSize);
        const batch = await this.repo.claimDeletionJobs(toClaim, leaseSeconds, scope);
        if (batch.length === 0) {
          break;
        }
        claimed += batch.length;
        remaining -= batch.length;
        for (const job of batch) {
          await processSingleJob(job);
        }
        if (batch.length < toClaim) {
          break;
        }
      }
      if (budgetExhausted || remaining <= 0) {
        break;
      }
    }

    return {
      claimed,
      completed,
      retried,
      ...(routingRejected > 0 ? { routingRejected } : {}),
      ...(completionErrors > 0 ? { completionErrors } : {}),
      ...(budgetExhausted ? { budgetExhausted: true } : {}),
    };
  }

  /**
   * Sweeps expired unfinalized uploads strictly within this runtime's owned
   * (provider, buckets) scope(s) so staging and production never sweep each other's uploads.
   */
  async sweepExpiredPendingUploads(limit = 50): Promise<{ swept: number }> {
    const scopes = this.getOwnedStorageScopes();
    const nowIso = this.now().toISOString();
    let swept = 0;
    let remaining = limit;

    for (const scope of scopes) {
      if (remaining <= 0) break;
      const expired = await this.repo.listExpiredPendingUploads(nowIso, remaining, scope);
      for (const record of expired) {
        if (!this.canRouteStorage(record.provider, record.bucket)) {
          continue;
        }
        await this.repo.markPendingDeleteAndEnqueue({
          mediaId: record.id,
          provider: record.provider,
          bucket: record.bucket,
          objectKey: record.objectKey,
          reason: 'expired_pending',
          lastErrorCode: 'UPLOAD_EXPIRED',
        });
        swept += 1;
        remaining -= 1;
        if (remaining <= 0) break;
      }
    }
    return { swept };
  }

  private async failAndScheduleCleanup(record: MediaObjectRecord, code: string): Promise<void> {
    await this.repo.markFailed(record.id, code);
    let recordStorage: MediaStorageProvider;
    try {
      recordStorage = this.resolveStorageRoute(record.provider, record.bucket);
    } catch {
      await this.repo.markPendingDeleteAndEnqueue({
        mediaId: record.id,
        provider: record.provider,
        bucket: record.bucket,
        objectKey: record.objectKey,
        reason: 'failed_processing',
        lastErrorCode: 'UNKNOWN_BUCKET',
      });
      return;
    }
    try {
      const outcome = await recordStorage.deleteObject(record.objectKey);
      if (outcome.deleted) {
        const marked = await this.repo.markDeleted(record.id, this.now().toISOString(), [
          'failed',
          'pending_delete',
          'deleted',
        ]);
        if (marked) return;
      }
      await this.repo.markPendingDeleteAndEnqueue({
        mediaId: record.id,
        provider: record.provider,
        bucket: record.bucket,
        objectKey: record.objectKey,
        reason: 'failed_processing',
        lastErrorCode: 'DELETE_UNCONFIRMED',
      });
    } catch {
      await this.repo.markPendingDeleteAndEnqueue({
        mediaId: record.id,
        provider: record.provider,
        bucket: record.bucket,
        objectKey: record.objectKey,
        reason: 'failed_processing',
        lastErrorCode: code,
      });
    }
  }

  private async buildCompleteResponse(
    record: MediaObjectRecord,
    idempotentReplay: boolean
  ): Promise<CompleteUploadResponse> {
    if (record.visibility === 'private') {
      const privateStorage = this.resolveStorageRoute(record.provider, record.bucket);
      const signed = await privateStorage.createPresignedDownload({
        objectKey: record.objectKey,
        expiresInSeconds: this.delivery.signedReadTtlSeconds,
        responseCacheControl: PRIVATE_MEDIA_CACHE_CONTROL,
        now: this.now(),
      });
      return {
        mediaId: record.id,
        status: 'ready',
        visibility: 'private',
        purpose: record.purpose,
        mimeType: record.mimeType,
        byteSize: record.byteSize ?? record.expectedByteSize,
        width: record.width ?? 1,
        height: record.height ?? 1,
        exifStripped: record.exifStripped,
        canonicalUrl: signed.url,
        variants: {},
        expiresAt: signed.expiresAt,
        idempotentReplay,
      };
    }

    const publicBase = this.delivery.publicBaseUrl?.replace(/\/+$/, '') ?? null;
    const canonicalUrl = publicBase
      ? `${publicBase}/${record.objectKey}`
      : (record.variants.detail ?? record.variants.card ?? record.variants.thumb ?? null);

    return {
      mediaId: record.id,
      status: 'ready',
      visibility: 'public',
      purpose: record.purpose,
      mimeType: record.mimeType,
      byteSize: record.byteSize ?? record.expectedByteSize,
      width: record.width ?? 1,
      height: record.height ?? 1,
      exifStripped: record.exifStripped,
      canonicalUrl,
      variants: record.variants,
      idempotentReplay,
    };
  }
}
