import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '../..');
const MIGRATIONS_DIR = path.join(ROOT, 'supabase/migrations');

function readSql(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

describe('Supabase migrations, RLS, RPCs, rollback & seed invariants', () => {
  const expectedCoreTables = [
    'profiles',
    'games',
    'venues',
    'venue_cabinets',
    'problem_reports',
    'venue_change_requests',
    'venue_revisions',
    'forum_categories',
    'forum_threads',
    'forum_posts',
    'forum_votes',
    'content_flags',
    'songs',
    'song_charts',
  ];

  const expectedRpcs = [
    'search_nearby_venues',
    'get_venues_in_bounds',
    'confirm_cabinet_working',
    'approve_venue_change_request',
    'reject_venue_change_request',
    'mod_update_venue',
    'set_venue_verified',
    'revert_venue_revision',
    'set_user_ban',
    'search_songs',
  ];

  const expectedGameSlugs = [
    'maimai-dx',
    'chunithm',
    'ongeki',
    'sound-voltex',
    'ddr',
    'beatmania-iidx',
    'taiko-no-tatsujin',
    'pump-it-up',
    'wacca',
    'jubeat',
    'popn-music',
    'gitadora',
    'groove-coaster',
    'dancerush-stardom',
  ];

  const expectedForumCategorySlugs = [
    'general',
    'arcade-hunting',
    'hardware-tech',
    'events-meetups',
    'site-feedback',
  ];

  it('defines all 14 canonical tables across migrations and enables RLS on every created table', () => {
    const m1 = readSql('supabase/migrations/202611290001_extensions_and_core.sql');
    const m2 = readSql('supabase/migrations/202611290002_forum_and_songs.sql');
    const m3 = readSql('supabase/migrations/202611290003_rls_and_rpcs.sql');
    const allSchema = `${m1}\n${m2}`;

    for (const table of expectedCoreTables) {
      const createRe = new RegExp(`CREATE TABLE(?: IF NOT EXISTS)?\\s+(?:public\\.)?${table}\\b`, 'i');
      expect(allSchema, `Missing CREATE TABLE for ${table}`).toMatch(createRe);
    }

    const createdTables = [...allSchema.matchAll(/CREATE TABLE(?: IF NOT EXISTS)?\s+(?:public\.)?([a-z_]+)/gi)].map(
      (m) => m[1]
    );
    expect(createdTables.length).toBeGreaterThanOrEqual(14);

    for (const table of createdTables) {
      const rlsRe = new RegExp(
        `ALTER TABLE\\s+(?:public\\.)?${table}\\s+ENABLE ROW LEVEL SECURITY`,
        'i'
      );
      expect(m3, `Missing ENABLE ROW LEVEL SECURITY on ${table}`).toMatch(rlsRe);
    }
  });

  it('enforces all 10 RPCs and hardened security, immutability, antimeridian, concurrency, and grant invariants', () => {
    const m1 = readSql('supabase/migrations/202611290001_extensions_and_core.sql');
    const m2 = readSql('supabase/migrations/202611290002_forum_and_songs.sql');
    const m3 = readSql('supabase/migrations/202611290003_rls_and_rpcs.sql');
    const allMigrations = `${m1}\n${m2}\n${m3}`;

    for (const rpc of expectedRpcs) {
      const fnRe = new RegExp(`CREATE OR REPLACE FUNCTION\\s+(?:public\\.)?${rpc}\\s*\\(`, 'i');
      expect(m3, `Missing RPC ${rpc}`).toMatch(fnRe);
    }

    // Every SECURITY DEFINER function across all migrations must pin search_path = public, extensions, pg_temp
    const definerBlocks = allMigrations.split(/CREATE OR REPLACE FUNCTION/i).slice(1);
    let definerCount = 0;
    for (const block of definerBlocks) {
      const header = block.split(/AS\s+\$\$/i)[0] ?? '';
      if (/SECURITY DEFINER/i.test(header)) {
        definerCount += 1;
        expect(header, 'SECURITY DEFINER function missing explicit search_path + pg_temp').toMatch(
          /SET\s+search_path\s*=\s*public,\s*extensions,\s*pg_temp/i
        );
      }
    }
    expect(definerCount).toBeGreaterThanOrEqual(13);

    // Immutable PK guards across all guarded tables
    for (const guardFn of [
      'guard_profile_update',
      'guard_venue_cabinet_update',
      'guard_problem_report_update',
      'guard_forum_thread_update',
      'guard_forum_post_update',
    ]) {
      const fnMatch = m3.match(new RegExp(`CREATE OR REPLACE FUNCTION\\s+public\\.${guardFn}\\([\\s\\S]*?\\$\\$;`, 'i'));
      expect(fnMatch, `Missing ${guardFn}`).not.toBeNull();
      expect(fnMatch?.[0]).toMatch(/NEW\.id\s+IS\s+DISTINCT\s+FROM\s+OLD\.id/i);
      expect(fnMatch?.[0]).toMatch(/IMMUTABLE_PRIMARY_KEY/);
    }

    // Server-enforced timestamps on INSERT across user-created tables
    for (const table of ['forum_threads', 'forum_posts', 'problem_reports', 'venue_change_requests', 'content_flags']) {
      expect(m3, `Missing server timestamp trigger on ${table}`).toMatch(
        new RegExp(`BEFORE INSERT ON\\s+public\\.${table}[\\s\\S]*?enforce_server_timestamps`, 'i')
      );
    }

    // Cross-venue cabinet guard + audited GUC
    expect(m3).toMatch(/app\.audited_cabinet_rpc/);
    expect(m3).toMatch(/IMMUTABLE_CABINET_OWNERSHIP/);

    // service_role preserved in EXECUTE grants
    expect(m3).toMatch(/GRANT EXECUTE ON FUNCTION public\.search_nearby_venues[\s\S]*?service_role/i);
    expect(m3).toMatch(/GRANT EXECUTE ON FUNCTION public\.get_venues_in_bounds[\s\S]*?service_role/i);
    expect(m3).toMatch(/GRANT EXECUTE ON FUNCTION public\.search_songs[\s\S]*?service_role/i);
    expect(m3).toMatch(/GRANT EXECUTE ON FUNCTION public\.is_admin\(\)[\s\S]*?service_role/i);

    // Antimeridian split on normalized longitudes + NaN/Infinity & full-globe handling
    expect(m3).toMatch(/v_min_lng\s*>\s*v_max_lng/i);
    expect(m3).toMatch(/\(p_max_lng\s*-\s*p_min_lng\)\s*>=\s*360\.0/i);
    expect(m3).toMatch(/'NaN'::double precision/i);

    // Optimistic concurrency, payload size bound, array length bound, cabinet not found, slug retry
    expect(m1).toMatch(/pg_column_size\(payload\)\s*<=\s*65536/i);
    expect(m3).toMatch(/base_revision_id/i);
    expect(m3).toMatch(/STALE_REVISION/);
    expect(m3).toMatch(/CABINET_NOT_FOUND/);
    expect(m3).toMatch(/PAYLOAD_TOO_LARGE/);
    expect(m3).toMatch(/WHEN unique_violation THEN/i);

    // content_flags target existence checks
    const flagsPolicy = m3.match(/CREATE POLICY content_flags_insert_auth[\s\S]*?;/i)?.[0] ?? '';
    expect(flagsPolicy).toMatch(/public\.forum_threads/i);
    expect(flagsPolicy).toMatch(/public\.forum_posts/i);
    expect(flagsPolicy).toMatch(/public\.problem_reports/i);

    // Self-ban guard in set_user_ban
    expect(m3).toMatch(/auth\.uid\(\)\s*=\s*p_target_user_id/i);

    // working_only excludes open high-severity reports
    expect(m3).toMatch(/condition\s*=\s*'working'/i);
    expect(m3).toMatch(/severity\s*=\s*'high'/i);

    // forum_threads updated_at trigger scoped to content columns
    expect(m2).toMatch(/BEFORE UPDATE OF category_id, venue_id, game_id, title, body ON public\.forum_threads/i);

    // problem_reports resolved_at stamped server-side on transition to resolved
    expect(m3).toMatch(/NEW\.resolved_at\s*:=\s*now\(\)/i);

    // venue_revisions immutability: no UPDATE or DELETE policies for public/users
    expect(m3).not.toMatch(/CREATE POLICY.*ON\s+(?:public\.)?venue_revisions\s+FOR\s+(?:UPDATE|DELETE)/i);
  });

  it('seeds exactly the 14 canonical games and 5 forum categories with zero venues', () => {
    const seed = readSql('supabase/seed.sql');

    expect(seed).not.toMatch(/INSERT\s+INTO\s+(?:public\.)?venues\b/i);

    for (const slug of expectedGameSlugs) {
      expect(seed, `Missing game slug ${slug}`).toContain(`'${slug}'`);
    }
    for (const slug of expectedForumCategorySlugs) {
      expect(seed, `Missing forum category slug ${slug}`).toContain(`'${slug}'`);
    }

    const gamesSection = seed.split(/INSERT\s+INTO\s+(?:public\.)?forum_categories/i)[0];
    const gameMatches = [...gamesSection.matchAll(/\(\s*'([a-z0-9-]+)'\s*,/g)].map((m) => m[1]);
    expect(gameMatches).toEqual(expectedGameSlugs);

    const categoriesSection = seed.split(/INSERT\s+INTO\s+(?:public\.)?forum_categories/i)[1] ?? '';
    const categoryMatches = [...categoriesSection.matchAll(/\(\s*'([a-z0-9-]+)'\s*,/g)].map((m) => m[1]);
    expect(categoryMatches).toEqual(expectedForumCategorySlugs);
  });

  it('provides an ordered rollback script dropping RPCs, triggers/guards, and tables safely', () => {
    const rollback = readSql('supabase/rollback.sql');
    expect(rollback).toMatch(/DROP FUNCTION IF EXISTS/i);
    expect(rollback).toMatch(/DROP TABLE IF EXISTS/i);
    for (const table of expectedCoreTables) {
      expect(rollback, `Rollback missing table ${table}`).toMatch(
        new RegExp(`DROP TABLE IF EXISTS\\s+(?:public\\.)?${table}\\b`, 'i')
      );
    }
    for (const rpc of expectedRpcs) {
      expect(rollback, `Rollback missing RPC ${rpc}`).toMatch(
        new RegExp(`DROP FUNCTION IF EXISTS\\s+(?:public\\.)?${rpc}\\b`, 'i')
      );
    }
    for (const helper of [
      'enforce_server_timestamps',
      'guard_profile_update',
      'guard_venue_cabinet_update',
      'guard_problem_report_update',
      'guard_problem_report_media_update',
      'validate_venue_photo_cabinet',
      'sync_approved_venue_photos',
      'guard_forum_thread_update',
      'guard_forum_post_update',
    ]) {
      expect(rollback, `Rollback missing helper ${helper}`).toMatch(
        new RegExp(`DROP FUNCTION IF EXISTS\\s+(?:public\\.)?${helper}\\b`, 'i')
      );
    }
    expect(rollback).toMatch(/DROP TABLE IF EXISTS\s+(?:public\.)?venue_photos\b/i);
    const files = fs.readdirSync(MIGRATIONS_DIR).sort();
    expect(files).toEqual([
      '202611290001_extensions_and_core.sql',
      '202611290002_forum_and_songs.sql',
      '202611290003_rls_and_rpcs.sql',
      '202611300001_media_attachments.sql',
      '202612010001_mobile_readiness.sql',
      '202612010002_notifications_v1.sql',
      '202612020001_m3_venue_discovery.sql',
    ]);
  });

  it('enforces M0 mobile readiness, atomic rate limits, idempotency, notifications RLS, and rollback invariants', () => {
    const m5 = readSql('supabase/migrations/202612010001_mobile_readiness.sql');
    const m6 = readSql('supabase/migrations/202612010002_notifications_v1.sql');
    const m0Down = readSql('supabase/rollbacks/20261201_mobile_readiness_down.sql');
    const fullRollback = readSql('supabase/rollback.sql');
    const combinedM0 = `${m5}\n${m6}`;

    // 1. Every new M0 table has RLS enabled
    const newTables = [
      'rate_limit_buckets',
      'app_config',
      'notifications',
      'notification_preferences',
      'device_push_tokens',
      'notification_deliveries',
    ];
    for (const table of newTables) {
      expect(combinedM0, `Missing CREATE TABLE ${table}`).toMatch(
        new RegExp(`CREATE TABLE IF NOT EXISTS\\s+public\\.${table}\\b`, 'i')
      );
      expect(combinedM0, `Missing ENABLE ROW LEVEL SECURITY on ${table}`).toMatch(
        new RegExp(`ALTER TABLE\\s+public\\.${table}\\s+ENABLE ROW LEVEL SECURITY`, 'i')
      );
    }

    // Server-only tables must have ZERO client policies
    expect(combinedM0).not.toMatch(/CREATE POLICY.*ON\s+public\.rate_limit_buckets/i);
    expect(combinedM0).not.toMatch(/CREATE POLICY.*ON\s+public\.notification_deliveries/i);

    // 2. Every SECURITY DEFINER function in M0 pins search_path = public, extensions, pg_temp
    const definerBlocks = combinedM0.split(/CREATE OR REPLACE FUNCTION/i).slice(1);
    let m0DefinerCount = 0;
    for (const block of definerBlocks) {
      const header = block.split(/AS\s+\$\$/i)[0] ?? '';
      if (/SECURITY DEFINER/i.test(header)) {
        m0DefinerCount += 1;
        expect(header, 'M0 SECURITY DEFINER missing pinned search_path + pg_temp').toMatch(
          /SET\s+search_path\s*=\s*public,\s*extensions,\s*pg_temp/i
        );
      }
    }
    expect(m0DefinerCount).toBeGreaterThanOrEqual(16);

    // 3. All 6 user-authored FKs relaxed to ON DELETE SET NULL for account-delete
    for (const fkTable of [
      'problem_reports',
      'venue_change_requests',
      'venue_photos',
      'forum_threads',
      'forum_posts',
      'content_flags',
    ]) {
      expect(m5, `Missing ON DELETE SET NULL on ${fkTable}`).toMatch(
        new RegExp(`ALTER TABLE\\s+public\\.${fkTable}[\\s\\S]*?ON DELETE SET NULL`, 'i')
      );
    }

    // 4. Atomic concurrency-safe rate limiting + idempotent retry skip
    expect(m5).toMatch(/pg_advisory_xact_lock/i);
    expect(m5).toMatch(/ON CONFLICT \(user_id, action, bucket_start\)/i);
    expect(m5).toMatch(/USING ERRCODE = 'P0001'/i);
    expect(m5).toMatch(/v_is_duplicate/i);
    for (const idempTable of [
      'problem_reports',
      'venue_change_requests',
      'venue_photos',
      'forum_threads',
      'forum_posts',
    ]) {
      expect(m5, `Missing client_request_id unique index on ${idempTable}`).toMatch(
        new RegExp(`idx_${idempTable}_idempotency`, 'i')
      );
    }

    // 5. All 5 new atomic RPCs + 2 client notification RPCs + 3 internal worker RPCs
    for (const rpc of [
      'toggle_forum_vote',
      'mod_update_problem_report',
      'mod_resolve_content_flag',
      'mod_upsert_song',
      'mod_upsert_game',
      'register_push_token',
      'mark_all_notifications_read',
      'enqueue_notification',
      'claim_notification_deliveries',
      'complete_notification_delivery',
    ]) {
      expect(combinedM0, `Missing M0 RPC ${rpc}`).toMatch(
        new RegExp(`CREATE OR REPLACE FUNCTION\\s+public\\.${rpc}\\s*\\(`, 'i')
      );
      expect(m0Down, `M0 down script missing DROP FUNCTION ${rpc}`).toMatch(
        new RegExp(`DROP FUNCTION IF EXISTS\\s+public\\.${rpc}\\b`, 'i')
      );
      expect(fullRollback, `Full rollback missing DROP FUNCTION ${rpc}`).toMatch(
        new RegExp(`DROP FUNCTION IF EXISTS\\s+public\\.${rpc}\\b`, 'i')
      );
    }

    // 6. Push notification concurrency, dedupe, mention cap, hourly push cap, token cap, ban purge
    expect(m6).toMatch(/FOR UPDATE OF d SKIP LOCKED/i);
    expect(m6).toMatch(/lease_expires_at/i);
    expect(m6).toMatch(/idx_notifications_dedupe/i);
    expect(m6).toMatch(/LIMIT 5/i);
    expect(m6).toMatch(/v_recent_pushes >= 15/i);
    expect(m6).toMatch(/OFFSET 10/i);
    expect(m6).toMatch(/DELETE FROM public\.device_push_tokens WHERE user_id = NEW\.id/i);
    expect(m6).toMatch(/IMMUTABLE_NOTIFICATION_FIELDS/i);

    // 7. M0 down script explicitly warns about irreversible account deletion / FK behavior
    expect(m0Down).toMatch(/IRREVERSIBLE/i);
    for (const table of newTables) {
      expect(m0Down).toMatch(new RegExp(`DROP TABLE IF EXISTS\\s+public\\.${table}\\b`, 'i'));
      expect(fullRollback).toMatch(new RegExp(`DROP TABLE IF EXISTS\\s+public\\.${table}\\b`, 'i'));
    }
  });

  it('enforces M3 cabinet-aware venue discovery migration, SECURITY INVOKER, and paired rollback invariants', () => {
    const m3 = readSql('supabase/migrations/202612020001_m3_venue_discovery.sql');
    const m3Down = readSql('supabase/rollbacks/20261202_m3_venue_discovery_down.sql');
    const fullRollback = readSql('supabase/rollback.sql');

    // Both extended RPCs stay SECURITY INVOKER with pinned search_path and unified omitted-status default
    const m3Blocks = m3.split(/CREATE OR REPLACE FUNCTION/i).slice(1);
    expect(m3Blocks).toHaveLength(2);
    for (const block of m3Blocks) {
      const header = block.split(/AS\s+\$\$/i)[0] ?? '';
      expect(header).toMatch(/SECURITY INVOKER/i);
      expect(header).not.toMatch(/SECURITY DEFINER/i);
      expect(header).toMatch(/SET\s+search_path\s*=\s*public,\s*extensions,\s*pg_temp/i);
      expect(header).toMatch(/p_status\s+text\s+DEFAULT\s+NULL/i);
      expect(block).toContain("WHEN p_status IS NULL THEN v.status <> 'permanently_closed'");
      expect(block).toContain("WHEN p_status = 'all' THEN true");
      expect(block).toContain('ELSE v.status = p_status');
    }

    // M3 fields, filters, validation, and truncation metadata
    for (const token of [
      'verified_at timestamptz',
      'last_inventory_confirmed_at timestamptz',
      'total_cabinet_count integer',
      'inventory_status text',
      'total_in_bounds bigint',
      'p_min_cabinets integer DEFAULT 0',
      'p_status text DEFAULT NULL',
      'p_limit integer DEFAULT 500',
      'INVALID_MIN_CABINETS',
      'INVALID_STATUS',
      'count(*) OVER () AS total_in_bounds',
      "WHEN v.is_verified THEN 'zero_confirmed'",
    ]) {
      expect(m3, `M3 migration missing "${token}"`).toContain(token);
    }

    // Least-privilege execute grants on both M3 signatures
    expect(m3).toMatch(/REVOKE ALL ON FUNCTION public\.search_nearby_venues[\s\S]*?FROM PUBLIC/i);
    expect(m3).toMatch(/GRANT EXECUTE ON FUNCTION public\.search_nearby_venues[\s\S]*?TO anon, authenticated, service_role/i);
    expect(m3).toMatch(/REVOKE ALL ON FUNCTION public\.get_venues_in_bounds[\s\S]*?FROM PUBLIC/i);
    expect(m3).toMatch(/GRANT EXECUTE ON FUNCTION public\.get_venues_in_bounds[\s\S]*?TO anon, authenticated, service_role/i);

    // Paired down migration drops M3 signatures and restores pre-M3 202611290003 RPCs
    expect(m3Down).toMatch(/DROP FUNCTION IF EXISTS public\.search_nearby_venues/i);
    expect(m3Down).toMatch(/DROP FUNCTION IF EXISTS public\.get_venues_in_bounds/i);
    expect(m3Down).toMatch(/CREATE OR REPLACE FUNCTION public\.search_nearby_venues/i);
    expect(m3Down).toMatch(/CREATE OR REPLACE FUNCTION public\.get_venues_in_bounds/i);
    expect(m3Down).toMatch(/SECURITY INVOKER/i);

    // Full rollback drops M3 11-argument signatures cleanly
    expect(fullRollback).toMatch(
      /DROP FUNCTION IF EXISTS public\.get_venues_in_bounds\([\s\S]*?text,\s*integer,\s*integer\s*\)/i
    );
    expect(fullRollback).toMatch(
      /DROP FUNCTION IF EXISTS public\.search_nearby_venues\([\s\S]*?integer,\s*integer,\s*integer\s*\)/i
    );
  });
});
