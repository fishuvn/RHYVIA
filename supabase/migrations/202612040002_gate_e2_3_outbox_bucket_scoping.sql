-- =============================================================================
-- RHYVIA Migration 202612040002: Gate E2.3 Outbox Bucket-Scoped Claiming (R-01)
-- =============================================================================
-- Minimal additive RPC extension (ZERO table schema changes).
--
-- In RHYVIA's shared-Supabase architecture (dfngybicrsbgbdwcefin), both staging
-- and production applications share public.media_deletion_outbox while using
-- distinct R2 buckets. Without SQL-level bucket scoping, a staging worker
-- claiming from media_deletion_outbox could claim, lock, increment attempts on,
-- or dead-letter production deletion jobs (and previously could silently route
-- deletions to the wrong bucket).
--
-- Extends public.claim_media_deletion_jobs with optional trailing filters:
--   - p_provider text DEFAULT NULL
--   - p_allowed_buckets text[] DEFAULT NULL
--
-- When p_provider / p_allowed_buckets are passed, only matching outbox rows are
-- claimed atomically via FOR UPDATE SKIP LOCKED. Legacy/foreign-bucket rows are
-- left untouched (never claimed, never locked, never silently reinterpreted).
--
-- Paired rollback: supabase/rollbacks/20261204_gate_e2_3_outbox_bucket_scoping_down.sql
-- =============================================================================

BEGIN;

SET search_path = public, extensions;

DROP FUNCTION IF EXISTS public.claim_media_deletion_jobs(integer, integer);
DROP FUNCTION IF EXISTS public.claim_media_deletion_jobs(integer, integer, text, text[]);

CREATE OR REPLACE FUNCTION public.claim_media_deletion_jobs(
  p_limit integer DEFAULT 25,
  p_lease_seconds integer DEFAULT 120,
  p_provider text DEFAULT NULL,
  p_allowed_buckets text[] DEFAULT NULL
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
  v_provider text := NULLIF(btrim(COALESCE(p_provider, '')), '');
BEGIN
  IF NOT (
    v_active_role = 'service_role'
    OR (v_active_role IN ('none', 'postgres', 'supabase_admin') AND session_user IN ('postgres', 'supabase_admin'))
  ) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;

  -- Fail closed when an explicit empty bucket allowlist is passed
  IF p_allowed_buckets IS NOT NULL AND COALESCE(array_length(p_allowed_buckets, 1), 0) = 0 THEN
    RETURN;
  END IF;

  RETURN QUERY
  WITH candidates AS (
    SELECT id
      FROM public.media_deletion_outbox
     WHERE (
             (status = 'pending' AND next_attempt_at <= now())
             OR (status = 'processing' AND lease_expires_at IS NOT NULL AND lease_expires_at <= now())
           )
       AND (v_provider IS NULL OR provider = v_provider)
       AND (p_allowed_buckets IS NULL OR bucket = ANY(p_allowed_buckets))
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

REVOKE ALL ON FUNCTION public.claim_media_deletion_jobs(integer, integer, text, text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_media_deletion_jobs(integer, integer, text, text[]) TO service_role;

COMMIT;
