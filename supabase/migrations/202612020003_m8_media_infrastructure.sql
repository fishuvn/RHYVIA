-- =============================================================================
-- RHYVIA Migration 0009 (M8): Provider-Independent Media Infrastructure
-- =============================================================================
-- Purely additive schema for Cloudflare R2 + Cloudflare Images media metadata,
-- ownership, private access boundaries, and durable retryable object deletion.
--
-- IMPORTANT:
--   - Does NOT modify existing storage.buckets or storage.objects RLS policies.
--   - Does NOT migrate, rewrite, or delete any existing Supabase Storage object.
--   - Paired rollback: supabase/rollbacks/20261202_m8_media_infrastructure_down.sql
-- =============================================================================

-- 1. Canonical Media Objects table
CREATE TABLE IF NOT EXISTS public.media_objects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  provider text NOT NULL
    CHECK (provider IN ('cloudflare_r2', 'supabase_storage')),
  bucket text NOT NULL
    CHECK (char_length(bucket) BETWEEN 1 AND 128),
  object_key text NOT NULL UNIQUE
    CHECK (
      char_length(object_key) BETWEEN 3 AND 512
      AND object_key !~ '\.\.'
      AND object_key !~ '^/'
      AND object_key !~ '[\\\s]'
    ),
  purpose text NOT NULL
    CHECK (purpose IN ('venue_photo', 'avatar', 'report_media')),
  visibility text NOT NULL
    CHECK (visibility IN ('public', 'private')),
  mime_type text NOT NULL
    CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp', 'image/avif')),
  expected_byte_size bigint NOT NULL
    CHECK (expected_byte_size > 0 AND expected_byte_size <= 8388608),
  byte_size bigint
    CHECK (byte_size IS NULL OR (byte_size > 0 AND byte_size <= 8388608)),
  width integer
    CHECK (width IS NULL OR (width > 0 AND width <= 8192)),
  height integer
    CHECK (height IS NULL OR (height > 0 AND height <= 8192)),
  orientation smallint
    CHECK (orientation IS NULL OR orientation BETWEEN 1 AND 8),
  sha256_checksum text
    CHECK (sha256_checksum IS NULL OR sha256_checksum ~ '^[0-9a-f]{64}$'),
  exif_stripped boolean NOT NULL DEFAULT false,
  variants jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(variants) = 'object'),
  status text NOT NULL DEFAULT 'pending_upload'
    CHECK (status IN ('pending_upload', 'processing', 'ready', 'failed', 'pending_delete', 'deleted')),
  deletion_status text NOT NULL DEFAULT 'active'
    CHECK (deletion_status IN ('active', 'queued', 'deleted', 'failed')),
  client_request_id uuid,
  entity_type text
    CHECK (entity_type IS NULL OR entity_type IN ('venue', 'profile', 'problem_report', 'venue_change_request')),
  entity_id uuid,
  upload_expires_at timestamptz NOT NULL,
  finalized_at timestamptz,
  deleted_at timestamptz,
  failure_code text
    CHECK (failure_code IS NULL OR char_length(failure_code) <= 64),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),

  -- Hard privacy invariant: report media MUST always be private in media_objects
  CONSTRAINT media_objects_report_private_check
    CHECK (purpose <> 'report_media' OR visibility = 'private'),

  -- Ready assets must carry verified dimensions, byte size, and finalization timestamp
  CONSTRAINT media_objects_ready_metadata_check
    CHECK (
      status <> 'ready'
      OR (
        byte_size IS NOT NULL
        AND width IS NOT NULL
        AND height IS NOT NULL
        AND finalized_at IS NOT NULL
      )
    ),

  -- Entity type and entity_id must be set or cleared together
  CONSTRAINT media_objects_entity_pair_check
    CHECK (
      (entity_type IS NULL AND entity_id IS NULL)
      OR (entity_type IS NOT NULL AND entity_id IS NOT NULL)
    )
);

CREATE INDEX IF NOT EXISTS idx_media_objects_owner_created
  ON public.media_objects (owner_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_media_objects_entity
  ON public.media_objects (entity_type, entity_id)
  WHERE entity_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_media_objects_pending_expiry
  ON public.media_objects (upload_expires_at)
  WHERE status = 'pending_upload';

CREATE UNIQUE INDEX IF NOT EXISTS idx_media_objects_owner_idempotency
  ON public.media_objects (owner_id, client_request_id)
  WHERE owner_id IS NOT NULL AND client_request_id IS NOT NULL;

DROP TRIGGER IF EXISTS trg_media_objects_updated_at ON public.media_objects;
CREATE TRIGGER trg_media_objects_updated_at
  BEFORE UPDATE ON public.media_objects
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.media_objects ENABLE ROW LEVEL SECURITY;

-- Public ready media is readable by everyone; private/pending media is readable only by owner or mod/admin.
-- All writes (INSERT / UPDATE / DELETE) are server-controlled (service_role) so clients cannot forge
-- object_key, visibility, status = 'ready', or cross-user ownership.
DROP POLICY IF EXISTS media_objects_select_authorized ON public.media_objects;
CREATE POLICY media_objects_select_authorized
  ON public.media_objects
  FOR SELECT
  USING (
    (visibility = 'public' AND status = 'ready' AND deletion_status = 'active')
    OR owner_id = auth.uid()
    OR public.is_mod_or_admin()
  );

-- 2. Durable Retryable Media Deletion Outbox (server-only; ZERO client RLS policies)
CREATE TABLE IF NOT EXISTS public.media_deletion_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  media_object_id uuid REFERENCES public.media_objects(id) ON DELETE SET NULL,
  provider text NOT NULL
    CHECK (provider IN ('cloudflare_r2', 'supabase_storage')),
  bucket text NOT NULL
    CHECK (char_length(bucket) BETWEEN 1 AND 128),
  object_key text NOT NULL
    CHECK (
      char_length(object_key) BETWEEN 3 AND 512
      AND object_key !~ '\.\.'
      AND object_key !~ '^/'
      AND object_key !~ '[\\\s]'
    ),
  reason text NOT NULL
    CHECK (
      reason IN (
        'user_delete',
        'mod_delete',
        'replace',
        'account_delete',
        'entity_delete',
        'expired_pending',
        'failed_processing',
        'migration_cleanup'
      )
    ),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'completed', 'dead_letter')),
  attempts integer NOT NULL DEFAULT 0
    CHECK (attempts >= 0),
  max_attempts integer NOT NULL DEFAULT 8
    CHECK (max_attempts BETWEEN 1 AND 20),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  lease_expires_at timestamptz,
  last_error_code text
    CHECK (last_error_code IS NULL OR char_length(last_error_code) <= 64),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_media_deletion_outbox_due
  ON public.media_deletion_outbox (status, next_attempt_at)
  WHERE status IN ('pending', 'processing');

CREATE UNIQUE INDEX IF NOT EXISTS idx_media_deletion_outbox_active_object
  ON public.media_deletion_outbox (provider, bucket, object_key)
  WHERE status IN ('pending', 'processing');

DROP TRIGGER IF EXISTS trg_media_deletion_outbox_updated_at ON public.media_deletion_outbox;
CREATE TRIGGER trg_media_deletion_outbox_updated_at
  BEFORE UPDATE ON public.media_deletion_outbox
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.media_deletion_outbox ENABLE ROW LEVEL SECURITY;

-- 3. Additive nullable media_id links on existing entity tables (non-breaking)
ALTER TABLE public.venue_photos
  ADD COLUMN IF NOT EXISTS media_id uuid REFERENCES public.media_objects(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_venue_photos_media_id
  ON public.venue_photos (media_id)
  WHERE media_id IS NOT NULL;

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS avatar_media_id uuid REFERENCES public.media_objects(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_profiles_avatar_media_id
  ON public.profiles (avatar_media_id)
  WHERE avatar_media_id IS NOT NULL;

ALTER TABLE public.problem_reports
  ADD COLUMN IF NOT EXISTS media_id uuid REFERENCES public.media_objects(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_problem_reports_media_id
  ON public.problem_reports (media_id)
  WHERE media_id IS NOT NULL;

-- 4. Internal trigger: enqueue durable object deletion when a linked venue_photo is deleted
--    or a profile's avatar_media_id is replaced/cleared.
CREATE OR REPLACE FUNCTION public.enqueue_media_deletion_on_entity_delete()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_media_id uuid;
  v_reason text;
  v_obj public.media_objects%ROWTYPE;
BEGIN
  IF TG_TABLE_NAME = 'venue_photos' THEN
    v_media_id := OLD.media_id;
    v_reason := 'entity_delete';
  ELSIF TG_TABLE_NAME = 'profiles' THEN
    IF OLD.avatar_media_id IS NOT NULL AND OLD.avatar_media_id IS DISTINCT FROM NEW.avatar_media_id THEN
      v_media_id := OLD.avatar_media_id;
      v_reason := 'replace';
    END IF;
  END IF;

  IF v_media_id IS NULL THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  SELECT * INTO v_obj
  FROM public.media_objects
  WHERE id = v_media_id;

  IF FOUND AND v_obj.deletion_status <> 'deleted' THEN
    UPDATE public.media_objects
    SET status = 'pending_delete',
        deletion_status = 'queued'
    WHERE id = v_obj.id
      AND deletion_status <> 'deleted';

    INSERT INTO public.media_deletion_outbox (
      media_object_id,
      provider,
      bucket,
      object_key,
      reason,
      status
    )
    VALUES (
      v_obj.id,
      v_obj.provider,
      v_obj.bucket,
      v_obj.object_key,
      v_reason,
      'pending'
    )
    ON CONFLICT DO NOTHING;
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$$;

REVOKE ALL ON FUNCTION public.enqueue_media_deletion_on_entity_delete() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enqueue_media_deletion_on_entity_delete() TO service_role;

DROP TRIGGER IF EXISTS trg_venue_photos_enqueue_media_delete ON public.venue_photos;
CREATE TRIGGER trg_venue_photos_enqueue_media_delete
  AFTER DELETE ON public.venue_photos
  FOR EACH ROW
  EXECUTE FUNCTION public.enqueue_media_deletion_on_entity_delete();

DROP TRIGGER IF EXISTS trg_profiles_enqueue_avatar_replace ON public.profiles;
CREATE TRIGGER trg_profiles_enqueue_avatar_replace
  AFTER UPDATE OF avatar_media_id ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.enqueue_media_deletion_on_entity_delete();

-- 5. Service-role-only worker RPCs for durable media deletion outbox (SKIP LOCKED + lease)
CREATE OR REPLACE FUNCTION public.claim_media_deletion_jobs(
  p_limit integer DEFAULT 25,
  p_lease_seconds integer DEFAULT 60
)
RETURNS SETOF public.media_deletion_outbox
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 25), 1), 100);
  v_lease integer := LEAST(GREATEST(COALESCE(p_lease_seconds, 60), 15), 600);
BEGIN
  IF COALESCE(current_setting('role', true), '') <> 'service_role'
     AND current_user <> session_user THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  WITH candidate AS (
    SELECT d.id
    FROM public.media_deletion_outbox d
    WHERE (
      d.status = 'pending'
      AND d.next_attempt_at <= now()
    ) OR (
      d.status = 'processing'
      AND d.lease_expires_at IS NOT NULL
      AND d.lease_expires_at <= now()
    )
    ORDER BY d.next_attempt_at ASC, d.created_at ASC
    LIMIT v_limit
    FOR UPDATE OF d SKIP LOCKED
  )
  UPDATE public.media_deletion_outbox d
  SET status = 'processing',
      attempts = d.attempts + 1,
      lease_expires_at = now() + make_interval(secs => v_lease),
      updated_at = now()
  FROM candidate
  WHERE d.id = candidate.id
  RETURNING d.*;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_media_deletion_jobs(integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_media_deletion_jobs(integer, integer) TO service_role;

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
  v_job public.media_deletion_outbox%ROWTYPE;
  v_backoff_seconds integer;
BEGIN
  IF COALESCE(current_setting('role', true), '') <> 'service_role'
     AND current_user <> session_user THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_job
  FROM public.media_deletion_outbox
  WHERE id = p_job_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE = 'P0002';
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
          last_error_code = left(COALESCE(p_error_code, 'DELETE_FAILED'), 64),
          updated_at = now()
      WHERE id = p_job_id
      RETURNING * INTO v_job;

      IF v_job.media_object_id IS NOT NULL THEN
        UPDATE public.media_objects
        SET deletion_status = 'failed',
            failure_code = left(COALESCE(p_error_code, 'DELETE_FAILED'), 64),
            updated_at = now()
        WHERE id = v_job.media_object_id;
      END IF;
    ELSE
      v_backoff_seconds := LEAST(3600, (POWER(2, LEAST(v_job.attempts, 10))::integer) * 15);
      UPDATE public.media_deletion_outbox
      SET status = 'pending',
          lease_expires_at = NULL,
          next_attempt_at = now() + make_interval(secs => v_backoff_seconds),
          last_error_code = left(COALESCE(p_error_code, 'DELETE_FAILED'), 64),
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
