import { cache } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { isSupabaseConfigured } from '@/lib/env';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import {
  INACTIVE_MAINTENANCE_STATE,
  parseMaintenanceRow,
  type MaintenanceConfigRow,
  type MaintenanceState,
} from '@/lib/maintenance/status';

export type AppConfigQueryClient = Pick<SupabaseClient, 'from'>;

const MAINTENANCE_READ_TIMEOUT_MS = 2000;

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
  if (!supabase) {
    return { ...INACTIVE_MAINTENANCE_STATE };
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
    const queryPromise = abortableQuery.maybeSingle<MaintenanceConfigRow>();

    const timeoutPromise = new Promise<{ data: null; error: { code: string } }>((resolve) => {
      timeoutHandle = setTimeout(() => {
        controller.abort();
        resolve({ data: null, error: { code: 'MAINTENANCE_READ_TIMEOUT' } });
      }, timeoutMs);
    });

    const { data, error } = await Promise.race([queryPromise, timeoutPromise]);

    if (error || !data) {
      return { ...INACTIVE_MAINTENANCE_STATE };
    }

    return parseMaintenanceRow(data);
  } catch {
    return { ...INACTIVE_MAINTENANCE_STATE };
  } finally {
    if (timeoutHandle !== undefined) {
      clearTimeout(timeoutHandle);
    }
  }
}

async function loadMaintenanceState(): Promise<MaintenanceState> {
  if (!isSupabaseConfigured()) {
    return { ...INACTIVE_MAINTENANCE_STATE };
  }

  try {
    const supabase = await createServerSupabaseClient();
    return await readMaintenanceState(supabase);
  } catch {
    return { ...INACTIVE_MAINTENANCE_STATE };
  }
}

/**
 * Per-request memoized RSC reader so RootLayout and MaintenancePage share one DB read.
 */
export const getMaintenanceState = cache(loadMaintenanceState);
