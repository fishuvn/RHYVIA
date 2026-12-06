-- =============================================================================
-- RHYVIA Paired Down-Migration: 202612040003_gate_e_media_deletion_auth_hardening.sql
-- =============================================================================
-- Security-preserving rollback consistent with 20261203_gate_e1_security_hardening_down.sql
-- and 20261204_gate_e2_3_outbox_bucket_scoping_down.sql:
--   - Removes the new BEFORE attach triggers and guard_entity_media_attach() if an
--     emergency attach-compatibility rollback is required.
--   - Restores DELETE-only trigger firing on venue_photos, UPDATE-only firing on
--     profiles.avatar_media_id, and drops trg_problem_reports_enqueue_media_delete.
--   - Preserves 100% of existing valid entity rows, media_objects, and outbox rows.
--   - INTENTIONALLY RETAINS ownership, purpose, caller, and multi-reference guards
--     inside enqueue_media_deletion_on_entity_delete(), media_id protection inside
--     guard_problem_report_media_update(), table write revocations on media_objects
--     & media_deletion_outbox, and strict service_role-only EXECUTE ACLs so a
--     rollback NEVER re-opens cross-user R2 media destruction.
-- =============================================================================

BEGIN;

SET search_path = public, extensions;

DROP TRIGGER IF EXISTS trg_profiles_guard_avatar_media ON public.profiles;
DROP TRIGGER IF EXISTS trg_venue_photos_guard_media_attach ON public.venue_photos;
DROP TRIGGER IF EXISTS trg_problem_reports_guard_media_attach ON public.problem_reports;
DROP TRIGGER IF EXISTS trg_problem_reports_enqueue_media_delete ON public.problem_reports;

DROP TRIGGER IF EXISTS trg_profiles_enqueue_avatar_replace ON public.profiles;
CREATE TRIGGER trg_profiles_enqueue_avatar_replace
  AFTER UPDATE OF avatar_media_id ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.enqueue_media_deletion_on_entity_delete();

DROP TRIGGER IF EXISTS trg_venue_photos_enqueue_media_delete ON public.venue_photos;
CREATE TRIGGER trg_venue_photos_enqueue_media_delete
  AFTER DELETE ON public.venue_photos
  FOR EACH ROW
  EXECUTE FUNCTION public.enqueue_media_deletion_on_entity_delete();

REVOKE ALL ON FUNCTION public.guard_entity_media_attach() FROM PUBLIC, anon, authenticated;
DROP FUNCTION IF EXISTS public.guard_entity_media_attach();

REVOKE ALL ON FUNCTION public.guard_problem_report_media_update() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.guard_problem_report_media_update() TO service_role;

REVOKE ALL ON FUNCTION public.enqueue_media_deletion_on_entity_delete() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enqueue_media_deletion_on_entity_delete() TO service_role;

REVOKE ALL ON TABLE public.media_deletion_outbox FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.media_deletion_outbox TO service_role;

REVOKE ALL ON TABLE public.media_objects FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.media_objects TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.media_objects TO service_role;

COMMIT;
