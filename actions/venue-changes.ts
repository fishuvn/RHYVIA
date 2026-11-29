'use server';

import { revalidatePath } from 'next/cache';
import { createServerSupabaseClient, getCurrentUserWithProfile } from '@/lib/supabase/server';
import {
  checkWritePermission,
  fail,
  mapSupabaseActionError,
  ok,
  type ActionResult,
} from '@/lib/errors';
import {
  cabinetChangeRequestSchema,
  createVenueRequestSchema,
  toCabinetChangePayload,
  toCreateVenuePayload,
  toUpdateVenuePayload,
  updateVenueRequestSchema,
} from '@/lib/validation/schemas';

export async function submitNewVenueRequestAction(input: unknown): Promise<ActionResult<{ id: string }>> {
  const { profile } = await getCurrentUserWithProfile();
  const guard = checkWritePermission(profile);
  if (!guard.ok) return guard;

  const parsed = createVenueRequestSchema.safeParse(input);
  if (!parsed.success) {
    return fail(
      'VALIDATION_ERROR',
      'Check the arcade details and map coordinates.',
      parsed.error.flatten().fieldErrors
    );
  }

  const supabase = await createServerSupabaseClient();
  if (!supabase) return fail('UNCONFIGURED', 'Supabase is not configured.');

  const canonicalPayload = toCreateVenuePayload(parsed.data.payload);

  const { data, error } = await supabase
    .from('venue_change_requests')
    .insert({
      request_type: 'create_venue',
      venue_id: null,
      base_revision_id: null,
      submitted_by: guard.data.id,
      payload: canonicalPayload,
      reason: parsed.data.reason,
      status: 'pending',
    })
    .select('id')
    .single();

  if (error || !data) {
    return mapSupabaseActionError(
      'submitNewVenueRequestAction',
      error,
      'Failed to submit arcade proposal.'
    );
  }

  revalidatePath('/profile');
  revalidatePath('/mod');
  return ok({ id: data.id });
}

export async function submitVenueUpdateRequestAction(
  input: unknown,
  venueSlug: string
): Promise<ActionResult<{ id: string }>> {
  const { profile } = await getCurrentUserWithProfile();
  const guard = checkWritePermission(profile);
  if (!guard.ok) return guard;

  const parsed = updateVenueRequestSchema.safeParse(input);
  if (!parsed.success) {
    return fail(
      'VALIDATION_ERROR',
      'Check the updated venue fields.',
      parsed.error.flatten().fieldErrors
    );
  }

  const supabase = await createServerSupabaseClient();
  if (!supabase) return fail('UNCONFIGURED', 'Supabase is not configured.');

  const canonicalPayload = toUpdateVenuePayload(parsed.data.payload);

  const { data, error } = await supabase
    .from('venue_change_requests')
    .insert({
      request_type: 'update_venue',
      venue_id: parsed.data.venueId,
      base_revision_id: parsed.data.baseRevisionId ?? null,
      submitted_by: guard.data.id,
      payload: canonicalPayload,
      reason: parsed.data.reason,
      status: 'pending',
    })
    .select('id')
    .single();

  if (error || !data) {
    return mapSupabaseActionError(
      'submitVenueUpdateRequestAction',
      error,
      'Failed to submit venue edit.'
    );
  }

  revalidatePath(`/venues/${venueSlug}`);
  revalidatePath('/profile');
  revalidatePath('/mod');
  return ok({ id: data.id });
}

export async function submitCabinetChangeRequestAction(
  input: unknown,
  venueSlug: string
): Promise<ActionResult<{ id: string }>> {
  const { profile } = await getCurrentUserWithProfile();
  const guard = checkWritePermission(profile);
  if (!guard.ok) return guard;

  const parsed = cabinetChangeRequestSchema.safeParse(input);
  if (!parsed.success) {
    return fail(
      'VALIDATION_ERROR',
      'Make at least one cabinet change and include a reason.',
      parsed.error.flatten().fieldErrors
    );
  }

  const supabase = await createServerSupabaseClient();
  if (!supabase) return fail('UNCONFIGURED', 'Supabase is not configured.');

  const canonicalPayload = toCabinetChangePayload(parsed.data.payload);

  const { data, error } = await supabase
    .from('venue_change_requests')
    .insert({
      request_type: 'cabinet_change',
      venue_id: parsed.data.venueId,
      base_revision_id: parsed.data.baseRevisionId ?? null,
      submitted_by: guard.data.id,
      payload: canonicalPayload,
      reason: parsed.data.reason,
      status: 'pending',
    })
    .select('id')
    .single();

  if (error || !data) {
    return mapSupabaseActionError(
      'submitCabinetChangeRequestAction',
      error,
      'Failed to submit cabinet lineup update.'
    );
  }

  revalidatePath(`/venues/${venueSlug}`);
  revalidatePath('/profile');
  revalidatePath('/mod');
  return ok({ id: data.id });
}
