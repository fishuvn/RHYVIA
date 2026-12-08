'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { CACHE_TAGS, invalidatePublicTags, venueTag } from '@/lib/cache/public-cache';
import { isValidVenueSlug } from '@/lib/data/venue-detail';
import { getPublicEnv } from '@/lib/env';
import {
  checkWritePermission,
  fail,
  mapSupabaseActionError,
  ok,
  type ActionResult,
} from '@/lib/errors';
import { parseLegacySupabaseStorageUrl } from '@/lib/media/keys';
import { createConfiguredMediaService } from '@/lib/media/supabase-repository';
import { createServerSupabaseClient, getCurrentUserWithProfile } from '@/lib/supabase/server';
import { venuePhotoUploadSchema } from '@/lib/validation/schemas';

const uuidSchema = z.string().uuid();

async function resolveAuthoritativeVenueSlug(
  supabase: NonNullable<Awaited<ReturnType<typeof createServerSupabaseClient>>>,
  venueId: string | null | undefined,
  fallbackSlug: string
): Promise<string | null> {
  const normalizedFallback = fallbackSlug.trim().toLowerCase();
  if (venueId) {
    try {
      const { data } = await supabase
        .from('venues')
        .select('slug')
        .eq('id', venueId)
        .maybeSingle<{ slug: string }>();
      const dbSlug = data?.slug?.trim().toLowerCase() ?? '';
      if (dbSlug && isValidVenueSlug(dbSlug)) {
        return dbSlug;
      }
    } catch {
      // Fall back to validated caller slug if lookup fails
    }
  }
  return isValidVenueSlug(normalizedFallback) ? normalizedFallback : null;
}

export async function addVenuePhotoAction(input: {
  venueId: string;
  venueSlug: string;
  cabinetId?: string | null;
  mediaUrl: string;
  mediaId?: string | null;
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

  if (input.mediaId && !uuidSchema.safeParse(input.mediaId).success) {
    return fail('VALIDATION_ERROR', 'Invalid media ID.');
  }

  const supabase = await createServerSupabaseClient();
  if (!supabase) return fail('UNCONFIGURED', 'Supabase is not configured.');

  let canonicalMediaUrl = parsed.data.mediaUrl;

  if (input.mediaId) {
    const { data: mediaRecord, error: mediaErr } = await supabase
      .from('media_objects')
      .select('id, owner_id, purpose, status, deletion_status, entity_id, variants')
      .eq('id', input.mediaId)
      .maybeSingle<{
        id: string;
        owner_id: string | null;
        purpose: string;
        status: string;
        deletion_status: string;
        entity_id: string | null;
        variants?: Record<string, string> | null;
      }>();

    if (mediaErr) {
      return mapSupabaseActionError('addVenuePhotoAction', mediaErr, 'Could not verify venue photo media.');
    }
    if (!mediaRecord || mediaRecord.owner_id !== guard.data.id) {
      return fail('FORBIDDEN', 'You can only attach venue photo media that you own.');
    }
    if (
      mediaRecord.purpose !== 'venue_photo' ||
      mediaRecord.status !== 'ready' ||
      mediaRecord.deletion_status !== 'active'
    ) {
      return fail('VALIDATION_ERROR', 'Venue photo media must be finalized and active.');
    }
    if (mediaRecord.entity_id && mediaRecord.entity_id !== parsed.data.venueId) {
      return fail('FORBIDDEN', 'This media asset belongs to a different venue.');
    }

    const verifiedVariants = Object.values(mediaRecord.variants ?? {}).filter(
      (v): v is string => typeof v === 'string' && v.length > 0
    );
    const derivedUrl =
      mediaRecord.variants?.detail ??
      mediaRecord.variants?.card ??
      (verifiedVariants.includes(parsed.data.mediaUrl) ? parsed.data.mediaUrl : null) ??
      (verifiedVariants.length === 0 ? parsed.data.mediaUrl : null);

    if (!derivedUrl) {
      return fail('VALIDATION_ERROR', 'Photo URL does not match verified media record.');
    }
    canonicalMediaUrl = derivedUrl;
  }

  const insertPayload: Record<string, unknown> = {
    venue_id: parsed.data.venueId,
    cabinet_id: parsed.data.cabinetId ?? null,
    uploaded_by: guard.data.id,
    media_url: canonicalMediaUrl,
    caption: parsed.data.caption ?? null,
    photo_type: parsed.data.photoType,
    is_cover: false,
  };
  if (input.mediaId) {
    insertPayload.media_id = input.mediaId;
  }

  const { data, error } = await supabase
    .from('venue_photos')
    .insert(insertPayload)
    .select('id')
    .single<{ id: string }>();

  if (error || !data) {
    return mapSupabaseActionError('addVenuePhotoAction', error, 'Could not save venue photo.');
  }

  const authoritativeSlug = await resolveAuthoritativeVenueSlug(
    supabase,
    parsed.data.venueId,
    input.venueSlug
  );
  const tags: string[] = [CACHE_TAGS.VENUES];
  if (authoritativeSlug) {
    tags.push(venueTag(authoritativeSlug));
  }
  invalidatePublicTags(tags);
  if (authoritativeSlug) {
    revalidatePath(`/venues/${authoritativeSlug}`);
  }
  return ok({ id: data.id });
}

interface VenuePhotoDeleteTarget {
  id: string;
  venue_id?: string | null;
  uploaded_by: string | null;
  media_url: string;
  media_id?: string | null;
}

/**
 * Deletes a venue photo reliably without orphaning its backing storage object.
 * - Verifies photo existence and caller ownership (or moderator/admin role).
 * - For M8 `media_id` objects: deletes via MediaService (immediate delete or durable outbox queue).
 * - For legacy Supabase Storage objects (`venue-media`): removes the Storage object BEFORE deleting
 *   the DB row and fails closed if object deletion fails, so the DB never claims deletion succeeded
 *   while the Storage blob remains orphaned.
 */
export async function deleteVenuePhotoAction(
  photoId: string,
  venueSlug: string
): Promise<ActionResult<{ deleted: boolean; deletionStatus: 'deleted' | 'queued' }>> {
  const { profile } = await getCurrentUserWithProfile();
  const guard = checkWritePermission(profile);
  if (!guard.ok) return guard;

  if (!uuidSchema.safeParse(photoId).success) {
    return fail('VALIDATION_ERROR', 'Invalid photo ID.');
  }

  const supabase = await createServerSupabaseClient();
  if (!supabase) return fail('UNCONFIGURED', 'Supabase is not configured.');

  const { data: target, error: fetchError } = await supabase
    .from('venue_photos')
    .select('id, venue_id, uploaded_by, media_url, media_id')
    .eq('id', photoId)
    .maybeSingle<VenuePhotoDeleteTarget>();

  if (fetchError) {
    return mapSupabaseActionError('deleteVenuePhotoAction:fetch', fetchError, 'Could not load photo.');
  }
  if (!target) {
    return fail('NOT_FOUND', 'Venue photo was not found.');
  }

  const isOwner = target.uploaded_by === guard.data.id;
  const isMod = guard.data.role === 'moderator' || guard.data.role === 'admin';
  if (!isOwner && !isMod) {
    return fail('FORBIDDEN', 'You do not have permission to delete this photo.');
  }

  let deletionStatus: 'deleted' | 'queued' = 'deleted';

  if (target.media_id) {
    const configured = createConfiguredMediaService();
    if (!configured.ok) {
      return fail(
        'INTERNAL_ERROR',
        'Media storage deletion could not be executed because media storage is not configured.'
      );
    }
    const mediaResult = await configured.service.deleteMedia(
      guard.data,
      target.media_id,
      isOwner ? 'user_delete' : 'mod_delete'
    );
    if (!mediaResult.ok && mediaResult.error.code !== 'NOT_FOUND') {
      return fail(
        mediaResult.error.code === 'FORBIDDEN' ? 'FORBIDDEN' : 'INTERNAL_ERROR',
        mediaResult.error.error
      );
    }
    if (mediaResult.ok) {
      deletionStatus = mediaResult.data.deletionStatus;
    }
  } else {
    const { supabaseUrl } = getPublicEnv();
    const legacyRef = parseLegacySupabaseStorageUrl(target.media_url, supabaseUrl);
    if (legacyRef) {
      const { error: storageError } = await supabase.storage
        .from(legacyRef.bucket)
        .remove([legacyRef.objectPath]);
      if (storageError) {
        console.error('[deleteVenuePhotoAction] storage remove error:', storageError.message);
        return fail(
          'INTERNAL_ERROR',
          'Could not remove the underlying photo object from storage. Safe to retry.'
        );
      }
    }
  }

  const { error: deleteError } = await supabase.from('venue_photos').delete().eq('id', photoId);

  if (deleteError) {
    return mapSupabaseActionError('deleteVenuePhotoAction', deleteError, 'Could not delete photo.');
  }

  const authoritativeSlug = await resolveAuthoritativeVenueSlug(
    supabase,
    target.venue_id,
    venueSlug
  );
  const tags: string[] = [CACHE_TAGS.VENUES];
  if (authoritativeSlug) {
    tags.push(venueTag(authoritativeSlug));
  }
  invalidatePublicTags(tags);
  if (authoritativeSlug) {
    revalidatePath(`/venues/${authoritativeSlug}`);
  }
  return ok({ deleted: true, deletionStatus });
}
