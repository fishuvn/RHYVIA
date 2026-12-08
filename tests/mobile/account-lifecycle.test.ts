import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  collectPaginatedRows,
  evaluateAccountLifecycleOriginGuard,
  executeAccountDeletion,
  executeAccountExport,
  EXPORT_MAX_ROWS_PER_TABLE,
  EXPORT_PAGE_SIZE,
  scrubVenueChangeRequestPhotoPayload,
  type AccountDeleteDeps,
} from '@/lib/mobile/account-lifecycle';
import {
  DELETED_USER_DISPLAY_NAME,
  DELETED_USER_HANDLE,
  formatAuthorAttribution,
  isOwnedByCurrentUser,
  makeDeletedAuthorSummary,
} from '@/lib/auth/deleted-user';

function makeDeleteDeps(overrides: Partial<AccountDeleteDeps> = {}): AccountDeleteDeps {
  return {
    reserveAdminDeletion: vi.fn().mockResolvedValue({ allowed: true, reserved: false, status: null }),
    markAdminDeletionInFlight: vi.fn().mockResolvedValue({ updated: true, status: 'deleting_auth' }),
    releaseAdminDeletionReservation: vi.fn().mockResolvedValue(undefined),
    finalizeAdminDeletionReservation: vi.fn().mockResolvedValue(undefined),
    listUserStoragePaths: vi.fn().mockResolvedValue([]),
    removeStoragePaths: vi.fn().mockResolvedValue({ failedPaths: [] }),
    deleteUserPushTokens: vi.fn().mockResolvedValue(undefined),
    deleteAuthUser: vi.fn().mockResolvedValue({ deleted: true, alreadyGone: false }),
    ...overrides,
  };
}

describe('Account deletion & data export lifecycle (CAP-1)', () => {
  const caller = { id: '11111111-1111-4111-8111-111111111111', email: 'player@rhyvia.app' };

  it('rejects unauthenticated requests and missing DELETE confirmation', async () => {
    const deps = makeDeleteDeps();

    const unauth = await executeAccountDeletion(deps, null, { confirmation: 'DELETE' });
    expect(unauth.ok).toBe(false);
    if (!unauth.ok) expect(unauth.status).toBe(401);

    const badConfirm = await executeAccountDeletion(deps, caller, { confirmation: 'delete' });
    expect(badConfirm.ok).toBe(false);
    if (!badConfirm.ok) {
      expect(badConfirm.status).toBe(400);
      expect(badConfirm.code).toBe('VALIDATION_ERROR');
    }
    expect(deps.deleteAuthUser).not.toHaveBeenCalled();
  });

  it('blocks deleting the sole remaining active admin', async () => {
    const deps = makeDeleteDeps({
      reserveAdminDeletion: vi.fn().mockResolvedValue({
        allowed: false,
        reserved: false,
        status: null,
        reason: 'sole_admin_blocked',
      }),
    });

    const outcome = await executeAccountDeletion(deps, caller, { confirmation: 'DELETE' });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.status).toBe(409);
      expect(outcome.code).toBe('SOLE_ADMIN_BLOCKED');
    }
    expect(deps.removeStoragePaths).not.toHaveBeenCalled();
    expect(deps.deleteAuthUser).not.toHaveBeenCalled();
  });

  it('stops BEFORE deleting auth.users on partial Storage cleanup failure so retries stay safe', async () => {
    const deps = makeDeleteDeps({
      listUserStoragePaths: vi.fn().mockImplementation(async (bucket) =>
        bucket === 'venue-media' ? [`${caller.id}/a.jpg`, `${caller.id}/b.jpg`] : []
      ),
      removeStoragePaths: vi.fn().mockResolvedValue({ failedPaths: [`${caller.id}/b.jpg`] }),
    });

    const outcome = await executeAccountDeletion(deps, caller, { confirmation: 'DELETE' });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.status).toBe(502);
      expect(outcome.code).toBe('PARTIAL_STORAGE_CLEANUP');
      expect(outcome.retryable).toBe(true);
      expect(outcome.failedStoragePaths).toEqual([`venue-media/${caller.id}/b.jpg`]);
    }
    expect(deps.deleteUserPushTokens).not.toHaveBeenCalled();
    expect(deps.deleteAuthUser).not.toHaveBeenCalled();
  });

  it('stops BEFORE deleting auth.users when listing Storage fails so orphaned blobs cannot occur', async () => {
    const deps = makeDeleteDeps({
      listUserStoragePaths: vi.fn().mockRejectedValue(new Error('STORAGE_LIST_FAILED:venue-media')),
    });

    const outcome = await executeAccountDeletion(deps, caller, { confirmation: 'DELETE' });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.status).toBe(502);
      expect(outcome.code).toBe('PARTIAL_STORAGE_CLEANUP');
      expect(outcome.retryable).toBe(true);
      expect(outcome.failedStoragePaths).toEqual([
        `venue-media/${caller.id}/*`,
        `report-media/${caller.id}/*`,
      ]);
    }
    expect(deps.deleteUserPushTokens).not.toHaveBeenCalled();
    expect(deps.deleteAuthUser).not.toHaveBeenCalled();
  });

  it('keeps Edge Function imports self-contained inside supabase/functions and pins verify_jwt in config.toml', () => {
    const functionsRoot = path.resolve(__dirname, '../../supabase/functions');
    for (const fnName of ['account-delete', 'account-export', 'dispatch-push']) {
      const source = fs.readFileSync(path.join(functionsRoot, fnName, 'index.ts'), 'utf8');
      expect(source).not.toContain('../../../lib/');
      expect(source).toContain('../_shared/');
    }

    const configToml = fs.readFileSync(path.resolve(__dirname, '../../supabase/config.toml'), 'utf8');
    expect(configToml).toMatch(/\[functions\.account-delete\]\s+verify_jwt\s*=\s*true/);
    expect(configToml).toMatch(/\[functions\.account-export\]\s+verify_jwt\s*=\s*true/);
    expect(configToml).toMatch(/\[functions\.dispatch-push\]\s+verify_jwt\s*=\s*false/);
  });

  it('filters out any non-owned or traversal Storage paths before removing media', async () => {
    const removeSpy = vi.fn().mockResolvedValue({ failedPaths: [] });
    const deps = makeDeleteDeps({
      listUserStoragePaths: vi.fn().mockImplementation(async (bucket) =>
        bucket === 'report-media'
          ? [`${caller.id}/ok.mp4`, `other-user/steal.jpg`, `${caller.id}/../escape.jpg`]
          : []
      ),
      removeStoragePaths: removeSpy,
    });

    const outcome = await executeAccountDeletion(deps, caller, { confirmation: 'DELETE' });
    expect(outcome.ok).toBe(true);
    expect(removeSpy).toHaveBeenCalledWith('report-media', [`${caller.id}/ok.mp4`]);
    expect(deps.deleteUserPushTokens).toHaveBeenCalledWith(caller.id);
    expect(deps.deleteAuthUser).toHaveBeenCalledWith(caller.id);
  });

  it('handles idempotent retry cleanly if auth user is already gone', async () => {
    const deps = makeDeleteDeps({
      reserveAdminDeletion: vi.fn().mockResolvedValue({
        allowed: true,
        reserved: false,
        status: null,
        reason: 'not_active_admin',
      }),
      deleteAuthUser: vi.fn().mockResolvedValue({ deleted: true, alreadyGone: true }),
    });

    const outcome = await executeAccountDeletion(deps, caller, { confirmation: 'DELETE' });
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.body.deleted).toBe(true);
      expect(outcome.body.idempotent).toBe(true);
    }
  });

  it('exports caller data matching golden fixture schema without leaking raw push tokens', async () => {
    const outcome = await executeAccountExport(
      {
        now: () => new Date('2026-12-01T00:00:00.000Z'),
        loadUserData: async () => ({
          profile: { id: caller.id, username: 'arcade_scout', display_name: 'Arcade Scout', role: 'user', is_banned: false },
          problemReports: [],
          venueChangeRequests: [],
          venuePhotos: [],
          forumThreads: [],
          forumPosts: [],
          forumVotes: [],
          notifications: [],
          notificationPreferences: {
            user_id: caller.id,
            push_enabled: true,
            forum_replies: true,
            forum_mentions: true,
            venue_updates: true,
            report_updates: true,
          },
          registeredDevices: [
            {
              platform: 'android',
              provider: 'fcm',
              environment: 'production',
              app_version: '1.0.0',
              last_seen_at: '2026-12-01T00:00:00.000Z',
            },
          ],
        }),
      },
      caller
    );

    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      const fixturePath = path.resolve(__dirname, '../../docs/api/fixtures/account-export.v1.json');
      const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));
      expect(outcome.body).toEqual(fixture);
      expect(JSON.stringify(outcome.body)).not.toContain('"token"');
    }
  });

  it('paginates large account exports cleanly, avoids false truncation on exact boundaries, caps oversized accounts, and fails closed on partial failure', async () => {
    // 1) Multi-page large account (2,500 rows across 3 pages -> complete, truncated=false)
    const largeRows = Array.from({ length: 2500 }, (_, i) => ({ id: `row-${i}` }));
    const largeRes = await collectPaginatedRows(
      async (offset, limit) => largeRows.slice(offset, offset + limit),
      { pageSize: 1000, maxRows: 5000 }
    );
    expect(largeRes.rows).toHaveLength(2500);
    expect(largeRes.truncated).toBe(false);

    // 2) Exact-boundary account (1,000 rows -> NOT falsely flagged truncated)
    const exactRows = Array.from({ length: 1000 }, (_, i) => ({ id: `exact-${i}` }));
    const exactRes = await collectPaginatedRows(
      async (offset, limit) => exactRows.slice(offset, offset + limit),
      { pageSize: 1000, maxRows: 5000 }
    );
    expect(exactRes.rows).toHaveLength(1000);
    expect(exactRes.truncated).toBe(false);

    // 3) Oversized account (5,001 rows with maxRows=5,000 -> capped at 5,000 and truncated=true)
    const oversizedRows = Array.from({ length: 5001 }, (_, i) => ({ id: `over-${i}` }));
    const overRes = await collectPaginatedRows(
      async (offset, limit) => oversizedRows.slice(offset, offset + limit),
      { pageSize: 1000, maxRows: 5000 }
    );
    expect(overRes.rows).toHaveLength(5000);
    expect(overRes.truncated).toBe(true);

    // 4) Partial failure on page 2 fails closed (never emits partial export)
    await expect(
      collectPaginatedRows(
        async (offset, limit) => {
          if (offset === 0) return largeRows.slice(0, limit);
          throw new Error('EXPORT_QUERY_FAILED');
        },
        { pageSize: 1000, maxRows: 5000 }
      )
    ).rejects.toThrow('EXPORT_QUERY_FAILED');

    // 5) Authorization & staging origin guard
    const unauthExport = await executeAccountExport(
      { loadUserData: vi.fn() },
      null
    );
    expect(unauthExport).toMatchObject({ ok: false, status: 401, code: 'UNAUTHENTICATED' });

    const stagingBlocked = evaluateAccountLifecycleOriginGuard({
      origin: 'https://rhyvia-staging.vercel.app',
      userId: caller.id,
      blockedOriginsRaw: 'https://rhyvia-staging.vercel.app',
      allowedTestUserIdsRaw: '',
    });
    expect(stagingBlocked.allowed).toBe(false);
    expect(stagingBlocked.code).toBe('STAGING_ACCOUNT_ACTION_BLOCKED');
  });

  it('scrubs photos array from pending venue_change_requests payload while preserving other fields', () => {
    const withPhotos = scrubVenueChangeRequestPhotoPayload({
      name: 'Round1 Shibuya',
      city: 'Tokyo',
      photos: [{ mediaUrl: 'https://media.rhyvia.app/m/vp/x.webp', photoType: 'cabinet' }],
    });
    expect(withPhotos.changed).toBe(true);
    expect(withPhotos.payload).toEqual({
      name: 'Round1 Shibuya',
      city: 'Tokyo',
      photos: [],
    });

    const withoutPhotos = scrubVenueChangeRequestPhotoPayload({ name: 'GiGO', photos: [] });
    expect(withoutPhotos.changed).toBe(false);
  });
});

describe('Deleted User web fallback & null-safe ownership helpers', () => {
  it('formats null/empty usernames as Deleted User without @ prefix', () => {
    expect(formatAuthorAttribution(null)).toBe(DELETED_USER_DISPLAY_NAME);
    expect(formatAuthorAttribution(undefined)).toBe(DELETED_USER_DISPLAY_NAME);
    expect(formatAuthorAttribution('   ')).toBe(DELETED_USER_DISPLAY_NAME);
    expect(formatAuthorAttribution('maimai_pro')).toBe('@maimai_pro');
  });

  it('produces consistent deleted author summary', () => {
    expect(makeDeletedAuthorSummary()).toEqual({
      id: '',
      username: DELETED_USER_HANDLE,
      display_name: DELETED_USER_DISPLAY_NAME,
      role: 'user',
      is_deleted: true,
    });
  });

  it('prevents null === null from granting ownership to unauthenticated viewers', () => {
    expect(isOwnedByCurrentUser(null, null)).toBe(false);
    expect(isOwnedByCurrentUser(undefined, undefined)).toBe(false);
    expect(isOwnedByCurrentUser('', '')).toBe(false);
    expect(isOwnedByCurrentUser('user-a', null)).toBe(false);
    expect(isOwnedByCurrentUser('user-a', 'user-b')).toBe(false);
    expect(isOwnedByCurrentUser('user-a', 'user-a')).toBe(true);
  });
});

describe('Gate E A3.1 — Account export PostgREST cap & lifecycle edge cases', () => {
  it('keeps EXPORT_PAGE_SIZE + 1 strictly <= PostgREST db_max_rows (1000) and paginates past 1,000 rows cleanly', async () => {
    expect(EXPORT_PAGE_SIZE + 1).toBeLessThanOrEqual(1000);

    // Simulate PostgREST's hard 1,000-row cap per response on a 1,250-row table
    const total = 1250;
    const result = await collectPaginatedRows<number>(async (offset, limit) => {
      const effectiveLimit = Math.min(limit, 1000);
      const rows: number[] = [];
      for (let i = offset; i < Math.min(total, offset + effectiveLimit); i += 1) {
        rows.push(i);
      }
      return rows;
    });
    expect(result.rows).toHaveLength(1250);
    expect(result.truncated).toBe(false);

    // Exact EXPORT_MAX_ROWS_PER_TABLE boundary (5000 rows) is NOT flagged as truncated
    const exactBoundary = await collectPaginatedRows<number>(async (offset, limit) => {
      const rows: number[] = [];
      for (let i = offset; i < Math.min(EXPORT_MAX_ROWS_PER_TABLE, offset + limit); i += 1) {
        rows.push(i);
      }
      return rows;
    });
    expect(exactBoundary.rows).toHaveLength(EXPORT_MAX_ROWS_PER_TABLE);
    expect(exactBoundary.truncated).toBe(false);

    // Empty table returns 0 rows, truncated=false
    const empty = await collectPaginatedRows<number>(async () => []);
    expect(empty).toEqual({ rows: [], truncated: false });
  });

  it('allows banned users and banned admins to self-delete, and handles malformed payload inputs in scrubVenueChangeRequestPhotoPayload', async () => {
    const bannedUserOutcome = await executeAccountDeletion(
      makeDeleteDeps({
        reserveAdminDeletion: vi.fn().mockResolvedValue({
          allowed: true,
          reserved: false,
          status: null,
          reason: 'not_active_admin',
        }),
      }),
      { id: 'u-banned-1', email: 'banned@example.com' },
      { confirmation: 'DELETE' }
    );
    expect(bannedUserOutcome.ok).toBe(true);

    const bannedAdminOutcome = await executeAccountDeletion(
      makeDeleteDeps({
        reserveAdminDeletion: vi.fn().mockResolvedValue({
          allowed: true,
          reserved: false,
          status: null,
          reason: 'not_active_admin',
        }),
      }),
      { id: 'u-banned-admin', email: 'badmin@example.com' },
      { confirmation: 'DELETE' }
    );
    expect(bannedAdminOutcome.ok).toBe(true);

    // Fail-closed propagation if loadUserData rejects
    await expect(
      executeAccountExport(
        { loadUserData: async () => { throw new Error('EXPORT_QUERY_FAILED'); } },
        { id: 'u-err', email: 'err@example.com' }
      )
    ).rejects.toThrow('EXPORT_QUERY_FAILED');

    // Non-object / array / null inputs to scrubVenueChangeRequestPhotoPayload
    expect(scrubVenueChangeRequestPhotoPayload(null)).toEqual({ changed: false, payload: {} });
    expect(scrubVenueChangeRequestPhotoPayload(['a'])).toEqual({ changed: false, payload: {} });
    expect(scrubVenueChangeRequestPhotoPayload('raw')).toEqual({ changed: false, payload: {} });
  });
});
