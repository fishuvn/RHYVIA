import fs from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';

export type MockUserRole = 'user' | 'moderator' | 'admin';

export interface MockUserState {
  signedOut: boolean;
  role: MockUserRole;
  isBanned: boolean;
}

export interface MockSupabaseRequestCounts {
  authUser: number;
  authToken: number;
  appConfig: number;
  songs: number;
  searchSongs: number;
  forumThreads: number;
  forumCategories: number;
  forumVotes: number;
  forumPosts: number;
  venues: number;
  venuesBounds: number;
  venuesNearby: number;
  games: number;
  profiles: number;
  publicProfiles: number;
  problemReports: number;
  venueChangeRequests: number;
  contentFlags: number;
  total: number;
}

export interface MockSupabaseServer {
  url: string;
  port: number;
  anonKey: string;
  accessToken: string;
  userId: string;
  cookieName: string;
  createAuthCookieValue: () => string;
  createAuthCookieHeader: () => string;
  createPlaywrightAuthCookie: () => {
    name: string;
    value: string;
    domain: string;
    path: string;
    httpOnly: boolean;
    secure: boolean;
    sameSite: 'Lax';
  };
  setDbDelayMs: (ms: number) => void;
  setAuthDelayMs: (ms: number) => void;
  setUserState: (next: Partial<MockUserState>) => void;
  getUserState: () => MockUserState;
  resetCounts: () => void;
  getCounts: () => MockSupabaseRequestCounts;
  close: () => Promise<void>;
}

export interface MockAppEnvironment {
  appUrl: string;
  appPort: number;
  mock: MockSupabaseServer;
  close: () => Promise<void>;
}

export const MOCK_USER_ID = '00000000-0000-4000-8000-000000000099';
const MOCK_JWT_HEADER = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' }), 'utf8').toString(
  'base64url'
);
const MOCK_JWT_PAYLOAD = Buffer.from(
  JSON.stringify({
    sub: MOCK_USER_ID,
    aud: 'authenticated',
    role: 'authenticated',
    exp: Math.floor(Date.now() / 1000) + 86_400,
  }),
  'utf8'
).toString('base64url');
export const MOCK_ACCESS_TOKEN = `${MOCK_JWT_HEADER}.${MOCK_JWT_PAYLOAD}.e2e-mock-signature`;
export const MOCK_REFRESH_TOKEN = 'e2e-mock-refresh-token-rhyvia-001';
export const MOCK_ANON_KEY = 'e2e-mock-anon-key';
export const MOCK_AUTH_COOKIE_NAME = 'sb-127-auth-token';

export const PUBLIC_THREAD_TITLE = 'Public Rhythm Meetup';
export const HIDDEN_MOD_THREAD_TITLE = 'MOD-ONLY-HIDDEN-THREAD-9921';
export const MOCK_SONG_TITLE = 'FREEDOM DiVE';

const MOCK_AUTH_USER = {
  id: MOCK_USER_ID,
  aud: 'authenticated',
  role: 'authenticated',
  email: 'e2e-mod@rhyvia.invalid',
  email_confirmed_at: '2026-01-01T00:00:00.000Z',
  last_sign_in_at: '2026-11-29T12:00:00.000Z',
  app_metadata: {
    provider: 'email',
    providers: ['email'],
  },
  user_metadata: {
    username: 'e2e_player',
  },
  identities: [
    {
      id: '00000000-0000-4000-8000-000000000991',
      identity_id: '00000000-0000-4000-8000-000000000991',
      user_id: MOCK_USER_ID,
      provider: 'email',
      identity_data: {
        email: 'e2e-mod@rhyvia.invalid',
      },
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
    },
  ],
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-11-29T12:00:00.000Z',
};

const MOCK_APP_CONFIG_ROW = {
  id: 1,
  min_android_version_code: 1,
  recommended_android_version_code: 1,
  min_ios_build: 1,
  recommended_ios_build: 1,
  maintenance_active: false,
  maintenance_message: null,
  map_style_light_url: 'https://tiles.openfreemap.org/styles/liberty',
  map_style_dark_url: 'https://tiles.openfreemap.org/styles/dark',
  feature_flags: {
    notifications_enabled: true,
    mobile_moderation_enabled: true,
    video_reports_enabled: false,
  },
  updated_at: '2026-11-01T00:00:00.000Z',
};

const MOCK_GAMES = [
  {
    id: '00000000-0000-4000-8100-000000000001',
    slug: 'maimai-dx',
    name: 'maimai DX',
    short_name: 'maimai',
    publisher: 'SEGA',
    accent_color: '#2563eb',
    is_active: true,
    sort_order: 1,
    created_at: '2026-01-01T00:00:00.000Z',
  },
  {
    id: '00000000-0000-4000-8100-000000000002',
    slug: 'chunithm',
    name: 'CHUNITHM',
    short_name: 'CHUNITHM',
    publisher: 'SEGA',
    accent_color: '#eab308',
    is_active: true,
    sort_order: 2,
    created_at: '2026-01-01T00:00:00.000Z',
  },
  {
    id: '00000000-0000-4000-8100-000000000003',
    slug: 'sound-voltex',
    name: 'SOUND VOLTEX',
    short_name: 'SDVX',
    publisher: 'KONAMI',
    accent_color: '#ec4899',
    is_active: true,
    sort_order: 3,
    created_at: '2026-01-01T00:00:00.000Z',
  },
  {
    id: '00000000-0000-4000-8100-000000000004',
    slug: 'ddr',
    name: 'DanceDanceRevolution',
    short_name: 'DDR',
    publisher: 'KONAMI',
    accent_color: '#22c55e',
    is_active: true,
    sort_order: 4,
    created_at: '2026-01-01T00:00:00.000Z',
  },
  {
    id: '00000000-0000-4000-8100-000000000005',
    slug: 'beatmania-iidx',
    name: 'beatmania IIDX',
    short_name: 'IIDX',
    publisher: 'KONAMI',
    accent_color: '#6366f1',
    is_active: true,
    sort_order: 5,
    created_at: '2026-01-01T00:00:00.000Z',
  },
  {
    id: '00000000-0000-4000-8100-000000000006',
    slug: 'taiko-no-tatsujin',
    name: 'Taiko no Tatsujin',
    short_name: 'Taiko',
    publisher: 'Bandai Namco',
    accent_color: '#f97316',
    is_active: true,
    sort_order: 6,
    created_at: '2026-01-01T00:00:00.000Z',
  },
];

const MOCK_FORUM_CATEGORIES = [
  {
    id: '00000000-0000-4000-8000-000000000001',
    slug: 'general',
    name: 'General Discussion',
    description: 'Rhythm-game news, personal milestones, and community conversation.',
    sort_order: 1,
    created_at: '2026-01-01T00:00:00.000Z',
  },
  {
    id: '00000000-0000-4000-8000-000000000002',
    slug: 'arcade-hunting',
    name: 'Arcade Hunting & Travel',
    description: 'Finding cabinets while traveling and regional scene tips.',
    sort_order: 2,
    created_at: '2026-01-01T00:00:00.000Z',
  },
  {
    id: '00000000-0000-4000-8000-000000000003',
    slug: 'hardware-tech',
    name: 'Hardware & Maintenance',
    description: 'Buttons, touch rings, sensors, and cabinet care.',
    sort_order: 3,
    created_at: '2026-01-01T00:00:00.000Z',
  },
  {
    id: '00000000-0000-4000-8000-000000000004',
    slug: 'events-meetups',
    name: 'Events & Meetups',
    description: 'Local tournaments and international community meetups.',
    sort_order: 4,
    created_at: '2026-01-01T00:00:00.000Z',
  },
  {
    id: '00000000-0000-4000-8000-000000000005',
    slug: 'site-feedback',
    name: 'Site Feedback',
    description: 'Bug reports, map data suggestions, and feature ideas.',
    sort_order: 5,
    created_at: '2026-01-01T00:00:00.000Z',
  },
];

const MOCK_SONGS = [
  {
    id: '00000000-0000-4000-8200-000000000001',
    game_id: '00000000-0000-4000-8100-000000000001',
    game_slug: 'maimai-dx',
    game_name: 'maimai DX',
    external_id: 'maimai-freedom-dive',
    title: MOCK_SONG_TITLE,
    artist: 'xi',
    genre: 'VARIETY',
    bpm_text: '222.22',
    version_added: 'maimai DX PRiSM',
    release_date: '2026-10-01',
    jacket_url: null,
    youtube_url: 'https://www.youtube.com/watch?v=OI3C9qQlb1U',
    is_locked: false,
    is_deleted: false,
    created_at: '2026-10-01T00:00:00.000Z',
    games: { slug: 'maimai-dx', name: 'maimai DX' },
    song_charts: [
      {
        id: '00000000-0000-4000-8300-000000000001',
        chart_type: 'DX',
        difficulty: 'EXPERT',
        level_display: '13',
        level_value: 13.4,
        note_designer: 'RHYVIA Charter',
        total_notes: 820,
        youtube_url: null,
      },
      {
        id: '00000000-0000-4000-8300-000000000002',
        chart_type: 'DX',
        difficulty: 'MASTER',
        level_display: '14+',
        level_value: 14.8,
        note_designer: 'RHYVIA Charter',
        total_notes: 1120,
        youtube_url: null,
      },
    ],
  },
  {
    id: '00000000-0000-4000-8200-000000000002',
    game_id: '00000000-0000-4000-8100-000000000001',
    game_slug: 'maimai-dx',
    game_name: 'maimai DX',
    external_id: 'maimai-pandora',
    title: 'Pandora Paradoxxx',
    artist: 'Sakuzyo',
    genre: 'maimai',
    bpm_text: '150-300',
    version_added: 'maimai DX BUDDiES',
    release_date: '2026-09-15',
    jacket_url: null,
    youtube_url: null,
    is_locked: false,
    is_deleted: false,
    created_at: '2026-09-15T00:00:00.000Z',
    games: { slug: 'maimai-dx', name: 'maimai DX' },
    song_charts: [
      {
        id: '00000000-0000-4000-8300-000000000003',
        chart_type: 'STD',
        difficulty: 'MASTER',
        level_display: '14+',
        level_value: 14.9,
        note_designer: 'SEGA',
        total_notes: 1200,
        youtube_url: null,
      },
      {
        id: '00000000-0000-4000-8300-000000000004',
        chart_type: 'STD',
        difficulty: 'RE:MASTER',
        level_display: '15',
        level_value: 15.0,
        note_designer: 'SEGA',
        total_notes: 1400,
        youtube_url: null,
      },
    ],
  },
  {
    id: '00000000-0000-4000-8200-000000000003',
    game_id: '00000000-0000-4000-8100-000000000002',
    game_slug: 'chunithm',
    game_name: 'CHUNITHM',
    external_id: 'chuni-end-time',
    title: 'End Time',
    artist: 'Cres',
    genre: 'ORIGINAL',
    bpm_text: '180',
    version_added: 'CHUNITHM LUMINOUS',
    release_date: '2026-08-20',
    jacket_url: null,
    youtube_url: null,
    is_locked: false,
    is_deleted: false,
    created_at: '2026-08-20T00:00:00.000Z',
    games: { slug: 'chunithm', name: 'CHUNITHM' },
    song_charts: [
      {
        id: '00000000-0000-4000-8300-000000000005',
        chart_type: 'STD',
        difficulty: 'MASTER',
        level_display: '14+',
        level_value: 14.7,
        note_designer: 'SEGA',
        total_notes: 1850,
        youtube_url: null,
      },
    ],
  },
];

export const MOCK_BOUNDS_VENUES = [
  {
    id: '00000000-0000-4000-8000-000000000101',
    slug: 'round1-shibuya',
    name: 'Round1 Shibuya',
    address: '1-12-10 Udagawacho',
    city: 'Tokyo',
    region: 'Tokyo',
    country_code: 'JP',
    lat: 35.6619,
    lng: 139.6987,
    status: 'active',
    is_verified: true,
    verified_at: '2026-10-15T09:30:00Z',
    last_inventory_confirmed_at: '2026-11-28T14:20:00Z',
    total_cabinet_count: 10,
    inventory_status: 'confirmed',
    games: [
      {
        slug: 'maimai-dx',
        name: 'maimai DX',
        short_name: 'maimai',
        accent_color: '#2563eb',
        cabinet_count: 6,
        working_count: 6,
      },
      {
        slug: 'chunithm',
        name: 'CHUNITHM',
        short_name: 'CHUNITHM',
        accent_color: '#eab308',
        cabinet_count: 4,
        working_count: 4,
      },
    ],
    open_reports_count: 0,
    updated_at: '2026-11-28T14:20:00Z',
    venue_cabinets: [
      { games: { short_name: 'maimai' } },
      { games: { short_name: 'CHUNITHM' } },
    ],
  },
  {
    id: '00000000-0000-4000-8000-000000000102',
    slug: 'gigo-shibuya',
    name: 'GiGO Shibuya',
    address: '2-24-12 Dogenzaka',
    city: 'Tokyo',
    region: 'Tokyo',
    country_code: 'JP',
    lat: 35.6594,
    lng: 139.7016,
    status: 'active',
    is_verified: true,
    verified_at: '2026-10-12T08:00:00Z',
    last_inventory_confirmed_at: '2026-11-29T18:45:00Z',
    total_cabinet_count: 6,
    inventory_status: 'confirmed',
    games: [
      {
        slug: 'maimai-dx',
        name: 'maimai DX',
        short_name: 'maimai',
        accent_color: '#2563eb',
        cabinet_count: 6,
        working_count: 5,
      },
    ],
    open_reports_count: 1,
    updated_at: '2026-11-29T18:45:00Z',
    venue_cabinets: [{ games: { short_name: 'maimai' } }],
  },
  {
    id: '00000000-0000-4000-8000-000000000105',
    slug: 'akiba-tower-3f',
    name: 'Akiba Tower 3F',
    address: '1-11-11 Sotokanda 3F',
    city: 'Tokyo',
    region: 'Tokyo',
    country_code: 'JP',
    lat: 35.6984,
    lng: 139.7731,
    status: 'active',
    is_verified: true,
    verified_at: '2026-10-20T00:00:00Z',
    last_inventory_confirmed_at: '2026-11-25T10:00:00Z',
    total_cabinet_count: 5,
    inventory_status: 'confirmed',
    games: [
      {
        slug: 'sound-voltex',
        name: 'SOUND VOLTEX',
        short_name: 'SDVX',
        accent_color: '#ec4899',
        cabinet_count: 5,
        working_count: 5,
      },
    ],
    open_reports_count: 0,
    updated_at: '2026-11-25T10:00:00Z',
    venue_cabinets: [{ games: { short_name: 'SDVX' } }],
  },
];

const MOCK_FORUM_THREADS = [
  {
    id: '00000000-0000-4000-8000-000000000201',
    author_id: MOCK_USER_ID,
    category_id: '00000000-0000-4000-8000-000000000004',
    game_id: '00000000-0000-4000-8100-000000000001',
    venue_id: '00000000-0000-4000-8000-000000000101',
    title: PUBLIC_THREAD_TITLE,
    body: 'Weekly maimai DX and CHUNITHM session in Shibuya. All skill levels welcome.',
    is_pinned: false,
    is_locked: false,
    is_hidden: false,
    reply_count: 3,
    last_activity_at: '2026-11-28T12:00:00.000Z',
    created_at: '2026-11-20T10:00:00.000Z',
    forum_categories: {
      id: '00000000-0000-4000-8000-000000000004',
      slug: 'events-meetups',
      name: 'Events & Meetups',
    },
    venues: {
      id: '00000000-0000-4000-8000-000000000101',
      slug: 'round1-shibuya',
      name: 'Round1 Shibuya',
      city: 'Tokyo',
      country_code: 'JP',
    },
    games: {
      id: '00000000-0000-4000-8100-000000000001',
      slug: 'maimai-dx',
      name: 'maimai DX',
      short_name: 'maimai',
      accent_color: '#2563eb',
    },
  },
  {
    id: '00000000-0000-4000-8000-000000000202',
    author_id: MOCK_USER_ID,
    category_id: '00000000-0000-4000-8000-000000000001',
    game_id: null,
    venue_id: null,
    title: HIDDEN_MOD_THREAD_TITLE,
    body: 'Moderator-only hidden thread that must never leak to non-moderators.',
    is_pinned: false,
    is_locked: false,
    is_hidden: true,
    reply_count: 1,
    last_activity_at: '2026-11-29T12:00:00.000Z',
    created_at: '2026-11-21T10:00:00.000Z',
    forum_categories: {
      id: '00000000-0000-4000-8000-000000000001',
      slug: 'general',
      name: 'General Discussion',
    },
    venues: null,
    games: null,
  },
];

function createEmptyCounts(): MockSupabaseRequestCounts {
  return {
    authUser: 0,
    authToken: 0,
    appConfig: 0,
    songs: 0,
    searchSongs: 0,
    forumThreads: 0,
    forumCategories: 0,
    forumVotes: 0,
    forumPosts: 0,
    venues: 0,
    venuesBounds: 0,
    venuesNearby: 0,
    games: 0,
    profiles: 0,
    publicProfiles: 0,
    problemReports: 0,
    venueChangeRequests: 0,
    contentFlags: 0,
    total: 0,
  };
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  if (chunks.length === 0) return {};
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function parseEqFilter(searchParams: URLSearchParams, key: string): string | null {
  const raw = searchParams.get(key);
  if (!raw || !raw.startsWith('eq.')) return null;
  return raw.slice(3);
}

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  extraHeaders?: Record<string, string>
): void {
  const payload = body === undefined ? '' : JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(payload);
}

function sendPostgrestRows(
  req: IncomingMessage,
  res: ServerResponse,
  rows: unknown[],
  totalCount = rows.length
): void {
  const contentRange =
    rows.length > 0 ? `0-${rows.length - 1}/${totalCount}` : `*/${totalCount}`;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Range': contentRange,
    'Cache-Control': 'no-store',
  };

  if (req.method === 'HEAD') {
    res.writeHead(200, headers);
    res.end();
    return;
  }

  const accept = String(req.headers.accept ?? '');
  if (accept.includes('application/vnd.pgrst.object+json')) {
    if (rows.length === 1) {
      res.writeHead(200, headers);
      res.end(JSON.stringify(rows[0]));
      return;
    }
    res.writeHead(406, headers);
    res.end(
      JSON.stringify({
        code: 'PGRST116',
        details: `Results contain ${rows.length} rows, application/vnd.pgrst.object+json requires 1 row`,
        hint: null,
        message: 'JSON object requested, multiple (or no) rows returned',
      })
    );
    return;
  }

  res.writeHead(200, headers);
  res.end(JSON.stringify(rows));
}

export async function startMockSupabaseServer(): Promise<MockSupabaseServer> {
  let dbDelayMs = 0;
  let authDelayMs = 0;
  let userState: MockUserState = {
    signedOut: false,
    role: 'user',
    isBanned: false,
  };
  let counts = createEmptyCounts();

  const buildSessionPayload = () => ({
    access_token: MOCK_ACCESS_TOKEN,
    refresh_token: MOCK_REFRESH_TOKEN,
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    user: MOCK_AUTH_USER,
  });

  const buildProfileRow = () => ({
    id: MOCK_USER_ID,
    username: 'e2e_player',
    display_name: 'E2E Rhythm Mod',
    avatar_url: null,
    bio: 'Deterministic Chromium E2E test account.',
    home_country: 'JP',
    role: userState.role,
    is_banned: userState.isBanned,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-11-01T00:00:00.000Z',
  });

  const isRequestAuthenticated = (req: IncomingMessage): boolean => {
    if (userState.signedOut) return false;
    const authHeader = String(req.headers.authorization ?? '');
    return authHeader === `Bearer ${MOCK_ACCESS_TOKEN}`;
  };

  const isRequestAuthorizedMod = (req: IncomingMessage): boolean => {
    return (
      isRequestAuthenticated(req) &&
      !userState.isBanned &&
      (userState.role === 'moderator' || userState.role === 'admin')
    );
  };

  const server = http.createServer(async (req, res) => {
    counts.total += 1;
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const pathname = url.pathname;
    const sp = url.searchParams;

    try {
      // Auth endpoints
      if (pathname === '/auth/v1/user') {
        counts.authUser += 1;
        await sleep(authDelayMs);
        if (isRequestAuthenticated(req)) {
          sendJson(res, 200, MOCK_AUTH_USER);
        } else {
          sendJson(res, 401, {
            code: 401,
            error_code: 'bad_jwt',
            msg: 'Invalid or signed-out session token',
          });
        }
        return;
      }

      if (pathname === '/auth/v1/token') {
        counts.authToken += 1;
        await sleep(authDelayMs);
        if (!userState.signedOut) {
          sendJson(res, 200, buildSessionPayload());
        } else {
          sendJson(res, 401, {
            error: 'invalid_grant',
            error_description: 'Session signed out',
          });
        }
        return;
      }

      if (pathname === '/auth/v1/logout') {
        res.writeHead(204);
        res.end();
        return;
      }

      // PostgREST endpoints
      if (pathname.startsWith('/rest/v1/')) {
        await sleep(dbDelayMs);

        if (pathname === '/rest/v1/app_config') {
          counts.appConfig += 1;
          sendPostgrestRows(req, res, [MOCK_APP_CONFIG_ROW], 1);
          return;
        }

        if (pathname === '/rest/v1/profiles') {
          counts.profiles += 1;
          const idEq = parseEqFilter(sp, 'id');
          if (!isRequestAuthenticated(req)) {
            sendPostgrestRows(req, res, [], 0);
            return;
          }
          if (idEq && idEq !== MOCK_USER_ID) {
            sendPostgrestRows(req, res, [], 0);
            return;
          }
          sendPostgrestRows(req, res, [buildProfileRow()], 1);
          return;
        }

        if (pathname === '/rest/v1/games') {
          counts.games += 1;
          const slugEq = parseEqFilter(sp, 'slug');
          const rows = slugEq
            ? MOCK_GAMES.filter((game) => game.slug === slugEq)
            : MOCK_GAMES;
          sendPostgrestRows(req, res, rows, rows.length);
          return;
        }

        if (pathname === '/rest/v1/songs') {
          counts.songs += 1;
          const gameIdEq = parseEqFilter(sp, 'game_id');
          const limitParam = sp.get('limit');
          let rows = gameIdEq
            ? MOCK_SONGS.filter((song) => song.game_id === gameIdEq)
            : [...MOCK_SONGS];
          const total = rows.length;
          if (limitParam) {
            const parsedLimit = Number.parseInt(limitParam, 10);
            if (Number.isFinite(parsedLimit) && parsedLimit >= 0) {
              rows = rows.slice(0, parsedLimit);
            }
          }
          sendPostgrestRows(req, res, rows, total);
          return;
        }

        if (pathname === '/rest/v1/rpc/search_songs') {
          counts.songs += 1;
          counts.searchSongs += 1;
          const body = await readJsonBody(req);
          const gameSlug = typeof body.p_game_slug === 'string' ? body.p_game_slug : null;
          const queryText = typeof body.p_query === 'string' ? body.p_query.toLowerCase() : null;
          const genre = typeof body.p_genre === 'string' ? body.p_genre : null;
          const limit = typeof body.p_limit === 'number' ? body.p_limit : 24;
          const offset = typeof body.p_offset === 'number' ? body.p_offset : 0;

          let filtered = [...MOCK_SONGS];
          if (gameSlug) {
            filtered = filtered.filter((s) => s.game_slug === gameSlug);
          }
          if (queryText) {
            filtered = filtered.filter(
              (s) =>
                s.title.toLowerCase().includes(queryText) ||
                s.artist.toLowerCase().includes(queryText)
            );
          }
          if (genre) {
            filtered = filtered.filter((s) => s.genre.toLowerCase() === genre.toLowerCase());
          }

          const totalCount = filtered.length;
          const paged = filtered.slice(offset, offset + limit).map((s) => {
            const levels = s.song_charts.map((c) => c.level_value);
            return {
              id: s.id,
              game_id: s.game_id,
              game_slug: s.game_slug,
              game_name: s.game_name,
              external_id: s.external_id,
              title: s.title,
              artist: s.artist,
              genre: s.genre,
              bpm_text: s.bpm_text,
              version_added: s.version_added,
              release_date: s.release_date,
              jacket_url: s.jacket_url,
              youtube_url: s.youtube_url,
              is_locked: s.is_locked,
              charts: s.song_charts,
              max_level: Math.max(...levels),
              min_level: Math.min(...levels),
              total_count: totalCount,
            };
          });

          sendJson(res, 200, paged);
          return;
        }

        if (pathname === '/rest/v1/forum_categories') {
          counts.forumCategories += 1;
          const slugEq = parseEqFilter(sp, 'slug');
          const rows = slugEq
            ? MOCK_FORUM_CATEGORIES.filter((c) => c.slug === slugEq)
            : MOCK_FORUM_CATEGORIES;
          sendPostgrestRows(req, res, rows, rows.length);
          return;
        }

        if (pathname === '/rest/v1/forum_threads') {
          counts.forumThreads += 1;
          const isHiddenFilter = parseEqFilter(sp, 'is_hidden');
          const authorIdEq = parseEqFilter(sp, 'author_id');
          const categoryIdEq = parseEqFilter(sp, 'category_id');
          const gameIdEq = parseEqFilter(sp, 'game_id');
          const venueIdEq = parseEqFilter(sp, 'venue_id');
          const canSeeHidden = isRequestAuthorizedMod(req);

          let rows = MOCK_FORUM_THREADS.filter((thread) => {
            if (isHiddenFilter === 'false' && thread.is_hidden) return false;
            if (isHiddenFilter === 'true' && !thread.is_hidden) return false;
            if (thread.is_hidden && !canSeeHidden) return false;
            if (authorIdEq && thread.author_id !== authorIdEq) return false;
            if (categoryIdEq && thread.category_id !== categoryIdEq) return false;
            if (gameIdEq && thread.game_id !== gameIdEq) return false;
            if (venueIdEq && thread.venue_id !== venueIdEq) return false;
            return true;
          });

          const total = rows.length;
          const limitParam = sp.get('limit');
          if (limitParam) {
            const parsedLimit = Number.parseInt(limitParam, 10);
            if (Number.isFinite(parsedLimit) && parsedLimit >= 0) {
              rows = rows.slice(0, parsedLimit);
            }
          }

          sendPostgrestRows(req, res, rows, total);
          return;
        }

        if (pathname === '/rest/v1/forum_votes') {
          counts.forumVotes += 1;
          sendPostgrestRows(
            req,
            res,
            [{ target_id: '00000000-0000-4000-8000-000000000201' }],
            1
          );
          return;
        }

        if (pathname === '/rest/v1/forum_posts') {
          counts.forumPosts += 1;
          sendPostgrestRows(req, res, [], 0);
          return;
        }

        if (pathname === '/rest/v1/venues') {
          counts.venues += 1;
          const slugEq = parseEqFilter(sp, 'slug');
          const idEq = parseEqFilter(sp, 'id');
          let rows = [...MOCK_BOUNDS_VENUES];
          if (slugEq) {
            rows = rows.filter((v) => v.slug === slugEq);
          }
          if (idEq) {
            rows = rows.filter((v) => v.id === idEq);
          }
          const total = rows.length;
          const limitParam = sp.get('limit');
          if (limitParam) {
            const parsedLimit = Number.parseInt(limitParam, 10);
            if (Number.isFinite(parsedLimit) && parsedLimit >= 0) {
              rows = rows.slice(0, parsedLimit);
            }
          }
          sendPostgrestRows(req, res, rows, total);
          return;
        }

        if (pathname === '/rest/v1/rpc/get_venues_in_bounds') {
          counts.venues += 1;
          counts.venuesBounds += 1;
          const body = await readJsonBody(req);
          const gameSlugs = Array.isArray(body.p_game_slugs)
            ? (body.p_game_slugs as string[])
            : [];
          const filtered =
            gameSlugs.length === 0
              ? MOCK_BOUNDS_VENUES
              : MOCK_BOUNDS_VENUES.filter((v) =>
                  v.games.some((g) => gameSlugs.includes(g.slug))
                );
          const payload = filtered.map((v) => ({
            ...v,
            total_in_bounds: filtered.length,
          }));
          sendJson(res, 200, payload);
          return;
        }

        if (pathname === '/rest/v1/rpc/search_nearby_venues') {
          counts.venues += 1;
          counts.venuesNearby += 1;
          const payload = MOCK_BOUNDS_VENUES.map((v, idx) => ({
            ...v,
            distance_km: 1.2 + idx * 0.8,
          }));
          sendJson(res, 200, payload);
          return;
        }

        if (pathname === '/rest/v1/rpc/get_recent_public_problem_reports') {
          counts.problemReports += 1;
          sendJson(res, 200, [
            {
              id: '00000000-0000-4000-8000-000000000301',
              title: 'Button 4 sticking slightly on cab #2',
              category: 'hardware',
              severity: 'medium',
              created_at: '2026-11-28T15:00:00.000Z',
              venue_slug: 'gigo-shibuya',
              venue_name: 'GiGO Shibuya',
            },
          ]);
          return;
        }

        if (pathname === '/rest/v1/rpc/get_public_profiles') {
          counts.publicProfiles += 1;
          sendJson(res, 200, [
            {
              id: MOCK_USER_ID,
              username: 'e2e_player',
              display_name: 'E2E Rhythm Mod',
            },
          ]);
          return;
        }

        if (pathname === '/rest/v1/venue_change_requests') {
          counts.venueChangeRequests += 1;
          sendPostgrestRows(req, res, [], 0);
          return;
        }

        if (pathname === '/rest/v1/problem_reports') {
          counts.problemReports += 1;
          sendPostgrestRows(req, res, [], 0);
          return;
        }

        if (pathname === '/rest/v1/content_flags') {
          counts.contentFlags += 1;
          sendPostgrestRows(req, res, [], 0);
          return;
        }

        // Default fallback for any other table/RPC
        sendPostgrestRows(req, res, [], 0);
        return;
      }

      sendJson(res, 404, { error: 'Not found', pathname });
    } catch (error) {
      sendJson(res, 500, {
        error: error instanceof Error ? error.message : 'Mock server error',
      });
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });

  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to resolve mock Supabase server address');
  }
  const port = addr.port;
  const url = `http://127.0.0.1:${port}`;

  const createAuthCookieValue = (): string => {
    const encoded = Buffer.from(JSON.stringify(buildSessionPayload()), 'utf8').toString(
      'base64url'
    );
    return `base64-${encoded}`;
  };

  return {
    url,
    port,
    anonKey: MOCK_ANON_KEY,
    accessToken: MOCK_ACCESS_TOKEN,
    userId: MOCK_USER_ID,
    cookieName: MOCK_AUTH_COOKIE_NAME,
    createAuthCookieValue,
    createAuthCookieHeader: () => `${MOCK_AUTH_COOKIE_NAME}=${createAuthCookieValue()}`,
    createPlaywrightAuthCookie: () => ({
      name: MOCK_AUTH_COOKIE_NAME,
      value: createAuthCookieValue(),
      domain: '127.0.0.1',
      path: '/',
      httpOnly: false,
      secure: false,
      sameSite: 'Lax',
    }),
    setDbDelayMs: (ms: number) => {
      dbDelayMs = Math.max(0, ms);
    },
    setAuthDelayMs: (ms: number) => {
      authDelayMs = Math.max(0, ms);
    },
    setUserState: (next: Partial<MockUserState>) => {
      userState = { ...userState, ...next };
    },
    getUserState: () => ({ ...userState }),
    resetCounts: () => {
      counts = createEmptyCounts();
    },
    getCounts: () => ({ ...counts }),
    close: async () => {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        if (typeof server.closeAllConnections === 'function') {
          server.closeAllConnections();
        }
      });
    },
  };
}

async function allocateFreePort(): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const address = srv.address();
      if (!address || typeof address === 'string') {
        srv.close();
        reject(new Error('Failed to allocate ephemeral port'));
        return;
      }
      const { port } = address;
      srv.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
  });
}

interface ServerStartupDiagnostics {
  stdoutChunks: string[];
  stderrChunks: string[];
  spawnError: string | null;
  exitInfo: string | null;
  lastHealthStatus: string;
}

function formatStartupDiagnostics(appUrl: string, diag: ServerStartupDiagnostics): string {
  const stdoutText = diag.stdoutChunks.join('').trim() || '(empty)';
  const stderrText = diag.stderrChunks.join('').trim() || '(empty)';
  return [
    `appUrl=${appUrl}`,
    `spawnError=${diag.spawnError ?? 'none'}`,
    `exit=${diag.exitInfo ?? 'still-running'}`,
    `lastHealth=${diag.lastHealthStatus}`,
    `stdout=${stdoutText.slice(-1500)}`,
    `stderr=${stderrText.slice(-1500)}`,
  ].join('\n');
}

async function waitForServerReady(
  appUrl: string,
  child: ChildProcess,
  diag: ServerStartupDiagnostics,
  timeoutMs = 30_000
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (diag.spawnError !== null) {
      throw new Error(
        `Dedicated Next.js server failed to spawn:\n${formatStartupDiagnostics(appUrl, diag)}`
      );
    }
    if (child.exitCode !== null || diag.exitInfo !== null) {
      throw new Error(
        `Dedicated Next.js server exited prematurely:\n${formatStartupDiagnostics(appUrl, diag)}`
      );
    }
    try {
      const res = await fetch(`${appUrl}/api/v1/health`, {
        cache: 'no-store',
        signal: AbortSignal.timeout(2_000),
      });
      const bodyText = await res.text().catch(() => '');
      diag.lastHealthStatus = `HTTP ${res.status} ${bodyText.slice(0, 400)}`;
      if (res.ok) {
        let dbStatus: string | undefined;
        try {
          const parsed = JSON.parse(bodyText) as { checks?: { database?: { status?: string } } };
          dbStatus = parsed.checks?.database?.status;
        } catch {
          dbStatus = undefined;
        }
        if (dbStatus === 'ok') {
          return;
        }
      }
    } catch (err) {
      diag.lastHealthStatus = `fetch error: ${err instanceof Error ? err.message : String(err)}`;
    }
    await sleep(150);
  }
  throw new Error(
    `Timed out waiting for dedicated Next.js server:\n${formatStartupDiagnostics(appUrl, diag)}`
  );
}

async function stopChildProcess(child: ChildProcess): Promise<void> {
  if (
    child.exitCode !== null ||
    child.signalCode !== null ||
    child.killed ||
    child.pid === undefined
  ) {
    return;
  }
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // Ignore if already exited
      }
      resolve();
    }, 5_000);

    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });

    try {
      if (!child.kill('SIGTERM')) {
        clearTimeout(timer);
        resolve();
      }
    } catch {
      clearTimeout(timer);
      resolve();
    }
  });
}

export async function startMockAppEnvironment(): Promise<MockAppEnvironment> {
  // Ensure deterministic cold-cache starting state for Next.js unstable_cache across repeated test runs.
  const fetchCacheDir = path.join(process.cwd(), '.next', 'cache', 'fetch-cache');
  fs.rmSync(fetchCacheDir, { recursive: true, force: true });

  const mock = await startMockSupabaseServer();
  const appPort = await allocateFreePort();
  const appUrl = `http://127.0.0.1:${appPort}`;

  const nextBin = path.join(process.cwd(), 'node_modules', '.bin', 'next');
  const diag: ServerStartupDiagnostics = {
    stdoutChunks: [],
    stderrChunks: [],
    spawnError: null,
    exitInfo: null,
    lastHealthStatus: 'not-attempted',
  };

  const child = spawn(nextBin, ['start', '-H', '127.0.0.1', '-p', String(appPort)], {
    cwd: process.cwd(),
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      NODE_ENV: 'production',
      NEXT_PUBLIC_SITE_URL: appUrl,
      NEXT_PUBLIC_SUPABASE_URL: mock.url,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: mock.anonKey,
    },
  });

  let captureStartupLogs = true;

  child.stdout?.on('data', (chunk: Buffer) => {
    if (captureStartupLogs && diag.stdoutChunks.length < 64) {
      diag.stdoutChunks.push(chunk.toString('utf8'));
    }
  });

  child.stderr?.on('data', (chunk: Buffer) => {
    if (captureStartupLogs && diag.stderrChunks.length < 64) {
      diag.stderrChunks.push(chunk.toString('utf8'));
    }
  });

  child.once('error', (err: Error) => {
    diag.spawnError = err.message;
  });

  child.once('exit', (code, signal) => {
    diag.exitInfo = `code=${String(code)} signal=${String(signal)}`;
  });

  try {
    await waitForServerReady(appUrl, child, diag);
    captureStartupLogs = false;
    diag.stdoutChunks.length = 0;
    diag.stderrChunks.length = 0;
  } catch (err) {
    await stopChildProcess(child);
    await mock.close();
    throw err;
  }

  return {
    appUrl,
    appPort,
    mock,
    close: async () => {
      await stopChildProcess(child);
      await mock.close();
    },
  };
}
