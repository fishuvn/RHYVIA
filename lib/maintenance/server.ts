import { cache } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { normalizeRoutePathname } from '@/lib/auth/route-policy';
import { isSupabaseConfigured } from '@/lib/env';
import { createPublicSupabaseClient } from '@/lib/supabase/public';
import {
  INACTIVE_MAINTENANCE_STATE,
  parseMaintenanceRow,
  type MaintenanceConfigRow,
  type MaintenanceState,
} from '@/lib/maintenance/status';

export type AppConfigQueryClient = Pick<SupabaseClient, 'from'>;

const MAINTENANCE_READ_TIMEOUT_MS = 2000;
export const MAINTENANCE_CACHE_TTL_MS = 5_000;

interface MaintenanceCacheEntry {
  state: MaintenanceState;
  expiresAt: number;
}

let cachedMaintenanceEntry: MaintenanceCacheEntry | null = null;
let inFlightMaintenanceRead: Promise<{ state: MaintenanceState; ok: boolean }> | null = null;
let maintenanceCacheGeneration = 0;
let allowMaintenanceCacheInVitest = false;

export function resetMaintenanceStateCacheForTests(options?: { enableCache?: boolean }): void {
  cachedMaintenanceEntry = null;
  inFlightMaintenanceRead = null;
  maintenanceCacheGeneration += 1;
  allowMaintenanceCacheInVitest = Boolean(options?.enableCache);
}

export function shouldBypassMaintenanceCache(pathname: string): boolean {
  const normalized = normalizeRoutePathname(pathname);
  return (
    normalized === '/maintenance' ||
    normalized === '/api/v1/health' ||
    normalized === '/api/v1/meta'
  );
}

async function readMaintenanceStateDetailed(
  supabase: AppConfigQueryClient | null,
  timeoutMs = MAINTENANCE_READ_TIMEOUT_MS
): Promise<{ state: MaintenanceState; ok: boolean }> {
  if (!supabase) {
    return { state: { ...INACTIVE_MAINTENANCE_STATE }, ok: false };
  }

  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
  const controller = new AbortController();
  try {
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
    const queryPromise = Promise.resolve(abortableQuery.maybeSingle<MaintenanceConfigRow>()).catch(
      () => ({ data: null, error: { code: 'MAINTENANCE_QUERY_REJECTED' } })
    );

    const timeoutPromise = new Promise<{ data: null; error: { code: string } }>((resolve) => {
      timeoutHandle = setTimeout(() => {
        controller.abort();
        resolve({ data: null, error: { code: 'MAINTENANCE_READ_TIMEOUT' } });
      }, timeoutMs);
    });

    const { data, error } = await Promise.race([queryPromise, timeoutPromise]);

    if (error || !data) {
      return { state: { ...INACTIVE_MAINTENANCE_STATE }, ok: false };
    }

    return { state: parseMaintenanceRow(data), ok: true };
  } catch {
    return { state: { ...INACTIVE_MAINTENANCE_STATE }, ok: false };
  } finally {
    if (timeoutHandle !== undefined) {
      clearTimeout(timeoutHandle);
    }
  }
}

/**
 * Reads `public.app_config` (id = 1) using an anon/session Supabase client (never service role).
 * Enforces a bounded timeout and fails open to inactive maintenance when Supabase is unconfigured,
 * stalled, the row is missing, or the read fails, so transient backend outages never hang or lock
 * out public routes with false 503s.
 */
export async function readMaintenanceState(
  supabase: AppConfigQueryClient | null,
  timeoutMs = MAINTENANCE_READ_TIMEOUT_MS
): Promise<MaintenanceState> {
  const result = await readMaintenanceStateDetailed(supabase, timeoutMs);
  return result.state;
}

/**
 * Short-TTL (5s) process-local maintenance reader using the cookie-less public Supabase client.
 * Never caches error/timeout fallbacks so transient outages recover immediately.
 * Bypasses cache when `bypassCache: true` (e.g. `/maintenance`, `/api/v1/health`, `/api/v1/meta`)
 * or under Vitest unless explicitly enabled via `resetMaintenanceStateCacheForTests({ enableCache: true })`.
 */
export async function getCachedMaintenanceState(options?: {
  bypassCache?: boolean;
  now?: () => number;
}): Promise<MaintenanceState> {
  if (!isSupabaseConfigured()) {
    return { ...INACTIVE_MAINTENANCE_STATE };
  }

  const useCache =
    !options?.bypassCache && (process.env.VITEST !== 'true' || allowMaintenanceCacheInVitest);
  const nowMs = options?.now ? options.now() : Date.now();

  if (useCache && cachedMaintenanceEntry && nowMs < cachedMaintenanceEntry.expiresAt) {
    return { ...cachedMaintenanceEntry.state };
  }

  if (!useCache) {
    try {
      const supabase = createPublicSupabaseClient();
      const result = await readMaintenanceStateDetailed(supabase);
      return { ...result.state };
    } catch {
      return { ...INACTIVE_MAINTENANCE_STATE };
    }
  }

  const isCloudflareWorkersRuntime =
    typeof navigator !== 'undefined' && navigator.userAgent === 'Cloudflare-Workers';

  if (isCloudflareWorkersRuntime) {
    // Cloudflare workerd forbids awaiting a fetch() promise created by a different request.
    const generation = maintenanceCacheGeneration;
    try {
      const supabase = createPublicSupabaseClient();
      const result = await readMaintenanceStateDetailed(supabase);
      if (result.ok && generation === maintenanceCacheGeneration) {
        const completedAt = options?.now ? options.now() : Date.now();
        cachedMaintenanceEntry = {
          state: { ...result.state },
          expiresAt: completedAt + MAINTENANCE_CACHE_TTL_MS,
        };
      }
      return { ...result.state };
    } catch {
      return { ...INACTIVE_MAINTENANCE_STATE };
    }
  }

  if (!inFlightMaintenanceRead) {
    const generation = maintenanceCacheGeneration;
    inFlightMaintenanceRead = (async (): Promise<{ state: MaintenanceState; ok: boolean }> => {
      try {
        const supabase = createPublicSupabaseClient();
        const result = await readMaintenanceStateDetailed(supabase);
        if (result.ok && generation === maintenanceCacheGeneration) {
          const completedAt = options?.now ? options.now() : Date.now();
          cachedMaintenanceEntry = {
            state: { ...result.state },
            expiresAt: completedAt + MAINTENANCE_CACHE_TTL_MS,
          };
        }
        return result;
      } catch {
        return { state: { ...INACTIVE_MAINTENANCE_STATE }, ok: false };
      } finally {
        if (generation === maintenanceCacheGeneration) {
          inFlightMaintenanceRead = null;
        }
      }
    })();
  }

  const result = await inFlightMaintenanceRead;
  return { ...result.state };
}

async function loadMaintenanceState(): Promise<MaintenanceState> {
  if (!isSupabaseConfigured()) {
    return { ...INACTIVE_MAINTENANCE_STATE };
  }

  try {
    const supabase = createPublicSupabaseClient();
    return await readMaintenanceState(supabase);
  } catch {
    return { ...INACTIVE_MAINTENANCE_STATE };
  }
}

/**
 * Per-request memoized RSC reader so RootLayout and MaintenancePage share one cookie-less DB read.
 */
export const getMaintenanceState = cache(loadMaintenanceState);
