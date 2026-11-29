import type { UserRole } from '@/lib/auth/route-policy';

export type ErrorCode =
  | 'UNCONFIGURED'
  | 'UNAUTHENTICATED'
  | 'SUSPENDED'
  | 'FORBIDDEN'
  | 'VALIDATION_ERROR'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'RATE_LIMITED'
  | 'INTERNAL_ERROR';

export type ActionResult<T = undefined> =
  | { ok: true; data: T }
  | {
      ok: false;
      code: ErrorCode;
      message: string;
      fieldErrors?: Record<string, string[]>;
    };

export function ok<T>(data: T): ActionResult<T> {
  return { ok: true, data };
}

export function fail(
  code: ErrorCode,
  message: string,
  fieldErrors?: Record<string, string[]>
): ActionResult<never> {
  return fieldErrors ? { ok: false, code, message, fieldErrors } : { ok: false, code, message };
}

export interface AuthGuardProfile {
  id: string;
  role: UserRole;
  is_banned: boolean;
}

export function checkWritePermission(
  profile: AuthGuardProfile | null,
  requiredRole?: 'moderator' | 'admin'
): ActionResult<AuthGuardProfile> {
  if (!profile) {
    return fail('UNAUTHENTICATED', 'Sign in to continue.');
  }
  if (profile.is_banned) {
    return fail('SUSPENDED', 'Your account is suspended and cannot perform write actions.');
  }
  if (requiredRole === 'admin' && profile.role !== 'admin') {
    return fail('FORBIDDEN', 'Admin permissions are required for this action.');
  }
  if (
    requiredRole === 'moderator' &&
    profile.role !== 'moderator' &&
    profile.role !== 'admin'
  ) {
    return fail('FORBIDDEN', 'Moderator permissions are required for this action.');
  }
  return ok(profile);
}
