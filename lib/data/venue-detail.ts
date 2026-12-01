import { isSupabaseConfigured } from '@/lib/env';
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

export interface VenueProblemReportWithAuthor extends ProblemReport {
  reporter_username: string | null;
  cabinet_label: string | null;
}

export interface VenueRevisionWithUsers extends VenueRevision {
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

export async function getVenueDetailBySlug(slug: string): Promise<VenueDetailBundle | null> {
  const supabase = await createServerSupabaseClient();
  if (!supabase) return null;

  const { data: venue, error } = await supabase
    .from('venues')
    .select('*')
    .eq('slug', slug)
    .maybeSingle<Venue>();

  if (error || !venue) {
    return null;
  }

  const [photosRes, cabinetsRes, reportsRes, revisionsRes, threadsRes, gamesRes] = await Promise.all([
    supabase
      .from('venue_photos')
      .select('*, profiles!venue_photos_uploaded_by_fkey(username), venue_cabinets(label)')
      .eq('venue_id', venue.id)
      .order('is_cover', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(24),
    supabase
      .from('venue_cabinets')
      .select('*, games(id, slug, name, short_name, publisher)')
      .eq('venue_id', venue.id)
      .order('created_at', { ascending: true }),
    supabase
      .from('problem_reports')
      .select('*, profiles!problem_reports_reporter_id_fkey(username), venue_cabinets(label)')
      .eq('venue_id', venue.id)
      .neq('status', 'dismissed')
      .order('created_at', { ascending: false })
      .limit(40),
    supabase
      .from('venue_revisions')
      .select(
        '*, submitter:profiles!venue_revisions_submitted_by_fkey(username), approver:profiles!venue_revisions_approved_by_fkey(username)'
      )
      .eq('venue_id', venue.id)
      .order('created_at', { ascending: false })
      .limit(30),
    supabase
      .from('forum_threads')
      .select(
        'id, title, reply_count, is_pinned, is_locked, last_activity_at, profiles!forum_threads_author_id_fkey(username), forum_categories(name)'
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

  const rawReports = reportsRes.data ?? [];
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

  const reports: VenueProblemReportWithAuthor[] = rawReports.map((row) => {
    const author = Array.isArray(row.profiles) ? row.profiles[0] : row.profiles;
    const cab = Array.isArray(row.venue_cabinets) ? row.venue_cabinets[0] : row.venue_cabinets;
    return {
      ...row,
      reporter_username: author?.username ?? null,
      cabinet_label: cab?.label ?? null,
    };
  });

  const revisions: VenueRevisionWithUsers[] = (revisionsRes.data ?? []).map((row) => {
    const submitter = Array.isArray(row.submitter) ? row.submitter[0] : row.submitter;
    const approver = Array.isArray(row.approver) ? row.approver[0] : row.approver;
    return {
      ...row,
      submitted_by_username: submitter?.username ?? null,
      approved_by_username: approver?.username ?? null,
    };
  });

  const threads: VenueForumThreadItem[] = (threadsRes.data ?? []).map((row) => {
    const author = Array.isArray(row.profiles) ? row.profiles[0] : row.profiles;
    const cat = Array.isArray(row.forum_categories)
      ? row.forum_categories[0]
      : row.forum_categories;
    return {
      id: row.id,
      title: row.title,
      reply_count: row.reply_count,
      is_pinned: row.is_pinned,
      is_locked: row.is_locked,
      last_activity_at: row.last_activity_at,
      author_username: author?.username ?? null,
      category_name: cat?.name ?? null,
    };
  });

  const photos: VenuePhotoWithAuthor[] = (photosRes.data ?? []).map((row) => {
    const author = Array.isArray(row.profiles) ? row.profiles[0] : row.profiles;
    const cab = Array.isArray(row.venue_cabinets) ? row.venue_cabinets[0] : row.venue_cabinets;
    return {
      ...row,
      uploader_username: author?.username ?? null,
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
 * Public, PII-free venue detail loader for `GET /api/venues/[slug]`.
 *
 * Intentionally excludes reporter IDs, reporter usernames, uploader IDs,
 * private report bodies/notes, and internal moderator metadata.
 */
export async function getPublicVenueDetailBySlug(
  slug: string
): Promise<PublicVenueDetailResult> {
  if (!isSupabaseConfigured()) {
    return { status: 'unconfigured' };
  }

  const supabase = await createServerSupabaseClient();
  if (!supabase) {
    return { status: 'unconfigured' };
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
    return { status: 'error', error: venueError.message };
  }

  if (!venue) {
    return { status: 'not_found' };
  }

  const [cabinetsRes, reportsRes, photosRes] = await Promise.all([
    supabase
      .from('venue_cabinets')
      .select(
        'id, label, version_edition, payment_type, price_amount, price_currency, condition, condition_note, last_confirmed_at, games(slug, name, short_name, publisher, accent_color, sort_order)'
      )
      .eq('venue_id', venue.id)
      .order('created_at', { ascending: true }),
    supabase
      .from('problem_reports')
      .select('cabinet_id, severity, status')
      .eq('venue_id', venue.id)
      .in('status', ['open', 'acknowledged']),
    supabase
      .from('venue_photos')
      .select('id, cabinet_id, media_url, caption, photo_type, is_cover, created_at')
      .eq('venue_id', venue.id)
      .order('is_cover', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(24),
  ]);

  if (cabinetsRes.error) {
    return { status: 'error', error: cabinetsRes.error.message };
  }
  if (reportsRes.error) {
    return { status: 'error', error: reportsRes.error.message };
  }
  if (photosRes.error) {
    return { status: 'error', error: photosRes.error.message };
  }

  const rawReports = reportsRes.data ?? [];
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
