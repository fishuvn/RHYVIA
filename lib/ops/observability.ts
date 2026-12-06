/**
 * Edge-portable operational observability helpers:
 * - Sanitized correlation IDs (`X-Request-Id`)
 * - Strict secret/PII-redacting single-line structured JSON logs
 *
 * Zero Node-only dependencies so it stays Vercel Edge + Cloudflare OpenNext compatible.
 */

export const REQUEST_ID_HEADER = 'X-Request-Id';

const SAFE_REQUEST_ID_RE = /^[A-Za-z0-9._:-]{4,128}$/;
const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]/g;

const SENSITIVE_KEY_FRAGMENTS = [
  'password',
  'passwd',
  'secret',
  'token',
  'authorization',
  'cookie',
  'apikey',
  'servicerole',
  'privatekey',
  'signedurl',
  'presigned',
  'email',
  'phone',
  'clientip',
  'remoteip',
  'latitude',
  'longitude',
] as const;

const SENSITIVE_EXACT_KEYS = new Set(['ip', 'lat', 'lng', 'lon', 'auth', 'key']);

const JWT_RE = /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g;
const BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const SUPABASE_KEY_RE = /\bsb_(?:secret|publishable)_[A-Za-z0-9_-]{8,}/g;
const SIGV4_PARAM_RE = /(?:X-Amz-(?:Signature|Credential|Security-Token))=[^&\s"']+/gi;
const URI_CREDENTIAL_RE = /(?<=\b[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:)[^@\s/]+(?=@)/gi;
const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;

const MAX_LOG_STRING_LENGTH = 240;

export type OpsLogLevel = 'info' | 'warn' | 'error';

/**
 * Resolves a safe correlation ID preferring platform-injected edge trace headers
 * (`x-vercel-id`, `cf-ray`) before caller `x-request-id`, or generates a fresh UUIDv4.
 * Rejects malformed/control-character values to prevent header/log injection.
 */
export function resolveRequestId(request?: Request | null): string {
  if (request) {
    for (const headerName of ['x-vercel-id', 'cf-ray', 'x-request-id']) {
      const raw = request.headers.get(headerName)?.trim();
      if (raw && SAFE_REQUEST_ID_RE.test(raw)) {
        return raw;
      }
    }
  }
  return crypto.randomUUID();
}

function isSensitiveKey(key: string): boolean {
  const compact = key.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!compact) return false;
  if (SENSITIVE_EXACT_KEYS.has(compact)) return true;
  return SENSITIVE_KEY_FRAGMENTS.some((fragment) => compact.includes(fragment));
}

export function sanitizeLogString(raw: string): string {
  const cleaned = raw
    .replace(CONTROL_CHARS_RE, ' ')
    .replace(JWT_RE, '[REDACTED_JWT]')
    .replace(BEARER_RE, 'Bearer [REDACTED]')
    .replace(SUPABASE_KEY_RE, '[REDACTED_KEY]')
    .replace(SIGV4_PARAM_RE, '[REDACTED_SIGV4]')
    .replace(URI_CREDENTIAL_RE, '[REDACTED_CRED]')
    .replace(EMAIL_RE, '[REDACTED_EMAIL]')
    .trim();
  if (cleaned.length <= MAX_LOG_STRING_LENGTH) {
    return cleaned;
  }
  return `${cleaned.slice(0, MAX_LOG_STRING_LENGTH)}...[truncated]`;
}

export function sanitizeLogFields(
  fields: Record<string, unknown>
): Record<string, string | number | boolean | null> {
  const out: Record<string, string | number | boolean | null> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    if (isSensitiveKey(key)) {
      out[key] = '[REDACTED]';
      continue;
    }
    if (value === null || typeof value === 'boolean') {
      out[key] = value;
      continue;
    }
    if (typeof value === 'number') {
      out[key] = Number.isFinite(value) ? value : null;
      continue;
    }
    if (typeof value === 'string') {
      out[key] = sanitizeLogString(value);
      continue;
    }
    if (value instanceof Error) {
      out[key] = sanitizeLogString(value.name || 'Error');
      continue;
    }
    out[key] = '[OMITTED_OBJECT]';
  }
  return out;
}

/**
 * Extracts a safe, bounded error code from an unknown error object without
 * leaking raw SQL queries, stack traces, or credential strings.
 */
export function extractSafeErrorCode(error: unknown, fallback = 'UNKNOWN_ERROR'): string {
  if (!error) return fallback;
  if (typeof error === 'object') {
    const rec = error as { code?: unknown; name?: unknown; status?: unknown };
    if (typeof rec.code === 'string' && /^[A-Za-z0-9_:-]{1,64}$/.test(rec.code)) {
      return rec.code;
    }
    if (typeof rec.name === 'string' && /^[A-Za-z0-9_:-]{1,64}$/.test(rec.name)) {
      return rec.name;
    }
    if (typeof rec.status === 'number' && Number.isInteger(rec.status)) {
      return `HTTP_${rec.status}`;
    }
  }
  return fallback;
}

/**
 * Emits a single-line structured JSON operational log with mandatory secret/PII redaction.
 */
export function logOpsEvent(
  level: OpsLogLevel,
  event: string,
  fields: Record<string, unknown> = {}
): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    ...sanitizeLogFields(fields),
    ts: new Date().toISOString(),
    level,
    service: 'rhyvia-web',
    event: sanitizeLogString(event),
  };

  const line = JSON.stringify(payload);
  if (level === 'error') {
    console.error(line);
  } else if (level === 'warn') {
    console.warn(line);
  } else {
    console.info(line);
  }
  return payload;
}
