-- =============================================================================
-- RHYVIA Migration 202612040002: Gate E2.3 Outbox Bucket-Scoped Claiming (R-01)
-- =============================================================================
-- Minimal additive RPC hardening (ZERO table schema changes).
--
-- In RHYVIA's shared-Supabase architecture (dfngybicrsbgbdwcefin), both staging
-- and production applications share public.media_deletion_outbox while using
-- distinct storage buckets. Any unscoped claim against media_deletion_outbox
-- would allow a staging worker or direct service_role caller to claim, lock,
-- burn attempts on, or dead-letter production deletion jobs.
--
-- Replaces public.claim_media_deletion_jobs with a strictly scoped 4-argument
-- fail-closed signature (NO unscoped legacy 2-arg overload, NO NULL defaults):
--   public.claim_media_deletion_jobs(
--     p_limit integer,
--     p_lease_seconds integer,
--     p_provider text,
--     p_allowed_buckets text[]
--   )
--
-- Database-enforced fail-closed invariants (even for service_role callers):
--   1. Rejects NULL or blank p_provider (OUTBOX_PROVIDER_REQUIRED, 22023).
--   2. Rejects unsupported providers outside ('cloudflare_r2', 'supabase_storage')
--      (INVALID_OUTBOX_PROVIDER, 22023).
--   3. Rejects NULL, empty, or multi-dimensional p_allowed_buckets
--      (OUTBOX_BUCKETS_REQUIRED / INVALID_OUTBOX_BUCKET, 22023).
--   4. Rejects oversized allowlists (> 16 buckets), NULL/blank/wildcard/malformed
--      bucket names, or buckets unauthorized for the specified provider
--      (INVALID_OUTBOX_BUCKET, 22023).
--   5. Rejects mixing staging/non-production and production R2 buckets in a single
--      claim (MIXED_ENVIRONMENT_BUCKETS, 22023).
--   6. Repairs public.complete_media_deletion_job(uuid, boolean, text) so successful
--      completions write valid status = 'completed' and updated_at = now() (fixing the
--      202612030001 regression that referenced non-existent completed_at and invalid
--      status = 'succeeded') while preserving the strict internal database role guard.
--   7. Preserves SECURITY DEFINER, pinned search_path = public, extensions, pg_temp,
--      service_role-only EXECUTE ACL, and internal database execution-role guard.
--
-- Paired rollback: supabase/rollbacks/20261204_gate_e2_3_outbox_bucket_scoping_down.sql
-- =============================================================================

BEGIN;

SET search_path = public, extensions;

DROP FUNCTION IF EXISTS public.claim_media_deletion_jobs(integer, integer);
DROP FUNCTION IF EXISTS public.claim_media_deletion_jobs(integer, integer, text, text[]);

CREATE OR REPLACE FUNCTION public.claim_media_deletion_jobs(
  p_limit integer,
  p_lease_seconds integer,
  p_provider text,
  p_allowed_buckets text[]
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
  v_bucket_count integer;
  v_bucket text;
  v_buckets text[] := ARRAY[]::text[];
  v_has_staging_r2 boolean := false;
  v_has_prod_r2 boolean := false;
BEGIN
  -- 1. Enforce database execution context (never trust user-controlled JWT claims)
  IF NOT (
    v_active_role = 'service_role'
    OR (v_active_role IN ('none', 'postgres', 'supabase_admin') AND session_user IN ('postgres', 'supabase_admin'))
  ) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;

  -- 2. Require explicit, valid storage provider (fail closed on NULL/blank/unknown)
  IF v_provider IS NULL THEN
    RAISE EXCEPTION 'OUTBOX_PROVIDER_REQUIRED: p_provider must be explicitly provided.'
      USING ERRCODE = '22023';
  END IF;

  IF v_provider NOT IN ('cloudflare_r2', 'supabase_storage') THEN
    RAISE EXCEPTION 'INVALID_OUTBOX_PROVIDER: unsupported provider "%".', v_provider
      USING ERRCODE = '22023';
  END IF;

  -- 3. Require explicit, 1-dimensional, non-empty, bounded bucket allowlist
  IF p_allowed_buckets IS NULL OR cardinality(p_allowed_buckets) = 0 THEN
    RAISE EXCEPTION 'OUTBOX_BUCKETS_REQUIRED: p_allowed_buckets must contain at least one explicit bucket.'
      USING ERRCODE = '22023';
  END IF;

  IF array_ndims(p_allowed_buckets) IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'INVALID_OUTBOX_BUCKET: p_allowed_buckets must be a 1-dimensional text array.'
      USING ERRCODE = '22023';
  END IF;

  v_bucket_count := cardinality(p_allowed_buckets);
  IF v_bucket_count > 16 THEN
    RAISE EXCEPTION 'INVALID_OUTBOX_BUCKET: p_allowed_buckets exceeds maximum of 16 buckets.'
      USING ERRCODE = '22023';
  END IF;

  -- 4. Strictly validate every bucket name against provider-specific syntax & policy
  FOREACH v_bucket IN ARRAY p_allowed_buckets LOOP
    IF v_bucket IS NULL OR btrim(v_bucket) = '' OR v_bucket <> btrim(v_bucket) THEN
      RAISE EXCEPTION 'INVALID_OUTBOX_BUCKET: bucket names must be non-empty without surrounding whitespace.'
        USING ERRCODE = '22023';
    END IF;

    IF v_provider = 'supabase_storage' THEN
      IF v_bucket NOT IN ('venue-media', 'report-media') THEN
        RAISE EXCEPTION 'INVALID_OUTBOX_BUCKET: bucket "%" is not authorized for supabase_storage.', v_bucket
          USING ERRCODE = '22023';
      END IF;
    ELSIF v_provider = 'cloudflare_r2' THEN
      IF v_bucket !~ '^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$' THEN
        RAISE EXCEPTION 'INVALID_OUTBOX_BUCKET: bucket "%" does not match strict R2 bucket syntax.', v_bucket
          USING ERRCODE = '22023';
      END IF;
      -- Exhaustive classification (Gate E2.3.5 NEW-M2): any valid R2 bucket not explicitly
      -- tagged as a non-production environment is classified as production (fail closed).
      IF v_bucket IN ('rhyvia-media-staging', 'rhyvia-media-private-staging')
         OR v_bucket ~ '(^|-)(staging|stg|preview|dev|development|test|local|sandbox|qa|uat)(-|$)' THEN
        v_has_staging_r2 := true;
      ELSE
        v_has_prod_r2 := true;
      END IF;
    END IF;

    v_buckets := array_append(v_buckets, v_bucket);
  END LOOP;

  -- 5. Reject mixed staging + production R2 buckets in a single claim
  IF v_has_staging_r2 AND v_has_prod_r2 THEN
    RAISE EXCEPTION 'MIXED_ENVIRONMENT_BUCKETS: cannot claim staging and production R2 buckets in the same invocation.'
      USING ERRCODE = '22023';
  END IF;

  -- 6. Atomically claim ONLY jobs matching the exact validated provider & bucket allowlist
  RETURN QUERY
  WITH candidates AS (
    SELECT id
      FROM public.media_deletion_outbox
     WHERE (
             (status = 'pending' AND next_attempt_at <= now())
             OR (status = 'processing' AND lease_expires_at IS NOT NULL AND lease_expires_at <= now())
           )
       AND provider = v_provider
       AND bucket = ANY(v_buckets)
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

-- Repair complete_media_deletion_job (Gate E2.3.3 / H-1):
-- Fixes the 202612030001 regression that set status = 'succeeded' (violating M8
-- CHECK constraint) and referenced non-existent column completed_at, while keeping
-- the strict database-execution-role guard and service_role-only EXECUTE ACL.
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

  IF p_succeeded IS NULL THEN
    RAISE EXCEPTION 'OUTBOX_SUCCEEDED_REQUIRED: p_succeeded must not be NULL.'
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_job
    FROM public.media_deletion_outbox
   WHERE id = p_job_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'OUTBOX_JOB_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;

  -- Terminal state guard (Gate E2.3.5 NEW-L1): never regress an already-completed job
  -- back to pending or dead_letter on delayed/duplicate worker callbacks.
  IF v_job.status = 'completed' THEN
    RETURN v_job;
  END IF;

  IF p_succeeded THEN
    UPDATE public.media_deletion_outbox
       SET status = 'completed',
           lease_expires_at = NULL,
           last_error_code = NULL,
           updated_at = now()
     WHERE id = p_job_id
     RETURNING * INTO v_job;

    IF v_job.media_object_id IS NOT NULL THEN
      UPDATE public.media_objects
         SET status = 'deleted',
             deletion_status = 'deleted',
             deleted_at = COALESCE(deleted_at, now()),
             updated_at = now()
       WHERE id = v_job.media_object_id;
    END IF;
  ELSE
    IF v_job.attempts >= v_job.max_attempts THEN
      UPDATE public.media_deletion_outbox
         SET status = 'dead_letter',
             lease_expires_at = NULL,
             last_error_code = LEFT(COALESCE(p_error_code, 'DELETE_FAILED'), 64),
             updated_at = now()
       WHERE id = p_job_id
       RETURNING * INTO v_job;

      IF v_job.media_object_id IS NOT NULL THEN
        UPDATE public.media_objects
           SET deletion_status = 'failed',
               failure_code = LEFT(COALESCE(p_error_code, 'DELETE_FAILED'), 64),
               updated_at = now()
         WHERE id = v_job.media_object_id
           AND deletion_status <> 'deleted';
      END IF;
    ELSE
      v_backoff_secs := LEAST(3600, (30 * power(2, LEAST(GREATEST(v_job.attempts - 1, 0), 7)))::integer);
      UPDATE public.media_deletion_outbox
         SET status = 'pending',
             lease_expires_at = NULL,
             next_attempt_at = now() + make_interval(secs => v_backoff_secs),
             last_error_code = LEFT(COALESCE(p_error_code, 'DELETE_FAILED'), 64),
             updated_at = now()
       WHERE id = p_job_id
       RETURNING * INTO v_job;
    END IF;
  END IF;

  RETURN v_job;
END;
$$;

REVOKE ALL ON FUNCTION public.complete_media_deletion_job(uuid, boolean, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_media_deletion_job(uuid, boolean, text) TO service_role;

COMMIT;
