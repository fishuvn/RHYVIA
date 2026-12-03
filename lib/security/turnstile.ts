import { createHash } from 'node:crypto';

export type TurnstileAction = 'login' | 'register' | 'reset_password' | 'problem_report';

export type TurnstileFailureReason =
  | 'TURNSTILE_MISCONFIGURED'
  | 'TURNSTILE_MISSING_TOKEN'
  | 'TURNSTILE_MALFORMED_TOKEN'
  | 'TURNSTILE_REPLAY'
  | 'TURNSTILE_TIMEOUT'
  | 'TURNSTILE_UPSTREAM_ERROR'
  | 'TURNSTILE_REJECTED'
  | 'TURNSTILE_ACTION_MISMATCH'
  | 'TURNSTILE_HOSTNAME_MISMATCH'
  | 'TURNSTILE_EXPIRED';

export type TurnstileVerificationResult =
  | { ok: true; skipped?: boolean; hostname?: string; action?: string }
  | { ok: false; reason: TurnstileFailureReason; message: string; status: number };

export interface TurnstileConfig {
  enforced: boolean;
  configured: boolean;
  siteKey: string | null;
  secretKey: string | null;
  allowedHostnames: ReadonlySet<string>;
  timeoutMs: number;
  maxTokenAgeSeconds: number;
  configError: string | null;
}

const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const MAX_TOKEN_LENGTH = 2048;
const TOKEN_CHAR_PATTERN = /^[A-Za-z0-9._-]+$/;
const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_MAX_TOKEN_AGE_SECONDS = 300;
const MAX_FUTURE_CLOCK_SKEW_SECONDS = 60;
const MAX_REPLAY_ENTRIES = 10_000;
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

// Process-local replay cache (keyed by SHA-256 hash of token — never raw token)
const consumedTokenHashes = new Map<string, number>();

function clean(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function parseHostnameFromUrl(raw: string | undefined): string | null {
  const value = clean(raw);
  if (!value) return null;
  try {
    return new URL(value).hostname.toLowerCase();
  } catch {
    return null;
  }
}

function isProductionRuntime(env: Record<string, string | undefined>): boolean {
  if (env.NODE_ENV !== 'production') return false;
  if (env.VERCEL === '1') return true;
  const siteUrl = clean(env.NEXT_PUBLIC_SITE_URL);
  return Boolean(siteUrl && siteUrl.startsWith('https://'));
}

export function resolveTurnstileConfig(
  env: Record<string, string | undefined> = process.env
): TurnstileConfig {
  const siteKey = clean(env.NEXT_PUBLIC_TURNSTILE_SITE_KEY);
  const secretKey = clean(env.CLOUDFLARE_TURNSTILE_SECRET_KEY);
  const explicitEnforce = clean(env.RHYVIA_TURNSTILE_ENFORCE)?.toLowerCase();
  const isProd = isProductionRuntime(env);

  const anyCredentialPresent = Boolean(siteKey || secretKey);
  const enforced =
    explicitEnforce === 'true'
      ? true
      : explicitEnforce === 'false'
        ? false
        : isProd || anyCredentialPresent;

  const rawHostnames = clean(env.CLOUDFLARE_TURNSTILE_ALLOWED_HOSTNAMES);
  const hostList = rawHostnames
    ? rawHostnames
        .split(',')
        .map((h) => h.trim().toLowerCase())
        .filter(Boolean)
    : [];

  if (hostList.length === 0) {
    const siteHost = parseHostnameFromUrl(env.NEXT_PUBLIC_SITE_URL);
    if (siteHost) {
      hostList.push(siteHost);
    }
  }

  // Never allow loopback hostnames in production deployments
  const filteredHosts = isProd
    ? hostList.filter((host) => !LOOPBACK_HOSTS.has(host))
    : hostList;

  const allowedHostnames = new Set(filteredHosts);

  const timeoutRaw = Number.parseInt(clean(env.CLOUDFLARE_TURNSTILE_TIMEOUT_MS) ?? '', 10);
  const timeoutMs =
    Number.isFinite(timeoutRaw) && timeoutRaw >= 1000 && timeoutRaw <= 15_000
      ? timeoutRaw
      : DEFAULT_TIMEOUT_MS;

  let configError: string | null = null;
  if (enforced) {
    if (!siteKey || !secretKey) {
      configError =
        'Turnstile protection is enforced but NEXT_PUBLIC_TURNSTILE_SITE_KEY or CLOUDFLARE_TURNSTILE_SECRET_KEY is missing.';
    } else if (allowedHostnames.size === 0) {
      configError =
        'Turnstile protection is enforced but no valid non-loopback hostname is configured in CLOUDFLARE_TURNSTILE_ALLOWED_HOSTNAMES or NEXT_PUBLIC_SITE_URL.';
    }
  }

  return {
    enforced,
    configured: Boolean(siteKey && secretKey && allowedHostnames.size > 0),
    siteKey,
    secretKey,
    allowedHostnames,
    timeoutMs,
    maxTokenAgeSeconds: DEFAULT_MAX_TOKEN_AGE_SECONDS,
    configError,
  };
}

function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

function pruneConsumedTokens(nowMs: number, maxAgeMs: number): void {
  for (const [digest, expiresAt] of consumedTokenHashes.entries()) {
    if (expiresAt <= nowMs) {
      consumedTokenHashes.delete(digest);
    }
  }
  while (consumedTokenHashes.size >= MAX_REPLAY_ENTRIES) {
    const oldest = consumedTokenHashes.keys().next().value;
    if (!oldest) break;
    consumedTokenHashes.delete(oldest);
  }
  void maxAgeMs;
}

export function resetTurnstileReplayCacheForTests(): void {
  consumedTokenHashes.clear();
}

export function extractTrustedClientIp(headerGetter: {
  get(name: string): string | null;
}): string | undefined {
  const cfIp = headerGetter.get('cf-connecting-ip')?.trim();
  if (cfIp && cfIp.length <= 64) return cfIp;

  const vercelIp = headerGetter.get('x-vercel-forwarded-for')?.split(',')[0]?.trim();
  if (vercelIp && vercelIp.length <= 64) return vercelIp;

  const xff = headerGetter.get('x-forwarded-for')?.split(',')[0]?.trim();
  if (xff && xff.length <= 64) return xff;

  return undefined;
}

interface SiteverifyPayload {
  success?: unknown;
  challenge_ts?: unknown;
  hostname?: unknown;
  action?: unknown;
  'error-codes'?: unknown;
}

export interface VerifyTurnstileInput {
  token: string | null | undefined;
  expectedAction: TurnstileAction;
  clientIp?: string;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

/**
 * Verifies a Cloudflare Turnstile response token server-side via Siteverify.
 *
 * Security invariants:
 * - Fail-closed when enforced and misconfigured (never silently skips in production).
 * - Validates token syntax, single-use replay hash, upstream HTTP 200 + JSON schema,
 *   `success === true`, exact `action`, exact allowlisted `hostname`, and 300s expiry.
 * - Never logs secrets or raw Turnstile tokens.
 */
export async function verifyTurnstileToken(
  input: VerifyTurnstileInput
): Promise<TurnstileVerificationResult> {
  const config = resolveTurnstileConfig(input.env ?? process.env);

  if (!config.enforced) {
    return { ok: true, skipped: true };
  }

  if (config.configError || !config.secretKey) {
    return {
      ok: false,
      reason: 'TURNSTILE_MISCONFIGURED',
      message: 'Bot verification is temporarily unavailable. Please try again later.',
      status: 503,
    };
  }

  const rawToken = typeof input.token === 'string' ? input.token.trim() : '';
  if (!rawToken) {
    return {
      ok: false,
      reason: 'TURNSTILE_MISSING_TOKEN',
      message: 'Complete the security check and try again.',
      status: 400,
    };
  }

  if (rawToken.length > MAX_TOKEN_LENGTH || !TOKEN_CHAR_PATTERN.test(rawToken)) {
    return {
      ok: false,
      reason: 'TURNSTILE_MALFORMED_TOKEN',
      message: 'Security verification token is invalid. Please retry.',
      status: 400,
    };
  }

  const nowMs = (input.now ?? Date.now)();
  const maxAgeMs = config.maxTokenAgeSeconds * 1000;
  pruneConsumedTokens(nowMs, maxAgeMs);

  const tokenDigest = hashToken(rawToken);
  const existingExpiry = consumedTokenHashes.get(tokenDigest);
  if (existingExpiry !== undefined && existingExpiry > nowMs) {
    return {
      ok: false,
      reason: 'TURNSTILE_REPLAY',
      message: 'Security verification already used. Please complete a fresh check.',
      status: 403,
    };
  }

  // Reserve hash immediately to prevent concurrent replay races inside the same isolate
  consumedTokenHashes.set(tokenDigest, nowMs + maxAgeMs);

  const body = new URLSearchParams({
    secret: config.secretKey,
    response: rawToken,
  });
  if (input.clientIp && input.clientIp.trim().length > 0) {
    body.set('remoteip', input.clientIp.trim().slice(0, 64));
  }

  const fetchFn = input.fetchImpl ?? fetch;
  let payload: SiteverifyPayload;

  try {
    const response = await fetchFn(SITEVERIFY_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: body.toString(),
      signal: AbortSignal.timeout(config.timeoutMs),
      cache: 'no-store',
    });

    if (!response.ok) {
      return {
        ok: false,
        reason: 'TURNSTILE_UPSTREAM_ERROR',
        message: 'Could not verify the security check. Please try again.',
        status: 503,
      };
    }

    payload = (await response.json()) as SiteverifyPayload;
  } catch (err) {
    const errName =
      typeof err === 'object' && err !== null && 'name' in err
        ? String((err as { name: unknown }).name)
        : '';
    const isTimeout = errName === 'TimeoutError' || errName === 'AbortError';
    return {
      ok: false,
      reason: isTimeout ? 'TURNSTILE_TIMEOUT' : 'TURNSTILE_UPSTREAM_ERROR',
      message: 'Security verification timed out. Please try again.',
      status: 503,
    };
  }

  const errorCodes = Array.isArray(payload['error-codes'])
    ? payload['error-codes'].filter((c): c is string => typeof c === 'string')
    : [];

  if (payload.success !== true) {
    if (errorCodes.includes('timeout-or-duplicate')) {
      return {
        ok: false,
        reason: 'TURNSTILE_REPLAY',
        message: 'Security check expired or was already used. Please try again.',
        status: 403,
      };
    }
    return {
      ok: false,
      reason: 'TURNSTILE_REJECTED',
      message: 'Security verification failed. Please complete the check and try again.',
      status: 403,
    };
  }

  const hostname =
    typeof payload.hostname === 'string' ? payload.hostname.trim().toLowerCase() : '';
  if (!hostname || !config.allowedHostnames.has(hostname)) {
    return {
      ok: false,
      reason: 'TURNSTILE_HOSTNAME_MISMATCH',
      message: 'Security verification failed hostname validation.',
      status: 403,
    };
  }

  const action = typeof payload.action === 'string' ? payload.action.trim() : '';
  if (action !== input.expectedAction) {
    return {
      ok: false,
      reason: 'TURNSTILE_ACTION_MISMATCH',
      message: 'Security verification action mismatch. Please reload and try again.',
      status: 403,
    };
  }

  const challengeTsRaw = typeof payload.challenge_ts === 'string' ? payload.challenge_ts : '';
  const challengeTsMs = Date.parse(challengeTsRaw);
  if (!Number.isFinite(challengeTsMs)) {
    return {
      ok: false,
      reason: 'TURNSTILE_EXPIRED',
      message: 'Security verification timestamp is invalid. Please try again.',
      status: 403,
    };
  }

  const ageSeconds = (nowMs - challengeTsMs) / 1000;
  if (ageSeconds > config.maxTokenAgeSeconds || ageSeconds < -MAX_FUTURE_CLOCK_SKEW_SECONDS) {
    return {
      ok: false,
      reason: 'TURNSTILE_EXPIRED',
      message: 'Security check expired. Please complete a fresh check.',
      status: 403,
    };
  }

  return { ok: true, hostname, action };
}
