-- =============================================================================
-- RHYVIA Safe Ordered Rollback / Down-Migration Script
-- =============================================================================
-- WARNING: DESTRUCTIVE OPERATION.
-- Take a full logical backup (`pg_dump`) BEFORE executing this rollback script.
--
-- Recovery steps after rollback:
--   1. Re-apply migrations in strict timestamp order:
--        - supabase/migrations/202611290001_extensions_and_core.sql
--        - supabase/migrations/202611290002_forum_and_songs.sql
--        - supabase/migrations/202611290003_rls_and_rpcs.sql
--   2. Re-seed canonical catalog data:
--        - supabase/seed.sql
--   3. Restore any backed-up user/venue/forum/song data if needed.
--
-- NOTE: Shared extensions (postgis, pg_trgm, pgcrypto) are intentionally NOT
-- dropped because Supabase system schemas or other apps may depend on them.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Drop auth.users trigger first
-- -----------------------------------------------------------------------------
DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;

-- -----------------------------------------------------------------------------
-- 2. Drop all 10 application RPCs
-- -----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.search_songs(text, text, text, text, numeric, numeric, text, text, integer, integer);
DROP FUNCTION IF EXISTS public.set_user_ban(uuid, boolean, boolean);
DROP FUNCTION IF EXISTS public.revert_venue_revision(uuid, uuid, text);
DROP FUNCTION IF EXISTS public.set_venue_verified(uuid, boolean);
DROP FUNCTION IF EXISTS public.mod_update_venue(uuid, jsonb, text);
DROP FUNCTION IF EXISTS public.reject_venue_change_request(uuid, text);
DROP FUNCTION IF EXISTS public.approve_venue_change_request(uuid, text, boolean, boolean);
DROP FUNCTION IF EXISTS public.confirm_cabinet_working(uuid);
DROP FUNCTION IF EXISTS public.get_venues_in_bounds(double precision, double precision, double precision, double precision, text[], boolean, boolean, text);
DROP FUNCTION IF EXISTS public.search_nearby_venues(double precision, double precision, double precision, text[], text, boolean, boolean, text, integer, integer);

-- -----------------------------------------------------------------------------
-- 3. Drop RLS helper functions (after policies are removed with tables or explicitly)
-- -----------------------------------------------------------------------------
-- Break circular FK before dropping tables
ALTER TABLE IF EXISTS public.venue_change_requests
  DROP CONSTRAINT IF EXISTS fk_venue_change_requests_base_revision;

-- -----------------------------------------------------------------------------
-- 4. Drop tables in strict reverse dependency order
-- -----------------------------------------------------------------------------
-- Song database
DROP TABLE IF EXISTS public.song_charts;
DROP TABLE IF EXISTS public.songs;

-- Integrated forum
DROP TABLE IF EXISTS public.content_flags;
DROP TABLE IF EXISTS public.forum_votes;
DROP TABLE IF EXISTS public.forum_posts;
DROP TABLE IF EXISTS public.forum_threads;
DROP TABLE IF EXISTS public.forum_categories;

-- Moderation & audit history
DROP TABLE IF EXISTS public.venue_revisions;
DROP TABLE IF EXISTS public.venue_change_requests;
DROP TABLE IF EXISTS public.problem_reports;

-- Venues & cabinets
DROP TABLE IF EXISTS public.venue_photos;
DROP TABLE IF EXISTS public.cabinet_confirmations;
DROP TABLE IF EXISTS public.venue_cabinets;
DROP TABLE IF EXISTS public.venues;

-- Catalog & profiles
DROP TABLE IF EXISTS public.games;
DROP TABLE IF EXISTS public.profiles;

-- -----------------------------------------------------------------------------
-- 5. Drop RLS helpers & trigger functions
-- -----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.is_admin();
DROP FUNCTION IF EXISTS public.is_mod_or_admin();
DROP FUNCTION IF EXISTS public.is_not_banned();
DROP FUNCTION IF EXISTS public.current_user_role();

DROP FUNCTION IF EXISTS public.sync_approved_venue_photos();
DROP FUNCTION IF EXISTS public.guard_problem_report_media_update();
DROP FUNCTION IF EXISTS public.validate_venue_photo_cabinet();
DROP FUNCTION IF EXISTS public.guard_forum_post_update();
DROP FUNCTION IF EXISTS public.guard_forum_thread_update();
DROP FUNCTION IF EXISTS public.guard_problem_report_update();
DROP FUNCTION IF EXISTS public.guard_venue_cabinet_update();
DROP FUNCTION IF EXISTS public.guard_profile_update();
DROP FUNCTION IF EXISTS public.enforce_server_timestamps();
DROP FUNCTION IF EXISTS public.sync_thread_reply_stats();
DROP FUNCTION IF EXISTS public.validate_forum_post_parent();
DROP FUNCTION IF EXISTS public.prevent_venue_revisions_update();
DROP FUNCTION IF EXISTS public.validate_problem_report_cabinet();
DROP FUNCTION IF EXISTS public.sync_venue_location();
DROP FUNCTION IF EXISTS public.handle_new_user();
DROP FUNCTION IF EXISTS public.set_updated_at();

COMMIT;
