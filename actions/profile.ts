'use server';

import { revalidatePath } from 'next/cache';
import { createServerSupabaseClient, getCurrentUserWithProfile } from '@/lib/supabase/server';
import { checkWritePermission, fail, mapSupabaseActionError, ok, type ActionResult } from '@/lib/errors';
import { profileUpdateSchema } from '@/lib/validation/schemas';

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
