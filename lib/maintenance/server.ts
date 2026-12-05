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

/**
 * Reads `public.app_config` (id = 1) using an anon/session Supabase client (never service role).
 * Fails open to inactive maintenance when Supabase is unconfigured, the row is missing,
 * or the read fails, so transient backend issues never lock out the site with a false 503.
 */
export async function readMaintenanceState(
  supabase: AppConfigQueryClient | null
): Promise<MaintenanceState> {
  if (!supabase) {
    return { ...INACTIVE_MAINTENANCE_STATE };
  }

  try {
    const { data, error } = await supabase
      .from('app_config')
      .select('maintenance_active, maintenance_message')
      .eq('id', 1)
      .maybeSingle<MaintenanceConfigRow>();

    if (error || !data) {
      return { ...INACTIVE_MAINTENANCE_STATE };
    }

    return parseMaintenanceRow(data);
  } catch {
    return { ...INACTIVE_MAINTENANCE_STATE };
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
