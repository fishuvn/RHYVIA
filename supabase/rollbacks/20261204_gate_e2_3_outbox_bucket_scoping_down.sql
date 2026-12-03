-- =============================================================================
-- RHYVIA Paired Down-Migration: 202612040002_gate_e2_3_outbox_bucket_scoping.sql
-- =============================================================================
-- Reverts public.claim_media_deletion_jobs to the 2-argument signature from
-- 202612030001_gate_e1_security_hardening.sql. Non-destructive; preserves all
-- outbox and media_objects rows.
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

REVOKE ALL ON FUNCTION public.claim_media_deletion_jobs(integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_media_deletion_jobs(integer, integer) TO service_role;

COMMIT;
