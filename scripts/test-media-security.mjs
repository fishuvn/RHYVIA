#!/usr/bin/env node
/**
 * Disposable PostGIS + PostgREST Media Deletion Authorization, Lifecycle &
 * Concurrency Regression Suite (Gate E / 202612040003).
 *
 * Uses Node 22 built-ins only (zero npm dependencies).
 * Spins up an ephemeral PostGIS container (`PG_TEST_IMAGE`, default
 * `postgis/postgis:16-3.4-alpine`) and a real `postgrest/postgrest:v12.2.3`
 * server on a private Docker bridge network, and verifies:
 *   1. Live-data migration Up -> Down -> Reapply preservation + non-tautological
 *      security-preserving rollback checks (verified INSIDE transaction before rollback).
 *   2. Direct PostgREST HTTP requests across all 8 roles (anon, userA, userB, mod,
 *      admin, bannedUser, bannedMod, serviceRole):
 *        - Cross-user attach rejection + non-existent UUID anti-oracle (403, not 500)
 *        - Cross-user clear/replace/delete & unreferenced same-purpose poisoned-row defense
 *        - Moderator/admin boundaries + orphaned deleted-user venue_photo takedown
 *        - Wrong-purpose, visibility mismatch, & entity-binding rejection
 *        - Non-ready / deleted / queued media rejection
 *        - Multi-reference preservation (venue_photos, problem_reports, venue cascade)
 *        - Legitimate owner, mod, admin, banned, supabase_auth_admin cascade, & outbox drain
 *        - Complete table & RPC ACL rejection matrix across all 7 non-service roles
 *   3. Real concurrent PostgreSQL interleavings under authenticated RLS via
 *      parallel `psql` sessions with deterministic `pg_stat_activity` lock-wait
 *      verification, including concurrent trigger-vs-outbox-lock non-blocking check.
 *
 * Usage:
 *   node scripts/test-media-security.mjs
 *   PG_TEST_IMAGE=postgis/postgis:17-3.5-alpine node scripts/test-media-security.mjs
 */

import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const PG_IMAGE = process.env.PG_TEST_IMAGE || 'postgis/postgis:16-3.4-alpine';
const PGRST_IMAGE = process.env.PGRST_TEST_IMAGE || 'postgrest/postgrest:v12.2.3';
const SUFFIX = `${Date.now()}-${Math.floor(Math.random() * 10000)}`;
const NET = `rhyvia-media-sec-net-${SUFFIX}`;
const PG_CONTAINER = `rhyvia-media-sec-db-${SUFFIX}`;
const PGRST_CONTAINER = `rhyvia-media-sec-api-${SUFFIX}`;
const JWT_SECRET = 'rhyvia-disposable-media-security-test-secret-32c!!';
let HOST_PORT = 0;

const TARGET_MIGRATION = '202612040003_gate_e_media_deletion_auth_hardening.sql';
const TARGET_ROLLBACK = 'supabase/rollbacks/20261204_gate_e_media_deletion_auth_hardening_down.sql';

function docker(args, input) {
  return execFileSync('docker', args, {
    input,
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

function psql(sql, { expectFail = false, user = 'postgres' } = {}) {
  try {
    const out = docker(
      ['exec', '-i', PG_CONTAINER, 'psql', '-q', '-v', 'ON_ERROR_STOP=1', '-U', user, '-d', 'postgres', '-t', '-A'],
      sql
    ).trim();
    if (expectFail) {
      throw new Error(`Expected SQL failure, but succeeded with output: ${out}`);
    }
    return out;
  } catch (err) {
    if (expectFail) {
      return `${err.stderr ?? ''}\n${err.stdout ?? ''}\n${err.message ?? ''}`;
    }
    throw new Error(`psql failed: ${err.stderr ?? err.message}`);
  }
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
    ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    ...(options.prefer ? { Prefer: options.prefer } : {}),
    ...(jwt ? { Authorization: `Bearer ${jwt}` } : {}),
  };
  const res = await fetch(`http://127.0.0.1:${HOST_PORT}${endpoint}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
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

function createInteractivePsqlSession(appName) {
  const child = spawn(
    'docker',
    [
      'exec',
      '-i',
      PG_CONTAINER,
      'psql',
      '-q',
      '-U',
      'postgres',
      '-d',
      `dbname=postgres application_name=${appName}`,
      '-t',
      '-A',
    ],
    { stdio: ['pipe', 'pipe', 'pipe'] }
  );

  let stdoutBuf = '';
  let stderrBuf = '';
  let closed = false;
  const waiters = [];

  child.once('close', () => {
    closed = true;
  });

  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    stdoutBuf += chunk;
    for (let i = waiters.length - 1; i >= 0; i -= 1) {
      if (stdoutBuf.includes(waiters[i].marker)) {
        const w = waiters.splice(i, 1)[0];
        clearTimeout(w.timer);
        w.resolve({ stdout: stdoutBuf, stderr: stderrBuf });
      }
    }
  });
  child.stderr.on('data', (chunk) => {
    stderrBuf += chunk;
  });

  function send(sql) {
    child.stdin.write(`${sql}\n`);
  }

  function waitForMarker(marker, timeoutMs = 10000) {
    if (stdoutBuf.includes(marker)) {
      return Promise.resolve({ stdout: stdoutBuf, stderr: stderrBuf });
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Timeout waiting for marker "${marker}" on ${appName}. stdout=${stdoutBuf} stderr=${stderrBuf}`));
      }, timeoutMs);
      waiters.push({ marker, resolve, timer });
    });
  }

  function close() {
    if (closed || child.exitCode !== null) {
      return Promise.resolve({ stdout: stdoutBuf, stderr: stderrBuf });
    }
    return new Promise((resolve) => {
      const killTimer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
        resolve({ stdout: stdoutBuf, stderr: stderrBuf });
      }, 3000);
      child.once('close', () => {
        clearTimeout(killTimer);
        resolve({ stdout: stdoutBuf, stderr: stderrBuf });
      });
      try {
        child.stdin.end('\\q\n');
      } catch {
        clearTimeout(killTimer);
        child.kill('SIGKILL');
        resolve({ stdout: stdoutBuf, stderr: stderrBuf });
      }
    });
  }

  return { send, waitForMarker, close, getOutput: () => ({ stdout: stdoutBuf, stderr: stderrBuf }) };
}

async function waitForLockWait(appName, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const state = psql(`
      SELECT COALESCE(wait_event_type, '') || ':' || COALESCE(wait_event, '')
      FROM pg_stat_activity
      WHERE application_name = '${appName}'
        AND state = 'active'
      LIMIT 1;
    `);
    if (state.startsWith('Lock:')) {
      return state;
    }
    await new Promise((r) => setTimeout(r, 80));
  }
  const debug = psql(`
    SELECT application_name, state, wait_event_type, wait_event, left(query, 80)
    FROM pg_stat_activity
    WHERE application_name = '${appName}';
  `);
  throw new Error(`Expected ${appName} to block on a PostgreSQL Lock, observed: ${debug || '<none>'}`);
}

function insertMedia({
  id,
  ownerId,
  purpose,
  visibility = purpose === 'report_media' ? 'private' : 'public',
  bucket = purpose === 'report_media' ? 'rhyvia-media-private-staging' : 'rhyvia-media-staging',
  status = 'ready',
  deletionStatus = 'active',
  entityType = null,
  entityId = null,
}) {
  const keyPrefix = purpose === 'avatar' ? 'av' : purpose === 'venue_photo' ? 'vp' : 'rm';
  const readyMeta =
    status === 'ready'
      ? `1024, 640, 480, true, now()`
      : `NULL, NULL, NULL, false, NULL`;
  const entityTypeSql = entityType ? `'${entityType}'` : 'NULL';
  const entityIdSql = entityId ? `'${entityId}'` : 'NULL';
  const ownerSql = ownerId ? `'${ownerId}'` : 'NULL';
  psql(`
    INSERT INTO public.media_objects (
      id, owner_id, provider, bucket, object_key, purpose, visibility, mime_type,
      expected_byte_size, byte_size, width, height, exif_stripped, finalized_at,
      status, deletion_status, entity_type, entity_id, upload_expires_at
    ) VALUES (
      '${id}', ${ownerSql}, 'cloudflare_r2', '${bucket}',
      'm/${keyPrefix}/2026/12/${id}/src.jpg', '${purpose}', '${visibility}', 'image/jpeg',
      1024, ${readyMeta},
      '${status}', '${deletionStatus}', ${entityTypeSql}, ${entityIdSql}, now() + interval '10 minutes'
    );
  `);
}

function getMediaState(id) {
  return JSON.parse(
    psql(`
      SELECT json_build_object(
        'status', status,
        'deletion_status', deletion_status,
        'outbox_count', (SELECT count(*) FROM public.media_deletion_outbox WHERE media_object_id = '${id}'),
        'outbox_reasons', COALESCE((SELECT json_agg(reason ORDER BY created_at) FROM public.media_deletion_outbox WHERE media_object_id = '${id}'), '[]'::json)
      )
      FROM public.media_objects
      WHERE id = '${id}';
    `)
  );
}

try {
  console.log(`[media-security] Creating isolated Docker network ${NET}...`);
  docker(['network', 'create', NET]);

  console.log(`[media-security] Starting ephemeral Postgres (${PG_IMAGE}) as ${PG_CONTAINER}...`);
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
    PG_IMAGE,
  ]);

  // Wait for final post-initdb PostgreSQL readiness (avoids temporary initdb restart race)
  let pgReady = false;
  for (let i = 0; i < 80; i += 1) {
    try {
      const logs = docker(['logs', PG_CONTAINER]);
      if (logs.includes('PostgreSQL init process complete')) {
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

  const pgVersion = psql('SELECT version();');
  console.log(`[media-security] PostgreSQL version: ${pgVersion}`);
  console.log(`[media-security] PostgREST image: ${PGRST_IMAGE}`);

  // Bootstrap Supabase-compatible roles (including supabase_auth_admin), auth & storage schemas
  psql(`
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticator') THEN CREATE ROLE authenticator NOINHERIT LOGIN PASSWORD 'authenticator'; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'supabase_auth_admin') THEN CREATE ROLE supabase_auth_admin LOGIN BYPASSRLS PASSWORD 'authadmin'; END IF;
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
    GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role, supabase_auth_admin;
    GRANT ALL ON ALL TABLES IN SCHEMA auth TO supabase_auth_admin;
    GRANT EXECUTE ON FUNCTION auth.uid() TO anon, authenticated, service_role, supabase_auth_admin;
    GRANT EXECUTE ON FUNCTION auth.role() TO anon, authenticated, service_role, supabase_auth_admin;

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
    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role, supabase_auth_admin;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role, supabase_auth_admin;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role, supabase_auth_admin;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role, supabase_auth_admin;
  `);

  const migDir = path.join(ROOT, 'supabase/migrations');
  const allMigrations = fs.readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort();
  const targetIdx = allMigrations.indexOf(TARGET_MIGRATION);
  assert.ok(targetIdx >= 0, `Missing target migration ${TARGET_MIGRATION}`);
  const preMigrations = allMigrations.slice(0, targetIdx);
  const postMigrations = allMigrations.slice(targetIdx + 1);

  for (const file of preMigrations) {
    psql(fs.readFileSync(path.join(migDir, file), 'utf8'));
  }
  psql(fs.readFileSync(path.join(ROOT, 'supabase/seed.sql'), 'utf8'));

  // ---------------------------------------------------------------------------
  // Seed actors, venues, and pre-migration valid + legacy data
  // ---------------------------------------------------------------------------
  const USER_A = '11111111-1111-4111-8111-111111111101';
  const USER_B = '11111111-1111-4111-8111-111111111102';
  const MOD_U = '11111111-1111-4111-8111-111111111103';
  const ADMIN_U = '11111111-1111-4111-8111-111111111104';
  const BANNED_U = '11111111-1111-4111-8111-111111111105';
  const BANNED_MOD = '11111111-1111-4111-8111-111111111106';
  const CASCADE_U = '11111111-1111-4111-8111-111111111107';

  const VENUE_1 = psql(`
    INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
      ('${USER_A}', 'a@test.local', '{"preferred_username":"alice_media"}'),
      ('${USER_B}', 'b@test.local', '{"preferred_username":"bob_media"}'),
      ('${MOD_U}', 'mod@test.local', '{"preferred_username":"mod_media"}'),
      ('${ADMIN_U}', 'admin@test.local', '{"preferred_username":"admin_media"}'),
      ('${BANNED_U}', 'banned@test.local', '{"preferred_username":"banned_media"}'),
      ('${BANNED_MOD}', 'bmod@test.local', '{"preferred_username":"banned_mod_media"}'),
      ('${CASCADE_U}', 'cascade@test.local', '{"preferred_username":"cascade_media"}');
    UPDATE public.profiles SET role = 'moderator' WHERE id = '${MOD_U}';
    UPDATE public.profiles SET role = 'admin' WHERE id = '${ADMIN_U}';
    UPDATE public.profiles SET is_banned = true WHERE id = '${BANNED_U}';
    UPDATE public.profiles SET role = 'moderator', is_banned = true WHERE id = '${BANNED_MOD}';

    INSERT INTO public.venues (slug, name, address, city, country_code, lat, lng, is_verified)
    VALUES ('media-sec-venue-1', 'Media Sec Arcade 1', '1-1 Akihabara', 'Tokyo', 'JP', 35.702, 139.774, true)
    RETURNING id;
  `);

  const VENUE_2 = psql(`
    INSERT INTO public.venues (slug, name, address, city, country_code, lat, lng, is_verified)
    VALUES ('media-sec-venue-2', 'Media Sec Arcade 2', '2-2 Shibuya', 'Tokyo', 'JP', 35.659, 139.700, true)
    RETURNING id;
  `);

  const M_PRE_AVATAR_A = '30000000-0000-4000-8000-000000000001';
  const M_PRE_VP_A = '30000000-0000-4000-8000-000000000002';
  const M_PRE_RM_A = '30000000-0000-4000-8000-000000000003';
  const M_PRE_VP_B = '30000000-0000-4000-8000-000000000004';
  const M_PRE_RM_B = '30000000-0000-4000-8000-000000000005';
  const M_PRE_OUTBOX = '30000000-0000-4000-8000-000000000006';
  const M_ROLLBACK_UNREF_AVATAR_A = '30000000-0000-4000-8000-000000000007';

  insertMedia({ id: M_PRE_AVATAR_A, ownerId: USER_A, purpose: 'avatar', entityType: 'profile', entityId: USER_A });
  insertMedia({ id: M_PRE_VP_A, ownerId: USER_A, purpose: 'venue_photo', entityType: 'venue', entityId: VENUE_1 });
  insertMedia({ id: M_PRE_RM_A, ownerId: USER_A, purpose: 'report_media', entityType: 'problem_report', entityId: VENUE_1 });
  insertMedia({ id: M_PRE_VP_B, ownerId: USER_B, purpose: 'venue_photo', entityType: 'venue', entityId: VENUE_1 });
  insertMedia({ id: M_PRE_RM_B, ownerId: USER_B, purpose: 'report_media', entityType: 'problem_report', entityId: VENUE_1 });
  insertMedia({ id: M_PRE_OUTBOX, ownerId: USER_A, purpose: 'venue_photo', status: 'pending_delete', deletionStatus: 'queued' });
  // Dedicated unreferenced avatar owned by USER_A specifically to test non-tautological rollback protection
  insertMedia({ id: M_ROLLBACK_UNREF_AVATAR_A, ownerId: USER_A, purpose: 'avatar', entityType: 'profile', entityId: USER_A });

  const preIds = JSON.parse(
    psql(`
      WITH upd_p AS (
        UPDATE public.profiles
           SET avatar_media_id = '${M_PRE_AVATAR_A}',
               avatar_url = 'https://media-staging.rhyvia.app/m/av/2026/12/${M_PRE_AVATAR_A}/src.jpg'
         WHERE id = '${USER_A}'
        RETURNING id
      ),
      vp_a AS (
        INSERT INTO public.venue_photos (venue_id, uploaded_by, media_url, media_id, photo_type)
        VALUES ('${VENUE_1}', '${USER_A}', 'https://media-staging.rhyvia.app/a.jpg', '${M_PRE_VP_A}', 'atmosphere')
        RETURNING id
      ),
      vp_b AS (
        INSERT INTO public.venue_photos (venue_id, uploaded_by, media_url, media_id, photo_type)
        VALUES ('${VENUE_1}', '${USER_B}', 'https://media-staging.rhyvia.app/b.jpg', '${M_PRE_VP_B}', 'atmosphere')
        RETURNING id
      ),
      vp_legacy AS (
        INSERT INTO public.venue_photos (venue_id, uploaded_by, media_url, media_id, photo_type)
        VALUES ('${VENUE_1}', '${USER_A}', 'https://legacy.example.com/photo.jpg', NULL, 'entrance')
        RETURNING id
      ),
      pr_a AS (
        INSERT INTO public.problem_reports (venue_id, reporter_id, category, severity, title, description, media_id)
        VALUES ('${VENUE_1}', '${USER_A}', 'hardware_issue', 'high', 'Pre-mig report A', 'Detailed issue report A.', '${M_PRE_RM_A}')
        RETURNING id
      ),
      pr_b AS (
        INSERT INTO public.problem_reports (venue_id, reporter_id, category, severity, title, description, media_id)
        VALUES ('${VENUE_1}', '${USER_B}', 'other', 'low', 'Pre-mig report B', 'Detailed issue report B.', '${M_PRE_RM_B}')
        RETURNING id
      ),
      pr_legacy AS (
        INSERT INTO public.problem_reports (venue_id, reporter_id, category, severity, title, description, media_id)
        VALUES ('${VENUE_1}', '${USER_A}', 'other', 'low', 'Legacy null media report', 'No media attached.', NULL)
        RETURNING id
      ),
      ob AS (
        INSERT INTO public.media_deletion_outbox (media_object_id, provider, bucket, object_key, reason, status)
        VALUES ('${M_PRE_OUTBOX}', 'cloudflare_r2', 'rhyvia-media-staging', 'm/vp/2026/12/${M_PRE_OUTBOX}/src.jpg', 'user_delete', 'pending')
        RETURNING id
      )
      SELECT json_build_object(
        'vpA', (SELECT id FROM vp_a),
        'vpB', (SELECT id FROM vp_b),
        'vpLegacy', (SELECT id FROM vp_legacy),
        'prA', (SELECT id FROM pr_a),
        'prB', (SELECT id FROM pr_b),
        'prLegacy', (SELECT id FROM pr_legacy),
        'ob', (SELECT id FROM ob)
      );
    `)
  );

  const snapshotRows = () =>
    JSON.parse(
      psql(`
        SELECT json_build_object(
          'avatarA', (SELECT avatar_media_id FROM public.profiles WHERE id = '${USER_A}'),
          'vpCount', (SELECT count(*) FROM public.venue_photos),
          'prCount', (SELECT count(*) FROM public.problem_reports),
          'mediaCount', (SELECT count(*) FROM public.media_objects),
          'outboxCount', (SELECT count(*) FROM public.media_deletion_outbox)
        );
      `)
    );

  const preSnapshot = snapshotRows();

  // ---------------------------------------------------------------------------
  // 1. Matrix I: Migration UP -> DOWN -> REAPPLY on pre-populated data
  // ---------------------------------------------------------------------------
  console.log('[media-security] Testing Matrix I: Up -> Down -> Reapply on live-like data...');
  const upSql = fs.readFileSync(path.join(migDir, TARGET_MIGRATION), 'utf8');
  const downSql = fs.readFileSync(path.join(ROOT, TARGET_ROLLBACK), 'utf8');

  // Apply UP
  psql(upSql);
  assert.deepEqual(snapshotRows(), preSnapshot, 'UP migration must preserve 100% of existing rows');
  const guardFnUp = psql(`SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname = 'guard_entity_media_attach';`);
  assert.equal(Number(guardFnUp), 1, 'UP migration must install guard_entity_media_attach()');

  // Apply paired DOWN rollback
  psql(downSql);
  assert.deepEqual(snapshotRows(), preSnapshot, 'Paired DOWN migration must preserve 100% of existing rows');
  const guardFnDown = psql(`SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname = 'guard_entity_media_attach';`);
  assert.equal(Number(guardFnDown), 0, 'Paired DOWN migration must remove guard_entity_media_attach()');

  // NON-TAUTOLOGICAL rollback security test: execute TWO separate UPDATE statements
  // (advancing PostgreSQL command ID so u2 does not hit writable-CTE TM_SelfModified),
  // verify BOTH updates actually touched USER_B's row, and inspect state INSIDE the
  // transaction BEFORE ROLLBACK using an UNREFERENCED avatar owned by USER_A!
  const rollbackLines = psql(`
      BEGIN;
        SET LOCAL ROLE authenticated;
        SELECT set_config('request.jwt.claim.sub', '${USER_B}', true);
        UPDATE public.profiles SET avatar_media_id = '${M_ROLLBACK_UNREF_AVATAR_A}' WHERE id = '${USER_B}' RETURNING 'u1:' || id;
        UPDATE public.profiles SET avatar_media_id = NULL WHERE id = '${USER_B}' RETURNING 'u2:' || id;
        RESET ROLE;
        SELECT json_build_object(
          'status', (SELECT status FROM public.media_objects WHERE id = '${M_ROLLBACK_UNREF_AVATAR_A}'),
          'deletion_status', (SELECT deletion_status FROM public.media_objects WHERE id = '${M_ROLLBACK_UNREF_AVATAR_A}'),
          'outbox_count', (SELECT count(*) FROM public.media_deletion_outbox WHERE media_object_id = '${M_ROLLBACK_UNREF_AVATAR_A}'),
          'ob_auth_ins', has_table_privilege('authenticated', 'public.media_deletion_outbox', 'INSERT'),
          'mo_auth_upd', has_table_privilege('authenticated', 'public.media_objects', 'UPDATE'),
          'mo_auth_trn', has_table_privilege('authenticated', 'public.media_objects', 'TRUNCATE'),
          'enq_auth_exec', has_function_privilege('authenticated', 'public.enqueue_media_deletion_on_entity_delete()', 'EXECUTE')
        );
      ROLLBACK;
    `).split('\n');
  assert.ok(rollbackLines.includes(`u1:${USER_B}`), `Rollback probe u1 must update USER_B row, got: ${JSON.stringify(rollbackLines)}`);
  assert.ok(rollbackLines.includes(`u2:${USER_B}`), `Rollback probe u2 must clear USER_B row (firing AFTER UPDATE trigger), got: ${JSON.stringify(rollbackLines)}`);
  const rollbackProbe = JSON.parse(rollbackLines[rollbackLines.length - 1]);
  assert.deepEqual(
    rollbackProbe,
    {
      status: 'ready',
      deletion_status: 'active',
      outbox_count: 0,
      ob_auth_ins: false,
      mo_auth_upd: false,
      mo_auth_trn: false,
      enq_auth_exec: false,
    },
    'Rollback MUST retain cross-user deletion guard and strict table/function ACLs (verified inside txn before ROLLBACK)'
  );

  // Verify guard_problem_report_media_update ALSO remains enforced on media_id while rolled back
  const rollbackReportGuardErr = psql(
    `
    BEGIN;
      SET LOCAL ROLE authenticated;
      SELECT set_config('request.jwt.claim.sub', '${USER_B}', true);
      UPDATE public.problem_reports SET status = 'resolved', resolved_by = '${USER_B}', media_id = NULL WHERE id = '${preIds.prB}';
    ROLLBACK;
    `,
    { expectFail: true }
  );
  assert.match(rollbackReportGuardErr, /IMMUTABLE_REPORT_FIELDS/, 'Rollback must retain problem_reports.media_id immutability');

  // Re-apply UP (+ any future migrations if added later)
  psql(upSql);
  for (const file of postMigrations) {
    psql(fs.readFileSync(path.join(migDir, file), 'utf8'));
  }
  assert.deepEqual(snapshotRows(), preSnapshot, 'UP re-apply must be idempotent and preserve 100% of existing rows');
  const guardFnReapply = psql(`SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname = 'guard_entity_media_attach';`);
  assert.equal(Number(guardFnReapply), 1, 'UP re-apply must restore guard_entity_media_attach()');
  console.log('[media-security] PASS: Matrix I (Up -> Down -> Reapply + non-tautological security-preserving rollback).');

  // ---------------------------------------------------------------------------
  // Start PostgREST v12.2.3 on private Docker bridge network (ephemeral host port)
  // ---------------------------------------------------------------------------
  console.log(`[media-security] Starting ephemeral PostgREST (${PGRST_IMAGE})...`);
  docker([
    'run',
    '-d',
    '--rm',
    '--name',
    PGRST_CONTAINER,
    '--network',
    NET,
    '-p',
    '127.0.0.1:0:3000',
    '-e',
    `PGRST_DB_URI=postgres://authenticator:authenticator@${PG_CONTAINER}:5432/postgres`,
    '-e',
    'PGRST_DB_SCHEMAS=public',
    '-e',
    'PGRST_DB_ANON_ROLE=anon',
    '-e',
    `PGRST_JWT_SECRET=${JWT_SECRET}`,
    '-e',
    'PGRST_DB_MAX_ROWS=500',
    PGRST_IMAGE,
  ]);
  const mappedPort = docker(['port', PGRST_CONTAINER, '3000/tcp']).trim().split(':').pop();
  HOST_PORT = Number(mappedPort);
  assert.ok(Number.isInteger(HOST_PORT) && HOST_PORT > 0, `Failed to resolve ephemeral PostgREST port: ${mappedPort}`);

  let pgrstReady = false;
  for (let i = 0; i < 40; i += 1) {
    try {
      const res = await fetch(`http://127.0.0.1:${HOST_PORT}/`);
      if (res.ok) {
        pgrstReady = true;
        break;
      }
    } catch {
      // waiting
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  assert.ok(pgrstReady, `PostgREST failed to start in time on :${HOST_PORT}`);

  const tokens = {
    anon: null,
    userA: signJwt({ role: 'authenticated', sub: USER_A }),
    userB: signJwt({ role: 'authenticated', sub: USER_B }),
    mod: signJwt({ role: 'authenticated', sub: MOD_U }),
    admin: signJwt({ role: 'authenticated', sub: ADMIN_U }),
    bannedUser: signJwt({ role: 'authenticated', sub: BANNED_U }),
    bannedMod: signJwt({ role: 'authenticated', sub: BANNED_MOD }),
    serviceRole: signJwt({ role: 'service_role' }),
  };

  // Seed extra fixtures for PostgREST HTTP matrices
  const M_A_AVATAR_2 = '31000000-0000-4000-8000-000000000001';
  const M_B_AVATAR = '31000000-0000-4000-8000-000000000002';
  const M_A_VP_2 = '31000000-0000-4000-8000-000000000003';
  const M_A_VP_VENUE2 = '31000000-0000-4000-8000-000000000004';
  const M_A_RM_2 = '31000000-0000-4000-8000-000000000005';
  const M_A_RM_VENUE2 = '31000000-0000-4000-8000-000000000006';
  const M_BANNED_AVATAR = '31000000-0000-4000-8000-000000000007';
  const M_BANNED_VP = '31000000-0000-4000-8000-000000000008';
  const M_BANNED_RM = '31000000-0000-4000-8000-000000000009';
  const M_CASCADE_AVATAR = '31000000-0000-4000-8000-000000000010';
  const M_MOD_TAKEDOWN_VP = '31000000-0000-4000-8000-000000000011';
  const M_A_AVATAR_WRONG_ENTITY = '31000000-0000-4000-8000-000000000012';
  const M_A_AVATAR_PRIVATE_VIS = '31000000-0000-4000-8000-000000000013';
  const M_A_VP_PRIVATE_VIS = '31000000-0000-4000-8000-000000000014';
  const M_BANNED_PRE_AVATAR = '31000000-0000-4000-8000-000000000015';
  const M_BANNED_PRE_VP = '31000000-0000-4000-8000-000000000016';
  const M_CASCADE_VP = '31000000-0000-4000-8000-000000000017';
  const M_CASCADE_RM = '31000000-0000-4000-8000-000000000018';
  const M_NONEXISTENT = '99999999-9999-4999-8999-999999999999';

  insertMedia({ id: M_A_AVATAR_2, ownerId: USER_A, purpose: 'avatar', entityType: 'profile', entityId: USER_A });
  insertMedia({ id: M_B_AVATAR, ownerId: USER_B, purpose: 'avatar', entityType: 'profile', entityId: USER_B });
  insertMedia({ id: M_A_VP_2, ownerId: USER_A, purpose: 'venue_photo', entityType: 'venue', entityId: VENUE_1 });
  insertMedia({ id: M_A_VP_VENUE2, ownerId: USER_A, purpose: 'venue_photo', entityType: 'venue', entityId: VENUE_2 });
  insertMedia({ id: M_A_RM_2, ownerId: USER_A, purpose: 'report_media', entityType: 'problem_report', entityId: VENUE_1 });
  insertMedia({ id: M_A_RM_VENUE2, ownerId: USER_A, purpose: 'report_media', entityType: 'problem_report', entityId: VENUE_2 });
  insertMedia({ id: M_BANNED_AVATAR, ownerId: BANNED_U, purpose: 'avatar', entityType: 'profile', entityId: BANNED_U });
  insertMedia({ id: M_BANNED_VP, ownerId: BANNED_U, purpose: 'venue_photo', entityType: 'venue', entityId: VENUE_1 });
  insertMedia({ id: M_BANNED_RM, ownerId: BANNED_U, purpose: 'report_media', entityType: 'problem_report', entityId: VENUE_1 });
  insertMedia({ id: M_CASCADE_AVATAR, ownerId: CASCADE_U, purpose: 'avatar', entityType: 'profile', entityId: CASCADE_U });
  insertMedia({ id: M_MOD_TAKEDOWN_VP, ownerId: USER_A, purpose: 'venue_photo', entityType: 'venue', entityId: VENUE_1 });
  insertMedia({ id: M_A_AVATAR_WRONG_ENTITY, ownerId: USER_A, purpose: 'avatar', entityType: 'profile', entityId: USER_B });
  insertMedia({ id: M_A_AVATAR_PRIVATE_VIS, ownerId: USER_A, purpose: 'avatar', visibility: 'private' });
  insertMedia({ id: M_A_VP_PRIVATE_VIS, ownerId: USER_A, purpose: 'venue_photo', visibility: 'private' });
  insertMedia({ id: M_BANNED_PRE_AVATAR, ownerId: BANNED_U, purpose: 'avatar', entityType: 'profile', entityId: BANNED_U });
  insertMedia({ id: M_BANNED_PRE_VP, ownerId: BANNED_U, purpose: 'venue_photo', entityType: 'venue', entityId: VENUE_1 });
  insertMedia({ id: M_CASCADE_VP, ownerId: CASCADE_U, purpose: 'venue_photo', entityType: 'venue', entityId: VENUE_1 });
  insertMedia({ id: M_CASCADE_RM, ownerId: CASCADE_U, purpose: 'report_media', entityType: 'problem_report', entityId: VENUE_1 });

  // Pre-attach owned avatar + venue_photo for BANNED_U (as if attached pre-ban)
  const bannedPreVpId = psql(`
    UPDATE public.profiles SET avatar_media_id = '${M_BANNED_PRE_AVATAR}' WHERE id = '${BANNED_U}';
    INSERT INTO public.venue_photos (venue_id, uploaded_by, media_url, media_id, photo_type)
    VALUES ('${VENUE_1}', '${BANNED_U}', 'https://media-staging.rhyvia.app/ban-pre.jpg', '${M_BANNED_PRE_VP}', 'atmosphere')
    RETURNING id;
  `);

  // ---------------------------------------------------------------------------
  // 2. Matrix A: Cross-user attach rejection & non-existent UUID anti-oracle (PostgREST)
  // ---------------------------------------------------------------------------
  console.log('[media-security] Testing Matrix A: Cross-user attach rejection & anti-oracle (PostgREST)...');
  {
    const vpCountBefore = Number(psql(`SELECT count(*) FROM public.venue_photos;`));
    const prCountBefore = Number(psql(`SELECT count(*) FROM public.problem_reports;`));

    // A1: userB attaches userA's avatar to userB's profile
    const r1 = await restFetch(`/profiles?id=eq.${USER_B}`, tokens.userB, {
      method: 'PATCH',
      body: { avatar_media_id: M_PRE_AVATAR_A },
    });
    assert.equal(r1.status, 403, `A1 must be 403, got ${r1.status}: ${r1.text}`);
    assert.match(r1.text, /FORBIDDEN_MEDIA_OWNERSHIP/);
    assert.equal(psql(`SELECT COALESCE(avatar_media_id::text, '') FROM public.profiles WHERE id = '${USER_B}';`), '');

    // A1b: non-existent UUID returns uniform 403 FORBIDDEN_MEDIA_OWNERSHIP (NO HTTP 500 & NO existence oracle!)
    for (const [label, endpoint, method, body] of [
      ['profile', `/profiles?id=eq.${USER_B}`, 'PATCH', { avatar_media_id: M_NONEXISTENT }],
      ['venue_photo', '/venue_photos', 'POST', { venue_id: VENUE_1, uploaded_by: USER_B, media_url: 'https://x.test/1.jpg', media_id: M_NONEXISTENT, photo_type: 'atmosphere' }],
      ['problem_report', '/problem_reports', 'POST', { venue_id: VENUE_1, reporter_id: USER_B, category: 'other', severity: 'low', title: 'Missing UUID', description: 'Non-existent UUID check.', media_id: M_NONEXISTENT }],
    ]) {
      const rMissing = await restFetch(endpoint, tokens.userB, { method, body });
      assert.equal(rMissing.status, 403, `Non-existent UUID on ${label} must return 403 (not 500), got ${rMissing.status}: ${rMissing.text}`);
      assert.match(rMissing.text, /FORBIDDEN_MEDIA_OWNERSHIP/);
    }

    // A2: userB inserts venue_photo referencing userA's venue_photo
    const r2 = await restFetch('/venue_photos', tokens.userB, {
      method: 'POST',
      body: {
        venue_id: VENUE_1,
        uploaded_by: USER_B,
        media_url: 'https://media-staging.rhyvia.app/spoof.jpg',
        media_id: M_PRE_VP_A,
        photo_type: 'atmosphere',
      },
    });
    assert.equal(r2.status, 403, `A2 must be 403, got ${r2.status}: ${r2.text}`);
    assert.match(r2.text, /FORBIDDEN_MEDIA_OWNERSHIP/);

    // A3: userB inserts problem_report referencing userA's report_media
    const r3 = await restFetch('/problem_reports', tokens.userB, {
      method: 'POST',
      body: {
        venue_id: VENUE_1,
        reporter_id: USER_B,
        category: 'other',
        severity: 'low',
        title: 'Spoofed media report',
        description: 'Attempting to link user A private media.',
        media_id: M_PRE_RM_A,
      },
    });
    assert.equal(r3.status, 403, `A3 must be 403, got ${r3.status}: ${r3.text}`);
    assert.match(r3.text, /FORBIDDEN_MEDIA_OWNERSHIP/);

    // A4: userB tries to swap problem_reports.media_id during own-report self-resolve
    const r4 = await restFetch(`/problem_reports?id=eq.${preIds.prB}`, tokens.userB, {
      method: 'PATCH',
      body: { status: 'resolved', resolved_by: USER_B, media_id: M_PRE_RM_A },
    });
    assert.equal(r4.status, 403, `A4 must be 403, got ${r4.status}: ${r4.text}`);
    assert.match(r4.text, /IMMUTABLE_REPORT_FIELDS/);
    assert.equal(psql(`SELECT media_id FROM public.problem_reports WHERE id = '${preIds.prB}';`), M_PRE_RM_B);

    // A5: moderator tries to overwrite venue_photos.media_id, uploaded_by, or venue_id via venue_photos_update_mod
    const r5a = await restFetch(`/venue_photos?id=eq.${preIds.vpB}`, tokens.mod, {
      method: 'PATCH',
      body: { media_id: M_PRE_VP_A },
    });
    assert.equal(r5a.status, 403, `A5a mod media_id overwrite must be 403, got ${r5a.status}: ${r5a.text}`);
    assert.match(r5a.text, /IMMUTABLE_VENUE_PHOTO_MEDIA/);

    const r5b = await restFetch(`/venue_photos?id=eq.${preIds.vpB}`, tokens.mod, {
      method: 'PATCH',
      body: { uploaded_by: MOD_U },
    });
    assert.equal(r5b.status, 403, `A5b mod uploaded_by overwrite must be 403, got ${r5b.status}: ${r5b.text}`);
    assert.match(r5b.text, /IMMUTABLE_VENUE_PHOTO_FIELDS/);

    const r5v = await restFetch(`/venue_photos?id=eq.${preIds.vpB}`, tokens.mod, {
      method: 'PATCH',
      body: { venue_id: VENUE_2 },
    });
    assert.equal(r5v.status, 403, `A5v mod venue_id overwrite must be 403, got ${r5v.status}: ${r5v.text}`);
    assert.match(r5v.text, /IMMUTABLE_VENUE_PHOTO_FIELDS/);
    assert.equal(psql(`SELECT media_id || '|' || uploaded_by || '|' || venue_id FROM public.venue_photos WHERE id = '${preIds.vpB}';`), `${M_PRE_VP_B}|${USER_B}|${VENUE_1}`);

    // A5c/A5d/A5e: moderator tries to mutate/clear problem_reports.media_id, reporter_id, or venue_id directly via PostgREST
    const r5c = await restFetch(`/problem_reports?id=eq.${preIds.prA}`, tokens.mod, {
      method: 'PATCH',
      body: { media_id: M_PRE_RM_B },
    });
    assert.equal(r5c.status, 403, `A5c mod report media_id swap must be 403, got ${r5c.status}: ${r5c.text}`);
    assert.match(r5c.text, /IMMUTABLE_REPORT_FIELDS/);
    const r5d = await restFetch(`/problem_reports?id=eq.${preIds.prA}`, tokens.mod, {
      method: 'PATCH',
      body: { media_id: null },
    });
    assert.equal(r5d.status, 403, `A5d mod direct report media_id clear must be 403, got ${r5d.status}: ${r5d.text}`);
    assert.match(r5d.text, /IMMUTABLE_REPORT_FIELDS/);
    const r5e = await restFetch(`/problem_reports?id=eq.${preIds.prA}`, tokens.mod, {
      method: 'PATCH',
      body: { reporter_id: USER_B },
    });
    assert.equal(r5e.status, 403, `A5e mod report reporter_id overwrite must be 403, got ${r5e.status}: ${r5e.text}`);
    assert.match(r5e.text, /IMMUTABLE_REPORT_FIELDS/);
    const r5f = await restFetch(`/problem_reports?id=eq.${preIds.prA}`, tokens.mod, {
      method: 'PATCH',
      body: { venue_id: VENUE_2 },
    });
    assert.equal(r5f.status, 403, `A5f mod report venue_id overwrite must be 403, got ${r5f.status}: ${r5f.text}`);
    assert.match(r5f.text, /IMMUTABLE_REPORT_FIELDS/);
    assert.equal(
      psql(`SELECT media_id || '|' || reporter_id || '|' || venue_id FROM public.problem_reports WHERE id = '${preIds.prA}';`),
      `${M_PRE_RM_A}|${USER_A}|${VENUE_1}`
    );

    // A6: admin tries to attach foreign media or clear userA's avatar_media_id via profiles_update_admin
    const r6a = await restFetch(`/profiles?id=eq.${USER_A}`, tokens.admin, {
      method: 'PATCH',
      body: { avatar_media_id: M_B_AVATAR },
    });
    assert.equal(r6a.status, 403, `A6a admin cross-user avatar attach must be 403, got ${r6a.status}: ${r6a.text}`);
    assert.match(r6a.text, /FORBIDDEN_MEDIA_OWNERSHIP/);

    const r6b = await restFetch(`/profiles?id=eq.${USER_A}`, tokens.admin, {
      method: 'PATCH',
      body: { avatar_media_id: null },
    });
    assert.equal(r6b.status, 403, `A6b admin cross-user avatar clear must be 403, got ${r6b.status}: ${r6b.text}`);
    assert.match(r6b.text, /FORBIDDEN_MEDIA_OWNERSHIP/);
    assert.equal(psql(`SELECT avatar_media_id FROM public.profiles WHERE id = '${USER_A}';`), M_PRE_AVATAR_A);

    // A7: anon direct writes blocked (F-7: real attempted mutations + POST /profiles negative tests)
    for (const badBody of [{ avatar_media_id: null }, { avatar_media_id: M_B_AVATAR }]) {
      const r7a = await restFetch(`/profiles?id=eq.${USER_A}`, tokens.anon, {
        method: 'PATCH',
        prefer: 'return=representation',
        body: badBody,
      });
      assert.ok(
        r7a.status === 401 || r7a.status === 403 || (r7a.status === 200 && Array.isArray(r7a.json) && r7a.json.length === 0),
        `A7a anon PATCH /profiles must reject or affect 0 rows, got ${r7a.status}: ${r7a.text}`
      );
    }
    assert.equal(psql(`SELECT avatar_media_id FROM public.profiles WHERE id = '${USER_A}';`), M_PRE_AVATAR_A);

    for (const [label, tok] of [
      ['anon', tokens.anon],
      ['userA', tokens.userA],
      ['admin', tokens.admin],
    ]) {
      const rPostProfile = await restFetch('/profiles', tok, {
        method: 'POST',
        body: { id: '55555555-5555-4555-8555-555555555555', username: `forged_${label}`, avatar_media_id: M_PRE_AVATAR_A },
      });
      assert.ok(rPostProfile.status === 401 || rPostProfile.status === 403, `A7 POST /profiles as ${label} must be 401/403, got ${rPostProfile.status}: ${rPostProfile.text}`);
    }

    const r7b = await restFetch('/venue_photos', tokens.anon, {
      method: 'POST',
      body: { venue_id: VENUE_1, uploaded_by: USER_A, media_url: 'https://x.test/a.jpg', media_id: M_PRE_VP_A, photo_type: 'atmosphere' },
    });
    assert.ok(r7b.status === 401 || r7b.status === 403, `A7b anon insert must be 401/403, got ${r7b.status}`);

    // A8 (F-4 #1): PostgREST UPSERT (Prefer: resolution=merge-duplicates) across profiles, venue_photos, problem_reports
    const upsProfileCross = await restFetch('/profiles', tokens.userB, {
      method: 'POST',
      prefer: 'resolution=merge-duplicates',
      body: { id: USER_A, username: 'alice_media', avatar_media_id: M_B_AVATAR },
    });
    assert.equal(upsProfileCross.status, 403, `UPSERT /profiles cross-user must fail (403), got ${upsProfileCross.status}: ${upsProfileCross.text}`);

    const upsProfileOwnVictim = await restFetch('/profiles', tokens.userB, {
      method: 'POST',
      prefer: 'resolution=merge-duplicates',
      body: { id: USER_B, username: 'bob_media', avatar_media_id: M_PRE_AVATAR_A },
    });
    assert.equal(upsProfileOwnVictim.status, 403, `UPSERT /profiles own with victim media must fail (403), got ${upsProfileOwnVictim.status}: ${upsProfileOwnVictim.text}`);

    const upsProfileAdmin = await restFetch('/profiles', tokens.admin, {
      method: 'POST',
      prefer: 'resolution=merge-duplicates',
      body: { id: USER_A, username: 'alice_media', avatar_media_id: M_B_AVATAR },
    });
    assert.equal(upsProfileAdmin.status, 403, `UPSERT /profiles as admin on userA must fail (403), got ${upsProfileAdmin.status}: ${upsProfileAdmin.text}`);

    const upsVpUserB = await restFetch('/venue_photos', tokens.userB, {
      method: 'POST',
      prefer: 'resolution=merge-duplicates',
      body: { id: preIds.vpA, venue_id: VENUE_1, uploaded_by: USER_B, media_url: 'https://x.test/u.jpg', media_id: M_PRE_VP_B, photo_type: 'atmosphere' },
    });
    assert.equal(upsVpUserB.status, 403, `UPSERT /venue_photos as userB must fail (403), got ${upsVpUserB.status}: ${upsVpUserB.text}`);

    // Seed MOD_U-owned valid media so mod UPSERT passes BEFORE INSERT and genuinely enters ON CONFLICT (id) DO UPDATE -> BEFORE UPDATE
    const M_MOD_OWN_VP = '31700000-0000-4000-8000-000000000001';
    const M_MOD_OWN_RM = '31700000-0000-4000-8000-000000000002';
    insertMedia({ id: M_MOD_OWN_VP, ownerId: MOD_U, purpose: 'venue_photo', entityType: 'venue', entityId: VENUE_1 });
    insertMedia({ id: M_MOD_OWN_RM, ownerId: MOD_U, purpose: 'report_media', entityType: 'problem_report', entityId: VENUE_1 });

    const upsVpMod = await restFetch('/venue_photos', tokens.mod, {
      method: 'POST',
      prefer: 'resolution=merge-duplicates',
      body: { id: preIds.vpA, venue_id: VENUE_1, uploaded_by: MOD_U, media_url: 'https://x.test/u.jpg', media_id: M_MOD_OWN_VP, photo_type: 'atmosphere' },
    });
    assert.equal(upsVpMod.status, 403, `UPSERT /venue_photos as mod (ON CONFLICT DO UPDATE) must fail (403), got ${upsVpMod.status}: ${upsVpMod.text}`);
    assert.match(upsVpMod.text, /IMMUTABLE_VENUE_PHOTO_MEDIA|IMMUTABLE_VENUE_PHOTO_FIELDS/);

    const upsPrMod = await restFetch('/problem_reports', tokens.mod, {
      method: 'POST',
      prefer: 'resolution=merge-duplicates',
      body: { id: preIds.prA, venue_id: VENUE_1, reporter_id: MOD_U, category: 'other', severity: 'low', title: 'Upsert PR', description: 'Upsert attempt on report.', media_id: M_MOD_OWN_RM },
    });
    assert.equal(upsPrMod.status, 403, `UPSERT /problem_reports as mod (ON CONFLICT DO UPDATE) must fail (403), got ${upsPrMod.status}: ${upsPrMod.text}`);
    assert.match(upsPrMod.text, /IMMUTABLE_REPORT_FIELDS/);

    // A9 (F-4 #3): service_role JWT with forged `sub` claim fails closed (auth.uid() IS NULL required for v_is_privileged)
    const serviceRoleWithSub = signJwt({ role: 'service_role', sub: USER_B });
    const srSubProfile = await restFetch(`/profiles?id=eq.${USER_A}`, serviceRoleWithSub, {
      method: 'PATCH',
      body: { avatar_media_id: M_B_AVATAR },
    });
    assert.equal(srSubProfile.status, 403, `service_role JWT with forged sub on profiles must fail closed (403), got ${srSubProfile.status}: ${srSubProfile.text}`);
    assert.match(srSubProfile.text, /FORBIDDEN_MEDIA_OWNERSHIP/);

    const srSubVp = await restFetch(`/venue_photos?id=eq.${preIds.vpA}`, serviceRoleWithSub, {
      method: 'PATCH',
      body: { media_id: M_PRE_VP_B },
    });
    assert.equal(srSubVp.status, 403, `service_role JWT with forged sub on venue_photos must fail closed (403), got ${srSubVp.status}: ${srSubVp.text}`);
    assert.match(srSubVp.text, /IMMUTABLE_VENUE_PHOTO_MEDIA/);

    // A10 (F-1 & F-4 #2): service_role UPDATE validation (owner/venue/NULL-owner bypasses blocked; legitimate FK SET NULL preserved)
    const M_F1_DELETED_VP = '31800000-0000-4000-8000-000000000001';
    const M_F1_DELETED_RM = '31800000-0000-4000-8000-000000000002';
    const M_F1_VP_OK = '31800000-0000-4000-8000-000000000003';
    const M_F1_RM_OK = '31800000-0000-4000-8000-000000000004';
    insertMedia({ id: M_F1_DELETED_VP, ownerId: USER_A, purpose: 'venue_photo', status: 'deleted', deletionStatus: 'deleted', entityType: 'venue', entityId: VENUE_1 });
    insertMedia({ id: M_F1_DELETED_RM, ownerId: USER_A, purpose: 'report_media', status: 'deleted', deletionStatus: 'deleted', entityType: 'problem_report', entityId: VENUE_1 });
    insertMedia({ id: M_F1_VP_OK, ownerId: USER_A, purpose: 'venue_photo', entityType: 'venue', entityId: VENUE_1 });
    insertMedia({ id: M_F1_RM_OK, ownerId: USER_A, purpose: 'report_media', entityType: 'problem_report', entityId: VENUE_1 });

    // venue_photos F-1 negative cases under service_role
    for (const [desc, body, expectedStatus, expectedRe] of [
      ['NULL uploaded_by + private report_media + venue change', { uploaded_by: null, media_id: M_PRE_RM_B, venue_id: VENUE_2 }, 403, /FORBIDDEN_MEDIA_OWNERSHIP/],
      ['NULL uploaded_by + deleted venue_photo', { uploaded_by: null, media_id: M_F1_DELETED_VP }, 403, /FORBIDDEN_MEDIA_OWNERSHIP/],
      ['NULL uploaded_by + valid media_id change', { uploaded_by: null, media_id: M_F1_VP_OK }, 403, /FORBIDDEN_MEDIA_OWNERSHIP/],
      ['NULL uploaded_by + venue_id change', { uploaded_by: null, venue_id: VENUE_2 }, 403, /FORBIDDEN_MEDIA_OWNERSHIP/],
      ['non-null owner reassignment to USER_B', { uploaded_by: USER_B }, 403, /FORBIDDEN_MEDIA_OWNERSHIP/],
      ['non-null venue reassignment to VENUE_2', { venue_id: VENUE_2 }, 400, /INVALID_MEDIA_ENTITY_BINDING/],
      ['non-null owner + deleted media_id', { media_id: M_F1_DELETED_VP }, 400, /MEDIA_NOT_ACTIVE/],
      ['non-null owner + wrong-purpose report_media', { media_id: M_PRE_RM_A }, 400, /INVALID_MEDIA_PURPOSE/],
      ['non-null owner + non-existent UUID (privileged P0002)', { media_id: M_NONEXISTENT }, 500, /MEDIA_NOT_FOUND/],
    ]) {
      const r = await restFetch(`/venue_photos?id=eq.${preIds.vpA}`, tokens.serviceRole, { method: 'PATCH', body });
      assert.equal(r.status, expectedStatus, `F-1 venue_photos (${desc}) expected ${expectedStatus}, got ${r.status}: ${r.text}`);
      assert.match(r.text, expectedRe);
    }

    // problem_reports F-1 negative cases under service_role
    for (const [desc, body, expectedStatus, expectedRe] of [
      ['NULL reporter_id + deleted venue_photo + venue change', { reporter_id: null, media_id: M_F1_DELETED_VP, venue_id: VENUE_2 }, 403, /FORBIDDEN_MEDIA_OWNERSHIP/],
      ['NULL reporter_id + deleted report_media', { reporter_id: null, media_id: M_F1_DELETED_RM }, 403, /FORBIDDEN_MEDIA_OWNERSHIP/],
      ['NULL reporter_id + valid report_media change', { reporter_id: null, media_id: M_F1_RM_OK }, 403, /FORBIDDEN_MEDIA_OWNERSHIP/],
      ['NULL reporter_id + venue_id change', { reporter_id: null, venue_id: VENUE_2 }, 403, /FORBIDDEN_MEDIA_OWNERSHIP/],
      ['non-null reporter reassignment to USER_B', { reporter_id: USER_B }, 403, /FORBIDDEN_MEDIA_OWNERSHIP/],
      ['non-null venue reassignment to VENUE_2', { venue_id: VENUE_2 }, 400, /INVALID_MEDIA_ENTITY_BINDING/],
    ]) {
      const r = await restFetch(`/problem_reports?id=eq.${preIds.prA}`, tokens.serviceRole, { method: 'PATCH', body });
      assert.equal(r.status, expectedStatus, `F-1 problem_reports (${desc}) expected ${expectedStatus}, got ${r.status}: ${r.text}`);
      assert.match(r.text, expectedRe);
    }

    // Already-orphaned venue_photos & problem_reports rows (NULL owner) STILL reject changing media_id/venue_id,
    // while legitimate FK ON DELETE SET NULL (clearing ONLY uploaded_by/reporter_id with media_id & venue_id unchanged) succeeds!
    const orphanVpId = psql(`
      INSERT INTO public.venue_photos (venue_id, uploaded_by, media_url, media_id, photo_type)
      VALUES ('${VENUE_1}', '${USER_A}', 'https://media-staging.rhyvia.app/f1-vp.jpg', '${M_F1_VP_OK}', 'atmosphere')
      RETURNING id;
    `);
    const orphanPrId = psql(`
      INSERT INTO public.problem_reports (venue_id, reporter_id, category, severity, title, description, media_id)
      VALUES ('${VENUE_1}', '${USER_A}', 'other', 'low', 'F1 orphan PR', 'Testing legitimate SET NULL.', '${M_F1_RM_OK}')
      RETURNING id;
    `);
    // Legitimate FK SET NULL equivalent (only owner -> NULL, media_id & venue_id unchanged) MUST succeed
    const okSetNullVp = await restFetch(`/venue_photos?id=eq.${orphanVpId}`, tokens.serviceRole, { method: 'PATCH', body: { uploaded_by: null } });
    assert.equal(okSetNullVp.status, 204, `Legitimate SET NULL on venue_photos.uploaded_by must succeed, got ${okSetNullVp.status}: ${okSetNullVp.text}`);
    const okSetNullPr = await restFetch(`/problem_reports?id=eq.${orphanPrId}`, tokens.serviceRole, { method: 'PATCH', body: { reporter_id: null } });
    assert.equal(okSetNullPr.status, 204, `Legitimate SET NULL on problem_reports.reporter_id must succeed, got ${okSetNullPr.status}: ${okSetNullPr.text}`);

    // Now on already-orphaned rows, attempting to attach private/deleted media or swap venue_id MUST FAIL!
    const badOrphanVp = await restFetch(`/venue_photos?id=eq.${orphanVpId}`, tokens.serviceRole, { method: 'PATCH', body: { media_id: M_PRE_RM_B } });
    assert.equal(badOrphanVp.status, 403, `Orphaned venue_photo media_id attach must fail (403), got ${badOrphanVp.status}: ${badOrphanVp.text}`);
    assert.match(badOrphanVp.text, /FORBIDDEN_MEDIA_OWNERSHIP/);
    const badOrphanVpVenue = await restFetch(`/venue_photos?id=eq.${orphanVpId}`, tokens.serviceRole, { method: 'PATCH', body: { venue_id: VENUE_2 } });
    assert.equal(badOrphanVpVenue.status, 403, `Orphaned venue_photo venue_id change must fail (403), got ${badOrphanVpVenue.status}: ${badOrphanVpVenue.text}`);
    assert.match(badOrphanVpVenue.text, /FORBIDDEN_MEDIA_OWNERSHIP/);
    const badOrphanPr = await restFetch(`/problem_reports?id=eq.${orphanPrId}`, tokens.serviceRole, { method: 'PATCH', body: { media_id: M_F1_DELETED_VP } });
    assert.equal(badOrphanPr.status, 403, `Orphaned problem_report media_id attach must fail (403), got ${badOrphanPr.status}: ${badOrphanPr.text}`);
    assert.match(badOrphanPr.text, /FORBIDDEN_MEDIA_OWNERSHIP/);
    const badOrphanPrVenue = await restFetch(`/problem_reports?id=eq.${orphanPrId}`, tokens.serviceRole, { method: 'PATCH', body: { venue_id: VENUE_2 } });
    assert.equal(badOrphanPrVenue.status, 403, `Orphaned problem_report venue_id change must fail (403), got ${badOrphanPrVenue.status}: ${badOrphanPrVenue.text}`);
    assert.match(badOrphanPrVenue.text, /FORBIDDEN_MEDIA_OWNERSHIP/);

    // Clean up temporary F-1 probe rows so exact pre-existing counts remain deterministic
    psql(`DELETE FROM public.venue_photos WHERE id = '${orphanVpId}'; DELETE FROM public.problem_reports WHERE id = '${orphanPrId}';`);

    // Verify exact DB post-state: zero unauthorized rows created, victim media untouched
    assert.equal(Number(psql(`SELECT count(*) FROM public.venue_photos;`)), vpCountBefore);
    assert.equal(Number(psql(`SELECT count(*) FROM public.problem_reports;`)), prCountBefore);
    assert.deepEqual(getMediaState(M_PRE_AVATAR_A), { status: 'ready', deletion_status: 'active', outbox_count: 0, outbox_reasons: [] });
    assert.deepEqual(getMediaState(M_PRE_VP_A), { status: 'ready', deletion_status: 'active', outbox_count: 0, outbox_reasons: [] });
    assert.deepEqual(getMediaState(M_PRE_RM_A), { status: 'ready', deletion_status: 'active', outbox_count: 0, outbox_reasons: [] });
  }
  console.log('[media-security] PASS: Matrix A (Cross-user attach, anti-oracle, UPSERT, service_role+sub, F-1 NULL-owner & F-7 anon).');

  // ---------------------------------------------------------------------------
  // 3. Matrix B: Cross-user clear/delete & UNREFERENCED poisoned-row defense
  // ---------------------------------------------------------------------------
  console.log('[media-security] Testing Matrix B: Cross-user clear/delete & unreferenced poisoned-row defense...');
  {
    // userB attempts to clear userA's profile avatar_media_id or delete userA's venue_photo
    const rb1 = await restFetch(`/profiles?id=eq.${USER_A}`, tokens.userB, {
      method: 'PATCH',
      prefer: 'return=representation',
      body: { avatar_media_id: null },
    });
    assert.equal(rb1.status, 200);
    assert.deepEqual(rb1.json, [], 'userB PATCH on userA profile must affect 0 rows');
    assert.equal(psql(`SELECT avatar_media_id FROM public.profiles WHERE id = '${USER_A}';`), M_PRE_AVATAR_A);

    const rb2 = await restFetch(`/venue_photos?id=eq.${preIds.vpA}`, tokens.userB, {
      method: 'DELETE',
      prefer: 'return=representation',
    });
    assert.equal(rb2.status, 200);
    assert.deepEqual(rb2.json, [], 'userB DELETE on userA venue_photo must affect 0 rows');
    assert.equal(Number(psql(`SELECT count(*) FROM public.venue_photos WHERE id = '${preIds.vpA}';`)), 1);

    // userA attempts to clear own problem_reports.media_id during self-resolve
    const rb3 = await restFetch(`/problem_reports?id=eq.${preIds.prA}`, tokens.userA, {
      method: 'PATCH',
      body: { status: 'resolved', resolved_by: USER_A, media_id: null },
    });
    assert.equal(rb3.status, 403, `userA clearing report media_id must fail with 403, got ${rb3.status}`);
    assert.match(rb3.text, /IMMUTABLE_REPORT_FIELDS/);
    assert.equal(psql(`SELECT media_id FROM public.problem_reports WHERE id = '${preIds.prA}';`), M_PRE_RM_A);
    assert.deepEqual(getMediaState(M_PRE_RM_A), { status: 'ready', deletion_status: 'active', outbox_count: 0, outbox_reasons: [] });

    // Dedicated UNREFERENCED, SAME-PURPOSE victim media objects (zero confound from multi-ref or purpose checks!)
    const M_POISON_VICTIM_CLIENT = '31500000-0000-4000-8000-000000000001';
    const M_POISON_VICTIM_SVC = '31500000-0000-4000-8000-000000000002';
    insertMedia({ id: M_POISON_VICTIM_CLIENT, ownerId: USER_A, purpose: 'venue_photo', entityType: 'venue', entityId: VENUE_1 });
    insertMedia({ id: M_POISON_VICTIM_SVC, ownerId: USER_A, purpose: 'venue_photo', entityType: 'venue', entityId: VENUE_1 });

    const poisonedVpClient = psql(`
      BEGIN;
        SET LOCAL session_replication_role = replica;
        INSERT INTO public.venue_photos (venue_id, uploaded_by, media_url, media_id, photo_type)
        VALUES ('${VENUE_1}', '${USER_B}', 'https://poison.test/1.jpg', '${M_POISON_VICTIM_CLIENT}', 'atmosphere')
        RETURNING id;
      COMMIT;
    `);
    const poisonedVpService = psql(`
      BEGIN;
        SET LOCAL session_replication_role = replica;
        INSERT INTO public.venue_photos (venue_id, uploaded_by, media_url, media_id, photo_type)
        VALUES ('${VENUE_1}', '${USER_B}', 'https://poison.test/2.jpg', '${M_POISON_VICTIM_SVC}', 'atmosphere')
        RETURNING id;
      COMMIT;
    `);

    // Attacker deletes poisoned row via PostgREST -> prove deletion fired (length === 1) & victim stayed intact!
    const delPoisonClient = await restFetch(`/venue_photos?id=eq.${poisonedVpClient}`, tokens.userB, {
      method: 'DELETE',
      prefer: 'return=representation',
    });
    assert.equal(delPoisonClient.status, 200);
    assert.equal(delPoisonClient.json.length, 1, 'Poisoned client venue_photo delete must delete 1 row so AFTER DELETE trigger fires');
    assert.deepEqual(
      getMediaState(M_POISON_VICTIM_CLIENT),
      { status: 'ready', deletion_status: 'active', outbox_count: 0, outbox_reasons: [] },
      'Deleting poisoned cross-user venue_photo MUST NOT enqueue unreferenced same-purpose victim media'
    );

    // service_role (simulating account-delete for banned attacker) deletes poisoned row -> victim stayed intact!
    const delPoisonSvc = await restFetch(`/venue_photos?id=eq.${poisonedVpService}`, tokens.serviceRole, {
      method: 'DELETE',
      prefer: 'return=representation',
    });
    assert.equal(delPoisonSvc.status, 200);
    assert.equal(delPoisonSvc.json.length, 1, 'Poisoned service_role venue_photo delete must delete 1 row so AFTER DELETE trigger fires');
    assert.deepEqual(
      getMediaState(M_POISON_VICTIM_SVC),
      { status: 'ready', deletion_status: 'active', outbox_count: 0, outbox_reasons: [] },
      'service_role deleting poisoned cross-user row MUST NOT enqueue unreferenced same-purpose victim media'
    );
  }
  console.log('[media-security] PASS: Matrix B (Cross-user clear/delete & unreferenced poisoned-row defense).');

  // ---------------------------------------------------------------------------
  // 4. Matrix C: Multi-reference preservation (venue_photos, problem_reports, venue cascade)
  // ---------------------------------------------------------------------------
  console.log('[media-security] Testing Matrix C: Multi-reference preservation...');
  {
    // C1: 2 venue_photos rows -> same M_MULTI_VP
    const M_MULTI_VP = '32000000-0000-4000-8000-000000000001';
    insertMedia({ id: M_MULTI_VP, ownerId: USER_A, purpose: 'venue_photo', entityType: 'venue', entityId: VENUE_1 });
    const vp1Res = await restFetch('/venue_photos', tokens.userA, {
      method: 'POST',
      prefer: 'return=representation',
      body: { venue_id: VENUE_1, uploaded_by: USER_A, media_url: 'https://media-staging.rhyvia.app/m1.jpg', media_id: M_MULTI_VP, photo_type: 'atmosphere' },
    });
    const vp2Res = await restFetch('/venue_photos', tokens.userA, {
      method: 'POST',
      prefer: 'return=representation',
      body: { venue_id: VENUE_1, uploaded_by: USER_A, media_url: 'https://media-staging.rhyvia.app/m1.jpg', media_id: M_MULTI_VP, photo_type: 'entrance' },
    });
    assert.equal(vp1Res.status, 201);
    assert.equal(vp2Res.status, 201);

    const del1 = await restFetch(`/venue_photos?id=eq.${vp1Res.json[0].id}`, tokens.userA, { method: 'DELETE' });
    assert.equal(del1.status, 204);
    assert.deepEqual(getMediaState(M_MULTI_VP), { status: 'ready', deletion_status: 'active', outbox_count: 0, outbox_reasons: [] });

    const del2 = await restFetch(`/venue_photos?id=eq.${vp2Res.json[0].id}`, tokens.userA, { method: 'DELETE' });
    assert.equal(del2.status, 204);
    assert.deepEqual(getMediaState(M_MULTI_VP), { status: 'pending_delete', deletion_status: 'queued', outbox_count: 1, outbox_reasons: ['entity_delete'] });

    // C2: 2 problem_reports rows -> same M_MULTI_RM (test UPDATE clear + AFTER DELETE)
    const M_MULTI_RM = '32000000-0000-4000-8000-000000000002';
    insertMedia({ id: M_MULTI_RM, ownerId: USER_A, purpose: 'report_media', entityType: 'problem_report', entityId: VENUE_1 });
    psql('DELETE FROM public.rate_limit_buckets;');
    const pr1Res = await restFetch('/problem_reports', tokens.userA, {
      method: 'POST',
      prefer: 'return=representation',
      body: { venue_id: VENUE_1, reporter_id: USER_A, category: 'other', severity: 'low', title: 'Multi RM 1', description: 'First report sharing media.', media_id: M_MULTI_RM },
    });
    const pr2Res = await restFetch('/problem_reports', tokens.userA, {
      method: 'POST',
      prefer: 'return=representation',
      body: { venue_id: VENUE_1, reporter_id: USER_A, category: 'other', severity: 'low', title: 'Multi RM 2', description: 'Second report sharing media.', media_id: M_MULTI_RM },
    });
    assert.equal(pr1Res.status, 201);
    assert.equal(pr2Res.status, 201);

    const clr1 = await restFetch(`/problem_reports?id=eq.${pr1Res.json[0].id}`, tokens.serviceRole, {
      method: 'PATCH',
      body: { media_id: null },
    });
    assert.equal(clr1.status, 204);
    assert.deepEqual(getMediaState(M_MULTI_RM), { status: 'ready', deletion_status: 'active', outbox_count: 0, outbox_reasons: [] });

    // Exercise problem_reports AFTER DELETE trigger directly on last ref
    const delPr2 = await restFetch(`/problem_reports?id=eq.${pr2Res.json[0].id}`, tokens.serviceRole, { method: 'DELETE' });
    assert.equal(delPr2.status, 204);
    assert.deepEqual(getMediaState(M_MULTI_RM), { status: 'pending_delete', deletion_status: 'queued', outbox_count: 1, outbox_reasons: ['entity_delete'] });

    // C3: Venue ON DELETE CASCADE with shared media across two throwaway venues
    const M_CASCADE_MULTI_VP = '32000000-0000-4000-8000-000000000003';
    insertMedia({ id: M_CASCADE_MULTI_VP, ownerId: USER_A, purpose: 'venue_photo', entityType: null, entityId: null });
    const vCas1 = psql(`INSERT INTO public.venues (slug, name, address, city, country_code, lat, lng) VALUES ('cas-v1', 'Cas V1', '1 St', 'Tokyo', 'JP', 35.1, 139.1) RETURNING id;`);
    const vCas2 = psql(`INSERT INTO public.venues (slug, name, address, city, country_code, lat, lng) VALUES ('cas-v2', 'Cas V2', '2 St', 'Tokyo', 'JP', 35.2, 139.2) RETURNING id;`);
    psql(`
      INSERT INTO public.venue_photos (venue_id, uploaded_by, media_url, media_id, photo_type) VALUES
        ('${vCas1}', '${USER_A}', 'https://media-staging.rhyvia.app/c.jpg', '${M_CASCADE_MULTI_VP}', 'atmosphere'),
        ('${vCas2}', '${USER_A}', 'https://media-staging.rhyvia.app/c.jpg', '${M_CASCADE_MULTI_VP}', 'atmosphere');
    `);
    psql(`DELETE FROM public.venues WHERE id = '${vCas1}';`);
    assert.deepEqual(getMediaState(M_CASCADE_MULTI_VP), { status: 'ready', deletion_status: 'active', outbox_count: 0, outbox_reasons: [] });
    psql(`DELETE FROM public.venues WHERE id = '${vCas2}';`);
    assert.deepEqual(getMediaState(M_CASCADE_MULTI_VP), { status: 'pending_delete', deletion_status: 'queued', outbox_count: 1, outbox_reasons: ['entity_delete'] });
  }
  console.log('[media-security] PASS: Matrix C (Multi-reference preservation + problem_reports AFTER DELETE).');

  // ---------------------------------------------------------------------------
  // 5. Matrix D: Wrong-purpose, visibility mismatch & entity-binding rejection
  // ---------------------------------------------------------------------------
  console.log('[media-security] Testing Matrix D: Wrong-purpose, visibility & entity-binding rejection...');
  {
    psql('DELETE FROM public.rate_limit_buckets;');
    const vpBefore = Number(psql(`SELECT count(*) FROM public.venue_photos;`));
    const prBefore = Number(psql(`SELECT count(*) FROM public.problem_reports;`));

    // F-4 #4: entity_type mismatches (including 'venue_change_request')
    const M_ENT_TYPE_AV_VENUE = '32500000-0000-4000-8000-000000000001';
    const M_ENT_TYPE_VP_VCR = '32500000-0000-4000-8000-000000000002';
    const M_ENT_TYPE_RM_VENUE = '32500000-0000-4000-8000-000000000003';
    insertMedia({ id: M_ENT_TYPE_AV_VENUE, ownerId: USER_A, purpose: 'avatar', entityType: 'venue', entityId: USER_A });
    insertMedia({ id: M_ENT_TYPE_VP_VCR, ownerId: USER_A, purpose: 'venue_photo', entityType: 'venue_change_request', entityId: VENUE_1 });
    insertMedia({ id: M_ENT_TYPE_RM_VENUE, ownerId: USER_A, purpose: 'report_media', entityType: 'venue', entityId: VENUE_1 });

    // Profile rejects venue_photo, report_media, private-visibility avatar, wrong entity_type, & wrong-profile entity_id
    for (const [wrongId, expectedMsg] of [
      [M_A_VP_2, /INVALID_MEDIA_PURPOSE/],
      [M_A_RM_2, /INVALID_MEDIA_PURPOSE/],
      [M_A_AVATAR_PRIVATE_VIS, /INVALID_MEDIA_PURPOSE/],
      [M_ENT_TYPE_AV_VENUE, /INVALID_MEDIA_ENTITY_BINDING/],
      [M_A_AVATAR_WRONG_ENTITY, /INVALID_MEDIA_ENTITY_BINDING/],
    ]) {
      const res = await restFetch(`/profiles?id=eq.${USER_A}`, tokens.userA, {
        method: 'PATCH',
        body: { avatar_media_id: wrongId },
      });
      assert.equal(res.status, 400, `Profile must reject ${wrongId}, got ${res.status}: ${res.text}`);
      assert.match(res.text, expectedMsg);
    }
    assert.equal(psql(`SELECT avatar_media_id FROM public.profiles WHERE id = '${USER_A}';`), M_PRE_AVATAR_A);

    // venue_photos rejects avatar, report_media, private-visibility venue_photo, venue_change_request entity_type, & wrong venue entity_id
    for (const [wrongId, expectedMsg] of [
      [M_A_AVATAR_2, /INVALID_MEDIA_PURPOSE/],
      [M_A_RM_2, /INVALID_MEDIA_PURPOSE/],
      [M_A_VP_PRIVATE_VIS, /INVALID_MEDIA_PURPOSE/],
      [M_ENT_TYPE_VP_VCR, /INVALID_MEDIA_ENTITY_BINDING/],
      [M_A_VP_VENUE2, /INVALID_MEDIA_ENTITY_BINDING/],
    ]) {
      const res = await restFetch('/venue_photos', tokens.userA, {
        method: 'POST',
        body: { venue_id: VENUE_1, uploaded_by: USER_A, media_url: 'https://media-staging.rhyvia.app/w.jpg', media_id: wrongId, photo_type: 'atmosphere' },
      });
      assert.equal(res.status, 400, `venue_photos must reject ${wrongId}, got ${res.status}: ${res.text}`);
      assert.match(res.text, expectedMsg);
    }

    // problem_reports rejects avatar, venue_photo, wrong entity_type ('venue'), and report_media bound to VENUE_2
    for (const [wrongId, expectedMsg] of [
      [M_A_AVATAR_2, /INVALID_MEDIA_PURPOSE/],
      [M_A_VP_2, /INVALID_MEDIA_PURPOSE/],
      [M_ENT_TYPE_RM_VENUE, /INVALID_MEDIA_ENTITY_BINDING/],
      [M_A_RM_VENUE2, /INVALID_MEDIA_ENTITY_BINDING/],
    ]) {
      const res = await restFetch('/problem_reports', tokens.userA, {
        method: 'POST',
        body: { venue_id: VENUE_1, reporter_id: USER_A, category: 'other', severity: 'low', title: 'Wrong purpose', description: 'Testing purpose mismatch.', media_id: wrongId },
      });
      assert.equal(res.status, 400, `problem_reports must reject ${wrongId}, got ${res.status}: ${res.text}`);
      assert.match(res.text, expectedMsg);
    }

    assert.equal(Number(psql(`SELECT count(*) FROM public.venue_photos;`)), vpBefore);
    assert.equal(Number(psql(`SELECT count(*) FROM public.problem_reports;`)), prBefore);

    // F-4 #5: problem_reports self-bound entity_id = NEW.id succeeds cleanly
    const PR_SELF_ID = '32600000-0000-4000-8000-000000000001';
    const M_RM_SELF_BOUND = '32600000-0000-4000-8000-000000000002';
    insertMedia({ id: M_RM_SELF_BOUND, ownerId: USER_A, purpose: 'report_media', entityType: 'problem_report', entityId: PR_SELF_ID });
    const selfBoundRes = await restFetch('/problem_reports', tokens.userA, {
      method: 'POST',
      prefer: 'return=representation',
      body: { id: PR_SELF_ID, venue_id: VENUE_1, reporter_id: USER_A, category: 'other', severity: 'low', title: 'Self-bound report', description: 'Report media bound directly to report ID.', media_id: M_RM_SELF_BOUND },
    });
    assert.equal(selfBoundRes.status, 201, `Self-bound problem_report (entity_id = NEW.id) must succeed (201), got ${selfBoundRes.status}: ${selfBoundRes.text}`);
    assert.equal(selfBoundRes.json[0].media_id, M_RM_SELF_BOUND);
  }
  console.log('[media-security] PASS: Matrix D (Wrong-purpose, visibility, entity_type/venue_change_request, self-bound report & entity-binding).');

  // ---------------------------------------------------------------------------
  // 6. Matrix E: Non-ready / deleted / queued media rejection
  // ---------------------------------------------------------------------------
  console.log('[media-security] Testing Matrix E: Non-ready / deleted / queued media rejection...');
  {
    const vpBefore = Number(psql(`SELECT count(*) FROM public.venue_photos;`));
    const prBefore = Number(psql(`SELECT count(*) FROM public.problem_reports;`));
    const badStates = [
      ['pending_upload', 'active'],
      ['processing', 'active'],
      ['failed', 'active'],
      ['pending_delete', 'queued'],
      ['deleted', 'deleted'],
      ['ready', 'queued'],
    ];
    let idx = 1;
    for (const [status, deletionStatus] of badStates) {
      psql('DELETE FROM public.rate_limit_buckets;');
      const avId = `33000000-0000-4000-8000-00000000010${idx}`;
      const vpId = `33000000-0000-4000-8000-00000000020${idx}`;
      const rmId = `33000000-0000-4000-8000-00000000030${idx}`;
      idx += 1;

      insertMedia({ id: avId, ownerId: USER_A, purpose: 'avatar', status, deletionStatus });
      insertMedia({ id: vpId, ownerId: USER_A, purpose: 'venue_photo', status, deletionStatus });
      insertMedia({ id: rmId, ownerId: USER_A, purpose: 'report_media', status, deletionStatus });

      const rAv = await restFetch(`/profiles?id=eq.${USER_A}`, tokens.userA, { method: 'PATCH', body: { avatar_media_id: avId } });
      assert.equal(rAv.status, 400, `Avatar state ${status}/${deletionStatus} must reject (400), got ${rAv.status}`);
      assert.match(rAv.text, /MEDIA_NOT_ACTIVE/);

      const rVp = await restFetch('/venue_photos', tokens.userA, {
        method: 'POST',
        body: { venue_id: VENUE_1, uploaded_by: USER_A, media_url: 'https://media-staging.rhyvia.app/s.jpg', media_id: vpId, photo_type: 'atmosphere' },
      });
      assert.equal(rVp.status, 400, `Venue photo state ${status}/${deletionStatus} must reject (400), got ${rVp.status}`);
      assert.match(rVp.text, /MEDIA_NOT_ACTIVE/);

      const rRm = await restFetch('/problem_reports', tokens.userA, {
        method: 'POST',
        body: { venue_id: VENUE_1, reporter_id: USER_A, category: 'other', severity: 'low', title: 'Bad state', description: 'Must reject non-active media.', media_id: rmId },
      });
      assert.equal(rRm.status, 400, `Report state ${status}/${deletionStatus} must reject (400), got ${rRm.status}`);
      assert.match(rRm.text, /MEDIA_NOT_ACTIVE/);
    }
    assert.equal(psql(`SELECT avatar_media_id FROM public.profiles WHERE id = '${USER_A}';`), M_PRE_AVATAR_A);
    assert.equal(Number(psql(`SELECT count(*) FROM public.venue_photos;`)), vpBefore);
    assert.equal(Number(psql(`SELECT count(*) FROM public.problem_reports;`)), prBefore);
  }
  console.log('[media-security] PASS: Matrix E (Non-ready / deleted / queued rejection).');

  // ---------------------------------------------------------------------------
  // 7. Matrix F: Legitimate owner, mod, admin, banned, cascade & full ACL matrix
  // ---------------------------------------------------------------------------
  console.log('[media-security] Testing Matrix F: Legitimate workflows, banned users, cascades & full ACL matrix...');
  {
    psql('DELETE FROM public.rate_limit_buckets;');

    // F1: userA replaces avatar M_PRE_AVATAR_A -> M_A_AVATAR_2 -> NULL
    const repAv = await restFetch(`/profiles?id=eq.${USER_A}`, tokens.userA, {
      method: 'PATCH',
      body: { avatar_media_id: M_A_AVATAR_2 },
    });
    assert.equal(repAv.status, 204, `Owner avatar replace must succeed, got ${repAv.status}: ${repAv.text}`);
    assert.deepEqual(getMediaState(M_PRE_AVATAR_A), { status: 'pending_delete', deletion_status: 'queued', outbox_count: 1, outbox_reasons: ['replace'] });
    assert.deepEqual(getMediaState(M_A_AVATAR_2), { status: 'ready', deletion_status: 'active', outbox_count: 0, outbox_reasons: [] });

    const clrAv = await restFetch(`/profiles?id=eq.${USER_A}`, tokens.userA, {
      method: 'PATCH',
      body: { avatar_media_id: null },
    });
    assert.equal(clrAv.status, 204, `Owner avatar clear must succeed, got ${clrAv.status}: ${clrAv.text}`);
    assert.deepEqual(getMediaState(M_A_AVATAR_2), { status: 'pending_delete', deletion_status: 'queued', outbox_count: 1, outbox_reasons: ['user_delete'] });

    // F2: userA attaches & deletes own venue_photo + attaches own report_media & self-resolves keeping media_id intact
    const insVp = await restFetch('/venue_photos', tokens.userA, {
      method: 'POST',
      prefer: 'return=representation',
      body: { venue_id: VENUE_1, uploaded_by: USER_A, media_url: 'https://media-staging.rhyvia.app/ok.jpg', media_id: M_A_VP_2, photo_type: 'atmosphere' },
    });
    assert.equal(insVp.status, 201);
    const delVp = await restFetch(`/venue_photos?id=eq.${insVp.json[0].id}`, tokens.userA, { method: 'DELETE' });
    assert.equal(delVp.status, 204);
    assert.deepEqual(getMediaState(M_A_VP_2), { status: 'pending_delete', deletion_status: 'queued', outbox_count: 1, outbox_reasons: ['entity_delete'] });

    const insRm = await restFetch('/problem_reports', tokens.userA, {
      method: 'POST',
      prefer: 'return=representation',
      body: { venue_id: VENUE_1, reporter_id: USER_A, category: 'hardware_issue', severity: 'medium', title: 'Valid report', description: 'Valid private report media.', media_id: M_A_RM_2 },
    });
    assert.equal(insRm.status, 201);
    const resOwn = await restFetch(`/problem_reports?id=eq.${insRm.json[0].id}`, tokens.userA, {
      method: 'PATCH',
      body: { status: 'resolved', resolved_by: USER_A, resolution_note: 'Fixed on site.' },
    });
    assert.equal(resOwn.status, 204, `Owner self-resolve keeping media_id intact must succeed, got ${resOwn.status}: ${resOwn.text}`);
    assert.deepEqual(getMediaState(M_A_RM_2), { status: 'ready', deletion_status: 'active', outbox_count: 0, outbox_reasons: [] });

    // F3: Moderator legitimate workflows (update is_cover/caption + delete legitimate venue_photo)
    const modCover = await restFetch(`/venue_photos?id=eq.${preIds.vpB}`, tokens.mod, {
      method: 'PATCH',
      body: { is_cover: true, caption: 'Moderator approved cover' },
    });
    assert.equal(modCover.status, 204, `Mod updating is_cover/caption must succeed, got ${modCover.status}: ${modCover.text}`);

    const insModTarget = await restFetch('/venue_photos', tokens.userA, {
      method: 'POST',
      prefer: 'return=representation',
      body: { venue_id: VENUE_1, uploaded_by: USER_A, media_url: 'https://media-staging.rhyvia.app/moddel.jpg', media_id: M_MOD_TAKEDOWN_VP, photo_type: 'atmosphere' },
    });
    assert.equal(insModTarget.status, 201);
    const modDel = await restFetch(`/venue_photos?id=eq.${insModTarget.json[0].id}`, tokens.mod, { method: 'DELETE' });
    assert.equal(modDel.status, 204, `Mod deleting legitimate venue_photo must succeed, got ${modDel.status}`);
    assert.deepEqual(getMediaState(M_MOD_TAKEDOWN_VP), { status: 'pending_delete', deletion_status: 'queued', outbox_count: 1, outbox_reasons: ['entity_delete'] });

    // F4: Admin legitimate non-avatar profile update succeeds without touching avatar_media_id
    const adminUpd = await restFetch(`/profiles?id=eq.${USER_A}`, tokens.admin, {
      method: 'PATCH',
      body: { display_name: 'Alice Verified' },
    });
    assert.equal(adminUpd.status, 204, `Admin updating display_name must succeed, got ${adminUpd.status}: ${adminUpd.text}`);

    // F5: Banned user & banned moderator blocked on attach, clear, AND delete of pre-existing owned media
    const banAv = await restFetch(`/profiles?id=eq.${BANNED_U}`, tokens.bannedUser, {
      method: 'PATCH',
      prefer: 'return=representation',
      body: { avatar_media_id: M_BANNED_AVATAR },
    });
    assert.ok(banAv.status === 403 || (banAv.status === 200 && Array.isArray(banAv.json) && banAv.json.length === 0));

    const banClearAv = await restFetch(`/profiles?id=eq.${BANNED_U}`, tokens.bannedUser, {
      method: 'PATCH',
      prefer: 'return=representation',
      body: { avatar_media_id: null },
    });
    assert.ok(banClearAv.status === 403 || (banClearAv.status === 200 && Array.isArray(banClearAv.json) && banClearAv.json.length === 0));
    assert.equal(psql(`SELECT avatar_media_id FROM public.profiles WHERE id = '${BANNED_U}';`), M_BANNED_PRE_AVATAR);
    assert.deepEqual(getMediaState(M_BANNED_PRE_AVATAR), { status: 'ready', deletion_status: 'active', outbox_count: 0, outbox_reasons: [] });

    const banDelVp = await restFetch(`/venue_photos?id=eq.${bannedPreVpId}`, tokens.bannedUser, {
      method: 'DELETE',
      prefer: 'return=representation',
    });
    assert.equal(banDelVp.status, 200);
    assert.deepEqual(banDelVp.json, [], 'Banned user DELETE on own pre-existing venue_photo must affect 0 rows');
    assert.deepEqual(getMediaState(M_BANNED_PRE_VP), { status: 'ready', deletion_status: 'active', outbox_count: 0, outbox_reasons: [] });

    const banVp = await restFetch('/venue_photos', tokens.bannedUser, {
      method: 'POST',
      body: { venue_id: VENUE_1, uploaded_by: BANNED_U, media_url: 'https://media-staging.rhyvia.app/ban.jpg', media_id: M_BANNED_VP, photo_type: 'atmosphere' },
    });
    assert.equal(banVp.status, 403, `Banned user venue_photos insert must fail (403), got ${banVp.status}`);

    const banRm = await restFetch('/problem_reports', tokens.bannedUser, {
      method: 'POST',
      body: { venue_id: VENUE_1, reporter_id: BANNED_U, category: 'other', severity: 'low', title: 'Banned report', description: 'Should fail.', media_id: M_BANNED_RM },
    });
    assert.equal(banRm.status, 403, `Banned user problem_reports insert must fail (403), got ${banRm.status}`);

    const bmodDel = await restFetch(`/venue_photos?id=eq.${preIds.vpB}`, tokens.bannedMod, {
      method: 'DELETE',
      prefer: 'return=representation',
    });
    assert.equal(bmodDel.status, 200);
    assert.deepEqual(bmodDel.json, [], 'Banned moderator DELETE on venue_photos must affect 0 rows');

    // F6: Hosted GoTrue supabase_auth_admin DELETE FROM auth.users cascade with avatar + venue_photo + problem_report
    // PLUS moderator takedown of orphaned venue_photo AND venue DELETE cascade for active + orphaned problem_reports
    const vCasRm = psql(`
      INSERT INTO public.venues (slug, name, address, city, country_code, lat, lng)
      VALUES ('cas-rm-venue', 'Cas RM Venue', '3 St', 'Tokyo', 'JP', 35.3, 139.3)
      RETURNING id;
    `);
    const M_VENUE_DEL_RM_OWNED = '31900000-0000-4000-8000-000000000001';
    insertMedia({ id: M_VENUE_DEL_RM_OWNED, ownerId: USER_A, purpose: 'report_media', entityType: 'problem_report', entityId: vCasRm });
    psql(`UPDATE public.media_objects SET entity_id = '${vCasRm}' WHERE id = '${M_CASCADE_RM}';`);

    const cascadeIds = JSON.parse(
      psql(`
        WITH upd_p AS (
          UPDATE public.profiles SET avatar_media_id = '${M_CASCADE_AVATAR}' WHERE id = '${CASCADE_U}' RETURNING id
        ),
        pr_cas AS (
          INSERT INTO public.problem_reports (venue_id, reporter_id, category, severity, title, description, media_id)
          VALUES ('${vCasRm}', '${CASCADE_U}', 'other', 'low', 'Cascade report', 'Testing GoTrue auth.users delete.', '${M_CASCADE_RM}')
          RETURNING id
        ),
        pr_owned AS (
          INSERT INTO public.problem_reports (venue_id, reporter_id, category, severity, title, description, media_id)
          VALUES ('${vCasRm}', '${USER_A}', 'other', 'low', 'Owned venue cascade report', 'Testing venue DELETE cascade on owned report_media.', '${M_VENUE_DEL_RM_OWNED}')
          RETURNING id
        ),
        vp_cas AS (
          INSERT INTO public.venue_photos (venue_id, uploaded_by, media_url, media_id, photo_type)
          VALUES ('${VENUE_1}', '${CASCADE_U}', 'https://media-staging.rhyvia.app/cas-vp.jpg', '${M_CASCADE_VP}', 'atmosphere')
          RETURNING id
        )
        SELECT json_build_object('vpId', (SELECT id FROM vp_cas), 'prCasId', (SELECT id FROM pr_cas));
      `)
    );
    psql(`DELETE FROM auth.users WHERE id = '${CASCADE_U}';`, { user: 'supabase_auth_admin' });
    assert.deepEqual(
      getMediaState(M_CASCADE_AVATAR),
      { status: 'pending_delete', deletion_status: 'queued', outbox_count: 1, outbox_reasons: ['account_delete'] },
      'supabase_auth_admin auth.users cascade must enqueue avatar account_delete'
    );
    assert.equal(psql(`SELECT COALESCE(uploaded_by::text, '') FROM public.venue_photos WHERE id = '${cascadeIds.vpId}';`), '');
    assert.equal(psql(`SELECT COALESCE(reporter_id::text, '') FROM public.problem_reports WHERE id = '${cascadeIds.prCasId}';`), '');
    // Report media attached to surviving orphaned problem_report must remain ready/active until report/venue is deleted
    assert.deepEqual(getMediaState(M_CASCADE_RM), { status: 'ready', deletion_status: 'active', outbox_count: 0, outbox_reasons: [] });

    // Deleting the venue cascades BOTH orphaned (M_CASCADE_RM) AND owned (M_VENUE_DEL_RM_OWNED) problem_reports -> both enqueued!
    psql(`DELETE FROM public.venues WHERE id = '${vCasRm}';`);
    assert.deepEqual(
      getMediaState(M_CASCADE_RM),
      { status: 'pending_delete', deletion_status: 'queued', outbox_count: 1, outbox_reasons: ['entity_delete'] },
      'Venue DELETE cascade must enqueue orphaned problem_reports.media_id'
    );
    assert.deepEqual(
      getMediaState(M_VENUE_DEL_RM_OWNED),
      { status: 'pending_delete', deletion_status: 'queued', outbox_count: 1, outbox_reasons: ['entity_delete'] },
      'Venue DELETE cascade must enqueue owned problem_reports.media_id'
    );

    // Moderator deletes the orphaned venue_photo -> MUST enqueue R2 cleanup cleanly (no silent orphan!)
    const modDelOrphan = await restFetch(`/venue_photos?id=eq.${cascadeIds.vpId}`, tokens.mod, { method: 'DELETE' });
    assert.equal(modDelOrphan.status, 204, `Mod deleting orphaned venue_photo must succeed, got ${modDelOrphan.status}`);
    assert.deepEqual(
      getMediaState(M_CASCADE_VP),
      { status: 'pending_delete', deletion_status: 'queued', outbox_count: 1, outbox_reasons: ['entity_delete'] },
      'Mod deleting orphaned venue_photo must enqueue R2 cleanup'
    );

    // F6b (F-4 #7): Moderator RPC regressions (mod_update_problem_report, mod_resolve_content_flag, approve_venue_change_request -> sync_approved_venue_photos)
    const modUpdRep = await restFetch('/rpc/mod_update_problem_report', tokens.mod, {
      method: 'POST',
      body: { p_report_id: preIds.prA, p_status: 'acknowledged', p_resolution_note: 'Investigating hardware report.' },
    });
    assert.equal(modUpdRep.status, 200, `mod_update_problem_report must return 200, got ${modUpdRep.status}: ${modUpdRep.text}`);
    assert.equal(psql(`SELECT status || '|' || media_id FROM public.problem_reports WHERE id = '${preIds.prA}';`), `acknowledged|${M_PRE_RM_A}`);

    const flagId = psql(`
      INSERT INTO public.content_flags (reporter_id, target_type, target_id, reason)
      VALUES ('${USER_B}', 'problem_report', '${preIds.prA}', 'spam')
      RETURNING id;
    `);
    const modResFlag = await restFetch('/rpc/mod_resolve_content_flag', tokens.mod, {
      method: 'POST',
      body: { p_flag_id: flagId, p_status: 'resolved', p_hide_target: true },
    });
    assert.equal(modResFlag.status, 200, `mod_resolve_content_flag(p_hide_target=true) must return 200, got ${modResFlag.status}: ${modResFlag.text}`);
    assert.equal(psql(`SELECT status || '|' || media_id FROM public.problem_reports WHERE id = '${preIds.prA}';`), `dismissed|${M_PRE_RM_A}`);

    const changeReqId = psql(`
      INSERT INTO public.venue_change_requests (request_type, submitted_by, reason, payload)
      VALUES (
        'create_venue',
        '${USER_A}',
        'Adding new arcade listing for F-4 regression.',
        jsonb_build_object(
          'name', 'Synced Arcade',
          'slug', 'synced-arcade-f4',
          'address', '9-9 Ikebukuro',
          'city', 'Tokyo',
          'country_code', 'JP',
          'lat', 35.729,
          'lng', 139.710,
          'photos', jsonb_build_array(
            jsonb_build_object('media_url', 'https://media-staging.rhyvia.app/synced.jpg', 'caption', 'Synced entrance', 'photo_type', 'entrance')
          )
        )
      )
      RETURNING id;
    `);
    const approveRes = await restFetch('/rpc/approve_venue_change_request', tokens.mod, {
      method: 'POST',
      body: { p_request_id: changeReqId, p_review_note: 'Approved for F-4 regression.', p_mark_verified: true, p_force_apply: false },
    });
    assert.equal(approveRes.status, 200, `approve_venue_change_request + sync_approved_venue_photos must return 200, got ${approveRes.status}: ${approveRes.text}`);
    const syncedCount = Number(
      psql(`SELECT count(*) FROM public.venue_photos WHERE media_url = 'https://media-staging.rhyvia.app/synced.jpg' AND media_id IS NULL AND uploaded_by = '${USER_A}';`)
    );
    assert.equal(syncedCount, 1, 'sync_approved_venue_photos must insert synced venue_photos row cleanly with media_id IS NULL');

    // F7: service_role scoped outbox drain completes queued staging jobs cleanly
    const claimed = await restFetch('/rpc/claim_media_deletion_jobs', tokens.serviceRole, {
      method: 'POST',
      body: {
        p_limit: 25,
        p_lease_seconds: 60,
        p_provider: 'cloudflare_r2',
        p_allowed_buckets: ['rhyvia-media-staging', 'rhyvia-media-private-staging'],
      },
    });
    assert.equal(claimed.status, 200, `service_role outbox claim must return 200, got ${claimed.status}: ${claimed.text}`);
    assert.ok(Array.isArray(claimed.json) && claimed.json.length >= 4, `Expected >=4 claimed jobs, got ${claimed.json?.length}`);
    const firstJob = claimed.json[0];
    const completed = await restFetch('/rpc/complete_media_deletion_job', tokens.serviceRole, {
      method: 'POST',
      body: { p_job_id: firstJob.id, p_succeeded: true, p_error_code: null },
    });
    assert.equal(completed.status, 200);
    assert.equal(completed.json.status, 'completed');

    // F8: Complete table & RPC ACL rejection matrix across ALL 7 non-service roles
    for (const [label, tok] of [
      ['anon', tokens.anon],
      ['userA', tokens.userA],
      ['userB', tokens.userB],
      ['mod', tokens.mod],
      ['admin', tokens.admin],
      ['bannedUser', tokens.bannedUser],
      ['bannedMod', tokens.bannedMod],
    ]) {
      const obGet = await restFetch('/media_deletion_outbox?select=id', tok);
      assert.ok(obGet.status === 401 || obGet.status === 403, `${label} GET /media_deletion_outbox must be 401/403, got ${obGet.status}`);

      const obPost = await restFetch('/media_deletion_outbox', tok, {
        method: 'POST',
        body: { media_object_id: M_PRE_VP_A, provider: 'cloudflare_r2', bucket: 'rhyvia-media-staging', object_key: 'm/vp/2026/12/x/src.jpg', reason: 'user_delete' },
      });
      assert.ok(obPost.status === 401 || obPost.status === 403, `${label} POST /media_deletion_outbox must be 401/403, got ${obPost.status}`);

      const moPost = await restFetch('/media_objects', tok, {
        method: 'POST',
        body: { owner_id: USER_A, provider: 'cloudflare_r2', bucket: 'rhyvia-media-staging', object_key: `m/vp/2026/12/${label}/src.jpg`, purpose: 'venue_photo', visibility: 'public', mime_type: 'image/jpeg', expected_byte_size: 100, upload_expires_at: new Date(Date.now() + 60000).toISOString() },
      });
      assert.ok(moPost.status === 401 || moPost.status === 403, `${label} POST /media_objects must be 401/403, got ${moPost.status}`);

      const moPatch = await restFetch(`/media_objects?id=eq.${M_PRE_VP_A}`, tok, {
        method: 'PATCH',
        body: { owner_id: USER_B },
      });
      assert.ok(moPatch.status === 401 || moPatch.status === 403, `${label} PATCH /media_objects must be 401/403, got ${moPatch.status}`);

      const moDel = await restFetch(`/media_objects?id=eq.${M_PRE_VP_A}`, tok, { method: 'DELETE' });
      assert.ok(moDel.status === 401 || moDel.status === 403, `${label} DELETE /media_objects must be 401/403, got ${moDel.status}`);

      const rpcClaim = await restFetch('/rpc/claim_media_deletion_jobs', tok, {
        method: 'POST',
        body: { p_limit: 5, p_lease_seconds: 60, p_provider: 'cloudflare_r2', p_allowed_buckets: ['rhyvia-media-staging'] },
      });
      assert.ok(rpcClaim.status === 401 || rpcClaim.status === 403, `${label} RPC claim_media_deletion_jobs must be 401/403, got ${rpcClaim.status}`);

      const rpcComplete = await restFetch('/rpc/complete_media_deletion_job', tok, {
        method: 'POST',
        body: { p_job_id: firstJob.id, p_succeeded: true, p_error_code: null },
      });
      assert.ok(rpcComplete.status === 401 || rpcComplete.status === 403, `${label} RPC complete_media_deletion_job must be 401/403, got ${rpcComplete.status}`);
    }
  }
  console.log('[media-security] PASS: Matrix F (Legitimate workflows, banned users, GoTrue cascades & 7-role table/RPC ACLs).');

  // ---------------------------------------------------------------------------
  // 8. Matrix G: Real concurrent PostgreSQL interleavings (under authenticated RLS)
  // ---------------------------------------------------------------------------
  console.log('[media-security] Testing Matrix G: Real concurrent PostgreSQL interleavings (authenticated RLS)...');
  psql('DELETE FROM public.rate_limit_buckets;');

  // G1: Concurrent Delete vs Attach under authenticated role (Serialize on media_objects FOR UPDATE; attach fails MEDIA_NOT_ACTIVE)
  {
    const M_G1 = '34000000-0000-4000-8000-000000000001';
    insertMedia({ id: M_G1, ownerId: USER_A, purpose: 'venue_photo', entityType: 'venue', entityId: VENUE_1 });
    const vpG1 = psql(`
      INSERT INTO public.venue_photos (venue_id, uploaded_by, media_url, media_id, photo_type)
      VALUES ('${VENUE_1}', '${USER_A}', 'https://media-staging.rhyvia.app/g1.jpg', '${M_G1}', 'atmosphere')
      RETURNING id;
    `);

    const s1 = createInteractivePsqlSession('rhyvia_g1_del');
    const s2 = createInteractivePsqlSession('rhyvia_g1_att');
    try {
      s1.send(`
        BEGIN;
        SET LOCAL ROLE authenticated;
        SELECT set_config('request.jwt.claim.sub', '${USER_A}', true);
        DELETE FROM public.venue_photos WHERE id = '${vpG1}';
        SELECT 'G1_S1_LOCKED';
      `);
      await s1.waitForMarker('G1_S1_LOCKED');

      s2.send(`
        BEGIN;
        SET LOCAL ROLE authenticated;
        SELECT set_config('request.jwt.claim.sub', '${USER_A}', true);
        INSERT INTO public.venue_photos (venue_id, uploaded_by, media_url, media_id, photo_type)
        VALUES ('${VENUE_1}', '${USER_A}', 'https://media-staging.rhyvia.app/g1-race.jpg', '${M_G1}', 'entrance');
        COMMIT;
        SELECT 'G1_S2_DONE';
      `);
      const lockState = await waitForLockWait('rhyvia_g1_att');
      assert.match(lockState, /^Lock:/, `G1 expected Lock wait, got ${lockState}`);

      s1.send(`COMMIT; SELECT 'G1_S1_COMMITTED';`);
      await s1.waitForMarker('G1_S1_COMMITTED');
      await s2.waitForMarker('G1_S2_DONE');
      const s1Out = await s1.close();
      const s2Out = await s2.close();

      assert.equal(s1Out.stderr.trim(), '', `G1 s1 expected clean commit, got stderr=${s1Out.stderr}`);
      assert.match(s2Out.stderr, /MEDIA_NOT_ACTIVE/, `G1 concurrent attach must fail with MEDIA_NOT_ACTIVE, got stderr=${s2Out.stderr}`);
      assert.equal(Number(psql(`SELECT count(*) FROM public.venue_photos WHERE media_id = '${M_G1}';`)), 0, 'G1 must leave 0 dangling references');
      assert.deepEqual(getMediaState(M_G1), { status: 'pending_delete', deletion_status: 'queued', outbox_count: 1, outbox_reasons: ['entity_delete'] });
    } finally {
      await s1.close().catch(() => {});
      await s2.close().catch(() => {});
    }
  }

  // G2: Concurrent Attach-First vs Delete under authenticated role (Attach commits -> Delete observes new ref & preserves M!)
  {
    const M_G2 = '34000000-0000-4000-8000-000000000002';
    insertMedia({ id: M_G2, ownerId: USER_A, purpose: 'venue_photo', entityType: 'venue', entityId: VENUE_1 });
    const vpG2Existing = psql(`
      INSERT INTO public.venue_photos (venue_id, uploaded_by, media_url, media_id, photo_type)
      VALUES ('${VENUE_1}', '${USER_A}', 'https://media-staging.rhyvia.app/g2.jpg', '${M_G2}', 'atmosphere')
      RETURNING id;
    `);

    const s1 = createInteractivePsqlSession('rhyvia_g2_att');
    const s2 = createInteractivePsqlSession('rhyvia_g2_del');
    try {
      s1.send(`
        BEGIN;
        SET LOCAL ROLE authenticated;
        SELECT set_config('request.jwt.claim.sub', '${USER_A}', true);
        INSERT INTO public.venue_photos (venue_id, uploaded_by, media_url, media_id, photo_type)
        VALUES ('${VENUE_1}', '${USER_A}', 'https://media-staging.rhyvia.app/g2-new.jpg', '${M_G2}', 'entrance');
        SELECT 'G2_S1_LOCKED';
      `);
      await s1.waitForMarker('G2_S1_LOCKED');

      s2.send(`
        BEGIN;
        SET LOCAL ROLE authenticated;
        SELECT set_config('request.jwt.claim.sub', '${USER_A}', true);
        DELETE FROM public.venue_photos WHERE id = '${vpG2Existing}';
        COMMIT;
        SELECT 'G2_S2_DONE';
      `);
      const lockState = await waitForLockWait('rhyvia_g2_del');
      assert.match(lockState, /^Lock:/);

      s1.send(`COMMIT; SELECT 'G2_S1_COMMITTED';`);
      await s1.waitForMarker('G2_S1_COMMITTED');
      await s2.waitForMarker('G2_S2_DONE');
      const s1Out = await s1.close();
      const s2Out = await s2.close();

      assert.equal(s1Out.stderr.trim(), '', `G2 s1 unexpected stderr: ${s1Out.stderr}`);
      assert.equal(s2Out.stderr.trim(), '', `G2 s2 unexpected stderr: ${s2Out.stderr}`);
      assert.equal(Number(psql(`SELECT count(*) FROM public.venue_photos WHERE media_id = '${M_G2}';`)), 1, 'G2 new attached row must remain');
      assert.deepEqual(
        getMediaState(M_G2),
        { status: 'ready', deletion_status: 'active', outbox_count: 0, outbox_reasons: [] },
        'G2 concurrent delete must observe newly committed ref and NOT enqueue deletion'
      );
    } finally {
      await s1.close().catch(() => {});
      await s2.close().catch(() => {});
    }
  }

  // G3a: Concurrent Multi-Ref Delete + Delete (COMMIT) under authenticated role -> exactly 1 outbox job
  {
    const M_G3A = '34000000-0000-4000-8000-000000000003';
    insertMedia({ id: M_G3A, ownerId: USER_A, purpose: 'venue_photo', entityType: 'venue', entityId: VENUE_1 });
    const vpG3a1 = psql(`INSERT INTO public.venue_photos (venue_id, uploaded_by, media_url, media_id, photo_type) VALUES ('${VENUE_1}', '${USER_A}', 'https://media-staging.rhyvia.app/g3a1.jpg', '${M_G3A}', 'atmosphere') RETURNING id;`);
    const vpG3a2 = psql(`INSERT INTO public.venue_photos (venue_id, uploaded_by, media_url, media_id, photo_type) VALUES ('${VENUE_1}', '${USER_A}', 'https://media-staging.rhyvia.app/g3a2.jpg', '${M_G3A}', 'entrance') RETURNING id;`);

    const s1 = createInteractivePsqlSession('rhyvia_g3a_d1');
    const s2 = createInteractivePsqlSession('rhyvia_g3a_d2');
    try {
      s1.send(`
        BEGIN;
        SET LOCAL ROLE authenticated;
        SELECT set_config('request.jwt.claim.sub', '${USER_A}', true);
        DELETE FROM public.venue_photos WHERE id = '${vpG3a1}';
        SELECT 'G3A_S1_LOCKED';
      `);
      await s1.waitForMarker('G3A_S1_LOCKED');

      s2.send(`
        BEGIN;
        SET LOCAL ROLE authenticated;
        SELECT set_config('request.jwt.claim.sub', '${USER_A}', true);
        DELETE FROM public.venue_photos WHERE id = '${vpG3a2}';
        COMMIT;
        SELECT 'G3A_S2_DONE';
      `);
      const lockState = await waitForLockWait('rhyvia_g3a_d2');
      assert.match(lockState, /^Lock:/);

      s1.send(`COMMIT; SELECT 'G3A_S1_COMMITTED';`);
      await s1.waitForMarker('G3A_S1_COMMITTED');
      await s2.waitForMarker('G3A_S2_DONE');
      const s1Out = await s1.close();
      const s2Out = await s2.close();

      assert.equal(s1Out.stderr.trim(), '', `G3a s1 unexpected stderr: ${s1Out.stderr}`);
      assert.equal(s2Out.stderr.trim(), '', `G3a s2 unexpected stderr: ${s2Out.stderr}`);
      assert.equal(Number(psql(`SELECT count(*) FROM public.venue_photos WHERE media_id = '${M_G3A}';`)), 0);
      assert.deepEqual(
        getMediaState(M_G3A),
        { status: 'pending_delete', deletion_status: 'queued', outbox_count: 1, outbox_reasons: ['entity_delete'] },
        'G3a concurrent delete+delete COMMIT must enqueue exactly 1 outbox job'
      );
    } finally {
      await s1.close().catch(() => {});
      await s2.close().catch(() => {});
    }
  }

  // G3b: Concurrent Multi-Ref Delete + Delete (ROLLBACK) under authenticated role -> 0 outbox jobs & exact surviving row
  {
    const M_G3B = '34000000-0000-4000-8000-000000000004';
    insertMedia({ id: M_G3B, ownerId: USER_A, purpose: 'venue_photo', entityType: 'venue', entityId: VENUE_1 });
    const vpG3b1 = psql(`INSERT INTO public.venue_photos (venue_id, uploaded_by, media_url, media_id, photo_type) VALUES ('${VENUE_1}', '${USER_A}', 'https://media-staging.rhyvia.app/g3b1.jpg', '${M_G3B}', 'atmosphere') RETURNING id;`);
    const vpG3b2 = psql(`INSERT INTO public.venue_photos (venue_id, uploaded_by, media_url, media_id, photo_type) VALUES ('${VENUE_1}', '${USER_A}', 'https://media-staging.rhyvia.app/g3b2.jpg', '${M_G3B}', 'entrance') RETURNING id;`);

    const s1 = createInteractivePsqlSession('rhyvia_g3b_d1');
    const s2 = createInteractivePsqlSession('rhyvia_g3b_d2');
    try {
      s1.send(`
        BEGIN;
        SET LOCAL ROLE authenticated;
        SELECT set_config('request.jwt.claim.sub', '${USER_A}', true);
        DELETE FROM public.venue_photos WHERE id = '${vpG3b1}';
        SELECT 'G3B_S1_LOCKED';
      `);
      await s1.waitForMarker('G3B_S1_LOCKED');

      s2.send(`
        BEGIN;
        SET LOCAL ROLE authenticated;
        SELECT set_config('request.jwt.claim.sub', '${USER_A}', true);
        DELETE FROM public.venue_photos WHERE id = '${vpG3b2}';
        COMMIT;
        SELECT 'G3B_S2_DONE';
      `);
      const lockState = await waitForLockWait('rhyvia_g3b_d2');
      assert.match(lockState, /^Lock:/);

      s1.send(`ROLLBACK; SELECT 'G3B_S1_ROLLED_BACK';`);
      await s1.waitForMarker('G3B_S1_ROLLED_BACK');
      await s2.waitForMarker('G3B_S2_DONE');
      const s1Out = await s1.close();
      const s2Out = await s2.close();

      assert.equal(s1Out.stderr.trim(), '', `G3b s1 unexpected stderr: ${s1Out.stderr}`);
      assert.equal(s2Out.stderr.trim(), '', `G3b s2 unexpected stderr: ${s2Out.stderr}`);
      assert.equal(psql(`SELECT id FROM public.venue_photos WHERE media_id = '${M_G3B}';`), vpG3b1, 'G3b must delete vpG3b2 and retain only vpG3b1');
      assert.deepEqual(
        getMediaState(M_G3B),
        { status: 'ready', deletion_status: 'active', outbox_count: 0, outbox_reasons: [] },
        'G3b rolled-back delete must leave surviving ref intact and enqueue 0 outbox jobs'
      );
    } finally {
      await s1.close().catch(() => {});
      await s2.close().catch(() => {});
    }
  }

  // G4: Concurrent Avatar Replacement (A1 -> A2 concurrent with A1 -> A3 & stale A1 reuse)
  {
    const M_AV1 = '34000000-0000-4000-8000-000000000011';
    const M_AV2 = '34000000-0000-4000-8000-000000000012';
    const M_AV3 = '34000000-0000-4000-8000-000000000013';
    insertMedia({ id: M_AV1, ownerId: USER_B, purpose: 'avatar', entityType: 'profile', entityId: USER_B });
    insertMedia({ id: M_AV2, ownerId: USER_B, purpose: 'avatar', entityType: 'profile', entityId: USER_B });
    insertMedia({ id: M_AV3, ownerId: USER_B, purpose: 'avatar', entityType: 'profile', entityId: USER_B });
    psql(`UPDATE public.profiles SET avatar_media_id = '${M_AV1}' WHERE id = '${USER_B}';`);

    const s1 = createInteractivePsqlSession('rhyvia_g4_av1');
    const s2 = createInteractivePsqlSession('rhyvia_g4_av2');
    try {
      s1.send(`
        BEGIN;
        SET LOCAL ROLE authenticated;
        SELECT set_config('request.jwt.claim.sub', '${USER_B}', true);
        UPDATE public.profiles SET avatar_media_id = '${M_AV2}' WHERE id = '${USER_B}';
        SELECT 'G4_S1_LOCKED';
      `);
      await s1.waitForMarker('G4_S1_LOCKED');

      s2.send(`
        BEGIN;
        SET LOCAL ROLE authenticated;
        SELECT set_config('request.jwt.claim.sub', '${USER_B}', true);
        UPDATE public.profiles SET avatar_media_id = '${M_AV3}' WHERE id = '${USER_B}';
        COMMIT;
        SELECT 'G4_S2_DONE';
      `);
      const lockState = await waitForLockWait('rhyvia_g4_av2');
      assert.match(lockState, /^Lock:/, `G4 expected Lock wait on profiles row, got ${lockState}`);

      s1.send(`COMMIT; SELECT 'G4_S1_COMMITTED';`);
      await s1.waitForMarker('G4_S1_COMMITTED');
      await s2.waitForMarker('G4_S2_DONE');
      const s1Out = await s1.close();
      const s2Out = await s2.close();

      assert.equal(s1Out.stderr.trim(), '', `G4 s1 unexpected stderr: ${s1Out.stderr}`);
      assert.equal(s2Out.stderr.trim(), '', `G4 s2 unexpected stderr: ${s2Out.stderr}`);
      assert.equal(psql(`SELECT avatar_media_id FROM public.profiles WHERE id = '${USER_B}';`), M_AV3, 'G4 final avatar must be M_AV3');
      assert.deepEqual(getMediaState(M_AV1), { status: 'pending_delete', deletion_status: 'queued', outbox_count: 1, outbox_reasons: ['replace'] });
      assert.deepEqual(getMediaState(M_AV2), { status: 'pending_delete', deletion_status: 'queued', outbox_count: 1, outbox_reasons: ['replace'] });
      assert.deepEqual(getMediaState(M_AV3), { status: 'ready', deletion_status: 'active', outbox_count: 0, outbox_reasons: [] });

      const staleReuse = await restFetch(`/profiles?id=eq.${USER_B}`, tokens.userB, {
        method: 'PATCH',
        body: { avatar_media_id: M_AV1 },
      });
      assert.equal(staleReuse.status, 400, `G4 stale avatar reuse must fail (400), got ${staleReuse.status}`);
      assert.match(staleReuse.text, /MEDIA_NOT_ACTIVE/);
    } finally {
      await s1.close().catch(() => {});
      await s2.close().catch(() => {});
    }
  }

  // G5: Outbox uniqueness collisions, concurrent non-blocking trigger precheck vs active worker lock, & retry/dead-letter
  {
    const M_OB = '34000000-0000-4000-8000-000000000021';
    insertMedia({ id: M_OB, ownerId: USER_A, purpose: 'venue_photo', entityType: 'venue', entityId: VENUE_1 });
    const vpOb = psql(`
      INSERT INTO public.venue_photos (venue_id, uploaded_by, media_url, media_id, photo_type)
      VALUES ('${VENUE_1}', '${USER_A}', 'https://media-staging.rhyvia.app/ob.jpg', '${M_OB}', 'atmosphere')
      RETURNING id;
    `);
    psql(`DELETE FROM public.venue_photos WHERE id = '${vpOb}';`);
    assert.deepEqual(getMediaState(M_OB), { status: 'pending_delete', deletion_status: 'queued', outbox_count: 1, outbox_reasons: ['entity_delete'] });

    // Direct duplicate active INSERT violates idx_media_deletion_outbox_active_object (23505)
    const dupErr = psql(
      `
      INSERT INTO public.media_deletion_outbox (media_object_id, provider, bucket, object_key, reason, status)
      VALUES ('${M_OB}', 'cloudflare_r2', 'rhyvia-media-staging', 'm/vp/2026/12/${M_OB}/src.jpg', 'user_delete', 'pending');
      `,
      { expectFail: true }
    );
    assert.match(dupErr, /duplicate key value violates unique constraint|idx_media_deletion_outbox_active_object/i);

    // Set max_attempts = 2 on M_OB job, claim attempt 1 -> transient fail -> backoff pending
    const obJobId = psql(`UPDATE public.media_deletion_outbox SET max_attempts = 2 WHERE media_object_id = '${M_OB}' RETURNING id;`);
    const claimed1 = psql(`
      BEGIN;
        SET LOCAL ROLE service_role;
        SELECT id FROM public.claim_media_deletion_jobs(50, 60, 'cloudflare_r2', ARRAY['rhyvia-media-staging']) WHERE id = '${obJobId}';
      COMMIT;
    `);
    assert.equal(claimed1, obJobId, 'G5 must claim M_OB outbox job (attempt 1)');

    const retryState = JSON.parse(
      psql(`
        BEGIN;
          SET LOCAL ROLE service_role;
          SELECT json_build_object('status', status, 'attempts', attempts, 'last_error_code', last_error_code, 'backoff_future', next_attempt_at > now(), 'lease_null', lease_expires_at IS NULL)
          FROM public.complete_media_deletion_job('${obJobId}', false, 'R2_503');
        COMMIT;
      `)
    );
    assert.deepEqual(retryState, { status: 'pending', attempts: 1, last_error_code: 'R2_503', backoff_future: true, lease_null: true });

    // Advance next_attempt_at so attempt 2 is due -> claim attempt 2 -> fail -> dead_letter + media_objects failed
    psql(`UPDATE public.media_deletion_outbox SET next_attempt_at = now() - interval '1 second' WHERE id = '${obJobId}';`);
    const claimed2 = psql(`
      BEGIN;
        SET LOCAL ROLE service_role;
        SELECT id FROM public.claim_media_deletion_jobs(50, 60, 'cloudflare_r2', ARRAY['rhyvia-media-staging']) WHERE id = '${obJobId}';
      COMMIT;
    `);
    assert.equal(claimed2, obJobId, 'G5 must claim M_OB outbox job (attempt 2)');

    const deadState = JSON.parse(
      psql(`
        BEGIN;
          SET LOCAL ROLE service_role;
          SELECT json_build_object('status', status, 'attempts', attempts, 'last_error_code', last_error_code)
          FROM public.complete_media_deletion_job('${obJobId}', false, 'R2_PERM');
        COMMIT;
      `)
    );
    assert.deepEqual(deadState, { status: 'dead_letter', attempts: 2, last_error_code: 'R2_PERM' });
    const failedObj = JSON.parse(
      psql(`SELECT json_build_object('deletion_status', deletion_status, 'failure_code', failure_code) FROM public.media_objects WHERE id = '${M_OB}';`)
    );
    assert.deepEqual(failedObj, { deletion_status: 'failed', failure_code: 'R2_PERM' });

    // Concurrent trigger-side outbox collision & non-blocking precheck:
    // Seed a queued object with an active pending outbox job AND a venue_photo row still attached (simulating
    // markPendingDeleteAndEnqueue before detachMediaFromEntities). Session 1 locks the outbox row via
    // claim_media_deletion_jobs() in an uncommitted txn; Session 2 deletes the venue_photo (firing
    // enqueue_media_deletion_on_entity_delete). Because of the non-blocking NOT EXISTS precheck, Session 2
    // MUST commit immediately WITHOUT blocking on Session 1's outbox row lock and leave exactly 1 outbox row!
    const M_OB_RACE = '34000000-0000-4000-8000-000000000023';
    insertMedia({ id: M_OB_RACE, ownerId: USER_A, purpose: 'venue_photo', entityType: 'venue', entityId: VENUE_1 });
    const vpObRace = psql(`
      INSERT INTO public.venue_photos (venue_id, uploaded_by, media_url, media_id, photo_type)
      VALUES ('${VENUE_1}', '${USER_A}', 'https://media-staging.rhyvia.app/ob-race.jpg', '${M_OB_RACE}', 'atmosphere')
      RETURNING id;
    `);
    const raceOutboxId = psql(`
      UPDATE public.media_objects SET status = 'pending_delete', deletion_status = 'queued' WHERE id = '${M_OB_RACE}';
      INSERT INTO public.media_deletion_outbox (media_object_id, provider, bucket, object_key, reason, status)
      VALUES ('${M_OB_RACE}', 'cloudflare_r2', 'rhyvia-media-staging', 'm/vp/2026/12/${M_OB_RACE}/src.jpg', 'user_delete', 'pending')
      RETURNING id;
    `);

    const sWorker = createInteractivePsqlSession('rhyvia_g5_worker');
    const sTrigger = createInteractivePsqlSession('rhyvia_g5_trigger');
    try {
      sWorker.send(`
        BEGIN;
        SET LOCAL ROLE service_role;
        SELECT id FROM public.claim_media_deletion_jobs(50, 60, 'cloudflare_r2', ARRAY['rhyvia-media-staging']) WHERE id = '${raceOutboxId}';
        SELECT 'G5_WORKER_LOCKED';
      `);
      await sWorker.waitForMarker('G5_WORKER_LOCKED');

      sTrigger.send(`
        BEGIN;
        SET LOCAL ROLE service_role;
        DELETE FROM public.venue_photos WHERE id = '${vpObRace}';
        COMMIT;
        SELECT 'G5_TRIGGER_COMMITTED';
      `);
      await sTrigger.waitForMarker('G5_TRIGGER_COMMITTED', 5000);

      sWorker.send(`COMMIT; SELECT 'G5_WORKER_COMMITTED';`);
      await sWorker.waitForMarker('G5_WORKER_COMMITTED');
      const wOut = await sWorker.close();
      const tOut = await sTrigger.close();

      assert.equal(wOut.stderr.trim(), '', `G5 worker unexpected stderr: ${wOut.stderr}`);
      assert.equal(tOut.stderr.trim(), '', `G5 trigger unexpected stderr: ${tOut.stderr}`);
      assert.ok(wOut.stdout.includes(raceOutboxId), `G5 worker must have claimed exact outbox job ${raceOutboxId}, got stdout=${wOut.stdout}`);
      assert.equal(Number(psql(`SELECT count(*) FROM public.venue_photos WHERE id = '${vpObRace}';`)), 0, 'G5 trigger must have deleted vpObRace');
      assert.equal(Number(psql(`SELECT count(*) FROM public.media_deletion_outbox WHERE media_object_id = '${M_OB_RACE}';`)), 1, 'G5 concurrent trigger + active outbox lock must leave exactly 1 outbox job');
    } finally {
      await sWorker.close().catch(() => {});
      await sTrigger.close().catch(() => {});
    }

    // Terminal completed guard: fresh job succeeds -> late failure callback MUST NOT regress completed status
    const M_OB_OK = '34000000-0000-4000-8000-000000000022';
    insertMedia({ id: M_OB_OK, ownerId: USER_A, purpose: 'venue_photo', entityType: 'venue', entityId: VENUE_1 });
    const vpOk = psql(`
      INSERT INTO public.venue_photos (venue_id, uploaded_by, media_url, media_id, photo_type)
      VALUES ('${VENUE_1}', '${USER_A}', 'https://media-staging.rhyvia.app/ob-ok.jpg', '${M_OB_OK}', 'atmosphere')
      RETURNING id;
    `);
    psql(`DELETE FROM public.venue_photos WHERE id = '${vpOk}';`);
    const okJobId = psql(`SELECT id FROM public.media_deletion_outbox WHERE media_object_id = '${M_OB_OK}';`);
    const claimedOk = psql(`
      BEGIN;
        SET LOCAL ROLE service_role;
        SELECT id FROM public.claim_media_deletion_jobs(50, 60, 'cloudflare_r2', ARRAY['rhyvia-media-staging']) WHERE id = '${okJobId}';
      COMMIT;
    `);
    assert.equal(claimedOk, okJobId, 'G5 must claim M_OB_OK outbox job');
    const done1 = psql(`
      BEGIN;
        SET LOCAL ROLE service_role;
        SELECT status FROM public.complete_media_deletion_job('${okJobId}', true, NULL);
      COMMIT;
    `);
    assert.equal(done1, 'completed');
    const doneLateFail = psql(`
      BEGIN;
        SET LOCAL ROLE service_role;
        SELECT status FROM public.complete_media_deletion_job('${okJobId}', false, 'LATE_ERR');
      COMMIT;
    `);
    assert.equal(doneLateFail, 'completed', 'G5 terminal completed job must ignore late failure callback');
    assert.deepEqual(getMediaState(M_OB_OK), { status: 'deleted', deletion_status: 'deleted', outbox_count: 1, outbox_reasons: ['entity_delete'] });
  }

  // G6 (F-5): Unauthorized cross-user probe MUST NOT block on or lock victim's media_objects row
  {
    const M_F5_VICTIM = '34000000-0000-4000-8000-000000000031';
    insertMedia({ id: M_F5_VICTIM, ownerId: USER_A, purpose: 'avatar', entityType: 'profile', entityId: USER_A });
    const sLock = createInteractivePsqlSession('rhyvia_g6_victim_lock');
    try {
      sLock.send(`
        BEGIN;
        SELECT id FROM public.media_objects WHERE id = '${M_F5_VICTIM}' FOR UPDATE;
        SELECT 'G6_VICTIM_LOCKED';
      `);
      await sLock.waitForMarker('G6_VICTIM_LOCKED');

      const started = Date.now();
      const probe = await restFetch(`/profiles?id=eq.${USER_B}`, tokens.userB, {
        method: 'PATCH',
        body: { avatar_media_id: M_F5_VICTIM },
      });
      const elapsedMs = Date.now() - started;
      assert.equal(probe.status, 403, `G6 unauthorized probe must return 403, got ${probe.status}: ${probe.text}`);
      assert.match(probe.text, /FORBIDDEN_MEDIA_OWNERSHIP/);
      assert.ok(elapsedMs < 2000, `G6 unauthorized probe must NOT block on victim's FOR UPDATE lock (took ${elapsedMs}ms)`);

      sLock.send(`COMMIT; SELECT 'G6_UNLOCKED';`);
      await sLock.waitForMarker('G6_UNLOCKED');
      const lockOut = await sLock.close();
      assert.equal(lockOut.stderr.trim(), '', `G6 lock holder unexpected stderr: ${lockOut.stderr}`);
    } finally {
      await sLock.close().catch(() => {});
    }
  }
  console.log('[media-security] PASS: Matrix G (All 7 real concurrent PostgreSQL interleavings + F-5 non-locking probe + outbox collision/retry/dead-letter verified).');
  console.log('[media-security] ALL MEDIA DELETION AUTH, POSTGREST & CONCURRENCY TESTS PASSED!');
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
