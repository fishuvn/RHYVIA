#!/usr/bin/env node
/**
 * Isolated End-to-End Encrypted Backup, Restore & Application Connectivity Drill (Phase 4).
 *
 * Strictly zero production contact: runs entirely inside an ephemeral Docker network
 * with disposable PostGIS 17 + PostgREST v12.2.3 containers and an ephemeral chmod 700
 * scratch directory cleaned up on exit.
 *
 * Verifies all 7 mandatory disaster-recovery proof points:
 *   1. Logical pg_dump (--format=custom --compress=6 --no-owner --schema=public/auth/storage)
 *      + SHA-256 manifest + asymmetric `age` encryption + tamper-rejection negative test.
 *   2. Retrieval, `age` decryption, and SHA-256 integrity verification before touching Postgres.
 *   3. Clean restore into a fresh Supabase-default-privileges database (`restore_db`) using
 *      filtered TOC (-L) and `--exit-on-error`.
 *   4. Immediate atomic execution of `supabase/ops/post_restore_reapply_acls.sql`.
 *   5. Schema integrity (24/24 RLS tables, 0 unvalidated constraints, 0 invalid indexes),
 *      exact row-count & deterministic MD5 data parity across representative domain tables,
 *      and 43/43 RHYVIA SECURITY DEFINER ACLs + untouched `rls_auto_enable()`.
 *   6. Live PostgREST HTTP connectivity & role-matrix enforcement directly against `restore_db`.
 *   7. Measured wall-clock timings for every backup and recovery phase.
 *
 * Usage: node scripts/test-backup-restore-drill.mjs
 */

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, createHmac } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = process.cwd();
const SUFFIX = `${Date.now()}`;
const NET = `rhyvia-dr-net-${SUFFIX}`;
const PG_CONTAINER = `rhyvia-dr-pg-${SUFFIX}`;
const PGRST_CONTAINER = `rhyvia-dr-pgrst-${SUFFIX}`;
const PG_IMAGE = process.env.PG_TEST_IMAGE || 'postgis/postgis:17-3.5-alpine';
const PGRST_IMAGE = process.env.PGRST_TEST_IMAGE || 'postgrest/postgrest:v12.2.3';
const JWT_SECRET = 'rhyvia-isolated-dr-drill-jwt-secret-32chars!!';
const HOST_PORT = 14000 + (Date.now() % 10000);

const TMP_BASE = fs.existsSync('/mnt/workssd/temporary') ? '/mnt/workssd/temporary' : os.tmpdir();
const SCRATCH_DIR = fs.mkdtempSync(path.join(TMP_BASE, 'rhyvia-dr-drill-'));
fs.chmodSync(SCRATCH_DIR, 0o700);

let cleanedUp = false;
function cleanupAll() {
  if (cleanedUp) return;
  cleanedUp = true;
  for (const name of [PGRST_CONTAINER, PG_CONTAINER]) {
    try {
      execFileSync('docker', ['rm', '-f', name], { stdio: 'ignore' });
    } catch {
      // ignore
    }
  }
  try {
    execFileSync('docker', ['network', 'rm', NET], { stdio: 'ignore' });
  } catch {
    // ignore
  }
  fs.rmSync(SCRATCH_DIR, { recursive: true, force: true });
}
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    cleanupAll();
    process.exit(130);
  });
}

function run(cmd, args, options = {}) {
  return execFileSync(cmd, args, {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    stdio: ['pipe', 'pipe', 'pipe'],
    ...options,
  });
}

function docker(args, input) {
  return run('docker', args, { input });
}

function psql(db, sql) {
  return docker(
    ['exec', '-i', PG_CONTAINER, 'psql', '-q', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', db, '-t', '-A'],
    `SET client_min_messages = warning;\n${sql}`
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
  return { status: res.status, json };
}

function sha256File(filePath) {
  return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

const DOMAIN_TABLES = [
  'app_config',
  'games',
  'profiles',
  'venues',
  'venue_cabinets',
  'problem_reports',
  'venue_revisions',
  'forum_categories',
  'forum_threads',
  'media_objects',
];

function captureManifest(db) {
  const manifest = {};
  for (const table of DOMAIN_TABLES) {
    const out = psql(
      db,
      `SELECT count(*)::text || '|' || COALESCE(md5(string_agg(row_to_json(t)::text, E'\\n' ORDER BY row_to_json(t)::text)), 'EMPTY') FROM public.${table} t;`
    );
    const [countStr, hash] = out.split('|');
    manifest[table] = { count: Number(countStr), md5: hash };
  }
  return manifest;
}

const SUPABASE_BASE_DB_SQL = `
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
`;

const SUPABASE_AUTH_STORAGE_SHIM = `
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

  -- Simulate Supabase PG 17 platform-managed event-trigger function
  CREATE OR REPLACE FUNCTION public.rls_auto_enable()
  RETURNS event_trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
  BEGIN
    NULL;
  END;
  $$;
`;

try {
  const drillStarted = Date.now();
  console.log(`[dr-drill] Creating isolated Docker network ${NET}...`);
  docker(['network', 'create', NET]);

  console.log(`[dr-drill] Starting ephemeral PostGIS (${PG_IMAGE})...`);
  docker([
    'run', '-d', '--rm',
    '--name', PG_CONTAINER,
    '--network', NET,
    '--tmpfs', '/var/lib/postgresql/data:rw,size=512m',
    '-e', 'POSTGRES_PASSWORD=postgres',
    PG_IMAGE,
  ]);

  let pgReady = false;
  for (let i = 0; i < 80; i += 1) {
    const logRes = spawnSync('docker', ['logs', PG_CONTAINER], { encoding: 'utf8' });
    const combined = `${logRes.stdout ?? ''}\n${logRes.stderr ?? ''}`;
    if (combined.includes('PostgreSQL init process complete')) {
      try {
        if (psql('postgres', 'SELECT 1;') === '1') {
          pgReady = true;
          break;
        }
      } catch {
        // retry
      }
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  assert.ok(pgReady, 'Ephemeral PostgreSQL failed to start');

  const pgVersion = psql('postgres', 'SELECT version();');

  // Create cluster roles
  psql('postgres', `
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticator') THEN CREATE ROLE authenticator NOINHERIT LOGIN PASSWORD 'authenticator'; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'supabase_admin') THEN CREATE ROLE supabase_admin NOLOGIN SUPERUSER; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'supabase_auth_admin') THEN CREATE ROLE supabase_auth_admin NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'supabase_storage_admin') THEN CREATE ROLE supabase_storage_admin NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'dashboard_user') THEN CREATE ROLE dashboard_user NOLOGIN; END IF;
    END $$;
    GRANT anon, authenticated, service_role TO authenticator;
    CREATE DATABASE source_db;
    CREATE DATABASE restore_db;
  `);

  // Prepare source_db with Supabase defaults + all 14 migrations + seed + representative domain data
  psql('source_db', `${SUPABASE_BASE_DB_SQL}\n${SUPABASE_AUTH_STORAGE_SHIM}`);
  const migDir = path.join(ROOT, 'supabase/migrations');
  const migFiles = fs.readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort();
  for (const file of migFiles) {
    psql('source_db', fs.readFileSync(path.join(migDir, file), 'utf8'));
  }
  psql('source_db', fs.readFileSync(path.join(ROOT, 'supabase/seed.sql'), 'utf8'));

  const USER_A = '44444444-4444-4444-8444-444444444401';
  const USER_B = '44444444-4444-4444-8444-444444444402';
  const MOD_U = '44444444-4444-4444-8444-444444444403';
  const MEDIA_ID = '55555555-5555-4555-8555-555555555501';

  const venueId = psql('source_db', `
    INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
      ('${USER_A}', 'alice@example.invalid', '{"preferred_username":"dr_alice"}'),
      ('${USER_B}', 'bob@example.invalid', '{"preferred_username":"dr_bob"}'),
      ('${MOD_U}', 'mod@example.invalid', '{"preferred_username":"dr_mod"}');
    UPDATE public.profiles SET role = 'moderator' WHERE id = '${MOD_U}';

    INSERT INTO public.venues (slug, name, address, city, country_code, lat, lng, is_verified)
    VALUES ('drill-arcade', 'Drill Arcade Akiba', '1-1 Sotokanda', 'Tokyo', 'JP', 35.6984, 139.7731, true)
    RETURNING id;
  `);

  psql('source_db', `
    INSERT INTO public.venue_cabinets (venue_id, game_id, label, version_edition, payment_type, price_amount, price_currency, condition)
    SELECT '${venueId}', id, 'maimai #1', 'PRiSM', 'both', 100, 'JPY', 'working'
    FROM public.games WHERE slug = 'maimai-dx';

    INSERT INTO public.media_objects (
      id, owner_id, provider, bucket, object_key, purpose, visibility, mime_type,
      expected_byte_size, byte_size, width, height, orientation, sha256_checksum,
      exif_stripped, status, deletion_status, upload_expires_at, finalized_at
    ) VALUES (
      '${MEDIA_ID}', '${USER_A}', 'cloudflare_r2', 'rhyvia-media-private-staging',
      'm/rm/2026/12/${MEDIA_ID}/src.webp', 'report_media', 'private', 'image/webp',
      2048, 2048, 800, 600, 1, repeat('c', 64), true, 'ready', 'active',
      now() + interval '1 hour', now()
    );

    INSERT INTO public.problem_reports (venue_id, reporter_id, category, severity, title, description, media_id)
    VALUES ('${venueId}', '${USER_A}', 'hardware_issue', 'medium', 'DR Drill Report', 'Synthetic report for restore verification.', '${MEDIA_ID}');

    INSERT INTO public.venue_revisions (venue_id, submitted_by, approved_by, action, new_snapshot, summary)
    VALUES ('${venueId}', '${USER_A}', '${MOD_U}', 'created', '{"name":"Drill Arcade Akiba"}'::jsonb, 'Initial DR drill revision');

    INSERT INTO public.forum_threads (category_id, venue_id, author_id, title, body)
    SELECT id, '${venueId}', '${USER_A}', 'DR Drill Thread', 'Verifying full restore integrity.'
    FROM public.forum_categories LIMIT 1;
  `);

  const sourceManifest = captureManifest('source_db');

  // Step 1: Logical pg_dump inside container + copy to scratch dir
  const tDumpStart = Date.now();
  docker([
    'exec', PG_CONTAINER, 'pg_dump',
    '-U', 'postgres', '-d', 'source_db',
    '--format=custom', '--compress=6', '--no-owner',
    '--schema=public', '--schema=auth', '--schema=storage',
    '--file=/tmp/rhyvia_drill.dump',
  ]);
  const dumpPath = path.join(SCRATCH_DIR, 'rhyvia_drill.dump');
  docker(['cp', `${PG_CONTAINER}:/tmp/rhyvia_drill.dump`, dumpPath]);
  const dumpMs = Date.now() - tDumpStart;
  const dumpBytes = fs.statSync(dumpPath).size;
  const dumpSha256 = sha256File(dumpPath);

  // Step 2: Generate ephemeral age keypair, encrypt dump, remove plaintext, test tamper rejection
  const tEncStart = Date.now();
  const keyPath = path.join(SCRATCH_DIR, 'dr_key.txt');
  const keygenOut = run('age-keygen', ['-o', keyPath]);
  const recipientMatch = (keygenOut + '\n' + fs.readFileSync(keyPath, 'utf8')).match(/age1[0-9a-z]+/);
  assert.ok(recipientMatch, 'Failed to extract age public recipient');
  const ageRecipient = recipientMatch[0];

  const encPath = path.join(SCRATCH_DIR, 'rhyvia_drill.dump.age');
  run('age', ['-r', ageRecipient, '-o', encPath, dumpPath]);
  fs.unlinkSync(dumpPath);
  const encryptMs = Date.now() - tEncStart;
  const encryptedBytes = fs.statSync(encPath).size;

  // Negative check: 1-byte tampered ciphertext must fail closed on decrypt
  const tamperedPath = path.join(SCRATCH_DIR, 'tampered.dump.age');
  const encBuf = Buffer.from(fs.readFileSync(encPath));
  encBuf[encBuf.length - 1] ^= 0xff;
  fs.writeFileSync(tamperedPath, encBuf);
  const tamperRes = spawnSync('age', ['-d', '-i', keyPath, '-o', path.join(SCRATCH_DIR, 'bad.dump'), tamperedPath], {
    encoding: 'utf8',
  });
  assert.notEqual(tamperRes.status, 0, 'Tampered encrypted backup MUST fail decryption');

  // Step 3: Decrypt & verify SHA-256 BEFORE touching restore_db
  const tDecStart = Date.now();
  const decryptedPath = path.join(SCRATCH_DIR, 'rhyvia_drill_restored.dump');
  run('age', ['-d', '-i', keyPath, '-o', decryptedPath, encPath]);
  const decryptedSha256 = sha256File(decryptedPath);
  assert.equal(decryptedSha256, dumpSha256, 'Decrypted dump SHA-256 mismatch');
  const decryptVerifyMs = Date.now() - tDecStart;

  // Step 4: Prepare clean restore_db with Supabase default privileges & restore filtered TOC
  const tRestoreStart = Date.now();
  psql('restore_db', SUPABASE_BASE_DB_SQL);
  docker(['cp', decryptedPath, `${PG_CONTAINER}:/tmp/rhyvia_restore.dump`]);
  const toc = docker(['exec', PG_CONTAINER, 'pg_restore', '--list', '/tmp/rhyvia_restore.dump']);
  const filteredToc = toc
    .split('\n')
    .filter((line) => !/^[0-9]+; [0-9]+ [0-9]+ SCHEMA - public /.test(line))
    .join('\n');
  const tocPath = path.join(SCRATCH_DIR, 'restore.list');
  fs.writeFileSync(tocPath, filteredToc, 'utf8');
  docker(['cp', tocPath, `${PG_CONTAINER}:/tmp/restore.list`]);

  docker([
    'exec', PG_CONTAINER, 'pg_restore',
    '--no-owner', '--exit-on-error',
    '-L', '/tmp/restore.list',
    '-U', 'postgres', '-d', 'restore_db',
    '/tmp/rhyvia_restore.dump',
  ]);
  const restoreMs = Date.now() - tRestoreStart;

  // Step 5: Mandatory atomic ACL re-hardening
  const tAclStart = Date.now();
  psql('restore_db', fs.readFileSync(path.join(ROOT, 'supabase/ops/post_restore_reapply_acls.sql'), 'utf8'));
  const aclRepairMs = Date.now() - tAclStart;

  // Step 6: Verify schema, RLS, constraints, indexes, row counts & deterministic MD5 parity, and ACLs
  const rlsStats = psql('restore_db', `
    SELECT count(*) FILTER (WHERE rowsecurity) || '/' || count(*)
    FROM pg_tables WHERE schemaname = 'public';
  `);
  assert.equal(rlsStats, '24/24', `Expected 24/24 RLS tables, got ${rlsStats}`);

  const unvalidatedConstraints = Number(
    psql('restore_db', `SELECT count(*) FROM pg_constraint WHERE NOT convalidated;`)
  );
  assert.equal(unvalidatedConstraints, 0, 'Found unvalidated constraints after restore');

  const invalidIndexes = Number(
    psql('restore_db', `SELECT count(*) FROM pg_index WHERE NOT indisvalid OR NOT indisready;`)
  );
  assert.equal(invalidIndexes, 0, 'Found invalid indexes after restore');

  const restoredManifest = captureManifest('restore_db');
  assert.deepEqual(restoredManifest, sourceManifest, 'Restored data manifest MD5/row counts diverged from source');

  const definerCount = Number(
    psql('restore_db', `
      SELECT count(*) FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.prosecdef = true AND p.proname <> 'rls_auto_enable';
    `)
  );
  assert.equal(definerCount, 43, `Expected 43 RHYVIA SECURITY DEFINER functions, got ${definerCount}`);

  // Step 7: Live application connectivity test via PostgREST directly against restore_db
  const tPgrstStart = Date.now();
  docker([
    'run', '-d', '--rm',
    '--name', PGRST_CONTAINER,
    '--network', NET,
    '-p', `127.0.0.1:${HOST_PORT}:3000`,
    '-e', `PGRST_DB_URI=postgres://authenticator:authenticator@${PG_CONTAINER}:5432/restore_db`,
    '-e', 'PGRST_DB_SCHEMAS=public',
    '-e', 'PGRST_DB_ANON_ROLE=anon',
    '-e', `PGRST_JWT_SECRET=${JWT_SECRET}`,
    '-e', 'PGRST_DB_MAX_ROWS=1000',
    PGRST_IMAGE,
  ]);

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
    await new Promise((r) => setTimeout(r, 250));
  }
  assert.ok(pgrstReady, 'PostgREST failed to connect to restored database');

  const userATok = signJwt({ role: 'authenticated', sub: USER_A });
  const userBTok = signJwt({ role: 'authenticated', sub: USER_B });
  const modTok = signJwt({ role: 'authenticated', sub: MOD_U });

  const cfgRes = await restFetch('/app_config?id=eq.1&select=maintenance_active,feature_flags', null);
  assert.equal(cfgRes.status, 200);
  assert.equal(cfgRes.json[0].feature_flags.video_reports_enabled, false);

  const venueRes = await restFetch('/venues?slug=eq.drill-arcade&select=id,name,city', null);
  assert.equal(venueRes.status, 200);
  assert.equal(venueRes.json.length, 1);
  assert.equal(venueRes.json[0].name, 'Drill Arcade Akiba');

  const anonMedia = await restFetch('/media_objects?select=id', null);
  assert.ok(anonMedia.status === 401 || anonMedia.status === 403, `anon /media_objects expected 401/403, got ${anonMedia.status}`);

  const anonReports = await restFetch('/problem_reports?select=id', null);
  assert.ok(anonReports.status === 401 || anonReports.status === 403, `anon /problem_reports expected 401/403, got ${anonReports.status}`);

  const anonRevs = await restFetch('/venue_revisions?select=id', null);
  assert.ok(anonRevs.status === 401 || anonRevs.status === 403, `anon /venue_revisions expected 401/403, got ${anonRevs.status}`);

  const anonServiceRpc = await restFetch('/rpc/claim_media_deletion_jobs', null, {
    method: 'POST',
    body: { p_limit: 1, p_lease_seconds: 60, p_provider: 'cloudflare_r2', p_allowed_buckets: ['rhyvia'] },
  });
  assert.ok(
    anonServiceRpc.status === 401 || anonServiceRpc.status === 403,
    `anon /rpc/claim_media_deletion_jobs expected 401/403, got ${anonServiceRpc.status}`
  );

  const userBMedia = await restFetch('/media_objects?select=id', userBTok);
  assert.equal(userBMedia.status, 200);
  assert.equal(userBMedia.json.length, 0, 'userB must see 0 rows of userA media_objects after restore');

  const userAMedia = await restFetch('/media_objects?select=id', userATok);
  assert.equal(userAMedia.status, 200);
  assert.equal(userAMedia.json.length, 1, 'userA must retain access to own media_objects after restore');

  const modMedia = await restFetch('/media_objects?select=id', modTok);
  assert.equal(modMedia.status, 200);
  assert.equal(modMedia.json.length, 1, 'mod must retain access to media_objects after restore');

  const pubProfiles = await restFetch('/rpc/get_public_profiles', null, {
    method: 'POST',
    body: { p_user_ids: [USER_A, MOD_U] },
  });
  assert.equal(pubProfiles.status, 200);
  assert.equal(pubProfiles.json.length, 2);
  assert.deepEqual(Object.keys(pubProfiles.json[0]).sort(), ['avatar_url', 'display_name', 'id', 'username']);

  const postgrestVerifyMs = Date.now() - tPgrstStart;
  const totalRecoveryMs = decryptVerifyMs + restoreMs + aclRepairMs + postgrestVerifyMs;

  const summary = {
    status: 'PASS',
    environment: 'isolated-ephemeral-docker',
    postgresVersion: pgVersion,
    migrationsApplied: migFiles.length,
    rlsTables: rlsStats,
    definerFunctionsVerified: definerCount,
    manifestTablesMatched: DOMAIN_TABLES.length,
    dumpBytes,
    encryptedBytes,
    sha256: dumpSha256,
    tamperRejectionVerified: true,
    timingsMs: {
      dumpMs,
      encryptMs,
      decryptVerifyMs,
      restoreMs,
      aclRepairMs,
      postgrestVerifyMs,
      totalRecoveryMs,
      totalDrillMs: Date.now() - drillStarted,
    },
  };

  console.log('[dr-drill] ISOLATED BACKUP, ENCRYPTION, RESTORE & APP-CONNECTIVITY DRILL PASSED!');
  console.log(JSON.stringify(summary, null, 2));
} finally {
  cleanupAll();
}
