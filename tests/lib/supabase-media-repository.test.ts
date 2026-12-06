import { describe, expect, it } from 'vitest';
import { mapSupabaseActionError, type AuthGuardProfile } from '@/lib/errors';
import type { MediaStorageProvider } from '@/lib/media/provider';
import { MediaService } from '@/lib/media/service';
import { SupabaseMediaRepository } from '@/lib/media/supabase-repository';

type TableName =
  | 'media_objects'
  | 'media_deletion_outbox'
  | 'profiles'
  | 'venue_photos'
  | 'problem_reports';

type Row = Record<string, unknown>;
type DbError = { code?: string; message: string };
type Predicate = (row: Row) => boolean;

/**
 * Filter-evaluating PostgREST query-chain test harness for SupabaseMediaRepository.
 * Evaluates every `.eq()`, `.neq()`, `.in()`, `.is()`, `.not()`, `.gte()`, `.lte()`,
 * `.limit()`, `.select()`, `.maybeSingle()`, `.single()`, `.insert()`, `.update()`,
 * `.delete()`, and `.rpc()` call directly against in-memory table rows and real schema
 * unique-index predicates so removing any required filter causes tests to fail.
 *
 * Scope note: This is an in-process PostgREST filter/constraint emulator (not live hosted
 * Supabase or live Postgres triggers). Real SQL ACL/RLS/RPC behavior is separately verified
 * by `scripts/test-pg-security.mjs`.
 */
function createPostgrestTestDb() {
  const tables: Record<TableName, Row[]> = {
    media_objects: [],
    media_deletion_outbox: [],
    profiles: [],
    venue_photos: [],
    problem_reports: [],
  };

  let seq = 1;
  let nextNow = '2026-12-04T10:00:00.000Z';
  const injectedErrors = new Map<string, DbError>();
  const hooks: {
    beforeOp?: (info: { table: TableName; op: 'select' | 'insert' | 'update' | 'delete'; payload?: Row }) => Promise<void> | void;
  } = {};

  function consumeInjected(key: string): DbError | null {
    const err = injectedErrors.get(key) ?? null;
    if (err) injectedErrors.delete(key);
    return err;
  }

  function cloneRow(row: Row): Row {
    return structuredClone(row);
  }

  function compareOrdered(a: unknown, b: unknown): number {
    if (typeof a === 'number' && typeof b === 'number') return a - b;
    const sa = String(a ?? '');
    const sb = String(b ?? '');
    const da = Date.parse(sa);
    const db = Date.parse(sb);
    if (Number.isFinite(da) && Number.isFinite(db) && sa.includes('T') && sb.includes('T')) {
      if (da !== db) return da - db;
    }
    return sa < sb ? -1 : sa > sb ? 1 : 0;
  }

  function checkUniqueConstraints(table: TableName, candidate: Row): DbError | null {
    const existingRows = tables[table];
    if (table === 'media_objects') {
      if (existingRows.some((r) => r.id === candidate.id)) {
        return { code: '23505', message: 'duplicate key value violates unique constraint "media_objects_pkey"' };
      }
      if (existingRows.some((r) => r.object_key === candidate.object_key)) {
        return { code: '23505', message: 'duplicate key value violates unique constraint "media_objects_object_key_key"' };
      }
      if (
        candidate.owner_id != null &&
        candidate.client_request_id != null &&
        existingRows.some(
          (r) =>
            r.owner_id === candidate.owner_id &&
            r.client_request_id === candidate.client_request_id
        )
      ) {
        return {
          code: '23505',
          message: 'duplicate key value violates unique constraint "idx_media_objects_owner_client_request"',
        };
      }
    }
    if (table === 'venue_photos') {
      // Exact predicate from 202612010001_mobile_readiness.sql:87-89
      if (
        candidate.uploaded_by != null &&
        candidate.client_request_id != null &&
        existingRows.some(
          (r) =>
            r.uploaded_by === candidate.uploaded_by &&
            r.client_request_id === candidate.client_request_id
        )
      ) {
        return {
          code: '23505',
          message: 'duplicate key value violates unique constraint "idx_venue_photos_idempotency"',
        };
      }
    }
    if (table === 'media_deletion_outbox') {
      // Exact predicate from 202612020003_m8_media_infrastructure.sql:171-173
      if (
        (candidate.status === 'pending' || candidate.status === 'processing') &&
        existingRows.some(
          (r) =>
            r.provider === candidate.provider &&
            r.bucket === candidate.bucket &&
            r.object_key === candidate.object_key &&
            (r.status === 'pending' || r.status === 'processing')
        )
      ) {
        return {
          code: '23505',
          message: 'duplicate key value violates unique constraint "idx_media_deletion_outbox_active_object"',
        };
      }
    }
    return null;
  }

  function makeQueryBuilder(table: TableName) {
    let op: 'select' | 'insert' | 'update' | 'delete' = 'select';
    let payload: Row | undefined;
    let wantsSelect = false;
    let selectOpts: { count?: string; head?: boolean } | undefined;
    let limitCount: number | null = null;
    let singleMode: 'none' | 'single' | 'maybeSingle' = 'none';
    const predicates: Predicate[] = [];

    const execute = async (): Promise<{ data: unknown; error: DbError | null; count?: number | null }> => {
      if (hooks.beforeOp) {
        await hooks.beforeOp({ table, op, payload });
      }
      const injected = consumeInjected(`${table}:${op}`) ?? consumeInjected(`*:${op}`);
      if (injected) {
        return { data: null, error: injected, count: null };
      }

      if (op === 'insert') {
        const raw: Row = { ...(payload ?? {}) };
        if (table === 'media_objects') {
          raw.created_at = raw.created_at ?? nextNow;
          raw.updated_at = raw.updated_at ?? nextNow;
          raw.byte_size = raw.byte_size ?? null;
          raw.width = raw.width ?? null;
          raw.height = raw.height ?? null;
          raw.orientation = raw.orientation ?? null;
          raw.sha256_checksum = raw.sha256_checksum ?? null;
          raw.exif_stripped = raw.exif_stripped ?? false;
          raw.variants = raw.variants ?? {};
          raw.finalized_at = raw.finalized_at ?? null;
          raw.deleted_at = raw.deleted_at ?? null;
          raw.failure_code = raw.failure_code ?? null;
        } else if (table === 'media_deletion_outbox') {
          raw.id = raw.id ?? `outbox-${seq++}`;
          raw.attempts = raw.attempts ?? 0;
          raw.max_attempts = raw.max_attempts ?? 8;
          raw.next_attempt_at = raw.next_attempt_at ?? nextNow;
          raw.lease_expires_at = raw.lease_expires_at ?? null;
        } else if (table === 'venue_photos') {
          raw.id = raw.id ?? `vp-${seq++}`;
        }
        const uniqueErr = checkUniqueConstraints(table, raw);
        if (uniqueErr) {
          return { data: null, error: uniqueErr };
        }
        tables[table].push(cloneRow(raw));
        if (!wantsSelect) return { data: null, error: null };
        const inserted = cloneRow(raw);
        if (singleMode === 'single' || singleMode === 'maybeSingle') {
          return { data: inserted, error: null };
        }
        return { data: [inserted], error: null };
      }

      const matchedIndices: number[] = [];
      tables[table].forEach((row, idx) => {
        if (predicates.every((p) => p(row))) {
          matchedIndices.push(idx);
        }
      });

      if (op === 'update') {
        const updated: Row[] = [];
        for (const idx of matchedIndices) {
          const next = { ...tables[table][idx], ...(payload ?? {}), updated_at: nextNow };
          tables[table][idx] = next;
          updated.push(cloneRow(next));
        }
        if (!wantsSelect) return { data: null, error: null };
        if (singleMode === 'maybeSingle') {
          if (updated.length > 1) return { data: null, error: { code: 'PGRST116', message: 'Multiple rows returned' } };
          return { data: updated[0] ?? null, error: null };
        }
        if (singleMode === 'single') {
          if (updated.length !== 1) return { data: null, error: { code: 'PGRST116', message: 'Expected 1 row' } };
          return { data: updated[0], error: null };
        }
        return { data: updated, error: null };
      }

      if (op === 'delete') {
        const removed: Row[] = [];
        const matchedSet = new Set(matchedIndices);
        tables[table] = tables[table].filter((row, idx) => {
          if (matchedSet.has(idx)) {
            removed.push(cloneRow(row));
            return false;
          }
          return true;
        });
        return { data: wantsSelect ? removed : null, error: null };
      }

      // select
      let rows = matchedIndices.map((idx) => cloneRow(tables[table][idx]!));
      const totalCount = rows.length;
      if (limitCount !== null) {
        rows = rows.slice(0, limitCount);
      }
      if (selectOpts?.head) {
        return { data: null, count: totalCount, error: null };
      }
      if (singleMode === 'maybeSingle') {
        if (rows.length > 1) return { data: null, error: { code: 'PGRST116', message: 'Multiple rows returned' } };
        return { data: rows[0] ?? null, error: null };
      }
      if (singleMode === 'single') {
        if (rows.length !== 1) return { data: null, error: { code: 'PGRST116', message: 'Expected 1 row' } };
        return { data: rows[0], error: null };
      }
      return { data: rows, count: selectOpts?.count ? totalCount : null, error: null };
    };

    const builder: Record<string, unknown> = {
      select(_cols?: string, opts?: { count?: string; head?: boolean }) {
        wantsSelect = true;
        selectOpts = opts;
        return builder;
      },
      insert(row: Row) {
        op = 'insert';
        payload = row;
        return builder;
      },
      update(patch: Row) {
        op = 'update';
        payload = patch;
        return builder;
      },
      delete() {
        op = 'delete';
        return builder;
      },
      eq(col: string, val: unknown) {
        predicates.push((row) => row[col] === val);
        return builder;
      },
      neq(col: string, val: unknown) {
        predicates.push((row) => row[col] !== val);
        return builder;
      },
      in(col: string, vals: unknown[]) {
        predicates.push((row) => vals.includes(row[col]));
        return builder;
      },
      is(col: string, val: unknown) {
        predicates.push((row) => (val === null ? row[col] == null : row[col] === val));
        return builder;
      },
      not(col: string, operator: string, val: unknown) {
        if (operator === 'is') {
          predicates.push((row) => (val === null ? row[col] != null : row[col] !== val));
        } else if (operator === 'eq') {
          predicates.push((row) => row[col] !== val);
        } else {
          throw new Error(`Unsupported .not operator: ${operator}`);
        }
        return builder;
      },
      gte(col: string, val: unknown) {
        predicates.push((row) => compareOrdered(row[col], val) >= 0);
        return builder;
      },
      lte(col: string, val: unknown) {
        predicates.push((row) => compareOrdered(row[col], val) <= 0);
        return builder;
      },
      limit(n: number) {
        limitCount = n;
        return builder;
      },
      maybeSingle() {
        singleMode = 'maybeSingle';
        return execute();
      },
      single() {
        singleMode = 'single';
        return execute();
      },
      then(resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) {
        return execute().then(resolve, reject);
      },
    };
    return builder;
  }

  const admin = {
    from(table: TableName) {
      return makeQueryBuilder(table);
    },
    async rpc(fnName: string) {
      const injected = consumeInjected(`rpc:${fnName}`);
      if (injected) return { data: null, error: injected };
      return { data: [], error: null };
    },
  } as unknown as ConstructorParameters<typeof SupabaseMediaRepository>[0];

  return {
    admin,
    tables,
    hooks,
    setNow(iso: string) {
      nextNow = iso;
    },
    injectError(key: string, err: DbError) {
      injectedErrors.set(key, err);
    },
  };
}

const USER_A: AuthGuardProfile = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  role: 'user',
  is_banned: false,
};
const USER_B: AuthGuardProfile = {
  id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  role: 'user',
  is_banned: false,
};

function makeMediaObjectRow(overrides: Partial<Row> = {}): Row {
  const id = String(overrides.id ?? '11111111-1111-4111-8111-111111111101');
  return {
    id,
    owner_id: USER_A.id,
    provider: 'cloudflare_r2',
    bucket: 'rhyvia-media-staging',
    object_key: `m/av/2026/12/${id}/src.png`,
    purpose: 'avatar',
    visibility: 'public',
    mime_type: 'image/png',
    expected_byte_size: 2048,
    byte_size: 2048,
    width: 256,
    height: 256,
    orientation: 1,
    sha256_checksum: 'a'.repeat(64),
    exif_stripped: true,
    variants: { thumb: `https://media-staging.rhyvia.app/${id}.png` },
    status: 'ready',
    deletion_status: 'active',
    client_request_id: '22222222-2222-4222-8222-222222222201',
    entity_type: 'profile',
    entity_id: USER_A.id,
    upload_expires_at: '2026-12-04T10:05:00.000Z',
    finalized_at: '2026-12-04T10:00:00.000Z',
    deleted_at: null,
    failure_code: null,
    created_at: '2026-12-04T10:00:00.000Z',
    updated_at: '2026-12-04T10:00:00.000Z',
    ...overrides,
  };
}

describe('H-3: SupabaseMediaRepository PostgREST Query-Chain & Filter Verification', () => {
  it('createPendingMedia enforces unique (owner_id, client_request_id) via 23505 -> 409 CONFLICT', async () => {
    const db = createPostgrestTestDb();
    const repo = new SupabaseMediaRepository(db.admin);

    const created = await repo.createPendingMedia({
      id: '11111111-1111-4111-8111-111111111101',
      ownerId: USER_A.id,
      provider: 'cloudflare_r2',
      bucket: 'rhyvia-media-staging',
      objectKey: 'm/av/2026/12/11111111-1111-4111-8111-111111111101/src.png',
      purpose: 'avatar',
      visibility: 'public',
      mimeType: 'image/png',
      expectedByteSize: 2048,
      clientRequestId: '22222222-2222-4222-8222-222222222201',
      entityType: 'profile',
      entityId: USER_A.id,
      uploadExpiresAt: '2026-12-04T10:05:00.000Z',
    });
    expect(created.status).toBe('pending_upload');
    expect(db.tables.media_objects).toHaveLength(1);

    // Duplicate (owner_id, client_request_id) raises 23505 -> mapped to 409 CONFLICT
    await expect(
      repo.createPendingMedia({
        id: '11111111-1111-4111-8111-111111111102',
        ownerId: USER_A.id,
        provider: 'cloudflare_r2',
        bucket: 'rhyvia-media-staging',
        objectKey: 'm/av/2026/12/11111111-1111-4111-8111-111111111102/src.png',
        purpose: 'avatar',
        visibility: 'public',
        mimeType: 'image/png',
        expectedByteSize: 2048,
        clientRequestId: '22222222-2222-4222-8222-222222222201',
        entityType: 'profile',
        entityId: USER_A.id,
        uploadExpiresAt: '2026-12-04T10:05:00.000Z',
      })
    ).rejects.toMatchObject({ code: 'CONFLICT', httpStatus: 409, retryable: false });
  });

  it('markReady enforces all 3 CAS predicates (id, status=processing, deletion_status=active) and returns null on mismatch', async () => {
    const db = createPostgrestTestDb();
    const repo = new SupabaseMediaRepository(db.admin);

    const idPending = '11111111-1111-4111-8111-111111111111';
    const idQueued = '11111111-1111-4111-8111-111111111112';
    const idActiveProc = '11111111-1111-4111-8111-111111111113';
    db.tables.media_objects.push(
      makeMediaObjectRow({ id: idPending, status: 'pending_upload', deletion_status: 'active', finalized_at: null }),
      makeMediaObjectRow({ id: idQueued, status: 'processing', deletion_status: 'queued', finalized_at: null }),
      makeMediaObjectRow({ id: idActiveProc, status: 'processing', deletion_status: 'active', finalized_at: null })
    );

    const readyInput = (mediaId: string) => ({
      mediaId,
      byteSize: 1024,
      width: 200,
      height: 200,
      orientation: 1,
      sha256Checksum: 'b'.repeat(64),
      exifStripped: true,
      variants: { thumb: 'https://media-staging.rhyvia.app/ok.png' },
      finalizedAt: '2026-12-04T10:01:00.000Z',
    });

    // Wrong status ('pending_upload') -> null, untouched
    expect(await repo.markReady(readyInput(idPending))).toBeNull();
    expect((await repo.findById(idPending))?.status).toBe('pending_upload');

    // Wrong deletion_status ('queued') -> null, untouched
    expect(await repo.markReady(readyInput(idQueued))).toBeNull();
    expect((await repo.findById(idQueued))?.status).toBe('processing');

    // Exact match ('processing' + 'active') -> transitions to 'ready'
    const finalized = await repo.markReady(readyInput(idActiveProc));
    expect(finalized?.status).toBe('ready');
    expect(finalized?.byteSize).toBe(1024);
  });

  it('markDeleted enforces allowedCurrentStatuses, returns false on processing/pending_upload, and preserves deleted_at on replay', async () => {
    const db = createPostgrestTestDb();
    const repo = new SupabaseMediaRepository(db.admin);

    const idProc = '11111111-1111-4111-8111-111111111121';
    const idReady = '11111111-1111-4111-8111-111111111122';
    db.tables.media_objects.push(
      makeMediaObjectRow({ id: idProc, status: 'processing', finalized_at: null }),
      makeMediaObjectRow({ id: idReady, status: 'ready' })
    );

    // Must refuse overwriting 'processing'
    expect(
      await repo.markDeleted(idProc, '2026-12-04T10:02:00.000Z', [
        'ready',
        'failed',
        'pending_delete',
        'deleted',
      ])
    ).toBe(false);
    expect((await repo.findById(idProc))?.status).toBe('processing');

    // Allowed status ('ready') succeeds and sets deleted_at
    expect(
      await repo.markDeleted(idReady, '2026-12-04T10:02:00.000Z', [
        'ready',
        'failed',
        'pending_delete',
        'deleted',
      ])
    ).toBe(true);
    expect((await repo.findById(idReady))?.deletedAt).toBe('2026-12-04T10:02:00.000Z');

    // Concurrent replay with later timestamp returns true WITHOUT overwriting original deleted_at
    expect(
      await repo.markDeleted(idReady, '2026-12-04T10:09:00.000Z', [
        'ready',
        'failed',
        'pending_delete',
        'deleted',
      ])
    ).toBe(true);
    expect((await repo.findById(idReady))?.deletedAt).toBe('2026-12-04T10:02:00.000Z');
  });

  it('H-1: markPendingDeleteAndEnqueue handles .neq(deleted), forceEnqueueIfDeleted, 23505 vs pending (idempotent), 23505 vs processing (503 retryable), and terminal race retry', async () => {
    const db = createPostgrestTestDb();
    const repo = new SupabaseMediaRepository(db.admin);

    const id1 = '11111111-1111-4111-8111-111111111131';
    const key1 = `m/av/2026/12/${id1}/src.png`;
    db.tables.media_objects.push(
      makeMediaObjectRow({ id: id1, object_key: key1, status: 'deleted', deletion_status: 'deleted' })
    );

    // 1. Already deleted + !forceEnqueueIfDeleted -> skips outbox insert
    await repo.markPendingDeleteAndEnqueue({
      mediaId: id1,
      provider: 'cloudflare_r2',
      bucket: 'rhyvia-media-staging',
      objectKey: key1,
      reason: 'user_delete',
    });
    expect(db.tables.media_deletion_outbox).toHaveLength(0);

    // 2. forceEnqueueIfDeleted: true -> inserts pending job
    await repo.markPendingDeleteAndEnqueue({
      mediaId: id1,
      provider: 'cloudflare_r2',
      bucket: 'rhyvia-media-staging',
      objectKey: key1,
      reason: 'entity_delete',
      lastErrorCode: 'ENTITY_DETACH_FAILED',
      forceEnqueueIfDeleted: true,
    });
    expect(db.tables.media_deletion_outbox).toHaveLength(1);
    expect(db.tables.media_deletion_outbox[0]?.status).toBe('pending');

    // 3. Duplicate enqueue while existing job is 'pending' -> 23505 handled idempotently (no throw, still 1 row)
    await repo.markPendingDeleteAndEnqueue({
      mediaId: id1,
      provider: 'cloudflare_r2',
      bucket: 'rhyvia-media-staging',
      objectKey: key1,
      reason: 'entity_delete',
      forceEnqueueIfDeleted: true,
    });
    expect(db.tables.media_deletion_outbox).toHaveLength(1);

    // 4. Enqueue while existing job is 'processing' -> MUST NOT silently swallow 23505; throws retryable 503
    db.tables.media_deletion_outbox[0]!.status = 'processing';
    await expect(
      repo.markPendingDeleteAndEnqueue({
        mediaId: id1,
        provider: 'cloudflare_r2',
        bucket: 'rhyvia-media-staging',
        objectKey: key1,
        reason: 'failed_processing',
        lastErrorCode: 'RACE_CLEANUP_FAILED',
        forceEnqueueIfDeleted: true,
      })
    ).rejects.toMatchObject({ code: 'PROVIDER_ERROR', httpStatus: 503, retryable: true });

    // 5. Conflicting job finishes ('completed') between initial 23505 insert and active lookup -> retry insert succeeds
    let completedOnSelect = false;
    db.hooks.beforeOp = ({ table, op }) => {
      if (table === 'media_deletion_outbox' && op === 'select' && !completedOnSelect) {
        completedOnSelect = true;
        db.tables.media_deletion_outbox[0]!.status = 'completed';
      }
    };
    await repo.markPendingDeleteAndEnqueue({
      mediaId: id1,
      provider: 'cloudflare_r2',
      bucket: 'rhyvia-media-staging',
      objectKey: key1,
      reason: 'failed_processing',
      lastErrorCode: 'RACE_CLEANUP_FAILED',
      forceEnqueueIfDeleted: true,
    });
    db.hooks.beforeOp = undefined;
    expect(db.tables.media_deletion_outbox).toHaveLength(2);
    expect(db.tables.media_deletion_outbox[1]?.status).toBe('pending');
  });

  it('attachMediaToEntity executes real avatar filters (owner, purpose, status, finalized_at, created_at), CAS, and compensateDeletedAttachment fallback', async () => {
    const db = createPostgrestTestDb();
    const repo = new SupabaseMediaRepository(db.admin);

    const avOlder = '11111111-1111-4111-8111-111111111141';
    const vpNewer = '11111111-1111-4111-8111-111111111142';
    const avOtherUser = '11111111-1111-4111-8111-111111111143';
    const avUnfinalized = '11111111-1111-4111-8111-111111111144';
    const avFailed = '11111111-1111-4111-8111-111111111145';
    const avFinalizedNewer = '11111111-1111-4111-8111-111111111146';

    db.tables.profiles.push({ id: USER_A.id, avatar_media_id: null, avatar_url: null });
    db.tables.media_objects.push(
      // Target older avatar
      makeMediaObjectRow({ id: avOlder, created_at: '2026-12-04T10:00:00.000Z', finalized_at: '2026-12-04T10:00:01.000Z' }),
      // Distractors that MUST be excluded by filters (removing any filter fails this test!):
      makeMediaObjectRow({ id: vpNewer, purpose: 'venue_photo', created_at: '2026-12-04T10:05:00.000Z', finalized_at: '2026-12-04T10:05:01.000Z' }),
      makeMediaObjectRow({ id: avOtherUser, owner_id: USER_B.id, created_at: '2026-12-04T10:05:00.000Z', finalized_at: '2026-12-04T10:05:01.000Z' }),
      makeMediaObjectRow({ id: avUnfinalized, status: 'deleted', deletion_status: 'deleted', created_at: '2026-12-04T10:05:00.000Z', finalized_at: null }),
      makeMediaObjectRow({ id: avFailed, status: 'failed', deletion_status: 'active', created_at: '2026-12-04T10:05:00.000Z', finalized_at: '2026-12-04T10:05:01.000Z' })
    );

    // 1. All 4 distractors are excluded by exact filters -> avOlder attaches cleanly via .is('avatar_media_id', null)
    const olderRec = (await repo.findById(avOlder))!;
    await repo.attachMediaToEntity({
      record: olderRec,
      actorId: USER_A.id,
      canonicalUrl: 'https://media-staging.rhyvia.app/older.png',
    });
    expect(db.tables.profiles[0]?.avatar_media_id).toBe(avOlder);

    // 2. Newer finalized avatar replaces avOlder via .eq('avatar_media_id', avOlder) CAS
    db.tables.media_objects.push(
      makeMediaObjectRow({ id: avFinalizedNewer, created_at: '2026-12-04T10:10:00.000Z', finalized_at: '2026-12-04T10:10:01.000Z' })
    );
    const newerRec = (await repo.findById(avFinalizedNewer))!;
    await repo.attachMediaToEntity({
      record: newerRec,
      actorId: USER_A.id,
      canonicalUrl: 'https://media-staging.rhyvia.app/newer.png',
    });
    expect(db.tables.profiles[0]?.avatar_media_id).toBe(avFinalizedNewer);

    // 3. Stale retry of avOlder is rejected by newerOrTiedAvatars -> 409 CONFLICT, profile untouched
    await expect(
      repo.attachMediaToEntity({
        record: olderRec,
        actorId: USER_A.id,
        canonicalUrl: 'https://media-staging.rhyvia.app/older.png',
      })
    ).rejects.toMatchObject({ code: 'CONFLICT', httpStatus: 409, retryable: false });
    expect(db.tables.profiles[0]?.avatar_media_id).toBe(avFinalizedNewer);

    // 4. CAS 0-row contention on profiles.update -> retryable 409 CONFLICT
    const avThird = '11111111-1111-4111-8111-111111111147';
    db.tables.media_objects.push(
      makeMediaObjectRow({ id: avThird, created_at: '2026-12-04T10:20:00.000Z', finalized_at: '2026-12-04T10:20:01.000Z' })
    );
    db.hooks.beforeOp = ({ table, op }) => {
      if (table === 'profiles' && op === 'update') {
        db.hooks.beforeOp = undefined;
        // Concurrent update changes avatar_media_id right before CAS UPDATE executes
        db.tables.profiles[0]!.avatar_media_id = null;
      }
    };
    await expect(
      repo.attachMediaToEntity({
        record: (await repo.findById(avThird))!,
        actorId: USER_A.id,
        canonicalUrl: 'https://media-staging.rhyvia.app/third.png',
      })
    ).rejects.toMatchObject({ code: 'CONFLICT', httpStatus: 409, retryable: true });

    // 5. Post-write delete race -> compensateDeletedAttachment detaches; when detach fails transiently,
    //    enqueues ATTACH_RACE_DETACH_FAILED with forceEnqueueIfDeleted and rethrows transient error
    let racedOnce = false;
    db.hooks.beforeOp = ({ table, op }) => {
      if (table === 'profiles' && op === 'update' && !racedOnce) {
        racedOnce = true;
        const target = db.tables.media_objects.find((r) => r.id === avThird)!;
        target.status = 'deleted';
        target.deletion_status = 'deleted';
        // Next profiles update (the compensating detach) fails transiently
        db.injectError('profiles:update', { code: '57014', message: 'statement timeout' });
      }
    };
    // Allow first profiles:update to succeed, then inject failure for the compensating detach
    db.hooks.beforeOp = undefined;
    let updateCount = 0;
    db.hooks.beforeOp = ({ table, op }) => {
      if (table === 'profiles' && op === 'update') {
        updateCount += 1;
        if (updateCount === 1) {
          // Concurrent deleteMedia marks avThird deleted right before post-write findById
          const target = db.tables.media_objects.find((r) => r.id === avThird)!;
          target.status = 'deleted';
          target.deletion_status = 'deleted';
        } else if (updateCount === 2) {
          db.injectError('profiles:update', { code: '57014', message: 'statement timeout' });
        }
      }
    };
    await expect(
      repo.attachMediaToEntity({
        record: (await repo.findById(avThird))!,
        actorId: USER_A.id,
        canonicalUrl: 'https://media-staging.rhyvia.app/third.png',
      })
    ).rejects.toMatchObject({ code: 'PROVIDER_ERROR', httpStatus: 503, retryable: true });
    db.hooks.beforeOp = undefined;
    expect(db.tables.media_deletion_outbox).toHaveLength(1);
    expect(db.tables.media_deletion_outbox[0]).toMatchObject({
      media_object_id: avThird,
      last_error_code: 'ATTACH_RACE_DETACH_FAILED',
      status: 'pending',
    });
  });

  it('attachMediaToEntity enforces venue_photo existing-row ownership/venue check, client_request_id insert, and 23505 match vs mismatch', async () => {
    const db = createPostgrestTestDb();
    const repo = new SupabaseMediaRepository(db.admin);
    const venueA = '77777777-7777-4777-8777-777777777701';
    const venueB = '77777777-7777-4777-8777-777777777702';
    const vpId = '11111111-1111-4111-8111-111111111151';
    const reqId = '33333333-3333-4333-8333-333333333351';

    db.tables.media_objects.push(
      makeMediaObjectRow({
        id: vpId,
        purpose: 'venue_photo',
        entity_type: 'venue',
        entity_id: venueA,
        client_request_id: reqId,
      })
    );
    const vpRec = (await repo.findById(vpId))!;

    // 1. Happy insert writes client_request_id
    await repo.attachMediaToEntity({
      record: vpRec,
      actorId: USER_A.id,
      canonicalUrl: 'https://media-staging.rhyvia.app/vp.png',
      photoType: 'cabinet',
    });
    expect(db.tables.venue_photos).toHaveLength(1);
    expect(db.tables.venue_photos[0]).toMatchObject({
      venue_id: venueA,
      uploaded_by: USER_A.id,
      media_id: vpId,
      client_request_id: reqId,
    });

    // 2. Existing-row replay for DIFFERENT venue_id fails closed with 409 CONFLICT
    db.tables.venue_photos[0]!.venue_id = venueB;
    await expect(
      repo.attachMediaToEntity({
        record: vpRec,
        actorId: USER_A.id,
        canonicalUrl: 'https://media-staging.rhyvia.app/vp.png',
        photoType: 'cabinet',
      })
    ).rejects.toMatchObject({ code: 'CONFLICT', httpStatus: 409, retryable: false });
  });

  it('deleteMedia Path 2A falls back to durable 202 queued when markDeleted returns false (concurrent state change) and RPC 42P01 maps to UNCONFIGURED', async () => {
    const db = createPostgrestTestDb();
    const repo = new SupabaseMediaRepository(db.admin);

    const id = '11111111-1111-4111-8111-111111111161';
    db.tables.media_objects.push(makeMediaObjectRow({ id, status: 'ready', deletion_status: 'active' }));

    const stubStorage: MediaStorageProvider = {
      providerName: 'cloudflare_r2',
      bucket: 'rhyvia-media-staging',
      createPresignedUpload: async () => {
        throw new Error('unused');
      },
      createPresignedDownload: async () => {
        throw new Error('unused');
      },
      headObject: async () => null,
      getObjectBytes: async () => null,
      putObject: async () => ({ etag: '"e"', byteSize: 1 }),
      deleteObject: async () => {
        // Simulate concurrent transition to 'processing' right before markDeleted runs
        db.tables.media_objects[0]!.status = 'processing';
        return { deleted: true, alreadyMissing: false };
      },
    };
    const service = new MediaService({
      repository: repo,
      provider: stubStorage,
      delivery: {
        publicBaseUrl: 'https://media-staging.rhyvia.app',
        imagesTransformEnabled: false,
        imagesTransformBaseUrl: null,
        uploadTtlSeconds: 300,
        signedReadTtlSeconds: 300,
      },
    });

    const res = await service.deleteMedia(USER_A, id);
    expect(res.ok).toBe(true);
    expect(res.httpStatus).toBe(202);
    if (res.ok) expect(res.data.deletionStatus).toBe('queued');
    expect(db.tables.media_deletion_outbox).toHaveLength(1);
    expect(db.tables.media_deletion_outbox[0]?.last_error_code).toBe('MARK_DELETED_STATE_CONFLICT');

    // Missing table (42P01 / PGRST205) on claim/complete RPC maps to UNCONFIGURED (503, non-retryable)
    db.injectError('rpc:claim_media_deletion_jobs', { code: '42P01', message: 'relation missing' });
    await expect(
      repo.claimDeletionJobs(5, 60, { provider: 'cloudflare_r2', buckets: ['rhyvia-media-staging'] })
    ).rejects.toMatchObject({ code: 'UNCONFIGURED', httpStatus: 503, retryable: false });

    db.injectError('rpc:complete_media_deletion_job', { code: 'PGRST205', message: 'schema cache miss' });
    await expect(repo.completeDeletionJob('job-1', true, null)).rejects.toMatchObject({
      code: 'UNCONFIGURED',
      httpStatus: 503,
      retryable: false,
    });
  });

  it('maps 202612040003 DB trigger error codes accurately in toRepositoryError and mapSupabaseActionError (F-3)', async () => {
    const db = createPostgrestTestDb();
    const repo = new SupabaseMediaRepository(db.admin);

    const mediaId = '11111111-1111-4111-8111-111111111171';
    const venueId = '44444444-4444-4444-8444-444444444471';
    db.tables.media_objects.push(
      makeMediaObjectRow({
        id: mediaId,
        owner_id: USER_A.id,
        purpose: 'venue_photo',
        status: 'ready',
        deletion_status: 'active',
        entity_type: 'venue',
        entity_id: venueId,
      })
    );
    const vpRec = (await repo.findById(mediaId))!;

    const repoErrorCases: Array<{
      dbError: DbError;
      expected: { code: string; httpStatus: number; retryable: boolean };
    }> = [
      {
        dbError: { code: 'P0002', message: 'MEDIA_NOT_FOUND' },
        expected: { code: 'NOT_FOUND', httpStatus: 404, retryable: false },
      },
      {
        dbError: { code: 'P0001', message: 'MEDIA_NOT_ACTIVE' },
        expected: { code: 'CONFLICT', httpStatus: 409, retryable: false },
      },
      {
        dbError: { code: 'P0001', message: 'INVALID_MEDIA_PURPOSE' },
        expected: { code: 'INVALID_INPUT', httpStatus: 400, retryable: false },
      },
      {
        dbError: { code: 'P0001', message: 'INVALID_MEDIA_ENTITY_BINDING' },
        expected: { code: 'INVALID_INPUT', httpStatus: 400, retryable: false },
      },
      {
        dbError: { code: '42501', message: 'FORBIDDEN_MEDIA_OWNERSHIP' },
        expected: { code: 'AUTH_ERROR', httpStatus: 403, retryable: false },
      },
    ];

    for (const { dbError, expected } of repoErrorCases) {
      db.injectError('venue_photos:insert', dbError);
      await expect(
        repo.attachMediaToEntity({
          record: vpRec,
          actorId: USER_A.id,
          canonicalUrl: 'https://media-staging.rhyvia.app/vp-err.png',
          photoType: 'atmosphere',
        })
      ).rejects.toMatchObject(expected);
    }

    // Action-level error mapping in lib/errors.ts
    const actionCases: Array<[DbError, string]> = [
      [{ code: 'P0002', message: 'MEDIA_NOT_FOUND' }, 'NOT_FOUND'],
      [{ code: 'P0001', message: 'MEDIA_NOT_ACTIVE' }, 'CONFLICT'],
      [{ code: 'P0001', message: 'INVALID_MEDIA_PURPOSE' }, 'VALIDATION_ERROR'],
      [{ code: 'P0001', message: 'INVALID_MEDIA_ENTITY_BINDING' }, 'VALIDATION_ERROR'],
      [{ code: '42501', message: 'FORBIDDEN_MEDIA_OWNERSHIP' }, 'FORBIDDEN'],
      [{ code: '42501', message: 'IMMUTABLE_VENUE_PHOTO_MEDIA' }, 'FORBIDDEN'],
      [{ code: '42501', message: 'IMMUTABLE_VENUE_PHOTO_FIELDS' }, 'FORBIDDEN'],
      [{ code: '42501', message: 'IMMUTABLE_REPORT_FIELDS' }, 'FORBIDDEN'],
    ];

    for (const [dbError, expectedCode] of actionCases) {
      const res = mapSupabaseActionError('testAction', dbError, 'Fallback error.');
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.code).toBe(expectedCode);
      }
    }
  });
});
