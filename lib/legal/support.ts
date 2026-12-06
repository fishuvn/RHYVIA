import { getPublicEnv } from '@/lib/env';

/**
 * Verified public repository URL (also satisfies AGPL-3.0-only Corresponding Source link).
 * Never fabricate an operational support email or external portal URL when unconfigured.
 */
export const PUBLIC_SOURCE_REPO_URL = 'https://github.com/fishuvn/RHYVIA';

// Reject whitespace, angle brackets, quotes, mailto query/header/recipient delimiters (?&#,;% ), and control chars.
const SAFE_EMAIL_RE =
  /^[^\s@<>'"?&#,;%\\\u0000-\u001F\u007F]+@[^\s@<>'"?&#,;%\\\u0000-\u001F\u007F]+\.[^\s@<>'"?&#,;%\\\u0000-\u001F\u007F]{2,}$/;
const PLACEHOLDER_CONTACT_RE =
  /example\.(com|org|net|invalid)|placeholder|todo|replace_with|changeme/i;
const RESERVED_TLD_RE = /\.(?:invalid|test|localhost|example)$/i;
const PRIVATE_OR_LOOPBACK_HOST_RE =
  /^(?:localhost|127(?:\.\d{1,3}){3}|10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[0-1])(?:\.\d{1,3}){2}|169\.254(?:\.\d{1,3}){2}|100\.(?:6[4-9]|[7-9]\d|1[0-1]\d|12[0-7])(?:\.\d{1,3}){2}|0(?:\.\d{1,3}){3}|\[?(?:::1|::|fc[0-9a-f]{2}:.*|fd[0-9a-f]{2}:.*|fe[89ab][0-9a-f]:.*|::ffff:.*)\]?)$/i;

export interface SupportContactConfig {
  configured: boolean;
  supportUrl: string | null;
  supportEmail: string | null;
  sourceRepoUrl: string;
  unconfiguredNotice: string;
}

function isDisallowedHost(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase().replace(/\.+$/, '');
  if (!lower || lower.includes('..')) return true;
  if (PRIVATE_OR_LOOPBACK_HOST_RE.test(lower)) return true;
  if (RESERVED_TLD_RE.test(lower)) return true;
  // Require a multi-label public domain name (reject single-label internal hostnames / bare IPv6 literals)
  if (!lower.includes('.') || lower.includes(':')) return true;
  return false;
}

function validateHttpsUrl(raw: string | null): string | null {
  if (!raw || PLACEHOLDER_CONTACT_RE.test(raw)) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
      return null;
    }
    if (isDisallowedHost(parsed.hostname)) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

function validateSupportEmail(raw: string | null): string | null {
  if (!raw || PLACEHOLDER_CONTACT_RE.test(raw)) return null;
  if (!SAFE_EMAIL_RE.test(raw) || raw.length > 254) return null;
  const domain = raw.split('@')[1] ?? '';
  if (isDisallowedHost(domain)) return null;
  if (domain.startsWith('.') || domain.endsWith('.') || domain.startsWith('-') || domain.endsWith('-')) {
    return null;
  }
  return raw;
}

/**
 * Resolves the single documented support contact configuration point:
 * - `NEXT_PUBLIC_SUPPORT_URL`: verified HTTPS support portal URL (optional)
 * - `NEXT_PUBLIC_SUPPORT_EMAIL`: verified operational support email address (optional)
 *
 * When neither is configured, returns `configured: false` with explicit non-claiming
 * status copy so UI degrades gracefully without publishing fake contact addresses.
 */
export function resolveSupportContact(
  source?: Record<string, string | undefined>
): SupportContactConfig {
  const env = getPublicEnv(source);
  const supportUrl = validateHttpsUrl(env.supportUrl);
  const supportEmail = validateSupportEmail(env.supportEmail);
  const configured = supportUrl !== null || supportEmail !== null;

  return {
    configured,
    supportUrl,
    supportEmail,
    sourceRepoUrl: PUBLIC_SOURCE_REPO_URL,
    unconfiguredNotice:
      'A dedicated operational support email or help portal has not been configured for this pre-release deployment yet. For software bug reports or source-code inquiries, use the public GitHub repository below.',
  };
}
