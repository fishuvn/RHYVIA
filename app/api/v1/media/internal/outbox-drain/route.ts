import { NextResponse } from 'next/server';
import { MediaProviderError } from '@/lib/media/provider';
import { createConfiguredMediaService } from '@/lib/media/supabase-repository';
import { PRIVATE_MEDIA_CACHE_CONTROL } from '@/lib/media/variants';
import {
  parseOutboxDrainOptions,
  verifyOutboxWorkerRequest,
} from '@/lib/media/worker-auth';
import { verifyOutboxWorkerEnvironment } from '@/lib/security/runtime-env';

export const dynamic = 'force-dynamic';

const NO_STORE_HEADERS = {
  'Cache-Control': PRIVATE_MEDIA_CACHE_CONTROL,
  Vary: 'Authorization, X-Rhyvia-Media-Worker-Secret',
};

export async function GET() {
  return NextResponse.json(
    {
      code: 'METHOD_NOT_ALLOWED',
      error: 'Use authenticated POST for internal outbox drain invocations.',
      retryable: false,
    },
    { status: 405, headers: NO_STORE_HEADERS }
  );
}

/**
 * Authenticated internal worker endpoint for draining durable media_deletion_outbox
 * jobs and sweeping expired unfinalized uploads.
 *
 * Supports bounded batch limits, an execution time budget, FOR UPDATE SKIP LOCKED
 * idempotency/lease safety, optional/enforced HMAC replay protection, and PII-free
 * structured summary logging. Never publicly callable.
 */
export async function POST(request: Request) {
  const startedAt = Date.now();
  let appEnv = 'unknown';
  let requestId = 'unknown';
  let authMode = 'unknown';
  try {
    const auth = verifyOutboxWorkerRequest(request);
    if (!auth.ok) {
      return NextResponse.json(
        { code: auth.code, error: auth.error, retryable: false },
        { status: auth.status, headers: NO_STORE_HEADERS }
      );
    }
    requestId = auth.requestId;
    authMode = auth.authMode;

    const envGuard = verifyOutboxWorkerEnvironment();
    if (!envGuard.ok) {
      return NextResponse.json(
        {
          code: envGuard.code,
          error:
            envGuard.code === 'PRODUCTION_BUCKET_COLLISION'
              ? 'Outbox worker bucket configuration is blocked.'
              : 'Outbox drain worker is disabled in this environment.',
          retryable: false,
        },
        { status: envGuard.status, headers: NO_STORE_HEADERS }
      );
    }
    appEnv = envGuard.appEnv;

    const configured = createConfiguredMediaService();
    if (!configured.ok) {
      return NextResponse.json(
        {
          code: configured.code,
          error:
            configured.code === 'PRODUCTION_BUCKET_COLLISION'
              ? 'Outbox worker bucket configuration is blocked.'
              : 'Outbox worker media service is unconfigured.',
          retryable: false,
        },
        { status: 503, headers: NO_STORE_HEADERS }
      );
    }

    const options = parseOutboxDrainOptions(request);
    const swept = await configured.service.sweepExpiredPendingUploads(options.sweepLimit);
    const elapsedAfterSweep = Date.now() - startedAt;
    const preDrainBudgetExhausted = elapsedAfterSweep >= options.maxDurationMs;

    const drained = preDrainBudgetExhausted
      ? { claimed: 0, completed: 0, retried: 0 }
      : await configured.service.processDeletionOutboxBatch(
          options.drainLimit,
          options.leaseSeconds,
          { maxDurationMs: Math.max(0, options.maxDurationMs - elapsedAfterSweep) }
        );
    const budgetExhausted = preDrainBudgetExhausted || Boolean(drained.budgetExhausted);

    const durationMs = Date.now() - startedAt;

    const completionErrors = drained.completionErrors ?? 0;

    // Structured, PII-free, secret-free operational telemetry
    const telemetry = {
      event: 'media_outbox_drain',
      appEnv,
      requestId,
      authMode,
      durationMs,
      swept: swept.swept,
      claimed: drained.claimed,
      completed: drained.completed,
      retried: drained.retried,
      routingRejected: drained.routingRejected ?? 0,
      completionErrors,
      budgetExhausted,
    };
    console.info(JSON.stringify(telemetry));
    if (completionErrors > 0) {
      console.error(
        JSON.stringify({
          event: 'media_outbox_drain_completion_errors',
          appEnv,
          requestId,
          authMode,
          durationMs,
          completionErrors,
        })
      );
    }

    return NextResponse.json(
      {
        ok: true,
        requestId,
        durationMs,
        budgetExhausted,
        swept: swept.swept,
        ...drained,
      },
      { status: 200, headers: NO_STORE_HEADERS }
    );
  } catch (caught) {
    const durationMs = Date.now() - startedAt;
    if (caught instanceof MediaProviderError) {
      const httpStatus = caught.code === 'AUTH_ERROR' ? 503 : (caught.httpStatus ?? 503);
      const safeErrorMessage =
        caught.code === 'UNCONFIGURED'
          ? 'Outbox worker dependency is unconfigured or awaiting migration.'
          : caught.code === 'AUTH_ERROR'
            ? 'Outbox worker database authorization failed.'
            : caught.code === 'UNKNOWN_BUCKET'
              ? 'Outbox worker bucket scope was rejected.'
              : 'Outbox drain failed due to a storage or database error.';
      console.error(
        JSON.stringify({
          event: 'media_outbox_drain_error',
          appEnv,
          requestId,
          authMode,
          durationMs,
          code: caught.code,
          httpStatus,
          retryable: caught.retryable,
        })
      );
      return NextResponse.json(
        { code: caught.code, error: safeErrorMessage, retryable: caught.retryable },
        { status: httpStatus, headers: NO_STORE_HEADERS }
      );
    }
    console.error(
      JSON.stringify({
        event: 'media_outbox_drain_error',
        appEnv,
        requestId,
        authMode,
        durationMs,
        code: 'INTERNAL_ERROR',
        httpStatus: 500,
        retryable: true,
        errorName: caught instanceof Error ? caught.name : 'UnknownError',
      })
    );
    return NextResponse.json(
      { code: 'INTERNAL_ERROR', error: 'Outbox drain failed unexpectedly.', retryable: true },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
