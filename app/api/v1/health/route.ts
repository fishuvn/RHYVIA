import { NextResponse } from 'next/server';
import { isSupabaseConfigured } from '@/lib/env';
import { createPublicSupabaseClient } from '@/lib/supabase/public';
import { parseMaintenanceRow } from '@/lib/maintenance/status';
import { PRIVATE_NO_STORE_CACHE_CONTROL } from '@/lib/security/cache';
import { checkVenueRateLimit } from '@/lib/venues/rate-limit';
import {
  extractSafeErrorCode,
  logOpsEvent,
  REQUEST_ID_HEADER,
  resolveRequestId,
} from '@/lib/ops/observability';

export const dynamic = 'force-dynamic';

const DB_PROBE_TIMEOUT_MS = 3000;

export interface HealthCheckResponse {
  ok: boolean;
  status: 'healthy' | 'degraded' | 'unhealthy';
  timestamp: string;
  requestId: string;
  runtimeEnv: string;
  checks: {
    database: {
      status: 'ok' | 'unconfigured' | 'error';
      latencyMs: number;
    };
    maintenance: {
      active: boolean;
    };
    capabilities: {
      mediaPipelineConfigured: boolean;
      turnstileConfigured: boolean;
      workerHmacConfigured: boolean;
    };
  };
}

function resolveSafeRuntimeEnv(env: Record<string, string | undefined> = process.env): string {
  const candidate = (env.RHYVIA_APP_ENV || env.VERCEL_ENV || env.NODE_ENV || 'unknown')
    .trim()
    .toLowerCase();
  if (/^[a-z0-9_-]{1,32}$/.test(candidate)) {
    return candidate;
  }
  return 'unknown';
}

function detectCapabilities(env: Record<string, string | undefined> = process.env) {
  const r2Public = (env.CLOUDFLARE_R2_BUCKET ?? '').trim();
  const r2Private = (env.CLOUDFLARE_R2_PRIVATE_BUCKET ?? '').trim();
  const mediaPipelineConfigured = Boolean(
    (env.CLOUDFLARE_R2_ACCOUNT_ID ?? '').trim() &&
      r2Public &&
      r2Private &&
      r2Public !== r2Private &&
      (env.CLOUDFLARE_R2_ACCESS_KEY_ID ?? '').trim() &&
      (env.CLOUDFLARE_R2_SECRET_ACCESS_KEY ?? '').trim() &&
      (env.SUPABASE_SERVICE_ROLE_KEY ?? '').trim()
  );
  const turnstileConfigured = Boolean(
    (env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? '').trim() &&
      (env.CLOUDFLARE_TURNSTILE_SECRET_KEY ?? '').trim()
  );
  const workerHmacConfigured = (env.RHYVIA_MEDIA_WORKER_SECRET ?? '').trim().length >= 16;

  return {
    mediaPipelineConfigured,
    turnstileConfigured,
    workerHmacConfigured,
  };
}

function buildHealthHeaders(requestId: string, extra?: Record<string, string>) {
  return {
    'Cache-Control': PRIVATE_NO_STORE_CACHE_CONTROL,
    [REQUEST_ID_HEADER]: requestId,
    ...extra,
  };
}

async function probeDatabaseWithTimeout(): Promise<
  | { ok: true; latencyMs: number; maintenanceActive: boolean }
  | { ok: false; latencyMs: number; errorCode: string }
> {
  const startedAt = Date.now();
  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
  const controller = new AbortController();
  try {
    // Strictly cookie-less anonymous client so untrusted/expired caller cookies can never
    // trigger PostgREST 401/PGRST301 or spoof health_check_database_failed alerts.
    const supabase = createPublicSupabaseClient();
    if (!supabase) {
      return {
        ok: false,
        latencyMs: Date.now() - startedAt,
        errorCode: 'SUPABASE_CLIENT_UNAVAILABLE',
      };
    }

    const baseQuery = supabase
      .from('app_config')
      .select('maintenance_active, maintenance_message')
      .eq('id', 1);
    const abortableQuery =
      typeof (baseQuery as { abortSignal?: unknown }).abortSignal === 'function'
        ? (baseQuery as unknown as { abortSignal: (s: AbortSignal) => typeof baseQuery }).abortSignal(
            controller.signal
          )
        : baseQuery;
    const queryPromise = abortableQuery.maybeSingle<{
      maintenance_active?: boolean | null;
      maintenance_message?: string | null;
    }>();

    const timeoutPromise = new Promise<never>((_, reject) => {
      timeoutHandle = setTimeout(() => {
        controller.abort();
        const err = new Error('Database probe timed out');
        err.name = 'DB_PROBE_TIMEOUT';
        reject(err);
      }, DB_PROBE_TIMEOUT_MS);
    });

    const { data, error } = await Promise.race([queryPromise, timeoutPromise]);
    const latencyMs = Date.now() - startedAt;

    if (error) {
      return {
        ok: false,
        latencyMs,
        errorCode: extractSafeErrorCode(error, 'DB_QUERY_ERROR'),
      };
    }

    const maintenance = parseMaintenanceRow(data);
    return {
      ok: true,
      latencyMs,
      maintenanceActive: maintenance.active,
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - startedAt,
      errorCode: extractSafeErrorCode(err, 'DB_PROBE_EXCEPTION'),
    };
  } finally {
    if (timeoutHandle !== undefined) {
      clearTimeout(timeoutHandle);
    }
  }
}

export async function GET(request?: Request): Promise<NextResponse> {
  const requestId = resolveRequestId(request);
  const timestamp = new Date().toISOString();

  if (request) {
    const rateCheck = checkVenueRateLimit(request, { bucket: 'health', maxRequests: 120 });
    if (!rateCheck.allowed) {
      return NextResponse.json(
        { error: 'Rate limit exceeded. Please retry shortly.', requestId },
        {
          status: 429,
          headers: buildHealthHeaders(requestId, {
            'Retry-After': String(rateCheck.retryAfterSec),
          }),
        }
      );
    }
  }

  const strict =
    request !== undefined &&
    new URL(request.url).searchParams.get('strict') === '1';
  const runtimeEnv = resolveSafeRuntimeEnv();
  const capabilities = detectCapabilities();

  if (!isSupabaseConfigured()) {
    const body: HealthCheckResponse = {
      ok: !strict,
      status: strict ? 'unhealthy' : 'degraded',
      timestamp,
      requestId,
      runtimeEnv,
      checks: {
        database: { status: 'unconfigured', latencyMs: 0 },
        maintenance: { active: false },
        capabilities,
      },
    };
    if (strict) {
      logOpsEvent('warn', 'health_check_unconfigured_strict', {
        requestId,
        runtimeEnv,
        httpStatus: 503,
      });
    }
    return NextResponse.json(body, {
      status: strict ? 503 : 200,
      headers: buildHealthHeaders(requestId),
    });
  }

  const probe = await probeDatabaseWithTimeout();
  if (!probe.ok) {
    logOpsEvent('error', 'health_check_database_failed', {
      requestId,
      runtimeEnv,
      httpStatus: 503,
      latencyMs: probe.latencyMs,
      errorCode: probe.errorCode,
    });

    const body: HealthCheckResponse = {
      ok: false,
      status: 'unhealthy',
      timestamp,
      requestId,
      runtimeEnv,
      checks: {
        database: { status: 'error', latencyMs: probe.latencyMs },
        maintenance: { active: false },
        capabilities,
      },
    };
    return NextResponse.json(body, {
      status: 503,
      headers: buildHealthHeaders(requestId),
    });
  }

  const body: HealthCheckResponse = {
    ok: true,
    status: 'healthy',
    timestamp,
    requestId,
    runtimeEnv,
    checks: {
      database: { status: 'ok', latencyMs: probe.latencyMs },
      maintenance: { active: probe.maintenanceActive },
      capabilities,
    },
  };

  return NextResponse.json(body, {
    status: 200,
    headers: buildHealthHeaders(requestId),
  });
}
