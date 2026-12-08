'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import {
  CACHE_TAGS,
  forumThreadTag,
  invalidatePublicTags,
} from '@/lib/cache/public-cache';
import { createServerSupabaseClient, getCurrentUserWithProfile } from '@/lib/supabase/server';
import { checkWritePermission, fail, ok, type ActionResult } from '@/lib/errors';
import { forumPostSchema, forumThreadSchema } from '@/lib/validation/schemas';

const UUID_SCHEMA = z.string().uuid();

const toggleVoteSchema = z.object({
  targetType: z.enum(['thread', 'post']),
  targetId: UUID_SCHEMA,
  threadId: UUID_SCHEMA.optional(),
});

const contentFlagSchema = z.object({
  targetType: z.enum(['thread', 'post', 'problem_report']),
  targetId: UUID_SCHEMA,
  reason: z.string().trim().min(3, 'Provide at least 3 characters explaining the issue.').max(500),
});

const modUpdateThreadStateSchema = z
  .object({
    threadId: UUID_SCHEMA,
    isPinned: z.boolean().optional(),
    isLocked: z.boolean().optional(),
    isHidden: z.boolean().optional(),
  })
  .refine(
    (val) =>
      val.isPinned !== undefined ||
      val.isLocked !== undefined ||
      val.isHidden !== undefined,
    { message: 'Specify at least one thread state field to update.' }
  );

const modToggleHidePostSchema = z.object({
  postId: UUID_SCHEMA,
  threadId: UUID_SCHEMA,
  isHidden: z.boolean(),
});

type RateLimitAction =
  | 'create_thread'
  | 'create_reply'
  | 'toggle_vote'
  | 'submit_flag'
  | 'mod_action';

const RATE_LIMIT_CONFIG: Record<RateLimitAction, { windowMs: number; maxHits: number }> = {
  create_thread: { windowMs: 60_000, maxHits: 3 },
  create_reply: { windowMs: 60_000, maxHits: 10 },
  toggle_vote: { windowMs: 60_000, maxHits: 40 },
  submit_flag: { windowMs: 60_000, maxHits: 5 },
  mod_action: { windowMs: 60_000, maxHits: 60 },
};

const rateLimitStore = new Map<string, number[]>();
const MAX_RATE_LIMIT_KEYS = 4000;

function checkUserRateLimit(userId: string, action: RateLimitAction): boolean {
  const { windowMs, maxHits } = RATE_LIMIT_CONFIG[action];
  const now = Date.now();
  const cutoff = now - windowMs;
  const key = `${userId}:${action}`;

  if (rateLimitStore.size > MAX_RATE_LIMIT_KEYS) {
    for (const [k, timestamps] of rateLimitStore.entries()) {
      const recent = timestamps.filter((t) => t > cutoff);
      if (recent.length === 0) {
        rateLimitStore.delete(k);
      } else {
        rateLimitStore.set(k, recent);
      }
    }

    // Hard eviction cap: if fresh keys still exceed MAX_RATE_LIMIT_KEYS, evict oldest keys.
    if (rateLimitStore.size > MAX_RATE_LIMIT_KEYS) {
      for (const oldestKey of rateLimitStore.keys()) {
        if (rateLimitStore.size <= MAX_RATE_LIMIT_KEYS) break;
        rateLimitStore.delete(oldestKey);
      }
    }
  }

  const existing = rateLimitStore.get(key) ?? [];
  const active = existing.filter((t) => t > cutoff);

  if (active.length >= maxHits) {
    rateLimitStore.delete(key);
    rateLimitStore.set(key, active);
    return false;
  }

  active.push(now);
  rateLimitStore.delete(key);
  rateLimitStore.set(key, active);
  return true;
}

function handleMutationError(
  context: string,
  error: { code?: string; message?: string } | null,
  fallbackMessage: string
): ActionResult<never> {
  if (error?.code === 'PGRST116') {
    return fail('NOT_FOUND', 'Item not found.');
  }
  if (error) {
    console.error(`[forum:${context}]`, error);
  }
  return fail('INTERNAL_ERROR', fallbackMessage);
}

export async function createForumThreadAction(input: {
  categoryId: string;
  venueId?: string | null;
  gameId?: string | null;
  title: string;
  body: string;
}): Promise<ActionResult<{ id: string }>> {
  const { profile } = await getCurrentUserWithProfile();
  const guard = checkWritePermission(profile);
  if (!guard.ok) return guard;

  if (!checkUserRateLimit(guard.data.id, 'create_thread')) {
    return fail('RATE_LIMITED', 'You are creating threads too quickly. Please wait a minute.');
  }

  const parsed = forumThreadSchema.safeParse({
    categoryId: input.categoryId,
    venueId: input.venueId || null,
    gameId: input.gameId || null,
    title: input.title,
    body: input.body,
  });

  if (!parsed.success) {
    return fail(
      'VALIDATION_ERROR',
      'Check the thread title, category, and message body.',
      parsed.error.flatten().fieldErrors
    );
  }

  const supabase = await createServerSupabaseClient();
  if (!supabase) {
    return fail('UNCONFIGURED', 'Supabase is not configured.');
  }

  const { data: category } = await supabase
    .from('forum_categories')
    .select('id')
    .eq('id', parsed.data.categoryId)
    .maybeSingle<{ id: string }>();

  if (!category) {
    return fail('VALIDATION_ERROR', 'Selected forum category does not exist.', {
      categoryId: ['Choose a valid category.'],
    });
  }

  const { data, error } = await supabase
    .from('forum_threads')
    .insert({
      category_id: parsed.data.categoryId,
      venue_id: parsed.data.venueId ?? null,
      game_id: parsed.data.gameId ?? null,
      author_id: guard.data.id,
      title: parsed.data.title,
      body: parsed.data.body,
      is_pinned: false,
      is_locked: false,
      is_hidden: false,
      reply_count: 0,
    })
    .select('id')
    .single<{ id: string }>();

  if (error || !data) {
    if (error?.code === '42501') {
      return fail('FORBIDDEN', 'You do not have permission to create a thread.');
    }
    if (error?.code === '23503') {
      return fail('VALIDATION_ERROR', 'Referenced category, venue, or game could not be found.');
    }
    return handleMutationError(
      'createForumThread',
      error,
      'Could not create thread. Please try again.'
    );
  }

  const tags: string[] = [CACHE_TAGS.FORUM_THREADS, CACHE_TAGS.HOME];
  if (parsed.data.venueId) {
    tags.push(CACHE_TAGS.VENUES);
  }
  invalidatePublicTags(tags);
  revalidatePath('/forum');
  revalidatePath('/');
  return ok({ id: data.id });
}

export async function createForumReplyAction(input: {
  threadId: string;
  parentId?: string | null;
  body: string;
}): Promise<ActionResult<{ id: string }>> {
  const { profile } = await getCurrentUserWithProfile();
  const guard = checkWritePermission(profile);
  if (!guard.ok) return guard;

  if (!checkUserRateLimit(guard.data.id, 'create_reply')) {
    return fail('RATE_LIMITED', 'You are replying too quickly. Please wait a moment.');
  }

  const parsed = forumPostSchema.safeParse({
    threadId: input.threadId,
    parentId: input.parentId || null,
    body: input.body,
  });

  if (!parsed.success) {
    return fail(
      'VALIDATION_ERROR',
      'Reply body must be between 1 and 6,000 characters.',
      parsed.error.flatten().fieldErrors
    );
  }

  const supabase = await createServerSupabaseClient();
  if (!supabase) {
    return fail('UNCONFIGURED', 'Supabase is not configured.');
  }

  // Verify thread exists, is visible, and is unlocked before inserting
  const { data: thread, error: threadError } = await supabase
    .from('forum_threads')
    .select('id, venue_id, is_locked, is_hidden')
    .eq('id', parsed.data.threadId)
    .maybeSingle<{ id: string; venue_id?: string | null; is_locked: boolean; is_hidden: boolean }>();

  if (threadError || !thread) {
    return fail('NOT_FOUND', 'This discussion thread no longer exists.');
  }

  if (thread.is_hidden) {
    return fail('FORBIDDEN', 'Replies cannot be posted to a hidden thread.');
  }

  if (thread.is_locked) {
    return fail('FORBIDDEN', 'This thread is locked and no longer accepts new replies.');
  }

  if (parsed.data.parentId) {
    const { data: parentPost } = await supabase
      .from('forum_posts')
      .select('id, thread_id, is_hidden')
      .eq('id', parsed.data.parentId)
      .maybeSingle<{ id: string; thread_id: string; is_hidden: boolean }>();

    if (!parentPost || parentPost.thread_id !== parsed.data.threadId || parentPost.is_hidden) {
      return fail('VALIDATION_ERROR', 'The reply you are responding to is unavailable.');
    }
  }

  const { data, error } = await supabase
    .from('forum_posts')
    .insert({
      thread_id: parsed.data.threadId,
      parent_id: parsed.data.parentId ?? null,
      author_id: guard.data.id,
      body: parsed.data.body,
      is_hidden: false,
    })
    .select('id')
    .single<{ id: string }>();

  if (error || !data) {
    if (error?.code === '42501') {
      return fail('FORBIDDEN', 'You cannot reply to this thread right now.');
    }
    return handleMutationError(
      'createForumReply',
      error,
      'Could not post reply. Please try again.'
    );
  }

  const replyTags: string[] = [
    CACHE_TAGS.FORUM_THREADS,
    forumThreadTag(parsed.data.threadId),
    CACHE_TAGS.HOME,
  ];
  if (thread.venue_id) {
    replyTags.push(CACHE_TAGS.VENUES);
  }
  invalidatePublicTags(replyTags);
  revalidatePath('/forum');
  revalidatePath(`/forum/${parsed.data.threadId}`);
  revalidatePath('/');
  return ok({ id: data.id });
}

export async function toggleForumVoteAction(input: {
  targetType: 'thread' | 'post';
  targetId: string;
  threadId?: string;
}): Promise<ActionResult<{ voted: boolean; voteCount: number }>> {
  const { profile } = await getCurrentUserWithProfile();
  const guard = checkWritePermission(profile);
  if (!guard.ok) return guard;

  if (!checkUserRateLimit(guard.data.id, 'toggle_vote')) {
    return fail('RATE_LIMITED', 'Too many vote toggles. Please pause briefly.');
  }

  const parsed = toggleVoteSchema.safeParse(input);
  if (!parsed.success) {
    return fail('VALIDATION_ERROR', 'Invalid vote target.');
  }

  const supabase = await createServerSupabaseClient();
  if (!supabase) {
    return fail('UNCONFIGURED', 'Supabase is not configured.');
  }

  const { targetType, targetId, threadId } = parsed.data;

  const { data: existingVote } = await supabase
    .from('forum_votes')
    .select('user_id')
    .eq('user_id', guard.data.id)
    .eq('target_type', targetType)
    .eq('target_id', targetId)
    .maybeSingle<{ user_id: string }>();

  let voted: boolean;
  if (existingVote) {
    const { error } = await supabase
      .from('forum_votes')
      .delete()
      .eq('user_id', guard.data.id)
      .eq('target_type', targetType)
      .eq('target_id', targetId);

    if (error) {
      return handleMutationError(
        'toggleForumVote:delete',
        error,
        'Could not update vote. Please try again.'
      );
    }
    voted = false;
  } else {
    const { error } = await supabase.from('forum_votes').insert({
      user_id: guard.data.id,
      target_type: targetType,
      target_id: targetId,
    });

    if (error) {
      if (error.code === '42501') {
        return fail('FORBIDDEN', 'Cannot vote on unavailable or hidden content.');
      }
      if (error.code === '23505') {
        voted = true;
      } else {
        return handleMutationError(
          'toggleForumVote:insert',
          error,
          'Could not update vote. Please try again.'
        );
      }
    } else {
      voted = true;
    }
  }

  const { count } = await supabase
    .from('forum_votes')
    .select('user_id', { count: 'exact', head: true })
    .eq('target_type', targetType)
    .eq('target_id', targetId);

  const voteThreadId = targetType === 'thread' ? targetId : threadId;
  invalidatePublicTags(
    voteThreadId
      ? [CACHE_TAGS.FORUM_THREADS, forumThreadTag(voteThreadId)]
      : [CACHE_TAGS.FORUM_THREADS, CACHE_TAGS.FORUM_ALL]
  );
  revalidatePath('/forum');
  if (targetType === 'thread') {
    revalidatePath(`/forum/${targetId}`);
  } else if (threadId) {
    revalidatePath(`/forum/${threadId}`);
  }

  return ok({ voted, voteCount: count ?? 0 });
}

export async function submitContentFlagAction(input: {
  targetType: 'thread' | 'post' | 'problem_report';
  targetId: string;
  reason: string;
}): Promise<ActionResult<{ id: string }>> {
  const { profile } = await getCurrentUserWithProfile();
  const guard = checkWritePermission(profile);
  if (!guard.ok) return guard;

  if (!checkUserRateLimit(guard.data.id, 'submit_flag')) {
    return fail('RATE_LIMITED', 'You have submitted several flags recently. Please wait a minute.');
  }

  const parsed = contentFlagSchema.safeParse(input);
  if (!parsed.success) {
    return fail(
      'VALIDATION_ERROR',
      'Provide a clear reason between 3 and 500 characters.',
      parsed.error.flatten().fieldErrors
    );
  }

  const supabase = await createServerSupabaseClient();
  if (!supabase) {
    return fail('UNCONFIGURED', 'Supabase is not configured.');
  }

  const { data, error } = await supabase
    .from('content_flags')
    .insert({
      reporter_id: guard.data.id,
      target_type: parsed.data.targetType,
      target_id: parsed.data.targetId,
      reason: parsed.data.reason,
      status: 'open',
    })
    .select('id')
    .single<{ id: string }>();

  if (error || !data) {
    if (error?.code === '23505') {
      return fail('CONFLICT', 'You already have an open report on this item.');
    }
    if (error?.code === '42501') {
      return fail('FORBIDDEN', 'This item cannot be flagged right now.');
    }
    return handleMutationError(
      'submitContentFlag',
      error,
      'Could not submit flag. Please try again.'
    );
  }

  revalidatePath('/mod');
  return ok({ id: data.id });
}

export async function modUpdateThreadStateAction(input: {
  threadId: string;
  isPinned?: boolean;
  isLocked?: boolean;
  isHidden?: boolean;
}): Promise<
  ActionResult<{
    id: string;
    is_pinned: boolean;
    is_locked: boolean;
    is_hidden: boolean;
  }>
> {
  const { profile } = await getCurrentUserWithProfile();
  const guard = checkWritePermission(profile, 'moderator');
  if (!guard.ok) return guard;

  if (!checkUserRateLimit(guard.data.id, 'mod_action')) {
    return fail('RATE_LIMITED', 'Moderator action rate limit reached. Pause briefly.');
  }

  const parsed = modUpdateThreadStateSchema.safeParse(input);
  if (!parsed.success) {
    return fail('VALIDATION_ERROR', 'Invalid thread moderation update.');
  }

  const supabase = await createServerSupabaseClient();
  if (!supabase) {
    return fail('UNCONFIGURED', 'Supabase is not configured.');
  }

  const patch: { is_pinned?: boolean; is_locked?: boolean; is_hidden?: boolean } = {};
  if (parsed.data.isPinned !== undefined) patch.is_pinned = parsed.data.isPinned;
  if (parsed.data.isLocked !== undefined) patch.is_locked = parsed.data.isLocked;
  if (parsed.data.isHidden !== undefined) patch.is_hidden = parsed.data.isHidden;

  const { data, error } = await supabase
    .from('forum_threads')
    .update(patch)
    .eq('id', parsed.data.threadId)
    .select('id, is_pinned, is_locked, is_hidden')
    .single<{ id: string; is_pinned: boolean; is_locked: boolean; is_hidden: boolean }>();

  if (error || !data) {
    if (error?.code === '42501') {
      return fail('FORBIDDEN', 'Moderator permissions are required for this action.');
    }
    return handleMutationError(
      'modUpdateThreadState',
      error,
      'Could not update thread state. Please try again.'
    );
  }

  invalidatePublicTags([
    CACHE_TAGS.FORUM_THREADS,
    forumThreadTag(parsed.data.threadId),
    CACHE_TAGS.HOME,
    CACHE_TAGS.VENUES,
  ]);
  revalidatePath('/forum');
  revalidatePath(`/forum/${parsed.data.threadId}`);
  revalidatePath('/mod');
  revalidatePath('/');
  return ok(data);
}

export async function modToggleHidePostAction(input: {
  postId: string;
  threadId: string;
  isHidden: boolean;
}): Promise<ActionResult<{ id: string; is_hidden: boolean }>> {
  const { profile } = await getCurrentUserWithProfile();
  const guard = checkWritePermission(profile, 'moderator');
  if (!guard.ok) return guard;

  if (!checkUserRateLimit(guard.data.id, 'mod_action')) {
    return fail('RATE_LIMITED', 'Moderator action rate limit reached. Pause briefly.');
  }

  const parsed = modToggleHidePostSchema.safeParse(input);
  if (!parsed.success) {
    return fail('VALIDATION_ERROR', 'Invalid reply moderation update.');
  }

  const supabase = await createServerSupabaseClient();
  if (!supabase) {
    return fail('UNCONFIGURED', 'Supabase is not configured.');
  }

  const { data, error } = await supabase
    .from('forum_posts')
    .update({ is_hidden: parsed.data.isHidden })
    .eq('id', parsed.data.postId)
    .eq('thread_id', parsed.data.threadId)
    .select('id, is_hidden')
    .single<{ id: string; is_hidden: boolean }>();

  if (error || !data) {
    if (error?.code === '42501') {
      return fail('FORBIDDEN', 'Moderator permissions are required for this action.');
    }
    return handleMutationError(
      'modToggleHidePost',
      error,
      'Could not update reply visibility. Please try again.'
    );
  }

  let shouldInvalidateVenues = false;
  try {
    const { data: threadRow, error: threadLookupErr } = await supabase
      .from('forum_threads')
      .select('venue_id')
      .eq('id', parsed.data.threadId)
      .maybeSingle<{ venue_id: string | null }>();
    shouldInvalidateVenues = Boolean(threadLookupErr || threadRow?.venue_id);
  } catch {
    shouldInvalidateVenues = true;
  }

  const hidePostTags: string[] = [
    CACHE_TAGS.FORUM_THREADS,
    forumThreadTag(parsed.data.threadId),
    CACHE_TAGS.HOME,
  ];
  if (shouldInvalidateVenues) {
    hidePostTags.push(CACHE_TAGS.VENUES);
  }
  invalidatePublicTags(hidePostTags);
  revalidatePath('/forum');
  revalidatePath(`/forum/${parsed.data.threadId}`);
  revalidatePath('/mod');
  revalidatePath('/');
  return ok(data);
}
