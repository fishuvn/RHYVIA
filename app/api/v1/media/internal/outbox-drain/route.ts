import { timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import { createConfiguredMediaService } from '@/lib/media/supabase-repository';
import { PRIVATE_MEDIA_CACHE_CONTROL } from '@/lib/media/variants';

export const dynamic = 'force-dynamic';

function isAuthorizedWorkerRequest(request: Request): { ok: true } | { ok: false; status: number; code: string; error: string } {
  const configuredSecret = process.env.RHYVIA_MEDIA_WORKER_SECRET?.trim() ?? '';
  if (configuredSecret.length < 16) {
    return {
      ok: false,
      status: 503,
      code: 'UNCONFIGURED',
      error: 'Media outbox worker secret is not configured.',
    };
  }

  const provided = request.headers.get('x-rhyvia-media-worker-secret')?.trim() ?? '';
  const expectedBuf = Buffer.from(configuredSecret, 'utf8');
  const providedBuf = Buffer.from(provided, 'utf8');
  if (providedBuf.length !== expectedBuf.length || !timingSafeEqual(providedBuf, expectedBuf)) {
    return {
      ok: false,
      status: 401,
      code: 'UNAUTHENTICATED',
      error: 'Invalid or missing worker secret.',
    };
  }

  return { ok: true };
}

/**
 * Authenticated internal worker endpoint for draining durable media_deletion_outbox
 * jobs and sweeping expired unfinalized uploads. Never publicly callable without
 * RHYVIA_MEDIA_WORKER_SECRET.
 */
export async function POST(request: Request) {
  const auth = isAuthorizedWorkerRequest(request);
  if (!auth.ok) {
    return NextResponse.json(
      { code: auth.code, error: auth.error, retryable: false },
      { status: auth.status, headers: { 'Cache-Control': PRIVATE_MEDIA_CACHE_CONTROL } }
    );
  }

  const configured = createConfiguredMediaService();
  if (!configured.ok) {
    return NextResponse.json(
      { code: 'UNCONFIGURED', error: configured.message, retryable: false },
      { status: 503, headers: { 'Cache-Control': PRIVATE_MEDIA_CACHE_CONTROL } }
    );
  }

  const swept = await configured.service.sweepExpiredPendingUploads(50);
  const drained = await configured.service.processDeletionOutboxBatch(25, 60);

  return NextResponse.json(
    { ok: true, swept: swept.swept, ...drained },
    { status: 200, headers: { 'Cache-Control': PRIVATE_MEDIA_CACHE_CONTROL } }
  );
}
