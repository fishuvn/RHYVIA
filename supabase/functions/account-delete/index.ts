// Supabase Edge Function: POST /functions/v1/account-delete
// Authenticates caller via verified Supabase JWT (never trusts body user_id),
// enforces sole-admin protection, removes caller Storage blobs under {uid}/,
// deletes push tokens, and deletes auth.users via server-side service_role.

import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.4';
import {
  enqueueMediaDeletionsIdempotently,
  evaluateAccountLifecycleOriginGuard,
  executeAccountDeletion,
  scrubVenueChangeRequestPhotoPayload,
  type OwnedMediaRowForDeletion,
} from '../_shared/account-lifecycle.ts';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...CORS_HEADERS,
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

async function listAllUserFiles(
  adminClient: SupabaseClient,
  bucket: 'venue-media' | 'report-media',
  userId: string
): Promise<string[]> {
  const paths: string[] = [];
  const queue: string[] = [userId];

  while (queue.length > 0) {
    const prefix = queue.shift()!;
    let offset = 0;
    const limit = 100;

    while (true) {
      const { data, error } = await adminClient.storage.from(bucket).list(prefix, {
        limit,
        offset,
      });

      if (error) {
        throw new Error(`STORAGE_LIST_FAILED:${bucket}`);
      }
      if (!data || data.length === 0) break;

      for (const entry of data) {
        const fullPath = `${prefix}/${entry.name}`;
        // Supabase Storage returns id === null for virtual subdirectories
        if (entry.id === null) {
          queue.push(fullPath);
        } else {
          paths.push(fullPath);
        }
      }

      if (data.length < limit) break;
      offset += limit;
    }
  }

  return paths;
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  if (req.method !== 'POST') {
    return jsonResponse({ error: 'METHOD_NOT_ALLOWED', message: 'Use POST.' }, 405);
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
    return jsonResponse(
      { error: originGuard.code, message: originGuard.message, retryable: false },
      403
    );
  }

  let parsedBody: { confirmation?: unknown } = {};
  try {
    const rawBody: unknown = await req.json();
    if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
      return jsonResponse(
        { error: 'VALIDATION_ERROR', message: 'JSON object request body is required.', retryable: false },
        400
      );
    }
    parsedBody = rawBody as { confirmation?: unknown };
  } catch {
    return jsonResponse(
      { error: 'VALIDATION_ERROR', message: 'Invalid JSON request body.', retryable: false },
      400
    );
  }

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  try {
    const outcome = await executeAccountDeletion(
      {
        getProfileRole: async (userId) => {
          const { data, error } = await adminClient
            .from('profiles')
            .select('role, is_banned')
            .eq('id', userId)
            .maybeSingle<{ role: 'user' | 'moderator' | 'admin'; is_banned: boolean }>();
          if (error) throw error;
          return data ?? null;
        },
        countOtherActiveAdmins: async (excludeUserId) => {
          const { count, error } = await adminClient
            .from('profiles')
            .select('id', { count: 'exact', head: true })
            .eq('role', 'admin')
            .eq('is_banned', false)
            .neq('id', excludeUserId);
          if (error) throw error;
          return count ?? 0;
        },
        listUserStoragePaths: (bucket, userId) => listAllUserFiles(adminClient, bucket, userId),
        removeStoragePaths: async (bucket, paths) => {
          const failedPaths: string[] = [];
          const chunkSize = 100;
          for (let i = 0; i < paths.length; i += chunkSize) {
            const chunk = paths.slice(i, i + chunkSize);
            const { error } = await adminClient.storage.from(bucket).remove(chunk);
            if (error) {
              failedPaths.push(...chunk);
            }
          }
          return { failedPaths };
        },
        enqueueOwnedMediaDeletions: async (userId) => {
          // Keep <= 100 UUIDs per batch so PostgREST PATCH ?id=in.(...) stays well below 8 KB URI limits.
          const batchSize = 100;
          let totalQueued = 0;
          let lastId: string | null = null;

          while (true) {
            let query = adminClient
              .from('media_objects')
              .select('id, provider, bucket, object_key')
              .eq('owner_id', userId)
              .neq('deletion_status', 'deleted')
              .order('id', { ascending: true })
              .limit(batchSize);

            if (lastId) {
              query = query.gt('id', lastId);
            }

            const { data: ownedMedia, error: listErr } = await query;
            // Gracefully skip if M8 migration 202612020003 has not been applied yet
            if (listErr) {
              if (listErr.code === '42P01' || listErr.code === 'PGRST205') return { queuedCount: 0 };
              throw listErr;
            }
            const rows = (ownedMedia ?? []) as OwnedMediaRowForDeletion[];
            if (rows.length === 0) break;

            const result = await enqueueMediaDeletionsIdempotently(rows, {
              markMediaPendingDelete: async (ids) => {
                const { data: markedRows, error: markErr } = await adminClient
                  .from('media_objects')
                  .update({ status: 'pending_delete', deletion_status: 'queued' })
                  .in('id', [...ids])
                  .neq('deletion_status', 'deleted')
                  .select('id');
                if (markErr) throw markErr;
                return ((markedRows ?? []) as Array<{ id: string }>).map((row) => row.id);
              },
              insertOutboxRow: async (row) => {
                const { error } = await adminClient.from('media_deletion_outbox').insert(row);
                return { error };
              },
            });
            totalQueued += result.queuedCount + result.alreadyQueuedCount;

            if (rows.length < batchSize) break;
            lastId = rows[rows.length - 1].id;
          }

          return { queuedCount: totalQueued };
        },
        clearDanglingMediaReferences: async (userId) => {
          const { error: photoErr } = await adminClient
            .from('venue_photos')
            .delete()
            .eq('uploaded_by', userId);
          if (photoErr) throw photoErr;

          const { error: reportErr } = await adminClient
            .from('problem_reports')
            .update({ media_url: null, media_type: null, media_id: null })
            .eq('reporter_id', userId);
          if (reportErr) {
            // Backward compatibility if M8 migration adding problem_reports.media_id is absent
            if (reportErr.code === '42703' || reportErr.code === 'PGRST204') {
              const { error: fallbackErr } = await adminClient
                .from('problem_reports')
                .update({ media_url: null, media_type: null })
                .eq('reporter_id', userId);
              if (fallbackErr) throw fallbackErr;
            } else {
              throw reportErr;
            }
          }

          // Scrub user-uploaded photos from all pending venue_change_requests.payload rows
          // (keyset-paginated so accounts with >1000 pending proposals never leave stale URLs).
          const reqBatchSize = 500;
          let lastReqId: string | null = null;
          while (true) {
            let pendingQuery = adminClient
              .from('venue_change_requests')
              .select('id, payload')
              .eq('submitted_by', userId)
              .eq('status', 'pending')
              .order('id', { ascending: true })
              .limit(reqBatchSize);

            if (lastReqId) {
              pendingQuery = pendingQuery.gt('id', lastReqId);
            }

            const { data: pendingRequests, error: pendingReqErr } = await pendingQuery;
            if (pendingReqErr) throw pendingReqErr;

            const batch = (pendingRequests ?? []) as Array<{ id: string; payload: unknown }>;
            if (batch.length === 0) break;

            for (const reqRow of batch) {
              const scrubbed = scrubVenueChangeRequestPhotoPayload(reqRow.payload);
              if (!scrubbed.changed) continue;
              const { error: scrubErr } = await adminClient
                .from('venue_change_requests')
                .update({ payload: scrubbed.payload })
                .eq('id', reqRow.id)
                .eq('submitted_by', userId)
                .eq('status', 'pending');
              if (scrubErr) throw scrubErr;
            }

            if (batch.length < reqBatchSize) break;
            lastReqId = batch[batch.length - 1].id;
          }
        },
        deleteUserPushTokens: async (userId) => {
          const { error } = await adminClient.from('device_push_tokens').delete().eq('user_id', userId);
          if (error) throw error;
        },
        deleteAuthUser: async (userId) => {
          const { error } = await adminClient.auth.admin.deleteUser(userId);
          if (error) {
            if (error.status === 404 || error.message.toLowerCase().includes('not found')) {
              return { deleted: true, alreadyGone: true };
            }
            throw error;
          }
          return { deleted: true, alreadyGone: false };
        },
      },
      { id: user.id, email: user.email ?? null },
      parsedBody
    );

    if (!outcome.ok) {
      return jsonResponse(
        {
          error: outcome.code,
          message: outcome.message,
          retryable: outcome.retryable,
          ...(outcome.failedStoragePaths ? { failedStoragePaths: outcome.failedStoragePaths } : {}),
        },
        outcome.status
      );
    }

    return jsonResponse(outcome.body, 200);
  } catch (err) {
    console.error(
      '[account-delete] failed:',
      err instanceof Error ? err.message : 'UNKNOWN_ERROR'
    );
    return jsonResponse(
      {
        error: 'INTERNAL_ERROR',
        message: 'Account deletion could not be completed. Please retry.',
        retryable: true,
      },
      500
    );
  }
});
