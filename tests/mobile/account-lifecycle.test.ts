import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  executeAccountDeletion,
  executeAccountExport,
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
    getProfileRole: vi.fn().mockResolvedValue({ role: 'user', is_banned: false }),
    countOtherActiveAdmins: vi.fn().mockResolvedValue(1),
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
      getProfileRole: vi.fn().mockResolvedValue({ role: 'admin', is_banned: false }),
      countOtherActiveAdmins: vi.fn().mockResolvedValue(0),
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
      getProfileRole: vi.fn().mockResolvedValue(null),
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
