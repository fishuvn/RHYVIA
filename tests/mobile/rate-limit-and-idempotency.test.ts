import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '../..');

/**
 * Deterministic in-memory model of `consume_rate_limit` + `enforce_write_rate_limit`
 * (202612010001_mobile_readiness.sql) verifying exact interaction between:
 *  - serialized atomic bucket increments under concurrent requests
 *  - idempotent retries with an already-committed `client_request_id` (skip quota burn -> 23505)
 *  - concurrent duplicate submissions with the same `client_request_id` (only 1 commits, rest -> 23505)
 */
class AtomicRateLimitAndIdempotencySimulator {
  private readonly buckets = new Map<string, number>();
  private readonly committedKeys = new Set<string>();
  private lockChain: Promise<void> = Promise.resolve();

  async submit(params: {
    userId: string;
    action: string;
    maxHits: number;
    clientRequestId?: string;
  }): Promise<{ status: 'created' | 'idempotent_conflict' | 'rate_limited'; hits: number }> {
    let release!: () => void;
    const prev = this.lockChain;
    this.lockChain = new Promise<void>((resolve) => {
      release = resolve;
    });
    await prev;

    try {
      const bucketKey = `${params.userId}:${params.action}`;
      const idempKey = params.clientRequestId ? `${params.userId}:${params.action}:${params.clientRequestId}` : null;

      // Mirrors `v_is_duplicate` check in enforce_write_rate_limit() BEFORE consume_rate_limit()
      if (idempKey && this.committedKeys.has(idempKey)) {
        return { status: 'idempotent_conflict', hits: this.buckets.get(bucketKey) ?? 0 };
      }

      const nextHits = (this.buckets.get(bucketKey) ?? 0) + 1;
      this.buckets.set(bucketKey, nextHits);

      if (nextHits > params.maxHits) {
        return { status: 'rate_limited', hits: nextHits };
      }

      if (idempKey) {
        this.committedKeys.add(idempKey);
      }
      return { status: 'created', hits: nextHits };
    } finally {
      release();
    }
  }
}

describe('Rate limiting & idempotency enforcement (CAP-2, CAP-3)', () => {
  const m5 = fs.readFileSync(
    path.join(ROOT, 'supabase/migrations/202612010001_mobile_readiness.sql'),
    'utf8'
  );

  it('covers all 6 direct PostgREST write tables via BEFORE INSERT triggers and all 5 new RPCs via consume_rate_limit', () => {
    const triggeredTables = [
      'forum_threads',
      'forum_posts',
      'content_flags',
      'problem_reports',
      'venue_change_requests',
      'venue_photos',
    ];
    for (const table of triggeredTables) {
      expect(m5, `Missing rate-limit trigger on ${table}`).toMatch(
        new RegExp(`CREATE TRIGGER trg_${table}_rate_limit[\\s\\S]*?BEFORE INSERT ON public\\.${table}`, 'i')
      );
    }

    const expectedLimits: Array<[string, number, number]> = [
      ['create_thread', 60, 3],
      ['create_reply', 60, 10],
      ['submit_flag', 60, 5],
      ['submit_report', 600, 5],
      ['submit_venue_change', 600, 5],
      ['upload_venue_photo', 600, 10],
      ['toggle_vote', 60, 40],
      ['mod_action', 60, 60],
    ];
    for (const [action, windowSec, maxHits] of expectedLimits) {
      expect(m5, `Missing consume_rate_limit(${action}, ${windowSec}, ${maxHits})`).toContain(
        `consume_rate_limit(v_uid, '${action}', ${windowSec}, ${maxHits})`
      );
    }
  });

  it('enforces exact ceiling under 20 concurrent distinct submissions with zero race overshoot', async () => {
    const sim = new AtomicRateLimitAndIdempotencySimulator();
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        sim.submit({
          userId: 'user-1',
          action: 'create_thread',
          maxHits: 3,
          clientRequestId: `req-${i}`,
        })
      )
    );

    const created = results.filter((r) => r.status === 'created');
    const rateLimited = results.filter((r) => r.status === 'rate_limited');
    expect(created).toHaveLength(3);
    expect(rateLimited).toHaveLength(17);
  });

  it('deduplicates concurrent duplicate client_request_id submissions and does not burn quota on retries', async () => {
    const sim = new AtomicRateLimitAndIdempotencySimulator();

    // 5 concurrent retries of the exact same request
    const burst = await Promise.all(
      Array.from({ length: 5 }, () =>
        sim.submit({
          userId: 'user-2',
          action: 'submit_report',
          maxHits: 2,
          clientRequestId: 'same-uuid-1',
        })
      )
    );
    expect(burst.filter((r) => r.status === 'created')).toHaveLength(1);
    expect(burst.filter((r) => r.status === 'idempotent_conflict')).toHaveLength(4);

    // Legitimate second distinct submission must still succeed (quota used is 1 of 2, not 5!)
    const second = await sim.submit({
      userId: 'user-2',
      action: 'submit_report',
      maxHits: 2,
      clientRequestId: 'distinct-uuid-2',
    });
    expect(second.status).toBe('created');
    expect(second.hits).toBe(2);

    // Third distinct submission is rate-limited
    const third = await sim.submit({
      userId: 'user-2',
      action: 'submit_report',
      maxHits: 2,
      clientRequestId: 'distinct-uuid-3',
    });
    expect(third.status).toBe('rate_limited');

    // Retrying the earlier committed UUID still yields clean idempotent conflict
    const lateRetry = await sim.submit({
      userId: 'user-2',
      action: 'submit_report',
      maxHits: 2,
      clientRequestId: 'same-uuid-1',
    });
    expect(lateRetry.status).toBe('idempotent_conflict');
  });
});
