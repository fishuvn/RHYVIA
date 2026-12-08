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

export interface AccountDeletionReservationResult {
  allowed: boolean;
  reserved: boolean;
  idempotent?: boolean;
  executionToken?: string | null;
  generation?: number | null;
  status?: 'reserved' | 'deleting_auth' | null;
  reason?: string;
}

export interface AccountDeletionInFlightResult {
  updated: boolean;
  status?: 'reserved' | 'deleting_auth' | null;
  generation?: number | null;
  reason?: string;
}

/** Only an explicit Auth error code establishes that the account is already gone. */
export function isAuthUserNotFound(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'user_not_found';
}

/** The finalize RPC returns exactly one row, including after a successful cascade. */
export function isDeletionFinalized(data: unknown): boolean {
  if (Array.isArray(data) && data.length !== 1) return false;
  const row = Array.isArray(data) ? data[0] : data;
  return (
    typeof row === 'object' && row !== null &&
    row.finalized === true &&
    (row.reason === 'already_cleared' || row.reason === 'finalized')
  );
}

export interface AccountDeleteDeps {
  reserveAccountDeletion: (userId: string) => Promise<AccountDeletionReservationResult>;
  markAccountDeletionInFlight: (
    userId: string,
    executionToken: string
  ) => Promise<AccountDeletionInFlightResult>;
  releaseAccountDeletionReservation: (userId: string, executionToken: string) => Promise<void>;
  finalizeAccountDeletionReservation: (userId: string, executionToken: string) => Promise<boolean>;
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
        | 'ACCOUNT_DELETION_IN_PROGRESS'
        | 'ACCOUNT_DELETION_CONFLICT'
        | 'PARTIAL_STORAGE_CLEANUP';
      message: string;
      retryable: boolean;
      failedStoragePaths?: string[];
    };

/**
 * Executes account deletion in a strict recovery-safe, per-execution fenced order:
 * 1. Verify authenticated caller + explicit "DELETE" confirmation.
 * 2. Atomically reserve a fenced deletion slot (`executionToken`, `generation`) in PostgreSQL
 *    for EVERY account (active admins, banned admins, moderators, and ordinary users):
 *    - Active admins require >= 1 other available active admin (`SOLE_ADMIN_BLOCKED`).
 *    - Overlapping pre-delete requests for the same account fail closed (`ACCOUNT_DELETION_IN_PROGRESS`)
 *      before any cleanup side effects occur.
 *    - Retries encountering a non-expiring `'deleting_auth'` row rotate `executionToken` while
 *      preserving `'deleting_auth'` and re-verifying admin availability.
 * 3. Pre-delete cleanup (Storage blobs under `{uid}/`, M8 R2 outbox enqueue, dangling DB media
 *    references, device push tokens):
 *    - Partial-cleanup semantics: individual storage removals, outbox inserts (`23505` /
 *      `deletion_status = 'deleted'`), ref scrubbing, and push-token deletes are idempotent on retry.
 *    - Any definitive failure before `markAccountDeletionInFlight` releases ONLY this execution's
 *      fenced `'reserved'` slot (`releaseAccountDeletionReservation(userId, executionToken)`).
 * 4. Atomically promote `(userId, executionToken)` to non-expiring `'deleting_auth'` via
 *    `markAccountDeletionInFlight()` immediately before Auth deletion. Expired or superseded
 *    executions fail closed (`ACCOUNT_DELETION_CONFLICT`) before touching `auth.users`.
 * 5. Delete `auth.users` (cascades `profiles` and `account_deletion_reservations`; `BEFORE DELETE`
 *    trigger on `profiles` enforces the last-admin invariant even at commit time). If Auth deletion
 *    fails ambiguously, `'deleting_auth'` is retained fail-closed and never released.
 * 6. Finalize `(userId, executionToken)` idempotently after confirmed Auth deletion.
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

  // Atomic per-execution fenced deletion reservation serialized at the PostgreSQL layer.
  const reservation = await deps.reserveAccountDeletion(caller.id);
  if (!reservation.allowed) {
    if (reservation.reason === 'deletion_already_in_progress') {
      return {
        ok: false,
        status: 409,
        code: 'ACCOUNT_DELETION_IN_PROGRESS',
        message: 'An account deletion request is already in progress. Please wait a moment and retry.',
        retryable: true,
      };
    }
    if (reservation.reason === 'sole_admin_blocked') {
      return {
        ok: false,
        status: 409,
        code: 'SOLE_ADMIN_BLOCKED',
        message: 'Assign another active admin before deleting the sole admin account.',
        retryable: false,
      };
    }
    throw new Error(
      `ACCOUNT_DELETION_RESERVATION_DENIED:${reservation.reason ?? 'UNKNOWN'}`
    );
  }

  const executionToken = reservation.executionToken ?? null;
  const holdsReservation = reservation.reserved === true;
  if (holdsReservation && !executionToken) {
    throw new Error('ACCOUNT_DELETION_RESERVATION_MISSING_TOKEN');
  }
  const canReleasePreDelete =
    holdsReservation && executionToken !== null && reservation.status !== 'deleting_auth';

  const releaseReservationSafely = async (): Promise<void> => {
    if (!canReleasePreDelete || !executionToken) return;
    try {
      await deps.releaseAccountDeletionReservation(caller.id, executionToken);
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

    // Promote this fenced execution to non-expiring 'deleting_auth' immediately before auth deletion.
    // Only skipped when profile was already absent (idempotent post-delete retry).
    if (holdsReservation && executionToken) {
      const inFlight = await deps.markAccountDeletionInFlight(caller.id, executionToken);
      if (!inFlight.updated) {
        if (inFlight.reason === 'sole_admin_blocked') {
          await releaseReservationSafely();
          return {
            ok: false,
            status: 409,
            code: 'SOLE_ADMIN_BLOCKED',
            message: 'Assign another active admin before deleting the sole admin account.',
            retryable: false,
          };
        }
        // Reservation expired or superseded by a newer execution_token: never release the newer owner.
        return {
          ok: false,
          status: 409,
          code: 'ACCOUNT_DELETION_CONFLICT',
          message: 'Account deletion reservation expired or was superseded. Please retry.',
          retryable: true,
        };
      }
    }
  } catch (err) {
    await releaseReservationSafely();
    throw err;
  }

  // Irreversible auth deletion: if this throws or times out, outcome is ambiguous so we
  // intentionally DO NOT release the 'deleting_auth' reservation.
  const authResult = await deps.deleteAuthUser(caller.id);

  if (authResult.deleted !== true) throw new Error('ACCOUNT_DELETION_AUTH_UNCONFIRMED');

  // Never release the in-flight fence on an ambiguous result or RPC failure.
  if (holdsReservation && executionToken) {
    const finalized = await deps.finalizeAccountDeletionReservation(caller.id, executionToken);
    if (finalized !== true) {
      return {
        ok: false,
        status: 409,
        code: 'ACCOUNT_DELETION_CONFLICT',
        message: 'Account deletion could not be confirmed. Please retry.',
        retryable: true,
      };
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
