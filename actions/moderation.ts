'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { CACHE_TAGS, invalidatePublicTags } from '@/lib/cache/public-cache';
import { createServerSupabaseClient, getCurrentUserWithProfile } from '@/lib/supabase/server';
import {
  checkWritePermission,
  fail,
  mapSupabaseActionError,
  ok,
  type ActionResult,
} from '@/lib/errors';
import { assertNotSelfAdminAction } from '@/lib/mod/diff';
import { parseArcadeSongsJson, type NormalizedSongImport } from '@/lib/songs/importer';
import { sanitizeCuratedYoutubeUrl } from '@/lib/songs/youtube';
import { gameUpsertSchema, songUpsertSchema } from '@/lib/validation/schemas';
import type { CabinetCondition, ReportStatus } from '@/lib/types/database';
import type { UserRole } from '@/lib/auth/route-policy';

const uuidSchema = z.string().uuid();
const reviewNoteRequiredSchema = z
  .string()
  .trim()
  .min(3, 'Provide a review note of at least 3 characters.')
  .max(1000, 'Review note is too long.');
const reviewNoteOptionalSchema = z.string().trim().max(1000).optional();

const reportStatusSchema = z.enum(['open', 'acknowledged', 'resolved', 'dismissed']);
const cabinetConditionSchema = z.enum(['working', 'minor_issue', 'out_of_order', 'unknown']);
const flagResolveStatusSchema = z.enum(['resolved', 'dismissed']);
const userRoleSchema = z.enum(['user', 'moderator', 'admin']);

const updateProblemReportModSchema = z.object({
  reportId: uuidSchema,
  status: reportStatusSchema,
  resolutionNote: z.string().trim().max(1000).optional(),
  cabinetId: uuidSchema.nullable().optional(),
  cabinetCondition: cabinetConditionSchema.optional(),
  cabinetConditionNote: z.string().trim().max(500).nullable().optional(),
  autoRestoreCabinetIfClear: z.boolean().optional(),
});

const resolveContentFlagSchema = z.object({
  flagId: uuidSchema,
  status: flagResolveStatusSchema,
  hideTarget: z.boolean().optional(),
});

const IMPORT_CHUNK_SIZE = 100;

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

  const noteCheck = reviewNoteOptionalSchema.safeParse(input.reviewNote);
  if (!noteCheck.success) {
    return fail('VALIDATION_ERROR', 'Review note must be at most 1000 characters.');
  }

  const supabase = await createServerSupabaseClient();
  if (!supabase) return fail('UNCONFIGURED', 'Supabase is not configured.');

  const { data, error } = await supabase.rpc('approve_venue_change_request', {
    p_request_id: input.requestId,
    p_review_note: noteCheck.data || null,
    p_mark_verified: Boolean(input.markVerified),
    p_force_apply: Boolean(input.forceApply),
  });

  if (error) {
    return mapSupabaseActionError(
      'approveChangeRequestAction',
      error,
      'Could not approve this change request.'
    );
  }

  invalidatePublicTags([CACHE_TAGS.VENUES, CACHE_TAGS.HOME, CACHE_TAGS.FORUM_COMPOSER]);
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

  if (!uuidSchema.safeParse(input.requestId).success) {
    return fail('VALIDATION_ERROR', 'Invalid change request ID.');
  }

  const noteCheck = reviewNoteRequiredSchema.safeParse(input.reviewNote);
  if (!noteCheck.success) {
    return fail(
      'VALIDATION_ERROR',
      noteCheck.error.issues[0]?.message ?? 'Provide a review note of at least 3 characters.'
    );
  }

  const supabase = await createServerSupabaseClient();
  if (!supabase) return fail('UNCONFIGURED', 'Supabase is not configured.');

  const { error } = await supabase.rpc('reject_venue_change_request', {
    p_request_id: input.requestId,
    p_review_note: noteCheck.data,
  });

  if (error) {
    return mapSupabaseActionError(
      'rejectChangeRequestAction',
      error,
      'Could not reject this change request.'
    );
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
  autoRestoreCabinetIfClear?: boolean;
}): Promise<ActionResult<{ updated: boolean }>> {
  const { profile } = await getCurrentUserWithProfile();
  const guard = checkWritePermission(profile, 'moderator');
  if (!guard.ok) return guard;

  const parsed = updateProblemReportModSchema.safeParse(input);
  if (!parsed.success) {
    return fail('VALIDATION_ERROR', 'Invalid problem report update parameters.');
  }

  const supabase = await createServerSupabaseClient();
  if (!supabase) return fail('UNCONFIGURED', 'Supabase is not configured.');

  let reportMutated = false;

  const { error } = await supabase
    .from('problem_reports')
    .update({
      status: parsed.data.status,
      resolved_by:
        parsed.data.status === 'resolved' || parsed.data.status === 'dismissed'
          ? guard.data.id
          : null,
      resolved_at:
        parsed.data.status === 'resolved' || parsed.data.status === 'dismissed'
          ? new Date().toISOString()
          : null,
      resolution_note: parsed.data.resolutionNote || null,
    })
    .eq('id', parsed.data.reportId);

  if (error) {
    return mapSupabaseActionError(
      'updateProblemReportModAction',
      error,
      'Could not update problem report.'
    );
  }
  reportMutated = true;

  if (parsed.data.cabinetId) {
    let targetCondition = parsed.data.cabinetCondition;
    let targetNote = parsed.data.cabinetConditionNote ?? null;

    // Only auto-restore cabinet to working if no other open/acknowledged reports remain on it
    if (parsed.data.autoRestoreCabinetIfClear && parsed.data.status === 'resolved') {
      const { count } = await supabase
        .from('problem_reports')
        .select('id', { count: 'exact', head: true })
        .eq('cabinet_id', parsed.data.cabinetId)
        .in('status', ['open', 'acknowledged'])
        .neq('id', parsed.data.reportId);

      if ((count ?? 0) === 0) {
        targetCondition = 'working';
        targetNote = null;
      } else {
        targetCondition = undefined;
      }
    }

    if (targetCondition) {
      const { error: cabErr } = await supabase
        .from('venue_cabinets')
        .update({
          condition: targetCondition,
          condition_note: targetNote,
        })
        .eq('id', parsed.data.cabinetId);

      if (cabErr) {
        if (reportMutated) {
          invalidatePublicTags([CACHE_TAGS.VENUES, CACHE_TAGS.HOME]);
          revalidatePath('/mod');
          revalidatePath('/map');
          revalidatePath('/');
        }
        return mapSupabaseActionError(
          'updateProblemReportModAction:cabinet',
          cabErr,
          'Report updated, but cabinet condition could not be changed.'
        );
      }
    }
  }

  invalidatePublicTags([CACHE_TAGS.VENUES, CACHE_TAGS.HOME]);
  revalidatePath('/mod');
  revalidatePath('/map');
  revalidatePath('/');
  return ok({ updated: true });
}

export async function resolveContentFlagAction(input: {
  flagId: string;
  status: 'resolved' | 'dismissed';
  hideTarget?: boolean;
}): Promise<ActionResult<{ updated: boolean }>> {
  const { profile } = await getCurrentUserWithProfile();
  const guard = checkWritePermission(profile, 'moderator');
  if (!guard.ok) return guard;

  const parsed = resolveContentFlagSchema.safeParse(input);
  if (!parsed.success) {
    return fail('VALIDATION_ERROR', 'Invalid flag moderation parameters.');
  }

  const supabase = await createServerSupabaseClient();
  if (!supabase) return fail('UNCONFIGURED', 'Supabase is not configured.');

  // Read authoritative target_type and target_id directly from DB instead of trusting client
  const { data: flagRow, error: fetchErr } = await supabase
    .from('content_flags')
    .select('id, target_type, target_id, status')
    .eq('id', parsed.data.flagId)
    .maybeSingle<{
      id: string;
      target_type: 'thread' | 'post' | 'problem_report';
      target_id: string;
      status: string;
    }>();

  if (fetchErr) {
    return mapSupabaseActionError('resolveContentFlagAction:fetch', fetchErr, 'Could not load flag.');
  }
  if (!flagRow) {
    return fail('NOT_FOUND', 'Content flag not found.');
  }

  const nowIso = new Date().toISOString();
  let targetMutated = false;

  if (parsed.data.hideTarget) {
    let targetErr: { code?: string | null; message?: string | null } | null = null;

    if (flagRow.target_type === 'thread') {
      const { error } = await supabase
        .from('forum_threads')
        .update({ is_hidden: true })
        .eq('id', flagRow.target_id);
      targetErr = error;
    } else if (flagRow.target_type === 'post') {
      const { error } = await supabase
        .from('forum_posts')
        .update({ is_hidden: true })
        .eq('id', flagRow.target_id);
      targetErr = error;
    } else if (flagRow.target_type === 'problem_report') {
      const { error } = await supabase
        .from('problem_reports')
        .update({
          status: 'dismissed',
          resolved_by: guard.data.id,
          resolved_at: nowIso,
          resolution_note: 'Dismissed via content flag review.',
        })
        .eq('id', flagRow.target_id);
      targetErr = error;
    }

    if (targetErr) {
      return mapSupabaseActionError(
        'resolveContentFlagAction:hideTarget',
        targetErr,
        'Failed to hide flagged content. Flag remains open.'
      );
    }
    targetMutated = true;
  }

  const { error } = await supabase
    .from('content_flags')
    .update({
      status: parsed.data.status,
      resolved_by: guard.data.id,
      resolved_at: nowIso,
    })
    .eq('id', flagRow.id);

  if (error) {
    if (targetMutated) {
      invalidatePublicTags([
        CACHE_TAGS.FORUM_THREADS,
        CACHE_TAGS.FORUM_ALL,
        CACHE_TAGS.HOME,
        CACHE_TAGS.VENUES,
      ]);
      revalidatePath('/mod');
      revalidatePath('/forum');
      revalidatePath('/map');
      revalidatePath('/');
    }
    return mapSupabaseActionError('resolveContentFlagAction:update', error, 'Could not resolve flag.');
  }

  if (targetMutated) {
    invalidatePublicTags([
      CACHE_TAGS.FORUM_THREADS,
      CACHE_TAGS.FORUM_ALL,
      CACHE_TAGS.HOME,
      CACHE_TAGS.VENUES,
    ]);
  }
  revalidatePath('/mod');
  revalidatePath('/forum');
  revalidatePath('/map');
  revalidatePath('/');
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
  const songFields = {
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
    is_locked: Boolean(parsed.data.isLocked),
  };

  let songId: string;
  let songMutated = false;

  if (parsed.data.id) {
    const { data: updated, error: updErr } = await supabase
      .from('songs')
      .update(songFields)
      .eq('id', parsed.data.id)
      .select('id')
      .maybeSingle<{ id: string }>();

    if (updErr) {
      return mapSupabaseActionError('upsertSongAction:update', updErr, 'Could not update song.');
    }
    if (!updated) {
      return fail('NOT_FOUND', 'Song not found.');
    }
    songId = updated.id;
    songMutated = true;
  } else {
    const { data: inserted, error: insErr } = await supabase
      .from('songs')
      .insert(songFields)
      .select('id')
      .single<{ id: string }>();

    if (insErr || !inserted) {
      return mapSupabaseActionError('upsertSongAction:insert', insErr, 'Could not save song.');
    }
    songId = inserted.id;
    songMutated = true;
  }

  if (parsed.data.charts.length > 0) {
    const chartRows = parsed.data.charts.map((c) => ({
      song_id: songId,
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
      if (songMutated) {
        invalidatePublicTags([CACHE_TAGS.SONGS, CACHE_TAGS.HOME]);
        revalidatePath('/songs');
        revalidatePath('/mod');
        revalidatePath('/');
      }
      return mapSupabaseActionError(
        'upsertSongAction:charts',
        chartErr,
        'Song saved, but charts could not be saved.'
      );
    }
  }

  invalidatePublicTags([CACHE_TAGS.SONGS, CACHE_TAGS.HOME]);
  revalidatePath('/songs');
  revalidatePath('/mod');
  revalidatePath('/');
  return ok({ id: songId });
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

  for (let start = 0; start < normalized.valid.length; start += IMPORT_CHUNK_SIZE) {
    const chunk = normalized.valid.slice(start, start + IMPORT_CHUNK_SIZE);
    const externalIds = chunk
      .map((s) => s.externalId)
      .filter((id): id is string => Boolean(id));

    const existingByExternalId = new Map<string, string>();
    if (externalIds.length > 0) {
      const { data: existingRows, error: lookupErr } = await supabase
        .from('songs')
        .select('id, external_id')
        .eq('game_id', input.gameId)
        .in('external_id', externalIds);

      if (lookupErr) {
        console.error('[bulkImportSongsAction:lookup]', lookupErr);
        runtimeErrors.push({
          index: start,
          message: 'Failed to look up existing songs for this chunk.',
        });
        continue;
      }

      for (const row of existingRows ?? []) {
        if (row.external_id) {
          existingByExternalId.set(row.external_id, row.id);
        }
      }
    }

    const toInsert: Array<{ offset: number; item: NormalizedSongImport }> = [];
    const toUpdate: Array<{ offset: number; id: string; item: NormalizedSongImport }> = [];

    chunk.forEach((item, idx) => {
      const existingId = item.externalId ? existingByExternalId.get(item.externalId) : undefined;
      if (existingId) {
        toUpdate.push({ offset: start + idx, id: existingId, item });
      } else {
        toInsert.push({ offset: start + idx, item });
      }
    });

    const chartRowsToUpsert: Array<{
      song_id: string;
      chart_type: string;
      difficulty: string;
      level_display: string;
      level_value: number | null;
      note_designer: string | null;
      total_notes: number | null;
      youtube_url: string | null;
    }> = [];

    // 1. Batch insert new songs in one round trip
    if (toInsert.length > 0) {
      const { data: insertedRows, error: insErr } = await supabase
        .from('songs')
        .insert(
          toInsert.map(({ item }) => ({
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
          }))
        )
        .select('id');

      if (insErr || !insertedRows) {
        console.error('[bulkImportSongsAction:batchInsert]', insErr);
        runtimeErrors.push({
          index: start,
          message: `Batch insert failed for ${toInsert.length} new songs.`,
        });
      } else {
        insertedRows.forEach((row, idx) => {
          const entry = toInsert[idx];
          if (!entry) return;
          importedCount += 1;
          for (const c of entry.item.charts) {
            chartRowsToUpsert.push({
              song_id: row.id,
              chart_type: c.chartType,
              difficulty: c.difficulty,
              level_display: c.levelDisplay,
              level_value: c.levelValue,
              note_designer: c.noteDesigner,
              total_notes: c.totalNotes,
              youtube_url: c.youtubeUrl,
            });
          }
        });
      }
    }

    // 2. Bounded-concurrency updates for existing external_id matches
    const UPDATE_CONCURRENCY = 10;
    for (let u = 0; u < toUpdate.length; u += UPDATE_CONCURRENCY) {
      const batch = toUpdate.slice(u, u + UPDATE_CONCURRENCY);
      const results = await Promise.all(
        batch.map(async ({ offset, id, item }) => {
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
            .eq('id', id);
          return { offset, id, item, updErr };
        })
      );

      for (const res of results) {
        if (res.updErr) {
          console.error('[bulkImportSongsAction:update]', res.updErr);
          runtimeErrors.push({
            index: res.offset,
            message: `${res.item.title}: failed to update existing song.`,
          });
        } else {
          importedCount += 1;
          for (const c of res.item.charts) {
            chartRowsToUpsert.push({
              song_id: res.id,
              chart_type: c.chartType,
              difficulty: c.difficulty,
              level_display: c.levelDisplay,
              level_value: c.levelValue,
              note_designer: c.noteDesigner,
              total_notes: c.totalNotes,
              youtube_url: c.youtubeUrl,
            });
          }
        }
      }
    }

    // 3. Single batch upsert for all charts in this chunk
    if (chartRowsToUpsert.length > 0) {
      const { error: chartErr } = await supabase
        .from('song_charts')
        .upsert(chartRowsToUpsert, { onConflict: 'song_id,chart_type,difficulty' });

      if (chartErr) {
        console.error('[bulkImportSongsAction:charts]', chartErr);
        runtimeErrors.push({
          index: start,
          message: `Failed to upsert ${chartRowsToUpsert.length} charts in chunk.`,
        });
      }
    }
  }

  if (importedCount > 0) {
    invalidatePublicTags([CACHE_TAGS.SONGS, CACHE_TAGS.HOME]);
    revalidatePath('/songs');
    revalidatePath('/mod');
    revalidatePath('/');
  }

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
    return mapSupabaseActionError('upsertGameAction', error, 'Could not save rhythm game.');
  }

  invalidatePublicTags([
    CACHE_TAGS.GAMES,
    CACHE_TAGS.HOME,
    CACHE_TAGS.SONGS,
    CACHE_TAGS.VENUES,
    CACHE_TAGS.FORUM_COMPOSER,
    CACHE_TAGS.FORUM_THREADS,
    CACHE_TAGS.FORUM_ALL,
  ]);
  revalidatePath('/mod');
  revalidatePath('/map');
  revalidatePath('/songs');
  revalidatePath('/forum');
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

  const parsed = z
    .object({ targetUserId: uuidSchema, role: userRoleSchema })
    .safeParse(input);
  if (!parsed.success) {
    return fail('VALIDATION_ERROR', 'Invalid user ID or role.');
  }

  try {
    assertNotSelfAdminAction(guard.data.id, parsed.data.targetUserId);
  } catch (err) {
    return fail('FORBIDDEN', err instanceof Error ? err.message : 'Self-modification blocked.');
  }

  const supabase = await createServerSupabaseClient();
  if (!supabase) return fail('UNCONFIGURED', 'Supabase is not configured.');

  const { error } = await supabase
    .from('profiles')
    .update({ role: parsed.data.role })
    .eq('id', parsed.data.targetUserId);

  if (error) {
    return mapSupabaseActionError('updateUserRoleAction', error, 'Could not update user role.');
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

  const parsed = z
    .object({
      targetUserId: uuidSchema,
      isBanned: z.boolean(),
      hideForumContent: z.boolean().optional(),
    })
    .safeParse(input);
  if (!parsed.success) {
    return fail('VALIDATION_ERROR', 'Invalid ban parameters.');
  }

  try {
    assertNotSelfAdminAction(guard.data.id, parsed.data.targetUserId);
  } catch (err) {
    return fail('FORBIDDEN', err instanceof Error ? err.message : 'Self-ban blocked.');
  }

  const supabase = await createServerSupabaseClient();
  if (!supabase) return fail('UNCONFIGURED', 'Supabase is not configured.');

  const { error } = await supabase.rpc('set_user_ban', {
    p_target_user_id: parsed.data.targetUserId,
    p_is_banned: parsed.data.isBanned,
    p_hide_forum_content: Boolean(parsed.data.hideForumContent),
  });

  if (error) {
    return mapSupabaseActionError('setUserBanAction', error, 'Could not update user suspension.');
  }

  if (parsed.data.hideForumContent) {
    invalidatePublicTags([
      CACHE_TAGS.FORUM_THREADS,
      CACHE_TAGS.FORUM_ALL,
      CACHE_TAGS.HOME,
      CACHE_TAGS.VENUES,
    ]);
    revalidatePath('/');
    revalidatePath('/map');
  }
  revalidatePath('/mod');
  revalidatePath('/forum');
  return ok({ updated: true });
}
