'use client';

import type { SupabaseClient } from '@supabase/supabase-js';
import { getPublicEnv } from '@/lib/env';
import { createBrowserSupabaseClient } from '@/lib/supabase/client';
import {
  ACCOUNT_DELETE_CONFIRMATION,
  type AccountExportData,
} from '@/lib/mobile/account-lifecycle';

export interface AccountExportPayload {
  schemaVersion: string;
  exportedAt: string;
  user: { id: string; email: string | null };
  data: AccountExportData;
}

export type BrowserAccountExportResult =
  | {
      ok: true;
      filename: string;
      payload: AccountExportPayload;
      rawJson: string;
      truncatedTables: string[];
    }
  | {
      ok: false;
      code: string;
      message: string;
      status: number;
    };

export type BrowserAccountDeleteResult =
  | {
      ok: true;
      idempotent: boolean;
      storageRemoved: { venueMedia: number; reportMedia: number };
    }
  | {
      ok: false;
      code: string;
      message: string;
      status: number;
      retryable: boolean;
    };

interface BrowserAccountDeps {
  supabase?: SupabaseClient | null;
  fetchImpl?: typeof fetch;
  env?: { supabaseUrl: string | null; supabaseAnonKey: string | null };
}

async function resolveEdgeCallContext(deps: BrowserAccountDeps): Promise<
  | {
      ok: true;
      supabase: SupabaseClient;
      supabaseUrl: string;
      supabaseAnonKey: string;
      accessToken: string;
      userId: string;
    }
  | { ok: false; code: string; message: string; status: number }
> {
  const env = deps.env ?? getPublicEnv();
  if (!env.supabaseUrl || !env.supabaseAnonKey) {
    return {
      ok: false,
      code: 'UNCONFIGURED',
      message: 'Supabase is not configured in this environment.',
      status: 503,
    };
  }

  const supabase = deps.supabase !== undefined ? deps.supabase : createBrowserSupabaseClient();
  if (!supabase) {
    return {
      ok: false,
      code: 'UNCONFIGURED',
      message: 'Supabase client is unavailable in this environment.',
      status: 503,
    };
  }

  const {
    data: { session },
    error,
  } = await supabase.auth.getSession();

  if (error || !session?.access_token || !session.user?.id) {
    return {
      ok: false,
      code: 'UNAUTHENTICATED',
      message: 'Your session has expired. Sign in again to continue.',
      status: 401,
    };
  }

  return {
    ok: true,
    supabase,
    supabaseUrl: env.supabaseUrl.replace(/\/+$/, ''),
    supabaseAnonKey: env.supabaseAnonKey,
    accessToken: session.access_token,
    userId: session.user.id,
  };
}

function parseFilenameFromContentDisposition(header: string | null, userId: string): string {
  const fallback = `rhyvia-account-export-${userId.slice(0, 8)}.json`;
  if (!header) return fallback;
  const match = header.match(/filename="([a-zA-Z0-9][a-zA-Z0-9._-]{0,120}\.json)"/);
  const candidate = match?.[1];
  if (!candidate || candidate.includes('..')) return fallback;
  return candidate;
}

/**
 * Calls the authenticated Supabase Edge Function `GET /functions/v1/account-export`
 * using ONLY the caller's Supabase session JWT and public anon key (never service_role).
 * Direct browser-to-Supabase invocation works for active users, banned users, and during
 * maintenance mode where Next.js Server Actions are paused.
 */
export async function exportAccountDataFromBrowser(
  deps: BrowserAccountDeps = {}
): Promise<BrowserAccountExportResult> {
  const ctx = await resolveEdgeCallContext(deps);
  if (!ctx.ok) {
    return ctx;
  }

  const fetchImpl = deps.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(`${ctx.supabaseUrl}/functions/v1/account-export`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${ctx.accessToken}`,
        apikey: ctx.supabaseAnonKey,
        Accept: 'application/json',
      },
      cache: 'no-store',
    });
  } catch {
    return {
      ok: false,
      code: 'NETWORK_ERROR',
      message: 'Could not reach the account export service. Check your connection and retry.',
      status: 0,
    };
  }

  const rawText = await response.text().catch(() => '');
  let parsed: Record<string, unknown> | null = null;
  try {
    parsed = rawText ? (JSON.parse(rawText) as Record<string, unknown>) : null;
  } catch {
    parsed = null;
  }

  if (!response.ok || !parsed || typeof parsed.data !== 'object' || parsed.data === null) {
    const code =
      typeof parsed?.error === 'string' && parsed.error
        ? parsed.error
        : response.status === 401
          ? 'UNAUTHENTICATED'
          : 'EXPORT_FAILED';
    const message =
      typeof parsed?.message === 'string' && parsed.message
        ? parsed.message
        : response.status === 401
          ? 'Your session has expired. Sign in again to export your data.'
          : 'Account data export could not be completed. Please retry.';
    return {
      ok: false,
      code,
      message,
      status: response.status,
    };
  }

  const payload = parsed as unknown as AccountExportPayload;
  const truncatedTables = Array.isArray(payload.data.truncatedTables)
    ? payload.data.truncatedTables.filter((t): t is string => typeof t === 'string')
    : [];
  const filename = parseFilenameFromContentDisposition(
    response.headers.get('Content-Disposition'),
    ctx.userId
  );

  return {
    ok: true,
    filename,
    payload,
    rawJson: rawText || JSON.stringify(payload, null, 2),
    truncatedTables,
  };
}

/**
 * Calls the authenticated Supabase Edge Function `POST /functions/v1/account-delete`
 * using ONLY the caller's session JWT and public anon key (never service_role).
 * Requires exact `"DELETE"` confirmation and clears local auth cookies on success.
 */
export async function deleteAccountFromBrowser(
  confirmation: string,
  deps: BrowserAccountDeps = {}
): Promise<BrowserAccountDeleteResult> {
  if (confirmation !== ACCOUNT_DELETE_CONFIRMATION) {
    return {
      ok: false,
      code: 'VALIDATION_ERROR',
      message: `Type ${ACCOUNT_DELETE_CONFIRMATION} exactly to confirm permanent account deletion.`,
      status: 400,
      retryable: false,
    };
  }

  const ctx = await resolveEdgeCallContext(deps);
  if (!ctx.ok) {
    return { ...ctx, retryable: false };
  }

  const fetchImpl = deps.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(`${ctx.supabaseUrl}/functions/v1/account-delete`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ctx.accessToken}`,
        apikey: ctx.supabaseAnonKey,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ confirmation }),
      cache: 'no-store',
    });
  } catch {
    return {
      ok: false,
      code: 'NETWORK_ERROR',
      message: 'Could not reach the account deletion service. Your account was not changed; please retry.',
      status: 0,
      retryable: true,
    };
  }

  const parsed = (await response.json().catch(() => null)) as Record<string, unknown> | null;

  if (!response.ok || !parsed || parsed.deleted !== true) {
    const code =
      typeof parsed?.error === 'string' && parsed.error
        ? parsed.error
        : response.status === 401
          ? 'UNAUTHENTICATED'
          : 'DELETE_FAILED';
    const message =
      typeof parsed?.message === 'string' && parsed.message
        ? parsed.message
        : response.status === 401
          ? 'Your session has expired. Sign in again to delete your account.'
          : 'Account deletion could not be completed. Please retry.';
    const retryable =
      typeof parsed?.retryable === 'boolean' ? parsed.retryable : response.status >= 500;
    return {
      ok: false,
      code,
      message,
      status: response.status,
      retryable,
    };
  }

  // Clear local browser auth cookies after server-side auth.users deletion succeeds.
  await ctx.supabase.auth.signOut({ scope: 'local' }).catch(() => {});

  const storageRemovedRaw = parsed.storageRemoved as
    | { venueMedia?: unknown; reportMedia?: unknown }
    | undefined;

  return {
    ok: true,
    idempotent: Boolean(parsed.idempotent),
    storageRemoved: {
      venueMedia: typeof storageRemovedRaw?.venueMedia === 'number' ? storageRemovedRaw.venueMedia : 0,
      reportMedia: typeof storageRemovedRaw?.reportMedia === 'number' ? storageRemovedRaw.reportMedia : 0,
    },
  };
}
