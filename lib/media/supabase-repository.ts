import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { AuthGuardProfile } from '@/lib/errors';
import { getPublicEnv } from '@/lib/env';
import { validateCloudflareR2Config } from '@/lib/media/config';
import { MediaProviderError } from '@/lib/media/provider';
import { CloudflareR2Provider } from '@/lib/media/r2-provider';
import { MediaService, type MediaRepository, type MediaUsageQuotaSnapshot } from '@/lib/media/service';
import type {
  AllowedMediaImageMime,
  MediaDeletionOutboxRecord,
  MediaDeletionReason,
  MediaEntityType,
  MediaObjectRecord,
  MediaProviderName,
  MediaPurpose,
  MediaStorageScope,
  MediaVariantMap,
  MediaVisibility,
} from '@/lib/media/types';
import { assertBucketsSafeForRuntime } from '@/lib/security/runtime-env';
import { createServerSupabaseClient } from '@/lib/supabase/server';

interface MediaObjectRow {
  id: string;
  owner_id: string | null;
  provider: MediaProviderName;
  bucket: string;
  object_key: string;
  purpose: MediaPurpose;
  visibility: MediaVisibility;
  mime_type: AllowedMediaImageMime;
  expected_byte_size: number;
  byte_size: number | null;
  width: number | null;
  height: number | null;
  orientation: number | null;
  sha256_checksum: string | null;
  exif_stripped: boolean;
  variants: MediaVariantMap | null;
  status: MediaObjectRecord['status'];
  deletion_status: MediaObjectRecord['deletionStatus'];
  client_request_id: string | null;
  entity_type: MediaEntityType | null;
  entity_id: string | null;
  upload_expires_at: string;
  finalized_at: string | null;
  deleted_at: string | null;
  failure_code: string | null;
  created_at: string;
  updated_at: string;
}

interface OutboxRow {
  id: string;
  media_object_id: string | null;
  provider: MediaProviderName;
  bucket: string;
  object_key: string;
  reason: MediaDeletionReason;
  status: MediaDeletionOutboxRecord['status'];
  attempts: number;
  max_attempts: number;
  next_attempt_at: string;
  lease_expires_at: string | null;
  last_error_code: string | null;
}

function mapMediaRow(row: MediaObjectRow): MediaObjectRecord {
  return {
    id: row.id,
    ownerId: row.owner_id,
    provider: row.provider,
    bucket: row.bucket,
    objectKey: row.object_key,
    purpose: row.purpose,
    visibility: row.visibility,
    mimeType: row.mime_type,
    expectedByteSize: Number(row.expected_byte_size),
    byteSize: row.byte_size === null ? null : Number(row.byte_size),
    width: row.width,
    height: row.height,
    orientation: row.orientation,
    sha256Checksum: row.sha256_checksum,
    exifStripped: Boolean(row.exif_stripped),
    variants: row.variants ?? {},
    status: row.status,
    deletionStatus: row.deletion_status,
    clientRequestId: row.client_request_id,
    entityType: row.entity_type,
    entityId: row.entity_id,
    uploadExpiresAt: row.upload_expires_at,
    finalizedAt: row.finalized_at,
    deletedAt: row.deleted_at,
    failureCode: row.failure_code,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapOutboxRow(row: OutboxRow): MediaDeletionOutboxRecord {
  return {
    id: row.id,
    mediaObjectId: row.media_object_id,
    provider: row.provider,
    bucket: row.bucket,
    objectKey: row.object_key,
    reason: row.reason,
    status: row.status,
    attempts: row.attempts,
    maxAttempts: row.max_attempts,
    nextAttemptAt: row.next_attempt_at,
    leaseExpiresAt: row.lease_expires_at,
    lastErrorCode: row.last_error_code,
  };
}

/**
 * Server-only Supabase admin client for service-controlled media_objects and outbox mutations.
 * Never imported in client components or browser bundles.
 */
export function createMediaAdminSupabaseClient(): SupabaseClient | null {
  const { supabaseUrl } = getPublicEnv();
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ?? '';
  if (!supabaseUrl || !serviceRoleKey) return null;
  return createClient(supabaseUrl, serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}

/**
 * Resolves the authenticated caller from either a Bearer JWT (Android / Apple native clients)
 * or Next.js Supabase SSR cookies (Web browser).
 */
export async function resolveMediaApiActor(request: Request): Promise<AuthGuardProfile | null> {
  const authHeader = request.headers.get('authorization');
  const { supabaseUrl, supabaseAnonKey } = getPublicEnv();
  if (!supabaseUrl || !supabaseAnonKey) return null;

  if (authHeader && /^Bearer\s+.+/i.test(authHeader)) {
    const token = authHeader.replace(/^Bearer\s+/i, '').trim();
    const bearerClient = createClient(supabaseUrl, supabaseAnonKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      global: { headers: { Authorization: `Bearer ${token}` } },
    });
    const {
      data: { user },
      error,
    } = await bearerClient.auth.getUser(token);
    if (error || !user) return null;

    const { data: profile } = await bearerClient
      .from('profiles')
      .select('id, role, is_banned')
      .eq('id', user.id)
      .maybeSingle<AuthGuardProfile>();
    return profile ?? null;
  }

  const serverClient = await createServerSupabaseClient();
  if (!serverClient) return null;
  const {
    data: { user },
    error,
  } = await serverClient.auth.getUser();
  if (error || !user) return null;

  const { data: profile } = await serverClient
    .from('profiles')
    .select('id, role, is_banned')
    .eq('id', user.id)
    .maybeSingle<AuthGuardProfile>();
  return profile ?? null;
}

function toRepositoryError(
  context: string,
  error: { code?: string | null; message?: string | null }
): MediaProviderError {
  const detail = error.message?.trim() || 'unknown database error';
  if (error.code === '42501') {
    return new MediaProviderError('AUTH_ERROR', `${context}: ${detail}`, {
      retryable: false,
      httpStatus: 403,
    });
  }
  if (error.code === '42P01' || error.code === 'PGRST205') {
    return new MediaProviderError('UNCONFIGURED', `${context}: ${detail}`, {
      retryable: false,
      httpStatus: 503,
    });
  }
  if (error.code === 'P0002' || detail.includes('MEDIA_NOT_FOUND')) {
    return new MediaProviderError('NOT_FOUND', `${context}: ${detail}`, {
      retryable: false,
      httpStatus: 404,
    });
  }
  if (error.code === '23505' || (error.code === 'P0001' && detail.includes('MEDIA_NOT_ACTIVE'))) {
    return new MediaProviderError('CONFLICT', `${context}: ${detail}`, {
      retryable: false,
      httpStatus: 409,
    });
  }
  if (
    error.code === '23503' ||
    error.code === '23514' ||
    error.code === '22P02' ||
    error.code === 'P0001'
  ) {
    return new MediaProviderError('INVALID_INPUT', `${context}: ${detail}`, {
      retryable: false,
      httpStatus: 400,
    });
  }
  return new MediaProviderError('PROVIDER_ERROR', `${context}: ${detail}`, {
    retryable: true,
    httpStatus: 503,
  });
}

export class SupabaseMediaRepository implements MediaRepository {
  constructor(private readonly admin: SupabaseClient) {}

  async findById(mediaId: string): Promise<MediaObjectRecord | null> {
    const { data, error } = await this.admin
      .from('media_objects')
      .select('*')
      .eq('id', mediaId)
      .maybeSingle<MediaObjectRow>();
    if (error) {
      throw toRepositoryError('Failed to look up media object', error);
    }
    if (!data) return null;
    return mapMediaRow(data);
  }

  async findByOwnerAndClientRequestId(
    ownerId: string,
    clientRequestId: string
  ): Promise<MediaObjectRecord | null> {
    const { data, error } = await this.admin
      .from('media_objects')
      .select('*')
      .eq('owner_id', ownerId)
      .eq('client_request_id', clientRequestId)
      .maybeSingle<MediaObjectRow>();
    if (error) {
      throw toRepositoryError('Failed to look up media authorization by clientRequestId', error);
    }
    if (!data) return null;
    return mapMediaRow(data);
  }

  async getUserQuotaUsage(ownerId: string, windowSeconds: number): Promise<MediaUsageQuotaSnapshot> {
    const cutoff = new Date(Date.now() - windowSeconds * 1000).toISOString();
    const [
      { data: activeRows, error: activeError },
      { count: recentCount, error: recentError },
    ] = await Promise.all([
      this.admin
        .from('media_objects')
        .select('byte_size, expected_byte_size')
        .eq('owner_id', ownerId)
        .in('status', ['pending_upload', 'processing', 'ready']),
      this.admin
        .from('media_objects')
        .select('id', { count: 'exact', head: true })
        .eq('owner_id', ownerId)
        .gte('created_at', cutoff),
    ]);

    if (activeError) {
      throw toRepositoryError('Failed to query active media quota usage', activeError);
    }
    if (recentError) {
      throw toRepositoryError('Failed to query recent media upload authorizations', recentError);
    }

    let activeTotalBytes = 0;
    const rows = (activeRows ?? []) as Array<{ byte_size: number | null; expected_byte_size: number }>;
    for (const row of rows) {
      activeTotalBytes += Number(row.byte_size ?? row.expected_byte_size ?? 0);
    }

    return {
      activeObjectCount: rows.length,
      activeTotalBytes,
      recentAuthorizations: recentCount ?? 0,
    };
  }

  async createPendingMedia(input: {
    id: string;
    ownerId: string;
    provider: MediaProviderName;
    bucket: string;
    objectKey: string;
    purpose: MediaPurpose;
    visibility: MediaVisibility;
    mimeType: AllowedMediaImageMime;
    expectedByteSize: number;
    clientRequestId: string;
    entityType: MediaEntityType | null;
    entityId: string | null;
    uploadExpiresAt: string;
  }): Promise<MediaObjectRecord> {
    const { data, error } = await this.admin
      .from('media_objects')
      .insert({
        id: input.id,
        owner_id: input.ownerId,
        provider: input.provider,
        bucket: input.bucket,
        object_key: input.objectKey,
        purpose: input.purpose,
        visibility: input.visibility,
        mime_type: input.mimeType,
        expected_byte_size: input.expectedByteSize,
        client_request_id: input.clientRequestId,
        entity_type: input.entityType,
        entity_id: input.entityId,
        upload_expires_at: input.uploadExpiresAt,
        status: 'pending_upload',
        deletion_status: 'active',
      })
      .select('*')
      .single<MediaObjectRow>();

    if (error || !data) {
      throw toRepositoryError(
        'Failed to create pending media object',
        error ?? { message: 'missing returned row' }
      );
    }
    return mapMediaRow(data);
  }

  async markProcessing(mediaId: string): Promise<boolean> {
    const { data, error } = await this.admin
      .from('media_objects')
      .update({ status: 'processing' })
      .eq('id', mediaId)
      .eq('status', 'pending_upload')
      .select('id');
    if (error) {
      throw toRepositoryError('Failed to mark media object processing', error);
    }
    return Array.isArray(data) && data.length === 1;
  }

  async markReady(input: {
    mediaId: string;
    byteSize: number;
    width: number;
    height: number;
    orientation: number;
    sha256Checksum: string;
    exifStripped: boolean;
    variants: MediaVariantMap;
    finalizedAt: string;
  }): Promise<MediaObjectRecord | null> {
    const { data, error } = await this.admin
      .from('media_objects')
      .update({
        status: 'ready',
        deletion_status: 'active',
        byte_size: input.byteSize,
        width: input.width,
        height: input.height,
        orientation: input.orientation,
        sha256_checksum: input.sha256Checksum,
        exif_stripped: input.exifStripped,
        variants: input.variants,
        finalized_at: input.finalizedAt,
        failure_code: null,
      })
      .eq('id', input.mediaId)
      .eq('status', 'processing')
      .eq('deletion_status', 'active')
      .select('*')
      .maybeSingle<MediaObjectRow>();

    if (error) {
      throw toRepositoryError('Failed to mark media ready', error);
    }
    return data ? mapMediaRow(data) : null;
  }

  async markFailed(mediaId: string, failureCode: string): Promise<void> {
    const { error } = await this.admin
      .from('media_objects')
      .update({ status: 'failed', failure_code: failureCode.slice(0, 64) })
      .eq('id', mediaId)
      .eq('status', 'processing');
    if (error) {
      throw toRepositoryError('Failed to mark media failed', error);
    }
  }

  async markDeleted(
    mediaId: string,
    deletedAt: string,
    allowedCurrentStatuses?: readonly MediaObjectRecord['status'][]
  ): Promise<boolean> {
    let query = this.admin
      .from('media_objects')
      .update({ status: 'deleted', deletion_status: 'deleted', deleted_at: deletedAt })
      .eq('id', mediaId)
      .neq('status', 'deleted');
    if (allowedCurrentStatuses && allowedCurrentStatuses.length > 0) {
      query = query.in('status', [...allowedCurrentStatuses]);
    }
    const { data, error } = await query.select('id');
    if (error) {
      throw toRepositoryError('Failed to mark media deleted', error);
    }
    if (Array.isArray(data) && data.length > 0) {
      return true;
    }
    // Preserve existing deleted_at on concurrent replay instead of overwriting it.
    if (!allowedCurrentStatuses || allowedCurrentStatuses.includes('deleted')) {
      const existing = await this.findById(mediaId);
      if (existing && existing.status === 'deleted') {
        return true;
      }
    }
    return false;
  }

  async detachMediaFromEntities(record: MediaObjectRecord): Promise<void> {
    switch (record.purpose) {
      case 'avatar': {
        const { error } = await this.admin
          .from('profiles')
          .update({ avatar_media_id: null, avatar_url: null })
          .eq('avatar_media_id', record.id);
        if (error) {
          throw toRepositoryError('Failed to clear profile avatar media reference', error);
        }
        return;
      }
      case 'venue_photo': {
        const { error } = await this.admin
          .from('venue_photos')
          .delete()
          .eq('media_id', record.id);
        if (error) {
          throw toRepositoryError('Failed to delete venue photo media reference', error);
        }
        return;
      }
      case 'report_media': {
        const { error } = await this.admin
          .from('problem_reports')
          .update({ media_id: null, media_url: null, media_type: null })
          .eq('media_id', record.id);
        if (error) {
          throw toRepositoryError('Failed to clear problem report media reference', error);
        }
        return;
      }
      default: {
        const exhaustive: never = record.purpose;
        throw new MediaProviderError(
          'PROVIDER_ERROR',
          `Unsupported media purpose for entity cleanup: ${String(exhaustive)}`,
          { retryable: false, httpStatus: 500 }
        );
      }
    }
  }

  async markPendingDeleteAndEnqueue(input: {
    mediaId: string;
    provider: MediaProviderName;
    bucket: string;
    objectKey: string;
    reason: MediaDeletionReason;
    lastErrorCode?: string | null;
    forceEnqueueIfDeleted?: boolean;
  }): Promise<void> {
    const { data: updatedRows, error: updateError } = await this.admin
      .from('media_objects')
      .update({ status: 'pending_delete', deletion_status: 'queued' })
      .eq('id', input.mediaId)
      .neq('deletion_status', 'deleted')
      .select('id');
    if (updateError) {
      throw toRepositoryError('Failed to queue media for deletion', updateError);
    }

    if (!input.forceEnqueueIfDeleted && (!Array.isArray(updatedRows) || updatedRows.length === 0)) {
      // Record is already deleted (e.g. concurrent outbox completion); avoid redundant outbox row.
      return;
    }

    const outboxPayload = {
      media_object_id: input.mediaId,
      provider: input.provider,
      bucket: input.bucket,
      object_key: input.objectKey,
      reason: input.reason,
      status: 'pending' as const,
      last_error_code: input.lastErrorCode?.slice(0, 64) ?? null,
    };

    const { error: insertError } = await this.admin
      .from('media_deletion_outbox')
      .insert(outboxPayload);
    if (!insertError) {
      return;
    }
    if (insertError.code !== '23505') {
      throw toRepositoryError('Failed to enqueue media deletion outbox job', insertError);
    }

    // SQLSTATE 23505 against idx_media_deletion_outbox_active_object (WHERE status IN ('pending', 'processing')):
    // - If the conflicting job is 'pending', a future run is already guaranteed (idempotent no-op).
    // - If the conflicting job is 'processing', it may have ALREADY finished deleteObject / detach
    //   before our new write or race occurred; silently returning success would drop required cleanup.
    //   Surface a retryable 503 so the caller retries after the in-flight job completes.
    // - If no active row exists (the conflicting job finished between insert and lookup), retry insert once.
    const lookupActive = async () =>
      this.admin
        .from('media_deletion_outbox')
        .select('id, status')
        .eq('provider', input.provider)
        .eq('bucket', input.bucket)
        .eq('object_key', input.objectKey)
        .in('status', ['pending', 'processing'])
        .limit(1)
        .maybeSingle<{ id: string; status: string }>();

    const { data: activeRow, error: lookupError } = await lookupActive();
    if (lookupError) {
      throw toRepositoryError('Failed to inspect conflicting media deletion outbox job', lookupError);
    }
    if (activeRow?.status === 'pending') {
      return;
    }
    if (activeRow?.status === 'processing') {
      throw new MediaProviderError(
        'PROVIDER_ERROR',
        'A media deletion job for this object is currently processing; retry to confirm cleanup.',
        { retryable: true, httpStatus: 503 }
      );
    }

    // Conflicting row completed/transitioned to terminal state between insert and lookup: retry once.
    const { error: retryInsertError } = await this.admin
      .from('media_deletion_outbox')
      .insert(outboxPayload);
    if (!retryInsertError) {
      return;
    }
    if (retryInsertError.code !== '23505') {
      throw toRepositoryError('Failed to enqueue media deletion outbox job on retry', retryInsertError);
    }
    const { data: retryActiveRow, error: retryLookupError } = await lookupActive();
    if (retryLookupError) {
      throw toRepositoryError(
        'Failed to inspect conflicting media deletion outbox job on retry',
        retryLookupError
      );
    }
    if (retryActiveRow?.status === 'pending') {
      return;
    }
    throw new MediaProviderError(
      'PROVIDER_ERROR',
      'A media deletion job for this object is currently processing; retry to confirm cleanup.',
      { retryable: true, httpStatus: 503 }
    );
  }

  async claimDeletionJobs(
    limit: number,
    leaseSeconds: number,
    scope: MediaStorageScope
  ): Promise<MediaDeletionOutboxRecord[]> {
    const cleanProvider = scope?.provider?.trim() ?? '';
    const cleanBuckets = (scope?.buckets ?? []).map((b) => b.trim()).filter(Boolean);
    if (!cleanProvider || cleanBuckets.length === 0) {
      throw new MediaProviderError(
        'UNKNOWN_BUCKET',
        'OUTBOX_SCOPE_REQUIRED: claimDeletionJobs requires an explicit provider and at least one bucket.',
        { retryable: false, httpStatus: 400 }
      );
    }

    const params = {
      p_limit: limit,
      p_lease_seconds: leaseSeconds,
      p_provider: cleanProvider,
      p_allowed_buckets: cleanBuckets,
    };

    const { data, error } = await this.admin.rpc('claim_media_deletion_jobs', params);
    if (error) {
      // Fail closed if shared DB has not yet applied 202612040002 bucket-scoping RPC signature.
      // Never silently fall back to unscoped claiming across shared staging/production buckets.
      if (
        error.code === 'PGRST202' ||
        error.code === '42883' ||
        error.code === '42P01' ||
        error.code === 'PGRST205'
      ) {
        throw new MediaProviderError(
          'UNCONFIGURED',
          'OUTBOX_BUCKET_SCOPING_MIGRATION_REQUIRED: Apply migration 202612040002_gate_e2_3_outbox_bucket_scoping.sql before running scoped outbox-drain.',
          { retryable: false, httpStatus: 503 }
        );
      }
      if (error.code === '55000') {
        throw new MediaProviderError(
          'UNCONFIGURED',
          `Outbox claiming is paused or misconfigured: ${error.message}`,
          { retryable: false, httpStatus: 503 }
        );
      }
      if (error.code === '22023') {
        throw new MediaProviderError(
          'UNKNOWN_BUCKET',
          `Rejected outbox claim scope: ${error.message}`,
          { retryable: false, httpStatus: 400 }
        );
      }
      if (error.code === '42501') {
        throw new MediaProviderError(
          'AUTH_ERROR',
          `Outbox claim forbidden by database role guard: ${error.message}`,
          { retryable: false, httpStatus: 403 }
        );
      }
      throw new MediaProviderError(
        'PROVIDER_ERROR',
        `Failed to claim media deletion jobs: ${error.message}`,
        { retryable: true, httpStatus: 503 }
      );
    }
    if (!Array.isArray(data)) return [];
    return (data as OutboxRow[]).map(mapOutboxRow);
  }

  async completeDeletionJob(
    jobId: string,
    succeeded: boolean,
    errorCode?: string | null
  ): Promise<void> {
    const { error } = await this.admin.rpc('complete_media_deletion_job', {
      p_job_id: jobId,
      p_succeeded: succeeded,
      p_error_code: errorCode ?? null,
    });
    if (error) {
      if (
        error.code === 'PGRST202' ||
        error.code === '42883' ||
        error.code === '42P01' ||
        error.code === 'PGRST205'
      ) {
        throw new MediaProviderError(
          'UNCONFIGURED',
          `Outbox completion RPC missing or incompatible: ${error.message}`,
          { retryable: false, httpStatus: 503 }
        );
      }
      if (error.code === '42501') {
        throw new MediaProviderError(
          'AUTH_ERROR',
          `Outbox completion forbidden by database role guard: ${error.message}`,
          { retryable: false, httpStatus: 403 }
        );
      }
      if (error.code === 'P0002') {
        throw new MediaProviderError(
          'NOT_FOUND',
          `Outbox job was not found during completion: ${error.message}`,
          { retryable: false, httpStatus: 404 }
        );
      }
      if (error.code === '22023') {
        throw new MediaProviderError(
          'UNKNOWN_BUCKET',
          `Rejected outbox completion parameters: ${error.message}`,
          { retryable: false, httpStatus: 400 }
        );
      }
      throw new MediaProviderError(
        'PROVIDER_ERROR',
        `Failed to complete media deletion job: ${error.message}`,
        { retryable: true, httpStatus: 503 }
      );
    }
  }

  async listExpiredPendingUploads(
    nowIso: string,
    limit: number,
    scope: MediaStorageScope
  ): Promise<MediaObjectRecord[]> {
    const cleanProvider = scope?.provider?.trim() ?? '';
    const cleanBuckets = (scope?.buckets ?? []).map((b) => b.trim()).filter(Boolean);
    if (!cleanProvider || cleanBuckets.length === 0) {
      throw new MediaProviderError(
        'UNKNOWN_BUCKET',
        'OUTBOX_SCOPE_REQUIRED: listExpiredPendingUploads requires an explicit provider and at least one bucket.',
        { retryable: false, httpStatus: 400 }
      );
    }

    const { data, error } = await this.admin
      .from('media_objects')
      .select('*')
      .eq('status', 'pending_upload')
      .lte('upload_expires_at', nowIso)
      .eq('provider', cleanProvider)
      .in('bucket', cleanBuckets)
      .limit(limit);

    if (error) {
      if (error.code === '42501') {
        throw new MediaProviderError(
          'AUTH_ERROR',
          `Expired pending upload query forbidden: ${error.message}`,
          { retryable: false, httpStatus: 403 }
        );
      }
      if (error.code === '42P01' || error.code === 'PGRST205') {
        throw new MediaProviderError(
          'UNCONFIGURED',
          `Media schema unavailable during expired upload sweep: ${error.message}`,
          { retryable: false, httpStatus: 503 }
        );
      }
      throw new MediaProviderError(
        'PROVIDER_ERROR',
        `Failed to list expired pending uploads: ${error.message}`,
        { retryable: true, httpStatus: 503 }
      );
    }
    if (!Array.isArray(data)) return [];
    return (data as MediaObjectRow[]).map(mapMediaRow);
  }

  private async compensateDeletedAttachment(record: MediaObjectRecord): Promise<never> {
    try {
      await this.detachMediaFromEntities(record);
    } catch (detachError) {
      // Best-effort durable outbox fallback so outbox-drain detaches any lingering reference
      // even if this compensating detach failed transiently.
      try {
        await this.markPendingDeleteAndEnqueue({
          mediaId: record.id,
          provider: record.provider,
          bucket: record.bucket,
          objectKey: record.objectKey,
          reason: 'entity_delete',
          lastErrorCode: 'ATTACH_RACE_DETACH_FAILED',
          forceEnqueueIfDeleted: true,
        });
      } catch {
        // Neither compensating detach nor durable enqueue succeeded — surface transient failure.
        throw detachError;
      }
      throw detachError;
    }
    throw new MediaProviderError(
      'CONFLICT',
      'Media object was deleted during attachment and compensating cleanup removed the reference.',
      { retryable: false, httpStatus: 409 }
    );
  }

  async attachMediaToEntity(input: {
    record: MediaObjectRecord;
    actorId: string;
    canonicalUrl: string;
    caption?: string | null;
    photoType?: 'cabinet' | 'atmosphere' | 'entrance' | 'other';
    cabinetId?: string | null;
  }): Promise<void> {
    // Re-verify the media record is still ready & active immediately before attaching.
    // Migration 202612040003 enforces atomic DB-level FOR UPDATE locking and ownership/purpose/
    // active-state checks inside guard_entity_media_attach(); this pre-check + compensating
    // detach provides defense-in-depth and preserves immediate 409 CONFLICT semantics.
    const latestMedia = await this.findById(input.record.id);
    if (!latestMedia || latestMedia.status !== 'ready' || latestMedia.deletionStatus !== 'active') {
      throw new MediaProviderError(
        'CONFLICT',
        'Media object is no longer active and cannot be attached.',
        { retryable: false, httpStatus: 409 }
      );
    }

    if (input.record.purpose === 'avatar') {
      const { data: profile, error: profileError } = await this.admin
        .from('profiles')
        .select('avatar_media_id')
        .eq('id', input.actorId)
        .maybeSingle<{ avatar_media_id: string | null }>();
      if (profileError) {
        throw toRepositoryError('Failed to inspect current profile avatar', profileError);
      }
      if (!profile) {
        throw new MediaProviderError('NOT_FOUND', 'Profile not found for avatar attachment.', {
          retryable: false,
          httpStatus: 404,
        });
      }

      const currentAvatarId = profile.avatar_media_id;
      if (currentAvatarId === input.record.id) {
        // Already attached — re-verify media stayed active before returning idempotent success.
        const postCheck = await this.findById(input.record.id);
        if (!postCheck || postCheck.status !== 'ready' || postCheck.deletionStatus !== 'active') {
          await this.compensateDeletedAttachment(input.record);
        }
        return;
      }

      // Guard against stale retries overwriting a newer active avatar OR resurrecting an old
      // avatar after a newer avatar was uploaded/replaced/deleted (leaving avatar_media_id null).
      // Uses DB-assigned media_objects.created_at (single Postgres clock, immune to cross-instance
      // serverless JS clock skew). Without a DB avatar_version column / atomic RPC (separate
      // migration), ambiguous/equal timestamps fail closed with 409 CONFLICT.
      const candidateCreatedMs = Date.parse(latestMedia.createdAt);
      if (!Number.isFinite(candidateCreatedMs)) {
        throw new MediaProviderError(
          'CONFLICT',
          'Cannot safely verify avatar ordering; aborting attachment to prevent stale overwrite.',
          { retryable: false, httpStatus: 409 }
        );
      }

      const { data: newerOrTiedAvatars, error: newerError } = await this.admin
        .from('media_objects')
        .select('id, created_at, status, deletion_status')
        .eq('owner_id', input.actorId)
        .eq('purpose', 'avatar')
        .neq('id', input.record.id)
        .in('status', ['ready', 'pending_delete', 'deleted'])
        .not('finalized_at', 'is', null)
        .gte('created_at', latestMedia.createdAt)
        .limit(1);
      if (newerError) {
        throw toRepositoryError('Failed to verify avatar ordering against newer media', newerError);
      }
      if (Array.isArray(newerOrTiedAvatars) && newerOrTiedAvatars.length > 0) {
        throw new MediaProviderError(
          'CONFLICT',
          'A newer or concurrent avatar already superseded this upload.',
          { retryable: false, httpStatus: 409 }
        );
      }

      if (currentAvatarId) {
        const currentAvatar = await this.findById(currentAvatarId);
        if (
          currentAvatar &&
          currentAvatar.status === 'ready' &&
          currentAvatar.deletionStatus === 'active'
        ) {
          const currentCreatedMs = Date.parse(currentAvatar.createdAt);
          if (!Number.isFinite(currentCreatedMs) || currentCreatedMs >= candidateCreatedMs) {
            throw new MediaProviderError(
              'CONFLICT',
              'Cannot overwrite an active avatar whose ordering is newer or ambiguous.',
              { retryable: false, httpStatus: 409 }
            );
          }
        }
      }

      const displayUrl = input.record.variants.thumb ?? input.canonicalUrl;
      const updateQuery = this.admin
        .from('profiles')
        .update({
          avatar_media_id: input.record.id,
          avatar_url: displayUrl,
        })
        .eq('id', input.actorId);
      const { data: updatedRows, error } = currentAvatarId
        ? await updateQuery.eq('avatar_media_id', currentAvatarId).select('id')
        : await updateQuery.is('avatar_media_id', null).select('id');
      if (error) {
        throw toRepositoryError('Failed to attach avatar media to profile', error);
      }
      if (!Array.isArray(updatedRows) || updatedRows.length === 0) {
        throw new MediaProviderError(
          'CONFLICT',
          'Profile avatar changed concurrently during attachment. Please retry.',
          { retryable: true, httpStatus: 409 }
        );
      }

      // Compensating post-write check: if media was deleted concurrently during attachment,
      // remove the just-written reference by exact avatar_media_id predicate and fail with 409.
      const postWriteMedia = await this.findById(input.record.id);
      if (
        !postWriteMedia ||
        postWriteMedia.status !== 'ready' ||
        postWriteMedia.deletionStatus !== 'active'
      ) {
        await this.compensateDeletedAttachment(input.record);
      }
    } else if (input.record.purpose === 'venue_photo' && input.record.entityId && input.photoType) {
      const { data: existingPhoto, error: lookupError } = await this.admin
        .from('venue_photos')
        .select('id, media_id, venue_id, uploaded_by')
        .eq('media_id', input.record.id)
        .limit(1)
        .maybeSingle<{
          id: string;
          media_id: string | null;
          venue_id: string;
          uploaded_by: string | null;
        }>();
      if (lookupError) {
        throw toRepositoryError('Failed to check existing venue photo attachment', lookupError);
      }
      if (existingPhoto) {
        if (
          existingPhoto.venue_id !== input.record.entityId ||
          existingPhoto.uploaded_by !== input.actorId
        ) {
          throw new MediaProviderError(
            'CONFLICT',
            'Existing venue photo attachment belongs to a different venue or uploader.',
            { retryable: false, httpStatus: 409 }
          );
        }
        const postCheck = await this.findById(input.record.id);
        if (!postCheck || postCheck.status !== 'ready' || postCheck.deletionStatus !== 'active') {
          await this.compensateDeletedAttachment(input.record);
        }
        return;
      }

      // Include client_request_id to satisfy existing unique index
      // idx_venue_photos_idempotency (uploaded_by, client_request_id) WHERE NOT NULL.
      const { error } = await this.admin.from('venue_photos').insert({
        venue_id: input.record.entityId,
        cabinet_id: input.cabinetId ?? null,
        uploaded_by: input.actorId,
        media_id: input.record.id,
        media_url: input.record.variants.detail ?? input.canonicalUrl,
        caption: input.caption ?? null,
        photo_type: input.photoType,
        is_cover: false,
        client_request_id: input.record.clientRequestId ?? null,
      });
      if (error) {
        if (error.code === '23505') {
          // Treat unique violation as idempotent success ONLY if the existing row belongs
          // to this exact media_id, venue_id, and uploaded_by.
          let conflictQuery = this.admin
            .from('venue_photos')
            .select('id, media_id, venue_id, uploaded_by')
            .eq('uploaded_by', input.actorId);
          conflictQuery = input.record.clientRequestId
            ? conflictQuery.eq('client_request_id', input.record.clientRequestId)
            : conflictQuery.eq('media_id', input.record.id);
          const { data: conflictRow, error: conflictLookupError } = await conflictQuery
            .limit(1)
            .maybeSingle<{
              id: string;
              media_id: string | null;
              venue_id: string;
              uploaded_by: string | null;
            }>();
          if (conflictLookupError) {
            throw toRepositoryError(
              'Failed to verify conflicting venue photo attachment',
              conflictLookupError
            );
          }
          if (
            conflictRow &&
            conflictRow.media_id === input.record.id &&
            conflictRow.venue_id === input.record.entityId &&
            conflictRow.uploaded_by === input.actorId
          ) {
            const postCheck = await this.findById(input.record.id);
            if (!postCheck || postCheck.status !== 'ready' || postCheck.deletionStatus !== 'active') {
              await this.compensateDeletedAttachment(input.record);
            }
            return;
          }
          throw new MediaProviderError(
            'CONFLICT',
            'Venue photo attachment conflicted with a different existing record.',
            { retryable: false, httpStatus: 409 }
          );
        }
        throw toRepositoryError('Failed to attach venue photo media', error);
      }

      // Compensating post-write check: if media was deleted concurrently during attachment,
      // delete the just-inserted venue_photos row by exact media_id predicate and fail with 409.
      const postWriteMedia = await this.findById(input.record.id);
      if (
        !postWriteMedia ||
        postWriteMedia.status !== 'ready' ||
        postWriteMedia.deletionStatus !== 'active'
      ) {
        await this.compensateDeletedAttachment(input.record);
      }
    }
  }
}

export function createConfiguredMediaService():
  | { ok: true; service: MediaService }
  | { ok: false; code: 'UNCONFIGURED' | 'PRODUCTION_BUCKET_COLLISION'; message: string } {
  const admin = createMediaAdminSupabaseClient();
  if (!admin) {
    return {
      ok: false,
      code: 'UNCONFIGURED',
      message: 'Media service requires server Supabase configuration (NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY).',
    };
  }

  const r2Validation = validateCloudflareR2Config();
  if (!r2Validation.ok) {
    return { ok: false, code: 'UNCONFIGURED', message: r2Validation.message };
  }

  const bucketGuard = assertBucketsSafeForRuntime([
    r2Validation.config.bucket,
    r2Validation.config.privateBucket,
  ]);
  if (!bucketGuard.ok) {
    return { ok: false, code: 'PRODUCTION_BUCKET_COLLISION', message: bucketGuard.error };
  }

  const publicProvider = new CloudflareR2Provider(r2Validation.config);
  const privateProvider = new CloudflareR2Provider({
    ...r2Validation.config,
    bucket: r2Validation.config.privateBucket,
    publicBaseUrl: null,
    imagesTransformEnabled: false,
    imagesTransformBaseUrl: null,
  });
  const repository = new SupabaseMediaRepository(admin);
  const service = new MediaService({
    repository,
    provider: publicProvider,
    privateProvider,
    delivery: {
      publicBaseUrl: r2Validation.config.publicBaseUrl,
      imagesTransformEnabled: r2Validation.config.imagesTransformEnabled,
      imagesTransformBaseUrl: r2Validation.config.imagesTransformBaseUrl,
      uploadTtlSeconds: r2Validation.config.uploadTtlSeconds,
      signedReadTtlSeconds: r2Validation.config.signedReadTtlSeconds,
    },
  });
  return { ok: true, service };
}
