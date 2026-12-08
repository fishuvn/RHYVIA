export const ACCOUNT_DELETE_CONFIRMATION = 'DELETE';
export const ACCOUNT_EXPORT_SCHEMA_VERSION = '2026-12-01.v1';
// Must stay strictly below PostgREST's default db_max_rows (1000) so pageSize + 1 lookahead works.
export const EXPORT_PAGE_SIZE = 500;
export const EXPORT_MAX_ROWS_PER_TABLE = 5000;

/**
 * Removes user-uploaded `photos` entries from a pending `venue_change_requests.payload`
 * JSON object during account deletion so approving an old request later cannot insert
 * dangling references to deleted media URLs.
 */
export function scrubVenueChangeRequestPhotoPayload(
  payload: unknown
): { changed: boolean; payload: Record<string, unknown> } {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { changed: false, payload: {} };
  }
  const record = payload as Record<string, unknown>;
  if (!Array.isArray(record.photos) || record.photos.length === 0) {
    return { changed: false, payload: record };
  }
  return {
    changed: true,
    payload: {
      ...record,
      photos: [],
    },
  };
}

/**
 * Safely collects up to `maxRows` records across bounded pages (`pageSize` rows per page).
 * Uses `pageSize + 1` lookahead on the final page (or boundary) so an exact-boundary table
 * is NOT falsely flagged as truncated, while enforcing a strict memory/latency ceiling.
 */
export async function collectPaginatedRows<T>(
  fetchPage: (offset: number, limit: number) => Promise<T[]>,
  options: { pageSize?: number; maxRows?: number } = {}
): Promise<{ rows: T[]; truncated: boolean }> {
  const pageSize = Math.max(1, Math.floor(options.pageSize ?? EXPORT_PAGE_SIZE));
  const maxRows = Math.max(pageSize, Math.floor(options.maxRows ?? EXPORT_MAX_ROWS_PER_TABLE));

  const collected: T[] = [];
  let offset = 0;

  while (collected.length < maxRows) {
    const remaining = maxRows - collected.length;
    const requestLimit = Math.min(pageSize, remaining) + 1;
    const page = await fetchPage(offset, requestLimit);

    if (page.length === 0) {
      return { rows: collected, truncated: false };
    }

    const takeCount = Math.min(page.length, Math.min(pageSize, remaining));
    collected.push(...page.slice(0, takeCount));
    offset += takeCount;

    const hasMore = page.length > takeCount;
    if (!hasMore) {
      return { rows: collected, truncated: false };
    }
    if (collected.length >= maxRows) {
      return { rows: collected, truncated: true };
    }
  }

  return { rows: collected, truncated: false };
}

export interface AccountLifecycleOriginGuardResult {
  allowed: boolean;
  code?: 'STAGING_ACCOUNT_ACTION_BLOCKED';
  message?: string;
}

function normalizeOriginCandidate(raw: string | null | undefined): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed || trimmed.toLowerCase() === 'null') return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.origin.toLowerCase();
    }
  } catch {
    // Reject non-URL / opaque values (e.g. literal "null", malformed Origin) so they
    // cannot short-circuit the Referer fallback check (Gate E2.4.2 / M0-SEC-L2).
  }
  return '';
}

/**
 * Optional shared-environment defense-in-depth guard for account-delete / account-export.
 * When RHYVIA_ACCOUNT_LIFECYCLE_BLOCKED_ORIGINS is configured (for example,
 * `https://rhyvia-staging.vercel.app`), browser requests originating from a staging origin
 * (via `Origin` or fallback `Referer` header) are blocked unless the authenticated user ID
 * is explicitly listed in RHYVIA_STAGING_TEST_USER_IDS.
 *
 * NOTE: This is an application-layer safeguard for browser traffic; it does not isolate
 * the underlying shared Supabase database. Native mobile calls (no Origin/Referer header)
 * and production origins remain unaffected.
 */
export function evaluateAccountLifecycleOriginGuard(input: {
  origin: string | null | undefined;
  referer?: string | null | undefined;
  userId: string;
  blockedOriginsRaw: string | null | undefined;
  allowedTestUserIdsRaw?: string | null | undefined;
}): AccountLifecycleOriginGuardResult {
  const origin =
    normalizeOriginCandidate(input.origin) || normalizeOriginCandidate(input.referer);
  const blockedRaw = (input.blockedOriginsRaw ?? '').trim();
  if (!origin || !blockedRaw) {
    return { allowed: true };
  }

  const blocked = new Set(
    blockedRaw
      .split(',')
      .map((item) => normalizeOriginCandidate(item))
      .filter(Boolean)
  );
  if (!blocked.has(origin)) {
    return { allowed: true };
  }

  const allowedUsers = new Set(
    (input.allowedTestUserIdsRaw ?? '')
      .split(',')
      .map((item) => item.trim().toLowerCase())
      .filter(Boolean)
  );
  if (allowedUsers.has(input.userId.trim().toLowerCase())) {
    return { allowed: true };
  }

  return {
    allowed: false,
    code: 'STAGING_ACCOUNT_ACTION_BLOCKED',
    message:
      'Account lifecycle action is blocked from this staging origin for non-test accounts in the shared Supabase project.',
  };
}

export interface OwnedMediaRowForDeletion {
  id: string;
  provider: string;
  bucket: string;
  object_key: string;
}

export interface IdempotentMediaOutboxDeps {
  /**
   * Marks owned media rows as pending_delete/queued while skipping rows already marked
   * `deletion_status = 'deleted'`. May return the subset of IDs actually updated (via
   * `.select('id')`) so concurrently deleted rows are never re-queued (Gate E2.4.2 / M0-SEC-L4).
   */
  markMediaPendingDelete: (ids: readonly string[]) => Promise<readonly string[] | void>;
  insertOutboxRow: (row: {
    media_object_id: string;
    provider: string;
    bucket: string;
    object_key: string;
    reason: 'account_delete';
    status: 'pending';
  }) => Promise<{ error: { code?: string | null; message?: string } | null }>;
}

/**
 * Idempotently marks all owned non-deleted media_objects as pending_delete/queued and
 * enqueues each deletion job into media_deletion_outbox individually so a unique conflict
 * (SQLSTATE 23505 on idx_media_deletion_outbox_active_object) for one already-queued object
 * NEVER aborts queueing the user's remaining R2 objects (Gate E2.3.5 / PRE-M6).
 *
 * When `markMediaPendingDelete` returns the updated IDs (excluding any rows concurrently
 * completed as `deletion_status = 'deleted'`), only those rows are enqueued so already-deleted
 * objects are never regressed or re-queued (Gate E2.4.2 / M0-SEC-L4).
 *
 * Any non-23505 error fails closed immediately so account deletion stops BEFORE auth.users
 * removal and remains safely retryable.
 */
export async function enqueueMediaDeletionsIdempotently(
  rows: readonly OwnedMediaRowForDeletion[],
  deps: IdempotentMediaOutboxDeps
): Promise<{ queuedCount: number; alreadyQueuedCount: number; skippedDeletedCount: number }> {
  if (rows.length === 0) {
    return { queuedCount: 0, alreadyQueuedCount: 0, skippedDeletedCount: 0 };
  }

  const updatedIds = await deps.markMediaPendingDelete(rows.map((r) => r.id));
  const allowedIds = updatedIds === undefined ? null : new Set(updatedIds);
  const rowsToQueue = allowedIds === null ? rows : rows.filter((r) => allowedIds.has(r.id));
  const skippedDeletedCount = rows.length - rowsToQueue.length;

  let queuedCount = 0;
  let alreadyQueuedCount = 0;
  for (const r of rowsToQueue) {
    const { error } = await deps.insertOutboxRow({
      media_object_id: r.id,
      provider: r.provider,
      bucket: r.bucket,
      object_key: r.object_key,
      reason: 'account_delete',
      status: 'pending',
    });
    if (error) {
      if (error.code === '23505') {
        alreadyQueuedCount += 1;
        continue;
      }
      throw error;
    }
    queuedCount += 1;
  }

  return { queuedCount, alreadyQueuedCount, skippedDeletedCount };
}

export interface AuthenticatedCaller {
  id: string;
  email: string | null;
}

export interface StorageRemovalResult {
  bucket: 'venue-media' | 'report-media';
  removedCount: number;
  failedPaths: string[];
}

export interface AdminDeletionReservationResult {
  allowed: boolean;
  reserved: boolean;
  idempotent?: boolean;
  status?: 'reserved' | 'deleting_auth' | null;
  reason?: string;
}

export interface AdminDeletionInFlightResult {
  updated: boolean;
  status?: 'deleting_auth' | null;
  reason?: string;
}

export interface AccountDeleteDeps {
  reserveAdminDeletion: (userId: string) => Promise<AdminDeletionReservationResult>;
  markAdminDeletionInFlight: (userId: string) => Promise<AdminDeletionInFlightResult>;
  releaseAdminDeletionReservation: (userId: string) => Promise<void>;
  finalizeAdminDeletionReservation: (userId: string) => Promise<void>;
  listUserStoragePaths: (bucket: 'venue-media' | 'report-media', userId: string) => Promise<string[]>;
  removeStoragePaths: (bucket: 'venue-media' | 'report-media', paths: string[]) => Promise<{ failedPaths: string[] }>;
  enqueueOwnedMediaDeletions?: (userId: string) => Promise<{ queuedCount: number }>;
  clearDanglingMediaReferences?: (userId: string) => Promise<void>;
  deleteUserPushTokens: (userId: string) => Promise<void>;
  deleteAuthUser: (userId: string) => Promise<{ deleted: boolean; alreadyGone: boolean }>;
}

export type AccountDeleteOutcome =
  | {
      ok: true;
      status: 200;
      body: {
        deleted: true;
        idempotent: boolean;
        storageRemoved: { venueMedia: number; reportMedia: number };
      };
    }
  | {
      ok: false;
      status: 400 | 401 | 409 | 502;
      code:
        | 'UNAUTHENTICATED'
        | 'VALIDATION_ERROR'
        | 'SOLE_ADMIN_BLOCKED'
        | 'PARTIAL_STORAGE_CLEANUP';
      message: string;
      retryable: boolean;
      failedStoragePaths?: string[];
    };

/**
 * Executes account deletion in a strict recovery-safe order:
 * 1. Verify authenticated caller + explicit "DELETE" confirmation.
 * 2. Atomically reserve an admin deletion slot at the database level (enforcing A - R > 1
 *    under a PostgreSQL advisory transaction lock; no-op for non-admins and banned admins).
 * 3. Delete user-owned Storage blobs under `{uid}/` in both buckets, enqueue M8 R2 deletions,
 *    clear dangling DB media references, and delete push tokens BEFORE removing auth.users.
 *    Any definitive failure before auth deletion releases a pre-delete ('reserved') slot.
 * 4. Atomically promote the reservation to 'deleting_auth' (re-verifying lease & A - R > 1).
 * 5. Delete auth.users (cascades profiles, notifications, preferences, votes, confirmations,
 *    and admin_deletion_reservations; ON DELETE SET NULL detaches community content).
 *    If auth deletion fails ambiguously, the 'deleting_auth' reservation is retained fail-closed.
 * 6. Finalize the reservation idempotently after confirmed auth deletion.
 */
export async function executeAccountDeletion(
  deps: AccountDeleteDeps,
  caller: AuthenticatedCaller | null,
  input: { confirmation?: unknown }
): Promise<AccountDeleteOutcome> {
  if (!caller || !caller.id) {
    return {
      ok: false,
      status: 401,
      code: 'UNAUTHENTICATED',
      message: 'Valid authentication is required to delete an account.',
      retryable: false,
    };
  }

  if (input.confirmation !== ACCOUNT_DELETE_CONFIRMATION) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_ERROR',
      message: 'Explicit confirmation value "DELETE" is required.',
      retryable: false,
    };
  }

  // Atomic sole-admin protection: serialized at PostgreSQL level so concurrent admin
  // deletions can never leave the platform with zero active non-banned admins.
  const reservation = await deps.reserveAdminDeletion(caller.id);
  if (!reservation.allowed) {
    return {
      ok: false,
      status: 409,
      code: 'SOLE_ADMIN_BLOCKED',
      message: 'Assign another active admin before deleting the sole admin account.',
      retryable: false,
    };
  }

  const holdsAdminReservation = reservation.reserved === true;
  const canReleasePreDelete = holdsAdminReservation && reservation.status !== 'deleting_auth';

  const releaseReservationSafely = async (): Promise<void> => {
    if (!canReleasePreDelete) return;
    try {
      await deps.releaseAdminDeletionReservation(caller.id);
    } catch {
      // Preserve the primary failure outcome; pre-delete 'reserved' leases also expire via TTL.
    }
  };

  const storageCounts = { venueMedia: 0, reportMedia: 0 };
  const failedStoragePaths: string[] = [];

  try {
    for (const bucket of ['venue-media', 'report-media'] as const) {
      let paths: string[];
      try {
        paths = await deps.listUserStoragePaths(bucket, caller.id);
      } catch {
        failedStoragePaths.push(`${bucket}/${caller.id}/*`);
        continue;
      }

      if (paths.length === 0) continue;

      // Only ever allow deleting files strictly under the caller's own UID prefix
      const safePaths = paths.filter((p) => p.startsWith(`${caller.id}/`) && !p.includes('..'));
      if (safePaths.length === 0) continue;

      const { failedPaths } = await deps.removeStoragePaths(bucket, safePaths);
      const removed = safePaths.length - failedPaths.length;
      if (bucket === 'venue-media') {
        storageCounts.venueMedia += removed;
      } else {
        storageCounts.reportMedia += removed;
      }
      for (const failed of failedPaths) {
        failedStoragePaths.push(`${bucket}/${failed}`);
      }
    }

    // Stop BEFORE deleting auth.users if Storage listing/deletion failed so caller can retry cleanly
    if (failedStoragePaths.length > 0) {
      await releaseReservationSafely();
      return {
        ok: false,
        status: 502,
        code: 'PARTIAL_STORAGE_CLEANUP',
        message: 'Some uploaded media could not be removed yet. Please retry account deletion shortly.',
        retryable: true,
        failedStoragePaths,
      };
    }

    // Enqueue M8 R2/media_objects deletion jobs before deleting auth.users (fail closed on failure)
    if (deps.enqueueOwnedMediaDeletions) {
      try {
        await deps.enqueueOwnedMediaDeletions(caller.id);
      } catch {
        await releaseReservationSafely();
        return {
          ok: false,
          status: 502,
          code: 'PARTIAL_STORAGE_CLEANUP',
          message: 'Some uploaded media could not be scheduled for deletion yet. Please retry shortly.',
          retryable: true,
          failedStoragePaths: [`media_objects/${caller.id}/*`],
        };
      }
    }

    // Clear dangling venue_photos / problem_reports media references whose blobs were just deleted (fail closed)
    if (deps.clearDanglingMediaReferences) {
      try {
        await deps.clearDanglingMediaReferences(caller.id);
      } catch {
        await releaseReservationSafely();
        return {
          ok: false,
          status: 502,
          code: 'PARTIAL_STORAGE_CLEANUP',
          message: 'Media references could not be cleared yet. Please retry account deletion shortly.',
          retryable: true,
          failedStoragePaths: [`media_references/${caller.id}/*`],
        };
      }
    }

    await deps.deleteUserPushTokens(caller.id);

    // Unconditionally verify and promote deletion state immediately before auth deletion.
    // For active admins this atomically verifies the reservation lease + (A - R) > 1 and
    // transitions to 'deleting_auth'; for non-admins/banned admins it also catches mid-cleanup
    // promotion or unban races fail-closed.
    const inFlight = await deps.markAdminDeletionInFlight(caller.id);
    if (!inFlight.updated) {
      await releaseReservationSafely();
      return {
        ok: false,
        status: 409,
        code: 'SOLE_ADMIN_BLOCKED',
        message: 'Assign another active admin before deleting the sole admin account.',
        retryable: false,
      };
    }
  } catch (err) {
    await releaseReservationSafely();
    throw err;
  }

  // Irreversible auth deletion: if this throws or times out, outcome is ambiguous so we
  // intentionally DO NOT release the 'deleting_auth' reservation.
  const authResult = await deps.deleteAuthUser(caller.id);

  if (holdsAdminReservation) {
    try {
      await deps.finalizeAdminDeletionReservation(caller.id);
    } catch {
      // Auth user is already deleted and profiles ON DELETE CASCADE removes the reservation row.
    }
  }

  return {
    ok: true,
    status: 200,
    body: {
      deleted: true,
      idempotent: authResult.alreadyGone,
      storageRemoved: storageCounts,
    },
  };
}

export interface ExportedDeviceRecord {
  platform: string;
  provider: string;
  environment: string;
  app_version: string;
  last_seen_at: string;
  // Raw push token is intentionally omitted from export for credential hygiene
}

export interface ExportedLinkedIdentityRecord {
  provider: string;
  created_at: string | null;
}

export interface AccountExportData {
  profile: Record<string, unknown> | null;
  linkedIdentities?: ExportedLinkedIdentityRecord[];
  problemReports: Record<string, unknown>[];
  venueChangeRequests: Record<string, unknown>[];
  venueRevisions?: Record<string, unknown>[];
  venuePhotos: Record<string, unknown>[];
  mediaObjects?: Record<string, unknown>[];
  cabinetConfirmations?: Record<string, unknown>[];
  contentFlags?: Record<string, unknown>[];
  forumThreads: Record<string, unknown>[];
  forumPosts: Record<string, unknown>[];
  forumVotes: Record<string, unknown>[];
  notifications: Record<string, unknown>[];
  notificationPreferences: Record<string, unknown> | null;
  registeredDevices: ExportedDeviceRecord[];
  truncatedTables?: string[];
  exportLimits?: {
    pageSize: number;
    maxRowsPerTable: number;
  };
}

export interface AccountExportDeps {
  loadUserData: (userId: string) => Promise<AccountExportData>;
  now?: () => Date;
}

export type AccountExportOutcome =
  | {
      ok: true;
      status: 200;
      body: {
        schemaVersion: string;
        exportedAt: string;
        user: { id: string; email: string | null };
        data: AccountExportData;
      };
    }
  | {
      ok: false;
      status: 401;
      code: 'UNAUTHENTICATED';
      message: string;
    };

export async function executeAccountExport(
  deps: AccountExportDeps,
  caller: AuthenticatedCaller | null
): Promise<AccountExportOutcome> {
  if (!caller || !caller.id) {
    return {
      ok: false,
      status: 401,
      code: 'UNAUTHENTICATED',
      message: 'Valid authentication is required to export account data.',
    };
  }

  const data = await deps.loadUserData(caller.id);
  const exportedAt = (deps.now ? deps.now() : new Date()).toISOString();

  return {
    ok: true,
    status: 200,
    body: {
      schemaVersion: ACCOUNT_EXPORT_SCHEMA_VERSION,
      exportedAt,
      user: {
        id: caller.id,
        email: caller.email,
      },
      data,
    },
  };
}
