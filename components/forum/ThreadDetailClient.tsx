'use client';

import { useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { DELETED_USER_HANDLE } from '@/lib/auth/deleted-user';
import {
  AlertCircle,
  ArrowBigUp,
  CheckCircle2,
  Eye,
  EyeOff,
  Flag,
  Gamepad2,
  Lock,
  MapPin,
  MessageSquare,
  PenLine,
  Pin,
  Shield,
  Unlock,
} from 'lucide-react';
import {
  createForumReplyAction,
  modUpdateThreadStateAction,
  submitContentFlagAction,
  toggleForumVoteAction,
} from '@/actions/forum';
import { ReplyTree } from '@/components/forum/ReplyTree';
import { SafeMarkdownBody } from '@/components/forum/SafeMarkdownBody';
import { Badge } from '@/components/ui/Badge';
import { Button, buttonLinkClasses } from '@/components/ui/Button';
import { FieldLabel, Textarea } from '@/components/ui/Input';
import { Modal } from '@/components/ui/Modal';
import type { ForumThreadDetail } from '@/lib/data/forum';
import { formatCalendarDate, formatRelativeTime } from '@/lib/utils';

interface ThreadDetailClientProps {
  detail: ForumThreadDetail;
}

export function ThreadDetailClient({ detail }: ThreadDetailClientProps) {
  const router = useRouter();
  const { thread, posts, totalPostsCount, permissions } = detail;

  const [voted, setVoted] = useState(thread.user_has_voted);
  const [voteCount, setVoteCount] = useState(thread.vote_count);
  const [isPinned, setIsPinned] = useState(thread.is_pinned);
  const [isLocked, setIsLocked] = useState(thread.is_locked);
  const [isHidden, setIsHidden] = useState(thread.is_hidden);

  const [replyMode, setReplyMode] = useState<'write' | 'preview'>('write');
  const [replyBody, setReplyBody] = useState('');
  const [replyError, setReplyError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  const [flagTarget, setFlagTarget] = useState<{
    targetType: 'thread' | 'post';
    targetId: string;
  } | null>(null);
  const [flagReason, setFlagReason] = useState('');
  const [flagError, setFlagError] = useState<string | null>(null);

  const [isVotePending, startVoteTransition] = useTransition();
  const [isReplyPending, startReplyTransition] = useTransition();
  const [isModPending, startModTransition] = useTransition();
  const [isFlagPending, startFlagTransition] = useTransition();

  const syncKey = `${thread.id}|${thread.user_has_voted}|${thread.vote_count}|${thread.is_pinned}|${thread.is_locked}|${thread.is_hidden}`;
  const [prevSyncKey, setPrevSyncKey] = useState(syncKey);
  if (prevSyncKey !== syncKey) {
    setPrevSyncKey(syncKey);
    setVoted(thread.user_has_voted);
    setVoteCount(thread.vote_count);
    setIsPinned(thread.is_pinned);
    setIsLocked(thread.is_locked);
    setIsHidden(thread.is_hidden);
  }

  const authorLabel = thread.author.display_name || thread.author.username;

  const handleToggleThreadVote = () => {
    if (!permissions.canVote || isHidden) return;
    setActionError(null);
    startVoteTransition(async () => {
      const res = await toggleForumVoteAction({
        targetType: 'thread',
        targetId: thread.id,
        threadId: thread.id,
      });
      if (!res.ok) {
        setActionError(res.message);
        return;
      }
      setVoted(res.data.voted);
      setVoteCount(res.data.voteCount);
    });
  };

  const handleReplySubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setReplyError(null);

    startReplyTransition(async () => {
      const res = await createForumReplyAction({
        threadId: thread.id,
        body: replyBody,
      });
      if (!res.ok) {
        setReplyError(res.message);
        return;
      }
      setReplyBody('');
      setReplyMode('write');
      router.refresh();
    });
  };

  const handleModStateUpdate = (patch: {
    isPinned?: boolean;
    isLocked?: boolean;
    isHidden?: boolean;
  }) => {
    if (!permissions.canModerate) return;
    setActionError(null);
    setStatusNotice(null);
    startModTransition(async () => {
      const res = await modUpdateThreadStateAction({
        threadId: thread.id,
        ...patch,
      });
      if (!res.ok) {
        setActionError(res.message);
        return;
      }
      setIsPinned(res.data.is_pinned);
      setIsLocked(res.data.is_locked);
      setIsHidden(res.data.is_hidden);
      setStatusNotice('Thread moderation status updated.');
      router.refresh();
    });
  };

  const handleFlagSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!flagTarget) return;
    setFlagError(null);

    startFlagTransition(async () => {
      const res = await submitContentFlagAction({
        targetType: flagTarget.targetType,
        targetId: flagTarget.targetId,
        reason: flagReason,
      });

      if (!res.ok) {
        setFlagError(res.message);
        return;
      }

      setFlagTarget(null);
      setFlagReason('');
      setStatusNotice('Flag submitted for moderator review.');
    });
  };

  const effectiveReplyDisabledReason = isHidden
    ? 'hidden'
    : isLocked
      ? 'locked'
      : permissions.replyDisabledReason;

  const canReplyNow =
    permissions.canReply && !isLocked && !isHidden && effectiveReplyDisabledReason === null;

  return (
    <div className="space-y-6">
      {/* Main Thread Surface */}
      <article className="rounded-xl border border-line bg-surface p-6 sm:p-8">
        <div className="flex flex-wrap items-center gap-2">
          {isPinned ? (
            <Badge variant="vermilion">
              <Pin className="h-3 w-3" aria-hidden="true" />
              Pinned
            </Badge>
          ) : null}
          {isLocked ? (
            <Badge variant="minor">
              <Lock className="h-3 w-3" aria-hidden="true" />
              Locked
            </Badge>
          ) : null}
          {isHidden ? (
            <Badge variant="broken">
              <EyeOff className="h-3 w-3" aria-hidden="true" />
              Hidden
            </Badge>
          ) : null}
          {thread.category ? (
            <Link href={`/forum?category=${encodeURIComponent(thread.category.slug)}`}>
              <Badge variant="neutral" className="hover:border-ink/40">
                {thread.category.name}
              </Badge>
            </Link>
          ) : null}
          {thread.game ? (
            <Link href={`/forum?game=${encodeURIComponent(thread.game.slug)}`}>
              <Badge variant="cobalt">
                <Gamepad2 className="h-3 w-3" aria-hidden="true" />
                {thread.game.name}
              </Badge>
            </Link>
          ) : null}
          {thread.venue ? (
            <Link
              href={`/venues/${thread.venue.slug}`}
              className="inline-flex items-center gap-1 rounded-full border border-line bg-ground px-2.5 py-0.5 text-xs font-medium text-ink-secondary transition-colors hover:border-cobalt/40 hover:text-cobalt"
            >
              <MapPin className="h-3 w-3" aria-hidden="true" />
              {thread.venue.name} ({thread.venue.city})
            </Link>
          ) : null}
        </div>

        <h1 className="mt-3 font-display text-2xl font-bold tracking-tight text-ink sm:text-3xl">
          {thread.title}
        </h1>

        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line pb-4 text-xs text-ink-muted">
          <span className="font-semibold text-ink">{authorLabel}</span>
          {thread.author.username !== DELETED_USER_HANDLE ? (
            <span>@{thread.author.username}</span>
          ) : null}
          {thread.author.role === 'moderator' || thread.author.role === 'admin' ? (
            <Badge variant="cobalt" className="px-2 py-0 text-[11px]">
              {thread.author.role === 'admin' ? 'Admin' : 'Moderator'}
            </Badge>
          ) : null}
          <span className="font-mono tabular-nums" title={thread.created_at}>
            Posted {formatCalendarDate(thread.created_at)} ({formatRelativeTime(thread.created_at)})
          </span>
        </div>

        <div className="mt-6">
          <SafeMarkdownBody content={thread.body} />
        </div>

        {actionError ? (
          <div
            role="alert"
            className="mt-5 flex items-center gap-2 rounded-lg border border-broken/30 bg-broken-bg px-3.5 py-2.5 text-sm text-broken"
          >
            <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{actionError}</span>
          </div>
        ) : null}

        {statusNotice ? (
          <div
            role="status"
            aria-live="polite"
            className="mt-5 flex items-center gap-2 rounded-lg border border-working/30 bg-working-bg px-3.5 py-2.5 text-sm text-working"
          >
            <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{statusNotice}</span>
          </div>
        ) : null}

        {/* Action Bar */}
        <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleToggleThreadVote}
              disabled={!permissions.canVote || isHidden || isVotePending}
              aria-pressed={voted}
              className={`inline-flex h-9 items-center gap-1.5 rounded-lg border px-3 text-sm font-medium transition-colors cursor-pointer disabled:cursor-not-allowed disabled:opacity-50 ${
                voted
                  ? 'border-vermilion/40 bg-vermilion-soft text-vermilion-ink'
                  : 'border-line-strong bg-surface text-ink hover:bg-subtle'
              }`}
            >
              <ArrowBigUp className="h-4 w-4" aria-hidden="true" />
              <span>Helpful</span>
              <span className="font-mono tabular-nums">{voteCount}</span>
            </button>

            <span className="inline-flex h-9 items-center gap-1.5 px-2 text-sm text-ink-secondary">
              <MessageSquare className="h-4 w-4 text-ink-muted" aria-hidden="true" />
              <span className="font-mono tabular-nums">{totalPostsCount}</span>
              <span>{totalPostsCount === 1 ? 'reply' : 'replies'}</span>
            </span>
          </div>

          {permissions.canFlag && !isHidden ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setFlagError(null);
                setFlagReason('');
                setFlagTarget({ targetType: 'thread', targetId: thread.id });
              }}
            >
              <Flag className="h-4 w-4" aria-hidden="true" />
              Flag thread
            </Button>
          ) : null}
        </div>

        {/* Moderator Controls Bar */}
        {permissions.canModerate ? (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-subtle/80 px-4 py-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-ink">
              <Shield className="h-4 w-4 text-cobalt" aria-hidden="true" />
              <span>Moderator Controls</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={isModPending}
                onClick={() => handleModStateUpdate({ isPinned: !isPinned })}
              >
                <Pin className="h-3.5 w-3.5" aria-hidden="true" />
                {isPinned ? 'Unpin' : 'Pin'}
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={isModPending}
                onClick={() => handleModStateUpdate({ isLocked: !isLocked })}
              >
                {isLocked ? (
                  <>
                    <Unlock className="h-3.5 w-3.5" aria-hidden="true" />
                    Unlock
                  </>
                ) : (
                  <>
                    <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                    Lock
                  </>
                )}
              </Button>
              <Button
                type="button"
                variant={isHidden ? 'secondary' : 'danger'}
                size="sm"
                disabled={isModPending}
                onClick={() => handleModStateUpdate({ isHidden: !isHidden })}
              >
                {isHidden ? (
                  <>
                    <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                    Unhide
                  </>
                ) : (
                  <>
                    <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                    Hide
                  </>
                )}
              </Button>
            </div>
          </div>
        ) : null}
      </article>

      {/* Reply Composer */}
      <section aria-labelledby="reply-section-heading" className="rounded-xl border border-line bg-surface p-6">
        <h2 id="reply-section-heading" className="font-display text-lg font-bold text-ink">
          Add a Reply
        </h2>

        {canReplyNow ? (
          <form onSubmit={handleReplySubmit} className="mt-4 space-y-3">
            {replyError ? (
              <div
                role="alert"
                className="flex items-center gap-2 rounded-lg border border-broken/30 bg-broken-bg px-3.5 py-2.5 text-sm text-broken"
              >
                <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{replyError}</span>
              </div>
            ) : null}

            <div className="flex items-center justify-between gap-2">
              <FieldLabel htmlFor="thread-reply-body" className="mb-0">
                Your reply
              </FieldLabel>
              <div
                className="inline-flex rounded-lg border border-line bg-subtle p-0.5 text-xs"
                role="tablist"
                aria-label="Reply editor mode"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={replyMode === 'write'}
                  onClick={() => setReplyMode('write')}
                  className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium cursor-pointer ${
                    replyMode === 'write'
                      ? 'bg-surface text-ink shadow-xs'
                      : 'text-ink-secondary hover:text-ink'
                  }`}
                >
                  <PenLine className="h-3.5 w-3.5" aria-hidden="true" />
                  Write
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={replyMode === 'preview'}
                  onClick={() => setReplyMode('preview')}
                  className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium cursor-pointer ${
                    replyMode === 'preview'
                      ? 'bg-surface text-ink shadow-xs'
                      : 'text-ink-secondary hover:text-ink'
                  }`}
                >
                  <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                  Preview
                </button>
              </div>
            </div>

            {replyMode === 'write' ? (
              <Textarea
                id="thread-reply-body"
                value={replyBody}
                onChange={(e) => setReplyBody(e.target.value)}
                placeholder="Share a helpful answer, confirmation, or follow-up…"
                rows={4}
                minLength={1}
                maxLength={6000}
                required
              />
            ) : (
              <div className="min-h-28 rounded-lg border border-line bg-ground/60 p-4">
                {replyBody.trim().length > 0 ? (
                  <SafeMarkdownBody content={replyBody} />
                ) : (
                  <p className="text-sm text-ink-muted">Nothing to preview yet.</p>
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs text-ink-muted">
                Safe Markdown supported; raw HTML renders as plain text.
              </span>
              <Button type="submit" variant="primary" disabled={isReplyPending}>
                {isReplyPending ? 'Posting…' : 'Post Reply'}
              </Button>
            </div>
          </form>
        ) : (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-subtle/70 px-4 py-3 text-sm text-ink-secondary">
            <div className="flex items-center gap-2">
              {effectiveReplyDisabledReason === 'locked' ? (
                <>
                  <Lock className="h-4 w-4 text-minor shrink-0" aria-hidden="true" />
                  <span>This thread is locked. New replies are closed.</span>
                </>
              ) : effectiveReplyDisabledReason === 'suspended' ? (
                <>
                  <AlertCircle className="h-4 w-4 text-broken shrink-0" aria-hidden="true" />
                  <span>Your account is suspended and cannot post replies.</span>
                </>
              ) : effectiveReplyDisabledReason === 'hidden' ? (
                <>
                  <EyeOff className="h-4 w-4 text-broken shrink-0" aria-hidden="true" />
                  <span>This thread is hidden and cannot accept new replies.</span>
                </>
              ) : (
                <>
                  <MessageSquare className="h-4 w-4 text-ink-muted shrink-0" aria-hidden="true" />
                  <span>Sign in to post a reply or mark helpful answers.</span>
                </>
              )}
            </div>

            {effectiveReplyDisabledReason === 'unauthenticated' ? (
              <Link
                href={`/auth/login?next=${encodeURIComponent(`/forum/${thread.id}`)}`}
                className={buttonLinkClasses('primary', 'sm')}
              >
                Sign in
              </Link>
            ) : null}
          </div>
        )}
      </section>

      {/* Replies Section */}
      <section aria-labelledby="replies-heading" className="rounded-xl border border-line bg-surface p-6">
        <div className="flex items-center justify-between border-b border-line pb-3">
          <h2 id="replies-heading" className="font-display text-lg font-bold text-ink">
            Replies{' '}
            <span className="font-mono text-sm font-medium tabular-nums text-ink-muted">
              ({totalPostsCount})
            </span>
          </h2>
        </div>

        {posts.length === 0 ? (
          <p className="py-8 text-center text-sm text-ink-secondary">
            No replies yet. {canReplyNow ? 'Be the first to share a response above.' : ''}
          </p>
        ) : (
          <div className="mt-2">
            <ReplyTree
              threadId={thread.id}
              nodes={posts}
              permissions={{
                ...permissions,
                canReply: canReplyNow,
                canVote: permissions.canVote && !isHidden,
                canFlag: permissions.canFlag && !isHidden,
              }}
              onRequestFlag={(targetType, targetId) => {
                setFlagError(null);
                setFlagReason('');
                setFlagTarget({ targetType, targetId });
              }}
            />
          </div>
        )}
      </section>

      {/* Flag Content Modal */}
      <Modal
        open={flagTarget !== null}
        onClose={() => {
          if (!isFlagPending) setFlagTarget(null);
        }}
        title={flagTarget?.targetType === 'thread' ? 'Flag Thread' : 'Flag Reply'}
        description="Tell moderators why this content violates community rules or needs attention."
      >
        <form onSubmit={handleFlagSubmit} className="space-y-4">
          {flagError ? (
            <div
              role="alert"
              className="flex items-center gap-2 rounded-lg border border-broken/30 bg-broken-bg px-3.5 py-2.5 text-sm text-broken"
            >
              <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{flagError}</span>
            </div>
          ) : null}

          <div>
            <FieldLabel htmlFor="forum-flag-reason">Reason</FieldLabel>
            <Textarea
              id="forum-flag-reason"
              value={flagReason}
              onChange={(e) => setFlagReason(e.target.value)}
              placeholder="e.g. Spam link, abusive language, or off-topic duplicate..."
              minLength={3}
              maxLength={500}
              rows={4}
              required
            />
            <div className="mt-1 flex justify-end font-mono text-xs tabular-nums text-ink-muted">
              {flagReason.length} / 500
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-line pt-4">
            <Button
              type="button"
              variant="secondary"
              disabled={isFlagPending}
              onClick={() => setFlagTarget(null)}
            >
              Cancel
            </Button>
            <Button type="submit" variant="danger" disabled={isFlagPending}>
              {isFlagPending ? 'Submitting…' : 'Submit Flag'}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
