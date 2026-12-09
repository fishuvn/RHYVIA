import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  executeAccountDeletion,
  isAuthUserNotFound,
  isDeletionFinalized,
  type AccountDeleteDeps,
  type AccountDeletionInFlightResult,
  type AccountDeletionReservationResult,
} from '@/lib/mobile/account-lifecycle';

interface SimProfile {
  id: string;
  role: 'user' | 'moderator' | 'admin';
  is_banned: boolean;
}

interface SimReservation {
  userId: string;
  executionToken: string;
  generation: number;
  status: 'reserved' | 'deleting_auth';
  updatedAtMs: number;
  expiresAtMs: number;
}

/**
 * Deterministic in-memory model of PostgreSQL 202612080001 fenced account deletion RPCs
 * and profile UPDATE/DELETE trigger guards.
 */
class FencedAccountDeletionStore {
  readonly profiles = new Map<string, SimProfile>();
  readonly reservations = new Map<string, SimReservation>();
  nowMs = Date.parse('2026-12-08T00:00:00.000Z');
  private tokenSeq = 0;

  constructor(initialProfiles: SimProfile[]) {
    for (const p of initialProfiles) {
      this.profiles.set(p.id, { ...p });
    }
  }

  private nextToken(): string {
    this.tokenSeq += 1;
    return `00000000-0000-4000-8000-${String(this.tokenSeq).padStart(12, '0')}`;
  }

  private expireStaleReserved(): void {
    for (const [uid, r] of this.reservations.entries()) {
      if (r.status === 'reserved' && r.expiresAtMs <= this.nowMs) {
        this.reservations.delete(uid);
      }
    }
  }

  private countOtherAvailableActiveAdmins(excludeUserId: string): number {
    let count = 0;
    for (const p of this.profiles.values()) {
      if (p.id === excludeUserId) continue;
      if (p.role === 'admin' && !p.is_banned && !this.reservations.has(p.id)) {
        count += 1;
      }
    }
    return count;
  }

  updateProfileRoleOrBan(userId: string, patch: Partial<Pick<SimProfile, 'role' | 'is_banned'>>): void {
    this.expireStaleReserved();
    const old = this.profiles.get(userId);
    if (!old) throw new Error('NOT_FOUND');
    const next: SimProfile = {
      id: old.id,
      role: patch.role ?? old.role,
      is_banned: patch.is_banned ?? old.is_banned,
    };

    if (old.role !== next.role || old.is_banned !== next.is_banned) {
      if ((old.role !== 'admin' || old.is_banned) && next.role === 'admin' && !next.is_banned) {
        if (this.reservations.has(userId)) {
          throw new Error('ACCOUNT_DELETION_IN_PROGRESS');
        }
      }
      if (old.role === 'admin' && !old.is_banned && (next.role !== 'admin' || next.is_banned)) {
        if (this.countOtherAvailableActiveAdmins(userId) < 1) {
          throw new Error('SOLE_ADMIN_BLOCKED');
        }
      }
    }
    this.profiles.set(userId, next);
  }

  reserve(userId: string, ttlSeconds = 900): AccountDeletionReservationResult {
    this.expireStaleReserved();
    const profile = this.profiles.get(userId);
    if (!profile) {
      return {
        allowed: true,
        reserved: false,
        idempotent: true,
        executionToken: null,
        generation: null,
        status: null,
        reason: 'profile_not_found',
      };
    }

    const isActiveAdmin = profile.role === 'admin' && !profile.is_banned;
    const otherAvailable = this.countOtherAvailableActiveAdmins(userId);
    const existing = this.reservations.get(userId);

    if (existing) {
      if (existing.status === 'reserved') {
        return {
          allowed: false,
          reserved: false,
          idempotent: false,
          executionToken: null,
          generation: existing.generation,
          status: 'reserved',
          reason: 'deletion_already_in_progress',
        };
      }

      if (isActiveAdmin && otherAvailable < 1) {
        return {
          allowed: false,
          reserved: false,
          idempotent: false,
          executionToken: null,
          generation: existing.generation,
          status: 'deleting_auth',
          reason: 'sole_admin_blocked',
        };
      }

      const rotatedToken = this.nextToken();
      existing.executionToken = rotatedToken;
      existing.generation += 1;
      existing.updatedAtMs = this.nowMs;
      return {
        allowed: true,
        reserved: true,
        idempotent: true,
        executionToken: rotatedToken,
        generation: existing.generation,
        status: 'deleting_auth',
        reason: 'deleting_auth_retry_fenced',
      };
    }

    if (isActiveAdmin && otherAvailable < 1) {
      return {
        allowed: false,
        reserved: false,
        idempotent: false,
        executionToken: null,
        generation: null,
        status: null,
        reason: 'sole_admin_blocked',
      };
    }

    const token = this.nextToken();
    this.reservations.set(userId, {
      userId,
      executionToken: token,
      generation: 1,
      status: 'reserved',
      updatedAtMs: this.nowMs,
      expiresAtMs: this.nowMs + ttlSeconds * 1000,
    });
    return {
      allowed: true,
      reserved: true,
      idempotent: false,
      executionToken: token,
      generation: 1,
      status: 'reserved',
      reason: 'reserved',
    };
  }

  markInFlight(userId: string, executionToken: string): AccountDeletionInFlightResult {
    this.expireStaleReserved();
    const existing = this.reservations.get(userId);
    if (!existing) {
      return { updated: false, status: null, generation: null, reason: 'reservation_missing_or_expired' };
    }
    if (existing.executionToken !== executionToken) {
      return {
        updated: false,
        status: existing.status,
        generation: existing.generation,
        reason: 'execution_token_mismatch',
      };
    }

    const profile = this.profiles.get(userId);
    if (!profile) {
      return { updated: true, status: null, generation: existing.generation, reason: 'profile_not_found' };
    }

    if (profile.role === 'admin' && !profile.is_banned) {
      if (this.countOtherAvailableActiveAdmins(userId) < 1) {
        if (existing.status === 'reserved') {
          this.reservations.delete(userId);
          return { updated: false, status: null, generation: existing.generation, reason: 'sole_admin_blocked' };
        }
        return { updated: false, status: existing.status, generation: existing.generation, reason: 'sole_admin_blocked' };
      }
    }

    existing.status = 'deleting_auth';
    existing.updatedAtMs = this.nowMs;
    return { updated: true, status: 'deleting_auth', generation: existing.generation, reason: 'deleting_auth' };
  }

  release(userId: string, executionToken: string): { released: boolean; reason: string } {
    const existing = this.reservations.get(userId);
    if (!existing) return { released: false, reason: 'not_found' };
    if (existing.executionToken !== executionToken) {
      return { released: false, reason: 'execution_token_mismatch' };
    }
    if (existing.status === 'deleting_auth') {
      return { released: false, reason: 'in_flight_retained' };
    }
    this.reservations.delete(userId);
    return { released: true, reason: 'released' };
  }

  finalize(userId: string, executionToken: string): { finalized: boolean; reason: string } {
    const existing = this.reservations.get(userId);
    if (!existing) return { finalized: true, reason: 'already_cleared' };
    if (existing.executionToken !== executionToken) {
      return { finalized: false, reason: 'execution_token_mismatch' };
    }
    if (existing.status === 'deleting_auth' && this.profiles.has(userId)) {
      return { finalized: false, reason: 'profile_still_exists' };
    }
    this.reservations.delete(userId);
    return { finalized: true, reason: 'finalized' };
  }

  recoverStale(
    userId: string,
    expectedToken: string,
    minAgeSeconds = 1800
  ): { recovered: boolean; reason: string } {
    const effectiveMinAgeMs = Math.max(minAgeSeconds, 300) * 1000;
    const existing = this.reservations.get(userId);
    if (!existing) return { recovered: false, reason: 'not_found' };
    if (existing.executionToken !== expectedToken) {
      return { recovered: false, reason: 'execution_token_mismatch' };
    }
    if (existing.status !== 'deleting_auth') {
      return { recovered: false, reason: 'not_in_flight' };
    }
    if (existing.updatedAtMs > this.nowMs - effectiveMinAgeMs) {
      return { recovered: false, reason: 'reservation_too_recent' };
    }
    this.reservations.delete(userId);
    return { recovered: true, reason: 'recovered' };
  }

  cascadeDeleteUser(userId: string): { deleted: boolean; alreadyGone: boolean } {
    this.expireStaleReserved();
    const profile = this.profiles.get(userId);
    if (!profile) {
      this.reservations.delete(userId);
      return { deleted: true, alreadyGone: true };
    }
    if (profile.role === 'admin' && !profile.is_banned) {
      if (this.countOtherAvailableActiveAdmins(userId) < 1) {
        throw new Error('SOLE_ADMIN_BLOCKED');
      }
    }
    this.profiles.delete(userId);
    this.reservations.delete(userId);
    return { deleted: true, alreadyGone: false };
  }

  activeAdminCount(): number {
    let count = 0;
    for (const p of this.profiles.values()) {
      if (p.role === 'admin' && !p.is_banned) count += 1;
    }
    return count;
  }

  makeDeps(overrides: Partial<AccountDeleteDeps> = {}): AccountDeleteDeps {
    return {
      reserveAccountDeletion: async (uid) => this.reserve(uid),
      markAccountDeletionInFlight: async (uid, token) => this.markInFlight(uid, token),
      releaseAccountDeletionReservation: async (uid, token) => {
        this.release(uid, token);
      },
      finalizeAccountDeletionReservation: async (uid, token) => {
        return this.finalize(uid, token).finalized;
      },
      listUserStoragePaths: async () => [],
      removeStoragePaths: async () => ({ failedPaths: [] }),
      deleteUserPushTokens: async () => {},
      deleteAuthUser: async (uid) => this.cascadeDeleteUser(uid),
      ...overrides,
    };
  }
}

const ADMIN_1 = '11111111-1111-4111-8111-111111111101';
const ADMIN_2 = '11111111-1111-4111-8111-111111111102';
const ADMIN_3 = '11111111-1111-4111-8111-111111111103';
const BANNED_ADMIN = '11111111-1111-4111-8111-111111111104';
const NORMAL_USER = '11111111-1111-4111-8111-111111111105';

describe('Fix A — Atomic Fenced Account Deletion & Last-Admin Invariant', () => {
  it('blocks deleting the sole active admin with 409 SOLE_ADMIN_BLOCKED', async () => {
    const store = new FencedAccountDeletionStore([
      { id: ADMIN_1, role: 'admin', is_banned: false },
      { id: BANNED_ADMIN, role: 'admin', is_banned: true },
    ]);
    const deleteAuthSpy = vi.fn();

    const outcome = await executeAccountDeletion(
      store.makeDeps({ deleteAuthUser: deleteAuthSpy }),
      { id: ADMIN_1, email: 'a1@rhyvia.app' },
      { confirmation: 'DELETE' }
    );

    expect(outcome).toMatchObject({
      ok: false,
      status: 409,
      code: 'SOLE_ADMIN_BLOCKED',
      retryable: false,
    });
    expect(deleteAuthSpy).not.toHaveBeenCalled();
    expect(store.activeAdminCount()).toBe(1);
    expect(store.reservations.size).toBe(0);
  });

  it('serializes two concurrent admin deletions so strictly one succeeds and one returns 409 SOLE_ADMIN_BLOCKED', async () => {
    const store = new FencedAccountDeletionStore([
      { id: ADMIN_1, role: 'admin', is_banned: false },
      { id: ADMIN_2, role: 'admin', is_banned: false },
    ]);

    let releaseBarrier!: () => void;
    const barrier = new Promise<void>((resolve) => {
      releaseBarrier = resolve;
    });

    const slowDeps = store.makeDeps({
      listUserStoragePaths: async () => {
        await barrier;
        return [];
      },
    });

    const p1 = executeAccountDeletion(slowDeps, { id: ADMIN_1, email: 'a1@rhyvia.app' }, { confirmation: 'DELETE' });
    const p2 = executeAccountDeletion(slowDeps, { id: ADMIN_2, email: 'a2@rhyvia.app' }, { confirmation: 'DELETE' });

    await Promise.resolve();
    releaseBarrier();

    const outcomes = await Promise.all([p1, p2]);
    expect(outcomes.filter((o) => o.ok)).toHaveLength(1);
    expect(outcomes.filter((o) => !o.ok && o.status === 409 && o.code === 'SOLE_ADMIN_BLOCKED')).toHaveLength(1);
    expect(store.activeAdminCount()).toBe(1);
    expect(store.reservations.size).toBe(0);
  });

  it('allows up to 2 of 3 concurrent admin deletions and strictly preserves the 3rd active admin', async () => {
    const store = new FencedAccountDeletionStore([
      { id: ADMIN_1, role: 'admin', is_banned: false },
      { id: ADMIN_2, role: 'admin', is_banned: false },
      { id: ADMIN_3, role: 'admin', is_banned: false },
    ]);

    let releaseBarrier!: () => void;
    const barrier = new Promise<void>((resolve) => {
      releaseBarrier = resolve;
    });

    const slowDeps = store.makeDeps({
      listUserStoragePaths: async () => {
        await barrier;
        return [];
      },
    });

    const tasks = [ADMIN_1, ADMIN_2, ADMIN_3].map((id) =>
      executeAccountDeletion(slowDeps, { id, email: `${id}@rhyvia.app` }, { confirmation: 'DELETE' })
    );
    await Promise.resolve();
    releaseBarrier();

    const outcomes = await Promise.all(tasks);
    expect(outcomes.filter((o) => o.ok)).toHaveLength(2);
    expect(outcomes.filter((o) => !o.ok && o.status === 409 && o.code === 'SOLE_ADMIN_BLOCKED')).toHaveLength(1);
    expect(store.activeAdminCount()).toBe(1);
    expect(store.reservations.size).toBe(0);
  });

  it('Finding 1 regression: prevents promoting/unbanning a deleting user or banned admin after final authorization', async () => {
    const store = new FencedAccountDeletionStore([
      { id: ADMIN_1, role: 'admin', is_banned: false },
      { id: NORMAL_USER, role: 'user', is_banned: false },
      { id: BANNED_ADMIN, role: 'admin', is_banned: true },
    ]);

    let holdUserAuthDelete!: () => void;
    const userAuthGate = new Promise<void>((resolve) => {
      holdUserAuthDelete = resolve;
    });

    const userDeletePromise = executeAccountDeletion(
      store.makeDeps({
        deleteAuthUser: async (uid) => {
          // B has passed markAccountDeletionInFlight -> holds non-expiring 'deleting_auth' reservation!
          expect(store.reservations.get(uid)?.status).toBe('deleting_auth');
          // Sole admin A attempts to promote B before B's Auth deletion commits -> MUST FAIL!
          expect(() => store.updateProfileRoleOrBan(uid, { role: 'admin' })).toThrow(
            'ACCOUNT_DELETION_IN_PROGRESS'
          );
          // A remains sole available active admin -> A cannot delete themselves!
          const aOutcome = await executeAccountDeletion(
            store.makeDeps(),
            { id: ADMIN_1, email: 'a1@rhyvia.app' },
            { confirmation: 'DELETE' }
          );
          expect(aOutcome).toMatchObject({ ok: false, status: 409, code: 'SOLE_ADMIN_BLOCKED' });
          await userAuthGate;
          return store.cascadeDeleteUser(uid);
        },
      }),
      { id: NORMAL_USER, email: 'user@rhyvia.app' },
      { confirmation: 'DELETE' }
    );

    holdUserAuthDelete();
    const userRes = await userDeletePromise;
    expect(userRes.ok).toBe(true);
    expect(store.activeAdminCount()).toBe(1);

    // Same check for banned admin: unbanning during deletion fails closed!
    const bannedRes = await executeAccountDeletion(
      store.makeDeps({
        deleteAuthUser: async (uid) => {
          expect(() => store.updateProfileRoleOrBan(uid, { is_banned: false })).toThrow(
            'ACCOUNT_DELETION_IN_PROGRESS'
          );
          return store.cascadeDeleteUser(uid);
        },
      }),
      { id: BANNED_ADMIN, email: 'badmin@rhyvia.app' },
      { confirmation: 'DELETE' }
    );
    expect(bannedRes.ok).toBe(true);
    expect(store.activeAdminCount()).toBe(1);
  });

  it('Finding 1 regression: prevents demote-then-repromote cycle on an in-flight deleting admin', () => {
    const store = new FencedAccountDeletionStore([
      { id: ADMIN_1, role: 'admin', is_banned: false },
      { id: ADMIN_2, role: 'admin', is_banned: false },
      { id: ADMIN_3, role: 'admin', is_banned: false },
    ]);

    const res3 = store.reserve(ADMIN_3);
    expect(res3.allowed).toBe(true);
    expect(store.markInFlight(ADMIN_3, res3.executionToken!).updated).toBe(true);

    // Demoting/banning ADMIN_3 succeeds while ADMIN_1 & ADMIN_2 remain available
    store.updateProfileRoleOrBan(ADMIN_3, { role: 'user', is_banned: true });
    // Re-promoting/unbanning ADMIN_3 while still in deleting_auth MUST FAIL!
    expect(() => store.updateProfileRoleOrBan(ADMIN_3, { role: 'admin', is_banned: false })).toThrow(
      'ACCOUNT_DELETION_IN_PROGRESS'
    );
  });

  it('Finding 2 regression: rejects overlapping same-account requests before cleanup and prevents stale release from wiping newer owner', async () => {
    const store = new FencedAccountDeletionStore([
      { id: ADMIN_1, role: 'admin', is_banned: false },
      { id: ADMIN_2, role: 'admin', is_banned: false },
    ]);

    let releaseR1Cleanup!: () => void;
    const r1CleanupGate = new Promise<void>((resolve) => {
      releaseR1Cleanup = resolve;
    });
    const r2CleanupSpy = vi.fn().mockResolvedValue([]);

    // Request 1 acquires reservation (token 1) and blocks during storage cleanup
    const r1Promise = executeAccountDeletion(
      store.makeDeps({
        listUserStoragePaths: async () => {
          await r1CleanupGate;
          throw new Error('STORAGE_LIST_FAILED');
        },
      }),
      { id: ADMIN_1, email: 'a1@rhyvia.app' },
      { confirmation: 'DELETE' }
    );

    await Promise.resolve();
    const token1 = store.reservations.get(ADMIN_1)?.executionToken;
    expect(token1).toBeTruthy();

    // Overlapping Request 2 for the SAME account fails closed BEFORE any cleanup!
    const r2Outcome = await executeAccountDeletion(
      store.makeDeps({ listUserStoragePaths: r2CleanupSpy }),
      { id: ADMIN_1, email: 'a1@rhyvia.app' },
      { confirmation: 'DELETE' }
    );
    expect(r2Outcome).toMatchObject({
      ok: false,
      status: 409,
      code: 'ACCOUNT_DELETION_IN_PROGRESS',
      retryable: true,
    });
    expect(r2CleanupSpy).not.toHaveBeenCalled();

    // Let Request 1 fail -> releases its own fenced token1 cleanly
    releaseR1Cleanup();
    const r1Outcome = await r1Promise;
    expect(r1Outcome).toMatchObject({ ok: false, status: 502, code: 'PARTIAL_STORAGE_CLEANUP' });
    expect(store.reservations.size).toBe(0);

    // Retry after Request 1 released gets fresh token2 and succeeds
    const retryOutcome = await executeAccountDeletion(
      store.makeDeps(),
      { id: ADMIN_1, email: 'a1@rhyvia.app' },
      { confirmation: 'DELETE' }
    );
    expect(retryOutcome.ok).toBe(true);
    expect(store.activeAdminCount()).toBe(1);
  });

  it('Finding 2 regression: fences out expired execution from promoting, releasing, or finalizing replacement execution', async () => {
    const store = new FencedAccountDeletionStore([
      { id: ADMIN_1, role: 'admin', is_banned: false },
      { id: ADMIN_2, role: 'admin', is_banned: false },
    ]);
    const staleDeleteAuthSpy = vi.fn();

    let token2!: string;
    const staleExecution = await executeAccountDeletion(
      store.makeDeps({
        listUserStoragePaths: async () => {
          // Stale execution stalls past TTL; newer execution for SAME account acquires replacement token2!
          store.nowMs += 20 * 60 * 1000;
          const replacement = store.reserve(ADMIN_1);
          expect(replacement.allowed).toBe(true);
          token2 = replacement.executionToken!;
          return [];
        },
        deleteAuthUser: staleDeleteAuthSpy,
      }),
      { id: ADMIN_1, email: 'a1@rhyvia.app' },
      { confirmation: 'DELETE' }
    );

    // Stale execution MUST fail closed at markAccountDeletionInFlight with ACCOUNT_DELETION_CONFLICT
    expect(staleExecution).toMatchObject({
      ok: false,
      status: 409,
      code: 'ACCOUNT_DELETION_CONFLICT',
      retryable: true,
    });
    expect(staleDeleteAuthSpy).not.toHaveBeenCalled();
    // Replacement execution's reservation (token2) MUST remain completely intact!
    expect(store.reservations.get(ADMIN_1)?.executionToken).toBe(token2);
    expect(store.reservations.get(ADMIN_1)?.status).toBe('reserved');

    // Direct stale token release/finalize attempts also fail closed
    expect(store.release(ADMIN_1, '00000000-0000-4000-8000-000000000001')).toEqual({
      released: false,
      reason: 'execution_token_mismatch',
    });
    expect(store.finalize(ADMIN_1, '00000000-0000-4000-8000-000000000001')).toEqual({
      finalized: false,
      reason: 'execution_token_mismatch',
    });
    expect(store.reservations.get(ADMIN_1)?.executionToken).toBe(token2);
  });

  it('Finding 2 regression: retains deleting_auth on ambiguous deleteAuthUser failure, rotates token on controlled retry, and enforces fenced age-checked operator recovery', async () => {
    const store = new FencedAccountDeletionStore([
      { id: ADMIN_1, role: 'admin', is_banned: false },
      { id: ADMIN_2, role: 'admin', is_banned: false },
    ]);
    const releaseSpy = vi.fn(async (uid: string, token: string) => {
      store.release(uid, token);
    });

    await expect(
      executeAccountDeletion(
        store.makeDeps({
          releaseAccountDeletionReservation: releaseSpy,
          deleteAuthUser: async () => {
            throw new Error('AUTH_GATEWAY_TIMEOUT');
          },
        }),
        { id: ADMIN_1, email: 'a1@rhyvia.app' },
        { confirmation: 'DELETE' }
      )
    ).rejects.toThrow('AUTH_GATEWAY_TIMEOUT');

    expect(releaseSpy).not.toHaveBeenCalled();
    const stuck = store.reservations.get(ADMIN_1)!;
    expect(stuck.status).toBe('deleting_auth');
    expect(stuck.generation).toBe(1);

    // Finalize refuses to clear deleting_auth while profile still exists
    expect(store.finalize(ADMIN_1, stuck.executionToken)).toEqual({
      finalized: false,
      reason: 'profile_still_exists',
    });

    // Operator recovery fails closed while reservation is too recent (even with minAge=0 -> 300s floor!)
    expect(store.recoverStale(ADMIN_1, stuck.executionToken, 0)).toEqual({
      recovered: false,
      reason: 'reservation_too_recent',
    });
    // Operator recovery fails closed on wrong token
    expect(store.recoverStale(ADMIN_1, '00000000-0000-4000-8000-999999999999', 1800)).toEqual({
      recovered: false,
      reason: 'execution_token_mismatch',
    });

    // Controlled retry rotates execution_token & bumps generation while preserving deleting_auth
    const retryRes = await executeAccountDeletion(
      store.makeDeps(),
      { id: ADMIN_1, email: 'a1@rhyvia.app' },
      { confirmation: 'DELETE' }
    );
    expect(retryRes.ok).toBe(true);
    expect(store.reservations.size).toBe(0);
    expect(store.activeAdminCount()).toBe(1);
  });

  it('releases pre-delete reservation on storage/outbox/clearRefs/push failures and propagates ambiguous finalization errors', async () => {
    const store = new FencedAccountDeletionStore([
      { id: ADMIN_1, role: 'admin', is_banned: false },
      { id: ADMIN_2, role: 'admin', is_banned: false },
    ]);

    for (const override of [
      { enqueueOwnedMediaDeletions: async () => { throw new Error('OUTBOX_ERR'); } },
      { clearDanglingMediaReferences: async () => { throw new Error('REFS_ERR'); } },
    ] as Array<Partial<AccountDeleteDeps>>) {
      const res = await executeAccountDeletion(
        store.makeDeps(override),
        { id: ADMIN_1, email: 'a1@rhyvia.app' },
        { confirmation: 'DELETE' }
      );
      expect(res).toMatchObject({ ok: false, status: 502, code: 'PARTIAL_STORAGE_CLEANUP' });
      expect(store.reservations.size).toBe(0);
    }

    await expect(
      executeAccountDeletion(
        store.makeDeps({
          deleteUserPushTokens: async () => {
            throw new Error('PUSH_DB_DOWN');
          },
        }),
        { id: ADMIN_1, email: 'a1@rhyvia.app' },
        { confirmation: 'DELETE' }
      )
    ).rejects.toThrow('PUSH_DB_DOWN');
    expect(store.reservations.size).toBe(0);

    // A transport failure cannot confirm finalization, even after a cascade.
    const pending = executeAccountDeletion(
      store.makeDeps({
        finalizeAccountDeletionReservation: async () => {
          throw new Error('FINALIZE_TRANSIENT');
        },
      }),
      { id: ADMIN_2, email: 'a2@rhyvia.app' },
      { confirmation: 'DELETE' }
    );
    await expect(pending).rejects.toThrow('FINALIZE_TRANSIENT');
    expect(store.activeAdminCount()).toBe(1);
  });

  it('fails closed by throwing on unexpected reserveAccountDeletion denial reasons instead of misclassifying as SOLE_ADMIN_BLOCKED', async () => {
    const store = new FencedAccountDeletionStore([{ id: NORMAL_USER, role: 'user', is_banned: false }]);
    await expect(
      executeAccountDeletion(
        store.makeDeps({
          reserveAccountDeletion: async () => ({
            allowed: false,
            reserved: false,
            reason: 'unexpected_db_reason',
          }),
        }),
        { id: NORMAL_USER, email: 'user@rhyvia.app' },
        { confirmation: 'DELETE' }
      )
    ).rejects.toThrow('ACCOUNT_DELETION_RESERVATION_DENIED:unexpected_db_reason');
  });

  it('distinguishes an absent Auth user from a missing endpoint', () => {
    expect(isAuthUserNotFound({ status: 404 })).toBe(false);
    expect(isAuthUserNotFound({ status: 404, code: 'route_not_found' })).toBe(false);
    expect(isAuthUserNotFound({ status: 404, code: 'user_not_found' })).toBe(true);
    expect(isAuthUserNotFound(null)).toBe(false);
  });

  it('accepts only explicit successful finalization results', () => {
    const cleared = { finalized: true, reason: 'already_cleared' };
    expect(isDeletionFinalized([cleared])).toBe(true);
    expect(isDeletionFinalized({ finalized: true, reason: 'finalized' })).toBe(true);
    for (const invalid of [null, [], {}, [cleared, cleared], { finalized: 'true' },
      { finalized: true, reason: 'profile_still_exists' },
      { finalized: false, reason: 'execution_token_mismatch' }]) {
      expect(isDeletionFinalized(invalid)).toBe(false);
    }
  });

  it('rejects already-gone claims when the profile still exists and preserves the fence', async () => {
    const store = new FencedAccountDeletionStore([{ id: NORMAL_USER, role: 'user', is_banned: false }]);
    const release = vi.fn();
    const outcome = await executeAccountDeletion(
      store.makeDeps({
        deleteAuthUser: async () => ({ deleted: true, alreadyGone: true }),
        releaseAccountDeletionReservation: release,
      }),
      { id: NORMAL_USER, email: 'user@example.com' },
      { confirmation: 'DELETE' }
    );
    expect(outcome).toMatchObject({ ok: false, status: 409, code: 'ACCOUNT_DELETION_CONFLICT' });
    expect(store.reservations.get(NORMAL_USER)?.status).toBe('deleting_auth');
    expect(release).not.toHaveBeenCalled();
  });

  it('wires account-delete to the fenced RPCs and strict result checks', () => {
    const edgeFnSrc = fs.readFileSync(
      path.resolve(__dirname, '../../supabase/functions/account-delete/index.ts'),
      'utf8'
    );
    expect(edgeFnSrc).toContain("rpc('reserve_account_deletion'");
    expect(edgeFnSrc).toContain("rpc('mark_account_deletion_in_flight'");
    expect(edgeFnSrc).toContain("rpc('release_account_deletion_reservation'");
    expect(edgeFnSrc).toContain("rpc('finalize_account_deletion_reservation'");
    expect(edgeFnSrc).toContain('p_execution_token: executionToken');
    expect(edgeFnSrc).toContain('isAuthUserNotFound(error)');
    expect(edgeFnSrc).toContain('return isDeletionFinalized(data)');
    expect(edgeFnSrc).not.toContain('countOtherActiveAdmins');
  });
});
