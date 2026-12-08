import type { Metadata } from 'next';
import { ThreadComposer } from '@/components/forum/ThreadComposer';
import { ThreadList } from '@/components/forum/ThreadList';
import {
  getForumComposerOptions,
  listForumThreads,
  MAX_FORUM_PAGE,
  MAX_FORUM_SEARCH_LENGTH,
  type ForumSortOption,
} from '@/lib/data/forum';
import { getCurrentUserWithProfile } from '@/lib/supabase/server';

export const metadata: Metadata = {
  title: 'Community Forum',
  description:
    'Global and per-venue rhythm-game discussions: arcade hunting, cabinet maintenance, local meetups, and community updates.',
};

interface ForumPageProps {
  searchParams: Promise<{
    category?: string;
    game?: string;
    venue?: string;
    q?: string;
    sort?: string;
    page?: string;
    compose?: string;
  }>;
}

export default async function ForumPage({ searchParams }: ForumPageProps) {
  const sp = await searchParams;
  const categorySlug = sp.category?.trim() || null;
  const gameSlug = sp.game?.trim() || null;
  const venueId = sp.venue?.trim() || null;
  const autoCompose = sp.compose === '1' || sp.compose === 'true';
  const q = (sp.q?.trim() || '').slice(0, MAX_FORUM_SEARCH_LENGTH);
  const sort: ForumSortOption = sp.sort === 'helpful' ? 'helpful' : 'latest';
  const parsedPage = Number.parseInt(sp.page ?? '1', 10);
  const page =
    Number.isFinite(parsedPage) && parsedPage > 0
      ? Math.min(MAX_FORUM_PAGE, parsedPage)
      : 1;

  const { profile } = await getCurrentUserWithProfile();
  const isModOrAdmin = Boolean(
    profile && !profile.is_banned && (profile.role === 'moderator' || profile.role === 'admin')
  );

  const [composerOptions, threadsResult] = await Promise.all([
    getForumComposerOptions(),
    listForumThreads({
      categorySlug,
      gameSlug,
      venueId,
      q,
      sort,
      page,
      limit: 20,
      isModOrAdmin,
    }),
  ]);

  const disabledReason: 'unauthenticated' | 'suspended' | 'unconfigured' | null =
    !composerOptions.supabaseConfigured
      ? 'unconfigured'
      : !profile
        ? 'unauthenticated'
        : profile.is_banned
          ? 'suspended'
          : null;

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:px-8">
      <header className="flex flex-col gap-4 border-b border-line pb-6 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-1.5">
          <h1 className="font-display text-3xl font-extrabold tracking-tight text-ink sm:text-4xl">
            Community Forum
          </h1>
          <p className="max-w-[65ch] text-sm text-ink-secondary">
            Discuss arcade lineups, travel tips, cabinet hardware notes, and local rhythm-game
            meetups worldwide.
          </p>
        </div>

        <div className="shrink-0">
          <ThreadComposer
            categories={composerOptions.categories}
            games={composerOptions.games}
            venues={composerOptions.venues}
            initialCategorySlug={categorySlug}
            initialGameSlug={gameSlug}
            initialVenueId={venueId}
            initialOpen={autoCompose && disabledReason === null}
            canPost={disabledReason === null}
            disabledReason={disabledReason}
          />
        </div>
      </header>

      <section className="mt-6" aria-label="Forum discussions">
        <ThreadList
          categories={composerOptions.categories}
          games={composerOptions.games}
          result={threadsResult}
          filters={{
            categorySlug,
            gameSlug,
            venueId,
            q,
            sort,
          }}
        />
      </section>
    </div>
  );
}
