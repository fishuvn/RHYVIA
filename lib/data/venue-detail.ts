import { createServerSupabaseClient } from '@/lib/supabase/server';
import type {
  Game,
  ProblemReport,
  VenueCabinet,
  VenuePhoto,
  VenueRevision,
  Venue,
} from '@/lib/types/database';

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
