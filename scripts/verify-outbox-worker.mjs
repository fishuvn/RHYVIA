#!/usr/bin/env node
/**
 * Local-only verification helper for POST /api/v1/media/internal/outbox-drain HMAC signing.
 *
 * Strictly refuses non-loopback targets so it can NEVER be used accidentally against
 * live staging or production deployments.
 *
 * Usage:
 *   node scripts/verify-outbox-worker.mjs --dry-run
 *   RHYVIA_MEDIA_WORKER_SECRET=... node scripts/verify-outbox-worker.mjs --url http://127.0.0.1:3000/api/v1/media/internal/outbox-drain
 */

import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const EXPECTED_OUTBOX_PATHNAME = '/api/v1/media/internal/outbox-drain';

export function isAllowedLoopbackTarget(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }
    if (parsed.username || parsed.password) {
      return false;
    }
    if (parsed.pathname !== EXPECTED_OUTBOX_PATHNAME) {
      return false;
    }
    return LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function computeCanonicalWorkerHmac(secret, timestampSec, method, pathname, idempotencyKey) {
  const canonical = `${timestampSec}.${method.toUpperCase()}.${pathname}.${idempotencyKey}`;
  return `sha256=${crypto.createHmac('sha256', secret).update(canonical).digest('hex')}`;
}

export function buildSignedOutboxHeaders({
  secret,
  pathname = '/api/v1/media/internal/outbox-drain',
  method = 'POST',
  timestampSec = String(Math.floor(Date.now() / 1000)),
  idempotencyKey = `local-verify-${crypto.randomUUID()}`,
}) {
  if (!secret || secret.length < 16) {
    throw new Error('Worker secret must be at least 16 characters.');
  }
  const signature = computeCanonicalWorkerHmac(
    secret,
    timestampSec,
    method,
    pathname,
    idempotencyKey
  );
  return {
    'X-Rhyvia-Worker-Timestamp': timestampSec,
    'X-Rhyvia-Worker-Idempotency-Key': idempotencyKey,
    'X-Rhyvia-Worker-Signature': signature,
  };
}

function parseCliArgs(argv) {
  const out = {
    dryRun: false,
    url: 'http://127.0.0.1:3000/api/v1/media/internal/outbox-drain?sweepLimit=10&drainLimit=5&leaseSeconds=60&maxDurationMs=10000',
  };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--dry-run') {
      out.dryRun = true;
    } else if (argv[i] === '--url' && argv[i + 1]) {
      out.url = argv[i + 1];
      i += 1;
    }
  }
  return out;
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  if (!isAllowedLoopbackTarget(args.url)) {
    console.error(
      `[verify-outbox-worker] REFUSED: target URL must use a loopback host (127.0.0.1 / localhost / ::1), got: ${args.url}`
    );
    process.exit(2);
  }

  const parsedUrl = new URL(args.url);
  const secret = process.env.RHYVIA_MEDIA_WORKER_SECRET || (args.dryRun ? 'dry-run-placeholder-secret-value' : '');
  if (!secret || secret.length < 16) {
    console.error('[verify-outbox-worker] Set RHYVIA_MEDIA_WORKER_SECRET (>= 16 chars) or pass --dry-run.');
    process.exit(2);
  }

  const headers = buildSignedOutboxHeaders({
    secret,
    pathname: parsedUrl.pathname,
    method: 'POST',
  });

  if (args.dryRun) {
    console.log(
      JSON.stringify(
        {
          mode: 'dry-run',
          method: 'POST',
          url: parsedUrl.toString(),
          headers: {
            'X-Rhyvia-Worker-Timestamp': headers['X-Rhyvia-Worker-Timestamp'],
            'X-Rhyvia-Worker-Idempotency-Key': headers['X-Rhyvia-Worker-Idempotency-Key'],
            'X-Rhyvia-Worker-Signature': `${headers['X-Rhyvia-Worker-Signature'].slice(0, 12)}...[redacted]`,
          },
        },
        null,
        2
      )
    );
    return;
  }

  const getRes = await fetch(parsedUrl, { method: 'GET', redirect: 'error' });
  if (getRes.status !== 405) {
    throw new Error(`Expected GET -> 405 Method Not Allowed, got ${getRes.status}`);
  }

  const firstPost = await fetch(parsedUrl, { method: 'POST', headers, redirect: 'error' });
  const firstBody = await firstPost.json().catch(() => null);
  console.log('[verify-outbox-worker] First signed POST:', firstPost.status, firstBody);

  const replayPost = await fetch(parsedUrl, { method: 'POST', headers, redirect: 'error' });
  if (replayPost.status !== 409) {
    throw new Error(`Expected immediate HMAC replay -> 409 WORKER_REPLAY, got ${replayPost.status}`);
  }
  console.log('[verify-outbox-worker] PASS: GET->405, signed POST checked, replay->409.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error('[verify-outbox-worker] FAILED:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
