import type { SupabaseClient } from '@supabase/supabase-js';
import { CACHE_TAGS, cachedPublic, venueTag } from '@/lib/cache/public-cache';
import { isSupabaseConfigured } from '@/lib/env';
import { createPublicSupabaseClient } from '@/lib/supabase/public';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { deriveInventoryStatus } from '@/lib/venues/cluster-engine';
import type {
  Game,
  ProblemReport,
  PublicVenueCabinet,
  PublicVenueDetailResponse,
  PublicVenuePhoto,
  VenueCabinet,
  VenueGameAggregate,
  VenuePhoto,
  VenueRevision,
  Venue,
} from '@/lib/types/database';

export const VENUE_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const MAX_VENUE_SLUG_LENGTH = 80;

export function isValidVenueSlug(slug: string): boolean {
  return (
    slug.length >= 1 &&
    slug.length <= MAX_VENUE_SLUG_LENGTH &&
    VENUE_SLUG_PATTERN.test(slug)
  );
}

export type PublicVenueDetailResult =
  | { status: 'unconfigured' }
  | { status: 'not_found' }
  | { status: 'error'; error: string }
  | { status: 'ok'; data: PublicVenueDetailResponse };

export interface VenuePhotoWithAuthor extends VenuePhoto {
  uploader_username: string | null;
  cabinet_label: string | null;
}

export interface VenueCabinetWithGame extends VenueCabinet {
  game: Pick<Game, 'id' | 'slug' | 'name' | 'short_name' | 'publisher'> | null;
  open_reports_count: number;
  has_high_severity_report: boolean;
}

export interface VenueProblemReportWithAuthor {
  id: string;
  venue_id: string;
  cabinet_id: string | null;
  category: ProblemReport['category'];
  severity: ProblemReport['severity'];
  title: string;
  description: string;
  status: ProblemReport['status'];
  resolution_note: string | null;
  created_at: string;
  resolved_at: string | null;
  cabinet_label: string | null;
  has_media: boolean;
  is_own_report: boolean;
  private_media_id: string | null;
}

export interface VenueRevisionWithUsers {
  id: string;
  venue_id: string;
  action: VenueRevision['action'];
  summary: string;
  created_at: string;
  submitted_by_username: string | null;
  approved_by_username: string | null;
}

export interface VenueForumThreadItem {
  id: string;
  title: string;
  reply_count: number;
  is_pinned: boolean;
  is_locked: boolean;
  last_activity_at: string;
  author_username: string | null;
  category_name: string | null;
}

export interface VenueDetailBundle {
  venue: Venue;
  photos: VenuePhotoWithAuthor[];
  cabinets: VenueCabinetWithGame[];
  reports: VenueProblemReportWithAuthor[];
  revisions: VenueRevisionWithUsers[];
  latestRevisionId: string | null;
  threads: VenueForumThreadItem[];
  allGames: Pick<Game, 'id' | 'slug' | 'name' | 'short_name' | 'publisher'>[];
}

async function fetchPublicUsernameMap(
  supabase: SupabaseClient,
  ids: Array<string | null | undefined>
): Promise<Map<string, string>> {
  const uniqueIds = Array.from(new Set(ids.filter((id): id is string => typeof id === 'string' && id.length > 0))).slice(0, 100);
  const map = new Map<string, string>();
  if (uniqueIds.length === 0) return map;

  const { data, error } = await supabase.rpc('get_public_profiles', { p_user_ids: uniqueIds });
  if (error) {
    throw new PublicVenueQueryError(error.message ?? 'Failed to load public profiles.');
  }
  for (const row of (data ?? []) as Array<{ id: string; username: string }>) {
    map.set(row.id, row.username);
  }
  return map;
}

class PublicVenueQueryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PublicVenueQueryError';
  }
}

class PublicVenueNotFoundError extends Error {
  constructor() {
    super('VENUE_NOT_FOUND');
    this.name = 'PublicVenueNotFoundError';
  }
}

class PublicVenueUnconfiguredError extends Error {
  constructor() {
    super('VENUE_UNCONFIGURED');
    this.name = 'PublicVenueUnconfiguredError';
  }
}

async function loadPublicVenueDetailBundle(slug: string): Promise<VenueDetailBundle> {
  const supabase = createPublicSupabaseClient();
  if (!supabase) {
    throw new PublicVenueUnconfiguredError();
  }

  const { data: venue, error } = await supabase
    .from('venues')
    .select('*')
    .eq('slug', slug)
    .maybeSingle<Venue>();

  if (error) {
    throw new PublicVenueQueryError(error.message);
  }
  if (!venue) {
    throw new PublicVenueNotFoundError();
  }

  const [photosRes, cabinetsRes, reportsRes, revisionsRes, threadsRes, gamesRes] =
    await Promise.all([
      supabase
        .from('venue_photos')
        .select('*, venue_cabinets(label)')
        .eq('venue_id', venue.id)
        .order('is_cover', { ascending: false })
        .order('created_at', { ascending: false })
        .limit(24),
      supabase
        .from('venue_cabinets')
        .select('*, games(id, slug, name, short_name, publisher)')
        .eq('venue_id', venue.id)
        .order('created_at', { ascending: true }),
      supabase.rpc('get_public_venue_problem_reports', {
        p_venue_id: venue.id,
        p_limit: 40,
      }),
      supabase.rpc('get_public_venue_revisions', {
        p_venue_id: venue.id,
        p_limit: 30,
      }),
      supabase
        .from('forum_threads')
        .select(
          'id, title, author_id, reply_count, is_pinned, is_locked, last_activity_at, forum_categories(name)'
        )
        .eq('venue_id', venue.id)
        .eq('is_hidden', false)
        .order('is_pinned', { ascending: false })
        .order('last_activity_at', { ascending: false })
        .limit(20),
      supabase
        .from('games')
        .select('id, slug, name, short_name, publisher')
        .eq('is_active', true)
        .order('sort_order', { ascending: true }),
    ]);

  const subQueryError =
    photosRes.error ??
    cabinetsRes.error ??
    reportsRes.error ??
    revisionsRes.error ??
    threadsRes.error ??
    gamesRes.error;
  if (subQueryError) {
    throw new PublicVenueQueryError(subQueryError.message ?? 'Failed to load venue detail.');
  }

  const rawReports = (reportsRes.data ?? []) as Array<{
    id: string;
    venue_id: string;
    cabinet_id: string | null;
    cabinet_label: string | null;
    category: ProblemReport['category'];
    severity: ProblemReport['severity'];
    title: string;
    description: string;
    status: ProblemReport['status'];
    resolution_note: string | null;
    created_at: string;
    resolved_at: string | null;
    has_media: boolean;
  }>;

  const openCountByCab = new Map<string, number>();
  const highSevByCab = new Set<string>();

  for (const r of rawReports) {
    if (r.cabinet_id && (r.status === 'open' || r.status === 'acknowledged')) {
      openCountByCab.set(r.cabinet_id, (openCountByCab.get(r.cabinet_id) ?? 0) + 1);
      if (r.severity === 'high') {
        highSevByCab.add(r.cabinet_id);
      }
    }
  }

  const cabinets: VenueCabinetWithGame[] = (cabinetsRes.data ?? []).map((row) => {
    const game = Array.isArray(row.games) ? row.games[0] : row.games;
    return {
      ...row,
      game: game ?? null,
      open_reports_count: openCountByCab.get(row.id) ?? 0,
      has_high_severity_report: highSevByCab.has(row.id),
    };
  });

  const reports: VenueProblemReportWithAuthor[] = rawReports.map((row) => ({
    id: row.id,
    venue_id: row.venue_id,
    cabinet_id: row.cabinet_id,
    cabinet_label: row.cabinet_label ?? null,
    category: row.category,
    severity: row.severity,
    title: row.title,
    description: row.description,
    status: row.status,
    resolution_note: row.resolution_note,
    created_at: row.created_at,
    resolved_at: row.resolved_at,
    has_media: Boolean(row.has_media),
    is_own_report: false,
    private_media_id: null,
  }));

  const revisions: VenueRevisionWithUsers[] = (
    (revisionsRes.data ?? []) as Array<{
      id: string;
      venue_id: string;
      action: VenueRevision['action'];
      summary: string;
      created_at: string;
    }>
  ).map((row) => ({
    id: row.id,
    venue_id: row.venue_id,
    action: row.action,
    summary: row.summary,
    created_at: row.created_at,
    submitted_by_username: null,
    approved_by_username: null,
  }));

  const rawPhotos = photosRes.data ?? [];
  const rawThreads = threadsRes.data ?? [];
  const usernameMap = await fetchPublicUsernameMap(supabase, [
    ...rawPhotos.map((row) => (row as { uploaded_by?: string | null }).uploaded_by),
    ...rawThreads.map((row) => (row as { author_id?: string | null }).author_id),
  ]);

  const threads: VenueForumThreadItem[] = rawThreads.map((row) => {
    const cat = Array.isArray(row.forum_categories)
      ? row.forum_categories[0]
      : row.forum_categories;
    const authorId = (row as { author_id?: string | null }).author_id ?? null;
    return {
      id: row.id,
      title: row.title,
      reply_count: row.reply_count,
      is_pinned: row.is_pinned,
      is_locked: row.is_locked,
      last_activity_at: row.last_activity_at,
      author_username: authorId ? (usernameMap.get(authorId) ?? null) : null,
      category_name: cat?.name ?? null,
    };
  });

  const photos: VenuePhotoWithAuthor[] = rawPhotos.map((row) => {
    const cab = Array.isArray(row.venue_cabinets) ? row.venue_cabinets[0] : row.venue_cabinets;
    const uploaderId = (row as { uploaded_by?: string | null }).uploaded_by ?? null;
    return {
      ...row,
      uploader_username: uploaderId ? (usernameMap.get(uploaderId) ?? null) : null,
      cabinet_label: cab?.label ?? null,
    };
  });

  return {
    venue,
    photos,
    cabinets,
    reports,
    revisions,
    latestRevisionId: revisions[0]?.id ?? null,
    threads,
    allGames: gamesRes.data ?? [],
  };
}

/**
 * Cached cookie-less public venue detail bundle shared between `generateMetadata`
 * and `VenueDetailPage`. Contains zero viewer-private report fields.
 */
export async function getCachedPublicVenueDetail(slug: string): Promise<VenueDetailBundle | null> {
  if (!isSupabaseConfigured()) return null;
  const normalizedSlug = slug.trim().toLowerCase();
  if (!isValidVenueSlug(normalizedSlug)) return null;

  const loader = cachedPublic(
    () => loadPublicVenueDetailBundle(normalizedSlug),
    ['public:venue-detail', normalizedSlug],
    {
      revalidate: 60,
      tags: [CACHE_TAGS.VENUES, venueTag(normalizedSlug)],
    }
  );
  try {
    return await loader();
  } catch (error) {
    if (
      error instanceof PublicVenueNotFoundError ||
      error instanceof PublicVenueQueryError ||
      error instanceof PublicVenueUnconfiguredError
    ) {
      return null;
    }
    throw error;
  }
}

/**
 * Uncached, cookie-authenticated viewer overlay that enriches public problem reports
 * with `is_own_report` and authorized `private_media_id` ONLY for signed-in viewers.
 */
async function getViewerVenueReportOverlay(
  venueId: string
): Promise<Map<string, { reporter_id: string | null; media_id: string | null }>> {
  const authReportById = new Map<string, { reporter_id: string | null; media_id: string | null }>();
  const supabase = await createServerSupabaseClient();
  if (!supabase) return authReportById;

  const { data } = await supabase
    .from('problem_reports')
    .select('id, reporter_id, media_id')
    .eq('venue_id', venueId)
    .neq('status', 'dismissed')
    .order('created_at', { ascending: false })
    .limit(40);

  for (const row of (data ?? []) as Array<{
    id: string;
    reporter_id: string | null;
    media_id: string | null;
  }>) {
    authReportById.set(row.id, {
      reporter_id: row.reporter_id ?? null,
      media_id: row.media_id ?? null,
    });
  }

  return authReportById;
}

export async function getVenueDetailBySlug(
  slug: string,
  viewerUserId: string | null = null
): Promise<VenueDetailBundle | null> {
  const publicBundle = await getCachedPublicVenueDetail(slug);
  if (!publicBundle) {
    return null;
  }

  if (!viewerUserId) {
    return publicBundle;
  }

  const authReportById = await getViewerVenueReportOverlay(publicBundle.venue.id);

  return {
    ...publicBundle,
    reports: publicBundle.reports.map((report) => {
      const authorized = authReportById.get(report.id);
      return {
        ...report,
        is_own_report: Boolean(authorized && authorized.reporter_id === viewerUserId),
        private_media_id: authorized?.media_id ?? null,
      };
    }),
  };
}

/**
 * Public, PII-free venue detail loader for `GET /api/venues/[slug]`.
 *
 * Intentionally excludes reporter IDs, reporter usernames, uploader IDs,
 * private report bodies/notes, and internal moderator metadata.
 */
async function loadPublicVenueApiDetail(slug: string): Promise<PublicVenueDetailResult> {
  const supabase = createPublicSupabaseClient();
  if (!supabase) {
    throw new PublicVenueUnconfiguredError();
  }

  const { data: venue, error: venueError } = await supabase
    .from('venues')
    .select(
      'id, slug, name, address, city, region, country_code, lat, lng, hours_text, website_url, notes, status, is_verified, verified_at, updated_at'
    )
    .eq('slug', slug)
    .maybeSingle<
      Pick<
        Venue,
        | 'id'
        | 'slug'
        | 'name'
        | 'address'
        | 'city'
        | 'region'
        | 'country_code'
        | 'lat'
        | 'lng'
        | 'hours_text'
        | 'website_url'
        | 'notes'
        | 'status'
        | 'is_verified'
        | 'verified_at'
        | 'updated_at'
      >
    >();

  if (venueError) {
    throw new PublicVenueQueryError(venueError.message);
  }

  if (!venue) {
    throw new PublicVenueNotFoundError();
  }

  const [cabinetsRes, reportsRes, photosRes] = await Promise.all([
    supabase
      .from('venue_cabinets')
      .select(
        'id, label, version_edition, payment_type, price_amount, price_currency, condition, condition_note, last_confirmed_at, games(slug, name, short_name, publisher, accent_color, sort_order)'
      )
      .eq('venue_id', venue.id)
      .order('created_at', { ascending: true }),
    supabase.rpc('get_public_venue_problem_reports', {
      p_venue_id: venue.id,
      p_limit: 100,
    }),
    supabase
      .from('venue_photos')
      .select('id, cabinet_id, media_url, caption, photo_type, is_cover, created_at')
      .eq('venue_id', venue.id)
      .order('is_cover', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(24),
  ]);

  if (cabinetsRes.error) {
    throw new PublicVenueQueryError(cabinetsRes.error.message);
  }
  if (reportsRes.error) {
    throw new PublicVenueQueryError(reportsRes.error.message);
  }
  if (photosRes.error) {
    throw new PublicVenueQueryError(photosRes.error.message);
  }

  const rawReports = (
    (reportsRes.data ?? []) as Array<{
      cabinet_id: string | null;
      severity: string;
      status: string;
    }>
  ).filter((report) => report.status === 'open' || report.status === 'acknowledged');
  const openCountByCab = new Map<string, number>();
  const openHighSevByCab = new Set<string>();
  let openHighSeverityReportsCount = 0;

  for (const report of rawReports) {
    if (report.status === 'open' && report.severity === 'high') {
      openHighSeverityReportsCount += 1;
      if (report.cabinet_id) {
        openHighSevByCab.add(report.cabinet_id);
      }
    }
    if (report.cabinet_id) {
      openCountByCab.set(report.cabinet_id, (openCountByCab.get(report.cabinet_id) ?? 0) + 1);
    }
  }

  type JoinedGame = {
    slug: string;
    name: string;
    short_name: string;
    publisher: string;
    accent_color: string | null;
    sort_order?: number;
  };

  let lastInventoryConfirmedAt: string | null = null;
  let workingCabinetCount = 0;

  const gameAggMap = new Map<
    string,
    {
      sortOrder: number;
      agg: VenueGameAggregate;
    }
  >();

  const cabinets: PublicVenueCabinet[] = (cabinetsRes.data ?? []).map((row) => {
    const joined = (Array.isArray(row.games) ? row.games[0] : row.games) as
      | JoinedGame
      | null
      | undefined;

    const hasHighSeverityReport = openHighSevByCab.has(row.id);
    const isWorking = row.condition === 'working' && !hasHighSeverityReport;
    if (isWorking) {
      workingCabinetCount += 1;
    }

    if (
      typeof row.last_confirmed_at === 'string' &&
      (lastInventoryConfirmedAt === null || row.last_confirmed_at > lastInventoryConfirmedAt)
    ) {
      lastInventoryConfirmedAt = row.last_confirmed_at;
    }

    if (joined) {
      const existing = gameAggMap.get(joined.slug);
      if (existing) {
        existing.agg.cabinet_count += 1;
        if (isWorking) existing.agg.working_count += 1;
      } else {
        gameAggMap.set(joined.slug, {
          sortOrder: typeof joined.sort_order === 'number' ? joined.sort_order : 9999,
          agg: {
            slug: joined.slug,
            name: joined.name,
            short_name: joined.short_name || joined.name,
            accent_color: joined.accent_color ?? null,
            cabinet_count: 1,
            working_count: isWorking ? 1 : 0,
          },
        });
      }
    }

    return {
      id: row.id,
      label: row.label,
      version_edition: row.version_edition ?? null,
      payment_type: row.payment_type,
      price_amount: row.price_amount ?? null,
      price_currency: row.price_currency ?? null,
      condition: row.condition,
      condition_note: row.condition_note ?? null,
      last_confirmed_at: row.last_confirmed_at ?? null,
      open_reports_count: openCountByCab.get(row.id) ?? 0,
      has_high_severity_report: hasHighSeverityReport,
      is_working: isWorking,
      game: joined
        ? {
            slug: joined.slug,
            name: joined.name,
            short_name: joined.short_name || joined.name,
            publisher: joined.publisher || '',
            accent_color: joined.accent_color ?? null,
          }
        : null,
    };
  });

  const games: VenueGameAggregate[] = Array.from(gameAggMap.values())
    .sort((a, b) => {
      if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
      return a.agg.name < b.agg.name ? -1 : a.agg.name > b.agg.name ? 1 : 0;
    })
    .map((entry) => entry.agg);

  const photos: PublicVenuePhoto[] = (photosRes.data ?? []).map((row) => ({
    id: row.id,
    cabinet_id: row.cabinet_id ?? null,
    media_url: row.media_url,
    caption: row.caption ?? null,
    photo_type: row.photo_type,
    is_cover: Boolean(row.is_cover),
    created_at: row.created_at,
  }));

  const totalCabinetCount = cabinets.length;
  const inventoryStatus = deriveInventoryStatus(totalCabinetCount, Boolean(venue.is_verified));

  return {
    status: 'ok',
    data: {
      venue: {
        id: venue.id,
        slug: venue.slug,
        name: venue.name,
        address: venue.address,
        city: venue.city,
        region: venue.region ?? null,
        country_code: String(venue.country_code ?? '').trim(),
        lat: Number(venue.lat),
        lng: Number(venue.lng),
        hours_text: venue.hours_text ?? null,
        website_url: venue.website_url ?? null,
        notes: venue.notes ?? null,
        status: venue.status,
        is_verified: Boolean(venue.is_verified),
        verified_at: venue.verified_at ?? null,
        last_inventory_confirmed_at: lastInventoryConfirmedAt,
        total_cabinet_count: totalCabinetCount,
        working_cabinet_count: workingCabinetCount,
        inventory_status: inventoryStatus,
        open_reports_count: rawReports.length,
        open_high_severity_reports_count: openHighSeverityReportsCount,
        updated_at: venue.updated_at,
      },
      games,
      cabinets,
      photos,
    },
  };
}

export async function getPublicVenueDetailBySlug(
  slug: string
): Promise<PublicVenueDetailResult> {
  if (!isSupabaseConfigured()) {
    return { status: 'unconfigured' };
  }

  const normalizedSlug = slug.trim().toLowerCase();
  if (!isValidVenueSlug(normalizedSlug)) {
    return { status: 'not_found' };
  }

  const loader = cachedPublic(
    () => loadPublicVenueApiDetail(normalizedSlug),
    ['public:venue-api-detail', normalizedSlug],
    {
      revalidate: 60,
      tags: [CACHE_TAGS.VENUES, venueTag(normalizedSlug)],
    }
  );

  try {
    return await loader();
  } catch (error) {
    if (error instanceof PublicVenueUnconfiguredError) {
      return { status: 'unconfigured' };
    }
    if (error instanceof PublicVenueNotFoundError) {
      return { status: 'not_found' };
    }
    if (error instanceof PublicVenueQueryError) {
      return { status: 'error', error: error.message };
    }
    throw error;
  }
}
