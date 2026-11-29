'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { createServerSupabaseClient, getCurrentUserWithProfile } from '@/lib/supabase/server';
import { checkWritePermission, fail, ok, type ActionResult } from '@/lib/errors';
import { assertNotSelfAdminAction } from '@/lib/mod/diff';
import { parseArcadeSongsJson } from '@/lib/songs/importer';
import { sanitizeCuratedYoutubeUrl } from '@/lib/songs/youtube';
import { gameUpsertSchema, songUpsertSchema } from '@/lib/validation/schemas';
import type { CabinetCondition, ReportStatus } from '@/lib/types/database';
import type { UserRole } from '@/lib/auth/route-policy';

const uuidSchema = z.string().uuid();

export async function approveChangeRequestAction(input: {
  requestId: string;
  reviewNote?: string;
  markVerified?: boolean;
  forceApply?: boolean;
}): Promise<ActionResult<{ venueId: string }>> {
  const { profile } = await getCurrentUserWithProfile();
  const guard = checkWritePermission(profile, 'moderator');
  if (!guard.ok) return guard;

  if (!uuidSchema.safeParse(input.requestId).success) {
    return fail('VALIDATION_ERROR', 'Invalid change request ID.');
  }

  const supabase = await createServerSupabaseClient();
  if (!supabase) return fail('UNCONFIGURED', 'Supabase is not configured.');

  const { data, error } = await supabase.rpc('approve_venue_change_request', {
    p_request_id: input.requestId,
    p_review_note: input.reviewNote?.trim() || null,
    p_mark_verified: Boolean(input.markVerified),
    p_force_apply: Boolean(input.forceApply),
  });

  if (error) {
    if (error.message.includes('STALE_REVISION')) {
      return fail(
        'CONFLICT',
        'This venue was modified since this request was submitted. Review the latest state or confirm Force Apply.'
      );
    }
    return fail('INTERNAL_ERROR', error.message);
  }

  revalidatePath('/mod');
  revalidatePath('/map');
  revalidatePath('/');
  return ok({ venueId: String(data ?? '') });
}

export async function rejectChangeRequestAction(input: {
  requestId: string;
  reviewNote: string;
}): Promise<ActionResult<{ rejected: boolean }>> {
  const { profile } = await getCurrentUserWithProfile();
  const guard = checkWritePermission(profile, 'moderator');
  if (!guard.ok) return guard;

  if (!uuidSchema.safeParse(input.requestId).success || input.reviewNote.trim().length < 2) {
    return fail('VALIDATION_ERROR', 'Provide a brief rejection reason.');
  }

  const supabase = await createServerSupabaseClient();
  if (!supabase) return fail('UNCONFIGURED', 'Supabase is not configured.');

  const { error } = await supabase.rpc('reject_venue_change_request', {
    p_request_id: input.requestId,
    p_review_note: input.reviewNote.trim(),
  });

  if (error) {
    return fail('INTERNAL_ERROR', error.message);
  }

  revalidatePath('/mod');
  return ok({ rejected: true });
}

export async function updateProblemReportModAction(input: {
  reportId: string;
  status: ReportStatus;
  resolutionNote?: string;
  cabinetId?: string | null;
  cabinetCondition?: CabinetCondition;
  cabinetConditionNote?: string | null;
}): Promise<ActionResult<{ updated: boolean }>> {
  const { profile } = await getCurrentUserWithProfile();
  const guard = checkWritePermission(profile, 'moderator');
  if (!guard.ok) return guard;

  if (!uuidSchema.safeParse(input.reportId).success) {
    return fail('VALIDATION_ERROR', 'Invalid report ID.');
  }

  const supabase = await createServerSupabaseClient();
  if (!supabase) return fail('UNCONFIGURED', 'Supabase is not configured.');

  const { error } = await supabase
    .from('problem_reports')
    .update({
      status: input.status,
      resolved_by:
        input.status === 'resolved' || input.status === 'dismissed' ? guard.data.id : null,
      resolved_at:
        input.status === 'resolved' || input.status === 'dismissed'
          ? new Date().toISOString()
          : null,
      resolution_note: input.resolutionNote?.trim() || null,
    })
    .eq('id', input.reportId);

  if (error) {
    return fail('INTERNAL_ERROR', error.message);
  }

  if (input.cabinetId && input.cabinetCondition && uuidSchema.safeParse(input.cabinetId).success) {
    const { error: cabErr } = await supabase
      .from('venue_cabinets')
      .update({
        condition: input.cabinetCondition,
        condition_note: input.cabinetConditionNote?.trim() || null,
      })
      .eq('id', input.cabinetId);

    if (cabErr) {
      return fail('INTERNAL_ERROR', `Report updated, but cabinet update failed: ${cabErr.message}`);
    }
  }

  revalidatePath('/mod');
  revalidatePath('/map');
  revalidatePath('/');
  return ok({ updated: true });
}

export async function resolveContentFlagAction(input: {
  flagId: string;
  status: 'resolved' | 'dismissed';
  hideTarget?: boolean;
  targetType: 'thread' | 'post' | 'problem_report';
  targetId: string;
}): Promise<ActionResult<{ updated: boolean }>> {
  const { profile } = await getCurrentUserWithProfile();
  const guard = checkWritePermission(profile, 'moderator');
  if (!guard.ok) return guard;

  if (!uuidSchema.safeParse(input.flagId).success || !uuidSchema.safeParse(input.targetId).success) {
    return fail('VALIDATION_ERROR', 'Invalid flag or target ID.');
  }

  const supabase = await createServerSupabaseClient();
  if (!supabase) return fail('UNCONFIGURED', 'Supabase is not configured.');

  if (input.hideTarget) {
    if (input.targetType === 'thread') {
      await supabase.from('forum_threads').update({ is_hidden: true }).eq('id', input.targetId);
    } else if (input.targetType === 'post') {
      await supabase.from('forum_posts').update({ is_hidden: true }).eq('id', input.targetId);
    } else if (input.targetType === 'problem_report') {
      await supabase
        .from('problem_reports')
        .update({ status: 'dismissed', resolved_by: guard.data.id })
        .eq('id', input.targetId);
    }
  }

  const { error } = await supabase
    .from('content_flags')
    .update({
      status: input.status,
      resolved_by: guard.data.id,
      resolved_at: new Date().toISOString(),
    })
    .eq('id', input.flagId);

  if (error) {
    return fail('INTERNAL_ERROR', error.message);
  }

  revalidatePath('/mod');
  revalidatePath('/forum');
  return ok({ updated: true });
}

export async function upsertSongAction(input: unknown): Promise<ActionResult<{ id: string }>> {
  const { profile } = await getCurrentUserWithProfile();
  const guard = checkWritePermission(profile, 'moderator');
  if (!guard.ok) return guard;

  const parsed = songUpsertSchema.safeParse(input);
  if (!parsed.success) {
    return fail('VALIDATION_ERROR', 'Check song and chart fields.', parsed.error.flatten().fieldErrors);
  }

  const supabase = await createServerSupabaseClient();
  if (!supabase) return fail('UNCONFIGURED', 'Supabase is not configured.');

  const songYoutube = sanitizeCuratedYoutubeUrl(parsed.data.youtubeUrl);

  const { data: songRow, error: songErr } = await supabase
    .from('songs')
    .insert({
      game_id: parsed.data.gameId,
      external_id: parsed.data.externalId ?? null,
      title: parsed.data.title,
      artist: parsed.data.artist,
      genre: parsed.data.genre,
      bpm_text: parsed.data.bpmText ?? null,
      version_added: parsed.data.versionAdded ?? null,
      release_date: parsed.data.releaseDate ?? null,
      jacket_url: parsed.data.jacketUrl ?? null,
      youtube_url: songYoutube,
    })
    .select('id')
    .single();

  if (songErr || !songRow) {
    return fail('INTERNAL_ERROR', songErr?.message ?? 'Could not save song.');
  }

  if (parsed.data.charts.length > 0) {
    const chartRows = parsed.data.charts.map((c) => ({
      song_id: songRow.id,
      chart_type: c.chartType,
      difficulty: c.difficulty,
      level_display: c.levelDisplay,
      level_value: c.levelValue ?? null,
      note_designer: c.noteDesigner ?? null,
      total_notes: c.totalNotes ?? null,
      youtube_url: sanitizeCuratedYoutubeUrl(c.youtubeUrl),
    }));

    const { error: chartErr } = await supabase
      .from('song_charts')
      .upsert(chartRows, { onConflict: 'song_id,chart_type,difficulty' });

    if (chartErr) {
      return fail('INTERNAL_ERROR', `Song saved, but charts failed: ${chartErr.message}`);
    }
  }

  revalidatePath('/songs');
  revalidatePath('/mod');
  return ok({ id: songRow.id });
}

export async function bulkImportSongsAction(input: {
  gameId: string;
  rawJsonText: string;
}): Promise<
  ActionResult<{
    importedCount: number;
    duplicateCount: number;
    errorCount: number;
    sampleErrors: Array<{ index: number; message: string }>;
  }>
> {
  const { profile } = await getCurrentUserWithProfile();
  const guard = checkWritePermission(profile, 'moderator');
  if (!guard.ok) return guard;

  if (!uuidSchema.safeParse(input.gameId).success) {
    return fail('VALIDATION_ERROR', 'Select a valid rhythm game.');
  }

  if (input.rawJsonText.length > 10 * 1024 * 1024) {
    return fail('VALIDATION_ERROR', 'JSON payload exceeds 10 MB limit.');
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(input.rawJsonText);
  } catch {
    return fail('VALIDATION_ERROR', 'Invalid JSON syntax.');
  }

  const normalized = parseArcadeSongsJson(parsedJson, input.gameId);
  if (normalized.valid.length === 0) {
    return fail(
      'VALIDATION_ERROR',
      normalized.errors[0]?.message ?? 'No valid songs found in JSON payload.'
    );
  }

  const supabase = await createServerSupabaseClient();
  if (!supabase) return fail('UNCONFIGURED', 'Supabase is not configured.');

  let importedCount = 0;
  const runtimeErrors = [...normalized.errors];

  for (let i = 0; i < normalized.valid.length; i += 1) {
    const item = normalized.valid[i];
    let songId: string | null = null;

    if (item.externalId) {
      const { data: existing } = await supabase
        .from('songs')
        .select('id')
        .eq('game_id', item.gameId)
        .eq('external_id', item.externalId)
        .maybeSingle<{ id: string }>();

      if (existing) {
        const { error: updErr } = await supabase
          .from('songs')
          .update({
            title: item.title,
            artist: item.artist,
            genre: item.genre,
            bpm_text: item.bpmText,
            version_added: item.versionAdded,
            release_date: item.releaseDate,
            jacket_url: item.jacketUrl,
            youtube_url: item.youtubeUrl,
            is_deleted: false,
          })
          .eq('id', existing.id);

        if (updErr) {
          runtimeErrors.push({ index: i, message: `${item.title}: ${updErr.message}` });
          continue;
        }
        songId = existing.id;
      }
    }

    if (!songId) {
      const { data: inserted, error: insErr } = await supabase
        .from('songs')
        .insert({
          game_id: item.gameId,
          external_id: item.externalId,
          title: item.title,
          artist: item.artist,
          genre: item.genre,
          bpm_text: item.bpmText,
          version_added: item.versionAdded,
          release_date: item.releaseDate,
          jacket_url: item.jacketUrl,
          youtube_url: item.youtubeUrl,
        })
        .select('id')
        .single<{ id: string }>();

      if (insErr || !inserted) {
        runtimeErrors.push({ index: i, message: `${item.title}: ${insErr?.message ?? 'Insert failed'}` });
        continue;
      }
      songId = inserted.id;
    }

    if (item.charts.length > 0) {
      const chartRows = item.charts.map((c) => ({
        song_id: songId!,
        chart_type: c.chartType,
        difficulty: c.difficulty,
        level_display: c.levelDisplay,
        level_value: c.levelValue,
        note_designer: c.noteDesigner,
        total_notes: c.totalNotes,
        youtube_url: c.youtubeUrl,
      }));

      const { error: chartErr } = await supabase
        .from('song_charts')
        .upsert(chartRows, { onConflict: 'song_id,chart_type,difficulty' });

      if (chartErr) {
        runtimeErrors.push({ index: i, message: `${item.title} charts: ${chartErr.message}` });
        continue;
      }
    }

    importedCount += 1;
  }

  revalidatePath('/songs');
  revalidatePath('/mod');

  return ok({
    importedCount,
    duplicateCount: normalized.duplicateCount,
    errorCount: runtimeErrors.length,
    sampleErrors: runtimeErrors.slice(0, 15),
  });
}

export async function upsertGameAction(input: unknown): Promise<ActionResult<{ id: string }>> {
  const { profile } = await getCurrentUserWithProfile();
  const guard = checkWritePermission(profile, 'admin');
  if (!guard.ok) return guard;

  const parsed = gameUpsertSchema.safeParse(input);
  if (!parsed.success) {
    return fail('VALIDATION_ERROR', 'Check rhythm game catalog fields.', parsed.error.flatten().fieldErrors);
  }

  const supabase = await createServerSupabaseClient();
  if (!supabase) return fail('UNCONFIGURED', 'Supabase is not configured.');

  const { data, error } = await supabase
    .from('games')
    .upsert(
      {
        slug: parsed.data.slug,
        name: parsed.data.name,
        short_name: parsed.data.shortName,
        publisher: parsed.data.publisher,
        accent_color: parsed.data.accentColor ?? null,
        is_active: parsed.data.isActive,
        sort_order: parsed.data.sortOrder,
      },
      { onConflict: 'slug' }
    )
    .select('id')
    .single<{ id: string }>();

  if (error || !data) {
    return fail('INTERNAL_ERROR', error?.message ?? 'Could not save rhythm game.');
  }

  revalidatePath('/mod');
  revalidatePath('/map');
  revalidatePath('/songs');
  revalidatePath('/');
  return ok({ id: data.id });
}

export async function updateUserRoleAction(input: {
  targetUserId: string;
  role: UserRole;
}): Promise<ActionResult<{ updated: boolean }>> {
  const { profile } = await getCurrentUserWithProfile();
  const guard = checkWritePermission(profile, 'admin');
  if (!guard.ok) return guard;

  if (!uuidSchema.safeParse(input.targetUserId).success) {
    return fail('VALIDATION_ERROR', 'Invalid user ID.');
  }

  try {
    assertNotSelfAdminAction(guard.data.id, input.targetUserId);
  } catch (err) {
    return fail('FORBIDDEN', err instanceof Error ? err.message : 'Self-modification blocked.');
  }

  const supabase = await createServerSupabaseClient();
  if (!supabase) return fail('UNCONFIGURED', 'Supabase is not configured.');

  const { error } = await supabase
    .from('profiles')
    .update({ role: input.role })
    .eq('id', input.targetUserId);

  if (error) {
    return fail('INTERNAL_ERROR', error.message);
  }

  revalidatePath('/mod');
  return ok({ updated: true });
}

export async function setUserBanAction(input: {
  targetUserId: string;
  isBanned: boolean;
  hideForumContent?: boolean;
}): Promise<ActionResult<{ updated: boolean }>> {
  const { profile } = await getCurrentUserWithProfile();
  const guard = checkWritePermission(profile, 'admin');
  if (!guard.ok) return guard;

  if (!uuidSchema.safeParse(input.targetUserId).success) {
    return fail('VALIDATION_ERROR', 'Invalid user ID.');
  }

  try {
    assertNotSelfAdminAction(guard.data.id, input.targetUserId);
  } catch (err) {
    return fail('FORBIDDEN', err instanceof Error ? err.message : 'Self-ban blocked.');
  }

  const supabase = await createServerSupabaseClient();
  if (!supabase) return fail('UNCONFIGURED', 'Supabase is not configured.');

  const { error } = await supabase.rpc('set_user_ban', {
    p_target_user_id: input.targetUserId,
    p_is_banned: input.isBanned,
    p_hide_forum_content: Boolean(input.hideForumContent),
  });

  if (error) {
    return fail('INTERNAL_ERROR', error.message);
  }

  revalidatePath('/mod');
  revalidatePath('/forum');
  return ok({ updated: true });
}
