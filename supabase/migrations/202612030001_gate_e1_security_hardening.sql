-- =============================================================================
-- RHYVIA Migration 202612030001: Gate E1 Security & Account-Delete Hardening
-- =============================================================================
-- Additive security hardening migration:
-- 1. F-B09: Allow privileged service_role / DB maintenance cleanup of
--    problem_reports.media_url / media_type in guard_problem_report_media_update()
--    while continuing to block non-moderator authenticated mutations.
-- 2. F-B11: Harden legacy report-media storage bucket to private (public = false)
--    and restrict storage.objects SELECT policy for report-media to owner or
--    active moderator/admin (removing anonymous public read).
-- 3. F-DB04: Align claim_media_deletion_jobs() and complete_media_deletion_job()
--    internal role guards with 202612020002's stricter service_role/session_user
--    check pattern.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. F-B09: Repair guard_problem_report_media_update() for service_role cleanup
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.guard_problem_report_media_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_active_role text := COALESCE(current_setting('role', true), '');
  v_is_privileged boolean :=
    auth.uid() IS NULL
    AND (
      v_active_role = 'service_role'
      OR (v_active_role IN ('none', 'postgres', 'supabase_admin') AND session_user IN ('postgres', 'supabase_admin'))
    );
BEGIN
  IF NOT v_is_privileged AND NOT public.is_mod_or_admin() THEN
    IF NEW.media_url IS DISTINCT FROM OLD.media_url
       OR NEW.media_type IS DISTINCT FROM OLD.media_type THEN
      RAISE EXCEPTION 'IMMUTABLE_REPORT_FIELDS';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

-- -----------------------------------------------------------------------------
-- 2. F-B11: Make legacy report-media bucket private & restrict read RLS
-- -----------------------------------------------------------------------------
UPDATE storage.buckets
   SET public = false
 WHERE id = 'report-media';

DROP POLICY IF EXISTS "rhyvia_media_public_read" ON storage.objects;
CREATE POLICY "rhyvia_media_public_read"
  ON storage.objects FOR SELECT
  USING (bucket_id = 'venue-media');

DROP POLICY IF EXISTS "rhyvia_report_media_authorized_read" ON storage.objects;
CREATE POLICY "rhyvia_report_media_authorized_read"
  ON storage.objects FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'report-media'
    AND (
      (auth.uid() IS NOT NULL AND (storage.foldername(name))[1] = auth.uid()::text)
      OR public.is_mod_or_admin()
    )
  );

-- -----------------------------------------------------------------------------
-- 3. F-DB04: Align M8 outbox SECURITY DEFINER RPC guards with 202612020002
-- -----------------------------------------------------------------------------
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
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 25), 1), 100);
  v_lease integer := LEAST(GREATEST(COALESCE(p_lease_seconds, 120), 30), 900);
BEGIN
  IF NOT (
    v_active_role = 'service_role'
    OR (v_active_role IN ('none', 'postgres', 'supabase_admin') AND session_user IN ('postgres', 'supabase_admin'))
  ) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  WITH candidates AS (
    SELECT id
      FROM public.media_deletion_outbox
     WHERE (status = 'pending' AND next_attempt_at <= now())
        OR (status = 'processing' AND lease_expires_at IS NOT NULL AND lease_expires_at <= now())
     ORDER BY next_attempt_at ASC, created_at ASC
     LIMIT v_limit
     FOR UPDATE SKIP LOCKED
  )
  UPDATE public.media_deletion_outbox o
     SET status = 'processing',
         attempts = o.attempts + 1,
         lease_expires_at = now() + make_interval(secs => v_lease)
    FROM candidates c
   WHERE o.id = c.id
  RETURNING o.*;
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_media_deletion_job(
  p_job_id uuid,
  p_succeeded boolean,
  p_error_code text DEFAULT NULL
)
RETURNS public.media_deletion_outbox
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_active_role text := COALESCE(current_setting('role', true), '');
  v_job public.media_deletion_outbox;
  v_backoff_secs integer;
BEGIN
  IF NOT (
    v_active_role = 'service_role'
    OR (v_active_role IN ('none', 'postgres', 'supabase_admin') AND session_user IN ('postgres', 'supabase_admin'))
  ) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_job
    FROM public.media_deletion_outbox
   WHERE id = p_job_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'OUTBOX_JOB_NOT_FOUND';
  END IF;

  IF p_succeeded THEN
    UPDATE public.media_deletion_outbox
       SET status = 'succeeded',
           lease_expires_at = NULL,
           completed_at = now(),
           last_error_code = NULL
     WHERE id = p_job_id
     RETURNING * INTO v_job;

    IF v_job.media_object_id IS NOT NULL THEN
      UPDATE public.media_objects
         SET status = 'deleted',
             deletion_status = 'deleted',
             deleted_at = COALESCE(deleted_at, now())
       WHERE id = v_job.media_object_id;
    END IF;
  ELSE
    IF v_job.attempts >= v_job.max_attempts THEN
      UPDATE public.media_deletion_outbox
         SET status = 'dead_letter',
             lease_expires_at = NULL,
             last_error_code = LEFT(COALESCE(p_error_code, 'DELETE_FAILED'), 64)
       WHERE id = p_job_id
       RETURNING * INTO v_job;

      IF v_job.media_object_id IS NOT NULL THEN
        UPDATE public.media_objects
           SET deletion_status = 'failed',
               failure_code = LEFT(COALESCE(p_error_code, 'DELETE_FAILED'), 64)
         WHERE id = v_job.media_object_id
           AND deletion_status <> 'deleted';
      END IF;
    ELSE
      v_backoff_secs := LEAST(3600, (30 * power(2, LEAST(v_job.attempts - 1, 7)))::integer);
      UPDATE public.media_deletion_outbox
         SET status = 'pending',
             lease_expires_at = NULL,
             next_attempt_at = now() + make_interval(secs => v_backoff_secs),
             last_error_code = LEFT(COALESCE(p_error_code, 'DELETE_FAILED'), 64)
       WHERE id = p_job_id
       RETURNING * INTO v_job;
    END IF;
  END IF;

  RETURN v_job;
END;
$$;

-- Re-assert strict least-privilege EXECUTE grants on all 3 updated SECURITY DEFINER functions
REVOKE ALL ON FUNCTION public.guard_problem_report_media_update() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.guard_problem_report_media_update() TO service_role;

REVOKE ALL ON FUNCTION public.claim_media_deletion_jobs(integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_media_deletion_jobs(integer, integer) TO service_role;

REVOKE ALL ON FUNCTION public.complete_media_deletion_job(uuid, boolean, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_media_deletion_job(uuid, boolean, text) TO service_role;

COMMIT;
