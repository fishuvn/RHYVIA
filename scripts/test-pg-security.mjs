#!/usr/bin/env node
/**
 * Real PostgreSQL Privilege & Authorization Integration Test Suite
 *
 * Boots an ephemeral PostGIS container simulating Supabase's exact role model
 * AND default function privileges (`ALTER DEFAULT PRIVILEGES FOR ROLE postgres
 * IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role`),
 * applies ALL migrations + seed.sql, then verifies:
 *   1. Exact pg_proc ACLs and has_function_privilege() for all 32 SECURITY DEFINER
 *      functions and 3 public SECURITY INVOKER RPCs.
 *   2. Negative tests: anon & authenticated rejected at the PostgreSQL ACL layer
 *      (SQLSTATE 42501) for service-only RPCs, and anon rejected for auth/mod RPCs.
 *   3. Defense-in-depth negative tests: even if EXECUTE is temporarily re-granted
 *      to anon/authenticated in a rolled-back transaction, all 4 service-only RPCs
 *      still reject unauthorized callers with SQLSTATE 42501 ('FORBIDDEN').
 *   4. Positive tests:
 *      - anon public reads & M3 discovery RPCs succeed with RLS active
 *      - authenticated writes fire enforce_write_rate_limit -> consume_rate_limit
 *        and notify_on_forum_post -> enqueue_notification triggers cleanly
 *      - authenticated toggle_forum_vote & mod_upsert_song / mod_upsert_game succeed
 *        through consume_rate_limit PG_CONTEXT allowlist
 *      - service_role enqueue_notification, claim_notification_deliveries,
 *        complete_notification_delivery, and consume_rate_limit succeed
 */

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

const ROOT = path.resolve(import.meta.dirname, '..');
const IMAGE = process.env.PG_TEST_IMAGE || 'postgis/postgis:16-3.4-alpine';
const CONTAINER = `rhyvia-pg-sec-test-${Date.now()}`;

function docker(args, input) {
  const res = spawnSync('docker', args, {
    input,
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
  });
  if (res.status !== 0) {
    const err = new Error(`docker ${args.join(' ')} exited with ${res.status}`);
    err.stdout = res.stdout;
    err.stderr = res.stderr;
    throw err;
  }
  return res.stdout;
}

function psql(sql, { expectFail = false, db = 'postgres' } = {}) {
  try {
    const out = docker(
      [
        'exec',
        '-i',
        CONTAINER,
        'psql',
        '-q',
        '-v',
        'ON_ERROR_STOP=1',
        '-U',
        'postgres',
        '-d',
        db,
        '-t',
        '-A',
      ],
      `SET client_min_messages = warning;\n${sql}`
    );
    if (expectFail) {
      throw new Error(`Expected SQL to fail but it succeeded. Output: ${out}`);
    }
    return out.trim();
  } catch (err) {
    const details = [err.stderr, err.stdout, err.message].filter(Boolean).join('\n');
    if (expectFail) {
      return details;
    }
    throw new Error(`psql failed:\n${details}`);
  }
}

function psqlAsync(sql, { db = 'postgres' } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      'docker',
      [
        'exec',
        '-i',
        CONTAINER,
        'psql',
        '-q',
        '-v',
        'ON_ERROR_STOP=1',
        '-U',
        'postgres',
        '-d',
        db,
        '-t',
        '-A',
      ],
      { stdio: ['pipe', 'pipe', 'pipe'] }
    );
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`async psql exited with ${code}:\n${stderr}\n${stdout}`));
        return;
      }
      resolve(stdout.trim());
    });
    child.stdin.write(`SET client_min_messages = warning;\n${sql}`);
    child.stdin.end();
  });
}

async function waitForPostgres() {
  for (let i = 0; i < 60; i++) {
    try {
      const logs = docker(['logs', CONTAINER]);
      if (logs.includes('PostgreSQL init process complete')) {
        docker(['exec', CONTAINER, 'psql', '-U', 'postgres', '-d', 'postgres', '-c', 'SELECT 1;']);
        return;
      }
    } catch {
      // still initializing
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('Postgres container did not become ready in time');
}

const SUPABASE_SHIM_SQL = `
-- Simulate Supabase roles, schemas, and default privileges
CREATE ROLE anon NOLOGIN NOINHERIT;
CREATE ROLE authenticated NOLOGIN NOINHERIT;
CREATE ROLE service_role NOLOGIN NOINHERIT BYPASSRLS;
CREATE ROLE authenticator LOGIN NOINHERIT PASSWORD 'authpass';
GRANT anon TO authenticator;
GRANT authenticated TO authenticator;
GRANT service_role TO authenticator;

CREATE SCHEMA IF NOT EXISTS extensions;
CREATE SCHEMA IF NOT EXISTS auth;
CREATE SCHEMA IF NOT EXISTS storage;

GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
GRANT USAGE ON SCHEMA extensions TO anon, authenticated, service_role;
GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
GRANT USAGE ON SCHEMA storage TO anon, authenticated, service_role;

-- Hosted Supabase default privileges (the exact cause of the M0 grant leak!)
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  GRANT ALL ON TABLES TO postgres, anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  GRANT ALL ON SEQUENCES TO postgres, anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  GRANT EXECUTE ON FUNCTIONS TO postgres, anon, authenticated, service_role;

-- Minimal Supabase auth schema shim
CREATE TABLE auth.users (
  id uuid PRIMARY KEY,
  email text,
  raw_user_meta_data jsonb DEFAULT '{}'::jsonb,
  created_at timestamptz DEFAULT now()
);

CREATE OR REPLACE FUNCTION auth.uid()
RETURNS uuid
LANGUAGE sql
STABLE
AS $$
  SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
$$;

CREATE OR REPLACE FUNCTION auth.role()
RETURNS text
LANGUAGE sql
STABLE
AS $$
  SELECT NULLIF(current_setting('request.jwt.claim.role', true), '');
$$;

GRANT EXECUTE ON FUNCTION auth.uid() TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION auth.role() TO anon, authenticated, service_role;

-- Minimal Supabase storage schema shim
CREATE TABLE storage.buckets (
  id text PRIMARY KEY,
  name text NOT NULL,
  public boolean DEFAULT false,
  file_size_limit bigint,
  allowed_mime_types text[]
);

CREATE TABLE storage.objects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bucket_id text REFERENCES storage.buckets(id),
  name text NOT NULL,
  owner uuid
);
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION storage.foldername(name text)
RETURNS text[]
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT string_to_array(name, '/');
$$;
GRANT EXECUTE ON FUNCTION storage.foldername(text) TO anon, authenticated, service_role;
`;

try {
  console.log(`[pg-security] Starting ephemeral Postgres container (${IMAGE})...`);
  docker([
    'run',
    '-d',
    '--rm',
    '--name',
    CONTAINER,
    '--tmpfs',
    '/var/lib/postgresql/data:rw,size=512m',
    '-e',
    'POSTGRES_PASSWORD=postgres',
    IMAGE,
  ]);
  await waitForPostgres();

  console.log('[pg-security] Installing Supabase role/default-privilege shim...');
  psql(SUPABASE_SHIM_SQL);

  // Apply all migrations in sorted order + seed.sql
  const migDir = path.join(ROOT, 'supabase/migrations');
  const migFiles = fs.readdirSync(migDir).sort();
  for (const file of migFiles) {
    console.log(`[pg-security] Applying migration ${file}...`);
    psql(fs.readFileSync(path.join(migDir, file), 'utf8'));
  }
  console.log('[pg-security] Applying seed.sql...');
  psql(fs.readFileSync(path.join(ROOT, 'supabase/seed.sql'), 'utf8'));

  // -------------------------------------------------------------------------
  // 1. Verify exact pg_proc privileges for ALL RHYVIA SECURITY DEFINER fns
  //    (dynamically validated against explicit classification sets — no obsolete hardcoded count)
  // -------------------------------------------------------------------------
  const serviceOnly = new Set([
    'acquire_admin_deletion_guard_lock',
    'claim_media_deletion_jobs',
    'claim_notification_deliveries',
    'complete_media_deletion_job',
    'complete_notification_delivery',
    'enqueue_media_deletion_on_entity_delete',
    'enqueue_notification',
    'finalize_account_deletion_reservation',
    'consume_rate_limit',
    'enforce_write_rate_limit',
    'guard_entity_media_attach',
    'guard_last_active_admin_delete',
    'guard_last_active_admin_mutation',
    'guard_problem_report_media_update',
    'handle_new_user',
    'mark_account_deletion_in_flight',
    'notify_on_forum_post',
    'notify_on_problem_report_update',
    'notify_on_profile_security_change',
    'notify_on_venue_change_decision',
    'recover_stale_account_deletion_reservation',
    'release_account_deletion_reservation',
    'reserve_account_deletion',
    'sync_approved_venue_photos',
    'sync_thread_reply_stats',
    'validate_venue_photo_cabinet',
  ]);
  const authOrModOnly = new Set([
    'confirm_cabinet_working',
    'toggle_forum_vote',
    'register_push_token',
    'mark_all_notifications_read',
    'current_user_role',
    'is_not_banned',
    'is_admin',
    'approve_venue_change_request',
    'reject_venue_change_request',
    'mod_update_venue',
    'set_venue_verified',
    'revert_venue_revision',
    'mod_update_problem_report',
    'mod_resolve_content_flag',
    'mod_upsert_song',
    'set_user_ban',
    'mod_upsert_game',
    'is_flaggable_problem_report',
  ]);
  const publicDefiner = new Set([
    'is_mod_or_admin',
    'get_public_profiles',
    'get_public_venue_problem_reports',
    'get_recent_public_problem_reports',
    'get_public_venue_revisions',
    'venue_open_report_count',
    'cabinet_has_open_high_report',
  ]);

  const expectedClassified = new Set([...serviceOnly, ...authOrModOnly, ...publicDefiner]);

  const rawRows = psql(`
    SELECT json_agg(json_build_object(
      'name', p.proname,
      'secdef', p.prosecdef,
      'config', p.proconfig,
      'pub', has_function_privilege('public', p.oid, 'EXECUTE'),
      'anon', has_function_privilege('anon', p.oid, 'EXECUTE'),
      'auth', has_function_privilege('authenticated', p.oid, 'EXECUTE'),
      'svc', has_function_privilege('service_role', p.oid, 'EXECUTE')
    ) ORDER BY p.proname)
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.prosecdef = true;
  `);
  const definers = JSON.parse(rawRows);
  const discoveredNames = new Set(definers.map((fn) => fn.name));
  const missingFromDb = [...expectedClassified].filter((name) => !discoveredNames.has(name));
  const unclassifiedInDb = [...discoveredNames].filter((name) => !expectedClassified.has(name));
  assert.deepEqual(missingFromDb, [], `Expected SECURITY DEFINER functions missing from DB: ${missingFromDb.join(', ')}`);
  assert.deepEqual(unclassifiedInDb, [], `Unclassified SECURITY DEFINER functions found in DB: ${unclassifiedInDb.join(', ')}`);

  for (const fn of definers) {
    assert.ok(
      Array.isArray(fn.config) && fn.config.includes('search_path=public, extensions, pg_temp'),
      `${fn.name} missing exact pinned search_path=public, extensions, pg_temp (got ${JSON.stringify(fn.config)})`
    );
    assert.equal(fn.pub, false, `${fn.name} must NOT grant EXECUTE to PUBLIC`);
    assert.equal(fn.svc, true, `${fn.name} must grant EXECUTE to service_role`);

    if (serviceOnly.has(fn.name)) {
      assert.equal(fn.anon, false, `Service-only ${fn.name} must NOT grant EXECUTE to anon`);
      assert.equal(fn.auth, false, `Service-only ${fn.name} must NOT grant EXECUTE to authenticated`);
    } else if (authOrModOnly.has(fn.name)) {
      assert.equal(fn.anon, false, `Auth/Mod ${fn.name} must NOT grant EXECUTE to anon`);
      assert.equal(fn.auth, true, `Auth/Mod ${fn.name} must grant EXECUTE to authenticated`);
    } else if (publicDefiner.has(fn.name)) {
      assert.equal(fn.anon, true, `Public helper ${fn.name} must grant EXECUTE to anon`);
      assert.equal(fn.auth, true, `Public helper ${fn.name} must grant EXECUTE to authenticated`);
    } else {
      throw new Error(`Unclassified SECURITY DEFINER function: ${fn.name}`);
    }
  }
  console.log(`[pg-security] PASS: All ${definers.length} SECURITY DEFINER ACLs & search_path verified.`);

  // Seed test users (normal user, moderator, admin) + 1 venue + 1 cabinet
  const USER_A = '11111111-1111-4111-8111-111111111111';
  const USER_B = '22222222-2222-4222-8222-222222222222';
  const MOD_U = '33333333-3333-4333-8333-333333333333';
  const ADMIN_U = '44444444-4444-4444-8444-444444444444';

  psql(`
    INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
      ('${USER_A}', 'a@test.local', '{"display_name":"Player A"}'),
      ('${USER_B}', 'b@test.local', '{"display_name":"Player B"}'),
      ('${MOD_U}', 'mod@test.local', '{"display_name":"Mod"}'),
      ('${ADMIN_U}', 'admin@test.local', '{"display_name":"Admin"}');
    UPDATE public.profiles SET role = 'moderator' WHERE id = '${MOD_U}';
    UPDATE public.profiles SET role = 'admin' WHERE id = '${ADMIN_U}';
    INSERT INTO public.venues (slug, name, address, city, country_code, lat, lng, status, created_by)
    VALUES ('test-arcade', 'Test Arcade', '1 Rhythm St', 'Tokyo', 'JP', 35.69, 139.70, 'active', '${ADMIN_U}');
    INSERT INTO public.venue_cabinets (venue_id, game_id, label, condition)
    SELECT v.id, g.id, 'Cab #1', 'working'
    FROM public.venues v, public.games g
    WHERE v.slug = 'test-arcade' AND g.slug = 'maimai-dx';
  `);

  // -------------------------------------------------------------------------
  // 2. Negative ACL tests: anon & authenticated blocked from service-only RPCs
  // -------------------------------------------------------------------------
  const serviceCalls = [
    "SELECT * FROM public.claim_notification_deliveries(10, 60);",
    `SELECT public.complete_notification_delivery('${USER_A}'::uuid, 'sent', NULL, NULL, false);`,
    `SELECT public.enqueue_notification('${USER_A}'::uuid, '${USER_B}'::uuid, 'forum_reply', 'Hi', 'Body', '/forum', NULL, NULL, 'k1');`,
    `SELECT public.consume_rate_limit('${USER_A}'::uuid, 'create_reply', 60, 10);`,
    "SELECT * FROM public.claim_media_deletion_jobs(10, 60, 'cloudflare_r2', ARRAY['rhyvia-media-staging']);",
    `SELECT * FROM public.complete_media_deletion_job('${USER_A}'::uuid, true, NULL);`,
    `SELECT * FROM public.reserve_account_deletion('${USER_A}'::uuid, 900);`,
    `SELECT * FROM public.mark_account_deletion_in_flight('${USER_A}'::uuid, '${USER_A}'::uuid);`,
    `SELECT * FROM public.release_account_deletion_reservation('${USER_A}'::uuid, '${USER_A}'::uuid);`,
    `SELECT * FROM public.finalize_account_deletion_reservation('${USER_A}'::uuid, '${USER_A}'::uuid);`,
    `SELECT * FROM public.recover_stale_account_deletion_reservation('${USER_A}'::uuid, '${USER_A}'::uuid, 1800);`,
  ];

  for (const role of ['anon', 'authenticated']) {
    for (const stmt of serviceCalls) {
      const err = psql(
        `BEGIN; SET LOCAL ROLE ${role}; SET LOCAL request.jwt.claim.sub = '${USER_A}'; ${stmt} ROLLBACK;`,
        { expectFail: true }
      );
      assert.match(err, /permission denied for function/i, `${role} should be denied by ACL for: ${stmt}`);
    }
  }

  // anon blocked from auth-only & mod-only RPCs
  for (const stmt of [
    "SELECT public.confirm_cabinet_working((SELECT id FROM public.venue_cabinets LIMIT 1));",
    `SELECT * FROM public.toggle_forum_vote('thread', '${USER_A}'::uuid);`,
    "SELECT public.register_push_token('android', 'fcm', 'production', 'tok_1234567890123456', 'devhash12345678', '1.0.0');",
    "SELECT public.mark_all_notifications_read();",
    "SELECT public.current_user_role();",
    "SELECT public.is_not_banned();",
    "SELECT public.is_admin();",
    `SELECT public.set_user_ban('${USER_A}'::uuid, true, false);`,
    "SELECT public.mod_upsert_game('test-g', 'Test', 'TG', 'Pub', '#ffffff', true, 99);",
  ]) {
    const err = psql(`BEGIN; SET LOCAL ROLE anon; ${stmt} ROLLBACK;`, { expectFail: true });
    assert.match(err, /permission denied for function/i, `anon should be denied by ACL for: ${stmt}`);
  }
  console.log('[pg-security] PASS: Negative ACL enforcement verified for anon & authenticated.');

  // -------------------------------------------------------------------------
  // 3. Defense-in-depth negative tests (internal guards even if ACL re-granted!)
  // -------------------------------------------------------------------------
  for (const role of ['anon', 'authenticated']) {
    for (const stmt of serviceCalls) {
      const err = psql(
        `
        BEGIN;
        GRANT EXECUTE ON FUNCTION public.claim_notification_deliveries(integer, integer) TO anon, authenticated;
        GRANT EXECUTE ON FUNCTION public.complete_notification_delivery(uuid, text, text, timestamptz, boolean) TO anon, authenticated;
        GRANT EXECUTE ON FUNCTION public.enqueue_notification(uuid, uuid, text, text, text, text, text, uuid, text) TO anon, authenticated;
        GRANT EXECUTE ON FUNCTION public.consume_rate_limit(uuid, text, integer, integer) TO anon, authenticated;
        GRANT EXECUTE ON FUNCTION public.claim_media_deletion_jobs(integer, integer, text, text[]) TO anon, authenticated;
        GRANT EXECUTE ON FUNCTION public.complete_media_deletion_job(uuid, boolean, text) TO anon, authenticated;
        GRANT EXECUTE ON FUNCTION public.reserve_account_deletion(uuid, integer) TO anon, authenticated;
        GRANT EXECUTE ON FUNCTION public.mark_account_deletion_in_flight(uuid, uuid) TO anon, authenticated;
        GRANT EXECUTE ON FUNCTION public.release_account_deletion_reservation(uuid, uuid) TO anon, authenticated;
        GRANT EXECUTE ON FUNCTION public.finalize_account_deletion_reservation(uuid, uuid) TO anon, authenticated;
        GRANT EXECUTE ON FUNCTION public.recover_stale_account_deletion_reservation(uuid, uuid, integer) TO anon, authenticated;
        SET LOCAL ROLE ${role};
        SET LOCAL request.jwt.claim.sub = '${USER_A}';
        ${stmt}
        ROLLBACK;
        `,
        { expectFail: true }
      );
      assert.match(err, /FORBIDDEN/i, `Internal guard must reject ${role} with FORBIDDEN for: ${stmt}`);
    }
  }
  console.log('[pg-security] PASS: Defense-in-depth internal role guards verified on all 11 service-only RPCs.');

  // -------------------------------------------------------------------------
  // 4. Positive tests: anon reads, authenticated triggers/RPCs, mod/admin, service_role
  // -------------------------------------------------------------------------
  const anonReadCount = psql(`
    BEGIN;
    SET LOCAL ROLE anon;
    SELECT (
      (SELECT count(*) FROM public.venues) +
      (SELECT count(*) FROM public.games) +
      (SELECT count(*) FROM public.forum_threads) +
      (SELECT count(*) FROM public.forum_posts) +
      (SELECT count(*) FROM public.get_recent_public_problem_reports(10)) +
      (SELECT count(*) FROM public.songs) +
      (SELECT count(*) FROM public.song_charts) +
      (SELECT count(*) FROM public.get_venues_in_bounds(35.0, 139.0, 36.0, 140.0)) +
      (SELECT count(*) FROM public.search_nearby_venues(35.69, 139.70, 25))
    );
    COMMIT;
  `);
  assert.ok(Number(anonReadCount) >= 17, `Expected anon reads + M3 RPCs to return >=17, got ${anonReadCount}`);

  // Authenticated user A creates thread; user B replies (triggers rate limit + enqueue_notification!)
  // User B toggles vote (calls consume_rate_limit via PG_CONTEXT allowlist!)
  // User A registers push token & marks notifications read
  const threadId = psql(`
    BEGIN;
    SET LOCAL ROLE authenticated;
    SET LOCAL request.jwt.claim.sub = '${USER_A}';
    INSERT INTO public.forum_threads (category_id, author_id, title, body)
    VALUES ((SELECT id FROM public.forum_categories LIMIT 1), '${USER_A}', 'Hello World', 'First post body')
    RETURNING id;
    COMMIT;
  `);
  assert.match(threadId, /^[0-9a-f-]{36}$/i, 'Authenticated thread insert failed');

  psql(`
    BEGIN;
    SET LOCAL ROLE authenticated;
    SET LOCAL request.jwt.claim.sub = '${USER_A}';
    SELECT public.register_push_token('android', 'fcm', 'production', 'fcm_token_for_user_a_0123456789abcdef0123456789', 'devicehash_a_12345', '1.0.0');
    COMMIT;
  `);

  psql(`
    BEGIN;
    SET LOCAL ROLE authenticated;
    SET LOCAL request.jwt.claim.sub = '${USER_B}';
    INSERT INTO public.forum_posts (thread_id, author_id, body)
    VALUES ('${threadId}', '${USER_B}', 'Nice thread!');
    SELECT * FROM public.toggle_forum_vote('thread', '${threadId}');
    COMMIT;
  `);

  // Verify trigger enqueued notification + delivery for user A, AND service_role can claim & complete it!
  const claimedJson = psql(`
    BEGIN;
    SET LOCAL ROLE service_role;
    SELECT json_agg(t) FROM public.claim_notification_deliveries(10, 60) t;
    COMMIT;
  `);
  const claimed = JSON.parse(claimedJson);
  assert.equal(claimed.length, 1, 'Expected 1 claimed delivery for service_role');
  assert.equal(claimed[0].device_token, 'fcm_token_for_user_a_0123456789abcdef0123456789');

  psql(`
    BEGIN;
    SET LOCAL ROLE service_role;
    SELECT public.complete_notification_delivery('${claimed[0].delivery_id}'::uuid, 'sent', NULL, NULL, false);
    SELECT public.consume_rate_limit('${USER_A}'::uuid, 'create_reply', 60, 5);
    SELECT public.enqueue_notification('${USER_A}'::uuid, NULL, 'account_security', 'Security Notice', 'Test notice', '/profile', NULL, NULL, 'svc_test_1');
    COMMIT;
  `);

  const markedRead = psql(`
    BEGIN;
    SET LOCAL ROLE authenticated;
    SET LOCAL request.jwt.claim.sub = '${USER_A}';
    SELECT public.mark_all_notifications_read();
    COMMIT;
  `);
  assert.equal(Number(markedRead), 2, `Expected 2 notifications marked read, got ${markedRead}`);

  // Normal authenticated user rejected by internal role checks on mod/admin RPCs
  for (const modStmt of [
    "SELECT public.mod_upsert_game('unauth-g', 'Unauth', 'UG', 'Pub', '#ffffff', true, 99);",
    `SELECT public.set_user_ban('${USER_B}'::uuid, true, false);`,
  ]) {
    const err = psql(
      `BEGIN; SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub = '${USER_A}'; ${modStmt} ROLLBACK;`,
      { expectFail: true }
    );
    assert.match(err, /FORBIDDEN/i, `Non-admin authenticated user must receive FORBIDDEN for: ${modStmt}`);
  }

  // Moderator & Admin RPCs (which also invoke consume_rate_limit via PG_CONTEXT allowlist!)
  psql(`
    BEGIN;
    SET LOCAL ROLE authenticated;
    SET LOCAL request.jwt.claim.sub = '${MOD_U}';
    SELECT public.mod_upsert_song(
      jsonb_build_object(
        'game_id', (SELECT id FROM public.games WHERE slug = 'maimai-dx'),
        'title', 'Freedom Dive',
        'artist', 'xi',
        'genre', 'Original'
      ),
      '[{"difficulty":"master","level_numeric":14.5,"level_display":"14+"}]'::jsonb
    );
    COMMIT;
  `);
  psql(`
    BEGIN;
    SET LOCAL ROLE authenticated;
    SET LOCAL request.jwt.claim.sub = '${ADMIN_U}';
    SELECT public.mod_upsert_game('rhyvia-test', 'RHYVIA Test', 'RT', 'RHYVIA', '#2563EB', true, 99);
    COMMIT;
  `);

  // -------------------------------------------------------------------------
  // 5. Gate E1 Security Hardening: M8 RPC ACLs, F-B09 account-delete guard,
  //    F-B11 private report-media bucket, and F-DB03 full rollback + restore
  // -------------------------------------------------------------------------
  for (const m8Stmt of [
    "SELECT * FROM public.claim_media_deletion_jobs(5, 60, 'cloudflare_r2', ARRAY['rhyvia']);",
    "SELECT public.complete_media_deletion_job('00000000-0000-4000-8000-000000000001'::uuid, true, NULL);",
  ]) {
    for (const role of ['anon', 'authenticated']) {
      const err = psql(
        `BEGIN; SET LOCAL ROLE ${role}; ${role === 'authenticated' ? `SET LOCAL request.jwt.claim.sub = '${USER_A}';` : ''} ${m8Stmt} ROLLBACK;`,
        { expectFail: true }
      );
      assert.match(err, /permission denied|FORBIDDEN/i, `Role ${role} must be blocked from M8 RPC: ${m8Stmt}`);
    }
  }

  // Verify F-B11: report-media bucket is private (public = false)
  const reportBucketPublic = psql(`SELECT public FROM storage.buckets WHERE id = 'report-media';`);
  assert.equal(reportBucketPublic, 'f', 'report-media bucket must be private (public = false)');

  // Verify F-B09: authenticated non-mod cannot mutate problem_reports.media_url,
  // while service_role CAN clear media_url/media_type during account-delete cleanup
  psql(`
    INSERT INTO public.problem_reports (venue_id, reporter_id, category, severity, title, description, media_url, media_type)
    SELECT id, '${USER_A}', 'hardware_issue', 'medium', 'Sticky button', 'P1 button 3 sticks on play.', 'https://cdn.rhyvia.app/m/rm/test.jpg', 'image'
    FROM public.venues WHERE slug = 'test-arcade';
  `);

  const authMutErr = psql(
    `BEGIN; SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub = '${USER_A}';
     UPDATE public.problem_reports SET media_url = NULL, media_type = NULL WHERE reporter_id = '${USER_A}';
     ROLLBACK;`,
    { expectFail: true }
  );
  assert.match(authMutErr, /IMMUTABLE_REPORT_FIELDS/i, 'Non-mod authenticated user must be blocked from clearing problem_reports.media_url');

  const clearedCount = psql(`
    BEGIN;
    SET LOCAL ROLE service_role;
    UPDATE public.problem_reports SET media_url = NULL, media_type = NULL WHERE reporter_id = '${USER_A}';
    SELECT count(*) FROM public.problem_reports WHERE reporter_id = '${USER_A}' AND media_url IS NULL AND media_type IS NULL;
    COMMIT;
  `);
  assert.equal(Number(clearedCount), 1, 'service_role must be able to clear problem_reports.media_url during account deletion');

  // Verify Gate E2.1 Shield Direct PostgREST Privacy RLS across all roles:
  // anon, ordinary authenticated (User B vs User A), banned user, banned mod, mod, admin
  console.log('[pg-security] Testing Gate E2.1 Shield role-based privacy RLS & bounded public RPCs...');
  const BANNED_USER = '11111111-1111-4111-8111-111111111105';
  const BANNED_MOD = '11111111-1111-4111-8111-111111111106';
  psql(`
    INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
      ('${BANNED_USER}', 'banned@example.com', '{"preferred_username":"banneduser"}'),
      ('${BANNED_MOD}', 'bannedmod@example.com', '{"preferred_username":"bannedmod"}');
    UPDATE public.profiles SET is_banned = true WHERE id = '${BANNED_USER}';
    UPDATE public.profiles SET role = 'moderator', is_banned = true WHERE id = '${BANNED_MOD}';
  `);

  // 1) anon: 0 rows on profiles; permission denied on problem_reports & venue_revisions
  const anonProfiles = psql(`BEGIN; SET LOCAL ROLE anon; SELECT count(*) FROM public.profiles; ROLLBACK;`);
  assert.equal(Number(anonProfiles), 0, 'anon must see 0 rows in public.profiles');
  const anonReportsErr = psql(`BEGIN; SET LOCAL ROLE anon; SELECT count(*) FROM public.problem_reports; ROLLBACK;`, { expectFail: true });
  assert.match(anonReportsErr, /permission denied/i, 'anon must be denied direct SELECT on public.problem_reports');
  const anonRevsErr = psql(`BEGIN; SET LOCAL ROLE anon; SELECT count(*) FROM public.venue_revisions; ROLLBACK;`, { expectFail: true });
  assert.match(anonRevsErr, /permission denied/i, 'anon must be denied direct SELECT on public.venue_revisions');

  // 2) ordinary authenticated User B: ONLY own profile, 0 rows of User A's problem_reports
  const userBProfiles = psql(`BEGIN; SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub = '${USER_B}'; SELECT count(*) FROM public.profiles; ROLLBACK;`);
  assert.equal(Number(userBProfiles), 1, 'Ordinary authenticated user must see ONLY their own row in public.profiles');
  const userBSeesUserAReports = psql(`BEGIN; SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub = '${USER_B}'; SELECT count(*) FROM public.problem_reports WHERE reporter_id = '${USER_A}'; ROLLBACK;`);
  assert.equal(Number(userBSeesUserAReports), 0, 'Ordinary authenticated user must see 0 rows of another user problem_reports');
  const userASeesOwnReports = psql(`BEGIN; SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub = '${USER_A}'; SELECT count(*) FROM public.problem_reports WHERE reporter_id = '${USER_A}'; ROLLBACK;`);
  assert.equal(Number(userASeesOwnReports), 1, 'Authenticated reporter must still see their own problem_reports');

  // 3) banned user & banned moderator: ONLY own profile, 0 rows of User A's reports
  const bannedModProfiles = psql(`BEGIN; SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub = '${BANNED_MOD}'; SELECT count(*) FROM public.profiles; ROLLBACK;`);
  assert.equal(Number(bannedModProfiles), 1, 'Banned moderator must see ONLY their own row in public.profiles');
  const bannedModReports = psql(`BEGIN; SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub = '${BANNED_MOD}'; SELECT count(*) FROM public.problem_reports WHERE reporter_id = '${USER_A}'; ROLLBACK;`);
  assert.equal(Number(bannedModReports), 0, 'Banned moderator must NOT see other users problem_reports');

  // 4) non-banned moderator & admin: authorized full access
  const modProfiles = psql(`BEGIN; SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub = '${MOD_U}'; SELECT count(*) FROM public.profiles; ROLLBACK;`);
  assert.ok(Number(modProfiles) >= 6, `Non-banned moderator should read all profiles, got ${modProfiles}`);
  const modReports = psql(`BEGIN; SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub = '${MOD_U}'; SELECT count(*) FROM public.problem_reports WHERE reporter_id = '${USER_A}'; ROLLBACK;`);
  assert.equal(Number(modReports), 1, 'Non-banned moderator must see open problem_reports');
  const adminProfiles = psql(`BEGIN; SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub = '${ADMIN_U}'; SELECT count(*) FROM public.profiles; ROLLBACK;`);
  assert.ok(Number(adminProfiles) >= 6, `Non-banned admin should read all profiles, got ${adminProfiles}`);

  // 5) Bounded public-read RPCs omit sensitive & unnecessary columns
  //    (role, is_banned, bio, home_country, created_at, reporter_id, media_id, resolved_by)
  const pubProfileJson = psql(`BEGIN; SET LOCAL ROLE anon; SELECT json_agg(t) FROM public.get_public_profiles(ARRAY['${USER_A}'::uuid, '${MOD_U}'::uuid]) t; ROLLBACK;`);
  const pubProfiles = JSON.parse(pubProfileJson);
  assert.equal(pubProfiles.length, 2, 'get_public_profiles must return requested public profiles');
  for (const row of pubProfiles) {
    assert.equal('role' in row, false, 'get_public_profiles must NOT expose role');
    assert.equal('is_banned' in row, false, 'get_public_profiles must NOT expose is_banned');
    assert.equal('bio' in row, false, 'get_public_profiles must NOT expose bio');
    assert.equal('home_country' in row, false, 'get_public_profiles must NOT expose home_country');
    assert.equal('created_at' in row, false, 'get_public_profiles must NOT expose created_at');
  }
  const pubReportJson = psql(`BEGIN; SET LOCAL ROLE anon; SELECT json_agg(t) FROM public.get_public_venue_problem_reports((SELECT id FROM public.venues WHERE slug = 'test-arcade'), 40) t; ROLLBACK;`);
  const pubReports = JSON.parse(pubReportJson);
  assert.equal(pubReports.length, 1, 'get_public_venue_problem_reports must return non-dismissed operational report');
  for (const row of pubReports) {
    assert.equal('reporter_id' in row, false, 'get_public_venue_problem_reports must NOT expose reporter_id');
    assert.equal('media_id' in row, false, 'get_public_venue_problem_reports must NOT expose media_id');
    assert.equal('media_url' in row, false, 'get_public_venue_problem_reports must NOT expose media_url');
    assert.equal('resolved_by' in row, false, 'get_public_venue_problem_reports must NOT expose resolved_by');
  }

  // 6) Paired Gate E2.1 & Gate E A3 down-migration + forward re-apply test
  psql(fs.readFileSync(path.join(ROOT, 'supabase/rollbacks/20261204_gate_e2_shield_privacy_rls_down.sql'), 'utf8'));
  const anonAfterDown = psql(`BEGIN; SET LOCAL ROLE anon; SELECT count(*) FROM public.profiles; ROLLBACK;`);
  assert.ok(Number(anonAfterDown) >= 6, 'Paired down-migration must cleanly revert profiles policy');
  psql(fs.readFileSync(path.join(ROOT, 'supabase/migrations/202612040001_gate_e2_shield_privacy_rls.sql'), 'utf8'));
  const anonAfterReapply = psql(`BEGIN; SET LOCAL ROLE anon; SELECT count(*) FROM public.profiles; ROLLBACK;`);
  assert.equal(Number(anonAfterReapply), 0, 'Forward re-apply of 202612040001 must restore anon=0 on profiles');
  psql(fs.readFileSync(path.join(ROOT, 'supabase/migrations/202612050001_gate_e_a3_public_privacy_hardening.sql'), 'utf8'));
  psql(fs.readFileSync(path.join(ROOT, 'supabase/rollbacks/20261205_gate_e_a3_public_privacy_hardening_down.sql'), 'utf8'));
  const downPubProfile = JSON.parse(
    psql(`BEGIN; SET LOCAL ROLE anon; SELECT json_agg(t) FROM public.get_public_profiles(ARRAY['${USER_A}'::uuid]) t; ROLLBACK;`)
  );
  assert.equal('bio' in downPubProfile[0], true, 'Paired 20261205 down-migration must restore prior get_public_profiles columns');
  assert.equal(
    psql(`SELECT has_table_privilege('anon', 'public.media_objects', 'SELECT');`),
    'f',
    'Security-preserving 20261205 down-migration must keep anon SELECT on media_objects revoked'
  );
  psql(fs.readFileSync(path.join(ROOT, 'supabase/migrations/202612050001_gate_e_a3_public_privacy_hardening.sql'), 'utf8'));
  const reappliedPubProfile = JSON.parse(
    psql(`BEGIN; SET LOCAL ROLE anon; SELECT json_agg(t) FROM public.get_public_profiles(ARRAY['${USER_A}'::uuid]) t; ROLLBACK;`)
  );
  assert.equal('bio' in reappliedPubProfile[0], false, 'Forward re-apply of 202612050001 must omit bio');
  assert.equal(
    psql(`SELECT (feature_flags->>'video_reports_enabled') FROM public.app_config WHERE id = 1;`),
    'false',
    '202612050001 must align app_config video_reports_enabled=false'
  );

  // 7) Live PostgreSQL media_objects RLS & problem_reports video-insert block (202612050001)
  const BANNED_ADMIN = '11111111-1111-4111-8111-111111111107';
  const A3_PUB_MEDIA = '99999999-9999-4999-8999-999999999901';
  psql(`
    INSERT INTO auth.users (id, email, raw_user_meta_data)
    VALUES ('${BANNED_ADMIN}', 'bannedadmin@example.com', '{"preferred_username":"bannedadmin"}');
    UPDATE public.profiles SET role = 'admin', is_banned = true WHERE id = '${BANNED_ADMIN}';
    INSERT INTO public.media_objects (
      id, owner_id, provider, bucket, object_key, purpose, visibility,
      mime_type, expected_byte_size, byte_size, width, height, orientation,
      sha256_checksum, exif_stripped, status, deletion_status, upload_expires_at, finalized_at
    ) VALUES (
      '${A3_PUB_MEDIA}', '${USER_A}', 'cloudflare_r2', 'rhyvia-media-staging',
      'm/vp/2026/12/${A3_PUB_MEDIA}/src.webp', 'venue_photo', 'public',
      'image/webp', 1024, 1024, 800, 600, 1,
      repeat('b', 64), true, 'ready', 'active', now() + interval '1 hour', now()
    );
  `);

  const anonMediaErr = psql(
    `BEGIN; SET LOCAL ROLE anon; SELECT count(*) FROM public.media_objects; ROLLBACK;`,
    { expectFail: true }
  );
  assert.match(anonMediaErr, /permission denied/i, 'anon must be denied SELECT on public.media_objects');

  for (const [label, uid] of [
    ['USER_B', USER_B],
    ['BANNED_USER', BANNED_USER],
    ['BANNED_MOD', BANNED_MOD],
    ['BANNED_ADMIN', BANNED_ADMIN],
  ]) {
    const cnt = psql(
      `BEGIN; SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub = '${uid}'; SELECT count(*) FROM public.media_objects WHERE id = '${A3_PUB_MEDIA}'; ROLLBACK;`
    );
    assert.equal(Number(cnt), 0, `${label} must see 0 rows of USER_A media_objects`);
  }

  for (const [label, uid] of [
    ['USER_A', USER_A],
    ['MOD_U', MOD_U],
    ['ADMIN_U', ADMIN_U],
  ]) {
    const cnt = psql(
      `BEGIN; SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub = '${uid}'; SELECT count(*) FROM public.media_objects WHERE id = '${A3_PUB_MEDIA}'; ROLLBACK;`
    );
    assert.equal(Number(cnt), 1, `${label} must see authorized media_objects row`);
  }

  const videoReportErr = psql(
    `BEGIN; SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub = '${USER_A}';
     INSERT INTO public.problem_reports (venue_id, reporter_id, category, severity, title, description, media_type)
     SELECT id, '${USER_A}', 'hardware_issue', 'low', 'Video attempt', 'Blocked by v1 RLS.', 'video'
     FROM public.venues WHERE slug = 'test-arcade';
     ROLLBACK;`,
    { expectFail: true }
  );
  assert.match(
    videoReportErr,
    /row-level security policy/i,
    '202612050001 must block media_type=video INSERT into problem_reports at RLS layer'
  );
  console.log('[pg-security] PASS: Gate E2.1 Shield & Gate E A3 role-based privacy RLS, public RPCs, and paired down/re-apply verified.');

  // -------------------------------------------------------------------------
  // 4d. Gate E2.3 / E2.3.1: Fail-closed bucket-scoped outbox claiming & rollback
  // -------------------------------------------------------------------------
  console.log('[pg-security] Testing Gate E2.3.1 fail-closed bucket-scoped outbox claiming (R-01)...');
  psql(`
    INSERT INTO public.media_deletion_outbox (provider, bucket, object_key, reason, status)
    VALUES
      ('cloudflare_r2', 'rhyvia-media-staging', 'm/vp/2026/12/11111111-1111-4111-8111-111111111101/src.png', 'user_delete', 'pending'),
      ('cloudflare_r2', 'rhyvia', 'm/vp/2026/12/11111111-1111-4111-8111-111111111102/src.png', 'user_delete', 'pending'),
      ('supabase_storage', 'report-media', 'legacy/u1/report.jpg', 'account_delete', 'pending');
  `);

  // Every unscoped / NULL / empty / invalid / unauthorized / mixed-environment claim MUST FAIL even as service_role!
  const seventeenBuckets = Array.from({ length: 17 }, (_, i) => `'rhyvia-b-${i + 1}'`).join(', ');
  const invalidServiceClaims = [
    ["SELECT * FROM public.claim_media_deletion_jobs(25, 60);", /does not exist/i, '2-arg unscoped call must not exist'],
    ["SELECT * FROM public.claim_media_deletion_jobs(25, 60, NULL, ARRAY['rhyvia']);", /OUTBOX_PROVIDER_REQUIRED/i, 'NULL provider must fail'],
    ["SELECT * FROM public.claim_media_deletion_jobs(25, 60, '   ', ARRAY['rhyvia']);", /OUTBOX_PROVIDER_REQUIRED/i, 'Blank provider must fail'],
    ["SELECT * FROM public.claim_media_deletion_jobs(25, 60, 'aws_s3', ARRAY['rhyvia']);", /INVALID_OUTBOX_PROVIDER/i, 'Invalid provider must fail'],
    ["SELECT * FROM public.claim_media_deletion_jobs(25, 60, 'cloudflare_r2', NULL);", /OUTBOX_BUCKETS_REQUIRED/i, 'NULL bucket allowlist must fail'],
    ["SELECT * FROM public.claim_media_deletion_jobs(25, 60, 'cloudflare_r2', ARRAY[]::text[]);", /OUTBOX_BUCKETS_REQUIRED/i, 'Empty bucket allowlist must fail'],
    [`SELECT * FROM public.claim_media_deletion_jobs(25, 60, 'cloudflare_r2', ARRAY[${seventeenBuckets}]);`, /INVALID_OUTBOX_BUCKET/i, 'Allowlist >16 buckets must fail (L-1)'],
    ["SELECT * FROM public.claim_media_deletion_jobs(25, 60, 'cloudflare_r2', ARRAY[['rhyvia'], ['rhyvia-media-private']]);", /INVALID_OUTBOX_BUCKET/i, '2D bucket array must fail (L-1)'],
    ["SELECT * FROM public.claim_media_deletion_jobs(25, 60, 'cloudflare_r2', ARRAY[' rhyvia']);", /INVALID_OUTBOX_BUCKET/i, 'Whitespace-padded bucket must fail (L-1)'],
    ["SELECT * FROM public.claim_media_deletion_jobs(25, 60, 'cloudflare_r2', ARRAY['*']);", /INVALID_OUTBOX_BUCKET/i, 'Wildcard bucket must fail'],
    ["SELECT * FROM public.claim_media_deletion_jobs(25, 60, 'cloudflare_r2', ARRAY[NULL::text]);", /INVALID_OUTBOX_BUCKET/i, 'NULL bucket element must fail'],
    ["SELECT * FROM public.claim_media_deletion_jobs(25, 60, 'cloudflare_r2', ARRAY['../rhyvia']);", /INVALID_OUTBOX_BUCKET/i, 'Path traversal bucket must fail'],
    ["SELECT * FROM public.claim_media_deletion_jobs(25, 60, 'supabase_storage', ARRAY['rhyvia']);", /INVALID_OUTBOX_BUCKET/i, 'Unauthorized bucket for supabase_storage must fail'],
    ["SELECT * FROM public.claim_media_deletion_jobs(25, 60, 'cloudflare_r2', ARRAY['rhyvia-media-staging', 'rhyvia']);", /MIXED_ENVIRONMENT_BUCKETS/i, 'Mixed staging + production buckets must fail'],
    ["SELECT * FROM public.claim_media_deletion_jobs(25, 60, 'cloudflare_r2', ARRAY['rhyvia-media-public-staging', 'rhyvia']);", /MIXED_ENVIRONMENT_BUCKETS/i, 'Mixed custom staging-suffixed + production buckets must fail (L-2)'],
    ["SELECT * FROM public.claim_media_deletion_jobs(25, 60, 'cloudflare_r2', ARRAY['rhyvia-media-staging', 'rhyvia-media-prod']);", /MIXED_ENVIRONMENT_BUCKETS/i, 'Mixed staging + unknown production bucket must fail closed (NEW-M2)'],
    ["SELECT * FROM public.claim_media_deletion_jobs(25, 60, 'cloudflare_r2', ARRAY['rhyvia-stg', 'rhyvia']);", /MIXED_ENVIRONMENT_BUCKETS/i, 'Mixed stg + production bucket must fail (NEW-M2)'],
    ["SELECT * FROM public.claim_media_deletion_jobs(25, 60, 'cloudflare_r2', ARRAY['rhyvia-sandbox', 'rhyvia']);", /MIXED_ENVIRONMENT_BUCKETS/i, 'Mixed sandbox + production bucket must fail (NEW-M2)'],
    ["SELECT * FROM public.claim_media_deletion_jobs(25, 60, 'cloudflare_r2', ARRAY['rhyvia-local', 'rhyvia']);", /MIXED_ENVIRONMENT_BUCKETS/i, 'Mixed local + production bucket must fail (NEW-M2)'],
    ["SELECT * FROM public.claim_media_deletion_jobs(25, 60, 'cloudflare_r2', ARRAY['rhyvia-qa', 'rhyvia']);", /MIXED_ENVIRONMENT_BUCKETS/i, 'Mixed qa + production bucket must fail (NEW-M2)'],
    ["SELECT * FROM public.claim_media_deletion_jobs(25, 60, 'cloudflare_r2', ARRAY['rhyvia-uat', 'rhyvia']);", /MIXED_ENVIRONMENT_BUCKETS/i, 'Mixed uat + production bucket must fail (NEW-M2)'],
  ];
  for (const [sqlStmt, pattern, label] of invalidServiceClaims) {
    const err = psql(`BEGIN; SET LOCAL ROLE service_role; ${sqlStmt} ROLLBACK;`, { expectFail: true });
    assert.match(err, pattern, `${label} — got: ${err}`);
  }

  // Confirm 0 rows were claimed or had attempts incremented across all rejected calls
  const allStillPending = psql(`SELECT count(*) FROM public.media_deletion_outbox WHERE status = 'pending' AND attempts = 0;`);
  assert.equal(Number(allStillPending), 3, 'All 3 outbox rows must remain pending with attempts=0 after rejected calls');

  // Staging worker claims ONLY staging bucket; production & legacy rows remain untouched (attempts=0, status=pending)
  const stagingClaimJson = psql(`
    BEGIN;
    SET LOCAL ROLE service_role;
    SELECT json_agg(t) FROM public.claim_media_deletion_jobs(25, 60, 'cloudflare_r2', ARRAY['rhyvia-media-staging', 'rhyvia-media-private-staging']) t;
    COMMIT;
  `);
  const stagingClaimed = JSON.parse(stagingClaimJson);
  assert.equal(stagingClaimed.length, 1, 'Staging worker must claim exactly 1 staging outbox job');
  assert.equal(stagingClaimed[0].bucket, 'rhyvia-media-staging');

  const untouchedProdAndLegacy = psql(`
    SELECT count(*) FROM public.media_deletion_outbox
     WHERE bucket IN ('rhyvia', 'report-media') AND status = 'pending' AND attempts = 0;
  `);
  assert.equal(Number(untouchedProdAndLegacy), 2, 'Production and legacy outbox jobs must remain untouched with attempts=0');

  // Production worker claims ONLY production bucket; legacy supabase_storage row remains untouched
  const prodClaimJson = psql(`
    BEGIN;
    SET LOCAL ROLE service_role;
    SELECT json_agg(t) FROM public.claim_media_deletion_jobs(25, 60, 'cloudflare_r2', ARRAY['rhyvia', 'rhyvia-media-private']) t;
    COMMIT;
  `);
  const prodClaimed = JSON.parse(prodClaimJson);
  assert.equal(prodClaimed.length, 1, 'Production worker must claim exactly 1 production outbox job');
  assert.equal(prodClaimed[0].bucket, 'rhyvia');

  const untouchedLegacy = psql(`
    SELECT count(*) FROM public.media_deletion_outbox
     WHERE provider = 'supabase_storage' AND bucket = 'report-media' AND status = 'pending' AND attempts = 0;
  `);
  assert.equal(Number(untouchedLegacy), 1, 'Legacy supabase_storage outbox row must never be claimed by R2 workers');

  // Explicit scoped supabase_storage claim works for authorized legacy bucket 'report-media'
  const legacyClaimJson = psql(`
    BEGIN;
    SET LOCAL ROLE service_role;
    SELECT json_agg(t) FROM public.claim_media_deletion_jobs(25, 60, 'supabase_storage', ARRAY['report-media']) t;
    COMMIT;
  `);
  const legacyClaimed = JSON.parse(legacyClaimJson);
  assert.equal(legacyClaimed.length, 1, 'Scoped supabase_storage claim must return legacy report-media job');
  assert.equal(legacyClaimed[0].provider, 'supabase_storage');
  assert.equal(legacyClaimed[0].bucket, 'report-media');

  // Gate E2.3.3 H-1: Live complete_media_deletion_job() execution against real M8 schema & constraints!
  // 1) Successful completion MUST transition outbox -> 'completed' (NOT invalid 'succeeded' / missing completed_at)
  //    and transition linked media_objects -> status='deleted', deletion_status='deleted'
  const MEDIA_OK = '66666666-6666-4666-8666-666666666601';
  const MEDIA_DLQ = '66666666-6666-4666-8666-666666666602';
  psql(`
    INSERT INTO public.media_objects (id, owner_id, provider, bucket, object_key, purpose, visibility, mime_type, expected_byte_size, status, deletion_status, upload_expires_at)
    VALUES
      ('${MEDIA_OK}', '${USER_A}', 'cloudflare_r2', 'rhyvia-media-staging', 'm/vp/2026/12/${MEDIA_OK}/src.png', 'venue_photo', 'public', 'image/png', 1024, 'pending_delete', 'queued', now() + interval '5 minutes'),
      ('${MEDIA_DLQ}', '${USER_A}', 'cloudflare_r2', 'rhyvia-media-staging', 'm/vp/2026/12/${MEDIA_DLQ}/src.png', 'venue_photo', 'public', 'image/png', 1024, 'pending_delete', 'queued', now() + interval '5 minutes');
    UPDATE public.media_deletion_outbox SET media_object_id = '${MEDIA_OK}' WHERE id = '${stagingClaimed[0].id}';
    INSERT INTO public.media_deletion_outbox (media_object_id, provider, bucket, object_key, reason, status, attempts, max_attempts)
    VALUES ('${MEDIA_DLQ}', 'cloudflare_r2', 'rhyvia-media-staging', 'm/vp/2026/12/${MEDIA_DLQ}/src.png', 'user_delete', 'pending', 0, 2);
  `);

  const completedOkJson = psql(`
    BEGIN;
    SET LOCAL ROLE service_role;
    SELECT row_to_json(t) FROM public.complete_media_deletion_job('${stagingClaimed[0].id}'::uuid, true, NULL) t;
    COMMIT;
  `);
  const completedOk = JSON.parse(completedOkJson);
  assert.equal(completedOk.status, 'completed', 'complete_media_deletion_job(true) must set status=completed (H-1)');
  assert.equal(completedOk.lease_expires_at, null, 'complete_media_deletion_job(true) must clear lease_expires_at');
  assert.equal(completedOk.last_error_code, null, 'complete_media_deletion_job(true) must clear last_error_code');
  const mediaOkState = psql(`SELECT status || ':' || deletion_status FROM public.media_objects WHERE id = '${MEDIA_OK}';`);
  assert.equal(mediaOkState, 'deleted:deleted', 'Linked media_object must transition to deleted:deleted on completion');

  // Gate E2.3.5 NEW-L1: reject NULL p_succeeded and never regress terminal 'completed' rows on duplicate failure callbacks
  const nullSuccErr = psql(
    `BEGIN; SET LOCAL ROLE service_role; SELECT * FROM public.complete_media_deletion_job('${stagingClaimed[0].id}'::uuid, NULL, NULL); ROLLBACK;`,
    { expectFail: true }
  );
  assert.match(nullSuccErr, /OUTBOX_SUCCEEDED_REQUIRED/i, 'NULL p_succeeded must fail with 22023 OUTBOX_SUCCEEDED_REQUIRED (NEW-L1)');
  const dupFailOnCompleted = JSON.parse(
    psql(`
      BEGIN;
      SET LOCAL ROLE service_role;
      SELECT row_to_json(t) FROM public.complete_media_deletion_job('${stagingClaimed[0].id}'::uuid, false, 'LATE_DUPLICATE') t;
      COMMIT;
    `)
  );
  assert.equal(dupFailOnCompleted.status, 'completed', 'Duplicate failure callback must NOT regress terminal completed job (NEW-L1)');

  // 2) Failed completions -> attempt 1 retries (pending + backoff), attempt 2 reaches max_attempts=2 -> dead_letter + media_objects.deletion_status='failed'
  const dlqClaim1 = JSON.parse(
    psql(`
      BEGIN;
      SET LOCAL ROLE service_role;
      SELECT json_agg(t) FROM public.claim_media_deletion_jobs(25, 60, 'cloudflare_r2', ARRAY['rhyvia-media-staging']) t;
      COMMIT;
    `)
  );
  assert.equal(dlqClaim1.length, 1, 'Expected to claim retry/dead-letter test job');
  const retryRes = JSON.parse(
    psql(`
      BEGIN;
      SET LOCAL ROLE service_role;
      SELECT row_to_json(t) FROM public.complete_media_deletion_job('${dlqClaim1[0].id}'::uuid, false, 'TIMEOUT') t;
      COMMIT;
    `)
  );
  assert.equal(retryRes.status, 'pending', 'Attempt 1 < max_attempts=2 must transition back to pending');
  assert.equal(retryRes.last_error_code, 'TIMEOUT');

  // Re-claim immediately by resetting next_attempt_at and fail attempt 2 -> dead_letter
  psql(`UPDATE public.media_deletion_outbox SET next_attempt_at = now() - interval '1 second' WHERE id = '${dlqClaim1[0].id}';`);
  const dlqClaim2 = JSON.parse(
    psql(`
      BEGIN;
      SET LOCAL ROLE service_role;
      SELECT json_agg(t) FROM public.claim_media_deletion_jobs(25, 60, 'cloudflare_r2', ARRAY['rhyvia-media-staging']) t;
      COMMIT;
    `)
  );
  assert.equal(dlqClaim2.length, 1);
  const dlqRes = JSON.parse(
    psql(`
      BEGIN;
      SET LOCAL ROLE service_role;
      SELECT row_to_json(t) FROM public.complete_media_deletion_job('${dlqClaim2[0].id}'::uuid, false, 'TIMEOUT') t;
      COMMIT;
    `)
  );
  assert.equal(dlqRes.status, 'dead_letter', 'Attempt 2 == max_attempts=2 must transition to dead_letter');
  const mediaDlqState = psql(`SELECT deletion_status || ':' || failure_code FROM public.media_objects WHERE id = '${MEDIA_DLQ}';`);
  assert.equal(mediaDlqState, 'failed:TIMEOUT', 'Linked media_object must record failed:TIMEOUT on dead_letter');

  // Paired Gate E2.3 down-migration: non-destructive, fails closed on unscoped 2-arg calls,
  // AND preserves repaired complete_media_deletion_job()!
  psql(fs.readFileSync(path.join(ROOT, 'supabase/rollbacks/20261204_gate_e2_3_outbox_bucket_scoping_down.sql'), 'utf8'));
  const rowsPreservedAfterDown = psql(`SELECT count(*) FROM public.media_deletion_outbox;`);
  assert.equal(Number(rowsPreservedAfterDown), 4, 'Paired down-migration must preserve all outbox rows');
  const downUnscopedErr = psql(`BEGIN; SET LOCAL ROLE service_role; SELECT * FROM public.claim_media_deletion_jobs(25, 60); ROLLBACK;`, { expectFail: true });
  assert.match(downUnscopedErr, /OUTBOX_UNSCOPED_CLAIM_DISABLED/i, 'Paired down-migration must refuse unscoped 2-arg claims fail-closed');
  const downScopedErr = psql(`BEGIN; SET LOCAL ROLE service_role; SELECT * FROM public.claim_media_deletion_jobs(25, 60, 'cloudflare_r2', ARRAY['rhyvia']); ROLLBACK;`, { expectFail: true });
  assert.match(downScopedErr, /does not exist/i, '4-arg signature must be dropped during rollback');
  const downCompleteOk = JSON.parse(
    psql(`
      BEGIN;
      SET LOCAL ROLE service_role;
      SELECT row_to_json(t) FROM public.complete_media_deletion_job('${prodClaimed[0].id}'::uuid, true, NULL) t;
      COMMIT;
    `)
  );
  assert.equal(downCompleteOk.status, 'completed', 'Paired down-migration must keep repaired complete_media_deletion_job intact');

  // Forward re-apply restores fail-closed 4-arg scoped claiming cleanly
  psql(fs.readFileSync(path.join(ROOT, 'supabase/migrations/202612040002_gate_e2_3_outbox_bucket_scoping.sql'), 'utf8'));
  const upSigExists = psql(`
    SELECT count(*) FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'claim_media_deletion_jobs' AND p.pronargs = 4;
  `);
  assert.equal(Number(upSigExists), 1, 'Forward re-apply of 202612040002 must restore 4-arg claim_media_deletion_jobs');
  console.log('[pg-security] PASS: Gate E2.3.1 / E2.3.5 fail-closed outbox claiming, completion guards, invalid-scope rejections & paused rollback verified.');

  // -------------------------------------------------------------------------
  // 4d-2. Fix A + PR #17 Remediation: Real PostgreSQL Fenced Account Deletion,
  //       Promotion/Unban Guard, Direct-Delete Guard, Deadlock & Concurrency Tests
  // -------------------------------------------------------------------------
  console.log('[pg-security] Testing Fix A fenced account deletion concurrency, promotion/delete guards & recovery against real Postgres...');

  // Verify anon & authenticated have ZERO table access on account_deletion_reservations
  for (const role of ['anon', 'authenticated']) {
    const tblErr = psql(
      `BEGIN; SET LOCAL ROLE ${role}; ${role === 'authenticated' ? `SET LOCAL request.jwt.claim.sub = '${ADMIN_U}';` : ''} SELECT count(*) FROM public.account_deletion_reservations; ROLLBACK;`,
      { expectFail: true }
    );
    assert.match(tblErr, /permission denied/i, `${role} must be denied SELECT on public.account_deletion_reservations`);
  }

  // 1) Sole active admin (ADMIN_U; BANNED_ADMIN is banned) -> blocked fail-closed
  const soloRes = JSON.parse(
    psql(`BEGIN; SET LOCAL ROLE service_role; SELECT row_to_json(t) FROM public.reserve_account_deletion('${ADMIN_U}'::uuid) t; COMMIT;`)
  );
  assert.equal(soloRes.allowed, false, 'Solo active admin must be blocked');
  assert.equal(soloRes.reason, 'sole_admin_blocked');

  // Direct DELETE FROM auth.users / public.profiles of sole active admin MUST ALSO FAIL at DB layer!
  const directDeleteSoleErr = psql(
    `BEGIN; DELETE FROM auth.users WHERE id = '${ADMIN_U}'; ROLLBACK;`,
    { expectFail: true }
  );
  assert.match(directDeleteSoleErr, /SOLE_ADMIN_BLOCKED/i, 'Direct DELETE FROM auth.users of sole active admin must be blocked by BEFORE DELETE trigger');

  // 2) Finding 1 REAL PG REGRESSION:
  //    Ordinary user & banned admin BOTH receive fenced reservations; promoting or unbanning
  //    them after reserve/mark_in_flight MUST fail with ACCOUNT_DELETION_IN_PROGRESS!
  const normalUserRes = JSON.parse(
    psql(`BEGIN; SET LOCAL ROLE service_role; SELECT row_to_json(t) FROM public.reserve_account_deletion('${USER_B}'::uuid, 900) t; COMMIT;`)
  );
  assert.equal(normalUserRes.allowed, true);
  assert.equal(normalUserRes.reserved, true);
  assert.ok(normalUserRes.execution_token, 'Ordinary user deletion must receive an execution_token');

  const normalUserInFlight = JSON.parse(
    psql(`BEGIN; SET LOCAL ROLE service_role; SELECT row_to_json(t) FROM public.mark_account_deletion_in_flight('${USER_B}'::uuid, '${normalUserRes.execution_token}'::uuid) t; COMMIT;`)
  );
  assert.equal(normalUserInFlight.updated, true);
  assert.equal(normalUserInFlight.reservation_status, 'deleting_auth');

  // Promoting in-flight deleting ordinary user USER_B to active admin MUST fail closed!
  const promoteDeletingUserErr = psql(
    `BEGIN; UPDATE public.profiles SET role = 'admin', is_banned = false WHERE id = '${USER_B}'; ROLLBACK;`,
    { expectFail: true }
  );
  assert.match(promoteDeletingUserErr, /ACCOUNT_DELETION_IN_PROGRESS/i, 'Promoting deleting user to active admin must fail with ACCOUNT_DELETION_IN_PROGRESS');

  // Trigger ordering check: unprivileged self-promotion of reserved USER_B must hit
  // FORBIDDEN_PROFILE_PRIVILEGE_CHANGE (trg_profiles_guard_update) BEFORE ACCOUNT_DELETION_IN_PROGRESS!
  const selfPromoteReservedErr = psql(
    `BEGIN; SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub = '${USER_B}'; UPDATE public.profiles SET role = 'admin' WHERE id = '${USER_B}'; ROLLBACK;`,
    { expectFail: true }
  );
  assert.match(selfPromoteReservedErr, /FORBIDDEN_PROFILE_PRIVILEGE_CHANGE/i, 'Unprivileged self-promotion of reserved user must fail with FORBIDDEN_PROFILE_PRIVILEGE_CHANGE first');

  // Snapshot-freezing isolation levels (REPEATABLE READ & SERIALIZABLE) MUST be rejected
  // fail-closed on RPCs and profile triggers (PG READ COMMITTED acquires no SIREAD locks)!
  for (const iso of ['REPEATABLE READ', 'SERIALIZABLE']) {
    const isoRpcErr = psql(
      `BEGIN ISOLATION LEVEL ${iso}; SET LOCAL ROLE service_role; SELECT * FROM public.reserve_account_deletion('${USER_B}'::uuid, 900); ROLLBACK;`,
      { expectFail: true }
    );
    assert.match(isoRpcErr, /UNSUPPORTED_ISOLATION_LEVEL/i, `${iso} must fail closed in reserve_account_deletion`);

    const isoUpdErr = psql(
      `BEGIN ISOLATION LEVEL ${iso}; UPDATE public.profiles SET display_name = 'Iso Test' WHERE id = '${USER_B}'; ROLLBACK;`,
      { expectFail: true }
    );
    assert.match(isoUpdErr, /UNSUPPORTED_ISOLATION_LEVEL/i, `${iso} must fail closed in profile UPDATE trigger`);

    const isoDelErr = psql(
      `BEGIN ISOLATION LEVEL ${iso}; DELETE FROM public.profiles WHERE id = '${USER_B}'; ROLLBACK;`,
      { expectFail: true }
    );
    assert.match(isoDelErr, /UNSUPPORTED_ISOLATION_LEVEL/i, `${iso} must fail closed in profile DELETE trigger`);
  }

  // finalize_account_deletion_reservation MUST refuse to clear deleting_auth while profile still exists!
  const userBFinalizeBlocked = JSON.parse(
    psql(`BEGIN; SET LOCAL ROLE service_role; SELECT row_to_json(t) FROM public.finalize_account_deletion_reservation('${USER_B}'::uuid, '${normalUserRes.execution_token}'::uuid) t; COMMIT;`)
  );
  assert.equal(userBFinalizeBlocked.finalized, false, 'finalize must refuse to clear deleting_auth while profile still exists');
  assert.equal(userBFinalizeBlocked.reason, 'profile_still_exists');

  // Clean up USER_B deleting_auth reservation via age-checked fenced operator recovery
  psql(`UPDATE public.account_deletion_reservations SET updated_at = now() - interval '1 hour' WHERE user_id = '${USER_B}';`);
  const userBRecovered = JSON.parse(
    psql(`BEGIN; SET LOCAL ROLE service_role; SELECT row_to_json(t) FROM public.recover_stale_account_deletion_reservation('${USER_B}'::uuid, '${normalUserRes.execution_token}'::uuid, 1800) t; COMMIT;`)
  );
  assert.equal(userBRecovered.recovered, true);

  // Same check for BANNED_ADMIN: unbanning during active deletion MUST fail closed!
  const bannedAdminRes = JSON.parse(
    psql(`BEGIN; SET LOCAL ROLE service_role; SELECT row_to_json(t) FROM public.reserve_account_deletion('${BANNED_ADMIN}'::uuid, 900) t; COMMIT;`)
  );
  assert.equal(bannedAdminRes.allowed, true);
  assert.equal(bannedAdminRes.reserved, true);
  const unbanDeletingAdminErr = psql(
    `BEGIN; SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub = '${ADMIN_U}'; SELECT public.set_user_ban('${BANNED_ADMIN}'::uuid, false, false); ROLLBACK;`,
    { expectFail: true }
  );
  assert.match(unbanDeletingAdminErr, /ACCOUNT_DELETION_IN_PROGRESS/i, 'Unbanning deleting banned admin must fail with ACCOUNT_DELETION_IN_PROGRESS');
  psql(`BEGIN; SET LOCAL ROLE service_role; SELECT * FROM public.release_account_deletion_reservation('${BANNED_ADMIN}'::uuid, '${bannedAdminRes.execution_token}'::uuid); COMMIT;`);

  // 3) True concurrent PostgreSQL race with 2 active admins (ADMIN_U + ADMIN_2)
  const ADMIN_2 = '44444444-4444-4444-8444-444444444402';
  const ADMIN_3 = '44444444-4444-4444-8444-444444444403';
  psql(`
    INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
      ('${ADMIN_2}', 'admin2@test.local', '{"display_name":"Admin 2"}');
    UPDATE public.profiles SET role = 'admin', is_banned = false WHERE id = '${ADMIN_2}';
  `);

  const [race2A, race2B] = await Promise.all([
    psqlAsync(`
      BEGIN;
      SET LOCAL ROLE service_role;
      SELECT row_to_json(t) FROM public.reserve_account_deletion('${ADMIN_U}'::uuid, 900) t;
      SELECT pg_sleep(0.3);
      COMMIT;
    `),
    psqlAsync(`
      BEGIN;
      SET LOCAL ROLE service_role;
      SELECT row_to_json(t) FROM public.reserve_account_deletion('${ADMIN_2}'::uuid, 900) t;
      COMMIT;
    `),
  ]);
  const race2Results = [JSON.parse(race2A.split('\n')[0]), JSON.parse(race2B.split('\n')[0])];
  assert.equal(race2Results.filter((r) => r.allowed === true).length, 1, `Expected strictly 1 allowed in 2-admin race, got ${JSON.stringify(race2Results)}`);
  assert.equal(race2Results.filter((r) => r.allowed === false && r.reason === 'sole_admin_blocked').length, 1);
  const winner2Obj = race2Results[0].allowed ? { id: ADMIN_U, token: race2Results[0].execution_token } : { id: ADMIN_2, token: race2Results[1].execution_token };
  const loser2 = winner2Obj.id === ADMIN_U ? ADMIN_2 : ADMIN_U;

  // 4) Finding 2 REAL PG REGRESSION: Overlapping same-account request MUST fail closed with deletion_already_in_progress
  const overlapSame = JSON.parse(
    psql(`BEGIN; SET LOCAL ROLE service_role; SELECT row_to_json(t) FROM public.reserve_account_deletion('${winner2Obj.id}'::uuid, 900) t; COMMIT;`)
  );
  assert.equal(overlapSame.allowed, false);
  assert.equal(overlapSame.reason, 'deletion_already_in_progress');

  // Wrong execution_token MUST be fenced out on release, mark_in_flight, and finalize!
  const fakeToken = '99999999-9999-4999-8999-999999999999';
  const fencedRelease = JSON.parse(
    psql(`BEGIN; SET LOCAL ROLE service_role; SELECT row_to_json(t) FROM public.release_account_deletion_reservation('${winner2Obj.id}'::uuid, '${fakeToken}'::uuid) t; COMMIT;`)
  );
  assert.equal(fencedRelease.released, false);
  assert.equal(fencedRelease.reason, 'execution_token_mismatch');

  const fencedMark = JSON.parse(
    psql(`BEGIN; SET LOCAL ROLE service_role; SELECT row_to_json(t) FROM public.mark_account_deletion_in_flight('${winner2Obj.id}'::uuid, '${fakeToken}'::uuid) t; COMMIT;`)
  );
  assert.equal(fencedMark.updated, false);
  assert.equal(fencedMark.reason, 'execution_token_mismatch');

  const fencedFinalize = JSON.parse(
    psql(`BEGIN; SET LOCAL ROLE service_role; SELECT row_to_json(t) FROM public.finalize_account_deletion_reservation('${winner2Obj.id}'::uuid, '${fakeToken}'::uuid) t; COMMIT;`)
  );
  assert.equal(fencedFinalize.finalized, false);
  assert.equal(fencedFinalize.reason, 'execution_token_mismatch');

  // Matching execution_token releases 'reserved' slot -> other admin can now reserve
  const releasedPre = JSON.parse(
    psql(`BEGIN; SET LOCAL ROLE service_role; SELECT row_to_json(t) FROM public.release_account_deletion_reservation('${winner2Obj.id}'::uuid, '${winner2Obj.token}'::uuid) t; COMMIT;`)
  );
  assert.equal(releasedPre.released, true);
  assert.equal(releasedPre.reason, 'released');

  const otherAfterRelease = JSON.parse(
    psql(`BEGIN; SET LOCAL ROLE service_role; SELECT row_to_json(t) FROM public.reserve_account_deletion('${loser2}'::uuid, 900) t; COMMIT;`)
  );
  assert.equal(otherAfterRelease.allowed, true);
  assert.equal(otherAfterRelease.reserved, true);

  // 5) In-flight transition ('deleting_auth') is RETAINED on release(), NEVER auto-expired,
  //    rotates token on controlled retry, and blocks concurrent ban/demotion/direct-delete of winner2
  const inFlightRes = JSON.parse(
    psql(`BEGIN; SET LOCAL ROLE service_role; SELECT row_to_json(t) FROM public.mark_account_deletion_in_flight('${loser2}'::uuid, '${otherAfterRelease.execution_token}'::uuid) t; COMMIT;`)
  );
  assert.equal(inFlightRes.updated, true);
  assert.equal(inFlightRes.reservation_status, 'deleting_auth');

  const releaseBlocked = JSON.parse(
    psql(`BEGIN; SET LOCAL ROLE service_role; SELECT row_to_json(t) FROM public.release_account_deletion_reservation('${loser2}'::uuid, '${otherAfterRelease.execution_token}'::uuid) t; COMMIT;`)
  );
  assert.equal(releaseBlocked.released, false);
  assert.equal(releaseBlocked.reason, 'in_flight_retained');

  // Force expires_at into past -> 'deleting_auth' is NOT expired and still blocks winner2!
  psql(`UPDATE public.account_deletion_reservations SET expires_at = now() - interval '1 hour' WHERE user_id = '${loser2}';`);
  const stillBlockedByInFlight = JSON.parse(
    psql(`BEGIN; SET LOCAL ROLE service_role; SELECT row_to_json(t) FROM public.reserve_account_deletion('${winner2Obj.id}'::uuid, 900) t; COMMIT;`)
  );
  assert.equal(stillBlockedByInFlight.allowed, false);
  assert.equal(stillBlockedByInFlight.reason, 'sole_admin_blocked');

  // Concurrent ban, demotion, AND direct DELETE of last unreserved admin winner2 MUST fail with SOLE_ADMIN_BLOCKED!
  const banWhileDeletingErr = psql(
    `BEGIN; SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub = '${loser2}';
     SELECT public.set_user_ban('${winner2Obj.id}'::uuid, true, false);
     ROLLBACK;`,
    { expectFail: true }
  );
  assert.match(banWhileDeletingErr, /SOLE_ADMIN_BLOCKED/i);

  const demoteWhileDeletingErr = psql(
    `BEGIN; SET LOCAL ROLE service_role; UPDATE public.profiles SET role = 'user' WHERE id = '${winner2Obj.id}'; ROLLBACK;`,
    { expectFail: true }
  );
  assert.match(demoteWhileDeletingErr, /SOLE_ADMIN_BLOCKED/i);

  const directDeleteWhileOtherDeletingErr = psql(
    `BEGIN; DELETE FROM auth.users WHERE id = '${winner2Obj.id}'; ROLLBACK;`,
    { expectFail: true }
  );
  assert.match(directDeleteWhileOtherDeletingErr, /SOLE_ADMIN_BLOCKED/i);

  // Controlled retry of deleting_auth rotates execution_token & bumps generation (1 -> 2), fencing old token!
  const rotatedRetry = JSON.parse(
    psql(`BEGIN; SET LOCAL ROLE service_role; SELECT row_to_json(t) FROM public.reserve_account_deletion('${loser2}'::uuid, 900) t; COMMIT;`)
  );
  assert.equal(rotatedRetry.allowed, true);
  assert.equal(rotatedRetry.idempotent, true);
  assert.equal(rotatedRetry.reservation_status, 'deleting_auth');
  assert.equal(Number(rotatedRetry.generation), 2);
  assert.notEqual(rotatedRetry.execution_token, otherAfterRelease.execution_token);

  // Fenced operator recovery rejects recent deleting_auth (even with p_min_age_seconds=0 -> 300s floor!) and wrong token
  const recTooRecent = JSON.parse(
    psql(`BEGIN; SET LOCAL ROLE service_role; SELECT row_to_json(t) FROM public.recover_stale_account_deletion_reservation('${loser2}'::uuid, '${rotatedRetry.execution_token}'::uuid, 0) t; COMMIT;`)
  );
  assert.equal(recTooRecent.recovered, false);
  assert.equal(recTooRecent.reason, 'reservation_too_recent');

  const recWrongToken = JSON.parse(
    psql(`BEGIN; SET LOCAL ROLE service_role; SELECT row_to_json(t) FROM public.recover_stale_account_deletion_reservation('${loser2}'::uuid, '${otherAfterRelease.execution_token}'::uuid, 300) t; COMMIT;`)
  );
  assert.equal(recWrongToken.recovered, false);
  assert.equal(recWrongToken.reason, 'execution_token_mismatch');

  // Backdate updated_at by 1 hour -> fenced operator recovery succeeds ONLY with exact rotated token!
  psql(`UPDATE public.account_deletion_reservations SET updated_at = now() - interval '1 hour' WHERE user_id = '${loser2}';`);
  const recOk = JSON.parse(
    psql(`BEGIN; SET LOCAL ROLE service_role; SELECT row_to_json(t) FROM public.recover_stale_account_deletion_reservation('${loser2}'::uuid, '${rotatedRetry.execution_token}'::uuid, 1800) t; COMMIT;`)
  );
  assert.equal(recOk.recovered, true);
  assert.equal(recOk.reason, 'recovered');

  // 6) Stale 'reserved' lease DOES auto-expire, and stale token is fenced out when replacement acquires slot
  const staleReserve = JSON.parse(
    psql(`BEGIN; SET LOCAL ROLE service_role; SELECT row_to_json(t) FROM public.reserve_account_deletion('${winner2Obj.id}'::uuid, 60) t; COMMIT;`)
  );
  assert.equal(staleReserve.allowed, true);
  psql(`UPDATE public.account_deletion_reservations SET expires_at = now() - interval '5 minutes' WHERE user_id = '${winner2Obj.id}';`);
  const replacementReserve = JSON.parse(
    psql(`BEGIN; SET LOCAL ROLE service_role; SELECT row_to_json(t) FROM public.reserve_account_deletion('${winner2Obj.id}'::uuid, 900) t; COMMIT;`)
  );
  assert.equal(replacementReserve.allowed, true);
  assert.notEqual(replacementReserve.execution_token, staleReserve.execution_token);

  const staleMarkFenced = JSON.parse(
    psql(`BEGIN; SET LOCAL ROLE service_role; SELECT row_to_json(t) FROM public.mark_account_deletion_in_flight('${winner2Obj.id}'::uuid, '${staleReserve.execution_token}'::uuid) t; COMMIT;`)
  );
  assert.equal(staleMarkFenced.updated, false);
  assert.equal(staleMarkFenced.reason, 'execution_token_mismatch');
  psql(`BEGIN; SET LOCAL ROLE service_role; SELECT * FROM public.release_account_deletion_reservation('${winner2Obj.id}'::uuid, '${replacementReserve.execution_token}'::uuid); COMMIT;`);

  // 7) 3 active admins concurrent PG race -> strictly 2 allowed, 1 blocked;
  //    also verify demote-then-repromote of an in-flight admin is blocked, and zero deadlocks
  //    under parallel DELETE FROM auth.users vs reserve_account_deletion!
  psql(`
    INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
      ('${ADMIN_3}', 'admin3@test.local', '{"display_name":"Admin 3"}');
    UPDATE public.profiles SET role = 'admin', is_banned = false WHERE id = '${ADMIN_3}';
  `);

  // Demote-then-repromote test on in-flight ADMIN_3 while ADMIN_U & ADMIN_2 remain active
  const resA3 = JSON.parse(
    psql(`BEGIN; SET LOCAL ROLE service_role; SELECT row_to_json(t) FROM public.reserve_account_deletion('${ADMIN_3}'::uuid, 900) t; COMMIT;`)
  );
  psql(`BEGIN; SET LOCAL ROLE service_role; SELECT * FROM public.mark_account_deletion_in_flight('${ADMIN_3}'::uuid, '${resA3.execution_token}'::uuid); COMMIT;`);
  psql(`BEGIN; UPDATE public.profiles SET role = 'user', is_banned = true WHERE id = '${ADMIN_3}'; COMMIT;`);
  const repromoteA3Err = psql(
    `BEGIN; UPDATE public.profiles SET role = 'admin', is_banned = false WHERE id = '${ADMIN_3}'; ROLLBACK;`,
    { expectFail: true }
  );
  assert.match(repromoteA3Err, /ACCOUNT_DELETION_IN_PROGRESS/i, 'Re-promoting demoted in-flight admin must fail with ACCOUNT_DELETION_IN_PROGRESS');
  // Recover ADMIN_3 deleting_auth via age-checked fenced recovery (profile still exists, so finalize refuses)
  psql(`UPDATE public.account_deletion_reservations SET updated_at = now() - interval '1 hour' WHERE user_id = '${ADMIN_3}';`);
  const recA3 = JSON.parse(
    psql(`BEGIN; SET LOCAL ROLE service_role; SELECT row_to_json(t) FROM public.recover_stale_account_deletion_reservation('${ADMIN_3}'::uuid, '${resA3.execution_token}'::uuid, 1800) t; COMMIT;`)
  );
  assert.equal(recA3.recovered, true);
  psql(`UPDATE public.profiles SET role = 'admin', is_banned = false WHERE id = '${ADMIN_3}';`);

  // Concurrent 3-admin race
  const race3Raw = await Promise.all(
    [ADMIN_U, ADMIN_2, ADMIN_3].map((uid, idx) =>
      psqlAsync(`
        BEGIN;
        SET LOCAL ROLE service_role;
        SELECT row_to_json(t) FROM public.reserve_account_deletion('${uid}'::uuid, 900) t;
        ${idx === 0 ? 'SELECT pg_sleep(0.25);' : ''}
        COMMIT;
      `)
    )
  );
  const race3Ids = [ADMIN_U, ADMIN_2, ADMIN_3];
  const race3Results = race3Raw.map((out, i) => ({ id: race3Ids[i], ...JSON.parse(out.split('\n')[0]) }));
  assert.equal(race3Results.filter((r) => r.allowed === true).length, 2, `Expected 2 allowed in 3-admin race, got ${JSON.stringify(race3Results)}`);
  assert.equal(race3Results.filter((r) => r.allowed === false && r.reason === 'sole_admin_blocked').length, 1);

  // Release all reservations from race3 so ADMIN_U, ADMIN_2, ADMIN_3 start clean for deadlock regression tests!
  for (const r of race3Results) {
    if (r.allowed) {
      psql(`BEGIN; SET LOCAL ROLE service_role; SELECT * FROM public.release_account_deletion_reservation('${r.id}'::uuid, '${r.execution_token}'::uuid); COMMIT;`);
    }
  }

  // -------------------------------------------------------------------------
  // Notification Actor FK Cascade & Immutability Regression Tests (Tests A–F)
  // -------------------------------------------------------------------------
  // Test A: Ordinary user referenced as notifications.actor_id deletes cleanly;
  //         notification survives with actor_id = NULL and all other fields intact.
  const NOTIF_ORD_USER = '44444444-4444-4444-8444-444444444411';
  const ordThreadId = psql(`
    INSERT INTO public.forum_threads (category_id, author_id, title, body)
    VALUES ((SELECT id FROM public.forum_categories LIMIT 1), '${USER_A}', 'Notif Actor Cascade Thread', 'Thread body for notification actor cascade test.')
    RETURNING id;
  `);
  psql(`
    INSERT INTO auth.users (id, email, raw_user_meta_data)
    VALUES ('${NOTIF_ORD_USER}', 'notif-ord@test.local', '{"display_name":"Notif Ord User"}');
    BEGIN;
    SET LOCAL ROLE authenticated;
    SET LOCAL request.jwt.claim.sub = '${NOTIF_ORD_USER}';
    INSERT INTO public.forum_posts (thread_id, author_id, body)
    VALUES ('${ordThreadId}', '${NOTIF_ORD_USER}', 'Reply that creates an actor_id notification for USER_A.');
    COMMIT;
  `);
  const ordNotifBefore = JSON.parse(
    psql(`SELECT row_to_json(n) FROM public.notifications n WHERE actor_id = '${NOTIF_ORD_USER}' ORDER BY created_at DESC LIMIT 1;`)
  );
  assert.equal(ordNotifBefore.recipient_id, USER_A);
  assert.equal(ordNotifBefore.actor_id, NOTIF_ORD_USER);

  psql(`DELETE FROM auth.users WHERE id = '${NOTIF_ORD_USER}';`);
  assert.equal(
    Number(psql(`SELECT count(*) FROM public.profiles WHERE id = '${NOTIF_ORD_USER}';`)),
    0,
    'Test A: ordinary user profile must be deleted'
  );
  const ordNotifAfter = JSON.parse(
    psql(`SELECT row_to_json(n) FROM public.notifications n WHERE id = '${ordNotifBefore.id}';`)
  );
  assert.equal(ordNotifAfter.actor_id, null, 'Test A: notifications.actor_id must become NULL on actor delete');
  for (const col of ['id', 'recipient_id', 'type', 'title', 'body', 'deep_link_path', 'entity_type', 'entity_id', 'dedupe_key', 'created_at']) {
    assert.deepEqual(ordNotifAfter[col], ordNotifBefore[col], `Test A: immutable column ${col} must remain unchanged`);
  }

  // Test B: Admin referenced as notifications.actor_id deletes cleanly while other active admins remain.
  const NOTIF_ADMIN = '44444444-4444-4444-8444-444444444412';
  psql(`
    INSERT INTO auth.users (id, email, raw_user_meta_data)
    VALUES ('${NOTIF_ADMIN}', 'notif-admin@test.local', '{"display_name":"Notif Admin"}');
    UPDATE public.profiles SET role = 'admin', is_banned = false WHERE id = '${NOTIF_ADMIN}';
    BEGIN;
    SET LOCAL ROLE authenticated;
    SET LOCAL request.jwt.claim.sub = '${NOTIF_ADMIN}';
    SELECT public.set_user_ban('${USER_B}'::uuid, true, false);
    COMMIT;
    UPDATE public.profiles SET is_banned = false WHERE id = '${USER_B}';
  `);
  const adminNotifBefore = JSON.parse(
    psql(`SELECT row_to_json(n) FROM public.notifications n WHERE actor_id = '${NOTIF_ADMIN}' ORDER BY created_at DESC LIMIT 1;`)
  );
  assert.equal(adminNotifBefore.actor_id, NOTIF_ADMIN);
  psql(`DELETE FROM auth.users WHERE id = '${NOTIF_ADMIN}';`);
  assert.equal(
    Number(psql(`SELECT count(*) FROM public.profiles WHERE id = '${NOTIF_ADMIN}';`)),
    0,
    'Test B: non-sole admin profile must be deleted'
  );
  const adminNotifAfter = JSON.parse(
    psql(`SELECT row_to_json(n) FROM public.notifications n WHERE id = '${adminNotifBefore.id}';`)
  );
  assert.equal(adminNotifAfter.actor_id, null, 'Test B: admin notification actor_id must become NULL on delete');
  for (const col of ['id', 'recipient_id', 'type', 'title', 'body', 'deep_link_path', 'entity_type', 'entity_id', 'dedupe_key', 'created_at']) {
    assert.deepEqual(adminNotifAfter[col], adminNotifBefore[col], `Test B: immutable column ${col} must remain unchanged`);
  }

  // Test D: Direct authenticated & service_role actor_id / immutable-field mutations rejected;
  //         legitimate mark-as-read still succeeds.
  const directNotifWithActorId = psql(`
    BEGIN;
    SET LOCAL ROLE service_role;
    SELECT public.enqueue_notification('${USER_B}'::uuid, '${USER_A}'::uuid, 'forum_reply', 'Actor Guard Title', 'Body', '/forum', NULL, NULL, 'guard_test_with_actor');
    COMMIT;
  `);
  const directNotifNullActorId = psql(`
    BEGIN;
    SET LOCAL ROLE service_role;
    SELECT public.enqueue_notification('${USER_B}'::uuid, NULL, 'account_security', 'Null Actor Title', 'Body', '/profile', NULL, NULL, 'guard_test_null_actor');
    COMMIT;
  `);
  for (const [label, sqlStmt] of [
    ['auth nullifying actor_id', `BEGIN; SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub = '${USER_B}'; UPDATE public.notifications SET actor_id = NULL WHERE id = '${directNotifWithActorId}'; ROLLBACK;`],
    ['auth replacing actor_id', `BEGIN; SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub = '${USER_B}'; UPDATE public.notifications SET actor_id = '${MOD_U}' WHERE id = '${directNotifWithActorId}'; ROLLBACK;`],
    ['auth setting null actor_id to non-null', `BEGIN; SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub = '${USER_B}'; UPDATE public.notifications SET actor_id = '${USER_A}' WHERE id = '${directNotifNullActorId}'; ROLLBACK;`],
    ['auth mutating immutable title', `BEGIN; SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub = '${USER_B}'; UPDATE public.notifications SET title = 'Tampered' WHERE id = '${directNotifWithActorId}'; ROLLBACK;`],
    ['direct service_role nullifying actor_id', `BEGIN; SET LOCAL ROLE service_role; UPDATE public.notifications SET actor_id = NULL WHERE id = '${directNotifWithActorId}'; ROLLBACK;`],
  ]) {
    const err = psql(sqlStmt, { expectFail: true });
    assert.match(err, /IMMUTABLE_NOTIFICATION_FIELDS/i, `Test D (${label}) must fail with IMMUTABLE_NOTIFICATION_FIELDS`);
  }
  const readAtAfterMark = psql(`
    BEGIN;
    SET LOCAL ROLE authenticated;
    SET LOCAL request.jwt.claim.sub = '${USER_B}';
    UPDATE public.notifications SET read_at = now() WHERE id = '${directNotifWithActorId}' RETURNING read_at IS NOT NULL;
    COMMIT;
  `);
  assert.equal(readAtAfterMark, 't', 'Test D: legitimate mark-as-read update must succeed');

  // Test E: Nested execution security — neither a nested SECURITY INVOKER client trigger
  //         (even though profiles RLS hides OLD.actor_id) nor a nested SECURITY DEFINER trigger
  //         while OLD.actor_id still exists in profiles may nullify notifications.actor_id!
  const nestedInvokerErr = psql(
    `
    BEGIN;
    CREATE TEMP TABLE tmp_nested_inv (x int);
    CREATE FUNCTION pg_temp.try_null_actor_inv() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      UPDATE public.notifications SET actor_id = NULL WHERE id = '${directNotifWithActorId}';
      RETURN NEW;
    END;
    $$;
    CREATE TRIGGER trg_tmp_nested_inv AFTER INSERT ON tmp_nested_inv FOR EACH ROW EXECUTE FUNCTION pg_temp.try_null_actor_inv();
    GRANT INSERT ON tmp_nested_inv TO authenticated;
    SET LOCAL ROLE authenticated;
    SET LOCAL request.jwt.claim.sub = '${USER_B}';
    INSERT INTO tmp_nested_inv VALUES (1);
    ROLLBACK;
    `,
    { expectFail: true }
  );
  assert.match(nestedInvokerErr, /IMMUTABLE_NOTIFICATION_FIELDS/i, 'Test E: nested SECURITY INVOKER client trigger must NOT bypass actor_id immutability');

  const nestedDefinerErr = psql(
    `
    BEGIN;
    CREATE TEMP TABLE tmp_nested_def (x int);
    CREATE FUNCTION pg_temp.try_null_actor_def() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions, pg_temp AS $$
    BEGIN
      UPDATE public.notifications SET actor_id = NULL WHERE id = '${directNotifWithActorId}';
      RETURN NEW;
    END;
    $$;
    CREATE TRIGGER trg_tmp_nested_def AFTER INSERT ON tmp_nested_def FOR EACH ROW EXECUTE FUNCTION pg_temp.try_null_actor_def();
    INSERT INTO tmp_nested_def VALUES (1);
    ROLLBACK;
    `,
    { expectFail: true }
  );
  assert.match(nestedDefinerErr, /IMMUTABLE_NOTIFICATION_FIELDS/i, 'Test E: nested SECURITY DEFINER trigger must NOT nullify actor_id while actor profile still exists');

  // Test F (Original CI Race — Both Execution Orderings Forced Deterministically via pg_locks):
  // Helper polls pg_locks until Tx1 holds the admin_deletion_guard advisory lock before launching Tx2.
  const waitForAdminGuardLock = async (expectedGranted, label) => {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const cnt = Number(
        psql(`
          SELECT count(*)
            FROM pg_locks
           WHERE locktype = 'advisory'
             AND granted = ${expectedGranted ? 'true' : 'false'}
             AND (((classid::bigint & 4294967295) << 32) | (objid::bigint & 4294967295))
                 = hashtextextended('rhyvia:admin_deletion_guard', 0);
        `)
      );
      if (cnt >= 1) return true;
      await new Promise((r) => setTimeout(r, 30));
    }
    throw new Error(`Timed out waiting for admin_deletion_guard advisory lock (granted=${expectedGranted}) in ${label}`);
  };

  // Dedicated fresh target users so sec_ban dedupe_key can never collide with Tests B/D or across orderings.
  const TEST_F_TARGET_1 = '44444444-4444-4444-8444-444444444414';
  const TEST_F_TARGET_2 = '44444444-4444-4444-8444-444444444415';
  const ADMIN_2B = '44444444-4444-4444-8444-444444444413';
  psql(`
    INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
      ('${TEST_F_TARGET_1}', 'testf1@test.local', '{"display_name":"Test F Target 1"}'),
      ('${TEST_F_TARGET_2}', 'testf2@test.local', '{"display_name":"Test F Target 2"}'),
      ('${ADMIN_2B}', 'admin2b@test.local', '{"display_name":"Admin 2B"}');
    UPDATE public.profiles SET role = 'admin', is_banned = false WHERE id = '${ADMIN_2B}';
  `);

  // Ordering 1: set_user_ban(TEST_F_TARGET_1, true) by ADMIN_2 acquires AdvLock FIRST, creates notification
  //             with actor_id = ADMIN_2, holds AdvLock until DELETE FROM auth.users(ADMIN_2) is queued on
  //             AdvLock, then commits. Both MUST succeed with ZERO 40P01 deadlock and ZERO
  //             IMMUTABLE_NOTIFICATION_FIELDS, and the exact 1 ban notification survives with actor_id = NULL!
  const banFirstP = psqlAsync(`
    BEGIN;
    SET LOCAL ROLE authenticated;
    SET LOCAL request.jwt.claim.sub = '${ADMIN_2}';
    SELECT public.set_user_ban('${TEST_F_TARGET_1}'::uuid, true, false);
    SELECT pg_sleep(1.0);
    COMMIT;
  `);
  await waitForAdminGuardLock(true, 'Test F Ordering 1 (Tx1 holds AdvLock)');
  const delSecondP = psqlAsync(`
    BEGIN;
    DELETE FROM auth.users WHERE id = '${ADMIN_2}';
    COMMIT;
  `);
  await waitForAdminGuardLock(false, 'Test F Ordering 1 (Tx2 waiting on AdvLock)');
  const [banFirstRes, delSecondRes] = await Promise.allSettled([banFirstP, delSecondP]);
  assert.equal(banFirstRes.status, 'fulfilled', `Test F Ordering 1: set_user_ban must succeed: ${banFirstRes.status === 'rejected' ? banFirstRes.reason : ''}`);
  assert.equal(delSecondRes.status, 'fulfilled', `Test F Ordering 1: DELETE FROM auth.users(ADMIN_2) must succeed after ban created notification: ${delSecondRes.status === 'rejected' ? delSecondRes.reason : ''}`);
  assert.equal(
    Number(psql(`SELECT count(*) FROM public.profiles WHERE id = '${ADMIN_2}';`)),
    0,
    'Test F Ordering 1: ADMIN_2 must be deleted'
  );
  assert.equal(
    psql(`SELECT is_banned FROM public.profiles WHERE id = '${TEST_F_TARGET_1}';`),
    't',
    'Test F Ordering 1: TEST_F_TARGET_1 ban must have committed'
  );
  const banNotifNullActorCount = Number(
    psql(`SELECT count(*) FROM public.notifications WHERE recipient_id = '${TEST_F_TARGET_1}' AND type = 'account_security' AND actor_id IS NULL;`)
  );
  assert.equal(banNotifNullActorCount, 1, 'Test F Ordering 1: exact 1 ban notification for TEST_F_TARGET_1 must survive with actor_id = NULL');

  // Ordering 2 (True AdvLock Overlap + Post-Commit Sequential):
  //   (a) DELETE FROM auth.users(ADMIN_2B) acquires AdvLock FIRST and holds it while set_user_ban(TEST_F_TARGET_2, true)
  //       by ADMIN_2B blocks on AdvLock. Under READ COMMITTED, is_admin() passed before AdvLock, then after DELETE commits,
  //       enqueue_notification(actor_id = ADMIN_2B) rejects with FK 23503 (notifications_actor_id_fkey) — zero 40P01 deadlock
  //       and TEST_F_TARGET_2 remains unbanned!
  //   (b) Sequential post-commit set_user_ban by deleted ADMIN_2B fails cleanly with FORBIDDEN.
  const delFirstP = psqlAsync(`
    BEGIN;
    DELETE FROM auth.users WHERE id = '${ADMIN_2B}';
    SELECT pg_sleep(1.0);
    COMMIT;
  `);
  await waitForAdminGuardLock(true, 'Test F Ordering 2 (Tx1 holds AdvLock)');
  const banSecondP = psqlAsync(`
    BEGIN;
    SET LOCAL ROLE authenticated;
    SET LOCAL request.jwt.claim.sub = '${ADMIN_2B}';
    SELECT public.set_user_ban('${TEST_F_TARGET_2}'::uuid, true, false);
    COMMIT;
  `);
  await waitForAdminGuardLock(false, 'Test F Ordering 2 (Tx2 waiting on AdvLock)');
  const [delFirstRes, banSecondRes] = await Promise.allSettled([delFirstP, banSecondP]);
  assert.equal(delFirstRes.status, 'fulfilled', `Test F Ordering 2: DELETE FROM auth.users(ADMIN_2B) must succeed: ${delFirstRes.status === 'rejected' ? delFirstRes.reason : ''}`);
  assert.equal(banSecondRes.status, 'rejected', 'Test F Ordering 2: set_user_ban by concurrently deleted ADMIN_2B must be rejected');
  assert.doesNotMatch(String(banSecondRes.reason?.message || banSecondRes.reason), /40P01|deadlock detected/i, 'Test F Ordering 2: MUST NEVER deadlock');
  assert.match(String(banSecondRes.reason?.message || banSecondRes.reason), /FORBIDDEN|notifications_actor_id_fkey|23503/i, 'Test F Ordering 2: concurrent set_user_ban must fail cleanly via FORBIDDEN or actor FK');
  assert.equal(psql(`SELECT is_banned FROM public.profiles WHERE id = '${TEST_F_TARGET_2}';`), 'f', 'Test F Ordering 2: TEST_F_TARGET_2 must remain unbanned');

  const postCommitBanErr = psql(
    `BEGIN; SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub = '${ADMIN_2B}'; SELECT public.set_user_ban('${TEST_F_TARGET_2}'::uuid, true, false); ROLLBACK;`,
    { expectFail: true }
  );
  assert.match(postCommitBanErr, /FORBIDDEN/i, 'Test F Ordering 2 (post-commit): deleted ADMIN_2B must fail with FORBIDDEN');
  psql(`DELETE FROM auth.users WHERE id IN ('${TEST_F_TARGET_1}', '${TEST_F_TARGET_2}');`);

  // Deadlock Regression 2 (Counterexamples 2 & 3): Multi-row DELETE FROM auth.users(TEMP_USER, ADMIN_3)
  // racing concurrently with reserve_account_deletion(ADMIN_3) -> ZERO 40P01!
  const TEMP_USER = '44444444-4444-4444-8444-444444444409';
  psql(`
    INSERT INTO auth.users (id, email, raw_user_meta_data)
    VALUES ('${TEMP_USER}', 'temp@test.local', '{"display_name":"Temp User"}');
  `);
  const [multiDelOutcome, resRaceOutcome] = await Promise.all([
    psqlAsync(`BEGIN; DELETE FROM auth.users WHERE id IN ('${TEMP_USER}', '${ADMIN_3}'); COMMIT;`),
    psqlAsync(`BEGIN; SET LOCAL ROLE service_role; SELECT row_to_json(t) FROM public.reserve_account_deletion('${ADMIN_3}'::uuid, 900) t; COMMIT;`),
  ]);
  assert.ok(multiDelOutcome !== undefined && resRaceOutcome.length > 0, 'Multi-row DELETE and reserve must complete without PostgreSQL deadlock');

  // Test C: Sole remaining active admin (ADMIN_U) referenced by notifications.actor_id CANNOT be deleted
  //         and its notification actor_id remains intact (not nullified)!
  const soleAdminNotifId = psql(`
    BEGIN;
    SET LOCAL ROLE service_role;
    SELECT public.enqueue_notification('${USER_B}'::uuid, '${ADMIN_U}'::uuid, 'account_security', 'Sole Admin Notice', 'Body', '/profile', NULL, NULL, 'sole_admin_actor_test');
    COMMIT;
  `);
  const soleAdminDelWithNotifErr = psql(`DELETE FROM auth.users WHERE id = '${ADMIN_U}';`, { expectFail: true });
  assert.match(soleAdminDelWithNotifErr, /SOLE_ADMIN_BLOCKED/i, 'Test C: sole active admin referenced by notifications must fail with SOLE_ADMIN_BLOCKED');
  assert.equal(
    Number(psql(`SELECT count(*) FROM public.profiles WHERE id = '${ADMIN_U}' AND role = 'admin' AND NOT is_banned;`)),
    1,
    'Test C: sole active admin profile must remain intact'
  );
  assert.equal(
    psql(`SELECT actor_id FROM public.notifications WHERE id = '${soleAdminNotifId}';`),
    ADMIN_U,
    'Test C: sole active admin notification actor_id must remain unchanged'
  );

  // Deadlock Regression 3 (Counterexample B): Hard DELETE FROM public.media_objects(AVATAR_MEDIA)
  // (which cascades ON DELETE SET NULL -> UPDATE profiles.avatar_media_id) racing concurrently with
  // UPDATE public.profiles SET avatar_media_id = AVATAR_MEDIA -> BEFORE DELETE statement trigger
  // on media_objects serializes AdvLock FIRST -> ZERO 40P01!
  const AVATAR_RACE_MEDIA = '99999999-9999-4999-8999-999999999908';
  psql(`
    INSERT INTO public.media_objects (
      id, owner_id, provider, bucket, object_key, purpose, visibility,
      mime_type, expected_byte_size, byte_size, width, height, orientation,
      sha256_checksum, exif_stripped, status, deletion_status, upload_expires_at, finalized_at
    ) VALUES (
      '${AVATAR_RACE_MEDIA}', '${USER_B}', 'cloudflare_r2', 'rhyvia-media-staging',
      'm/av/2026/12/${AVATAR_RACE_MEDIA}/src.webp', 'avatar', 'public',
      'image/webp', 512, 512, 256, 256, 1,
      repeat('d', 64), true, 'ready', 'active', now() + interval '1 hour', now()
    );
  `);
  const [mediaDelRace, avatarAttachRace] = await Promise.allSettled([
    psqlAsync(`BEGIN; DELETE FROM public.media_objects WHERE id = '${AVATAR_RACE_MEDIA}'; SELECT pg_sleep(0.15); COMMIT;`),
    psqlAsync(`BEGIN; SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub = '${USER_B}'; UPDATE public.profiles SET avatar_media_id = '${AVATAR_RACE_MEDIA}' WHERE id = '${USER_B}'; COMMIT;`),
  ]);
  for (const res of [mediaDelRace, avatarAttachRace]) {
    if (res.status === 'rejected') {
      assert.doesNotMatch(String(res.reason?.message || res.reason), /40P01|deadlock detected/i, 'Counterexample B media_objects DELETE vs profiles UPDATE race MUST NEVER deadlock');
    }
  }
  assert.equal(mediaDelRace.status, 'fulfilled', 'DELETE FROM public.media_objects must complete cleanly without deadlock');

  const remainingReservations = psql(`SELECT count(*) FROM public.account_deletion_reservations WHERE user_id IN ('${ADMIN_2}', '${ADMIN_3}', '${TEMP_USER}');`);
  assert.equal(Number(remainingReservations), 0, 'Deleting auth.users must cascade-remove account_deletion_reservations');

  // 8) Paired down-migration (idempotent on double-run) + forward re-apply test for 202612080001
  const down20261208 = fs.readFileSync(path.join(ROOT, 'supabase/rollbacks/20261208_gate_e_atomic_admin_delete_reservation_down.sql'), 'utf8');
  psql(down20261208);
  psql(down20261208); // second execution must also succeed idempotently
  const tableAfterDown = psql(`SELECT count(*) FROM pg_tables WHERE schemaname = 'public' AND tablename = 'account_deletion_reservations';`);
  assert.equal(Number(tableAfterDown), 0, 'Paired 20261208 down-migration must drop account_deletion_reservations');
  const notifGuardDefDown = psql(`SELECT pg_get_functiondef('public.guard_notification_update()'::regprocedure);`);
  assert.equal(notifGuardDefDown.includes('v_is_actor_fk_cascade'), false, 'Paired 20261208 down-migration must restore prior strict guard_notification_update()');
  psql(fs.readFileSync(path.join(ROOT, 'supabase/migrations/202612080001_gate_e_atomic_admin_delete_reservation.sql'), 'utf8'));
  const tableAfterReapply = psql(`SELECT count(*) FROM pg_tables WHERE schemaname = 'public' AND tablename = 'account_deletion_reservations' AND rowsecurity = true;`);
  assert.equal(Number(tableAfterReapply), 1, 'Forward re-apply of 202612080001 must restore account_deletion_reservations with RLS enabled');
  const notifGuardDefUp = psql(`SELECT pg_get_functiondef('public.guard_notification_update()'::regprocedure);`);
  assert.equal(notifGuardDefUp.includes('v_is_actor_fk_cascade'), true, 'Forward re-apply of 202612080001 must restore actor FK cascade handling in guard_notification_update()');
  console.log('[pg-security] PASS: Fix A real PostgreSQL concurrency, promotion/unban guard, direct-delete guard, execution-token fencing, deadlock freedom, recovery floor, ON DELETE CASCADE, and idempotent rollback verified.');

  // -------------------------------------------------------------------------
  // 4e. Gate E2.3.5 NEW-H2 + Gate E2.4.2 M0-DR-B1 & M0-SEC-L1:
  //     Disposable Supabase-compatible pg_dump -> pg_restore onto target WITH
  //     pre-existing ALTER DEFAULT PRIVILEGES + simulated platform public.rls_auto_enable()
  //     + post_restore_reapply_acls.sql
  // -------------------------------------------------------------------------
  console.log('[pg-security] Testing Gate E2.3.5 NEW-H2 + E2.4.2 M0-DR-B1/M0-SEC-L1 backup/restore ACL preservation on Supabase-default-privileges target...');
  psql(`
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'supabase_admin') THEN CREATE ROLE supabase_admin NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'supabase_auth_admin') THEN CREATE ROLE supabase_auth_admin NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'supabase_storage_admin') THEN CREATE ROLE supabase_storage_admin NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'dashboard_user') THEN CREATE ROLE dashboard_user NOLOGIN; END IF;
    END $$;
  `);
  const sbSchemaShim = `
    CREATE SCHEMA IF NOT EXISTS extensions;
    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE SCHEMA IF NOT EXISTS storage;
    CREATE EXTENSION IF NOT EXISTS postgis SCHEMA extensions;
    CREATE EXTENSION IF NOT EXISTS pg_trgm SCHEMA extensions;
    CREATE EXTENSION IF NOT EXISTS pgcrypto SCHEMA extensions;
    GRANT USAGE ON SCHEMA public, extensions, auth, storage TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
      GRANT ALL ON TABLES TO postgres, anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
      GRANT ALL ON SEQUENCES TO postgres, anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
      GRANT EXECUTE ON FUNCTIONS TO postgres, anon, authenticated, service_role;
    -- Exact Supabase PG17 platform-managed event-trigger function observed on dfngybicrsbgbdwcefin (M0-DR-B1)
    CREATE FUNCTION public.rls_auto_enable()
    RETURNS event_trigger
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
    BEGIN
      -- Platform no-op stub for disposable restore verification
      RETURN;
    END;
    $$;
    CREATE TABLE auth.users (
      id uuid PRIMARY KEY,
      email text,
      raw_user_meta_data jsonb DEFAULT '{}'::jsonb,
      created_at timestamptz DEFAULT now()
    );
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
      SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
    $$;
    CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
      SELECT NULLIF(current_setting('request.jwt.claim.role', true), '');
    $$;
    GRANT EXECUTE ON FUNCTION auth.uid() TO anon, authenticated, service_role;
    GRANT EXECUTE ON FUNCTION auth.role() TO anon, authenticated, service_role;
    CREATE TABLE storage.buckets (
      id text PRIMARY KEY,
      name text NOT NULL,
      public boolean DEFAULT false,
      file_size_limit bigint,
      allowed_mime_types text[]
    );
    CREATE TABLE storage.objects (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      bucket_id text REFERENCES storage.buckets(id),
      name text NOT NULL,
      owner uuid
    );
    ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
    CREATE FUNCTION storage.foldername(name text) RETURNS text[] LANGUAGE sql IMMUTABLE AS $$
      SELECT string_to_array(name, '/');
    $$;
    GRANT EXECUTE ON FUNCTION storage.foldername(text) TO anon, authenticated, service_role;
  `;
  psql('CREATE DATABASE source_sb;');
  psql(sbSchemaShim, { db: 'source_sb' });
  for (const file of migFiles) {
    psql(fs.readFileSync(path.join(migDir, file), 'utf8'), { db: 'source_sb' });
  }
  psql(fs.readFileSync(path.join(ROOT, 'supabase/seed.sql'), 'utf8'), { db: 'source_sb' });

  // Pre-restore sanity on source_sb: verify intended live security posture before dump
  const preRestoreTablePrivs = JSON.parse(
    psql(
      `
      SELECT json_build_object(
        'anon_pr_sel', has_table_privilege('anon', 'public.problem_reports', 'SELECT'),
        'anon_vr_sel', has_table_privilege('anon', 'public.venue_revisions', 'SELECT'),
        'anon_vr_ins', has_table_privilege('anon', 'public.venue_revisions', 'INSERT'),
        'anon_vr_upd', has_table_privilege('anon', 'public.venue_revisions', 'UPDATE'),
        'anon_vr_del', has_table_privilege('anon', 'public.venue_revisions', 'DELETE'),
        'auth_vr_sel', has_table_privilege('authenticated', 'public.venue_revisions', 'SELECT'),
        'auth_vr_ins', has_table_privilege('authenticated', 'public.venue_revisions', 'INSERT'),
        'auth_vr_upd', has_table_privilege('authenticated', 'public.venue_revisions', 'UPDATE'),
        'auth_vr_del', has_table_privilege('authenticated', 'public.venue_revisions', 'DELETE'),
        'anon_ob_sel', has_table_privilege('anon', 'public.media_deletion_outbox', 'SELECT'),
        'anon_ob_ins', has_table_privilege('anon', 'public.media_deletion_outbox', 'INSERT'),
        'anon_ob_upd', has_table_privilege('anon', 'public.media_deletion_outbox', 'UPDATE'),
        'anon_ob_del', has_table_privilege('anon', 'public.media_deletion_outbox', 'DELETE'),
        'anon_ob_trn', has_table_privilege('anon', 'public.media_deletion_outbox', 'TRUNCATE'),
        'anon_ob_ref', has_table_privilege('anon', 'public.media_deletion_outbox', 'REFERENCES'),
        'anon_ob_trg', has_table_privilege('anon', 'public.media_deletion_outbox', 'TRIGGER'),
        'auth_ob_sel', has_table_privilege('authenticated', 'public.media_deletion_outbox', 'SELECT'),
        'auth_ob_ins', has_table_privilege('authenticated', 'public.media_deletion_outbox', 'INSERT'),
        'auth_ob_upd', has_table_privilege('authenticated', 'public.media_deletion_outbox', 'UPDATE'),
        'auth_ob_del', has_table_privilege('authenticated', 'public.media_deletion_outbox', 'DELETE'),
        'auth_ob_trn', has_table_privilege('authenticated', 'public.media_deletion_outbox', 'TRUNCATE'),
        'auth_ob_ref', has_table_privilege('authenticated', 'public.media_deletion_outbox', 'REFERENCES'),
        'auth_ob_trg', has_table_privilege('authenticated', 'public.media_deletion_outbox', 'TRIGGER'),
        'anon_mo_sel', has_table_privilege('anon', 'public.media_objects', 'SELECT'),
        'anon_mo_ins', has_table_privilege('anon', 'public.media_objects', 'INSERT'),
        'anon_mo_upd', has_table_privilege('anon', 'public.media_objects', 'UPDATE'),
        'anon_mo_del', has_table_privilege('anon', 'public.media_objects', 'DELETE'),
        'anon_mo_trn', has_table_privilege('anon', 'public.media_objects', 'TRUNCATE'),
        'anon_mo_ref', has_table_privilege('anon', 'public.media_objects', 'REFERENCES'),
        'anon_mo_trg', has_table_privilege('anon', 'public.media_objects', 'TRIGGER'),
        'auth_mo_sel', has_table_privilege('authenticated', 'public.media_objects', 'SELECT'),
        'auth_mo_ins', has_table_privilege('authenticated', 'public.media_objects', 'INSERT'),
        'auth_mo_upd', has_table_privilege('authenticated', 'public.media_objects', 'UPDATE'),
        'auth_mo_del', has_table_privilege('authenticated', 'public.media_objects', 'DELETE'),
        'auth_mo_trn', has_table_privilege('authenticated', 'public.media_objects', 'TRUNCATE'),
        'auth_mo_ref', has_table_privilege('authenticated', 'public.media_objects', 'REFERENCES'),
        'auth_mo_trg', has_table_privilege('authenticated', 'public.media_objects', 'TRIGGER'),
        'anon_adr_sel', has_table_privilege('anon', 'public.account_deletion_reservations', 'SELECT'),
        'anon_adr_ins', has_table_privilege('anon', 'public.account_deletion_reservations', 'INSERT'),
        'auth_adr_sel', has_table_privilege('authenticated', 'public.account_deletion_reservations', 'SELECT'),
        'auth_adr_ins', has_table_privilege('authenticated', 'public.account_deletion_reservations', 'INSERT')
      );
      `,
      { db: 'source_sb' }
    )
  );
  assert.deepEqual(
    preRestoreTablePrivs,
    {
      anon_pr_sel: false,
      anon_vr_sel: false,
      anon_vr_ins: false,
      anon_vr_upd: false,
      anon_vr_del: false,
      auth_vr_sel: true,
      auth_vr_ins: false,
      auth_vr_upd: false,
      auth_vr_del: false,
      anon_ob_sel: false,
      anon_ob_ins: false,
      anon_ob_upd: false,
      anon_ob_del: false,
      anon_ob_trn: false,
      anon_ob_ref: false,
      anon_ob_trg: false,
      auth_ob_sel: false,
      auth_ob_ins: false,
      auth_ob_upd: false,
      auth_ob_del: false,
      auth_ob_trn: false,
      auth_ob_ref: false,
      auth_ob_trg: false,
      anon_mo_sel: false,
      anon_mo_ins: false,
      anon_mo_upd: false,
      anon_mo_del: false,
      anon_mo_trn: false,
      anon_mo_ref: false,
      anon_mo_trg: false,
      auth_mo_sel: true,
      auth_mo_ins: false,
      auth_mo_upd: false,
      auth_mo_del: false,
      auth_mo_trn: false,
      auth_mo_ref: false,
      auth_mo_trg: false,
      anon_adr_sel: false,
      anon_adr_ins: false,
      auth_adr_sel: false,
      auth_adr_ins: false,
    },
    'M0-SEC-L1 pre-restore sanity: source_sb table privileges must match live posture'
  );

  docker([
    'exec',
    CONTAINER,
    'pg_dump',
    '--format=custom',
    '--compress=6',
    '--no-owner',
    '--schema=public',
    '--schema=auth',
    '--schema=storage',
    '--file=/tmp/rhyvia_e235_verify.dump',
    '-U',
    'postgres',
    'source_sb',
  ]);

  // Target DB has pre-existing public schema + Supabase ALTER DEFAULT PRIVILEGES + extensions
  psql('CREATE DATABASE restore_verify;');
  psql(
    `
    CREATE SCHEMA IF NOT EXISTS extensions;
    CREATE EXTENSION IF NOT EXISTS postgis SCHEMA extensions;
    CREATE EXTENSION IF NOT EXISTS pg_trgm SCHEMA extensions;
    CREATE EXTENSION IF NOT EXISTS pgcrypto SCHEMA extensions;
    GRANT USAGE ON SCHEMA public, extensions TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
      GRANT ALL ON TABLES TO postgres, anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
      GRANT ALL ON SEQUENCES TO postgres, anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
      GRANT EXECUTE ON FUNCTIONS TO postgres, anon, authenticated, service_role;
    `,
    { db: 'restore_verify' }
  );

  // Filter out `SCHEMA - public` from TOC list so pre-existing `public` + its ALTER DEFAULT PRIVILEGES
  // remain intact while `pg_restore --no-owner --exit-on-error` succeeds with exit code 0!
  docker([
    'exec',
    CONTAINER,
    'sh',
    '-c',
    "pg_restore -l /tmp/rhyvia_e235_verify.dump | grep -vE '^[0-9]+; [0-9]+ [0-9]+ SCHEMA - public ' > /tmp/rhyvia_restore.list && pg_restore --no-owner --exit-on-error -L /tmp/rhyvia_restore.list --dbname=restore_verify -U postgres /tmp/rhyvia_e235_verify.dump",
  ]);

  // Prove the real Supabase ALTER DEFAULT PRIVILEGES hazard occurred BEFORE post-restore re-hardening
  const preHardeningAnonReports = psql(
    `SELECT has_table_privilege('anon', 'public.problem_reports', 'SELECT');`,
    { db: 'restore_verify' }
  );
  const preHardeningAuthVrIns = psql(
    `SELECT has_table_privilege('authenticated', 'public.venue_revisions', 'INSERT');`,
    { db: 'restore_verify' }
  );
  assert.equal(
    preHardeningAnonReports,
    't',
    'NEW-H2 sanity: target ALTER DEFAULT PRIVILEGES must have been active during pg_restore'
  );
  assert.equal(
    preHardeningAuthVrIns,
    't',
    'M0-SEC-L1 sanity: pg_restore onto Supabase ALTER DEFAULT PRIVILEGES must have re-granted venue_revisions INSERT'
  );

  const postRestoreSql = fs.readFileSync(path.join(ROOT, 'supabase/ops/post_restore_reapply_acls.sql'), 'utf8');

  // M0-DR-B1 negative test 1: unexpected event_trigger SECURITY DEFINER must NOT be broadly excluded
  // and must roll back atomically (zero partial ACL repair).
  psql(
    `
    CREATE FUNCTION public.rogue_event_trigger()
    RETURNS event_trigger
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$ BEGIN RETURN; END; $$;
    `,
    { db: 'restore_verify' }
  );
  const rogueEventErr = psql(postRestoreSql, { db: 'restore_verify', expectFail: true });
  assert.match(
    rogueEventErr,
    /UNCLASSIFIED_SECURITY_DEFINER/,
    'M0-DR-B1: unexpected event_trigger SECURITY DEFINER must fail closed'
  );
  assert.equal(
    psql(`SELECT has_table_privilege('anon', 'public.problem_reports', 'SELECT');`, { db: 'restore_verify' }),
    't',
    'M0-DR-B1 atomicity: failed run must roll back without partially mutating table ACLs'
  );
  psql(`DROP FUNCTION public.rogue_event_trigger();`, { db: 'restore_verify' });

  // M0-DR-B1 negative test 2: spoofed rls_auto_enable overload with args / non-event_trigger return type fails closed
  psql(
    `
    CREATE FUNCTION public.rls_auto_enable(p_arg text)
    RETURNS void
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$ BEGIN RETURN; END; $$;
    `,
    { db: 'restore_verify' }
  );
  const spoofedErr = psql(postRestoreSql, { db: 'restore_verify', expectFail: true });
  assert.match(
    spoofedErr,
    /UNCLASSIFIED_SECURITY_DEFINER/,
    'M0-DR-B1: spoofed rls_auto_enable overload must fail closed'
  );
  psql(`DROP FUNCTION public.rls_auto_enable(text);`, { db: 'restore_verify' });

  // M0-SEC-L1 repair test: temporarily strip search_path on a RHYVIA definer and confirm script re-pins pg_temp last
  psql(`ALTER FUNCTION public.get_public_profiles(uuid[]) RESET search_path;`, { db: 'restore_verify' });

  // Apply mandatory post-restore ACL re-hardening script WITH live public.rls_auto_enable() present!
  psql(postRestoreSql, { db: 'restore_verify' });

  const postRestoreTablePrivs = JSON.parse(
    psql(
      `
      SELECT json_build_object(
        'anon_pr_sel', has_table_privilege('anon', 'public.problem_reports', 'SELECT'),
        'anon_vr_sel', has_table_privilege('anon', 'public.venue_revisions', 'SELECT'),
        'anon_vr_ins', has_table_privilege('anon', 'public.venue_revisions', 'INSERT'),
        'anon_vr_upd', has_table_privilege('anon', 'public.venue_revisions', 'UPDATE'),
        'anon_vr_del', has_table_privilege('anon', 'public.venue_revisions', 'DELETE'),
        'auth_vr_sel', has_table_privilege('authenticated', 'public.venue_revisions', 'SELECT'),
        'auth_vr_ins', has_table_privilege('authenticated', 'public.venue_revisions', 'INSERT'),
        'auth_vr_upd', has_table_privilege('authenticated', 'public.venue_revisions', 'UPDATE'),
        'auth_vr_del', has_table_privilege('authenticated', 'public.venue_revisions', 'DELETE'),
        'anon_ob_sel', has_table_privilege('anon', 'public.media_deletion_outbox', 'SELECT'),
        'anon_ob_ins', has_table_privilege('anon', 'public.media_deletion_outbox', 'INSERT'),
        'anon_ob_upd', has_table_privilege('anon', 'public.media_deletion_outbox', 'UPDATE'),
        'anon_ob_del', has_table_privilege('anon', 'public.media_deletion_outbox', 'DELETE'),
        'anon_ob_trn', has_table_privilege('anon', 'public.media_deletion_outbox', 'TRUNCATE'),
        'anon_ob_ref', has_table_privilege('anon', 'public.media_deletion_outbox', 'REFERENCES'),
        'anon_ob_trg', has_table_privilege('anon', 'public.media_deletion_outbox', 'TRIGGER'),
        'auth_ob_sel', has_table_privilege('authenticated', 'public.media_deletion_outbox', 'SELECT'),
        'auth_ob_ins', has_table_privilege('authenticated', 'public.media_deletion_outbox', 'INSERT'),
        'auth_ob_upd', has_table_privilege('authenticated', 'public.media_deletion_outbox', 'UPDATE'),
        'auth_ob_del', has_table_privilege('authenticated', 'public.media_deletion_outbox', 'DELETE'),
        'auth_ob_trn', has_table_privilege('authenticated', 'public.media_deletion_outbox', 'TRUNCATE'),
        'auth_ob_ref', has_table_privilege('authenticated', 'public.media_deletion_outbox', 'REFERENCES'),
        'auth_ob_trg', has_table_privilege('authenticated', 'public.media_deletion_outbox', 'TRIGGER'),
        'anon_mo_sel', has_table_privilege('anon', 'public.media_objects', 'SELECT'),
        'anon_mo_ins', has_table_privilege('anon', 'public.media_objects', 'INSERT'),
        'anon_mo_upd', has_table_privilege('anon', 'public.media_objects', 'UPDATE'),
        'anon_mo_del', has_table_privilege('anon', 'public.media_objects', 'DELETE'),
        'anon_mo_trn', has_table_privilege('anon', 'public.media_objects', 'TRUNCATE'),
        'anon_mo_ref', has_table_privilege('anon', 'public.media_objects', 'REFERENCES'),
        'anon_mo_trg', has_table_privilege('anon', 'public.media_objects', 'TRIGGER'),
        'auth_mo_sel', has_table_privilege('authenticated', 'public.media_objects', 'SELECT'),
        'auth_mo_ins', has_table_privilege('authenticated', 'public.media_objects', 'INSERT'),
        'auth_mo_upd', has_table_privilege('authenticated', 'public.media_objects', 'UPDATE'),
        'auth_mo_del', has_table_privilege('authenticated', 'public.media_objects', 'DELETE'),
        'auth_mo_trn', has_table_privilege('authenticated', 'public.media_objects', 'TRUNCATE'),
        'auth_mo_ref', has_table_privilege('authenticated', 'public.media_objects', 'REFERENCES'),
        'auth_mo_trg', has_table_privilege('authenticated', 'public.media_objects', 'TRIGGER'),
        'anon_adr_sel', has_table_privilege('anon', 'public.account_deletion_reservations', 'SELECT'),
        'anon_adr_ins', has_table_privilege('anon', 'public.account_deletion_reservations', 'INSERT'),
        'auth_adr_sel', has_table_privilege('authenticated', 'public.account_deletion_reservations', 'SELECT'),
        'auth_adr_ins', has_table_privilege('authenticated', 'public.account_deletion_reservations', 'INSERT')
      );
      `,
      { db: 'restore_verify' }
    )
  );
  assert.deepEqual(
    postRestoreTablePrivs,
    preRestoreTablePrivs,
    'M0-SEC-L1: restored table privileges must match pre-restore live security posture (zero anon/auth writes on venue_revisions)'
  );

  const restoredDefiners = JSON.parse(
    psql(
      `
      SELECT json_agg(json_build_object(
        'name', p.proname,
        'rettype', pg_catalog.format_type(p.prorettype, NULL),
        'config', p.proconfig,
        'pub', has_function_privilege('public', p.oid, 'EXECUTE'),
        'anon', has_function_privilege('anon', p.oid, 'EXECUTE'),
        'auth', has_function_privilege('authenticated', p.oid, 'EXECUTE'),
        'svc', has_function_privilege('service_role', p.oid, 'EXECUTE')
      ) ORDER BY p.proname)
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.prosecdef = true;
      `,
      { db: 'restore_verify' }
    )
  );
  const restoredPlatformAuto = restoredDefiners.find((fn) => fn.name === 'rls_auto_enable');
  assert.ok(restoredPlatformAuto, 'M0-DR-B1: platform public.rls_auto_enable() must remain present after restore');
  assert.equal(restoredPlatformAuto.rettype, 'event_trigger', 'M0-DR-B1: rls_auto_enable() return type preserved');
  assert.equal(restoredPlatformAuto.pub, true, 'M0-DR-B1: platform rls_auto_enable() privileges must NOT be revoked');
  assert.ok(
    Array.isArray(restoredPlatformAuto.config) && restoredPlatformAuto.config.includes('search_path=pg_catalog'),
    'M0-DR-B1: platform rls_auto_enable() search_path=pg_catalog must remain untouched'
  );

  const restoredRhyviaDefiners = restoredDefiners.filter((fn) => fn.name !== 'rls_auto_enable');
  assert.equal(
    restoredRhyviaDefiners.length,
    expectedClassified.size,
    `NEW-H2: expected ${expectedClassified.size} restored RHYVIA SECURITY DEFINER RPCs`
  );
  for (const fn of restoredRhyviaDefiners) {
    assert.equal(fn.pub, false, `NEW-H2: restored ${fn.name} leaked PUBLIC EXECUTE`);
    assert.equal(fn.svc, true, `NEW-H2: restored ${fn.name} missing service_role EXECUTE`);
    assert.ok(
      Array.isArray(fn.config) && fn.config.includes('search_path=public, extensions, pg_temp'),
      `M0-SEC-L1: restored ${fn.name} must pin search_path=public, extensions, pg_temp (got ${JSON.stringify(fn.config)})`
    );
    if (serviceOnly.has(fn.name)) {
      assert.equal(fn.anon, false, `NEW-H2: restored service-only ${fn.name} leaked anon EXECUTE`);
      assert.equal(fn.auth, false, `NEW-H2: restored service-only ${fn.name} leaked authenticated EXECUTE`);
    } else if (authOrModOnly.has(fn.name)) {
      assert.equal(fn.anon, false, `NEW-H2: restored auth/mod ${fn.name} leaked anon EXECUTE`);
      assert.equal(fn.auth, true, `NEW-H2: restored auth/mod ${fn.name} missing authenticated EXECUTE`);
    } else if (publicDefiner.has(fn.name)) {
      assert.equal(fn.anon, true, `NEW-H2: restored public helper ${fn.name} missing anon EXECUTE`);
      assert.equal(fn.auth, true, `NEW-H2: restored public helper ${fn.name} missing authenticated EXECUTE`);
    }
  }
  const restoredRlsOffAfterDump = psql(
    `SELECT count(*) FROM pg_tables WHERE schemaname = 'public' AND tablename NOT IN ('spatial_ref_sys') AND rowsecurity = false;`,
    { db: 'restore_verify' }
  );
  assert.equal(Number(restoredRlsOffAfterDump), 0, 'NEW-H2: all restored tables must retain RLS enabled');
  psql('DROP DATABASE restore_verify; DROP DATABASE source_sb;');
  console.log(`[pg-security] PASS: Gate E2.3.5 NEW-H2 + E2.4.2 M0-DR-B1/M0-SEC-L1 disposable Supabase-default-privileges pg_dump/pg_restore + post_restore_reapply_acls.sql verified (${expectedClassified.size}/${expectedClassified.size} RHYVIA definers + untouched rls_auto_enable + table write revocations + all-table RLS).`);

  // Verify F-DB03: full rollback.sql executes cleanly without FK dependency error,
  // and re-applying all migrations + seed restores full schema & RLS cleanly.
  console.log('[pg-security] Testing full supabase/rollback.sql + forward restore...');
  psql(fs.readFileSync(path.join(ROOT, 'supabase/rollback.sql'), 'utf8'));
  const remainingTables = psql(`SELECT count(*) FROM pg_tables WHERE schemaname = 'public' AND tablename NOT IN ('spatial_ref_sys');`);
  assert.equal(Number(remainingTables), 0, `Expected 0 RHYVIA public tables after rollback.sql, got ${remainingTables}`);

  for (const file of migFiles) {
    psql(fs.readFileSync(path.join(migDir, file), 'utf8'));
  }
  psql(fs.readFileSync(path.join(ROOT, 'supabase/seed.sql'), 'utf8'));
  const restoredRlsOff = psql(`SELECT count(*) FROM pg_tables WHERE schemaname = 'public' AND tablename NOT IN ('spatial_ref_sys') AND rowsecurity = false;`);
  assert.equal(Number(restoredRlsOff), 0, 'Every restored RHYVIA public table must have RLS enabled');

  console.log('[pg-security] PASS: Gate E1 security hardening, account-delete guard, and full rollback/restore verified.');
  console.log('[pg-security] PASS: Positive workflows verified (anon, authenticated, triggers, mod, admin, service_role).');
  console.log('[pg-security] ALL POSTGRESQL PRIVILEGE & AUTHORIZATION TESTS PASSED!');
} finally {
  try {
    docker(['rm', '-f', CONTAINER]);
  } catch {
    // already stopped
  }
}
