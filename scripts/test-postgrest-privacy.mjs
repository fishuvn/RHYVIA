#!/usr/bin/env node
/**
 * Disposable PostGIS + PostgREST direct HTTP REST privacy regression suite.
 *
 * Spins up an ephemeral PostgreSQL 16 + PostGIS container and a real
 * postgrest/postgrest HTTP server on a private Docker bridge network, applies
 * all RHYVIA migrations + seed, mints signed HS256 JWTs for 7 roles:
 *   anon, user_a, user_b, moderator, admin, banned_user, banned_mod
 * and verifies direct PostgREST REST/RPC endpoints return zero private columns
 * or unauthorized rows (including nested FK joins).
 *
 * Usage: node scripts/test-postgrest-privacy.mjs
 */

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const SUFFIX = `${Date.now()}`;
const NET = `rhyvia-pgrst-net-${SUFFIX}`;
const PG_CONTAINER = `rhyvia-pgrst-db-${SUFFIX}`;
const PGRST_CONTAINER = `rhyvia-pgrst-api-${SUFFIX}`;
const JWT_SECRET = 'rhyvia-disposable-postgrest-test-secret-32chars!!';
const HOST_PORT = 13000 + (Date.now() % 10000);

function docker(args, input) {
  return execFileSync('docker', args, {
    input,
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

function psql(sql) {
  return docker(
    ['exec', '-i', PG_CONTAINER, 'psql', '-q', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'postgres', '-t', '-A'],
    sql
  ).trim();
}

function b64url(input) {
  return Buffer.from(input, 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function signJwt(payload) {
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64url(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600, ...payload }));
  const sig = createHmac('sha256', JWT_SECRET)
    .update(`${header}.${body}`, 'utf8')
    .digest('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
  return `${header}.${body}.${sig}`;
}

async function restFetch(endpoint, jwt, options = {}) {
  const headers = {
    Accept: 'application/json',
    ...(options.body ? { 'Content-Type': 'application/json' } : {}),
    ...(jwt ? { Authorization: `Bearer ${jwt}` } : {}),
    ...(options.headers ?? {}),
  };
  const res = await fetch(`http://127.0.0.1:${HOST_PORT}${endpoint}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, json, text };
}

try {
  console.log(`[postgrest-privacy] Creating isolated Docker network ${NET}...`);
  docker(['network', 'create', NET]);

  const pgImage = process.env.PG_TEST_IMAGE || 'postgis/postgis:17-3.5-alpine';
  console.log(`[postgrest-privacy] Starting ephemeral PostGIS (${pgImage} as ${PG_CONTAINER})...`);
  docker([
    'run',
    '-d',
    '--rm',
    '--name',
    PG_CONTAINER,
    '--network',
    NET,
    '--tmpfs',
    '/var/lib/postgresql/data:rw,size=256m',
    '-e',
    'POSTGRES_PASSWORD=postgres',
    pgImage,
  ]);

  let pgReady = false;
  for (let i = 0; i < 80; i += 1) {
    try {
      const logRes = spawnSync('docker', ['logs', PG_CONTAINER], { encoding: 'utf8' });
      const combinedLogs = `${logRes.stdout ?? ''}\n${logRes.stderr ?? ''}`;
      if (combinedLogs.includes('PostgreSQL init process complete')) {
        const probe = psql('SELECT 1;');
        if (probe === '1') {
          pgReady = true;
          break;
        }
      }
    } catch {
      // waiting for Postgres init + restart
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  assert.ok(pgReady, 'PostgreSQL failed to complete initialization and accept connections');

  // Bootstrap Supabase-compatible roles, auth schema, storage schema, and authenticator role
  psql(`
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticator') THEN CREATE ROLE authenticator NOINHERIT LOGIN PASSWORD 'authenticator'; END IF;
    END $$;
    GRANT anon, authenticated, service_role TO authenticator;

    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE TABLE IF NOT EXISTS auth.users (
      id uuid PRIMARY KEY,
      email text,
      raw_user_meta_data jsonb DEFAULT '{}'::jsonb,
      created_at timestamptz DEFAULT now()
    );
    CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
      SELECT NULLIF(
        COALESCE(
          current_setting('request.jwt.claim.sub', true),
          (NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
        ),
        ''
      )::uuid;
    $$;
    CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
      SELECT COALESCE(
        NULLIF(current_setting('request.jwt.claim.role', true), ''),
        NULLIF((NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'), ''),
        current_user::text
      );
    $$;
    GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
    GRANT EXECUTE ON FUNCTION auth.uid() TO anon, authenticated, service_role;
    GRANT EXECUTE ON FUNCTION auth.role() TO anon, authenticated, service_role;

    CREATE SCHEMA IF NOT EXISTS storage;
    CREATE TABLE IF NOT EXISTS storage.buckets (
      id text PRIMARY KEY, name text NOT NULL, public boolean NOT NULL DEFAULT false,
      file_size_limit bigint, allowed_mime_types text[]
    );
    CREATE TABLE IF NOT EXISTS storage.objects (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id text, name text, owner uuid,
      created_at timestamptz DEFAULT now()
    );
    ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
    CREATE OR REPLACE FUNCTION storage.foldername(name text) RETURNS text[] LANGUAGE sql IMMUTABLE AS $$
      SELECT string_to_array(name, '/');
    $$;
    GRANT USAGE ON SCHEMA storage TO anon, authenticated, service_role;
    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO anon, authenticated, service_role;
  `);

  const migDir = path.join(ROOT, 'supabase/migrations');
  const migFiles = fs.readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort();
  for (const file of migFiles) {
    psql(fs.readFileSync(path.join(migDir, file), 'utf8'));
  }
  psql(fs.readFileSync(path.join(ROOT, 'supabase/seed.sql'), 'utf8'));

  // Seed test users, venue, report with private media_id, revision, and forum thread
  const USER_A = '22222222-2222-4222-8222-222222222201';
  const USER_B = '22222222-2222-4222-8222-222222222202';
  const MOD_U = '22222222-2222-4222-8222-222222222203';
  const ADMIN_U = '22222222-2222-4222-8222-222222222204';
  const BANNED_U = '22222222-2222-4222-8222-222222222205';
  const BANNED_MOD = '22222222-2222-4222-8222-222222222206';
  const BANNED_ADMIN = '22222222-2222-4222-8222-222222222207';
  const MEDIA_ID = '33333333-3333-4333-8333-333333333301';

  const venueId = psql(`
    INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
      ('${USER_A}', 'a@example.com', '{"preferred_username":"alice_rhythm"}'),
      ('${USER_B}', 'b@example.com', '{"preferred_username":"bob_rhythm"}'),
      ('${MOD_U}', 'mod@example.com', '{"preferred_username":"mod_rhythm"}'),
      ('${ADMIN_U}', 'admin@example.com', '{"preferred_username":"admin_rhythm"}'),
      ('${BANNED_U}', 'banned@example.com', '{"preferred_username":"banned_rhythm"}'),
      ('${BANNED_MOD}', 'bmod@example.com', '{"preferred_username":"banned_mod"}'),
      ('${BANNED_ADMIN}', 'badmin@example.com', '{"preferred_username":"banned_admin"}');
    UPDATE public.profiles SET role = 'moderator' WHERE id = '${MOD_U}';
    UPDATE public.profiles SET role = 'admin' WHERE id = '${ADMIN_U}';
    UPDATE public.profiles SET is_banned = true WHERE id = '${BANNED_U}';
    UPDATE public.profiles SET role = 'moderator', is_banned = true WHERE id = '${BANNED_MOD}';
    UPDATE public.profiles SET role = 'admin', is_banned = true WHERE id = '${BANNED_ADMIN}';

    INSERT INTO public.venues (slug, name, address, city, country_code, lat, lng, is_verified)
    VALUES ('postgrest-arcade', 'PostgREST Arcade', '1-1 Shibuya', 'Tokyo', 'JP', 35.659, 139.700, true)
    RETURNING id;
  `);

  psql(`
    INSERT INTO public.media_objects (
      id, owner_id, provider, bucket, object_key, purpose, visibility, mime_type,
      expected_byte_size, byte_size, width, height, exif_stripped, status, deletion_status,
      upload_expires_at, finalized_at
    ) VALUES (
      '${MEDIA_ID}', '${USER_A}', 'cloudflare_r2', 'rhyvia-media-private',
      'm/rm/2026/12/${MEDIA_ID}/src.jpg', 'report_media', 'private', 'image/jpeg',
      1024, 1024, 640, 480, true, 'ready', 'active',
      now() + interval '5 minutes', now()
    );

    INSERT INTO public.problem_reports (
      venue_id, reporter_id, category, severity, title, description,
      status, resolved_by, media_id
    ) VALUES (
      '${venueId}', '${USER_A}', 'hardware_issue', 'high',
      'Broken sensor P1', 'Button 4 fails intermittently.',
      'acknowledged', '${MOD_U}', '${MEDIA_ID}'
    );

    INSERT INTO public.venue_revisions (
      venue_id, submitted_by, approved_by, action, new_snapshot, summary
    ) VALUES (
      '${venueId}', '${USER_A}', '${MOD_U}', 'created',
      '{"name":"PostgREST Arcade"}'::jsonb, 'Initial arcade listing'
    );

    INSERT INTO public.forum_threads (category_id, venue_id, author_id, title, body)
    SELECT id, '${venueId}', '${MOD_U}', 'Tournament meetup', 'Weekly session this Saturday.'
    FROM public.forum_categories LIMIT 1;
  `);

  console.log(`[postgrest-privacy] Starting ephemeral PostgREST (${PGRST_CONTAINER} on :${HOST_PORT})...`);
  docker([
    'run',
    '-d',
    '--rm',
    '--name',
    PGRST_CONTAINER,
    '--network',
    NET,
    '-p',
    `127.0.0.1:${HOST_PORT}:3000`,
    '-e',
    `PGRST_DB_URI=postgres://authenticator:authenticator@${PG_CONTAINER}:5432/postgres`,
    '-e',
    'PGRST_DB_SCHEMAS=public',
    '-e',
    'PGRST_DB_ANON_ROLE=anon',
    '-e',
    `PGRST_JWT_SECRET=${JWT_SECRET}`,
    '-e',
    'PGRST_DB_MAX_ROWS=1000',
    'postgrest/postgrest:v12.2.3',
  ]);

  for (let i = 0; i < 40; i += 1) {
    try {
      const res = await fetch(`http://127.0.0.1:${HOST_PORT}/`);
      if (res.ok) break;
    } catch {
      // waiting
    }
    await new Promise((r) => setTimeout(r, 300));
  }

  const tokens = {
    anon: null,
    userA: signJwt({ role: 'authenticated', sub: USER_A }),
    userB: signJwt({ role: 'authenticated', sub: USER_B }),
    mod: signJwt({ role: 'authenticated', sub: MOD_U }),
    admin: signJwt({ role: 'authenticated', sub: ADMIN_U }),
    bannedUser: signJwt({ role: 'authenticated', sub: BANNED_U }),
    bannedMod: signJwt({ role: 'authenticated', sub: BANNED_MOD }),
    bannedAdmin: signJwt({ role: 'authenticated', sub: BANNED_ADMIN }),
    serviceRole: signJwt({ role: 'service_role' }),
  };

  // --- 1. ANON direct PostgREST tests ---
  const anonProfiles = await restFetch('/profiles?select=id,username,role,is_banned', tokens.anon);
  assert.equal(anonProfiles.status, 200);
  assert.deepEqual(anonProfiles.json, [], 'anon GET /profiles must return 0 rows');

  const anonReports = await restFetch('/problem_reports?select=id,reporter_id,media_id,resolved_by', tokens.anon);
  assert.equal(anonReports.status, 401, `anon GET /problem_reports must be rejected (401/403), got ${anonReports.status}`);

  const anonRevs = await restFetch('/venue_revisions?select=id,submitted_by,approved_by', tokens.anon);
  assert.equal(anonRevs.status, 401, `anon GET /venue_revisions must be rejected, got ${anonRevs.status}`);

  // Nested FK join attack as anon: forum_threads -> profiles(id,username,role,is_banned)
  const anonThreadJoin = await restFetch('/forum_threads?select=id,title,profiles!forum_threads_author_id_fkey(id,username,role,is_banned)', tokens.anon);
  assert.equal(anonThreadJoin.status, 200);
  assert.equal(anonThreadJoin.json.length, 1);
  assert.equal(anonThreadJoin.json[0].profiles, null, 'anon nested join to profiles must return null (zero role/is_banned leak)');

  // --- 2. ORDINARY AUTHENTICATED (User B) direct PostgREST tests ---
  const userBProfiles = await restFetch('/profiles?select=id,username,role,is_banned', tokens.userB);
  assert.equal(userBProfiles.status, 200);
  assert.equal(userBProfiles.json.length, 1, 'User B must see ONLY their own profile row');
  assert.equal(userBProfiles.json[0].id, USER_B);

  const userBReports = await restFetch('/problem_reports?select=id,reporter_id,media_id,resolved_by', tokens.userB);
  assert.equal(userBReports.status, 200);
  assert.deepEqual(userBReports.json, [], 'User B must see 0 rows of User A problem_reports');

  const userBRevs = await restFetch('/venue_revisions?select=id,submitted_by,approved_by', tokens.userB);
  assert.equal(userBRevs.status, 200);
  assert.deepEqual(userBRevs.json, [], 'User B must see 0 rows of other users venue_revisions');

  const userBThreadJoin = await restFetch('/forum_threads?select=id,title,profiles!forum_threads_author_id_fkey(id,username,role,is_banned)', tokens.userB);
  assert.equal(userBThreadJoin.status, 200);
  assert.equal(userBThreadJoin.json[0].profiles, null, 'User B nested join must NOT leak moderator profile role/is_banned');

  // --- 3. REPORTER OWN ACCESS (User A) ---
  const userAReports = await restFetch('/problem_reports?select=id,reporter_id,media_id', tokens.userA);
  assert.equal(userAReports.status, 200);
  assert.equal(userAReports.json.length, 1);
  assert.equal(userAReports.json[0].reporter_id, USER_A);
  assert.equal(userAReports.json[0].media_id, MEDIA_ID);

  // --- 4. BANNED USER, BANNED MODERATOR & BANNED ADMIN ---
  for (const [label, tok, expectedSelfId] of [
    ['bannedUser', tokens.bannedUser, BANNED_U],
    ['bannedMod', tokens.bannedMod, BANNED_MOD],
    ['bannedAdmin', tokens.bannedAdmin, BANNED_ADMIN],
  ]) {
    const p = await restFetch('/profiles?select=id,username,role,is_banned', tok);
    assert.equal(p.status, 200);
    assert.equal(p.json.length, 1, `${label} must see ONLY their own profile row`);
    assert.equal(p.json[0].id, expectedSelfId);

    const r = await restFetch('/problem_reports?select=id,reporter_id,media_id,resolved_by', tok);
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, [], `${label} must see 0 rows of other users problem_reports`);

    const v = await restFetch('/venue_revisions?select=id,submitted_by,approved_by', tok);
    assert.equal(v.status, 200);
    assert.deepEqual(v.json, [], `${label} must see 0 rows of other users venue_revisions`);
  }

  // --- 5. NON-BANNED MODERATOR & ADMIN ---
  for (const [label, tok] of [
    ['moderator', tokens.mod],
    ['admin', tokens.admin],
  ]) {
    const p = await restFetch('/profiles?select=id,username,role,is_banned', tok);
    assert.equal(p.status, 200);
    assert.equal(p.json.length, 7, `${label} must be able to read all 7 profiles`);

    const r = await restFetch('/problem_reports?select=id,reporter_id,media_id,resolved_by', tok);
    assert.equal(r.status, 200);
    assert.equal(r.json.length, 1, `${label} must be able to read open problem_reports`);
    assert.equal(r.json[0].reporter_id, USER_A);
    assert.equal(r.json[0].media_id, MEDIA_ID);

    const v = await restFetch('/venue_revisions?select=id,submitted_by,approved_by', tok);
    assert.equal(v.status, 200);
    assert.equal(v.json.length, 1, `${label} must be able to read venue_revisions`);
  }

  // --- 6. PUBLIC BOUNDED RPCs (anon + userB) ---
  for (const [label, tok] of [
    ['anon', tokens.anon],
    ['userB', tokens.userB],
  ]) {
    const pubProfiles = await restFetch('/rpc/get_public_profiles', tok, {
      method: 'POST',
      body: { p_user_ids: [USER_A, MOD_U, BANNED_MOD] },
    });
    assert.equal(pubProfiles.status, 200, `${label} get_public_profiles must return 200`);
    assert.equal(pubProfiles.json.length, 3);
    for (const row of pubProfiles.json) {
      assert.equal('role' in row, false, `${label} get_public_profiles must omit role`);
      assert.equal('is_banned' in row, false, `${label} get_public_profiles must omit is_banned`);
      assert.equal('bio' in row, false, `${label} get_public_profiles must omit bio`);
      assert.equal('home_country' in row, false, `${label} get_public_profiles must omit home_country`);
      assert.equal('created_at' in row, false, `${label} get_public_profiles must omit created_at`);
      assert.ok(typeof row.username === 'string');
    }

    const pubReports = await restFetch('/rpc/get_public_venue_problem_reports', tok, {
      method: 'POST',
      body: { p_venue_id: venueId, p_limit: 40 },
    });
    assert.equal(pubReports.status, 200, `${label} get_public_venue_problem_reports must return 200`);
    assert.equal(pubReports.json.length, 1);
    const rep = pubReports.json[0];
    assert.equal(rep.title, 'Broken sensor P1');
    assert.equal(rep.has_media, true);
    for (const forbidden of ['reporter_id', 'reporter_username', 'media_id', 'media_url', 'resolved_by']) {
      assert.equal(forbidden in rep, false, `${label} public report RPC must omit ${forbidden}`);
    }

    const pubRevs = await restFetch('/rpc/get_public_venue_revisions', tok, {
      method: 'POST',
      body: { p_venue_id: venueId, p_limit: 30 },
    });
    assert.equal(pubRevs.status, 200, `${label} get_public_venue_revisions must return 200`);
    assert.equal(pubRevs.json.length, 1);
    for (const forbidden of ['submitted_by', 'approved_by', 'change_request_id']) {
      assert.equal(forbidden in pubRevs.json[0], false, `${label} public revision RPC must omit ${forbidden}`);
    }

    const inBounds = await restFetch('/rpc/get_venues_in_bounds', tok, {
      method: 'POST',
      body: { p_min_lat: 35.0, p_min_lng: 139.0, p_max_lat: 36.0, p_max_lng: 140.0 },
    });
    assert.equal(inBounds.status, 200, `${label} get_venues_in_bounds must return 200`);
    assert.equal(inBounds.json.length, 1);
    assert.equal(inBounds.json[0].open_reports_count, 1, `${label} get_venues_in_bounds must compute accurate open_reports_count`);

    const nearby = await restFetch('/rpc/search_nearby_venues', tok, {
      method: 'POST',
      body: { p_lat: 35.659, p_lng: 139.700, p_radius_km: 10 },
    });
    assert.equal(nearby.status, 200, `${label} search_nearby_venues must return 200`);
    assert.equal(nearby.json.length, 1);
    assert.equal(nearby.json[0].open_reports_count, 1, `${label} search_nearby_venues must compute accurate open_reports_count`);
  }

  // --- 7. GATE E A3: media_objects PRIVACY (anon 401/403; cross-user/banned 0; nested FK join null; owner & active mod/admin allowed) ---
  {
    const PUB_MEDIA_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa02';
    psql(`
      INSERT INTO public.media_objects (
        id, owner_id, provider, bucket, object_key, purpose, visibility,
        mime_type, expected_byte_size, byte_size, width, height, orientation,
        sha256_checksum, exif_stripped, status, deletion_status, upload_expires_at, finalized_at
      ) VALUES (
        '${PUB_MEDIA_ID}', '${USER_A}', 'cloudflare_r2', 'rhyvia-media-staging',
        'm/vp/2026/12/${PUB_MEDIA_ID}/src.webp', 'venue_photo', 'public',
        'image/webp', 1024, 1024, 800, 600, 1,
        repeat('a', 64), true, 'ready', 'active', now() + interval '1 hour', now()
      );
      INSERT INTO public.venue_photos (venue_id, uploaded_by, media_url, media_id, photo_type, caption)
      VALUES (
        '${venueId}', '${USER_A}', 'https://cdn.rhyvia.invalid/m/vp/2026/12/${PUB_MEDIA_ID}/src.webp',
        '${PUB_MEDIA_ID}', 'cabinet', 'Public cabinet photo'
      );
    `);

    const anonMo = await restFetch('/media_objects?select=id,owner_id,bucket,object_key', tokens.anon);
    assert.ok(anonMo.status === 401 || anonMo.status === 403, `anon GET /media_objects must be 401/403, got ${anonMo.status}`);

    // Nested FK join attack through venue_photos -> media_objects as anon must fail or return null
    const anonPhotoJoin = await restFetch(
      '/venue_photos?select=id,media_objects(id,owner_id,bucket,object_key)',
      tokens.anon
    );
    if (anonPhotoJoin.status === 200) {
      assert.equal(anonPhotoJoin.json[0].media_objects, null, 'anon nested join to media_objects must return null');
    } else {
      assert.ok(anonPhotoJoin.status === 401 || anonPhotoJoin.status === 403, `anon nested join expected 401/403, got ${anonPhotoJoin.status}`);
    }

    for (const [label, tok] of [
      ['userB', tokens.userB],
      ['bannedUser', tokens.bannedUser],
      ['bannedMod', tokens.bannedMod],
      ['bannedAdmin', tokens.bannedAdmin],
    ]) {
      const otherMo = await restFetch(`/media_objects?id=eq.${PUB_MEDIA_ID}&select=id,owner_id`, tok);
      assert.equal(otherMo.status, 200, `${label} GET /media_objects returns 200 empty under RLS`);
      assert.equal(otherMo.json.length, 0, `${label} must NOT read USER_A media_objects metadata`);

      const otherJoin = await restFetch(
        '/venue_photos?select=id,media_objects(id,owner_id,bucket,object_key)',
        tok
      );
      assert.equal(otherJoin.status, 200);
      assert.equal(otherJoin.json[0].media_objects, null, `${label} nested join to media_objects must return null`);
    }

    for (const [label, tok] of [
      ['userA', tokens.userA],
      ['mod', tokens.mod],
      ['admin', tokens.admin],
    ]) {
      const okMo = await restFetch(`/media_objects?id=eq.${PUB_MEDIA_ID}&select=id,owner_id`, tok);
      assert.equal(okMo.status, 200);
      assert.equal(okMo.json.length, 1, `${label} must be able to read authorized media_objects row`);
    }
  }

  // --- 8. GATE E A3: app_config RLS & video_reports_enabled=false ---
  {
    const anonCfg = await restFetch('/app_config?id=eq.1&select=id,maintenance_active,feature_flags', tokens.anon);
    assert.equal(anonCfg.status, 200, 'anon GET /app_config must return 200');
    assert.equal(anonCfg.json.length, 1);
    assert.equal(anonCfg.json[0].feature_flags.video_reports_enabled, false, 'app_config must default video_reports_enabled=false');

    for (const [label, tok] of [
      ['anon', tokens.anon],
      ['userA', tokens.userA],
      ['userB', tokens.userB],
      ['mod', tokens.mod],
      ['bannedUser', tokens.bannedUser],
      ['bannedMod', tokens.bannedMod],
      ['bannedAdmin', tokens.bannedAdmin],
    ]) {
      const patchRes = await restFetch('/app_config?id=eq.1', tok, {
        method: 'PATCH',
        headers: { Prefer: 'return=representation' },
        body: { maintenance_active: true },
      });
      if (patchRes.status === 200) {
        assert.equal(patchRes.json.length, 0, `${label} PATCH /app_config must affect 0 rows`);
      } else {
        assert.ok(patchRes.status === 401 || patchRes.status === 403, `${label} PATCH /app_config must be blocked, got ${patchRes.status}`);
      }
    }

    const adminPatch = await restFetch('/app_config?id=eq.1', tokens.admin, {
      method: 'PATCH',
      headers: { Prefer: 'return=representation' },
      body: { maintenance_active: true, maintenance_message: 'Smoke test' },
    });
    assert.equal(adminPatch.status, 200);
    assert.equal(adminPatch.json.length, 1, 'Active admin must be allowed to update app_config');
    assert.equal(adminPatch.json[0].maintenance_active, true);
  }

  // --- 9. GATE E A3: problem_reports v1 image-only PostgREST INSERT RLS ---
  {
    const videoInsert = await restFetch('/problem_reports', tokens.userA, {
      method: 'POST',
      headers: { Prefer: 'return=representation' },
      body: {
        venue_id: venueId,
        reporter_id: USER_A,
        category: 'hardware_issue',
        severity: 'low',
        title: 'Direct video bypass attempt',
        description: 'Attempting to insert media_type=video via direct PostgREST.',
        media_url: 'https://cdn.rhyvia.invalid/m/rm/direct-video.mp4',
        media_type: 'video',
      },
    });
    assert.equal(videoInsert.status, 403, `Direct PostgREST video problem_report INSERT must be blocked by RLS (403), got ${videoInsert.status}`);

    const imageInsert = await restFetch('/problem_reports', tokens.userA, {
      method: 'POST',
      headers: { Prefer: 'return=representation' },
      body: {
        venue_id: venueId,
        reporter_id: USER_A,
        category: 'hardware_issue',
        severity: 'low',
        title: 'Valid image report',
        description: 'Valid image attachment report.',
        media_url: 'https://cdn.rhyvia.invalid/m/rm/valid-image.jpg',
        media_type: 'image',
      },
    });
    assert.equal(imageInsert.status, 201, `Valid image problem_report INSERT must return 201, got ${imageInsert.status}: ${JSON.stringify(imageInsert.json)}`);
  }

  // --- 10. GATE E A3: Live account-export PostgREST schema & ordering verification (all 14 tables) ---
  {
    const exportQueries = [
      `/profiles?select=*&id=eq.${USER_A}`,
      `/notification_preferences?select=*&user_id=eq.${USER_A}`,
      `/problem_reports?select=*&reporter_id=eq.${USER_A}&order=created_at.desc,id.desc`,
      `/venue_change_requests?select=*&submitted_by=eq.${USER_A}&order=created_at.desc,id.desc`,
      `/venue_revisions?select=id,venue_id,change_request_id,action,summary,created_at&submitted_by=eq.${USER_A}&order=created_at.desc,id.desc`,
      `/venue_photos?select=*&uploaded_by=eq.${USER_A}&order=created_at.desc,id.desc`,
      `/media_objects?select=id,purpose,visibility,mime_type,byte_size,width,height,status,deletion_status,created_at&owner_id=eq.${USER_A}&order=created_at.desc,id.desc`,
      `/cabinet_confirmations?select=*&user_id=eq.${USER_A}&order=last_confirmed_at.desc,cabinet_id.desc`,
      `/content_flags?select=*&reporter_id=eq.${USER_A}&order=created_at.desc,id.desc`,
      `/forum_threads?select=*&author_id=eq.${USER_A}&order=created_at.desc,id.desc`,
      `/forum_posts?select=*&author_id=eq.${USER_A}&order=created_at.desc,id.desc`,
      `/forum_votes?select=*&user_id=eq.${USER_A}&order=created_at.desc,target_type.desc,target_id.desc`,
      `/notifications?select=*&recipient_id=eq.${USER_A}&order=created_at.desc,id.desc`,
      `/device_push_tokens?select=platform,provider,environment,app_version,last_seen_at&user_id=eq.${USER_A}&order=last_seen_at.desc,id.desc`,
    ];

    for (const endpoint of exportQueries) {
      const res = await restFetch(endpoint, tokens.serviceRole, {
        headers: { Range: '0-500', 'Range-Unit': 'items' },
      });
      assert.ok(
        res.status === 200 || res.status === 206,
        `account-export query failed (${res.status}) for ${endpoint}: ${JSON.stringify(res.json)}`
      );
      assert.ok(Array.isArray(res.json), `Expected array response for ${endpoint}`);
    }
  }

  console.log('[postgrest-privacy] ALL DIRECT POSTGREST HTTP PRIVACY, ROLE & ACCOUNT-EXPORT TESTS PASSED (8/8 ROLES + 14 EXPORT QUERIES VERIFIED)!');
} finally {
  for (const name of [PGRST_CONTAINER, PG_CONTAINER]) {
    try {
      docker(['rm', '-f', name]);
    } catch {
      // ignore cleanup errors
    }
  }
  try {
    docker(['network', 'rm', NET]);
  } catch {
    // ignore cleanup errors
  }
}
