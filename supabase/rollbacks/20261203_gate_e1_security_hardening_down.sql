-- =============================================================================
-- RHYVIA Rollback 20261203_gate_e1_security_hardening_down.sql
-- =============================================================================
-- Security-preserving rollback for 202612030001_gate_e1_security_hardening.sql.
-- Intentionally retains:
--   - report-media bucket private posture (public = false)
--   - service_role-only EXECUTE grants on SECURITY DEFINER functions
--   - service_role account-deletion compatibility on guard_problem_report_media_update
-- To perform a complete schema teardown on a disposable instance, use
-- supabase/rollback.sql.
-- =============================================================================

BEGIN;

-- Re-assert private posture and least-privilege grants (no-op rollback of security hardening)
REVOKE ALL ON FUNCTION public.guard_problem_report_media_update() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.guard_problem_report_media_update() TO service_role;

REVOKE ALL ON FUNCTION public.claim_media_deletion_jobs(integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_media_deletion_jobs(integer, integer) TO service_role;

REVOKE ALL ON FUNCTION public.complete_media_deletion_job(uuid, boolean, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_media_deletion_job(uuid, boolean, text) TO service_role;

COMMIT;
