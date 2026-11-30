'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { headers } from 'next/headers';
import { z } from 'zod';
import { createServerSupabaseClient, getCurrentUserWithProfile } from '@/lib/supabase/server';
import {
  checkWritePermission,
  fail,
  mapSupabaseActionError,
  ok,
  type ActionResult,
} from '@/lib/errors';
import { DEFAULT_SITE_URL, getPublicEnv } from '@/lib/env';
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

const SAFE_HOST_RE = /^[a-zA-Z0-9.-]+(?::\d{1,5})?$/;

async function resolveProfileOrigin(): Promise<string> {
  const { siteUrl } = getPublicEnv();
  const configuredSiteUrl =
    process.env.NEXT_PUBLIC_SITE_URL && process.env.NEXT_PUBLIC_SITE_URL.trim().length > 0;

  if (configuredSiteUrl || process.env.NODE_ENV === 'production') {
    try {
      const parsed = new URL(siteUrl);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return parsed.origin;
      }
    } catch {
      // Fall back below
    }
    return DEFAULT_SITE_URL;
  }

  const headerList = await headers();
  const rawHost = headerList.get('host')?.trim() ?? '';
  const rawProto = headerList.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
  const proto = rawProto === 'https' ? 'https' : 'http';

  if (rawHost && SAFE_HOST_RE.test(rawHost) && !rawHost.includes('..')) {
    return `${proto}://${rawHost}`;
  }

  return siteUrl;
}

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
    await supabase.auth.signOut({ scope: 'global' });
  }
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

  const origin = await resolveProfileOrigin();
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
