// Supabase Edge Function: GET /functions/v1/account-export
// Authenticates caller via verified Supabase JWT and exports caller-owned RHYVIA
// records as structured JSON (redacting raw device push tokens for hygiene).

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.4';
import {
  evaluateAccountLifecycleOriginGuard,
  executeAccountExport,
} from '../_shared/account-lifecycle.ts';

const EXPORT_ROW_LIMIT = 1000;

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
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

  try {
    const outcome = await executeAccountExport(
      {
        loadUserData: async (userId) => {
          const results = await Promise.all([
            adminClient.from('profiles').select('*').eq('id', userId).maybeSingle(),
            adminClient
              .from('problem_reports')
              .select('*')
              .eq('reporter_id', userId)
              .order('created_at', { ascending: false })
              .limit(EXPORT_ROW_LIMIT),
            adminClient
              .from('venue_change_requests')
              .select('*')
              .eq('submitted_by', userId)
              .order('created_at', { ascending: false })
              .limit(EXPORT_ROW_LIMIT),
            adminClient
              .from('venue_photos')
              .select('*')
              .eq('uploaded_by', userId)
              .order('created_at', { ascending: false })
              .limit(EXPORT_ROW_LIMIT),
            adminClient
              .from('forum_threads')
              .select('*')
              .eq('author_id', userId)
              .order('created_at', { ascending: false })
              .limit(EXPORT_ROW_LIMIT),
            adminClient
              .from('forum_posts')
              .select('*')
              .eq('author_id', userId)
              .order('created_at', { ascending: false })
              .limit(EXPORT_ROW_LIMIT),
            adminClient
              .from('forum_votes')
              .select('*')
              .eq('user_id', userId)
              .order('created_at', { ascending: false })
              .limit(EXPORT_ROW_LIMIT),
            adminClient
              .from('notifications')
              .select('*')
              .eq('recipient_id', userId)
              .order('created_at', { ascending: false })
              .limit(EXPORT_ROW_LIMIT),
            adminClient.from('notification_preferences').select('*').eq('user_id', userId).maybeSingle(),
            adminClient
              .from('device_push_tokens')
              .select('platform, provider, environment, app_version, last_seen_at')
              .eq('user_id', userId)
              .order('last_seen_at', { ascending: false })
              .limit(EXPORT_ROW_LIMIT),
            adminClient
              .from('cabinet_confirmations')
              .select('*')
              .eq('user_id', userId)
              .order('created_at', { ascending: false })
              .limit(EXPORT_ROW_LIMIT),
            adminClient
              .from('content_flags')
              .select('*')
              .eq('reporter_id', userId)
              .order('created_at', { ascending: false })
              .limit(EXPORT_ROW_LIMIT),
          ]);

          for (const res of results) {
            if (res.error) {
              throw new Error('EXPORT_QUERY_FAILED');
            }
          }

          // Optional M8 media_objects export (graceful skip if 202612020003 not applied)
          const mediaRes = await adminClient
            .from('media_objects')
            .select('id, purpose, visibility, mime_type, byte_size, width, height, status, deletion_status, created_at')
            .eq('owner_id', userId)
            .order('created_at', { ascending: false })
            .limit(EXPORT_ROW_LIMIT);
          if (mediaRes.error && mediaRes.error.code !== '42P01' && mediaRes.error.code !== 'PGRST205') {
            throw new Error('EXPORT_QUERY_FAILED');
          }

          const [
            profileRes,
            reportsRes,
            requestsRes,
            photosRes,
            threadsRes,
            postsRes,
            votesRes,
            notificationsRes,
            prefsRes,
            devicesRes,
            confirmationsRes,
            flagsRes,
          ] = results;

          const problemReports = (reportsRes.data as Record<string, unknown>[] | null) ?? [];
          const venueChangeRequests = (requestsRes.data as Record<string, unknown>[] | null) ?? [];
          const venuePhotos = (photosRes.data as Record<string, unknown>[] | null) ?? [];
          const mediaObjects = (mediaRes.data as Record<string, unknown>[] | null) ?? [];
          const cabinetConfirmations = (confirmationsRes.data as Record<string, unknown>[] | null) ?? [];
          const contentFlags = (flagsRes.data as Record<string, unknown>[] | null) ?? [];
          const forumThreads = (threadsRes.data as Record<string, unknown>[] | null) ?? [];
          const forumPosts = (postsRes.data as Record<string, unknown>[] | null) ?? [];
          const forumVotes = (votesRes.data as Record<string, unknown>[] | null) ?? [];
          const notifications = (notificationsRes.data as Record<string, unknown>[] | null) ?? [];
          const registeredDevices =
            (devicesRes.data as Array<{
              platform: string;
              provider: string;
              environment: string;
              app_version: string;
              last_seen_at: string;
            }> | null) ?? [];

          const truncatedTables = Object.entries({
            problemReports,
            venueChangeRequests,
            venuePhotos,
            mediaObjects,
            cabinetConfirmations,
            contentFlags,
            forumThreads,
            forumPosts,
            forumVotes,
            notifications,
            registeredDevices,
          })
            .filter(([, rows]) => rows.length >= EXPORT_ROW_LIMIT)
            .map(([name]) => name);

          return {
            profile: (profileRes.data as Record<string, unknown> | null) ?? null,
            problemReports,
            venueChangeRequests,
            venuePhotos,
            mediaObjects,
            cabinetConfirmations,
            contentFlags,
            forumThreads,
            forumPosts,
            forumVotes,
            notifications,
            notificationPreferences: (prefsRes.data as Record<string, unknown> | null) ?? null,
            registeredDevices,
            truncatedTables,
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
  } catch {
    return jsonResponse(
      { error: 'INTERNAL_ERROR', message: 'Account export could not be completed. Please retry.' },
      500
    );
  }
});
