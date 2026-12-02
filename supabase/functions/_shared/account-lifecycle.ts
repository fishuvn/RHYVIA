export const ACCOUNT_DELETE_CONFIRMATION = 'DELETE';
export const ACCOUNT_EXPORT_SCHEMA_VERSION = '2026-12-01.v1';

export interface AuthenticatedCaller {
  id: string;
  email: string | null;
}

export interface StorageRemovalResult {
  bucket: 'venue-media' | 'report-media';
  removedCount: number;
  failedPaths: string[];
}

export interface AccountDeleteDeps {
  getProfileRole: (userId: string) => Promise<{ role: 'user' | 'moderator' | 'admin'; is_banned: boolean } | null>;
  countOtherActiveAdmins: (excludeUserId: string) => Promise<number>;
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
 * 2. Guard against deleting the sole remaining active admin.
 * 3. Delete user-owned Storage blobs under `{uid}/` in both buckets BEFORE removing auth.users,
 *    so a transient Storage list or remove failure leaves the account intact and safely retryable.
 * 4. Delete device push tokens.
 * 5. Delete auth.users (cascades profiles, notifications, preferences, votes, confirmations;
 *    ON DELETE SET NULL detaches community threads, posts, reports, change requests, photos, flags).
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

  const profile = await deps.getProfileRole(caller.id);

  // Sole-admin protection: never leave the platform with zero active admins
  if (profile && profile.role === 'admin' && !profile.is_banned) {
    const otherAdmins = await deps.countOtherActiveAdmins(caller.id);
    if (otherAdmins < 1) {
      return {
        ok: false,
        status: 409,
        code: 'SOLE_ADMIN_BLOCKED',
        message: 'Assign another active admin before deleting the sole admin account.',
        retryable: false,
      };
    }
  }

  const storageCounts = { venueMedia: 0, reportMedia: 0 };
  const failedStoragePaths: string[] = [];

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

  const authResult = await deps.deleteAuthUser(caller.id);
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

export interface AccountExportData {
  profile: Record<string, unknown> | null;
  problemReports: Record<string, unknown>[];
  venueChangeRequests: Record<string, unknown>[];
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
