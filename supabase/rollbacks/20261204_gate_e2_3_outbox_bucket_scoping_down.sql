-- =============================================================================
-- RHYVIA Paired Down-Migration: 202612040002_gate_e2_3_outbox_bucket_scoping.sql
-- =============================================================================
-- Non-destructive rollback for Gate E2.3 outbox bucket-scoped claiming.
--
-- SECURITY INVARIANT (Gate E2.3.1):
--   This rollback MUST NEVER silently restore an unsafe unscoped 2-argument
--   claim_media_deletion_jobs() path against the shared staging/production
--   Supabase database (dfngybicrsbgbdwcefin).
--
-- Instead, it drops the 4-argument scoped RPC and installs a fail-closed
-- 2-argument paused stub that refuses unscoped claims with
-- OUTBOX_UNSCOPED_CLAIM_DISABLED (SQLSTATE 55000) while preserving all
-- media_deletion_outbox and media_objects rows intact.
--
-- It intentionally leaves the repaired public.complete_media_deletion_job()
-- function intact (never reverting to the broken 202612030001 body that
-- referenced non-existent completed_at and invalid status = 'succeeded').
--
-- To resume outbox draining after rollback, re-apply
-- supabase/migrations/202612040002_gate_e2_3_outbox_bucket_scoping.sql.
-- =============================================================================

BEGIN;

SET search_path = public, extensions;

DROP FUNCTION IF EXISTS public.claim_media_deletion_jobs(integer, integer, text, text[]);

CREATE OR REPLACE FUNCTION public.claim_media_deletion_jobs(
  p_limit integer DEFAULT 25,
  p_lease_seconds integer DEFAULT 120
)
RETURNS SETOF public.media_deletion_outbox
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_active_role text := COALESCE(current_setting('role', true), '');
BEGIN
  IF NOT (
    v_active_role = 'service_role'
    OR (v_active_role IN ('none', 'postgres', 'supabase_admin') AND session_user IN ('postgres', 'supabase_admin'))
  ) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;

  RAISE EXCEPTION 'OUTBOX_UNSCOPED_CLAIM_DISABLED: Unscoped outbox claiming is permanently disabled on shared Supabase. Re-apply 202612040002_gate_e2_3_outbox_bucket_scoping.sql to resume scoped claiming.'
    USING ERRCODE = '55000';
END;
$$;

REVOKE ALL ON FUNCTION public.claim_media_deletion_jobs(integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_media_deletion_jobs(integer, integer) TO service_role;

COMMIT;
