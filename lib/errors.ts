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

interface SupabaseLikeError {
  code?: string | null;
  message?: string | null;
}

export function mapSupabaseActionError(
  context: string,
  error: SupabaseLikeError | null | undefined,
  fallbackMessage: string
): ActionResult<never> {
  const code = error?.code ?? '';
  const msg = error?.message ?? '';

  if (code === 'PGRST116' || msg.includes('NOT_FOUND') || msg.includes('CABINET_NOT_FOUND')) {
    return fail('NOT_FOUND', 'The requested item could not be found.');
  }
  if (msg.includes('STALE_REVISION')) {
    return fail(
      'CONFLICT',
      'This venue was modified since this request was submitted. Review the latest state or confirm Force Apply.'
    );
  }
  if (msg.includes('ALREADY_REVIEWED')) {
    return fail('CONFLICT', 'This request has already been reviewed.');
  }
  if (msg.includes('COOLDOWN_ACTIVE')) {
    return fail(
      'RATE_LIMITED',
      'You already confirmed this cabinet recently. Please wait 15 minutes before confirming again.'
    );
  }
  if (msg.includes('RATE_LIMITED')) {
    return fail('RATE_LIMITED', 'You are performing this action too quickly. Please wait a moment and try again.');
  }
  if (msg.includes('INVALID_PARENT_POST') || msg.includes('PARENT_THREAD_MISMATCH')) {
    return fail('VALIDATION_ERROR', 'The reply you are responding to is unavailable.');
  }
  if (msg.includes('CANNOT_BAN_SELF')) {
    return fail('FORBIDDEN', 'Admins cannot ban or demote their own account.');
  }
  if (msg.includes('CABINET_VENUE_MISMATCH')) {
    return fail('VALIDATION_ERROR', 'Selected cabinet does not belong to this venue.');
  }
  if (msg.includes('REVIEW_NOTE_REQUIRED')) {
    return fail('VALIDATION_ERROR', 'Provide a review note of at least 3 characters.');
  }
  if (msg.includes('MEDIA_NOT_ACTIVE')) {
    return fail('CONFLICT', 'This media asset is no longer active and cannot be attached.');
  }
  if (msg.includes('INVALID_MEDIA_PURPOSE') || msg.includes('INVALID_MEDIA_ENTITY_BINDING')) {
    return fail('VALIDATION_ERROR', 'This media asset cannot be attached to the requested item.');
  }
  if (msg.includes('FORBIDDEN') || code === '42501') {
    return fail('FORBIDDEN', 'You do not have permission to perform this action.');
  }
  if (code === '23505') {
    return fail('CONFLICT', 'A matching record already exists.');
  }

  console.error(`[${context}] Supabase error:`, { code, message: msg });
  return fail('INTERNAL_ERROR', fallbackMessage);
}
