import { normalizeRoutePathname } from '@/lib/auth/route-policy';

export const PASSWORD_RESET_PATH = '/auth/reset-password';

export type RecoveryLinkError = 'expired' | 'invalid' | 'missing';

export type RecoveryCallbackErrorCode = 'recovery_link_expired' | 'recovery_link_invalid';

export function buildPasswordRecoveryRedirectUrl(origin: string): string {
  return `${origin}/auth/callback?next=${encodeURIComponent(PASSWORD_RESET_PATH)}`;
}

export function buildRecoveryCallbackUrl(params: {
  code: string;
  flowId?: string | null;
}): string {
  const search = new URLSearchParams();
  search.set('code', params.code);
  search.set('next', PASSWORD_RESET_PATH);
  const trimmedFlowId = params.flowId?.trim();
  if (trimmedFlowId) {
    search.set('sb_flow_id', trimmedFlowId);
  }
  return `/auth/callback?${search.toString()}`;
}

export function isPasswordRecoveryPath(path: string | null | undefined): boolean {
  if (!path) return false;
  const trimmed = path.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('\\')) {
    return false;
  }
  try {
    const parsed = new URL(trimmed, 'https://rhyvia.local');
    if (parsed.origin !== 'https://rhyvia.local') {
      return false;
    }
    return normalizeRoutePathname(parsed.pathname) === PASSWORD_RESET_PATH;
  } catch {
    return false;
  }
}

export function classifyRecoveryError(params: {
  error?: string | null;
  errorCode?: string | null;
  errorDescription?: string | null;
}): RecoveryLinkError | null {
  const error = params.error?.trim().toLowerCase() ?? '';
  const errorCode = params.errorCode?.trim().toLowerCase() ?? '';
  const errorDescription = params.errorDescription?.trim().toLowerCase() ?? '';

  if (!error && !errorCode) {
    return null;
  }

  if (
    error === 'recovery_link_expired' ||
    errorCode === 'otp_expired' ||
    errorDescription.includes('expired')
  ) {
    return 'expired';
  }

  return 'invalid';
}

export function classifyCallbackExchangeError(
  error: { code?: string | null; message?: string | null } | null | undefined
): RecoveryCallbackErrorCode {
  const code = error?.code?.trim().toLowerCase() ?? '';
  const message = error?.message?.trim().toLowerCase() ?? '';

  if (code === 'otp_expired' || message.includes('expired')) {
    return 'recovery_link_expired';
  }

  return 'recovery_link_invalid';
}

export function mapPasswordUpdateError(
  error: { code?: string | null; message?: string | null } | null | undefined
): { message: string; requiresNewLink: boolean } {
  const code = error?.code?.trim().toLowerCase() ?? '';
  const message = error?.message?.trim().toLowerCase() ?? '';

  if (code === 'same_password' || message.includes('different from the old password')) {
    return {
      message: 'Choose a new password that is different from your previous password.',
      requiresNewLink: false,
    };
  }

  if (code === 'weak_password' || message.includes('password should be at least')) {
    return {
      message:
        'Password does not meet security requirements. Choose a stronger password of at least 8 characters.',
      requiresNewLink: false,
    };
  }

  return {
    message:
      'Could not update password. Your recovery link may have expired or already been used — request a new reset link and try again.',
    requiresNewLink: true,
  };
}
