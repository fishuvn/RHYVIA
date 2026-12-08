'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { CACHE_TAGS, invalidatePublicTags } from '@/lib/cache/public-cache';
import { createServerSupabaseClient, getCurrentUserWithProfile } from '@/lib/supabase/server';
import { resolveRequestOrigin } from '@/lib/auth/origin';
import {
  checkWritePermission,
  fail,
  mapSupabaseActionError,
  ok,
  type ActionResult,
} from '@/lib/errors';
import { createConfiguredMediaService } from '@/lib/media/supabase-repository';
import { isSafeMediaHttpsUrl } from '@/lib/media/validation';
import { profileUpdateSchema } from '@/lib/validation/schemas';

const passwordUpdateSchema = z
  .object({
    newPassword: z.string().min(8, 'Password must be at least 8 characters.').max(128),
    confirmPassword: z.string().min(8, 'Confirm your new password.').max(128),
  })
  .refine((data) => data.newPassword === data.confirmPassword, {
    message: 'Passwords do not match.',
    path: ['confirmPassword'],
  });

export async function updateProfileAction(
  _prev: ActionResult<{ updated: boolean }> | null,
  formData: FormData
): Promise<ActionResult<{ updated: boolean }>> {
  const { profile } = await getCurrentUserWithProfile();
  const guard = checkWritePermission(profile);
  if (!guard.ok) return guard;

  const rawCountry = String(formData.get('homeCountry') ?? '').trim().toUpperCase();
  const rawDisplayName = String(formData.get('displayName') ?? '').trim();
  const rawBio = String(formData.get('bio') ?? '').trim();

  const parsed = profileUpdateSchema.safeParse({
    username: String(formData.get('username') ?? '').trim(),
    displayName: rawDisplayName.length > 0 ? rawDisplayName : null,
    bio: rawBio.length > 0 ? rawBio : null,
    homeCountry: rawCountry.length > 0 ? rawCountry : null,
  });

  if (!parsed.success) {
    return fail(
      'VALIDATION_ERROR',
      'Check your profile fields.',
      parsed.error.flatten().fieldErrors
    );
  }

  const supabase = await createServerSupabaseClient();
  if (!supabase) {
    return fail('UNCONFIGURED', 'Supabase is not configured.');
  }

  const { error } = await supabase
    .from('profiles')
    .update({
      username: parsed.data.username,
      display_name: parsed.data.displayName ?? null,
      bio: parsed.data.bio ?? null,
      home_country: parsed.data.homeCountry ?? null,
    })
    .eq('id', guard.data.id);

  if (error) {
    if (error.code === '23505') {
      return fail('CONFLICT', 'That username is already taken.', {
        username: ['Choose a different username.'],
      });
    }
    return mapSupabaseActionError('updateProfileAction', error, 'Could not update profile.');
  }

  const identityChanged =
    parsed.data.username !== profile?.username ||
    (parsed.data.displayName ?? null) !== (profile?.display_name ?? null);
  if (identityChanged) {
    invalidatePublicTags([
      CACHE_TAGS.FORUM_THREADS,
      CACHE_TAGS.FORUM_ALL,
      CACHE_TAGS.VENUES,
    ]);
  }

  revalidatePath('/profile');
  revalidatePath('/', 'layout');
  return ok({ updated: true });
}

export async function updatePasswordAction(
  _prev: ActionResult<{ updated: boolean }> | null,
  formData: FormData
): Promise<ActionResult<{ updated: boolean }>> {
  const { user } = await getCurrentUserWithProfile();
  if (!user) {
    return fail('UNAUTHENTICATED', 'Sign in to update your password.');
  }

  const parsed = passwordUpdateSchema.safeParse({
    newPassword: String(formData.get('newPassword') ?? ''),
    confirmPassword: String(formData.get('confirmPassword') ?? ''),
  });

  if (!parsed.success) {
    return fail(
      'VALIDATION_ERROR',
      parsed.error.issues[0]?.message ?? 'Check your password fields.',
      parsed.error.flatten().fieldErrors
    );
  }

  const supabase = await createServerSupabaseClient();
  if (!supabase) {
    return fail('UNCONFIGURED', 'Supabase is not configured.');
  }

  const { error } = await supabase.auth.updateUser({
    password: parsed.data.newPassword,
  });

  if (error) {
    console.error('[updatePasswordAction] error:', error.message);
    return fail('VALIDATION_ERROR', 'Could not update password. Try signing in again first.');
  }

  return ok({ updated: true });
}

export async function signOutAllSessionsAction(): Promise<void> {
  const supabase = await createServerSupabaseClient();
  if (supabase) {
    try {
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (user) {
        // Purge caller's registered device push tokens before global session revocation
        // (permitted by device_push_tokens_delete_own RLS). Fail gracefully if table is absent.
        const { error: tokenErr } = await supabase
          .from('device_push_tokens')
          .delete()
          .eq('user_id', user.id);
        if (tokenErr && tokenErr.code !== '42P01' && tokenErr.code !== 'PGRST205') {
          console.error('[signOutAllSessionsAction] push token cleanup error:', tokenErr.message);
        }
      }
    } catch {
      // Never block global sign-out on transient push-token cleanup errors.
    }
    await supabase.auth.signOut({ scope: 'global' });
  }
  revalidatePath('/', 'layout');
  redirect('/auth/login');
}

export async function linkOAuthIdentityAction(
  provider: 'discord' | 'google'
): Promise<ActionResult<{ url: string }>> {
  const { user } = await getCurrentUserWithProfile();
  if (!user) {
    return fail('UNAUTHENTICATED', 'Sign in to link external services.');
  }

  const supabase = await createServerSupabaseClient();
  if (!supabase) {
    return fail('UNCONFIGURED', 'Supabase is not configured.');
  }

  const origin = await resolveRequestOrigin();
  const { data, error } = await supabase.auth.linkIdentity({
    provider,
    options: {
      redirectTo: `${origin}/auth/callback?next=${encodeURIComponent('/profile?tab=linked')}`,
    },
  });

  if (error || !data.url) {
    console.error('[linkOAuthIdentityAction] error:', error?.message);
    return fail(
      'INTERNAL_ERROR',
      `Could not link ${provider === 'discord' ? 'Discord' : 'Google'}. Ensure the provider and Manual Linking are enabled in Supabase Auth settings.`
    );
  }

  redirect(data.url);
}

export async function unlinkIdentityAction(
  identityId: string
): Promise<ActionResult<{ unlinked: boolean }>> {
  const supabase = await createServerSupabaseClient();
  if (!supabase) {
    return fail('UNCONFIGURED', 'Supabase is not configured.');
  }

  const {
    data: { user },
    error: userErr,
  } = await supabase.auth.getUser();

  if (userErr || !user) {
    return fail('UNAUTHENTICATED', 'Sign in to manage linked services.');
  }

  const identities = user.identities ?? [];
  if (identities.length < 2) {
    return fail(
      'CONFLICT',
      'You must keep at least one sign-in method linked so you are not locked out.'
    );
  }

  const target = identities.find((id) => id.identity_id === identityId || id.id === identityId);
  if (!target) {
    return fail('NOT_FOUND', 'Linked service not found.');
  }

  const { error } = await supabase.auth.unlinkIdentity(target);
  if (error) {
    console.error('[unlinkIdentityAction] error:', error.message);
    return fail('INTERNAL_ERROR', 'Could not unlink this service. Try again shortly.');
  }

  revalidatePath('/profile');
  return ok({ unlinked: true });
}

const avatarUpdateSchema = z.object({
  mediaId: z.string().uuid(),
  avatarUrl: z.string().trim().min(1).max(500).refine(isSafeMediaHttpsUrl, {
    message: 'Avatar URL must be a valid HTTPS URL.',
  }),
});

export async function updateProfileAvatarAction(input: {
  mediaId: string;
  avatarUrl: string;
}): Promise<ActionResult<{ avatarUrl: string }>> {
  const { profile } = await getCurrentUserWithProfile();
  const guard = checkWritePermission(profile);
  if (!guard.ok) return guard;

  const parsed = avatarUpdateSchema.safeParse(input);
  if (!parsed.success) {
    return fail('VALIDATION_ERROR', 'Invalid avatar media reference.');
  }

  const supabase = await createServerSupabaseClient();
  if (!supabase) {
    return fail('UNCONFIGURED', 'Supabase is not configured.');
  }

  const { data: mediaRecord, error: mediaErr } = await supabase
    .from('media_objects')
    .select('id, owner_id, purpose, status, deletion_status, variants')
    .eq('id', parsed.data.mediaId)
    .maybeSingle<{
      id: string;
      owner_id: string | null;
      purpose: string;
      status: string;
      deletion_status: string;
      variants?: Record<string, string> | null;
    }>();

  if (mediaErr) {
    return mapSupabaseActionError('updateProfileAvatarAction', mediaErr, 'Could not verify avatar media.');
  }
  if (!mediaRecord || mediaRecord.owner_id !== guard.data.id) {
    return fail('FORBIDDEN', 'You can only assign avatar media that you own.');
  }
  if (
    mediaRecord.purpose !== 'avatar' ||
    mediaRecord.status !== 'ready' ||
    mediaRecord.deletion_status !== 'active'
  ) {
    return fail('VALIDATION_ERROR', 'Avatar media must be finalized and active before assignment.');
  }

  const verifiedVariants = Object.values(mediaRecord.variants ?? {}).filter(
    (v): v is string => typeof v === 'string' && v.length > 0
  );
  const canonicalAvatarUrl =
    mediaRecord.variants?.thumb ??
    mediaRecord.variants?.card ??
    (verifiedVariants.includes(parsed.data.avatarUrl) ? parsed.data.avatarUrl : null) ??
    (verifiedVariants.length === 0 ? parsed.data.avatarUrl : null);

  if (!canonicalAvatarUrl || !isSafeMediaHttpsUrl(canonicalAvatarUrl)) {
    return fail('VALIDATION_ERROR', 'Avatar URL does not match verified media record.');
  }

  const { data: current } = await supabase
    .from('profiles')
    .select('avatar_media_id')
    .eq('id', guard.data.id)
    .maybeSingle<{ avatar_media_id?: string | null }>();

  const { error } = await supabase
    .from('profiles')
    .update({
      avatar_url: canonicalAvatarUrl,
      avatar_media_id: mediaRecord.id,
    })
    .eq('id', guard.data.id);

  if (error) {
    return mapSupabaseActionError('updateProfileAvatarAction', error, 'Could not save avatar.');
  }

  if (current?.avatar_media_id && current.avatar_media_id !== mediaRecord.id) {
    const configured = createConfiguredMediaService();
    if (configured.ok) {
      await configured.service.deleteMedia(guard.data, current.avatar_media_id, 'replace');
    }
  }

  revalidatePath('/profile');
  revalidatePath('/', 'layout');
  return ok({ avatarUrl: canonicalAvatarUrl });
}

export async function removeProfileAvatarAction(): Promise<ActionResult<{ removed: boolean }>> {
  const { profile } = await getCurrentUserWithProfile();
  const guard = checkWritePermission(profile);
  if (!guard.ok) return guard;

  const supabase = await createServerSupabaseClient();
  if (!supabase) {
    return fail('UNCONFIGURED', 'Supabase is not configured.');
  }

  const { data: current } = await supabase
    .from('profiles')
    .select('avatar_media_id')
    .eq('id', guard.data.id)
    .maybeSingle<{ avatar_media_id?: string | null }>();

  if (current?.avatar_media_id) {
    const configured = createConfiguredMediaService();
    if (!configured.ok) {
      return fail(
        'INTERNAL_ERROR',
        'Avatar deletion requires configured media storage to avoid orphaned objects.'
      );
    }
    const delResult = await configured.service.deleteMedia(
      guard.data,
      current.avatar_media_id,
      'user_delete'
    );
    if (!delResult.ok && delResult.error.code !== 'NOT_FOUND') {
      return fail('INTERNAL_ERROR', delResult.error.error);
    }
  }

  const { error } = await supabase
    .from('profiles')
    .update({
      avatar_url: null,
      avatar_media_id: null,
    })
    .eq('id', guard.data.id);

  if (error) {
    return mapSupabaseActionError('removeProfileAvatarAction', error, 'Could not remove avatar.');
  }

  revalidatePath('/profile');
  revalidatePath('/', 'layout');
  return ok({ removed: true });
}
