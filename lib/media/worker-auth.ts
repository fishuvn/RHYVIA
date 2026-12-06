import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

export interface OutboxWorkerAuthResult {
  ok: true;
  authMode: 'worker_secret' | 'worker_hmac' | 'cron_bearer';
  requestId: string;
}

export interface OutboxWorkerAuthFailure {
  ok: false;
  status: number;
  code:
    | 'UNCONFIGURED'
    | 'UNAUTHENTICATED'
    | 'WORKER_TIMESTAMP_EXPIRED'
    | 'WORKER_REPLAY';
  error: string;
}

export interface OutboxDrainOptions {
  sweepLimit: number;
  drainLimit: number;
  leaseSeconds: number;
  maxDurationMs: number;
}

const MIN_SECRET_LENGTH = 16;
const MAX_TIMESTAMP_SKEW_SECONDS = 300;
const MAX_REPLAY_ENTRIES = 2_000;

const seenReplayDigests = new Map<string, number>();

function constantTimeEquals(expected: string, provided: string): boolean {
  const expectedBuf = Buffer.from(expected, 'utf8');
  const providedBuf = Buffer.from(provided, 'utf8');
  if (expectedBuf.length !== providedBuf.length) return false;
  return timingSafeEqual(expectedBuf, providedBuf);
}

function pruneReplayCache(nowMs: number): void {
  for (const [key, expiresAt] of seenReplayDigests.entries()) {
    if (expiresAt <= nowMs) {
      seenReplayDigests.delete(key);
    }
  }
  while (seenReplayDigests.size >= MAX_REPLAY_ENTRIES) {
    const oldest = seenReplayDigests.keys().next().value;
    if (!oldest) break;
    seenReplayDigests.delete(oldest);
  }
}

export function resetWorkerReplayCacheForTests(): void {
  seenReplayDigests.clear();
}

export function computeWorkerHmacSignature(
  secret: string,
  timestampSec: string,
  method: string,
  pathname: string,
  idempotencyKey = ''
): string {
  const payload = `${timestampSec}.${method.toUpperCase()}.${pathname}.${idempotencyKey}`;
  const hex = createHmac('sha256', secret).update(payload, 'utf8').digest('hex');
  return `sha256=${hex}`;
}

function clampInt(
  raw: string | null | undefined,
  fallback: number,
  min: number,
  max: number
): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

export function parseOutboxDrainOptions(request: Request): OutboxDrainOptions {
  let params: URLSearchParams;
  try {
    params = new URL(request.url).searchParams;
  } catch {
    params = new URLSearchParams();
  }

  return {
    sweepLimit: clampInt(params.get('sweepLimit'), 50, 1, 100),
    drainLimit: clampInt(params.get('drainLimit'), 25, 1, 50),
    leaseSeconds: clampInt(params.get('leaseSeconds'), 60, 30, 300),
    maxDurationMs: clampInt(params.get('maxDurationMs'), 20_000, 2_000, 25_000),
  };
}

/**
 * Authenticates internal outbox-drain worker invocations using either:
 * 1. `X-Rhyvia-Media-Worker-Secret` (with optional or required timestamped HMAC-SHA256 replay protection), OR
 * 2. `Authorization: Bearer <CRON_SECRET>` when `CRON_SECRET` is configured.
 *
 * Never logs raw secrets or signatures.
 */
export function verifyOutboxWorkerRequest(
  request: Request,
  env: Record<string, string | undefined> = process.env,
  now: () => number = Date.now
): OutboxWorkerAuthResult | OutboxWorkerAuthFailure {
  const workerSecret = env.RHYVIA_MEDIA_WORKER_SECRET?.trim() ?? '';
  const cronSecret = env.CRON_SECRET?.trim() ?? '';
  const requireHmac = env.RHYVIA_MEDIA_WORKER_REQUIRE_HMAC?.trim().toLowerCase() === 'true';

  const hasWorkerSecret = workerSecret.length >= MIN_SECRET_LENGTH;
  const hasCronSecret = cronSecret.length >= MIN_SECRET_LENGTH;

  if (!hasWorkerSecret && !hasCronSecret) {
    return {
      ok: false,
      status: 503,
      code: 'UNCONFIGURED',
      error: 'Media outbox worker secret is not configured.',
    };
  }

  const requestId =
    request.headers.get('x-rhyvia-worker-idempotency-key')?.trim().slice(0, 128) ||
    crypto.randomUUID();
  const nowMs = now();
  pruneReplayCache(nowMs);

  // Check optional Bearer CRON_SECRET path when HMAC is not strictly mandated
  const authHeader = request.headers.get('authorization')?.trim() ?? '';
  if (hasCronSecret && !requireHmac && authHeader.startsWith('Bearer ')) {
    const bearer = authHeader.slice('Bearer '.length).trim();
    if (constantTimeEquals(cronSecret, bearer)) {
      return { ok: true, authMode: 'cron_bearer', requestId };
    }
  }

  const providedSecret = request.headers.get('x-rhyvia-media-worker-secret')?.trim() ?? '';
  const timestampHeader = request.headers.get('x-rhyvia-worker-timestamp')?.trim() ?? '';
  const signatureHeader = request.headers.get('x-rhyvia-worker-signature')?.trim() ?? '';
  const idempotencyKey = request.headers.get('x-rhyvia-worker-idempotency-key')?.trim() ?? '';
  const hmacSupplied = Boolean(timestampHeader || signatureHeader);

  if (!hasWorkerSecret) {
    return {
      ok: false,
      status: 401,
      code: 'UNAUTHENTICATED',
      error: 'Invalid or missing worker secret.',
    };
  }

  if (requireHmac || hmacSupplied) {
    if (!timestampHeader || !signatureHeader || !/^\d{9,12}$/.test(timestampHeader)) {
      return {
        ok: false,
        status: 401,
        code: 'UNAUTHENTICATED',
        error: 'Missing or malformed worker HMAC signature headers.',
      };
    }

    const tsSec = Number.parseInt(timestampHeader, 10);
    const nowSec = Math.floor(nowMs / 1000);
    if (Math.abs(nowSec - tsSec) > MAX_TIMESTAMP_SKEW_SECONDS) {
      return {
        ok: false,
        status: 401,
        code: 'WORKER_TIMESTAMP_EXPIRED',
        error: 'Worker request timestamp outside allowed replay window.',
      };
    }

    let pathname = '/api/v1/media/internal/outbox-drain';
    try {
      pathname = new URL(request.url).pathname;
    } catch {
      // Keep canonical pathname fallback
    }

    const expectedSig = computeWorkerHmacSignature(
      workerSecret,
      timestampHeader,
      request.method,
      pathname,
      idempotencyKey
    );

    if (!constantTimeEquals(expectedSig, signatureHeader)) {
      return {
        ok: false,
        status: 401,
        code: 'UNAUTHENTICATED',
        error: 'Invalid worker HMAC signature.',
      };
    }

    if (providedSecret && !constantTimeEquals(workerSecret, providedSecret)) {
      return {
        ok: false,
        status: 401,
        code: 'UNAUTHENTICATED',
        error: 'Invalid worker secret.',
      };
    }

    const replayDigest = createHash('sha256')
      .update(`${timestampHeader}:${signatureHeader}:${idempotencyKey}`, 'utf8')
      .digest('hex');
    const existing = seenReplayDigests.get(replayDigest);
    if (existing !== undefined && existing > nowMs) {
      return {
        ok: false,
        status: 409,
        code: 'WORKER_REPLAY',
        error: 'Duplicate signed worker invocation rejected.',
      };
    }

    seenReplayDigests.set(replayDigest, nowMs + MAX_TIMESTAMP_SKEW_SECONDS * 1000);
    return { ok: true, authMode: 'worker_hmac', requestId };
  }

  if (!providedSecret || !constantTimeEquals(workerSecret, providedSecret)) {
    return {
      ok: false,
      status: 401,
      code: 'UNAUTHENTICATED',
      error: 'Invalid or missing worker secret.',
    };
  }

  return { ok: true, authMode: 'worker_secret', requestId };
}
