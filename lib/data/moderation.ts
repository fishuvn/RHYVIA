import { createServerSupabaseClient } from '@/lib/supabase/server';
import type {
  ContentFlag,
  Game,
  ProblemReport,
  Profile,
  Venue,
  VenueChangeRequest,
} from '@/lib/types/database';
import type { UserRole } from '@/lib/auth/route-policy';

export interface ModChangeRequestItem extends VenueChangeRequest {
  submitter_username: string | null;
  venue: Pick<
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
  > | null;
}

export interface ModProblemReportItem extends ProblemReport {
  reporter_username: string | null;
  venue_slug: string | null;
  venue_name: string | null;
  cabinet_label: string | null;
  cabinet_condition: string | null;
}

export interface ModFlagItem extends ContentFlag {
  reporter_username: string | null;
}

export interface ModSongItem {
  id: string;
  title: string;
  artist: string;
  genre: string;
  version_added: string | null;
  release_date: string | null;
  game_name: string | null;
  chart_count: number;
}

export interface ModConsoleBundle {
  changeRequests: ModChangeRequestItem[];
  problemReports: ModProblemReportItem[];
  flags: ModFlagItem[];
  songs: ModSongItem[];
  games: Game[];
  users: Profile[];
}

export async function getModConsoleData(role: UserRole): Promise<ModConsoleBundle> {
  const supabase = await createServerSupabaseClient();
  if (!supabase) {
    return {
      changeRequests: [],
      problemReports: [],
      flags: [],
      songs: [],
      games: [],
      users: [],
    };
  }

  const isAdmin = role === 'admin';

  const [reqsRes, reportsRes, flagsRes, songsRes, gamesRes, usersRes] = await Promise.all([
    supabase
      .from('venue_change_requests')
      .select(
        '*, submitter:profiles!venue_change_requests_submitted_by_fkey(username), venues(id, slug, name, address, city, region, country_code, lat, lng, hours_text, website_url, notes, status, is_verified)'
      )
      .eq('status', 'pending')
      .order('created_at', { ascending: true })
      .limit(50),
    supabase
      .from('problem_reports')
      .select(
        '*, reporter:profiles!problem_reports_reporter_id_fkey(username), venues(slug, name), venue_cabinets(label, condition)'
      )
      .in('status', ['open', 'acknowledged'])
      .order('created_at', { ascending: false })
      .limit(50),
    supabase
      .from('content_flags')
      .select('*, reporter:profiles!content_flags_reporter_id_fkey(username)')
      .eq('status', 'open')
      .order('created_at', { ascending: true })
      .limit(50),
    supabase
      .from('songs')
      .select('id, title, artist, genre, version_added, release_date, games(name), song_charts(id)')
      .eq('is_deleted', false)
      .order('created_at', { ascending: false })
      .limit(40),
    supabase.from('games').select('*').order('sort_order', { ascending: true }),
    isAdmin
      ? supabase
          .from('profiles')
          .select('*')
          .order('created_at', { ascending: false })
          .limit(100)
      : Promise.resolve({ data: [] as Profile[] }),
  ]);

  const changeRequests: ModChangeRequestItem[] = (reqsRes.data ?? []).map((row) => {
    const sub = Array.isArray(row.submitter) ? row.submitter[0] : row.submitter;
    const ven = Array.isArray(row.venues) ? row.venues[0] : row.venues;
    return {
      ...row,
      submitter_username: sub?.username ?? null,
      venue: ven ?? null,
    };
  });

  const problemReports: ModProblemReportItem[] = (reportsRes.data ?? []).map((row) => {
    const rep = Array.isArray(row.reporter) ? row.reporter[0] : row.reporter;
    const ven = Array.isArray(row.venues) ? row.venues[0] : row.venues;
    const cab = Array.isArray(row.venue_cabinets) ? row.venue_cabinets[0] : row.venue_cabinets;
    return {
      ...row,
      reporter_username: rep?.username ?? null,
      venue_slug: ven?.slug ?? null,
      venue_name: ven?.name ?? null,
      cabinet_label: cab?.label ?? null,
      cabinet_condition: cab?.condition ?? null,
    };
  });

  const flags: ModFlagItem[] = (flagsRes.data ?? []).map((row) => {
    const rep = Array.isArray(row.reporter) ? row.reporter[0] : row.reporter;
    return {
      ...row,
      reporter_username: rep?.username ?? null,
    };
  });

  const songs: ModSongItem[] = (songsRes.data ?? []).map((row) => {
    const game = Array.isArray(row.games) ? row.games[0] : row.games;
    const charts = Array.isArray(row.song_charts) ? row.song_charts : [];
    return {
      id: row.id,
      title: row.title,
      artist: row.artist,
      genre: row.genre,
      version_added: row.version_added,
      release_date: row.release_date,
      game_name: game?.name ?? null,
      chart_count: charts.length,
    };
  });

  return {
    changeRequests,
    problemReports,
    flags,
    songs,
    games: (gamesRes.data ?? []) as Game[],
    users: (usersRes.data ?? []) as Profile[],
  };
}
