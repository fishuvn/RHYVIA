'use server';

import { headers } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { CACHE_TAGS, invalidatePublicTags, venueTag } from '@/lib/cache/public-cache';
import { createServerSupabaseClient, getCurrentUserWithProfile } from '@/lib/supabase/server';
import {
  checkWritePermission,
  fail,
  mapSupabaseActionError,
  ok,
  type ActionResult,
} from '@/lib/errors';
import { extractTrustedClientIp, verifyTurnstileToken } from '@/lib/security/turnstile';
import { isValidVenueSlug } from '@/lib/data/venue-detail';
import { problemReportSchema } from '@/lib/validation/schemas';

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

async function resolveActionClientIp(): Promise<string | undefined> {
  try {
    const hdrs = await headers();
    return extractTrustedClientIp(hdrs);
  } catch {
    return undefined;
  }
}

const uuidSchema = z.string().uuid();
const resolveOwnNoteSchema = z.string().trim().min(3, 'Add a brief resolution note.').max(1000);

export async function submitProblemReportAction(input: {
  venueId: string;
  venueSlug: string;
  cabinetId?: string | null;
  category: string;
  severity: string;
  title: string;
  description: string;
  mediaId?: string | null;
  mediaUrl?: string | null;
  mediaType?: 'image' | 'video' | null;
  turnstileToken?: string | null;
}): Promise<ActionResult<{ id: string }>> {
  const { profile } = await getCurrentUserWithProfile();
  const guard = checkWritePermission(profile);
  if (!guard.ok) return guard;

  const turnstileCheck = await verifyTurnstileToken({
    token: input.turnstileToken ?? null,
    expectedAction: 'problem_report',
    clientIp: await resolveActionClientIp(),
  });
  if (!turnstileCheck.ok) {
    return fail('FORBIDDEN', turnstileCheck.message);
  }

  if (input.mediaId && !uuidSchema.safeParse(input.mediaId).success) {
    return fail('VALIDATION_ERROR', 'Invalid media ID.');
  }

  if (input.mediaType === 'video') {
    return fail(
      'VALIDATION_ERROR',
      'Video problem-report attachments are disabled for v1. Upload a JPG, PNG, WebP, or AVIF image instead.'
    );
  }

  const parsed = problemReportSchema.safeParse({
    venueId: input.venueId,
    cabinetId: input.cabinetId || null,
    category: input.category,
    severity: input.severity,
    title: input.title,
    description: input.description,
    mediaUrl: input.mediaId ? null : input.mediaUrl || null,
    mediaType: input.mediaId ? null : input.mediaType || null,
  });

  if (!parsed.success) {
    return fail(
      'VALIDATION_ERROR',
      'Check the report details.',
      parsed.error.flatten().fieldErrors
    );
  }

  const supabase = await createServerSupabaseClient();
  if (!supabase) {
    return fail('UNCONFIGURED', 'Supabase is not configured.');
  }

  let verifiedMediaId: string | null = null;
  if (input.mediaId) {
    const { data: mediaRecord, error: mediaErr } = await supabase
      .from('media_objects')
      .select('id, owner_id, purpose, visibility, status, deletion_status, entity_id')
      .eq('id', input.mediaId)
      .maybeSingle<{
        id: string;
        owner_id: string | null;
        purpose: string;
        visibility: string;
        status: string;
        deletion_status: string;
        entity_id: string | null;
      }>();

    if (mediaErr) {
      return mapSupabaseActionError(
        'submitProblemReportAction',
        mediaErr,
        'Could not verify report attachment.'
      );
    }
    if (!mediaRecord || mediaRecord.owner_id !== guard.data.id) {
      return fail('FORBIDDEN', 'You can only attach report media that you own.');
    }
    if (
      mediaRecord.purpose !== 'report_media' ||
      mediaRecord.visibility !== 'private' ||
      mediaRecord.status !== 'ready' ||
      mediaRecord.deletion_status !== 'active'
    ) {
      return fail('VALIDATION_ERROR', 'Report attachment must be a finalized private image.');
    }
    verifiedMediaId = mediaRecord.id;
  }

  const insertPayload: Record<string, unknown> = {
    venue_id: parsed.data.venueId,
    cabinet_id: parsed.data.cabinetId ?? null,
    reporter_id: guard.data.id,
    category: parsed.data.category,
    severity: parsed.data.severity,
    title: parsed.data.title,
    description: parsed.data.description,
    media_url: verifiedMediaId ? null : parsed.data.mediaUrl ?? null,
    media_type: verifiedMediaId ? null : parsed.data.mediaType ?? null,
  };
  if (verifiedMediaId) {
    insertPayload.media_id = verifiedMediaId;
  }

  const { data, error } = await supabase
    .from('problem_reports')
    .insert(insertPayload)
    .select('id')
    .single();

  if (error || !data) {
    return mapSupabaseActionError(
      'submitProblemReportAction',
      error,
      'Could not submit problem report.'
    );
  }

  const authoritativeSlug = await resolveAuthoritativeVenueSlug(
    supabase,
    parsed.data.venueId,
    input.venueSlug
  );
  const tags: string[] = [CACHE_TAGS.VENUES, CACHE_TAGS.HOME];
  if (authoritativeSlug) {
    tags.unshift(venueTag(authoritativeSlug));
  }
  invalidatePublicTags(tags);
  if (authoritativeSlug) {
    revalidatePath(`/venues/${authoritativeSlug}`);
  }
  revalidatePath('/map');
  revalidatePath('/');
  return ok({ id: data.id });
}

export async function resolveOwnProblemReportAction(
  reportId: string,
  venueSlug: string,
  resolutionNote: string
): Promise<ActionResult<{ resolved: boolean }>> {
  const { profile } = await getCurrentUserWithProfile();
  const guard = checkWritePermission(profile);
  if (!guard.ok) return guard;

  if (!uuidSchema.safeParse(reportId).success) {
    return fail('VALIDATION_ERROR', 'Invalid report ID.');
  }

  const parsedNote = resolveOwnNoteSchema.safeParse(resolutionNote);
  if (!parsedNote.success) {
    return fail('VALIDATION_ERROR', parsedNote.error.issues[0]?.message ?? 'Invalid note.');
  }

  const supabase = await createServerSupabaseClient();
  if (!supabase) return fail('UNCONFIGURED', 'Supabase is not configured.');

  const { data, error } = await supabase
    .from('problem_reports')
    .update({
      status: 'resolved',
      resolved_by: guard.data.id,
      resolution_note: parsedNote.data,
    })
    .eq('id', reportId)
    .eq('reporter_id', guard.data.id)
    .eq('status', 'open')
    .select('id, venue_id')
    .maybeSingle<{ id: string; venue_id?: string | null }>();

  if (error) {
    return mapSupabaseActionError(
      'resolveOwnProblemReportAction',
      error,
      'Could not resolve this report.'
    );
  }

  if (!data) {
    return fail(
      'CONFLICT',
      'This report can no longer be self-resolved (it may already be acknowledged or resolved).'
    );
  }

  const authoritativeSlug = await resolveAuthoritativeVenueSlug(
    supabase,
    data.venue_id ?? null,
    venueSlug
  );
  const tags: string[] = [CACHE_TAGS.VENUES, CACHE_TAGS.HOME];
  if (authoritativeSlug) {
    tags.unshift(venueTag(authoritativeSlug));
  }
  invalidatePublicTags(tags);
  if (authoritativeSlug) {
    revalidatePath(`/venues/${authoritativeSlug}`);
  }
  revalidatePath('/map');
  revalidatePath('/');
  return ok({ resolved: true });
}

export async function confirmCabinetWorkingAction(
  cabinetId: string,
  venueSlug: string
): Promise<ActionResult<{ lastConfirmedAt: string }>> {
  const { profile } = await getCurrentUserWithProfile();
  const guard = checkWritePermission(profile);
  if (!guard.ok) return guard;

  if (!uuidSchema.safeParse(cabinetId).success) {
    return fail('VALIDATION_ERROR', 'Invalid cabinet ID.');
  }

  const supabase = await createServerSupabaseClient();
  if (!supabase) return fail('UNCONFIGURED', 'Supabase is not configured.');

  const { data, error } = await supabase.rpc('confirm_cabinet_working', {
    p_cabinet_id: cabinetId,
  });

  if (error) {
    return mapSupabaseActionError(
      'confirmCabinetWorkingAction',
      error,
      'Could not confirm cabinet status.'
    );
  }

  let resolvedVenueId: string | null = null;
  try {
    const { data: cabinetRow } = await supabase
      .from('venue_cabinets')
      .select('venue_id')
      .eq('id', cabinetId)
      .maybeSingle<{ venue_id: string }>();
    resolvedVenueId = cabinetRow?.venue_id ?? null;
  } catch {
    resolvedVenueId = null;
  }

  const authoritativeSlug = await resolveAuthoritativeVenueSlug(
    supabase,
    resolvedVenueId,
    venueSlug
  );
  const tags: string[] = [CACHE_TAGS.VENUES];
  if (authoritativeSlug) {
    tags.unshift(venueTag(authoritativeSlug));
  }
  invalidatePublicTags(tags);
  if (authoritativeSlug) {
    revalidatePath(`/venues/${authoritativeSlug}`);
  }
  revalidatePath('/map');
  return ok({ lastConfirmedAt: String(data ?? new Date().toISOString()) });
}
