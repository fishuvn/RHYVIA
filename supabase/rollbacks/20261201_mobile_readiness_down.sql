-- =============================================================================
-- RHYVIA M0 Staging Rollback / Down-Migration Script
-- =============================================================================
-- Reverts 202612010002_notifications_v1.sql and 202612010001_mobile_readiness.sql
-- on STAGING or DEV environments ONLY.
--
-- IMPORTANT — IRREVERSIBLE DATA LIMITATIONS:
--   1. Account deletions executed via /functions/v1/account-delete CANNOT be
--      reversed by a down migration (auth.users rows & Storage blobs are gone).
--   2. Rows whose author_id / reporter_id / submitted_by / uploaded_by became
--      NULL after account deletion CANNOT automatically revert to NOT NULL +
--      ON DELETE RESTRICT without restoring from a logical pg_dump backup.
--   3. Push notifications already dispatched to FCM / APNs cannot be recalled.
--   4. Dropping notification tables deletes inbox history, preferences, and
--      registered device push tokens permanently unless backed up first.
--
-- Take a full logical backup (`pg_dump`) BEFORE running any down migration.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Revert 202612010002_notifications_v1.sql (Triggers, RPCs, Tables)
-- -----------------------------------------------------------------------------
DROP TRIGGER IF EXISTS trg_profiles_security_notify ON public.profiles;
DROP TRIGGER IF EXISTS trg_problem_reports_notify ON public.problem_reports;
DROP TRIGGER IF EXISTS trg_venue_change_requests_notify ON public.venue_change_requests;
DROP TRIGGER IF EXISTS trg_forum_posts_notify ON public.forum_posts;

DROP FUNCTION IF EXISTS public.notify_on_profile_security_change();
DROP FUNCTION IF EXISTS public.notify_on_problem_report_update();
DROP FUNCTION IF EXISTS public.notify_on_venue_change_decision();
DROP FUNCTION IF EXISTS public.notify_on_forum_post();

DROP FUNCTION IF EXISTS public.complete_notification_delivery(uuid, text, text, timestamptz, boolean);
DROP FUNCTION IF EXISTS public.claim_notification_deliveries(integer, integer);
DROP FUNCTION IF EXISTS public.enqueue_notification(uuid, uuid, text, text, text, text, text, uuid, text);
DROP FUNCTION IF EXISTS public.mark_all_notifications_read();
DROP FUNCTION IF EXISTS public.register_push_token(text, text, text, text, text, text);

DROP TABLE IF EXISTS public.notification_deliveries;
DROP TABLE IF EXISTS public.device_push_tokens;
DROP TABLE IF EXISTS public.notification_preferences;
DROP TABLE IF EXISTS public.notifications;
DROP FUNCTION IF EXISTS public.guard_notification_update();

-- -----------------------------------------------------------------------------
-- 2. Revert 202612010001_mobile_readiness.sql (app_config, RPCs, Rate Limits, Idempotency)
-- -----------------------------------------------------------------------------
DROP TABLE IF EXISTS public.app_config;

DROP FUNCTION IF EXISTS public.mod_upsert_game(text, text, text, text, text, boolean, integer);
DROP FUNCTION IF EXISTS public.mod_upsert_song(jsonb, jsonb);
DROP FUNCTION IF EXISTS public.mod_resolve_content_flag(uuid, text, boolean);
DROP FUNCTION IF EXISTS public.mod_update_problem_report(uuid, text, text, text, text, boolean);
DROP FUNCTION IF EXISTS public.toggle_forum_vote(text, uuid);

DROP TRIGGER IF EXISTS trg_venue_photos_rate_limit ON public.venue_photos;
DROP TRIGGER IF EXISTS trg_venue_change_requests_rate_limit ON public.venue_change_requests;
DROP TRIGGER IF EXISTS trg_problem_reports_rate_limit ON public.problem_reports;
DROP TRIGGER IF EXISTS trg_content_flags_rate_limit ON public.content_flags;
DROP TRIGGER IF EXISTS trg_forum_posts_rate_limit ON public.forum_posts;
DROP TRIGGER IF EXISTS trg_forum_threads_rate_limit ON public.forum_threads;

DROP FUNCTION IF EXISTS public.enforce_write_rate_limit();
DROP FUNCTION IF EXISTS public.consume_rate_limit(uuid, text, integer, integer);
DROP TABLE IF EXISTS public.rate_limit_buckets;

DROP INDEX IF EXISTS public.idx_forum_posts_idempotency;
DROP INDEX IF EXISTS public.idx_forum_threads_idempotency;
DROP INDEX IF EXISTS public.idx_venue_photos_idempotency;
DROP INDEX IF EXISTS public.idx_venue_change_requests_idempotency;
DROP INDEX IF EXISTS public.idx_problem_reports_idempotency;

ALTER TABLE IF EXISTS public.forum_posts DROP COLUMN IF EXISTS client_request_id;
ALTER TABLE IF EXISTS public.forum_threads DROP COLUMN IF EXISTS client_request_id;
ALTER TABLE IF EXISTS public.venue_photos DROP COLUMN IF EXISTS client_request_id;
ALTER TABLE IF EXISTS public.venue_change_requests DROP COLUMN IF EXISTS client_request_id;
ALTER TABLE IF EXISTS public.problem_reports DROP COLUMN IF EXISTS client_request_id;

-- NOTE: The 6 relaxed FKs (ON DELETE SET NULL) are intentionally NOT forced
-- back to NOT NULL + ON DELETE RESTRICT here because any NULL rows created by
-- prior account deletions would cause ALTER COLUMN ... SET NOT NULL to fail.
-- Keeping ON DELETE SET NULL is forward-fix-only and 100% backward-compatible.

COMMIT;
