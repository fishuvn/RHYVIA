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
--   3. Rejects NULL or empty p_allowed_buckets (OUTBOX_BUCKETS_REQUIRED, 22023).
--   4. Rejects oversized allowlists (> 16 buckets), NULL/blank/wildcard/malformed
--      bucket names, or buckets unauthorized for the specified provider
--      (INVALID_OUTBOX_BUCKET, 22023).
--   5. Rejects mixing known staging and production R2 buckets in a single claim
--      (MIXED_ENVIRONMENT_BUCKETS, 22023).
--   6. Preserves SECURITY DEFINER, pinned search_path = public, extensions, pg_temp,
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

  -- 3. Require explicit, non-empty, bounded bucket allowlist
  v_bucket_count := COALESCE(array_length(p_allowed_buckets, 1), 0);
  IF p_allowed_buckets IS NULL OR v_bucket_count = 0 THEN
    RAISE EXCEPTION 'OUTBOX_BUCKETS_REQUIRED: p_allowed_buckets must contain at least one explicit bucket.'
      USING ERRCODE = '22023';
  END IF;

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
      IF v_bucket IN ('rhyvia-media-staging', 'rhyvia-media-private-staging') THEN
        v_has_staging_r2 := true;
      END IF;
      IF v_bucket IN ('rhyvia', 'rhyvia-media-private') THEN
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

COMMIT;
