'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { createServerSupabaseClient, getCurrentUserWithProfile } from '@/lib/supabase/server';
import {
  checkWritePermission,
  fail,
  mapSupabaseActionError,
  ok,
  type ActionResult,
} from '@/lib/errors';
import { venuePhotoUploadSchema } from '@/lib/validation/schemas';

const uuidSchema = z.string().uuid();

export async function addVenuePhotoAction(input: {
  venueId: string;
  venueSlug: string;
  cabinetId?: string | null;
  mediaUrl: string;
  caption?: string | null;
  photoType: string;
}): Promise<ActionResult<{ id: string }>> {
  const { profile } = await getCurrentUserWithProfile();
  const guard = checkWritePermission(profile);
  if (!guard.ok) return guard;

  const parsed = venuePhotoUploadSchema.safeParse({
    venueId: input.venueId,
    cabinetId: input.cabinetId || null,
    mediaUrl: input.mediaUrl,
    caption: input.caption?.trim() || null,
    photoType: input.photoType,
  });

  if (!parsed.success) {
    return fail(
      'VALIDATION_ERROR',
      'Check photo URL, type, and caption.',
      parsed.error.flatten().fieldErrors
    );
  }

  const supabase = await createServerSupabaseClient();
  if (!supabase) return fail('UNCONFIGURED', 'Supabase is not configured.');

  const { data, error } = await supabase
    .from('venue_photos')
    .insert({
      venue_id: parsed.data.venueId,
      cabinet_id: parsed.data.cabinetId ?? null,
      uploaded_by: guard.data.id,
      media_url: parsed.data.mediaUrl,
      caption: parsed.data.caption ?? null,
      photo_type: parsed.data.photoType,
      is_cover: false,
    })
    .select('id')
    .single<{ id: string }>();

  if (error || !data) {
    return mapSupabaseActionError('addVenuePhotoAction', error, 'Could not save venue photo.');
  }

  revalidatePath(`/venues/${input.venueSlug}`);
  return ok({ id: data.id });
}

export async function deleteVenuePhotoAction(
  photoId: string,
  venueSlug: string
): Promise<ActionResult<{ deleted: boolean }>> {
  const { profile } = await getCurrentUserWithProfile();
  const guard = checkWritePermission(profile);
  if (!guard.ok) return guard;

  if (!uuidSchema.safeParse(photoId).success) {
    return fail('VALIDATION_ERROR', 'Invalid photo ID.');
  }

  const supabase = await createServerSupabaseClient();
  if (!supabase) return fail('UNCONFIGURED', 'Supabase is not configured.');

  const { error } = await supabase.from('venue_photos').delete().eq('id', photoId);

  if (error) {
    return mapSupabaseActionError('deleteVenuePhotoAction', error, 'Could not delete photo.');
  }

  revalidatePath(`/venues/${venueSlug}`);
  return ok({ deleted: true });
}
