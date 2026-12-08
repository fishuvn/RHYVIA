-- =============================================================================
-- RHYVIA Post-Restore Privilege Re-Hardening Script
-- (Gate E2.3.5 / NEW-H2 + Gate E2.4.2 / M0-DR-B1 & M0-SEC-L1)
-- =============================================================================
-- WHY THIS SCRIPT IS MANDATORY AFTER ANY LOGICAL `pg_restore` ON SUPABASE:
--
-- PostgreSQL `pg_dump` computes ACL statements relative to PostgreSQL's built-in
-- defaults (`acldefault()`), NOT hosted Supabase's `ALTER DEFAULT PRIVILEGES`
-- (`GRANT ALL ON TABLES / EXECUTE ON FUNCTIONS TO anon, authenticated, service_role`).
-- Therefore, `pg_dump` emits ZERO `REVOKE ... FROM anon` or `REVOKE ... FROM authenticated`
-- commands for tables or functions. Restoring into a Supabase database (or any target
-- with Supabase default privileges) silently re-grants:
--   - `SELECT` on `public.problem_reports` and `public.venue_revisions` to `anon`
--   - `INSERT`, `UPDATE`, `DELETE` on `public.venue_revisions` to `anon` & `authenticated`
--   - `EXECUTE` on service-only & auth/mod-only `SECURITY DEFINER` RPCs to `anon`/`authenticated`
--
-- SUPABASE PLATFORM-MANAGED OBJECT HANDLING (M0-DR-B1):
--   Hosted Supabase PostgreSQL 17 databases install a platform-managed DDL event-trigger
--   function in `public`:
--     `public.rls_auto_enable() RETURNS event_trigger SECURITY DEFINER SET search_path = pg_catalog`
--   Security rationale for skipping ONLY this exact signature untouched:
--     1. PostgreSQL enforces at the engine level that `RETURNS event_trigger` functions
--        cannot be called directly by any client role (`anon`, `authenticated`, `service_role`).
--     2. Its `search_path` is strictly pinned to `pg_catalog`, and its ownership/privileges
--        are managed by the Supabase platform (bound to event trigger `ensure_rls`).
--     3. We DO NOT broadly exclude all event-trigger functions: any other `event_trigger`
--        function, or a modified `rls_auto_enable` with unexpected arguments, return type,
--        or missing `search_path=pg_catalog`, still FAILS CLOSED with
--        `UNCLASSIFIED_SECURITY_DEFINER` (`55000`), rolling back this transaction atomically.
--
-- ATOMICITY:
--   The entire script runs inside a single `BEGIN; ... COMMIT;` transaction with an
--   end-of-script post-condition verification pass so a failure NEVER leaves a partially
--   repaired ACL state.
--
-- Run this idempotent script IMMEDIATELY after `pg_restore` and BEFORE opening traffic
-- or running post-restore verification checks.
-- =============================================================================

BEGIN;

SET search_path = public, extensions, pg_temp;

-- 1. Re-apply table-level revocations (202611290003, 202612040001 / M0-SEC-L1, 202612040003, & 202612080001)
REVOKE SELECT ON TABLE public.problem_reports FROM anon;
REVOKE SELECT ON TABLE public.venue_revisions FROM anon;
REVOKE INSERT, UPDATE, DELETE ON TABLE public.venue_revisions FROM anon, authenticated;
GRANT SELECT ON TABLE public.problem_reports TO authenticated, service_role;
GRANT SELECT ON TABLE public.venue_revisions TO authenticated, service_role;

REVOKE ALL ON TABLE public.media_deletion_outbox FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.media_deletion_outbox TO service_role;

REVOKE ALL ON TABLE public.media_objects FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.media_objects TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.media_objects TO service_role;

REVOKE ALL ON TABLE public.account_deletion_reservations FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.account_deletion_reservations TO service_role;

-- 2. Re-apply least-privilege EXECUTE ACLs and safe `pg_temp`-final search_path
--    on ALL RHYVIA-owned public SECURITY DEFINER functions
--    (fails closed if any unclassified SECURITY DEFINER function exists in public)
DO $$
DECLARE
  v_service_only CONSTANT text[] := ARRAY[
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
    'validate_venue_photo_cabinet'
  ];
  v_auth_or_mod CONSTANT text[] := ARRAY[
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
    'is_flaggable_problem_report'
  ];
  v_public_definer CONSTANT text[] := ARRAY[
    'is_mod_or_admin',
    'get_public_profiles',
    'get_public_venue_problem_reports',
    'get_recent_public_problem_reports',
    'get_public_venue_revisions',
    'venue_open_report_count',
    'cabinet_has_open_high_report'
  ];
  v_rec record;
  v_sig text;
  v_unpinned_count integer;
  v_public_leak_count integer;
BEGIN
  FOR v_rec IN
    SELECT
      p.oid,
      p.proname,
      pg_get_function_identity_arguments(p.oid) AS ident_args,
      pg_catalog.format_type(p.prorettype, NULL) AS rettype,
      p.proconfig
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND p.prosecdef = true
     ORDER BY p.proname, p.oid
  LOOP
    v_sig := format('public.%I(%s)', v_rec.proname, v_rec.ident_args);

    -- Skip ONLY the exact Supabase platform-managed DDL event-trigger function untouched.
    -- Do NOT modify or revoke its privileges, and do NOT broadly exclude other event triggers.
    IF v_rec.proname = 'rls_auto_enable'
       AND v_rec.ident_args = ''
       AND v_rec.rettype = 'event_trigger'
       AND 'search_path=pg_catalog' = ANY(COALESCE(v_rec.proconfig, ARRAY[]::text[])) THEN
      CONTINUE;
    END IF;

    -- Fail closed on any unexpected event_trigger SECURITY DEFINER function
    IF v_rec.rettype = 'event_trigger' THEN
      RAISE EXCEPTION 'UNCLASSIFIED_SECURITY_DEFINER: Unexpected event_trigger function % must be explicitly classified before post-restore ACL hardening.', v_sig
        USING ERRCODE = '55000';
    END IF;

    IF v_rec.proname = ANY(v_service_only) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', v_sig);
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', v_sig);
    ELSIF v_rec.proname = ANY(v_auth_or_mod) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', v_sig);
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', v_sig);
    ELSIF v_rec.proname = ANY(v_public_definer) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', v_sig);
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO anon, authenticated, service_role', v_sig);
    ELSE
      RAISE EXCEPTION 'UNCLASSIFIED_SECURITY_DEFINER: Function % must be explicitly classified before post-restore ACL hardening.', v_sig
        USING ERRCODE = '55000';
    END IF;

    -- Ensure RHYVIA-owned SECURITY DEFINER functions pin search_path with pg_temp last (M0-SEC-L1)
    IF NOT ('search_path=public, extensions, pg_temp' = ANY(COALESCE(v_rec.proconfig, ARRAY[]::text[]))) THEN
      EXECUTE format('ALTER FUNCTION %s SET search_path = public, extensions, pg_temp', v_sig);
    END IF;
  END LOOP;

  -- 3. Atomic post-condition verification (roll back whole transaction if any invariant fails)
  IF has_table_privilege('anon', 'public.problem_reports', 'SELECT') THEN
    RAISE EXCEPTION 'POST_RESTORE_ACL_VERIFY_FAILED: anon still holds SELECT on public.problem_reports.'
      USING ERRCODE = '55000';
  END IF;

  IF has_table_privilege('anon', 'public.venue_revisions', 'SELECT')
     OR has_table_privilege('anon', 'public.venue_revisions', 'INSERT')
     OR has_table_privilege('anon', 'public.venue_revisions', 'UPDATE')
     OR has_table_privilege('anon', 'public.venue_revisions', 'DELETE')
     OR has_table_privilege('authenticated', 'public.venue_revisions', 'INSERT')
     OR has_table_privilege('authenticated', 'public.venue_revisions', 'UPDATE')
     OR has_table_privilege('authenticated', 'public.venue_revisions', 'DELETE') THEN
    RAISE EXCEPTION 'POST_RESTORE_ACL_VERIFY_FAILED: unauthorized table privileges remain on public.venue_revisions.'
      USING ERRCODE = '55000';
  END IF;

  IF has_table_privilege('anon', 'public.media_deletion_outbox', 'SELECT')
     OR has_table_privilege('anon', 'public.media_deletion_outbox', 'INSERT')
     OR has_table_privilege('anon', 'public.media_deletion_outbox', 'UPDATE')
     OR has_table_privilege('anon', 'public.media_deletion_outbox', 'DELETE')
     OR has_table_privilege('anon', 'public.media_deletion_outbox', 'TRUNCATE')
     OR has_table_privilege('anon', 'public.media_deletion_outbox', 'REFERENCES')
     OR has_table_privilege('anon', 'public.media_deletion_outbox', 'TRIGGER')
     OR has_table_privilege('authenticated', 'public.media_deletion_outbox', 'SELECT')
     OR has_table_privilege('authenticated', 'public.media_deletion_outbox', 'INSERT')
     OR has_table_privilege('authenticated', 'public.media_deletion_outbox', 'UPDATE')
     OR has_table_privilege('authenticated', 'public.media_deletion_outbox', 'DELETE')
     OR has_table_privilege('authenticated', 'public.media_deletion_outbox', 'TRUNCATE')
     OR has_table_privilege('authenticated', 'public.media_deletion_outbox', 'REFERENCES')
     OR has_table_privilege('authenticated', 'public.media_deletion_outbox', 'TRIGGER')
     OR has_table_privilege('anon', 'public.media_objects', 'SELECT')
     OR has_table_privilege('anon', 'public.media_objects', 'INSERT')
     OR has_table_privilege('anon', 'public.media_objects', 'UPDATE')
     OR has_table_privilege('anon', 'public.media_objects', 'DELETE')
     OR has_table_privilege('anon', 'public.media_objects', 'TRUNCATE')
     OR has_table_privilege('anon', 'public.media_objects', 'REFERENCES')
     OR has_table_privilege('anon', 'public.media_objects', 'TRIGGER')
     OR has_table_privilege('authenticated', 'public.media_objects', 'INSERT')
     OR has_table_privilege('authenticated', 'public.media_objects', 'UPDATE')
     OR has_table_privilege('authenticated', 'public.media_objects', 'DELETE')
     OR has_table_privilege('authenticated', 'public.media_objects', 'TRUNCATE')
     OR has_table_privilege('authenticated', 'public.media_objects', 'REFERENCES')
     OR has_table_privilege('authenticated', 'public.media_objects', 'TRIGGER')
     OR has_table_privilege('anon', 'public.account_deletion_reservations', 'SELECT')
     OR has_table_privilege('anon', 'public.account_deletion_reservations', 'INSERT')
     OR has_table_privilege('anon', 'public.account_deletion_reservations', 'UPDATE')
     OR has_table_privilege('anon', 'public.account_deletion_reservations', 'DELETE')
     OR has_table_privilege('anon', 'public.account_deletion_reservations', 'TRUNCATE')
     OR has_table_privilege('anon', 'public.account_deletion_reservations', 'REFERENCES')
     OR has_table_privilege('anon', 'public.account_deletion_reservations', 'TRIGGER')
     OR has_table_privilege('authenticated', 'public.account_deletion_reservations', 'SELECT')
     OR has_table_privilege('authenticated', 'public.account_deletion_reservations', 'INSERT')
     OR has_table_privilege('authenticated', 'public.account_deletion_reservations', 'UPDATE')
     OR has_table_privilege('authenticated', 'public.account_deletion_reservations', 'DELETE')
     OR has_table_privilege('authenticated', 'public.account_deletion_reservations', 'TRUNCATE')
     OR has_table_privilege('authenticated', 'public.account_deletion_reservations', 'REFERENCES')
     OR has_table_privilege('authenticated', 'public.account_deletion_reservations', 'TRIGGER') THEN
    RAISE EXCEPTION 'POST_RESTORE_ACL_VERIFY_FAILED: unauthorized table privileges remain on public.media_deletion_outbox, public.media_objects, or public.account_deletion_reservations.'
      USING ERRCODE = '55000';
  END IF;

  SELECT count(*) INTO v_unpinned_count
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public'
     AND p.prosecdef = true
     AND NOT (
       p.proname = 'rls_auto_enable'
       AND pg_get_function_identity_arguments(p.oid) = ''
       AND pg_catalog.format_type(p.prorettype, NULL) = 'event_trigger'
       AND 'search_path=pg_catalog' = ANY(COALESCE(p.proconfig, ARRAY[]::text[]))
     )
     AND NOT ('search_path=public, extensions, pg_temp' = ANY(COALESCE(p.proconfig, ARRAY[]::text[])));

  IF v_unpinned_count > 0 THEN
    RAISE EXCEPTION 'POST_RESTORE_ACL_VERIFY_FAILED: % RHYVIA SECURITY DEFINER function(s) lack pinned search_path = public, extensions, pg_temp.', v_unpinned_count
      USING ERRCODE = '55000';
  END IF;

  SELECT count(*) INTO v_public_leak_count
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public'
     AND p.prosecdef = true
     AND NOT (
       p.proname = 'rls_auto_enable'
       AND pg_get_function_identity_arguments(p.oid) = ''
       AND pg_catalog.format_type(p.prorettype, NULL) = 'event_trigger'
       AND 'search_path=pg_catalog' = ANY(COALESCE(p.proconfig, ARRAY[]::text[]))
     )
     AND has_function_privilege('public', p.oid, 'EXECUTE');

  IF v_public_leak_count > 0 THEN
    RAISE EXCEPTION 'POST_RESTORE_ACL_VERIFY_FAILED: % RHYVIA SECURITY DEFINER function(s) still grant EXECUTE to PUBLIC.', v_public_leak_count
      USING ERRCODE = '55000';
  END IF;
END;
$$;

COMMIT;
