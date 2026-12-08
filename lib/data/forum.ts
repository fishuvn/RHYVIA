import type { SupabaseClient } from '@supabase/supabase-js';
import { CACHE_TAGS, cachedPublic, forumThreadTag } from '@/lib/cache/public-cache';
import { isSupabaseConfigured } from '@/lib/env';
import { createPublicSupabaseClient } from '@/lib/supabase/public';
import { createServerSupabaseClient, type ProfileSummary } from '@/lib/supabase/server';
import { CANONICAL_RHYTHM_GAMES } from '@/lib/data/games-catalog';
import { makeDeletedAuthorSummary } from '@/lib/auth/deleted-user';
import { buildReplyTree, type ReplyTreeNode } from '@/lib/forum/tree';
import type { ForumCategory, UserRole } from '@/lib/types/database';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const FORUM_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_FORUM_SLUG_LENGTH = 64;

function isValidForumSlug(slug: string): boolean {
  return slug.length >= 1 && slug.length <= MAX_FORUM_SLUG_LENGTH && FORUM_SLUG_RE.test(slug);
}

class ForumTransientError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ForumTransientError';
  }
}

class ForumUnconfiguredError extends Error {
  constructor() {
    super('FORUM_UNCONFIGURED');
    this.name = 'ForumUnconfiguredError';
  }
}

class ForumThreadNotFoundError extends Error {
  constructor() {
    super('FORUM_THREAD_NOT_FOUND');
    this.name = 'ForumThreadNotFoundError';
  }
}

class ForumFilterNotFoundError extends Error {
  readonly activeVenue: ForumVenueSummary | null;

  constructor(activeVenue: ForumVenueSummary | null = null) {
    super('FORUM_FILTER_NOT_FOUND');
    this.name = 'ForumFilterNotFoundError';
    this.activeVenue = activeVenue;
  }
}

export const MAX_FORUM_SEARCH_LENGTH = 100;
export const MAX_FORUM_PAGE = 500;
const MAX_CACHED_FORUM_PAGE = 20;
const HELPFUL_SORT_WINDOW = 200;

/**
 * Fallback forum categories matching supabase/seed.sql (5 canonical categories)
 * so /forum stays usable before Supabase is configured.
 */
export const CANONICAL_FORUM_CATEGORIES: readonly ForumCategory[] = [
  {
    id: '00000000-0000-4000-8000-000000000001',
    slug: 'general',
    name: 'General Discussion',
    description:
      'Rhythm-game news, personal milestones, and community conversation across all titles.',
    sort_order: 1,
    created_at: '2026-01-01T00:00:00.000Z',
  },
  {
    id: '00000000-0000-4000-8000-000000000002',
    slug: 'arcade-hunting',
    name: 'Arcade Hunting & Travel',
    description:
      'Finding cabinets while traveling, regional scene tips, and arcade recommendations.',
    sort_order: 2,
    created_at: '2026-01-01T00:00:00.000Z',
  },
  {
    id: '00000000-0000-4000-8000-000000000003',
    slug: 'hardware-tech',
    name: 'Hardware & Maintenance',
    description:
      'Buttons, touch rings, sensors, e-amusement/Aime card notes, and cabinet care.',
    sort_order: 3,
    created_at: '2026-01-01T00:00:00.000Z',
  },
  {
    id: '00000000-0000-4000-8000-000000000004',
    slug: 'events-meetups',
    name: 'Events & Meetups',
    description:
      'Local tournaments, casual arcade sessions, and international community meetups.',
    sort_order: 4,
    created_at: '2026-01-01T00:00:00.000Z',
  },
  {
    id: '00000000-0000-4000-8000-000000000005',
    slug: 'site-feedback',
    name: 'Site Feedback',
    description:
      'Bug reports, map data suggestions, and feature ideas for RHYVIA.',
    sort_order: 5,
    created_at: '2026-01-01T00:00:00.000Z',
  },
] as const;

export type ForumSortOption = 'latest' | 'helpful';

export interface ForumAuthorSummary {
  id: string;
  username: string;
  display_name: string | null;
  role: UserRole;
}

export interface ForumCategorySummary {
  id: string;
  slug: string;
  name: string;
}

export interface ForumVenueSummary {
  id: string;
  slug: string;
  name: string;
  city: string;
  country_code: string;
}

export interface ForumGameSummary {
  id: string;
  slug: string;
  name: string;
  short_name: string;
  accent_color: string | null;
}

export interface ForumThreadListItem {
  id: string;
  title: string;
  body_excerpt: string;
  is_pinned: boolean;
  is_locked: boolean;
  is_hidden: boolean;
  reply_count: number;
  vote_count: number;
  last_activity_at: string;
  created_at: string;
  author: ForumAuthorSummary;
  category: ForumCategorySummary | null;
  venue: ForumVenueSummary | null;
  game: ForumGameSummary | null;
}

export interface ListForumThreadsParams {
  categorySlug?: string | null;
  gameSlug?: string | null;
  venueId?: string | null;
  q?: string | null;
  sort?: ForumSortOption;
  page?: number;
  limit?: number;
  viewerRole?: UserRole | null;
  isModOrAdmin?: boolean;
}

export interface ForumThreadListResult {
  threads: ForumThreadListItem[];
  totalCount: number;
  page: number;
  limit: number;
  hasMore: boolean;
  supabaseConfigured: boolean;
  activeVenue: ForumVenueSummary | null;
}

export interface ForumPostItem {
  id: string;
  thread_id: string;
  parent_id: string | null;
  author_id: string | null;
  body: string;
  is_hidden: boolean;
  created_at: string;
  updated_at: string;
  vote_count: number;
  user_has_voted: boolean;
  author: ForumAuthorSummary;
}

export type ForumPostTreeNode = ReplyTreeNode<ForumPostItem>;

export type ReplyDisabledReason = 'unauthenticated' | 'suspended' | 'locked' | 'hidden' | null;

export interface ForumThreadPermissions {
  canReply: boolean;
  canVote: boolean;
  canFlag: boolean;
  canModerate: boolean;
  replyDisabledReason: ReplyDisabledReason;
}

export interface ForumThreadDetail {
  thread: {
    id: string;
    title: string;
    body: string;
    is_pinned: boolean;
    is_locked: boolean;
    is_hidden: boolean;
    reply_count: number;
    vote_count: number;
    user_has_voted: boolean;
    last_activity_at: string;
    created_at: string;
    updated_at: string;
    author: ForumAuthorSummary;
    category: ForumCategorySummary | null;
    venue: ForumVenueSummary | null;
    game: ForumGameSummary | null;
  };
  posts: ForumPostTreeNode[];
  totalPostsCount: number;
  permissions: ForumThreadPermissions;
}

export interface ForumComposerOptions {
  categories: ForumCategory[];
  games: ForumGameSummary[];
  venues: ForumVenueSummary[];
  supabaseConfigured: boolean;
}

function unwrapRelation<T>(value: T | T[] | null | undefined): T | null {
  if (!value) return null;
  return Array.isArray(value) ? (value[0] ?? null) : value;
}

function escapeIlikePattern(input: string): string {
  // Strip PostgREST wildcard '*' before escaping SQL LIKE metacharacters.
  return input
    .replace(/\*/g, '')
    .trim()
    .slice(0, MAX_FORUM_SEARCH_LENGTH)
    .replace(/[%_\\]/g, (ch) => `\\${ch}`);
}

function buildExcerpt(body: string, maxLength = 180): string {
  const flat = body.replace(/\s+/g, ' ').trim();
  if (flat.length <= maxLength) return flat;
  return `${flat.slice(0, maxLength - 1).trimEnd()}…`;
}

const cachedForumCategories = cachedPublic(
  async (): Promise<ForumCategory[]> => {
    const supabase = createPublicSupabaseClient();
    if (!supabase) {
      throw new ForumUnconfiguredError();
    }

    const { data, error } = await supabase
      .from('forum_categories')
      .select('id, slug, name, description, sort_order, created_at')
      .order('sort_order', { ascending: true })
      .order('name', { ascending: true });

    if (error) {
      throw new ForumTransientError(error.message);
    }

    if (!data || data.length === 0) {
      return [...CANONICAL_FORUM_CATEGORIES];
    }

    return data as ForumCategory[];
  },
  ['public:forum-categories'],
  { revalidate: 3600, tags: [CACHE_TAGS.FORUM_CATEGORIES] }
);

export async function getForumCategories(): Promise<ForumCategory[]> {
  if (!isSupabaseConfigured()) {
    return [...CANONICAL_FORUM_CATEGORIES];
  }
  try {
    return await cachedForumCategories();
  } catch {
    return [...CANONICAL_FORUM_CATEGORIES];
  }
}

function unconfiguredComposerOptions(): ForumComposerOptions {
  return {
    categories: [...CANONICAL_FORUM_CATEGORIES],
    games: CANONICAL_RHYTHM_GAMES.map((g, index) => ({
      id: `00000000-0000-4000-8100-${String(index + 1).padStart(12, '0')}`,
      slug: g.slug,
      name: g.name,
      short_name: g.short_name,
      accent_color: null,
    })),
    venues: [],
    supabaseConfigured: false,
  };
}

const cachedForumComposerOptions = cachedPublic(
  async (): Promise<ForumComposerOptions> => {
    const supabase = createPublicSupabaseClient();
    if (!supabase) {
      throw new ForumUnconfiguredError();
    }

    const [categoriesRes, gamesRes, venuesRes] = await Promise.all([
      supabase
        .from('forum_categories')
        .select('id, slug, name, description, sort_order, created_at')
        .order('sort_order', { ascending: true }),
      supabase
        .from('games')
        .select('id, slug, name, short_name, accent_color')
        .eq('is_active', true)
        .order('sort_order', { ascending: true }),
      supabase
        .from('venues')
        .select('id, slug, name, city, country_code')
        .neq('status', 'permanently_closed')
        .order('name', { ascending: true })
        .limit(100),
    ]);

    const queryError = categoriesRes.error ?? gamesRes.error ?? venuesRes.error;
    if (queryError) {
      throw new ForumTransientError(queryError.message ?? 'Forum composer options query failed.');
    }

    const categories =
      categoriesRes.data && categoriesRes.data.length > 0
        ? (categoriesRes.data as ForumCategory[])
        : [...CANONICAL_FORUM_CATEGORIES];

    const games = (gamesRes.data ?? []) as ForumGameSummary[];
    const venues = (venuesRes.data ?? []) as ForumVenueSummary[];

    return {
      categories,
      games,
      venues,
      supabaseConfigured: true,
    };
  },
  ['public:forum-composer-options'],
  {
    revalidate: 300,
    tags: [
      CACHE_TAGS.FORUM_COMPOSER,
      CACHE_TAGS.FORUM_CATEGORIES,
      CACHE_TAGS.GAMES,
      CACHE_TAGS.VENUES,
    ],
  }
);

export async function getForumComposerOptions(): Promise<ForumComposerOptions> {
  if (!isSupabaseConfigured()) {
    return unconfiguredComposerOptions();
  }
  try {
    return await cachedForumComposerOptions();
  } catch (error) {
    if (error instanceof ForumUnconfiguredError) {
      return unconfiguredComposerOptions();
    }
    return {
      categories: [...CANONICAL_FORUM_CATEGORIES],
      games: [],
      venues: [],
      supabaseConfigured: true,
    };
  }
}

async function executeListForumThreads(
  supabase: SupabaseClient | null,
  options: {
    categorySlug: string | null;
    gameSlug: string | null;
    validVenueId: string | null;
    sanitizedQ: string;
    sort: ForumSortOption;
    page: number;
    limit: number;
    onlyVisible: boolean;
    throwOnError?: boolean;
  }
): Promise<ForumThreadListResult> {
  const {
    categorySlug,
    gameSlug,
    validVenueId,
    sanitizedQ,
    sort,
    page,
    limit,
    onlyVisible,
    throwOnError = false,
  } = options;

  if (!supabase) {
    if (throwOnError) {
      throw new ForumUnconfiguredError();
    }
    return {
      threads: [],
      totalCount: 0,
      page,
      limit,
      hasMore: false,
      supabaseConfigured: false,
      activeVenue: null,
    };
  }

  // Resolve optional filter IDs in parallel
  const [catRes, gameRes, venueRes] = await Promise.all([
    categorySlug
      ? supabase
          .from('forum_categories')
          .select('id')
          .eq('slug', categorySlug)
          .maybeSingle<{ id: string }>()
      : Promise.resolve({ data: null, error: null }),
    gameSlug
      ? supabase
          .from('games')
          .select('id')
          .eq('slug', gameSlug)
          .maybeSingle<{ id: string }>()
      : Promise.resolve({ data: null, error: null }),
    validVenueId
      ? supabase
          .from('venues')
          .select('id, slug, name, city, country_code')
          .eq('id', validVenueId)
          .maybeSingle<ForumVenueSummary>()
      : Promise.resolve({ data: null, error: null }),
  ]);

  const filterLookupError = catRes.error ?? gameRes.error ?? venueRes.error;
  if (filterLookupError && throwOnError) {
    throw new ForumTransientError(filterLookupError.message ?? 'Forum filter lookup failed.');
  }

  const activeVenue = venueRes.data ?? null;

  if (validVenueId && !venueRes.data) {
    if (throwOnError) {
      throw new ForumFilterNotFoundError(null);
    }
    return {
      threads: [],
      totalCount: 0,
      page,
      limit,
      hasMore: false,
      supabaseConfigured: true,
      activeVenue: null,
    };
  }

  if (categorySlug && !catRes.data) {
    if (throwOnError) {
      throw new ForumFilterNotFoundError(activeVenue);
    }
    return {
      threads: [],
      totalCount: 0,
      page,
      limit,
      hasMore: false,
      supabaseConfigured: true,
      activeVenue,
    };
  }

  if (gameSlug && !gameRes.data) {
    if (throwOnError) {
      throw new ForumFilterNotFoundError(activeVenue);
    }
    return {
      threads: [],
      totalCount: 0,
      page,
      limit,
      hasMore: false,
      supabaseConfigured: true,
      activeVenue,
    };
  }

  let query = supabase
    .from('forum_threads')
    .select(
      `
        id,
        author_id,
        title,
        body,
        is_pinned,
        is_locked,
        is_hidden,
        reply_count,
        last_activity_at,
        created_at,
        forum_categories(id, slug, name),
        venues(id, slug, name, city, country_code),
        games(id, slug, name, short_name, accent_color)
      `,
      { count: 'exact' }
    );

  if (onlyVisible) {
    query = query.eq('is_hidden', false);
  }
  if (catRes.data?.id) {
    query = query.eq('category_id', catRes.data.id);
  }
  if (gameRes.data?.id) {
    query = query.eq('game_id', gameRes.data.id);
  }
  if (validVenueId) {
    query = query.eq('venue_id', validVenueId);
  }
  if (sanitizedQ.length > 0) {
    query = query.ilike('title', `%${sanitizedQ}%`);
  }

  query = query
    .order('is_pinned', { ascending: false })
    .order('last_activity_at', { ascending: false });

  const from = (page - 1) * limit;
  const to = from + limit - 1;

  // For "helpful" sort, fetch up to HELPFUL_SORT_WINDOW matching threads so vote-count ordering
  // works accurately without requiring an additional SQL RPC.
  const windowedQuery =
    sort === 'helpful' ? query.range(0, HELPFUL_SORT_WINDOW - 1) : query.range(from, to);

  const { data: rows, count, error } = await windowedQuery;

  if (error || !rows) {
    if (throwOnError) {
      throw new ForumTransientError(error?.message ?? 'Forum threads query failed.');
    }
    return {
      threads: [],
      totalCount: 0,
      page,
      limit,
      hasMore: false,
      supabaseConfigured: true,
      activeVenue,
    };
  }

  const threadIds = rows.map((row) => row.id as string);
  const voteCounts = new Map<string, number>();

  if (threadIds.length > 0) {
    const { data: votes, error: votesError } = await supabase
      .from('forum_votes')
      .select('target_id')
      .eq('target_type', 'thread')
      .in('target_id', threadIds);

    if (votesError && throwOnError) {
      throw new ForumTransientError(votesError.message ?? 'Forum thread votes query failed.');
    }

    for (const vote of votes ?? []) {
      const tid = vote.target_id as string;
      voteCounts.set(tid, (voteCounts.get(tid) ?? 0) + 1);
    }
  }

  type RawThreadRow = {
    id: string;
    author_id: string | null;
    title: string;
    body: string;
    is_pinned: boolean;
    is_locked: boolean;
    is_hidden: boolean;
    reply_count: number;
    last_activity_at: string;
    created_at: string;
    forum_categories: ForumCategorySummary | ForumCategorySummary[] | null;
    venues: ForumVenueSummary | ForumVenueSummary[] | null;
    games: ForumGameSummary | ForumGameSummary[] | null;
  };

  const typedRows = rows as unknown as RawThreadRow[];
  const authorIds = Array.from(
    new Set(typedRows.map((r) => r.author_id).filter((id): id is string => Boolean(id)))
  ).slice(0, 100);
  const authorMap = new Map<string, ForumAuthorSummary>();
  if (authorIds.length > 0) {
    const { data: publicProfiles, error: profilesError } = await supabase.rpc(
      'get_public_profiles',
      {
        p_user_ids: authorIds,
      }
    );
    if (profilesError && throwOnError) {
      throw new ForumTransientError(profilesError.message ?? 'Forum author lookup failed.');
    }
    for (const p of (publicProfiles ?? []) as Array<{
      id: string;
      username: string;
      display_name: string | null;
    }>) {
      authorMap.set(p.id, {
        id: p.id,
        username: p.username,
        display_name: p.display_name,
        role: 'user',
      });
    }
  }

  let items: ForumThreadListItem[] = typedRows.map((row) => {
    const author = (row.author_id ? authorMap.get(row.author_id) : null) ?? makeDeletedAuthorSummary();
    return {
      id: row.id,
      title: row.title,
      body_excerpt: buildExcerpt(row.body),
      is_pinned: row.is_pinned,
      is_locked: row.is_locked,
      is_hidden: row.is_hidden,
      reply_count: row.reply_count,
      vote_count: voteCounts.get(row.id) ?? 0,
      last_activity_at: row.last_activity_at,
      created_at: row.created_at,
      author,
      category: unwrapRelation(row.forum_categories),
      venue: unwrapRelation(row.venues),
      game: unwrapRelation(row.games),
    };
  });

  if (sort === 'helpful') {
    items.sort((a, b) => {
      if (a.is_pinned !== b.is_pinned) return a.is_pinned ? -1 : 1;
      if (a.vote_count !== b.vote_count) return b.vote_count - a.vote_count;
      return b.last_activity_at.localeCompare(a.last_activity_at);
    });
    items = items.slice(from, from + limit);
  }

  const totalCount = count ?? items.length;
  const effectiveTotal =
    sort === 'helpful' ? Math.min(totalCount, HELPFUL_SORT_WINDOW) : totalCount;

  return {
    threads: items,
    totalCount,
    page,
    limit,
    hasMore: from + items.length < effectiveTotal,
    supabaseConfigured: true,
    activeVenue,
  };
}

const cachedPublicForumThreads = cachedPublic(
  async (
    categorySlug: string | null,
    gameSlug: string | null,
    validVenueId: string | null,
    sort: ForumSortOption,
    page: number,
    limit: number
  ): Promise<ForumThreadListResult> => {
    const supabase = createPublicSupabaseClient();
    return executeListForumThreads(supabase, {
      categorySlug,
      gameSlug,
      validVenueId,
      sanitizedQ: '',
      sort,
      page,
      limit,
      onlyVisible: true,
      throwOnError: true,
    });
  },
  ['public:forum-threads'],
  { revalidate: 30, tags: [CACHE_TAGS.FORUM_THREADS] }
);

export async function listForumThreads(
  params: ListForumThreadsParams = {}
): Promise<ForumThreadListResult> {
  const page = Math.min(MAX_FORUM_PAGE, Math.max(1, Math.floor(params.page ?? 1)));
  const limit = Math.min(50, Math.max(1, Math.floor(params.limit ?? 20)));
  const sort: ForumSortOption = params.sort === 'helpful' ? 'helpful' : 'latest';
  const sanitizedQ = escapeIlikePattern(params.q?.trim().slice(0, MAX_FORUM_SEARCH_LENGTH) ?? '');
  const validVenueId = params.venueId && UUID_RE.test(params.venueId) ? params.venueId : null;
  const rawCategorySlug = params.categorySlug?.trim().toLowerCase() || null;
  const rawGameSlug = params.gameSlug?.trim().toLowerCase() || null;
  const hasInvalidCategorySlug = Boolean(rawCategorySlug && !isValidForumSlug(rawCategorySlug));
  const hasInvalidGameSlug = Boolean(rawGameSlug && !isValidForumSlug(rawGameSlug));
  const categorySlug = hasInvalidCategorySlug ? null : rawCategorySlug;
  const gameSlug = hasInvalidGameSlug ? null : rawGameSlug;

  const isModOrAdmin =
    params.isModOrAdmin !== undefined
      ? Boolean(params.isModOrAdmin)
      : params.viewerRole === 'moderator' || params.viewerRole === 'admin';

  // Moderators/admins (who can view hidden threads) and free-text searches bypass public cache.
  if (isModOrAdmin || sanitizedQ.length > 0) {
    if (hasInvalidCategorySlug || hasInvalidGameSlug) {
      return {
        threads: [],
        totalCount: 0,
        page,
        limit,
        hasMore: false,
        supabaseConfigured: isSupabaseConfigured(),
        activeVenue: null,
      };
    }
    const supabase = await createServerSupabaseClient();
    return executeListForumThreads(supabase, {
      categorySlug,
      gameSlug,
      validVenueId,
      sanitizedQ,
      sort,
      page,
      limit,
      onlyVisible: !isModOrAdmin,
    });
  }

  if (!isSupabaseConfigured()) {
    return {
      threads: [],
      totalCount: 0,
      page,
      limit,
      hasMore: false,
      supabaseConfigured: false,
      activeVenue: null,
    };
  }

  // Never allocate public cache keys for malformed category or game slugs.
  if (hasInvalidCategorySlug || hasInvalidGameSlug) {
    return {
      threads: [],
      totalCount: 0,
      page,
      limit,
      hasMore: false,
      supabaseConfigured: true,
      activeVenue: null,
    };
  }

  // Bypass shared public Data Cache for deep pages (> 20) to bound cache cardinality.
  if (page > MAX_CACHED_FORUM_PAGE) {
    const supabase = createPublicSupabaseClient();
    return executeListForumThreads(supabase, {
      categorySlug,
      gameSlug,
      validVenueId,
      sanitizedQ: '',
      sort,
      page,
      limit,
      onlyVisible: true,
    });
  }

  try {
    return await cachedPublicForumThreads(categorySlug, gameSlug, validVenueId, sort, page, limit);
  } catch (error) {
    if (error instanceof ForumFilterNotFoundError) {
      return {
        threads: [],
        totalCount: 0,
        page,
        limit,
        hasMore: false,
        supabaseConfigured: true,
        activeVenue: error.activeVenue,
      };
    }
    return {
      threads: [],
      totalCount: 0,
      page,
      limit,
      hasMore: false,
      supabaseConfigured: !(error instanceof ForumUnconfiguredError),
      activeVenue: null,
    };
  }
}

export function computeThreadPermissions(
  thread: { is_locked: boolean; is_hidden: boolean },
  profile: { id: string; role: UserRole; is_banned: boolean } | null
): ForumThreadPermissions {
  if (!profile) {
    return {
      canReply: false,
      canVote: false,
      canFlag: false,
      canModerate: false,
      replyDisabledReason: 'unauthenticated',
    };
  }

  if (profile.is_banned) {
    return {
      canReply: false,
      canVote: false,
      canFlag: false,
      canModerate: false,
      replyDisabledReason: 'suspended',
    };
  }

  const canModerate = profile.role === 'moderator' || profile.role === 'admin';

  let replyDisabledReason: ReplyDisabledReason = null;
  if (thread.is_hidden) {
    replyDisabledReason = 'hidden';
  } else if (thread.is_locked) {
    replyDisabledReason = 'locked';
  }

  return {
    canReply: replyDisabledReason === null,
    canVote: !thread.is_hidden,
    canFlag: !thread.is_hidden,
    canModerate,
    replyDisabledReason,
  };
}

interface PublicForumThreadBundle {
  thread: ForumThreadDetail['thread'];
  flatPosts: ForumPostItem[];
}

type RawThreadDetail = {
  id: string;
  author_id: string | null;
  title: string;
  body: string;
  is_pinned: boolean;
  is_locked: boolean;
  is_hidden: boolean;
  reply_count: number;
  last_activity_at: string;
  created_at: string;
  updated_at: string;
  forum_categories: ForumCategorySummary | ForumCategorySummary[] | null;
  venues: ForumVenueSummary | ForumVenueSummary[] | null;
  games: ForumGameSummary | ForumGameSummary[] | null;
};

type RawPostRow = {
  id: string;
  thread_id: string;
  parent_id: string | null;
  author_id: string | null;
  body: string;
  is_hidden: boolean;
  created_at: string;
  updated_at: string;
};

async function loadThreadBundleWithClient(
  supabase: SupabaseClient,
  threadId: string,
  onlyVisible: boolean,
  throwOnError = false
): Promise<PublicForumThreadBundle | null> {
  let threadQuery = supabase
    .from('forum_threads')
    .select(
      `
        id,
        author_id,
        title,
        body,
        is_pinned,
        is_locked,
        is_hidden,
        reply_count,
        last_activity_at,
        created_at,
        updated_at,
        forum_categories(id, slug, name),
        venues(id, slug, name, city, country_code),
        games(id, slug, name, short_name, accent_color)
      `
    )
    .eq('id', threadId);

  let postsQuery = supabase
    .from('forum_posts')
    .select(
      `
        id,
        thread_id,
        parent_id,
        author_id,
        body,
        is_hidden,
        created_at,
        updated_at
      `
    )
    .eq('thread_id', threadId);

  if (onlyVisible) {
    threadQuery = threadQuery.eq('is_hidden', false);
    postsQuery = postsQuery.eq('is_hidden', false);
  }

  const [threadRes, postsRes, threadVoteCountRes] = await Promise.all([
    threadQuery.maybeSingle(),
    postsQuery.order('created_at', { ascending: true }),
    supabase
      .from('forum_votes')
      .select('user_id', { count: 'exact', head: true })
      .eq('target_type', 'thread')
      .eq('target_id', threadId),
  ]);

  if (threadRes.error) {
    if (throwOnError) {
      throw new ForumTransientError(threadRes.error.message ?? 'Forum thread query failed.');
    }
    return null;
  }
  if (!threadRes.data) {
    if (throwOnError) {
      throw new ForumThreadNotFoundError();
    }
    return null;
  }
  if (throwOnError && (postsRes.error || threadVoteCountRes.error)) {
    throw new ForumTransientError(
      postsRes.error?.message ??
        threadVoteCountRes.error?.message ??
        'Forum thread details query failed.'
    );
  }

  const rawThread = threadRes.data as unknown as RawThreadDetail;
  const rawPosts = (postsRes.data ?? []) as unknown as RawPostRow[];

  const detailAuthorIds = Array.from(
    new Set(
      [rawThread.author_id, ...rawPosts.map((p) => p.author_id)].filter(
        (id): id is string => typeof id === 'string' && id.length > 0
      )
    )
  ).slice(0, 100);
  const detailAuthorMap = new Map<string, ForumAuthorSummary>();
  if (detailAuthorIds.length > 0) {
    const { data: publicProfiles, error: profilesError } = await supabase.rpc(
      'get_public_profiles',
      {
        p_user_ids: detailAuthorIds,
      }
    );
    if (profilesError && throwOnError) {
      throw new ForumTransientError(profilesError.message ?? 'Forum author lookup failed.');
    }
    for (const p of (publicProfiles ?? []) as Array<{
      id: string;
      username: string;
      display_name: string | null;
    }>) {
      detailAuthorMap.set(p.id, {
        id: p.id,
        username: p.username,
        display_name: p.display_name,
        role: 'user',
      });
    }
  }

  const postIds = rawPosts.map((p) => p.id);
  const postVoteCounts = new Map<string, number>();

  if (postIds.length > 0) {
    const { data: postVotes, error: postVotesError } = await supabase
      .from('forum_votes')
      .select('target_id')
      .eq('target_type', 'post')
      .in('target_id', postIds);

    if (postVotesError && throwOnError) {
      throw new ForumTransientError(postVotesError.message ?? 'Forum post votes query failed.');
    }

    for (const vote of postVotes ?? []) {
      const pid = vote.target_id as string;
      postVoteCounts.set(pid, (postVoteCounts.get(pid) ?? 0) + 1);
    }
  }

  const flatPosts: ForumPostItem[] = rawPosts.map((post) => ({
    id: post.id,
    thread_id: post.thread_id,
    parent_id: post.parent_id,
    author_id: post.author_id,
    body: post.body,
    is_hidden: post.is_hidden,
    created_at: post.created_at,
    updated_at: post.updated_at,
    vote_count: postVoteCounts.get(post.id) ?? 0,
    user_has_voted: false,
    author:
      (post.author_id ? detailAuthorMap.get(post.author_id) : null) ?? makeDeletedAuthorSummary(),
  }));

  return {
    thread: {
      id: rawThread.id,
      title: rawThread.title,
      body: rawThread.body,
      is_pinned: rawThread.is_pinned,
      is_locked: rawThread.is_locked,
      is_hidden: rawThread.is_hidden,
      reply_count: rawThread.reply_count,
      vote_count: threadVoteCountRes.count ?? 0,
      user_has_voted: false,
      last_activity_at: rawThread.last_activity_at,
      created_at: rawThread.created_at,
      updated_at: rawThread.updated_at,
      author:
        (rawThread.author_id ? detailAuthorMap.get(rawThread.author_id) : null) ??
        makeDeletedAuthorSummary(),
      category: unwrapRelation(rawThread.forum_categories),
      venue: unwrapRelation(rawThread.venues),
      game: unwrapRelation(rawThread.games),
    },
    flatPosts,
  };
}

async function getCachedPublicForumThreadDetail(
  threadId: string
): Promise<PublicForumThreadBundle | null> {
  if (!isSupabaseConfigured()) {
    return null;
  }

  const loader = cachedPublic(
    async () => {
      const supabase = createPublicSupabaseClient();
      if (!supabase) {
        throw new ForumUnconfiguredError();
      }
      return loadThreadBundleWithClient(supabase, threadId, true, true);
    },
    ['public:forum-thread-detail', threadId],
    {
      revalidate: 30,
      tags: [CACHE_TAGS.FORUM_ALL, forumThreadTag(threadId)],
    }
  );

  try {
    return await loader();
  } catch (error) {
    if (
      error instanceof ForumThreadNotFoundError ||
      error instanceof ForumTransientError ||
      error instanceof ForumUnconfiguredError
    ) {
      return null;
    }
    throw error;
  }
}

async function fetchViewerThreadVotes(
  supabase: SupabaseClient,
  threadId: string,
  postIds: string[],
  currentUserId: string
): Promise<{ threadVoted: boolean; postVotedIds: Set<string> }> {
  const [viewerThreadVoteRes, viewerPostVotesRes] = await Promise.all([
    supabase
      .from('forum_votes')
      .select('user_id')
      .eq('target_type', 'thread')
      .eq('target_id', threadId)
      .eq('user_id', currentUserId)
      .maybeSingle<{ user_id: string }>(),
    postIds.length > 0
      ? supabase
          .from('forum_votes')
          .select('target_id')
          .eq('target_type', 'post')
          .in('target_id', postIds)
          .eq('user_id', currentUserId)
      : Promise.resolve({ data: null }),
  ]);

  const postVotedIds = new Set<string>();
  for (const vote of viewerPostVotesRes.data ?? []) {
    postVotedIds.add(vote.target_id as string);
  }

  return {
    threadVoted: Boolean(viewerThreadVoteRes.data),
    postVotedIds,
  };
}

export async function getForumThreadDetail(
  threadId: string,
  currentUserOrProfile?: string | ProfileSummary | null
): Promise<ForumThreadDetail | null> {
  if (!UUID_RE.test(threadId)) {
    return null;
  }

  const currentUserId =
    typeof currentUserOrProfile === 'string'
      ? currentUserOrProfile
      : (currentUserOrProfile?.id ?? null);

  let authSupabase: SupabaseClient | null = null;
  let viewerProfile: { id: string; role: UserRole; is_banned: boolean } | null = null;

  if (typeof currentUserOrProfile === 'object' && currentUserOrProfile !== null) {
    viewerProfile = currentUserOrProfile;
  } else if (currentUserId) {
    authSupabase = await createServerSupabaseClient();
    if (authSupabase) {
      const { data } = await authSupabase
        .from('profiles')
        .select('id, role, is_banned')
        .eq('id', currentUserId)
        .maybeSingle<{ id: string; role: UserRole; is_banned: boolean }>();
      viewerProfile = data ?? null;
    }
  }

  const isModOrAdmin = Boolean(
    viewerProfile &&
      !viewerProfile.is_banned &&
      (viewerProfile.role === 'moderator' || viewerProfile.role === 'admin')
  );

  // Moderators/admins bypass public cache and use cookie-authenticated client so hidden
  // threads and replies remain visible and immediately fresh.
  if (isModOrAdmin) {
    const supabase = authSupabase ?? (await createServerSupabaseClient());
    if (!supabase) {
      return null;
    }

    const bundle = await loadThreadBundleWithClient(supabase, threadId, false);
    if (!bundle) {
      return null;
    }

    const { threadVoted, postVotedIds } = currentUserId
      ? await fetchViewerThreadVotes(
          supabase,
          threadId,
          bundle.flatPosts.map((p) => p.id),
          currentUserId
        )
      : { threadVoted: false, postVotedIds: new Set<string>() };

    const flatPosts = bundle.flatPosts.map((post) => ({
      ...post,
      user_has_voted: postVotedIds.has(post.id),
    }));

    return {
      thread: {
        ...bundle.thread,
        user_has_voted: threadVoted,
      },
      posts: buildReplyTree(flatPosts),
      totalPostsCount: flatPosts.length,
      permissions: computeThreadPermissions(bundle.thread, viewerProfile),
    };
  }

  // Non-moderator / anonymous path (including generateMetadata): load cached public visible data.
  const publicBundle = await getCachedPublicForumThreadDetail(threadId);
  if (!publicBundle) {
    return null;
  }

  if (!currentUserId) {
    return {
      thread: { ...publicBundle.thread, user_has_voted: false },
      posts: buildReplyTree(publicBundle.flatPosts),
      totalPostsCount: publicBundle.flatPosts.length,
      permissions: computeThreadPermissions(publicBundle.thread, null),
    };
  }

  // Signed-in non-mod viewer: merge uncached personal vote overlay via cookie-authed client.
  const supabase = authSupabase ?? (await createServerSupabaseClient());
  const { threadVoted, postVotedIds } = supabase
    ? await fetchViewerThreadVotes(
        supabase,
        threadId,
        publicBundle.flatPosts.map((p) => p.id),
        currentUserId
      )
    : { threadVoted: false, postVotedIds: new Set<string>() };

  const flatPosts = publicBundle.flatPosts.map((post) => ({
    ...post,
    user_has_voted: postVotedIds.has(post.id),
  }));

  return {
    thread: {
      ...publicBundle.thread,
      user_has_voted: threadVoted,
    },
    posts: buildReplyTree(flatPosts),
    totalPostsCount: flatPosts.length,
    permissions: computeThreadPermissions(publicBundle.thread, viewerProfile),
  };
}
