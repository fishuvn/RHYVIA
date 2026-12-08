import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  executeAccountDeletion,
  type AccountDeleteDeps,
  type AdminDeletionInFlightResult,
  type AdminDeletionReservationResult,
} from '@/lib/mobile/account-lifecycle';

interface SimProfile {
  id: string;
  role: 'user' | 'moderator' | 'admin';
  is_banned: boolean;
}

interface SimReservation {
  userId: string;
  status: 'reserved' | 'deleting_auth';
  expiresAtMs: number;
}

/**
 * In-memory deterministic model of PostgreSQL 202612080001 atomic reservation RPCs.
 * Serializes all state transitions synchronously (matching pg_advisory_xact_lock),
 * while allowing callers to inject arbitrary async delays during storage/outbox/auth
 * steps to exercise true concurrent interleavings.
 */
class AtomicAdminReservationStore {
  readonly profiles = new Map<string, SimProfile>();
  readonly reservations = new Map<string, SimReservation>();
  nowMs = Date.parse('2026-12-08T00:00:00.000Z');

  constructor(initialProfiles: SimProfile[]) {
    for (const p of initialProfiles) {
      this.profiles.set(p.id, { ...p });
    }
  }

  private expireStaleReserved(): void {
    for (const [uid, r] of this.reservations.entries()) {
      if (r.status === 'reserved' && r.expiresAtMs <= this.nowMs) {
        this.reservations.delete(uid);
      }
    }
  }

  private countActiveAdmins(): number {
    let count = 0;
    for (const p of this.profiles.values()) {
      if (p.role === 'admin' && !p.is_banned) count += 1;
    }
    return count;
  }

  private countOtherReservedActiveAdmins(excludeUserId: string): number {
    let count = 0;
    for (const [uid] of this.reservations.entries()) {
      if (uid === excludeUserId) continue;
      const p = this.profiles.get(uid);
      if (p && p.role === 'admin' && !p.is_banned) count += 1;
    }
    return count;
  }

  reserve(userId: string, ttlSeconds = 900): AdminDeletionReservationResult {
    this.expireStaleReserved();
    const profile = this.profiles.get(userId);
    if (!profile || profile.role !== 'admin' || profile.is_banned) {
      const existing = this.reservations.get(userId);
      if (existing?.status === 'reserved') {
        this.reservations.delete(userId);
      }
      return { allowed: true, reserved: false, idempotent: false, status: null, reason: 'not_active_admin' };
    }

    const activeAdmins = this.countActiveAdmins();
    const otherReserved = this.countOtherReservedActiveAdmins(userId);
    const existing = this.reservations.get(userId);

    if (activeAdmins - otherReserved <= 1) {
      if (existing?.status === 'reserved') {
        this.reservations.delete(userId);
      }
      return {
        allowed: false,
        reserved: false,
        idempotent: false,
        status: existing?.status === 'deleting_auth' ? 'deleting_auth' : null,
        reason: 'sole_admin_blocked',
      };
    }

    if (existing) {
      if (existing.status === 'reserved') {
        existing.expiresAtMs = this.nowMs + ttlSeconds * 1000;
      }
      return {
        allowed: true,
        reserved: true,
        idempotent: true,
        status: existing.status,
        reason: 'reservation_reused',
      };
    }

    this.reservations.set(userId, {
      userId,
      status: 'reserved',
      expiresAtMs: this.nowMs + ttlSeconds * 1000,
    });
    return {
      allowed: true,
      reserved: true,
      idempotent: false,
      status: 'reserved',
      reason: 'reserved',
    };
  }

  markInFlight(userId: string): AdminDeletionInFlightResult {
    this.expireStaleReserved();
    const profile = this.profiles.get(userId);
    if (!profile || profile.role !== 'admin' || profile.is_banned) {
      return { updated: true, status: null, reason: 'not_active_admin' };
    }

    const existing = this.reservations.get(userId);
    if (!existing) {
      return { updated: false, status: null, reason: 'reservation_missing_or_expired' };
    }

    const activeAdmins = this.countActiveAdmins();
    const otherReserved = this.countOtherReservedActiveAdmins(userId);
    if (activeAdmins - otherReserved <= 1) {
      if (existing.status === 'reserved') {
        this.reservations.delete(userId);
      }
      return { updated: false, status: null, reason: 'sole_admin_blocked' };
    }

    existing.status = 'deleting_auth';
    return { updated: true, status: 'deleting_auth', reason: 'deleting_auth' };
  }

  release(userId: string): { released: boolean; reason: string } {
    const existing = this.reservations.get(userId);
    if (!existing) return { released: false, reason: 'not_found' };
    if (existing.status === 'deleting_auth') {
      return { released: false, reason: 'in_flight_retained' };
    }
    this.reservations.delete(userId);
    return { released: true, reason: 'released' };
  }

  finalize(userId: string): void {
    this.reservations.delete(userId);
  }

  cascadeDeleteUser(userId: string): { deleted: boolean; alreadyGone: boolean } {
    const existed = this.profiles.delete(userId);
    this.reservations.delete(userId);
    return { deleted: true, alreadyGone: !existed };
  }

  activeAdminCount(): number {
    return this.countActiveAdmins();
  }

  makeDeps(overrides: Partial<AccountDeleteDeps> = {}): AccountDeleteDeps {
    return {
      reserveAdminDeletion: async (uid) => this.reserve(uid),
      markAdminDeletionInFlight: async (uid) => this.markInFlight(uid),
      releaseAdminDeletionReservation: async (uid) => {
        this.release(uid);
      },
      finalizeAdminDeletionReservation: async (uid) => {
        this.finalize(uid);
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

describe('Fix A — Atomic Last-Admin Deletion Protection', () => {
  it('blocks deleting the sole active admin with 409 SOLE_ADMIN_BLOCKED', async () => {
    const store = new AtomicAdminReservationStore([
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

  it('allows deleting 1 of 2 active admins sequentially and blocks the remaining admin', async () => {
    const store = new AtomicAdminReservationStore([
      { id: ADMIN_1, role: 'admin', is_banned: false },
      { id: ADMIN_2, role: 'admin', is_banned: false },
    ]);

    const first = await executeAccountDeletion(
      store.makeDeps(),
      { id: ADMIN_1, email: 'a1@rhyvia.app' },
      { confirmation: 'DELETE' }
    );
    expect(first.ok).toBe(true);
    expect(store.activeAdminCount()).toBe(1);
    expect(store.reservations.size).toBe(0);

    const second = await executeAccountDeletion(
      store.makeDeps(),
      { id: ADMIN_2, email: 'a2@rhyvia.app' },
      { confirmation: 'DELETE' }
    );
    expect(second).toMatchObject({
      ok: false,
      status: 409,
      code: 'SOLE_ADMIN_BLOCKED',
    });
    expect(store.activeAdminCount()).toBe(1);
  });

  it('serializes two concurrent admin deletions so strictly one succeeds and one returns 409 SOLE_ADMIN_BLOCKED', async () => {
    const store = new AtomicAdminReservationStore([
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

    const p1 = executeAccountDeletion(
      slowDeps,
      { id: ADMIN_1, email: 'a1@rhyvia.app' },
      { confirmation: 'DELETE' }
    );
    const p2 = executeAccountDeletion(
      slowDeps,
      { id: ADMIN_2, email: 'a2@rhyvia.app' },
      { confirmation: 'DELETE' }
    );

    // Let both reach reserve/storage barrier before releasing
    await Promise.resolve();
    releaseBarrier();

    const outcomes = await Promise.all([p1, p2]);
    const successes = outcomes.filter((o) => o.ok);
    const blocked = outcomes.filter((o) => !o.ok && o.status === 409 && o.code === 'SOLE_ADMIN_BLOCKED');

    expect(successes).toHaveLength(1);
    expect(blocked).toHaveLength(1);
    expect(store.activeAdminCount()).toBe(1);
    expect(store.reservations.size).toBe(0);
  });

  it('allows up to 2 of 3 concurrent admin deletions and strictly preserves the 3rd active admin', async () => {
    const store = new AtomicAdminReservationStore([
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
    expect(
      outcomes.filter((o) => !o.ok && o.status === 409 && o.code === 'SOLE_ADMIN_BLOCKED')
    ).toHaveLength(1);
    expect(store.activeAdminCount()).toBe(1);
    expect(store.reservations.size).toBe(0);
  });

  it('supports idempotent retry by the same admin without double-counting their own reservation', async () => {
    const store = new AtomicAdminReservationStore([
      { id: ADMIN_1, role: 'admin', is_banned: false },
      { id: ADMIN_2, role: 'admin', is_banned: false },
    ]);

    // Pre-existing reservation held by ADMIN_1 (e.g. crashed mid-request)
    const initial = store.reserve(ADMIN_1);
    expect(initial).toMatchObject({ allowed: true, reserved: true, idempotent: false });

    // Same admin retries -> allowed idempotently and completes cleanly
    const retryOutcome = await executeAccountDeletion(
      store.makeDeps(),
      { id: ADMIN_1, email: 'a1@rhyvia.app' },
      { confirmation: 'DELETE' }
    );
    expect(retryOutcome.ok).toBe(true);
    expect(store.activeAdminCount()).toBe(1);
    expect(store.reservations.size).toBe(0);
  });

  it('releases pre-delete reservation on definitive failures BEFORE deleteAuthUser so another admin can proceed', async () => {
    const store = new AtomicAdminReservationStore([
      { id: ADMIN_1, role: 'admin', is_banned: false },
      { id: ADMIN_2, role: 'admin', is_banned: false },
    ]);

    // 1. Storage failure (502 PARTIAL_STORAGE_CLEANUP)
    const storageFail = await executeAccountDeletion(
      store.makeDeps({
        listUserStoragePaths: async () => {
          throw new Error('STORAGE_LIST_FAILED');
        },
      }),
      { id: ADMIN_1, email: 'a1@rhyvia.app' },
      { confirmation: 'DELETE' }
    );
    expect(storageFail).toMatchObject({ ok: false, status: 502, code: 'PARTIAL_STORAGE_CLEANUP' });
    expect(store.reservations.size).toBe(0);

    // 2. M8 outbox enqueue failure (502)
    const outboxFail = await executeAccountDeletion(
      store.makeDeps({
        enqueueOwnedMediaDeletions: async () => {
          throw new Error('OUTBOX_DB_ERROR');
        },
      }),
      { id: ADMIN_1, email: 'a1@rhyvia.app' },
      { confirmation: 'DELETE' }
    );
    expect(outboxFail).toMatchObject({ ok: false, status: 502, code: 'PARTIAL_STORAGE_CLEANUP' });
    expect(store.reservations.size).toBe(0);

    // 3. clearDanglingMediaReferences failure (502)
    const clearRefsFail = await executeAccountDeletion(
      store.makeDeps({
        clearDanglingMediaReferences: async () => {
          throw new Error('CLEAR_REFS_ERROR');
        },
      }),
      { id: ADMIN_1, email: 'a1@rhyvia.app' },
      { confirmation: 'DELETE' }
    );
    expect(clearRefsFail).toMatchObject({ ok: false, status: 502, code: 'PARTIAL_STORAGE_CLEANUP' });
    expect(store.reservations.size).toBe(0);

    // 4. Push token deletion throws unexpectedly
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

    // 5. Release/finalize transient errors must never mask primary failure or completed deletion
    const maskedCheck = await executeAccountDeletion(
      store.makeDeps({
        listUserStoragePaths: async () => {
          throw new Error('STORAGE_DOWN');
        },
        releaseAdminDeletionReservation: async () => {
          throw new Error('RELEASE_RPC_TRANSIENT');
        },
      }),
      { id: ADMIN_1, email: 'a1@rhyvia.app' },
      { confirmation: 'DELETE' }
    );
    expect(maskedCheck).toMatchObject({ ok: false, status: 502, code: 'PARTIAL_STORAGE_CLEANUP' });
    store.release(ADMIN_1);

    // Because ADMIN_1's reservation was cleanly released, ADMIN_2 can now delete even if finalize throws
    const admin2Success = await executeAccountDeletion(
      store.makeDeps({
        finalizeAdminDeletionReservation: async () => {
          throw new Error('FINALIZE_TRANSIENT');
        },
      }),
      { id: ADMIN_2, email: 'a2@rhyvia.app' },
      { confirmation: 'DELETE' }
    );
    expect(admin2Success.ok).toBe(true);
    expect(store.activeAdminCount()).toBe(1);
  });

  it('retains deleting_auth reservation on ambiguous deleteAuthUser failure so other admins stay blocked until resolved', async () => {
    const store = new AtomicAdminReservationStore([
      { id: ADMIN_1, role: 'admin', is_banned: false },
      { id: ADMIN_2, role: 'admin', is_banned: false },
    ]);
    const releaseSpy = vi.fn(async (uid: string) => {
      store.release(uid);
    });
    const finalizeSpy = vi.fn(async (uid: string) => {
      store.finalize(uid);
    });

    // Ambiguous network timeout during auth.admin.deleteUser
    await expect(
      executeAccountDeletion(
        store.makeDeps({
          releaseAdminDeletionReservation: releaseSpy,
          finalizeAdminDeletionReservation: finalizeSpy,
          deleteAuthUser: async () => {
            throw new Error('AUTH_GATEWAY_TIMEOUT');
          },
        }),
        { id: ADMIN_1, email: 'a1@rhyvia.app' },
        { confirmation: 'DELETE' }
      )
    ).rejects.toThrow('AUTH_GATEWAY_TIMEOUT');

    // Reservation MUST be retained in 'deleting_auth' and NEVER released or finalized
    expect(releaseSpy).not.toHaveBeenCalled();
    expect(finalizeSpy).not.toHaveBeenCalled();
    expect(store.reservations.get(ADMIN_1)?.status).toBe('deleting_auth');

    // Even after TTL passes, 'deleting_auth' does NOT auto-expire -> ADMIN_2 remains blocked!
    store.nowMs += 2 * 60 * 60 * 1000;
    const admin2Blocked = await executeAccountDeletion(
      store.makeDeps(),
      { id: ADMIN_2, email: 'a2@rhyvia.app' },
      { confirmation: 'DELETE' }
    );
    expect(admin2Blocked).toMatchObject({ ok: false, status: 409, code: 'SOLE_ADMIN_BLOCKED' });

    // Same admin (ADMIN_1) retrying idempotently succeeds and finalizes the reservation!
    const admin1Retry = await executeAccountDeletion(
      store.makeDeps({ finalizeAdminDeletionReservation: finalizeSpy }),
      { id: ADMIN_1, email: 'a1@rhyvia.app' },
      { confirmation: 'DELETE' }
    );
    expect(admin1Retry.ok).toBe(true);
    expect(finalizeSpy).toHaveBeenCalledWith(ADMIN_1);
    expect(store.reservations.size).toBe(0);
    expect(store.activeAdminCount()).toBe(1);
  });

  it('aborts fail-closed BEFORE deleteAuthUser if reservation lease expired before markAdminDeletionInFlight', async () => {
    const store = new AtomicAdminReservationStore([
      { id: ADMIN_1, role: 'admin', is_banned: false },
      { id: ADMIN_2, role: 'admin', is_banned: false },
    ]);
    const deleteAuthSpy = vi.fn();

    const outcome = await executeAccountDeletion(
      store.makeDeps({
        listUserStoragePaths: async () => {
          // Simulate slow storage cleanup exceeding lease TTL, after which ADMIN_2 acquires slot
          store.nowMs += 20 * 60 * 1000;
          expect(store.reserve(ADMIN_2).allowed).toBe(true);
          return [];
        },
        deleteAuthUser: deleteAuthSpy,
      }),
      { id: ADMIN_1, email: 'a1@rhyvia.app' },
      { confirmation: 'DELETE' }
    );

    expect(outcome).toMatchObject({ ok: false, status: 409, code: 'SOLE_ADMIN_BLOCKED' });
    expect(deleteAuthSpy).not.toHaveBeenCalled();
    expect(store.reservations.has(ADMIN_2)).toBe(true);
  });

  it('aborts fail-closed if a deleting non-admin or banned admin is promoted/unbanned mid-cleanup', async () => {
    const store = new AtomicAdminReservationStore([
      { id: ADMIN_1, role: 'admin', is_banned: false },
      { id: NORMAL_USER, role: 'user', is_banned: false },
    ]);
    const deleteAuthSpy = vi.fn();

    const outcome = await executeAccountDeletion(
      store.makeDeps({
        listUserStoragePaths: async () => {
          // Mid-cleanup: NORMAL_USER is promoted to active admin and ADMIN_1 is deleted
          store.profiles.set(NORMAL_USER, { id: NORMAL_USER, role: 'admin', is_banned: false });
          store.profiles.delete(ADMIN_1);
          return [];
        },
        deleteAuthUser: deleteAuthSpy,
      }),
      { id: NORMAL_USER, email: 'promoted@rhyvia.app' },
      { confirmation: 'DELETE' }
    );

    expect(outcome).toMatchObject({ ok: false, status: 409, code: 'SOLE_ADMIN_BLOCKED' });
    expect(deleteAuthSpy).not.toHaveBeenCalled();
    expect(store.activeAdminCount()).toBe(1);
  });

  it('allows banned admins and ordinary users to self-delete without consuming admin reservation slots', async () => {
    const store = new AtomicAdminReservationStore([
      { id: ADMIN_1, role: 'admin', is_banned: false },
      { id: BANNED_ADMIN, role: 'admin', is_banned: true },
      { id: NORMAL_USER, role: 'user', is_banned: false },
    ]);
    const markSpy = vi.fn(async (uid: string) => store.markInFlight(uid));
    const releaseSpy = vi.fn();
    const finalizeSpy = vi.fn();

    const bannedOutcome = await executeAccountDeletion(
      store.makeDeps({
        markAdminDeletionInFlight: markSpy,
        releaseAdminDeletionReservation: releaseSpy,
        finalizeAdminDeletionReservation: finalizeSpy,
      }),
      { id: BANNED_ADMIN, email: 'banned@rhyvia.app' },
      { confirmation: 'DELETE' }
    );
    expect(bannedOutcome.ok).toBe(true);

    const userOutcome = await executeAccountDeletion(
      store.makeDeps({
        markAdminDeletionInFlight: markSpy,
        releaseAdminDeletionReservation: releaseSpy,
        finalizeAdminDeletionReservation: finalizeSpy,
      }),
      { id: NORMAL_USER, email: 'player@rhyvia.app' },
      { confirmation: 'DELETE' }
    );
    expect(userOutcome.ok).toBe(true);

    // Unconditional pre-delete check ran without allocating, releasing, or finalizing any admin slot
    expect(markSpy).toHaveBeenCalledTimes(2);
    expect(releaseSpy).not.toHaveBeenCalled();
    expect(finalizeSpy).not.toHaveBeenCalled();
    expect(store.activeAdminCount()).toBe(1);
    expect(store.reservations.size).toBe(0);
  });

  it('wires account-delete Edge Function exclusively to the 4 atomic PostgreSQL reservation RPCs', () => {
    const edgeFnSrc = fs.readFileSync(
      path.resolve(__dirname, '../../supabase/functions/account-delete/index.ts'),
      'utf8'
    );
    expect(edgeFnSrc).toContain("rpc('reserve_admin_account_deletion'");
    expect(edgeFnSrc).toContain("rpc('mark_admin_deletion_in_flight'");
    expect(edgeFnSrc).toContain("rpc('release_admin_account_deletion_reservation'");
    expect(edgeFnSrc).toContain("rpc('finalize_admin_account_deletion_reservation'");
    expect(edgeFnSrc).not.toContain('countOtherActiveAdmins');
  });
});
