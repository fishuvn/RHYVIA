'use client';

import { useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AlertCircle, Eye, PenLine, Plus } from 'lucide-react';
import { createForumThreadAction } from '@/actions/forum';
import { SafeMarkdownBody } from '@/components/forum/SafeMarkdownBody';
import { Button, buttonLinkClasses } from '@/components/ui/Button';
import { FieldLabel, Input, Select, Textarea } from '@/components/ui/Input';
import { Modal } from '@/components/ui/Modal';
import type { ForumGameSummary, ForumVenueSummary } from '@/lib/data/forum';
import type { ForumCategory } from '@/lib/types/database';

interface ThreadComposerProps {
  categories: ForumCategory[];
  games: ForumGameSummary[];
  venues: ForumVenueSummary[];
  initialCategorySlug?: string | null;
  initialGameSlug?: string | null;
  initialVenueId?: string | null;
  initialOpen?: boolean;
  canPost: boolean;
  disabledReason: 'unauthenticated' | 'suspended' | 'unconfigured' | null;
}

export function ThreadComposer({
  categories,
  games,
  venues,
  initialCategorySlug,
  initialGameSlug,
  initialVenueId,
  initialOpen = false,
  canPost,
  disabledReason,
}: ThreadComposerProps) {
  const router = useRouter();
  const [open, setOpen] = useState(Boolean(initialOpen && canPost));
  const [mode, setMode] = useState<'write' | 'preview'>('write');

  const defaultCategoryId =
    categories.find((c) => c.slug === initialCategorySlug)?.id ?? categories[0]?.id ?? '';
  const defaultGameId = games.find((g) => g.slug === initialGameSlug)?.id ?? '';
  const defaultVenueId = venues.some((v) => v.id === initialVenueId) ? (initialVenueId ?? '') : '';

  const [categoryId, setCategoryId] = useState(defaultCategoryId);
  const [gameId, setGameId] = useState(defaultGameId);
  const [venueId, setVenueId] = useState(defaultVenueId);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const handleOpen = () => {
    setCategoryId(defaultCategoryId);
    setGameId(defaultGameId);
    setVenueId(defaultVenueId);
    setErrorMsg(null);
    setMode('write');
    setOpen(true);
  };

  const handleClose = () => {
    if (isPending) return;
    setOpen(false);
  };

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setErrorMsg(null);

    startTransition(async () => {
      const result = await createForumThreadAction({
        categoryId,
        gameId: gameId || null,
        venueId: venueId || null,
        title,
        body,
      });

      if (!result.ok) {
        setErrorMsg(result.message);
        return;
      }

      setTitle('');
      setBody('');
      setOpen(false);
      router.push(`/forum/${result.data.id}`);
      router.refresh();
    });
  };

  if (disabledReason === 'unauthenticated') {
    return (
      <Link href="/auth/login?next=%2Fforum" className={buttonLinkClasses('primary', 'md')}>
        <Plus className="h-4 w-4" aria-hidden="true" />
        Sign in to start thread
      </Link>
    );
  }

  if (!canPost) {
    const label =
      disabledReason === 'suspended' ? 'Account suspended' : 'Connect database to post';
    return (
      <Button variant="secondary" disabled title={label}>
        <Plus className="h-4 w-4" aria-hidden="true" />
        {label}
      </Button>
    );
  }

  return (
    <>
      <Button variant="primary" onClick={handleOpen}>
        <Plus className="h-4 w-4" aria-hidden="true" />
        New Thread
      </Button>

      <Modal
        open={open}
        onClose={handleClose}
        title="Start a Community Discussion"
        description="Share arcade tips, maintenance notes, event details, or questions with rhythm players."
        className="max-w-2xl"
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          {errorMsg ? (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-lg border border-broken/30 bg-broken-bg px-3.5 py-2.5 text-sm text-broken"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{errorMsg}</span>
            </div>
          ) : null}

          <div>
            <FieldLabel htmlFor="forum-thread-category">Category</FieldLabel>
            <Select
              id="forum-thread-category"
              value={categoryId}
              onChange={(e) => setCategoryId(e.target.value)}
              required
            >
              {categories.map((cat) => (
                <option key={cat.id} value={cat.id}>
                  {cat.name}
                </option>
              ))}
            </Select>
          </div>

          <div>
            <FieldLabel htmlFor="forum-thread-title">Title</FieldLabel>
            <Input
              id="forum-thread-title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Touch sensitivity tips for maimai DX cabinets in Shinjuku"
              minLength={3}
              maxLength={180}
              required
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <FieldLabel htmlFor="forum-thread-game">Rhythm Game (optional)</FieldLabel>
              <Select
                id="forum-thread-game"
                value={gameId}
                onChange={(e) => setGameId(e.target.value)}
              >
                <option value="">All games / General</option>
                {games.map((game) => (
                  <option key={game.id} value={game.id}>
                    {game.name}
                  </option>
                ))}
              </Select>
            </div>

            <div>
              <FieldLabel htmlFor="forum-thread-venue">Linked Arcade Venue (optional)</FieldLabel>
              <Select
                id="forum-thread-venue"
                value={venueId}
                onChange={(e) => setVenueId(e.target.value)}
                disabled={venues.length === 0}
              >
                <option value="">
                  {venues.length === 0 ? 'No venues added yet' : 'No specific venue'}
                </option>
                {venues.map((venue) => (
                  <option key={venue.id} value={venue.id}>
                    {venue.name} ({venue.city})
                  </option>
                ))}
              </Select>
            </div>
          </div>

          <div>
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <FieldLabel htmlFor="forum-thread-body" className="mb-0">
                Message
              </FieldLabel>
              <div
                className="inline-flex rounded-lg border border-line bg-subtle p-0.5 text-xs"
                role="tablist"
                aria-label="Editor view mode"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === 'write'}
                  onClick={() => setMode('write')}
                  className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition-colors cursor-pointer ${
                    mode === 'write'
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
                  aria-selected={mode === 'preview'}
                  onClick={() => setMode('preview')}
                  className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition-colors cursor-pointer ${
                    mode === 'preview'
                      ? 'bg-surface text-ink shadow-xs'
                      : 'text-ink-secondary hover:text-ink'
                  }`}
                >
                  <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                  Preview
                </button>
              </div>
            </div>

            {mode === 'write' ? (
              <Textarea
                id="forum-thread-body"
                value={body}
                onChange={(e) => setBody(e.target.value)}
                placeholder="Write clearly. Supports # headings, **bold**, - bullet lists, `code`, and https:// links."
                rows={7}
                minLength={5}
                maxLength={10000}
                required
              />
            ) : (
              <div className="min-h-44 rounded-lg border border-line bg-ground/60 p-4">
                {body.trim().length > 0 ? (
                  <SafeMarkdownBody content={body} />
                ) : (
                  <p className="text-sm text-ink-muted">Nothing to preview yet.</p>
                )}
              </div>
            )}

            <div className="mt-1.5 flex items-center justify-between text-xs text-ink-muted">
              <span>Safe Markdown only — raw HTML is shown as literal text.</span>
              <span className="font-mono tabular-nums">{body.length} / 10,000</span>
            </div>
          </div>

          <div className="flex items-center justify-end gap-2.5 border-t border-line pt-4">
            <Button type="button" variant="secondary" onClick={handleClose} disabled={isPending}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={isPending}>
              {isPending ? 'Publishing…' : 'Publish Thread'}
            </Button>
          </div>
        </form>
      </Modal>
    </>
  );
}
