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
-- 2. Drop all application RPCs (core + M0 mobile readiness + notifications + M8 media + Gate E2.1 Shield + Gate E atomic admin delete)
-- -----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.recover_stale_account_deletion_reservation(uuid, uuid, integer);
DROP FUNCTION IF EXISTS public.finalize_account_deletion_reservation(uuid, uuid);
DROP FUNCTION IF EXISTS public.release_account_deletion_reservation(uuid, uuid);
DROP FUNCTION IF EXISTS public.mark_account_deletion_in_flight(uuid, uuid);
DROP FUNCTION IF EXISTS public.reserve_account_deletion(uuid, integer);
DROP FUNCTION IF EXISTS public.cabinet_has_open_high_report(uuid);
DROP FUNCTION IF EXISTS public.venue_open_report_count(uuid);
DROP FUNCTION IF EXISTS public.get_public_venue_revisions(uuid, integer);
DROP FUNCTION IF EXISTS public.get_recent_public_problem_reports(integer);
DROP FUNCTION IF EXISTS public.get_public_venue_problem_reports(uuid, integer);
DROP FUNCTION IF EXISTS public.get_public_profiles(uuid[]);
DROP FUNCTION IF EXISTS public.complete_media_deletion_job(uuid, boolean, text);
DROP FUNCTION IF EXISTS public.claim_media_deletion_jobs(integer, integer, text, text[]);
DROP FUNCTION IF EXISTS public.claim_media_deletion_jobs(integer, integer);
DROP FUNCTION IF EXISTS public.complete_notification_delivery(uuid, text, text, timestamptz, boolean);
DROP FUNCTION IF EXISTS public.claim_notification_deliveries(integer, integer);
DROP FUNCTION IF EXISTS public.enqueue_notification(uuid, uuid, text, text, text, text, text, uuid, text);
DROP FUNCTION IF EXISTS public.mark_all_notifications_read();
DROP FUNCTION IF EXISTS public.register_push_token(text, text, text, text, text, text);
DROP FUNCTION IF EXISTS public.mod_upsert_game(text, text, text, text, text, boolean, integer);
DROP FUNCTION IF EXISTS public.mod_upsert_song(jsonb, jsonb);
DROP FUNCTION IF EXISTS public.mod_resolve_content_flag(uuid, text, boolean);
DROP FUNCTION IF EXISTS public.mod_update_problem_report(uuid, text, text, text, text, boolean);
DROP FUNCTION IF EXISTS public.toggle_forum_vote(text, uuid);
DROP FUNCTION IF EXISTS public.search_songs(text, text, text, text, numeric, numeric, text, text, integer, integer);
DROP FUNCTION IF EXISTS public.set_user_ban(uuid, boolean, boolean);
DROP FUNCTION IF EXISTS public.revert_venue_revision(uuid, uuid, text);
DROP FUNCTION IF EXISTS public.set_venue_verified(uuid, boolean);
DROP FUNCTION IF EXISTS public.mod_update_venue(uuid, jsonb, text);
DROP FUNCTION IF EXISTS public.reject_venue_change_request(uuid, text);
DROP FUNCTION IF EXISTS public.approve_venue_change_request(uuid, text, boolean, boolean);
DROP FUNCTION IF EXISTS public.confirm_cabinet_working(uuid);
DROP FUNCTION IF EXISTS public.get_venues_in_bounds(double precision, double precision, double precision, double precision, text[], boolean, boolean, text, text, integer, integer);
DROP FUNCTION IF EXISTS public.get_venues_in_bounds(double precision, double precision, double precision, double precision, text[], boolean, boolean, text);
DROP FUNCTION IF EXISTS public.search_nearby_venues(double precision, double precision, double precision, text[], text, boolean, boolean, text, integer, integer, integer);
DROP FUNCTION IF EXISTS public.search_nearby_venues(double precision, double precision, double precision, text[], text, boolean, boolean, text, integer, integer);

-- -----------------------------------------------------------------------------
-- 3. Drop RLS helper functions (after policies are removed with tables or explicitly)
-- -----------------------------------------------------------------------------
-- Break circular & cross-module FKs (drop triggers referencing media columns first)
DROP TRIGGER IF EXISTS trg_media_objects_0_acquire_admin_deletion_guard_lock_del ON public.media_objects;
DROP TRIGGER IF EXISTS trg_profiles_guard_last_active_admin_delete ON public.profiles;
DROP TRIGGER IF EXISTS trg_profiles_z_guard_last_active_admin_mutation ON public.profiles;
DROP TRIGGER IF EXISTS trg_profiles_guard_last_active_admin_mutation ON public.profiles;
DROP TRIGGER IF EXISTS trg_profiles_0_acquire_admin_deletion_guard_lock_del ON public.profiles;
DROP TRIGGER IF EXISTS trg_profiles_0_acquire_admin_deletion_guard_lock_upd ON public.profiles;
DROP TRIGGER IF EXISTS trg_profiles_guard_avatar_media ON public.profiles;
DROP TRIGGER IF EXISTS trg_venue_photos_guard_media_attach ON public.venue_photos;
DROP TRIGGER IF EXISTS trg_problem_reports_guard_media_attach ON public.problem_reports;
DROP TRIGGER IF EXISTS trg_profiles_enqueue_avatar_replace ON public.profiles;
DROP TRIGGER IF EXISTS trg_venue_photos_enqueue_media_delete ON public.venue_photos;
DROP TRIGGER IF EXISTS trg_problem_reports_enqueue_media_delete ON public.problem_reports;
ALTER TABLE IF EXISTS public.venue_change_requests
  DROP CONSTRAINT IF EXISTS fk_venue_change_requests_base_revision;
ALTER TABLE IF EXISTS public.profiles
  DROP COLUMN IF EXISTS avatar_media_id;
ALTER TABLE IF EXISTS public.venue_photos
  DROP COLUMN IF EXISTS media_id;
ALTER TABLE IF EXISTS public.problem_reports
  DROP COLUMN IF EXISTS media_id;

-- -----------------------------------------------------------------------------
-- 4. Drop tables in strict reverse dependency order
-- -----------------------------------------------------------------------------
-- Atomic account deletion guard (Gate E)
DROP TABLE IF EXISTS public.account_deletion_reservations;

-- Media infrastructure (M8)
DROP TABLE IF EXISTS public.media_deletion_outbox;
DROP TABLE IF EXISTS public.media_objects;

-- Notifications, rate limiting & mobile app_config (M0)
DROP TABLE IF EXISTS public.notification_deliveries;
DROP TABLE IF EXISTS public.device_push_tokens;
DROP TABLE IF EXISTS public.notification_preferences;
DROP TABLE IF EXISTS public.notifications;
DROP TABLE IF EXISTS public.rate_limit_buckets;
DROP TABLE IF EXISTS public.app_config;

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
-- 5. Drop storage.objects policies, RLS helpers & trigger functions
-- -----------------------------------------------------------------------------
DROP POLICY IF EXISTS "rhyvia_media_public_read" ON storage.objects;
DROP POLICY IF EXISTS "rhyvia_media_auth_upload_own_folder" ON storage.objects;
DROP POLICY IF EXISTS "rhyvia_media_delete_own_or_mod" ON storage.objects;
DROP POLICY IF EXISTS "rhyvia_report_media_authorized_read" ON storage.objects;

DROP FUNCTION IF EXISTS public.is_flaggable_problem_report(uuid);
DROP FUNCTION IF EXISTS public.is_admin();
DROP FUNCTION IF EXISTS public.is_mod_or_admin();
DROP FUNCTION IF EXISTS public.is_not_banned();
DROP FUNCTION IF EXISTS public.current_user_role();

DROP FUNCTION IF EXISTS public.acquire_admin_deletion_guard_lock();
DROP FUNCTION IF EXISTS public.guard_last_active_admin_delete();
DROP FUNCTION IF EXISTS public.guard_last_active_admin_mutation();
DROP FUNCTION IF EXISTS public.enqueue_media_deletion_on_entity_delete();
DROP FUNCTION IF EXISTS public.guard_entity_media_attach();
DROP FUNCTION IF EXISTS public.notify_on_profile_security_change();
DROP FUNCTION IF EXISTS public.notify_on_problem_report_update();
DROP FUNCTION IF EXISTS public.notify_on_venue_change_decision();
DROP FUNCTION IF EXISTS public.notify_on_forum_post();
DROP FUNCTION IF EXISTS public.guard_notification_update();
DROP FUNCTION IF EXISTS public.enforce_write_rate_limit();
DROP FUNCTION IF EXISTS public.consume_rate_limit(uuid, text, integer, integer);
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
