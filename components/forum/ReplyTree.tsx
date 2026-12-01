'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import {
  AlertCircle,
  ArrowBigUp,
  Eye,
  EyeOff,
  Flag,
  PenLine,
  Reply,
} from 'lucide-react';
import {
  createForumReplyAction,
  modToggleHidePostAction,
  toggleForumVoteAction,
} from '@/actions/forum';
import { SafeMarkdownBody } from '@/components/forum/SafeMarkdownBody';
import { Badge } from '@/components/ui/Badge';
import { DELETED_USER_HANDLE } from '@/lib/auth/deleted-user';
import { Button } from '@/components/ui/Button';
import { Textarea } from '@/components/ui/Input';
import type { ForumPostTreeNode, ForumThreadPermissions } from '@/lib/data/forum';
import { MAX_REPLY_INDENT_DEPTH } from '@/lib/forum/tree';
import { formatRelativeTime } from '@/lib/utils';

interface ReplyTreeProps {
  threadId: string;
  nodes: ForumPostTreeNode[];
  permissions: ForumThreadPermissions;
  onRequestFlag: (targetType: 'post', targetId: string) => void;
  depth?: number;
}

interface ReplyNodeItemProps {
  threadId: string;
  node: ForumPostTreeNode;
  permissions: ForumThreadPermissions;
  onRequestFlag: (targetType: 'post', targetId: string) => void;
  depth: number;
}

function ReplyNodeItem({
  threadId,
  node,
  permissions,
  onRequestFlag,
  depth,
}: ReplyNodeItemProps) {
  const router = useRouter();
  const [voted, setVoted] = useState(node.user_has_voted);
  const [voteCount, setVoteCount] = useState(node.vote_count);
  const [isHidden, setIsHidden] = useState(node.is_hidden);
  const [replyOpen, setReplyOpen] = useState(false);
  const [replyMode, setReplyMode] = useState<'write' | 'preview'>('write');
  const [replyBody, setReplyBody] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isVotePending, startVoteTransition] = useTransition();
  const [isReplyPending, startReplyTransition] = useTransition();
  const [isModPending, startModTransition] = useTransition();

  const syncKey = `${node.id}|${node.user_has_voted}|${node.vote_count}|${node.is_hidden}`;
  const [prevSyncKey, setPrevSyncKey] = useState(syncKey);
  if (prevSyncKey !== syncKey) {
    setPrevSyncKey(syncKey);
    setVoted(node.user_has_voted);
    setVoteCount(node.vote_count);
    setIsHidden(node.is_hidden);
    if (node.is_hidden) {
      setReplyOpen(false);
    }
  }

  const authorLabel = node.author.display_name || node.author.username;

  const handleToggleVote = () => {
    if (!permissions.canVote || isHidden) return;
    setErrorMsg(null);
    startVoteTransition(async () => {
      const res = await toggleForumVoteAction({
        targetType: 'post',
        targetId: node.id,
        threadId,
      });
      if (!res.ok) {
        setErrorMsg(res.message);
        return;
      }
      setVoted(res.data.voted);
      setVoteCount(res.data.voteCount);
    });
  };

  const handleReplySubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setErrorMsg(null);

    startReplyTransition(async () => {
      const res = await createForumReplyAction({
        threadId,
        parentId: node.id,
        body: replyBody,
      });

      if (!res.ok) {
        setErrorMsg(res.message);
        return;
      }

      setReplyBody('');
      setReplyOpen(false);
      router.refresh();
    });
  };

  const handleModToggleHide = () => {
    if (!permissions.canModerate) return;
    setErrorMsg(null);
    startModTransition(async () => {
      const res = await modToggleHidePostAction({
        postId: node.id,
        threadId,
        isHidden: !isHidden,
      });
      if (!res.ok) {
        setErrorMsg(res.message);
        return;
      }
      setIsHidden(res.data.is_hidden);
      if (res.data.is_hidden) {
        setReplyOpen(false);
      }
      router.refresh();
    });
  };

  const shouldIndentChildren = depth < MAX_REPLY_INDENT_DEPTH;

  return (
    <article
      id={`post-${node.id}`}
      className={depth === 0 ? 'py-5 first:pt-2' : 'pt-4'}
    >
      <div className={isHidden ? 'opacity-70' : undefined}>
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs">
          <span className="font-semibold text-ink">{authorLabel}</span>
          {node.author.username !== DELETED_USER_HANDLE ? (
            <span className="text-ink-muted">@{node.author.username}</span>
          ) : null}
          {node.author.role === 'moderator' || node.author.role === 'admin' ? (
            <Badge variant="cobalt" className="px-2 py-0 text-[11px]">
              {node.author.role === 'admin' ? 'Admin' : 'Moderator'}
            </Badge>
          ) : null}
          <span className="font-mono tabular-nums text-ink-muted">
            {formatRelativeTime(node.created_at)}
          </span>
          {isHidden ? (
            <Badge variant="broken" className="px-2 py-0 text-[11px]">
              <EyeOff className="h-3 w-3" aria-hidden="true" />
              Hidden by moderator
            </Badge>
          ) : null}
        </div>

        <div className="mt-2.5">
          <SafeMarkdownBody content={node.body} />
        </div>

        {errorMsg ? (
          <div
            role="alert"
            className="mt-2.5 inline-flex items-center gap-1.5 rounded-md border border-broken/30 bg-broken-bg px-2.5 py-1.5 text-xs text-broken"
          >
            <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{errorMsg}</span>
          </div>
        ) : null}

        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={handleToggleVote}
            disabled={!permissions.canVote || isHidden || isVotePending}
            aria-pressed={voted}
            className={`inline-flex h-8 items-center gap-1 rounded-md border px-2.5 text-xs font-medium transition-colors cursor-pointer disabled:cursor-not-allowed disabled:opacity-50 ${
              voted
                ? 'border-vermilion/40 bg-vermilion-soft text-vermilion-ink'
                : 'border-line bg-surface text-ink-secondary hover:bg-subtle hover:text-ink'
            }`}
          >
            <ArrowBigUp className="h-4 w-4" aria-hidden="true" />
            <span className="font-mono tabular-nums">{voteCount}</span>
          </button>

          {permissions.canReply && !isHidden ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-expanded={replyOpen}
              onClick={() => {
                setErrorMsg(null);
                setReplyOpen((prev) => !prev);
              }}
            >
              <Reply className="h-3.5 w-3.5" aria-hidden="true" />
              Reply
            </Button>
          ) : null}

          {permissions.canFlag && !isHidden ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => onRequestFlag('post', node.id)}
            >
              <Flag className="h-3.5 w-3.5" aria-hidden="true" />
              Flag
            </Button>
          ) : null}

          {permissions.canModerate ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={isModPending}
              onClick={handleModToggleHide}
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
          ) : null}
        </div>

        {replyOpen && permissions.canReply && !isHidden ? (
          <form
            onSubmit={handleReplySubmit}
            className="mt-3 space-y-2.5 rounded-lg border border-line bg-ground/70 p-3.5"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-ink-secondary">
                Replying to {authorLabel}
              </span>
              <div className="inline-flex rounded-md border border-line bg-subtle p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setReplyMode('write')}
                  className={`inline-flex items-center gap-1 rounded px-2 py-0.5 font-medium cursor-pointer ${
                    replyMode === 'write' ? 'bg-surface text-ink' : 'text-ink-secondary'
                  }`}
                >
                  <PenLine className="h-3 w-3" aria-hidden="true" />
                  Write
                </button>
                <button
                  type="button"
                  onClick={() => setReplyMode('preview')}
                  className={`inline-flex items-center gap-1 rounded px-2 py-0.5 font-medium cursor-pointer ${
                    replyMode === 'preview' ? 'bg-surface text-ink' : 'text-ink-secondary'
                  }`}
                >
                  <Eye className="h-3 w-3" aria-hidden="true" />
                  Preview
                </button>
              </div>
            </div>

            {replyMode === 'write' ? (
              <Textarea
                value={replyBody}
                onChange={(e) => setReplyBody(e.target.value)}
                placeholder="Write a helpful reply…"
                rows={3}
                minLength={1}
                maxLength={6000}
                required
                aria-label={`Reply to ${authorLabel}`}
              />
            ) : (
              <div className="min-h-20 rounded-lg border border-line bg-surface p-3">
                {replyBody.trim().length > 0 ? (
                  <SafeMarkdownBody content={replyBody} />
                ) : (
                  <p className="text-xs text-ink-muted">Nothing to preview yet.</p>
                )}
              </div>
            )}

            <div className="flex items-center justify-end gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={isReplyPending}
                onClick={() => setReplyOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" variant="primary" size="sm" disabled={isReplyPending}>
                {isReplyPending ? 'Posting…' : 'Post Reply'}
              </Button>
            </div>
          </form>
        ) : null}
      </div>

      {node.children.length > 0 ? (
        <div
          className={
            shouldIndentChildren
              ? 'mt-3 border-l-2 border-line pl-4 sm:pl-5'
              : 'mt-3 border-t border-line/70 pt-2'
          }
        >
          <ReplyTree
            threadId={threadId}
            nodes={node.children}
            permissions={permissions}
            onRequestFlag={onRequestFlag}
            depth={depth + 1}
          />
        </div>
      ) : null}
    </article>
  );
}

export function ReplyTree({
  threadId,
  nodes,
  permissions,
  onRequestFlag,
  depth = 0,
}: ReplyTreeProps) {
  if (nodes.length === 0) {
    return null;
  }

  return (
    <div className={depth === 0 ? 'divide-y divide-line' : 'space-y-2'}>
      {nodes.map((node) => (
        <ReplyNodeItem
          key={node.id}
          threadId={threadId}
          node={node}
          permissions={permissions}
          onRequestFlag={onRequestFlag}
          depth={depth}
        />
      ))}
    </div>
  );
}
