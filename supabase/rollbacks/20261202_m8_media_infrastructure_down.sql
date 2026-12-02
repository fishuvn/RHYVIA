-- =============================================================================
-- RHYVIA M8 Media Infrastructure Paired Down-Migration / Rollback
-- =============================================================================
-- Reverts 202612020003_m8_media_infrastructure.sql cleanly without touching
-- existing Supabase Storage buckets, objects, or pre-M8 tables.
--
-- WARNING: Dropping public.media_objects and public.media_deletion_outbox removes
-- R2 media tracking metadata and pending outbox jobs. Export pending outbox rows
-- before executing in any environment that has written live R2 objects.
-- =============================================================================

BEGIN;

DROP TRIGGER IF EXISTS trg_profiles_enqueue_avatar_replace ON public.profiles;
DROP TRIGGER IF EXISTS trg_venue_photos_enqueue_media_delete ON public.venue_photos;

REVOKE ALL ON FUNCTION public.complete_media_deletion_job(uuid, boolean, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_media_deletion_jobs(integer, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.enqueue_media_deletion_on_entity_delete() FROM PUBLIC, anon, authenticated;

DROP FUNCTION IF EXISTS public.complete_media_deletion_job(uuid, boolean, text);
DROP FUNCTION IF EXISTS public.claim_media_deletion_jobs(integer, integer);
DROP FUNCTION IF EXISTS public.enqueue_media_deletion_on_entity_delete();

DROP INDEX IF EXISTS public.idx_problem_reports_media_id;
DROP INDEX IF EXISTS public.idx_profiles_avatar_media_id;
DROP INDEX IF EXISTS public.idx_venue_photos_media_id;

ALTER TABLE IF EXISTS public.problem_reports
  DROP COLUMN IF EXISTS media_id;
ALTER TABLE IF EXISTS public.profiles
  DROP COLUMN IF EXISTS avatar_media_id;
ALTER TABLE IF EXISTS public.venue_photos
  DROP COLUMN IF EXISTS media_id;

DROP TABLE IF EXISTS public.media_deletion_outbox;
DROP TABLE IF EXISTS public.media_objects;

COMMIT;
