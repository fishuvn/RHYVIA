// Supabase Edge Function: GET /functions/v1/account-export
// Authenticates caller via verified Supabase JWT and exports caller-owned RHYVIA
// records as structured JSON (redacting raw device push tokens for hygiene).

import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.4';
import {
  collectPaginatedRows,
  evaluateAccountLifecycleOriginGuard,
  executeAccountExport,
  EXPORT_MAX_ROWS_PER_TABLE,
  EXPORT_PAGE_SIZE,
  type ExportedDeviceRecord,
  type ExportedLinkedIdentityRecord,
} from '../_shared/account-lifecycle.ts';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Expose-Headers': 'Content-Disposition',
};

function jsonResponse(body: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: {
      ...CORS_HEADERS,
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...extraHeaders,
    },
  });
}

async function fetchPaginatedTable<T = Record<string, unknown>>(
  adminClient: SupabaseClient,
  options: {
    table: string;
    columns: string;
    ownerColumn: string;
    userId: string;
    orderColumns: readonly string[];
    optionalTable?: boolean;
  }
): Promise<{ rows: T[]; truncated: boolean }> {
  return collectPaginatedRows<T>(
    async (offset, limit) => {
      let query = adminClient
        .from(options.table)
        .select(options.columns)
        .eq(options.ownerColumn, options.userId);

      for (const column of options.orderColumns) {
        query = query.order(column, { ascending: false });
      }

      const { data, error } = await query.range(offset, offset + limit - 1);
      if (error) {
        if (options.optionalTable && (error.code === '42P01' || error.code === 'PGRST205')) {
          return [];
        }
        throw new Error(`EXPORT_QUERY_FAILED:${options.table}:${error.code ?? 'unknown'}`);
      }
      return (data as T[] | null) ?? [];
    },
    { pageSize: EXPORT_PAGE_SIZE, maxRows: EXPORT_MAX_ROWS_PER_TABLE }
  );
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  if (req.method !== 'GET') {
    return jsonResponse({ error: 'METHOD_NOT_ALLOWED', message: 'Use GET.' }, 405);
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    return jsonResponse({ error: 'UNCONFIGURED', message: 'Server environment is incomplete.' }, 500);
  }

  const authHeader = req.headers.get('Authorization') ?? '';
  if (!authHeader.startsWith('Bearer ')) {
    return jsonResponse({ error: 'UNAUTHENTICATED', message: 'Missing Bearer token.' }, 401);
  }

  const callerClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const {
    data: { user },
    error: authError,
  } = await callerClient.auth.getUser();

  if (authError || !user) {
    return jsonResponse({ error: 'UNAUTHENTICATED', message: 'Invalid or expired session.' }, 401);
  }

  const originGuard = evaluateAccountLifecycleOriginGuard({
    origin: req.headers.get('Origin'),
    referer: req.headers.get('Referer'),
    userId: user.id,
    blockedOriginsRaw: Deno.env.get('RHYVIA_ACCOUNT_LIFECYCLE_BLOCKED_ORIGINS'),
    allowedTestUserIdsRaw: Deno.env.get('RHYVIA_STAGING_TEST_USER_IDS'),
  });
  if (!originGuard.allowed) {
    return jsonResponse({ error: originGuard.code, message: originGuard.message }, 403);
  }

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const linkedIdentities: ExportedLinkedIdentityRecord[] = (user.identities ?? []).map((ident) => ({
    provider: ident.provider,
    created_at: ident.created_at ?? null,
  }));

  try {
    const outcome = await executeAccountExport(
      {
        loadUserData: async (userId) => {
          const [
            profileRes,
            prefsRes,
            problemReportsPage,
            venueChangeRequestsPage,
            venueRevisionsPage,
            venuePhotosPage,
            mediaObjectsPage,
            cabinetConfirmationsPage,
            contentFlagsPage,
            forumThreadsPage,
            forumPostsPage,
            forumVotesPage,
            notificationsPage,
            registeredDevicesPage,
          ] = await Promise.all([
            adminClient.from('profiles').select('*').eq('id', userId).maybeSingle(),
            adminClient.from('notification_preferences').select('*').eq('user_id', userId).maybeSingle(),
            fetchPaginatedTable(adminClient, {
              table: 'problem_reports',
              columns: '*',
              ownerColumn: 'reporter_id',
              userId,
              orderColumns: ['created_at', 'id'],
            }),
            fetchPaginatedTable(adminClient, {
              table: 'venue_change_requests',
              columns: '*',
              ownerColumn: 'submitted_by',
              userId,
              orderColumns: ['created_at', 'id'],
            }),
            fetchPaginatedTable(adminClient, {
              table: 'venue_revisions',
              columns: 'id, venue_id, change_request_id, action, summary, created_at',
              ownerColumn: 'submitted_by',
              userId,
              orderColumns: ['created_at', 'id'],
            }),
            fetchPaginatedTable(adminClient, {
              table: 'venue_photos',
              columns: '*',
              ownerColumn: 'uploaded_by',
              userId,
              orderColumns: ['created_at', 'id'],
            }),
            fetchPaginatedTable(adminClient, {
              table: 'media_objects',
              columns:
                'id, purpose, visibility, mime_type, byte_size, width, height, status, deletion_status, created_at',
              ownerColumn: 'owner_id',
              userId,
              orderColumns: ['created_at', 'id'],
              optionalTable: true,
            }),
            fetchPaginatedTable(adminClient, {
              table: 'cabinet_confirmations',
              columns: '*',
              ownerColumn: 'user_id',
              userId,
              orderColumns: ['last_confirmed_at', 'cabinet_id'],
            }),
            fetchPaginatedTable(adminClient, {
              table: 'content_flags',
              columns: '*',
              ownerColumn: 'reporter_id',
              userId,
              orderColumns: ['created_at', 'id'],
            }),
            fetchPaginatedTable(adminClient, {
              table: 'forum_threads',
              columns: '*',
              ownerColumn: 'author_id',
              userId,
              orderColumns: ['created_at', 'id'],
            }),
            fetchPaginatedTable(adminClient, {
              table: 'forum_posts',
              columns: '*',
              ownerColumn: 'author_id',
              userId,
              orderColumns: ['created_at', 'id'],
            }),
            fetchPaginatedTable(adminClient, {
              table: 'forum_votes',
              columns: '*',
              ownerColumn: 'user_id',
              userId,
              orderColumns: ['created_at', 'target_type', 'target_id'],
            }),
            fetchPaginatedTable(adminClient, {
              table: 'notifications',
              columns: '*',
              ownerColumn: 'recipient_id',
              userId,
              orderColumns: ['created_at', 'id'],
            }),
            fetchPaginatedTable<ExportedDeviceRecord>(adminClient, {
              table: 'device_push_tokens',
              columns: 'platform, provider, environment, app_version, last_seen_at',
              ownerColumn: 'user_id',
              userId,
              orderColumns: ['last_seen_at', 'id'],
            }),
          ]);

          if (profileRes.error || prefsRes.error) {
            throw new Error('EXPORT_QUERY_FAILED');
          }

          const truncatedTables = Object.entries({
            problemReports: problemReportsPage.truncated,
            venueChangeRequests: venueChangeRequestsPage.truncated,
            venueRevisions: venueRevisionsPage.truncated,
            venuePhotos: venuePhotosPage.truncated,
            mediaObjects: mediaObjectsPage.truncated,
            cabinetConfirmations: cabinetConfirmationsPage.truncated,
            contentFlags: contentFlagsPage.truncated,
            forumThreads: forumThreadsPage.truncated,
            forumPosts: forumPostsPage.truncated,
            forumVotes: forumVotesPage.truncated,
            notifications: notificationsPage.truncated,
            registeredDevices: registeredDevicesPage.truncated,
          })
            .filter(([, isTruncated]) => isTruncated)
            .map(([name]) => name);

          return {
            profile: (profileRes.data as Record<string, unknown> | null) ?? null,
            linkedIdentities,
            problemReports: problemReportsPage.rows,
            venueChangeRequests: venueChangeRequestsPage.rows,
            venueRevisions: venueRevisionsPage.rows,
            venuePhotos: venuePhotosPage.rows,
            mediaObjects: mediaObjectsPage.rows,
            cabinetConfirmations: cabinetConfirmationsPage.rows,
            contentFlags: contentFlagsPage.rows,
            forumThreads: forumThreadsPage.rows,
            forumPosts: forumPostsPage.rows,
            forumVotes: forumVotesPage.rows,
            notifications: notificationsPage.rows,
            notificationPreferences: (prefsRes.data as Record<string, unknown> | null) ?? null,
            registeredDevices: registeredDevicesPage.rows,
            truncatedTables,
            exportLimits: {
              pageSize: EXPORT_PAGE_SIZE,
              maxRowsPerTable: EXPORT_MAX_ROWS_PER_TABLE,
            },
          };
        },
      },
      { id: user.id, email: user.email ?? null }
    );

    if (!outcome.ok) {
      return jsonResponse({ error: outcome.code, message: outcome.message }, outcome.status);
    }

    return jsonResponse(outcome.body, 200, {
      'Content-Disposition': `attachment; filename="rhyvia-account-export-${user.id.slice(0, 8)}.json"`,
    });
  } catch (err) {
    console.error(
      '[account-export] failed:',
      err instanceof Error ? err.message : 'UNKNOWN_ERROR'
    );
    return jsonResponse(
      { error: 'INTERNAL_ERROR', message: 'Account export could not be completed. Please retry.' },
      500
    );
  }
});
