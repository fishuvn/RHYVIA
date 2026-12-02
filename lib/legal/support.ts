import { getPublicEnv } from '@/lib/env';

/**
 * Verified public repository URL (also satisfies AGPL-3.0-only Corresponding Source link).
 * Never fabricate an operational support email or external portal URL when unconfigured.
 */
export const PUBLIC_SOURCE_REPO_URL = 'https://github.com/fishuvn/RHYVIA';

const SAFE_EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const PLACEHOLDER_CONTACT_RE = /example\.(com|org|net|invalid)|placeholder|todo|replace_with|changeme/i;

export interface SupportContactConfig {
  configured: boolean;
  supportUrl: string | null;
  supportEmail: string | null;
  sourceRepoUrl: string;
  unconfiguredNotice: string;
}

function validateHttpsUrl(raw: string | null): string | null {
  if (!raw || PLACEHOLDER_CONTACT_RE.test(raw)) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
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
