-- =============================================================================
-- RHYVIA Post-Restore Privilege Re-Hardening Script (Gate E2.3.5 / NEW-H2)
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
--   - `EXECUTE` on service-only & auth/mod-only `SECURITY DEFINER` RPCs to `anon`/`authenticated`
--
-- Run this idempotent script IMMEDIATELY after `pg_restore` and BEFORE opening traffic
-- or running post-restore verification checks.
-- =============================================================================

BEGIN;

SET search_path = public, extensions;

-- 1. Re-apply Gate E2.1 table-level anon SELECT revocations (202612040001)
REVOKE SELECT ON TABLE public.problem_reports FROM anon;
REVOKE SELECT ON TABLE public.venue_revisions FROM anon;
GRANT SELECT ON TABLE public.problem_reports TO authenticated, service_role;
GRANT SELECT ON TABLE public.venue_revisions TO authenticated, service_role;

-- 2. Re-apply least-privilege EXECUTE ACLs on ALL public SECURITY DEFINER functions
--    (fails closed if any unclassified SECURITY DEFINER function exists in public)
DO $$
DECLARE
  v_service_only CONSTANT text[] := ARRAY[
    'claim_media_deletion_jobs',
    'claim_notification_deliveries',
    'complete_media_deletion_job',
    'complete_notification_delivery',
    'enqueue_media_deletion_on_entity_delete',
    'enqueue_notification',
    'consume_rate_limit',
    'enforce_write_rate_limit',
    'guard_problem_report_media_update',
    'handle_new_user',
    'notify_on_forum_post',
    'notify_on_problem_report_update',
    'notify_on_profile_security_change',
    'notify_on_venue_change_decision',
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
BEGIN
  FOR v_rec IN
    SELECT p.oid, p.proname, pg_get_function_identity_arguments(p.oid) AS ident_args
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND p.prosecdef = true
     ORDER BY p.proname, p.oid
  LOOP
    v_sig := format('public.%I(%s)', v_rec.proname, v_rec.ident_args);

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
  END LOOP;
END;
$$;

COMMIT;
