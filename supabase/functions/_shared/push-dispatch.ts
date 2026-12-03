export type PushProvider = 'fcm' | 'apns';
export type PushEnvironment = 'sandbox' | 'production';
export type NotificationEventType =
  | 'forum_reply'
  | 'forum_mention'
  | 'venue_request_approved'
  | 'venue_request_rejected'
  | 'problem_report_updated'
  | 'account_security';

export interface ClaimedDelivery {
  delivery_id: string;
  notification_id: string;
  token_id: string | null;
  provider: PushProvider;
  environment: PushEnvironment | null;
  device_token: string | null;
  attempt_count: number;
  notification_type: NotificationEventType;
  title: string;
  body: string;
  deep_link_path: string;
  dedupe_key: string | null;
}

export interface PrivacySafePushPayload {
  title: string;
  body: string;
  deepLinkPath: string;
  canonicalUrl: string;
  notificationType: NotificationEventType;
  collapseKey: string;
  channelId: 'forum' | 'venues' | 'security';
}

export interface ProviderSendResult {
  httpStatus: number;
  errorCode?: string | null;
}

export interface ClassifiedOutcome {
  status: 'sent' | 'failed_retryable' | 'failed_permanent';
  invalidateToken: boolean;
  nextRetryAt: string | null;
  errorCode: string | null;
}

export const MAX_PUSH_ATTEMPTS = 3;
export const PUSH_RETRY_BACKOFF_SECONDS = [60, 300, 1200] as const;

const SAFE_DEEP_LINK_PATH_RE = /^\/[a-zA-Z0-9/_?=&%-]+$/;
const ALLOWED_CANONICAL_ORIGIN = 'https://rhyvia.app';
const ALLOWED_CANONICAL_ORIGINS = new Set<string>([
  'https://rhyvia.app',
  'https://rhyvia-staging.vercel.app',
  'https://staging.rhyvia.app',
]);

/**
 * Fails closed to dry-run (`true`) unless PUSH_DRY_RUN is explicitly set to `"false"`.
 * Prevents accidental live FCM/APNs delivery when an environment variable is unset or mistyped
 * in a shared Supabase project.
 */
export function resolvePushDryRunMode(rawDryRun: string | null | undefined): boolean {
  return (rawDryRun ?? '').trim().toLowerCase() !== 'false';
}

/**
 * Restricts canonical deep-link origin to known RHYVIA HTTPS origins.
 */
export function resolveCanonicalOrigin(rawOrigin: string | null | undefined): string {
  const normalized = (rawOrigin ?? '').trim().toLowerCase().replace(/\/+$/, '');
  if (ALLOWED_CANONICAL_ORIGINS.has(normalized)) {
    return normalized;
  }
  return ALLOWED_CANONICAL_ORIGIN;
}

/**
 * Parses an optional comma-separated allowlist of APNs/push environments
 * (e.g. `"sandbox"` to guarantee a non-production run cannot dispatch to production devices).
 */
export function parseAllowedPushEnvironments(
  raw: string | null | undefined
): readonly PushEnvironment[] | null {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return null;
  const parsed: PushEnvironment[] = [];
  for (const part of trimmed.split(',')) {
    const val = part.trim().toLowerCase();
    if ((val === 'sandbox' || val === 'production') && !parsed.includes(val)) {
      parsed.push(val);
    }
  }
  return parsed;
}

/**
 * Constant-time string comparison for internal webhook secret validation.
 * Works across Node, Edge, and Deno without requiring Node-specific crypto APIs.
 */
export function verifyWebhookSecret(expected: string | null | undefined, provided: string | null | undefined): boolean {
  if (!expected || !provided) return false;
  const a = new TextEncoder().encode(expected);
  const b = new TextEncoder().encode(provided);
  if (a.length !== b.length) return false;

  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

export function resolveNotificationChannel(type: NotificationEventType): 'forum' | 'venues' | 'security' {
  if (type === 'account_security') return 'security';
  if (type === 'forum_reply' || type === 'forum_mention') return 'forum';
  return 'venues';
}

/**
 * Validates and constructs a privacy-safe push payload.
 * Never embeds emails, tokens, raw markdown, or arbitrary external URLs.
 */
export function buildPrivacySafePushPayload(
  item: ClaimedDelivery,
  canonicalOrigin = ALLOWED_CANONICAL_ORIGIN
): PrivacySafePushPayload {
  const safePath =
    SAFE_DEEP_LINK_PATH_RE.test(item.deep_link_path) && !item.deep_link_path.includes('..')
      ? item.deep_link_path
      : '/';

  const sanitizedTitle = item.title.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 100) || 'RHYVIA update';
  const sanitizedBody = item.body.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 180) || 'Open RHYVIA for details.';
  const origin = resolveCanonicalOrigin(canonicalOrigin);

  return {
    title: sanitizedTitle,
    body: sanitizedBody,
    deepLinkPath: safePath,
    canonicalUrl: `${origin}${safePath}`,
    notificationType: item.notification_type,
    collapseKey: (item.dedupe_key ?? item.notification_id).slice(0, 64),
    channelId: resolveNotificationChannel(item.notification_type),
  };
}

/**
 * Classifies FCM HTTP v1 / APNs HTTP/2 outcomes into sent, retryable, or permanent failure,
 * including automatic stale-token invalidation and retry exhaustion at MAX_PUSH_ATTEMPTS.
 */
export function classifyProviderOutcome(
  provider: PushProvider,
  result: ProviderSendResult,
  attemptCount: number,
  now = new Date()
): ClassifiedOutcome {
  if (result.httpStatus >= 200 && result.httpStatus < 300) {
    return {
      status: 'sent',
      invalidateToken: false,
      nextRetryAt: null,
      errorCode: null,
    };
  }

  const code = (result.errorCode ?? `HTTP_${result.httpStatus}`).toUpperCase();

  // Permanent invalid/unregistered device tokens -> prune immediately
  const isPermanentInvalidToken =
    (provider === 'fcm' &&
      (result.httpStatus === 404 ||
        code.includes('UNREGISTERED') ||
        code.includes('REGISTRATION_TOKEN_NOT_REGISTERED') ||
        (result.httpStatus === 400 && code.includes('INVALID_ARGUMENT')))) ||
    (provider === 'apns' &&
      (result.httpStatus === 410 ||
        code.includes('UNREGISTERED') ||
        code.includes('BADDEVICETOKEN') ||
        code.includes('DEVICETOKENNOTFORTOPIC')));

  if (isPermanentInvalidToken) {
    return {
      status: 'failed_permanent',
      invalidateToken: true,
      nextRetryAt: null,
      errorCode: code,
    };
  }

  // Invalid server credentials / auth failure (401/403) -> DO NOT delete user tokens; retryable after secret fix
  const isRetryable =
    result.httpStatus === 401 ||
    result.httpStatus === 403 ||
    result.httpStatus === 408 ||
    result.httpStatus === 429 ||
    result.httpStatus >= 500 ||
    code.includes('PROVIDER_UNCONFIGURED') ||
    code.includes('NETWORK_ERROR');

  if (isRetryable && attemptCount < MAX_PUSH_ATTEMPTS) {
    const delaySec =
      PUSH_RETRY_BACKOFF_SECONDS[Math.min(Math.max(attemptCount - 1, 0), PUSH_RETRY_BACKOFF_SECONDS.length - 1)];
    const nextRetryAt = new Date(now.getTime() + delaySec * 1000).toISOString();
    return {
      status: 'failed_retryable',
      invalidateToken: false,
      nextRetryAt,
      errorCode: code,
    };
  }

  return {
    status: 'failed_permanent',
    invalidateToken: false,
    nextRetryAt: null,
    errorCode: attemptCount >= MAX_PUSH_ATTEMPTS && isRetryable ? `${code}_RETRY_EXHAUSTED` : code,
  };
}

export interface PushDispatchDeps {
  claimBatch: (limit: number, leaseSeconds: number) => Promise<ClaimedDelivery[]>;
  sendFcm: (token: string, payload: PrivacySafePushPayload) => Promise<ProviderSendResult>;
  sendApns: (
    token: string,
    environment: PushEnvironment,
    payload: PrivacySafePushPayload
  ) => Promise<ProviderSendResult>;
  completeDelivery: (
    deliveryId: string,
    status: 'sent' | 'failed_retryable' | 'failed_permanent' | 'suppressed',
    errorCode: string | null,
    nextRetryAt: string | null,
    invalidateToken: boolean
  ) => Promise<void>;
  now?: () => Date;
}

export interface PushDispatchSummary {
  claimed: number;
  sent: number;
  retryable: number;
  permanentFailed: number;
  tokensInvalidated: number;
  dryRun: boolean;
}

/**
 * Processes one claimed batch using at-least-once semantics (FOR UPDATE SKIP LOCKED + lease).
 */
export async function dispatchClaimedBatch(
  deps: PushDispatchDeps,
  options: {
    limit?: number;
    leaseSeconds?: number;
    dryRun?: boolean;
    canonicalOrigin?: string;
    allowedEnvironments?: readonly PushEnvironment[] | null;
  } = {}
): Promise<PushDispatchSummary> {
  const limit = options.limit ?? 50;
  const leaseSeconds = options.leaseSeconds ?? 120;
  const dryRun = options.dryRun === undefined ? true : Boolean(options.dryRun);
  const canonicalOrigin = resolveCanonicalOrigin(options.canonicalOrigin);
  const allowedEnvs = options.allowedEnvironments ?? null;
  const now = deps.now ? deps.now() : new Date();

  const batch = await deps.claimBatch(limit, leaseSeconds);
  const summary: PushDispatchSummary = {
    claimed: batch.length,
    sent: 0,
    retryable: 0,
    permanentFailed: 0,
    tokensInvalidated: 0,
    dryRun,
  };

  for (const item of batch) {
    // Token was already deleted (e.g., user logged out, banned, or deleted account) before dispatch
    if (!item.token_id || !item.device_token) {
      await deps.completeDelivery(item.delivery_id, 'suppressed', 'TOKEN_GONE', null, false);
      continue;
    }

    const tokenEnv: PushEnvironment = item.environment ?? 'production';
    if (allowedEnvs !== null && !allowedEnvs.includes(tokenEnv)) {
      // Do NOT invalidate the user's device token; suppress safely when restricted to another environment
      await deps.completeDelivery(item.delivery_id, 'suppressed', 'ENV_NOT_ALLOWED', null, false);
      continue;
    }

    const payload = buildPrivacySafePushPayload(item, canonicalOrigin);

    if (dryRun) {
      await deps.completeDelivery(item.delivery_id, 'sent', 'DRY_RUN', null, false);
      summary.sent += 1;
      continue;
    }

    let rawResult: ProviderSendResult;
    try {
      if (item.provider === 'fcm') {
        rawResult = await deps.sendFcm(item.device_token, payload);
      } else {
        rawResult = await deps.sendApns(item.device_token, item.environment ?? 'production', payload);
      }
    } catch {
      rawResult = { httpStatus: 503, errorCode: 'NETWORK_ERROR' };
    }

    const classified = classifyProviderOutcome(item.provider, rawResult, item.attempt_count, now);
    await deps.completeDelivery(
      item.delivery_id,
      classified.status,
      classified.errorCode,
      classified.nextRetryAt,
      classified.invalidateToken
    );

    if (classified.status === 'sent') summary.sent += 1;
    else if (classified.status === 'failed_retryable') summary.retryable += 1;
    else summary.permanentFailed += 1;

    if (classified.invalidateToken) summary.tokensInvalidated += 1;
  }

  return summary;
}
