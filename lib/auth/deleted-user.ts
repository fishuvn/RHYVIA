import type { UserRole } from '@/lib/auth/route-policy';

export const DELETED_USER_DISPLAY_NAME = 'Deleted User';
export const DELETED_USER_HANDLE = 'deleted-user';

export interface DeletedSafeAuthorSummary {
  id: string;
  username: string;
  display_name: string | null;
  role: UserRole;
  is_deleted?: boolean;
}

/**
 * Formats an optional profile username for display.
 * Returns "Deleted User" (without @ prefix) when the user's account was removed.
 */
export function formatAuthorAttribution(username: string | null | undefined): string {
  const cleaned = username?.trim();
  if (!cleaned) {
    return DELETED_USER_DISPLAY_NAME;
  }
  return `@${cleaned}`;
}

/**
 * Produces a consistent fallback author object when a joined profile is null
 * after an account deletion set the foreign key to NULL (ON DELETE SET NULL).
 */
export function makeDeletedAuthorSummary(): DeletedSafeAuthorSummary {
  return {
    id: '',
    username: DELETED_USER_HANDLE,
    display_name: DELETED_USER_DISPLAY_NAME,
    role: 'user',
    is_deleted: true,
  };
}

/**
 * Null-safe ownership check preventing `null === null` from ever granting
 * edit/delete controls to an unauthenticated viewer on deleted-user rows.
 */
export function isOwnedByCurrentUser(
  currentUserId: string | null | undefined,
  ownerId: string | null | undefined
): boolean {
  return Boolean(currentUserId) && Boolean(ownerId) && currentUserId === ownerId;
}
