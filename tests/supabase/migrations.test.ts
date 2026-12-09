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
      '202612020002_harden_rpc_execute_grants.sql',
      '202612020003_m8_media_infrastructure.sql',
      '202612030001_gate_e1_security_hardening.sql',
      '202612040001_gate_e2_shield_privacy_rls.sql',
      '202612040002_gate_e2_3_outbox_bucket_scoping.sql',
      '202612040003_gate_e_media_deletion_auth_hardening.sql',
      '202612050001_gate_e_a3_public_privacy_hardening.sql',
      '202612080001_gate_e_atomic_admin_delete_reservation.sql',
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

  it('enforces complete SECURITY DEFINER classification, least-privilege EXECUTE grants, pinned search_path, and internal role guards', () => {
    const migrationFiles = fs.readdirSync(MIGRATIONS_DIR).sort();
    const allSql = migrationFiles.map((f) => readSql(`supabase/migrations/${f}`)).join('\n');
    const hardeningSql = readSql('supabase/migrations/202612020002_harden_rpc_execute_grants.sql');
    const hardeningDown = readSql('supabase/rollbacks/20261202_harden_rpc_execute_grants_down.sql');

    // Canonical classification of every RHYVIA-owned SECURITY DEFINER function in public
    const serviceOnlyRpcs = [
      'claim_notification_deliveries',
      'complete_notification_delivery',
      'enqueue_notification',
      'consume_rate_limit',
      'claim_media_deletion_jobs',
      'complete_media_deletion_job',
      'reserve_account_deletion',
      'mark_account_deletion_in_flight',
      'release_account_deletion_reservation',
      'finalize_account_deletion_reservation',
      'recover_stale_account_deletion_reservation',
    ];
    const internalTriggerFns = [
      'acquire_admin_deletion_guard_lock',
      'enforce_write_rate_limit',
      'guard_entity_media_attach',
      'guard_last_active_admin_delete',
      'guard_last_active_admin_mutation',
      'guard_problem_report_media_update',
      'handle_new_user',
      'notify_on_forum_post',
      'notify_on_problem_report_update',
      'notify_on_profile_security_change',
      'notify_on_venue_change_decision',
      'sync_approved_venue_photos',
      'sync_thread_reply_stats',
      'validate_venue_photo_cabinet',
      'enqueue_media_deletion_on_entity_delete',
    ];
    const authenticatedOnlyFns = [
      'confirm_cabinet_working',
      'toggle_forum_vote',
      'register_push_token',
      'mark_all_notifications_read',
      'current_user_role',
      'is_not_banned',
      'is_admin',
      'is_flaggable_problem_report',
    ];
    const modAdminFns = [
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
    ];
    const publicByDesignFns = [
      'is_mod_or_admin',
      'get_public_profiles',
      'get_public_venue_problem_reports',
      'get_recent_public_problem_reports',
      'get_public_venue_revisions',
      'venue_open_report_count',
      'cabinet_has_open_high_report',
    ];

    const expectedAllDefiners = new Set([
      ...serviceOnlyRpcs,
      ...internalTriggerFns,
      ...authenticatedOnlyFns,
      ...modAdminFns,
      ...publicByDesignFns,
    ]);

    // 1. Parse final definition of EVERY SECURITY DEFINER function across all migrations
    const finalDefs = new Map<string, { header: string; body: string }>();
    for (const block of allSql.split(/CREATE OR REPLACE FUNCTION\s+/i).slice(1)) {
      const [header = '', rest = ''] = block.split(/AS\s+\$\$/i);
      const body = rest.split(/\$\$;/)[0] ?? '';
      const nameMatch = header.match(/^(?:public\.)?([a-z_]+)\s*\(/i);
      if (!nameMatch) continue;
      const fnName = nameMatch[1].toLowerCase();
      if (/SECURITY DEFINER/i.test(header)) {
        finalDefs.set(fnName, { header, body });
      } else {
        finalDefs.delete(fnName);
      }
    }

    // Fail if any new SECURITY DEFINER function is added without explicit classification & grant review
    expect([...finalDefs.keys()].sort()).toEqual([...expectedAllDefiners].sort());

    // 2. Every SECURITY DEFINER function must pin search_path = public, extensions, pg_temp
    for (const [fnName, def] of finalDefs.entries()) {
      expect(def.header, `SECURITY DEFINER function ${fnName} missing pinned search_path + pg_temp`).toMatch(
        /SET\s+search_path\s*=\s*public,\s*extensions,\s*pg_temp/i
      );
    }

    // 3. Service-role-only RPCs & internal triggers MUST revoke PUBLIC, anon, authenticated and grant ONLY service_role
    const grantSources = `${hardeningSql}\n${readSql('supabase/migrations/202612020003_m8_media_infrastructure.sql')}\n${readSql('supabase/migrations/202612040003_gate_e_media_deletion_auth_hardening.sql')}\n${readSql('supabase/migrations/202612080001_gate_e_atomic_admin_delete_reservation.sql')}`;
    for (const fn of [...serviceOnlyRpcs, ...internalTriggerFns]) {
      expect(
        grantSources,
        `Service-only function ${fn} must revoke EXECUTE from PUBLIC, anon, authenticated`
      ).toMatch(
        new RegExp(`REVOKE ALL ON FUNCTION public\\.${fn}\\([^)]*\\) FROM PUBLIC,\\s*anon,\\s*authenticated;`, 'i')
      );
      expect(grantSources, `Service-only function ${fn} must grant EXECUTE only to service_role`).toMatch(
        new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${fn}\\([^)]*\\) TO service_role;`, 'i')
      );
      expect(grantSources, `Service-only function ${fn} must never grant EXECUTE to anon or authenticated`).not.toMatch(
        new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${fn}\\([^)]*\\) TO[^;]*\\b(?:anon|authenticated)\\b`, 'i')
      );
    }

    // 4. Authenticated-only & Mod/Admin-only functions MUST revoke PUBLIC and anon, and preserve authenticated + service_role
    const authGrantSources = `${hardeningSql}\n${readSql('supabase/migrations/202612040001_gate_e2_shield_privacy_rls.sql')}`;
    for (const fn of [...authenticatedOnlyFns, ...modAdminFns]) {
      expect(authGrantSources, `Function ${fn} must revoke EXECUTE from PUBLIC, anon`).toMatch(
        new RegExp(`REVOKE ALL ON FUNCTION public\\.${fn}\\([^)]*\\) FROM PUBLIC,\\s*anon;`, 'i')
      );
      expect(authGrantSources, `Function ${fn} must grant EXECUTE to authenticated, service_role`).toMatch(
        new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${fn}\\([^)]*\\) TO authenticated,\\s*service_role;`, 'i')
      );
      expect(authGrantSources, `Function ${fn} must never grant EXECUTE to anon`).not.toMatch(
        new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${fn}\\([^)]*\\) TO[^;]*\\banon\\b`, 'i')
      );
    }

    // 5. Public-by-design RLS helper is_mod_or_admin() retains anon, authenticated, service_role (never PUBLIC)
    expect(hardeningSql).toMatch(/REVOKE ALL ON FUNCTION public\.is_mod_or_admin\(\) FROM PUBLIC;/i);
    expect(hardeningSql).toMatch(
      /GRANT EXECUTE ON FUNCTION public\.is_mod_or_admin\(\) TO anon,\s*authenticated,\s*service_role;/i
    );

    // 6. All 11 service-only RPCs enforce database-execution-context internal role guards (not JWT claim strings)
    for (const fn of serviceOnlyRpcs) {
      const def = finalDefs.get(fn);
      expect(def, `Missing final definition for ${fn}`).toBeDefined();
      expect(def?.body, `${fn} missing current_setting('role', true) check`).toContain(
        "current_setting('role', true)"
      );
      expect(def?.body, `${fn} missing service_role check`).toContain("'service_role'");
      expect(def?.body, `${fn} missing session_user owner check`).toContain('session_user');
      expect(def?.body, `${fn} missing 42501 FORBIDDEN exception`).toMatch(
        /RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501'/i
      );
      expect(def?.body, `${fn} must not rely on user-controlled request.jwt.claims`).not.toMatch(
        /request\.jwt\.claim/i
      );
    }

    // Trigger-callable helpers check pg_trigger_depth() > 0; worker-only RPCs do not allow triggers
    expect(finalDefs.get('enqueue_notification')?.body).toContain('pg_trigger_depth() > 0');
    expect(finalDefs.get('consume_rate_limit')?.body).toContain('pg_trigger_depth() > 0');
    expect(finalDefs.get('consume_rate_limit')?.body).toContain('PG_CONTEXT');
    expect(finalDefs.get('claim_notification_deliveries')?.body).not.toContain('pg_trigger_depth()');
    expect(finalDefs.get('complete_notification_delivery')?.body).not.toContain('pg_trigger_depth()');

    // 7. All authenticated & mod/admin RPCs retain internal auth.uid()/role checks
    for (const fn of ['confirm_cabinet_working', 'toggle_forum_vote', 'register_push_token', 'mark_all_notifications_read']) {
      expect(finalDefs.get(fn)?.body, `${fn} missing auth.uid() guard`).toContain('auth.uid()');
    }
    for (const fn of [
      'approve_venue_change_request',
      'reject_venue_change_request',
      'mod_update_venue',
      'set_venue_verified',
      'revert_venue_revision',
      'mod_update_problem_report',
      'mod_resolve_content_flag',
      'mod_upsert_song',
    ]) {
      expect(finalDefs.get(fn)?.body, `${fn} missing is_mod_or_admin() guard`).toContain('is_mod_or_admin()');
    }
    for (const fn of ['set_user_ban', 'mod_upsert_game']) {
      expect(finalDefs.get(fn)?.body, `${fn} missing is_admin() guard`).toContain('is_admin()');
    }

    // 8. Paired rollback must never re-grant anon/authenticated on service-only RPCs
    const allDownRevokes = `${hardeningDown}\n${readSql('supabase/rollbacks/20261202_m8_media_infrastructure_down.sql')}\n${readSql('supabase/rollbacks/20261208_gate_e_atomic_admin_delete_reservation_down.sql')}`;
    for (const fn of serviceOnlyRpcs) {
      expect(allDownRevokes).toMatch(
        new RegExp(`REVOKE ALL ON FUNCTION public\\.${fn}\\([^)]*\\) FROM PUBLIC,\\s*anon,\\s*authenticated;`, 'i')
      );
    }
  });

  it('enforces M8 media infrastructure additive schema, private report invariant, outbox isolation, and paired rollback', () => {
    const m8 = readSql('supabase/migrations/202612020003_m8_media_infrastructure.sql');
    const m8Down = readSql('supabase/rollbacks/20261202_m8_media_infrastructure_down.sql');
    const fullRollback = readSql('supabase/rollback.sql');

    // Additive-only: never modifies legacy storage.buckets or storage.objects
    expect(m8).not.toMatch(/INSERT\s+INTO\s+storage\.buckets/i);
    expect(m8).not.toMatch(/UPDATE\s+storage\.buckets/i);
    expect(m8).not.toMatch(/ON\s+storage\.objects/i);

    for (const table of ['media_objects', 'media_deletion_outbox']) {
      expect(m8).toMatch(new RegExp(`CREATE TABLE IF NOT EXISTS\\s+public\\.${table}\\b`, 'i'));
      expect(m8).toMatch(new RegExp(`ALTER TABLE\\s+public\\.${table}\\s+ENABLE ROW LEVEL SECURITY`, 'i'));
      expect(m8Down).toMatch(new RegExp(`DROP TABLE IF EXISTS\\s+public\\.${table}\\b`, 'i'));
      expect(fullRollback).toMatch(new RegExp(`DROP TABLE IF EXISTS\\s+public\\.${table}\\b`, 'i'));
    }

    // Server-only deletion outbox has zero client policies; media_objects has SELECT only
    expect(m8).not.toMatch(/CREATE POLICY.*ON\s+public\.media_deletion_outbox/i);
    expect(m8).not.toMatch(/CREATE POLICY.*ON\s+public\.media_objects[\s\S]*?FOR\s+(?:INSERT|UPDATE|DELETE)/i);

    // Report privacy invariant & durable SKIP LOCKED worker claim
    expect(m8).toContain("CHECK (purpose <> 'report_media' OR visibility = 'private')");
    expect(m8).toMatch(/FOR UPDATE OF d SKIP LOCKED/i);
    expect(m8).toMatch(/dead_letter/i);

    // Paired down script drops all M8 functions and additive columns
    for (const fn of [
      'claim_media_deletion_jobs',
      'complete_media_deletion_job',
      'enqueue_media_deletion_on_entity_delete',
    ]) {
      expect(m8Down).toMatch(new RegExp(`DROP FUNCTION IF EXISTS\\s+public\\.${fn}\\b`, 'i'));
      expect(fullRollback).toMatch(new RegExp(`DROP FUNCTION IF EXISTS\\s+public\\.${fn}\\b`, 'i'));
    }

    // Gate E2.3 / E2.3.1 / E2.3.3 fail-closed bucket-scoped outbox claiming + complete_media_deletion_job repair + paused down-migration
    const e23 = readSql('supabase/migrations/202612040002_gate_e2_3_outbox_bucket_scoping.sql');
    const e23Down = readSql('supabase/rollbacks/20261204_gate_e2_3_outbox_bucket_scoping_down.sql');
    expect(e23).not.toMatch(/p_provider\s+text\s+DEFAULT\s+NULL/i);
    expect(e23).not.toMatch(/p_allowed_buckets\s+text\[\]\s+DEFAULT\s+NULL/i);
    expect(e23).toContain('OUTBOX_PROVIDER_REQUIRED');
    expect(e23).toContain('INVALID_OUTBOX_PROVIDER');
    expect(e23).toContain('OUTBOX_BUCKETS_REQUIRED');
    expect(e23).toContain('INVALID_OUTBOX_BUCKET');
    expect(e23).toContain('MIXED_ENVIRONMENT_BUCKETS');
    expect(e23).toContain('array_ndims(p_allowed_buckets) IS DISTINCT FROM 1');
    expect(e23).toContain('cardinality(p_allowed_buckets)');
    expect(e23).toContain("v_bucket ~ '(^|-)(staging|stg|preview|dev|development|test|local|sandbox|qa|uat)(-|$)'");
    expect(e23).toMatch(/ELSE\s+v_has_prod_r2 := true;/i);
    expect(e23).toContain('AND provider = v_provider');
    expect(e23).toContain('AND bucket = ANY(v_buckets)');
    expect(e23).toMatch(/REVOKE ALL ON FUNCTION public\.claim_media_deletion_jobs\(integer,\s*integer,\s*text,\s*text\[\]\) FROM PUBLIC,\s*anon,\s*authenticated;/i);
    expect(e23).toMatch(/GRANT EXECUTE ON FUNCTION public\.claim_media_deletion_jobs\(integer,\s*integer,\s*text,\s*text\[\]\) TO service_role;/i);
    // H-1 & NEW-L1: Repaired complete_media_deletion_job writes valid status = 'completed', rejects NULL p_succeeded, guards terminal 'completed'
    expect(e23).toMatch(/CREATE OR REPLACE FUNCTION public\.complete_media_deletion_job\(/i);
    expect(e23).toContain('OUTBOX_SUCCEEDED_REQUIRED');
    expect(e23).toContain("IF v_job.status = 'completed' THEN");
    expect(e23).toContain("SET status = 'completed'");
    expect(e23).not.toContain("SET status = 'succeeded'");
    expect(e23).not.toContain('completed_at = now()');
    expect(e23).toMatch(/REVOKE ALL ON FUNCTION public\.complete_media_deletion_job\(uuid,\s*boolean,\s*text\) FROM PUBLIC,\s*anon,\s*authenticated;/i);
    expect(e23).toMatch(/GRANT EXECUTE ON FUNCTION public\.complete_media_deletion_job\(uuid,\s*boolean,\s*text\) TO service_role;/i);
    // NEW-H2 + Gate E2.4.2 M0-DR-B1 & M0-SEC-L1: Post-restore ACL re-hardening script
    // pins safe search_path (pg_temp last), revokes anon SELECT + anon/auth writes on
    // venue_revisions, safely skips ONLY exact Supabase platform rls_auto_enable()
    // event_trigger, and fails closed on unclassified functions (including unexpected event triggers).
    const postRestoreAcls = readSql('supabase/ops/post_restore_reapply_acls.sql');
    expect(postRestoreAcls).toMatch(/SET search_path = public, extensions, pg_temp;/i);
    expect(postRestoreAcls).toMatch(/REVOKE SELECT ON TABLE public\.problem_reports FROM anon;/i);
    expect(postRestoreAcls).toMatch(/REVOKE SELECT ON TABLE public\.venue_revisions FROM anon;/i);
    expect(postRestoreAcls).toMatch(
      /REVOKE INSERT, UPDATE, DELETE ON TABLE public\.venue_revisions FROM anon, authenticated;/i
    );
    expect(postRestoreAcls).toContain("v_rec.proname = 'rls_auto_enable'");
    expect(postRestoreAcls).toContain("v_rec.rettype = 'event_trigger'");
    expect(postRestoreAcls).toContain("'search_path=pg_catalog'");
    expect(postRestoreAcls).toContain('UNCLASSIFIED_SECURITY_DEFINER');
    expect(postRestoreAcls).toContain('POST_RESTORE_ACL_VERIFY_FAILED');
    expect(e23Down).toMatch(/DROP FUNCTION IF EXISTS public\.claim_media_deletion_jobs\(integer,\s*integer,\s*text,\s*text\[\]\);/i);
    expect(e23Down).toContain('OUTBOX_UNSCOPED_CLAIM_DISABLED');
    expect(e23Down).not.toMatch(/FOR UPDATE SKIP LOCKED/i);
    expect(e23Down).not.toMatch(/DROP FUNCTION IF EXISTS public\.complete_media_deletion_job/i);
    expect(e23Down).toMatch(/REVOKE ALL ON FUNCTION public\.claim_media_deletion_jobs\(integer,\s*integer\) FROM PUBLIC,\s*anon,\s*authenticated;/i);
    expect(fullRollback).toMatch(/DROP FUNCTION IF EXISTS public\.claim_media_deletion_jobs\(integer,\s*integer,\s*text,\s*text\[\]\);/i);

    // Gate E Media Deletion & Attach Authorization Hardening (202612040003)
    const eAuth = readSql('supabase/migrations/202612040003_gate_e_media_deletion_auth_hardening.sql');
    const eAuthDown = readSql('supabase/rollbacks/20261204_gate_e_media_deletion_auth_hardening_down.sql');
    expect(eAuth).toMatch(/CREATE OR REPLACE FUNCTION public\.guard_entity_media_attach\(\)/i);
    expect(eAuth).toMatch(/SET search_path = public, extensions, pg_temp/i);
    expect(eAuth).toContain('FOR UPDATE;');
    expect(eAuth).toContain('FORBIDDEN_MEDIA_OWNERSHIP');
    expect(eAuth).toContain('INVALID_MEDIA_PURPOSE');
    expect(eAuth).toContain('MEDIA_NOT_ACTIVE');
    expect(eAuth).toContain('INVALID_MEDIA_ENTITY_BINDING');
    expect(eAuth).toContain('IMMUTABLE_VENUE_PHOTO_MEDIA');
    expect(eAuth).toContain('IMMUTABLE_REPORT_FIELDS');
    expect(eAuth).toContain('EXISTS (SELECT 1 FROM public.profiles p WHERE p.avatar_media_id = v_media_id)');
    expect(eAuth).toContain('EXISTS (SELECT 1 FROM public.venue_photos vp WHERE vp.media_id = v_media_id)');
    expect(eAuth).toContain('EXISTS (SELECT 1 FROM public.problem_reports pr WHERE pr.media_id = v_media_id)');
    expect(eAuth).toMatch(/REVOKE ALL ON TABLE public\.media_deletion_outbox FROM PUBLIC,\s*anon,\s*authenticated;/i);
    expect(eAuth).toMatch(/REVOKE ALL ON TABLE public\.media_objects FROM PUBLIC,\s*anon,\s*authenticated;/i);
    expect(eAuth).toMatch(/GRANT SELECT ON TABLE public\.media_objects TO anon,\s*authenticated;/i);
    expect(eAuth).toMatch(/REVOKE ALL ON FUNCTION public\.guard_entity_media_attach\(\) FROM PUBLIC,\s*anon,\s*authenticated;/i);
    expect(eAuth).toMatch(/GRANT EXECUTE ON FUNCTION public\.guard_entity_media_attach\(\) TO service_role;/i);
    expect(eAuth).toMatch(/CREATE TRIGGER trg_profiles_guard_avatar_media/i);
    expect(eAuth).toMatch(/CREATE TRIGGER trg_venue_photos_guard_media_attach/i);
    expect(eAuth).toMatch(/CREATE TRIGGER trg_problem_reports_guard_media_attach/i);
    expect(eAuth).toMatch(/CREATE TRIGGER trg_problem_reports_enqueue_media_delete/i);
    expect(eAuth).toContain('AND (v_is_privileged OR owner_id = v_expected_owner_id)');
    expect(eAuth).toContain('AND (NEW.uploaded_by IS NULL OR NEW.uploaded_by IS NOT DISTINCT FROM OLD.uploaded_by)');
    expect(eAuth).toContain('AND (NEW.reporter_id IS NULL OR NEW.reporter_id IS NOT DISTINCT FROM OLD.reporter_id)');
    expect(postRestoreAcls).toContain("'guard_entity_media_attach'");
    expect(postRestoreAcls).toContain("has_table_privilege('anon', 'public.media_deletion_outbox', 'TRUNCATE')");
    expect(postRestoreAcls).toContain("has_table_privilege('authenticated', 'public.media_deletion_outbox', 'TRIGGER')");
    expect(postRestoreAcls).toMatch(/REVOKE ALL ON TABLE public\.media_deletion_outbox FROM PUBLIC,\s*anon,\s*authenticated;/i);
    expect(postRestoreAcls).toMatch(/REVOKE ALL ON TABLE public\.media_objects FROM PUBLIC,\s*anon,\s*authenticated;/i);
    expect(eAuthDown).toMatch(/DROP FUNCTION IF EXISTS public\.guard_entity_media_attach\(\);/i);
    expect(eAuthDown).not.toMatch(/GRANT EXECUTE ON FUNCTION public\.enqueue_media_deletion_on_entity_delete\(\) TO[^;]*\b(?:anon|authenticated)\b/i);
    expect(eAuthDown).toMatch(/REVOKE ALL ON FUNCTION public\.enqueue_media_deletion_on_entity_delete\(\) FROM PUBLIC,\s*anon,\s*authenticated;/i);
    expect(eAuthDown).toMatch(/REVOKE ALL ON TABLE public\.media_deletion_outbox FROM PUBLIC,\s*anon,\s*authenticated;/i);
    expect(eAuthDown).toMatch(/REVOKE ALL ON TABLE public\.media_objects FROM PUBLIC,\s*anon,\s*authenticated;/i);
    expect(fullRollback).toMatch(/DROP FUNCTION IF EXISTS public\.guard_entity_media_attach\(\);/i);

    // Gate E A3 Public Profile, Media & Feature-Flag Privacy Hardening (202612050001)
    const a3Priv = readSql('supabase/migrations/202612050001_gate_e_a3_public_privacy_hardening.sql');
    const a3PrivDown = readSql('supabase/rollbacks/20261205_gate_e_a3_public_privacy_hardening_down.sql');
    expect(a3Priv).toMatch(/BEGIN;/i);
    expect(a3Priv).toMatch(/COMMIT;/i);
    expect(a3Priv).toMatch(/DROP FUNCTION IF EXISTS public\.get_public_profiles\(uuid\[\]\);/i);
    expect(a3Priv).toMatch(/SET search_path = public, extensions, pg_temp/i);
    expect(a3Priv).not.toMatch(/p\.bio|p\.home_country|p\.created_at/i);
    expect(a3Priv).toMatch(/REVOKE SELECT ON TABLE public\.media_objects FROM anon;/i);
    expect(a3Priv).toMatch(/DROP POLICY IF EXISTS media_objects_select_authorized ON public\.media_objects;/i);
    expect(a3Priv).toMatch(/CREATE POLICY media_objects_select_owner_or_mod/i);
    expect(a3Priv).toContain("'{video_reports_enabled}'");
    expect(a3Priv).toContain("'false'::jsonb");
    expect(a3Priv).toMatch(/CREATE POLICY problem_reports_insert_auth[\s\S]*?media_type IS NULL OR media_type = 'image'/i);
    expect(a3PrivDown).toMatch(/CREATE OR REPLACE FUNCTION public\.get_public_profiles/i);
    expect(a3PrivDown).toMatch(/CREATE POLICY problem_reports_insert_auth/i);
    expect(a3PrivDown).not.toMatch(/GRANT SELECT ON TABLE public\.media_objects TO anon/i);
    expect(postRestoreAcls).toMatch(/GRANT SELECT ON TABLE public\.media_objects TO authenticated;/i);
    expect(postRestoreAcls).toContain("has_table_privilege('anon', 'public.media_objects', 'SELECT')");

    // Gate E Atomic Account Deletion Fencing & Last-Admin Protection (202612080001)
    const atomicAdmin = readSql('supabase/migrations/202612080001_gate_e_atomic_admin_delete_reservation.sql');
    const atomicAdminDown = readSql('supabase/rollbacks/20261208_gate_e_atomic_admin_delete_reservation_down.sql');
    expect(atomicAdmin).toMatch(/CREATE TABLE IF NOT EXISTS\s+public\.account_deletion_reservations\b/i);
    expect(atomicAdmin).toMatch(/ALTER TABLE\s+public\.account_deletion_reservations\s+ENABLE ROW LEVEL SECURITY/i);
    expect(atomicAdmin).not.toMatch(/CREATE POLICY.*ON\s+public\.account_deletion_reservations/i);
    expect(atomicAdmin).toMatch(/REVOKE ALL ON TABLE public\.account_deletion_reservations FROM PUBLIC,\s*anon,\s*authenticated;/i);
    expect(atomicAdmin).toContain("pg_advisory_xact_lock(hashtextextended('rhyvia:admin_deletion_guard', 0))");
    expect(atomicAdmin).toContain('REFERENCES public.profiles(id) ON DELETE CASCADE');
    expect(atomicAdmin).toContain('execution_token uuid NOT NULL DEFAULT gen_random_uuid()');
    expect(atomicAdmin).toContain('generation bigint NOT NULL DEFAULT 1');
    expect(atomicAdmin).toContain('UNSUPPORTED_ISOLATION_LEVEL');
    expect(atomicAdmin).toContain("NOT IN ('read committed', 'read uncommitted')");
    expect(atomicAdmin).toContain('profile_still_exists');
    expect(atomicAdmin).toContain('ACCOUNT_DELETION_IN_PROGRESS');
    expect(atomicAdmin).toContain("status IN ('reserved', 'deleting_auth')");
    expect(atomicAdminDown).toMatch(/DROP TABLE IF EXISTS\s+public\.account_deletion_reservations\b/i);
    expect(atomicAdminDown).toMatch(/reintroduces.*concurrency vulnerability/i);
    expect(atomicAdminDown).toMatch(/DO NOT execute this rollback while any account deletion may still be in/i);
    expect(fullRollback).toMatch(/DROP TABLE IF EXISTS\s+public\.account_deletion_reservations\b/i);
    expect(postRestoreAcls).toMatch(/REVOKE ALL ON TABLE public\.account_deletion_reservations FROM PUBLIC,\s*anon,\s*authenticated;/i);
    for (const fn of [
      'acquire_admin_deletion_guard_lock',
      'reserve_account_deletion',
      'mark_account_deletion_in_flight',
      'release_account_deletion_reservation',
      'finalize_account_deletion_reservation',
      'recover_stale_account_deletion_reservation',
      'guard_last_active_admin_mutation',
      'guard_last_active_admin_delete',
    ]) {
      expect(atomicAdminDown).toMatch(new RegExp(`DROP FUNCTION IF EXISTS\\s+public\\.${fn}\\b`, 'i'));
      expect(fullRollback).toMatch(new RegExp(`DROP FUNCTION IF EXISTS\\s+public\\.${fn}\\b`, 'i'));
      expect(postRestoreAcls).toContain(`'${fn}'`);
    }
    expect(atomicAdmin).toMatch(/CREATE TRIGGER trg_profiles_0_acquire_admin_deletion_guard_lock_upd/i);
    expect(atomicAdmin).toMatch(/CREATE TRIGGER trg_profiles_0_acquire_admin_deletion_guard_lock_del/i);
    expect(atomicAdmin).toMatch(/CREATE TRIGGER trg_media_objects_0_acquire_admin_deletion_guard_lock_del/i);
    expect(atomicAdmin).toMatch(/CREATE TRIGGER trg_profiles_z_guard_last_active_admin_mutation/i);
    expect(atomicAdmin).toMatch(/CREATE TRIGGER trg_profiles_guard_last_active_admin_delete/i);
    expect(atomicAdminDown).toMatch(/DROP TRIGGER IF EXISTS trg_profiles_0_acquire_admin_deletion_guard_lock_upd/i);
    expect(atomicAdminDown).toMatch(/DROP TRIGGER IF EXISTS trg_profiles_0_acquire_admin_deletion_guard_lock_del/i);
    expect(atomicAdminDown).toMatch(/DROP TRIGGER IF EXISTS trg_media_objects_0_acquire_admin_deletion_guard_lock_del/i);
    expect(atomicAdminDown).toMatch(/DROP TRIGGER IF EXISTS trg_profiles_z_guard_last_active_admin_mutation/i);
    expect(atomicAdminDown).toMatch(/DROP TRIGGER IF EXISTS trg_profiles_guard_last_active_admin_delete/i);
    expect(fullRollback).toMatch(/DROP TRIGGER IF EXISTS trg_profiles_0_acquire_admin_deletion_guard_lock_upd/i);
    expect(fullRollback).toMatch(/DROP TRIGGER IF EXISTS trg_profiles_0_acquire_admin_deletion_guard_lock_del/i);
    expect(fullRollback).toMatch(/DROP TRIGGER IF EXISTS trg_media_objects_0_acquire_admin_deletion_guard_lock_del/i);
    expect(fullRollback).toMatch(/DROP TRIGGER IF EXISTS trg_profiles_z_guard_last_active_admin_mutation/i);
    expect(fullRollback).toMatch(/DROP TRIGGER IF EXISTS trg_profiles_guard_last_active_admin_delete/i);

    // Notification actor_id FK ON DELETE SET NULL cascade fix (SECURITY INVOKER, narrow guard)
    const notifGuardBlock =
      atomicAdmin.match(/CREATE OR REPLACE FUNCTION public\.guard_notification_update\(\)[\s\S]*?\$\$;/i)?.[0] ?? '';
    expect(notifGuardBlock).not.toBe('');
    expect(notifGuardBlock).not.toMatch(/SECURITY DEFINER/i);
    expect(notifGuardBlock).toMatch(/SET search_path = public, extensions, pg_temp/i);
    expect(notifGuardBlock).toContain('OLD.actor_id IS NOT NULL');
    expect(notifGuardBlock).toContain('NEW.actor_id IS NULL');
    expect(notifGuardBlock).toContain('NEW.read_at IS NOT DISTINCT FROM OLD.read_at');
    expect(notifGuardBlock).toContain('pg_trigger_depth() > 1');
    expect(notifGuardBlock).toContain('pg_catalog.pg_roles');
    expect(notifGuardBlock).toContain('NOT EXISTS (');
    expect(notifGuardBlock).toContain('FROM public.profiles p');
    expect(notifGuardBlock).toContain('WHERE p.id = OLD.actor_id');
    expect(atomicAdminDown).toMatch(/CREATE OR REPLACE FUNCTION public\.guard_notification_update\(\)/i);
  });
});
