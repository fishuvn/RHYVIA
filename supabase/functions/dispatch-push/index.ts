// Supabase Edge Function: POST /functions/v1/dispatch-push
// Internal server-only push dispatch worker authenticated via constant-time
// X-Rhyvia-Webhook-Secret. Claims pending/retryable deliveries atomically via
// claim_notification_deliveries (FOR UPDATE SKIP LOCKED + lease) and dispatches
// to FCM HTTP v1 (Android) and APNs HTTP/2 JWT (Apple).
//
// Delivery guarantee: AT-LEAST-ONCE (provider collapse keys + DB dedupe_key).
// Supports dry-run mode (PUSH_DRY_RUN=true) for M0/staging verification prior
// to provisioning live FCM/APNs credentials.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.4';
import {
  dispatchClaimedBatch,
  parseAllowedPushEnvironments,
  resolveCanonicalOrigin,
  resolvePushDryRunMode,
  verifyWebhookSecret,
  type ClaimedDelivery,
  type PrivacySafePushPayload,
  type ProviderSendResult,
  type PushEnvironment,
} from '../_shared/push-dispatch.ts';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

function base64UrlEncode(input: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < input.length; i += 1) {
    binary += String.fromCharCode(input[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function pemToArrayBuffer(pem: string): ArrayBuffer {
  const cleaned = pem
    .replace(/-----BEGIN [A-Z ]+-----/g, '')
    .replace(/-----END [A-Z ]+-----/g, '')
    .replace(/\s+/g, '');
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

async function mintGoogleFcmAccessToken(serviceAccountJson: string): Promise<{
  projectId: string;
  accessToken: string;
}> {
  const sa = JSON.parse(serviceAccountJson) as {
    project_id: string;
    client_email: string;
    private_key: string;
    token_uri?: string;
  };
  const nowSec = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(new TextEncoder().encode(JSON.stringify({ alg: 'RS256', typ: 'JWT' })));
  const claim = base64UrlEncode(
    new TextEncoder().encode(
      JSON.stringify({
        iss: sa.client_email,
        scope: 'https://www.googleapis.com/auth/firebase.messaging',
        aud: sa.token_uri ?? 'https://oauth2.googleapis.com/token',
        iat: nowSec,
        exp: nowSec + 3600,
      })
    )
  );
  const signingInput = `${header}.${claim}`;
  const cryptoKey = await crypto.subtle.importKey(
    'pkcs8',
    pemToArrayBuffer(sa.private_key),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', cryptoKey, new TextEncoder().encode(signingInput));
  const assertion = `${signingInput}.${base64UrlEncode(new Uint8Array(sig))}`;

  const tokenResp = await fetch(sa.token_uri ?? 'https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
  });

  if (!tokenResp.ok) {
    throw new Error(`FCM_OAUTH_${tokenResp.status}`);
  }
  const tokenData = (await tokenResp.json()) as { access_token: string };
  return { projectId: sa.project_id, accessToken: tokenData.access_token };
}

async function mintApnsJwt(keyId: string, teamId: string, p8Pem: string): Promise<string> {
  const header = base64UrlEncode(new TextEncoder().encode(JSON.stringify({ alg: 'ES256', kid: keyId })));
  const claims = base64UrlEncode(
    new TextEncoder().encode(JSON.stringify({ iss: teamId, iat: Math.floor(Date.now() / 1000) }))
  );
  const signingInput = `${header}.${claims}`;
  const cryptoKey = await crypto.subtle.importKey(
    'pkcs8',
    pemToArrayBuffer(p8Pem),
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    cryptoKey,
    new TextEncoder().encode(signingInput)
  );
  return `${signingInput}.${base64UrlEncode(new Uint8Array(sig))}`;
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method !== 'POST') {
    return jsonResponse({ error: 'METHOD_NOT_ALLOWED' }, 405);
  }

  const webhookSecret = Deno.env.get('RHYVIA_PUSH_WEBHOOK_SECRET');
  const providedSecret = req.headers.get('X-Rhyvia-Webhook-Secret');
  if (!verifyWebhookSecret(webhookSecret, providedSecret)) {
    return jsonResponse({ error: 'UNAUTHENTICATED', message: 'Invalid webhook secret.' }, 401);
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!supabaseUrl || !serviceRoleKey) {
    return jsonResponse({ error: 'UNCONFIGURED' }, 500);
  }

  const canonicalOrigin = resolveCanonicalOrigin(Deno.env.get('RHYVIA_CANONICAL_ORIGIN'));
  const dryRun = resolvePushDryRunMode(Deno.env.get('PUSH_DRY_RUN'));
  const allowedEnvironments = parseAllowedPushEnvironments(
    Deno.env.get('RHYVIA_PUSH_ALLOWED_ENVIRONMENTS')
  );
  const fcmSaJson = Deno.env.get('FCM_SERVICE_ACCOUNT_JSON') ?? '';
  const apnsKeyId = Deno.env.get('APNS_KEY_ID') ?? '';
  const apnsTeamId = Deno.env.get('APNS_TEAM_ID') ?? '';
  const apnsP8 = Deno.env.get('APNS_PRIVATE_KEY_P8') ?? '';
  const apnsTopic = Deno.env.get('APNS_BUNDLE_ID') ?? 'app.rhyvia.apple';

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  let cachedFcmAuth: { projectId: string; accessToken: string } | null = null;
  let cachedApnsJwt: string | null = null;

  const sendFcm = async (token: string, payload: PrivacySafePushPayload): Promise<ProviderSendResult> => {
    if (!fcmSaJson) {
      return { httpStatus: 503, errorCode: 'PROVIDER_UNCONFIGURED_FCM' };
    }
    try {
      if (!cachedFcmAuth) {
        cachedFcmAuth = await mintGoogleFcmAccessToken(fcmSaJson);
      }
      const resp = await fetch(
        `https://fcm.googleapis.com/v1/projects/${cachedFcmAuth.projectId}/messages:send`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${cachedFcmAuth.accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            message: {
              token,
              notification: { title: payload.title, body: payload.body },
              android: {
                collapse_key: payload.collapseKey,
                notification: { channel_id: payload.channelId },
              },
              data: {
                deep_link_path: payload.deepLinkPath,
                canonical_url: payload.canonicalUrl,
                notification_type: payload.notificationType,
              },
            },
          }),
        }
      );
      if (resp.ok) return { httpStatus: resp.status };
      const errJson = (await resp.json().catch(() => ({}))) as {
        error?: { status?: string; details?: Array<{ errorCode?: string }> };
      };
      const errorCode =
        errJson.error?.details?.[0]?.errorCode ?? errJson.error?.status ?? `HTTP_${resp.status}`;
      return { httpStatus: resp.status, errorCode };
    } catch (err) {
      return {
        httpStatus: 503,
        errorCode: err instanceof Error ? err.message : 'FCM_DISPATCH_ERROR',
      };
    }
  };

  const sendApns = async (
    token: string,
    environment: PushEnvironment,
    payload: PrivacySafePushPayload
  ): Promise<ProviderSendResult> => {
    if (!apnsKeyId || !apnsTeamId || !apnsP8) {
      return { httpStatus: 503, errorCode: 'PROVIDER_UNCONFIGURED_APNS' };
    }
    try {
      if (!cachedApnsJwt) {
        cachedApnsJwt = await mintApnsJwt(apnsKeyId, apnsTeamId, apnsP8);
      }
      const host = environment === 'sandbox' ? 'api.sandbox.push.apple.com' : 'api.push.apple.com';
      const resp = await fetch(`https://${host}/3/device/${token}`, {
        method: 'POST',
        headers: {
          authorization: `bearer ${cachedApnsJwt}`,
          'apns-topic': apnsTopic,
          'apns-push-type': 'alert',
          'apns-collapse-id': payload.collapseKey,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          aps: {
            alert: { title: payload.title, body: payload.body },
            sound: 'default',
          },
          deep_link_path: payload.deepLinkPath,
          canonical_url: payload.canonicalUrl,
          notification_type: payload.notificationType,
        }),
      });
      if (resp.ok) return { httpStatus: resp.status };
      const errJson = (await resp.json().catch(() => ({}))) as { reason?: string };
      return { httpStatus: resp.status, errorCode: errJson.reason ?? `HTTP_${resp.status}` };
    } catch (err) {
      return {
        httpStatus: 503,
        errorCode: err instanceof Error ? err.message : 'APNS_DISPATCH_ERROR',
      };
    }
  };

  try {
    const summary = await dispatchClaimedBatch(
      {
        claimBatch: async (limit, leaseSeconds) => {
          const { data, error } = await adminClient.rpc('claim_notification_deliveries', {
            p_limit: limit,
            p_lease_seconds: leaseSeconds,
          });
          if (error) throw error;
          return (data as ClaimedDelivery[] | null) ?? [];
        },
        sendFcm,
        sendApns,
        completeDelivery: async (deliveryId, status, errorCode, nextRetryAt, invalidateToken) => {
          const { error } = await adminClient.rpc('complete_notification_delivery', {
            p_delivery_id: deliveryId,
            p_status: status,
            p_error_code: errorCode,
            p_next_retry_at: nextRetryAt,
            p_invalidate_token: invalidateToken,
          });
          if (error) throw error;
        },
      },
      { limit: 50, leaseSeconds: 120, dryRun, canonicalOrigin, allowedEnvironments }
    );

    return jsonResponse({ ok: true, summary }, 200);
  } catch {
    return jsonResponse({ error: 'DISPATCH_ERROR', message: 'Push dispatch failed.' }, 500);
  }
});
