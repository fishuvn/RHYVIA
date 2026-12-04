-- =============================================================================
-- RHYVIA Migration 202612040003: Gate E Media Deletion & Attach Auth Hardening
-- =============================================================================
-- Closes the critical cross-user PostgREST media-deletion vulnerability and
-- hardens entity-to-media attachment/deletion authorization across:
--   - public.profiles.avatar_media_id
--   - public.venue_photos.media_id
--   - public.problem_reports.media_id
--
-- Security invariants enforced at the database layer (blocking direct PostgREST
-- bypasses AND closing attach-vs-delete TOCTOU races):
--   1. Atomic BEFORE INSERT/UPDATE attach guard `public.guard_entity_media_attach()`
--      (SECURITY DEFINER, pinned search_path = public, extensions, pg_temp):
--        - Acquires SELECT ... FOR UPDATE on target public.media_objects row to
--          serialize attachment against concurrent deletion/outbox enqueueing.
--        - Enforces caller authority (non-banned owner for client writes; prevents
--          admins/moderators from attaching or overwriting another user's media
--          via profiles_update_admin, venue_photos_update_mod, or problem_reports).
--        - Enforces strict owner match (`media_objects.owner_id` == entity owner),
--          purpose & visibility match (`avatar`/`public`, `venue_photo`/`public`,
--          `report_media`/`private`), lifecycle state (`status = 'ready'` AND
--          `deletion_status = 'active'`), and entity binding when entity_id is set.
--        - Locks venue_photos.(media_id, uploaded_by, venue_id) and
--          problem_reports.(media_id, reporter_id, venue_id) against non-privileged
--          post-insert mutation.
--   2. Hardens `public.guard_problem_report_media_update()` so problem_reports.media_id
--      cannot be modified post-insert by non-privileged callers (reporters or mods).
--   3. Hardens `public.enqueue_media_deletion_on_entity_delete()` with FOR UPDATE
--      locking, strict purpose & entity-to-media ownership checks, caller
--      authorization, and multi-reference preservation checks across ALL three
--      entity tables (profiles, venue_photos, problem_reports) before marking
--      pending_delete or inserting into media_deletion_outbox.
--   4. Extends cleanup triggers to cover:
--        - profiles: AFTER DELETE OR UPDATE OF avatar_media_id
--        - venue_photos: AFTER DELETE OR UPDATE OF media_id
--        - problem_reports: AFTER DELETE OR UPDATE OF media_id
--   5. Defense-in-depth table-level privilege revocations on media_deletion_outbox
--      and media_objects writes, plus strict service_role-only EXECUTE ACLs.
--
-- Paired rollback:
--   supabase/rollbacks/20261204_gate_e_media_deletion_auth_hardening_down.sql
-- =============================================================================

BEGIN;

SET search_path = public, extensions;

-- -----------------------------------------------------------------------------
-- 1. Defense-in-depth table privilege hardening (media_objects & outbox)
-- -----------------------------------------------------------------------------
REVOKE ALL ON TABLE public.media_deletion_outbox FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.media_deletion_outbox TO service_role;

REVOKE ALL ON TABLE public.media_objects FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.media_objects TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.media_objects TO service_role;

-- -----------------------------------------------------------------------------
-- 2. Atomic BEFORE INSERT/UPDATE media attachment guard (with FOR UPDATE lock)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.guard_entity_media_attach()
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
      OR (
        v_active_role IN ('none', 'postgres', 'supabase_admin', 'supabase_auth_admin')
        AND session_user IN ('postgres', 'supabase_admin', 'supabase_auth_admin')
      )
    );
  v_new_media_id uuid;
  v_expected_owner_id uuid;
  v_expected_purpose text;
  v_expected_visibility text;
  v_media public.media_objects%ROWTYPE;
BEGIN
  IF TG_TABLE_NAME = 'profiles' THEN
    IF TG_OP = 'INSERT' AND NEW.avatar_media_id IS NULL THEN
      RETURN NEW;
    END IF;

    IF TG_OP = 'UPDATE' AND NEW.avatar_media_id IS NOT DISTINCT FROM OLD.avatar_media_id THEN
      RETURN NEW;
    END IF;

    IF NOT v_is_privileged THEN
      IF auth.uid() IS NULL
         OR NEW.id IS DISTINCT FROM auth.uid()
         OR (TG_OP = 'UPDATE' AND OLD.id IS DISTINCT FROM auth.uid())
         OR NOT public.is_not_banned() THEN
        RAISE EXCEPTION 'FORBIDDEN_MEDIA_OWNERSHIP' USING ERRCODE = '42501';
      END IF;
    END IF;

    IF NEW.avatar_media_id IS NULL THEN
      RETURN NEW;
    END IF;

    v_new_media_id := NEW.avatar_media_id;
    v_expected_owner_id := NEW.id;
    v_expected_purpose := 'avatar';
    v_expected_visibility := 'public';

  ELSIF TG_TABLE_NAME = 'venue_photos' THEN
    IF TG_OP = 'UPDATE' THEN
      IF NOT v_is_privileged THEN
        IF NEW.media_id IS DISTINCT FROM OLD.media_id THEN
          RAISE EXCEPTION 'IMMUTABLE_VENUE_PHOTO_MEDIA' USING ERRCODE = '42501';
        END IF;
        IF NEW.uploaded_by IS DISTINCT FROM OLD.uploaded_by
           OR NEW.venue_id IS DISTINCT FROM OLD.venue_id THEN
          RAISE EXCEPTION 'IMMUTABLE_VENUE_PHOTO_FIELDS' USING ERRCODE = '42501';
        END IF;
        RETURN NEW;
      ELSIF NEW.media_id IS NULL
         OR (
           NEW.media_id IS NOT DISTINCT FROM OLD.media_id
           AND NEW.venue_id IS NOT DISTINCT FROM OLD.venue_id
           AND (NEW.uploaded_by IS NULL OR NEW.uploaded_by IS NOT DISTINCT FROM OLD.uploaded_by)
         ) THEN
        RETURN NEW;
      END IF;
    END IF;

    IF NEW.media_id IS NULL THEN
      RETURN NEW;
    END IF;

    IF NOT v_is_privileged THEN
      IF auth.uid() IS NULL
         OR NEW.uploaded_by IS DISTINCT FROM auth.uid()
         OR NOT public.is_not_banned() THEN
        RAISE EXCEPTION 'FORBIDDEN_MEDIA_OWNERSHIP' USING ERRCODE = '42501';
      END IF;
    END IF;

    v_new_media_id := NEW.media_id;
    v_expected_owner_id := NEW.uploaded_by;
    v_expected_purpose := 'venue_photo';
    v_expected_visibility := 'public';

  ELSIF TG_TABLE_NAME = 'problem_reports' THEN
    IF TG_OP = 'UPDATE' THEN
      IF NOT v_is_privileged THEN
        IF NEW.media_id IS DISTINCT FROM OLD.media_id
           OR NEW.reporter_id IS DISTINCT FROM OLD.reporter_id
           OR NEW.venue_id IS DISTINCT FROM OLD.venue_id THEN
          RAISE EXCEPTION 'IMMUTABLE_REPORT_FIELDS' USING ERRCODE = '42501';
        END IF;
        RETURN NEW;
      ELSIF NEW.media_id IS NULL
         OR (
           NEW.media_id IS NOT DISTINCT FROM OLD.media_id
           AND NEW.venue_id IS NOT DISTINCT FROM OLD.venue_id
           AND (NEW.reporter_id IS NULL OR NEW.reporter_id IS NOT DISTINCT FROM OLD.reporter_id)
         ) THEN
        RETURN NEW;
      END IF;
    END IF;

    IF NEW.media_id IS NULL THEN
      RETURN NEW;
    END IF;

    IF NOT v_is_privileged THEN
      IF auth.uid() IS NULL
         OR NEW.reporter_id IS DISTINCT FROM auth.uid()
         OR NOT public.is_not_banned() THEN
        RAISE EXCEPTION 'FORBIDDEN_MEDIA_OWNERSHIP' USING ERRCODE = '42501';
      END IF;
    END IF;

    v_new_media_id := NEW.media_id;
    v_expected_owner_id := NEW.reporter_id;
    v_expected_purpose := 'report_media';
    v_expected_visibility := 'private';
  ELSE
    RETURN NEW;
  END IF;

  -- Lock target media_objects row to serialize attach vs concurrent delete/enqueue.
  -- Scope the FOR UPDATE filter for non-privileged callers so unauthorized probes
  -- never acquire row locks on another user's media_objects row while preserving the
  -- identical 42501 FORBIDDEN_MEDIA_OWNERSHIP anti-oracle response.
  SELECT * INTO v_media
    FROM public.media_objects
   WHERE id = v_new_media_id
     AND (v_is_privileged OR owner_id = v_expected_owner_id)
     FOR UPDATE;

  IF NOT FOUND THEN
    IF NOT v_is_privileged THEN
      RAISE EXCEPTION 'FORBIDDEN_MEDIA_OWNERSHIP' USING ERRCODE = '42501';
    END IF;
    RAISE EXCEPTION 'MEDIA_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;

  IF v_media.owner_id IS NULL
     OR v_expected_owner_id IS NULL
     OR v_media.owner_id <> v_expected_owner_id THEN
    RAISE EXCEPTION 'FORBIDDEN_MEDIA_OWNERSHIP' USING ERRCODE = '42501';
  END IF;

  IF v_media.purpose IS DISTINCT FROM v_expected_purpose
     OR v_media.visibility IS DISTINCT FROM v_expected_visibility THEN
    RAISE EXCEPTION 'INVALID_MEDIA_PURPOSE' USING ERRCODE = 'P0001';
  END IF;

  IF v_media.status <> 'ready' OR v_media.deletion_status <> 'active' THEN
    RAISE EXCEPTION 'MEDIA_NOT_ACTIVE' USING ERRCODE = 'P0001';
  END IF;

  IF TG_TABLE_NAME = 'profiles' THEN
    IF (v_media.entity_type IS NOT NULL AND v_media.entity_type <> 'profile')
       OR (v_media.entity_id IS NOT NULL AND v_media.entity_id <> NEW.id) THEN
      RAISE EXCEPTION 'INVALID_MEDIA_ENTITY_BINDING' USING ERRCODE = 'P0001';
    END IF;
  ELSIF TG_TABLE_NAME = 'venue_photos' THEN
    IF (v_media.entity_type IS NOT NULL AND v_media.entity_type <> 'venue')
       OR (v_media.entity_id IS NOT NULL AND v_media.entity_id <> NEW.venue_id) THEN
      RAISE EXCEPTION 'INVALID_MEDIA_ENTITY_BINDING' USING ERRCODE = 'P0001';
    END IF;
  ELSIF TG_TABLE_NAME = 'problem_reports' THEN
    -- Report uploads may bind entity_id to either venue_id (at pre-submit upload) or report id.
    IF (v_media.entity_type IS NOT NULL AND v_media.entity_type <> 'problem_report')
       OR (v_media.entity_id IS NOT NULL AND v_media.entity_id <> NEW.venue_id AND v_media.entity_id <> NEW.id) THEN
      RAISE EXCEPTION 'INVALID_MEDIA_ENTITY_BINDING' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_entity_media_attach() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.guard_entity_media_attach() TO service_role;

DROP TRIGGER IF EXISTS trg_profiles_guard_avatar_media ON public.profiles;
CREATE TRIGGER trg_profiles_guard_avatar_media
  BEFORE INSERT OR UPDATE OF avatar_media_id ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_entity_media_attach();

DROP TRIGGER IF EXISTS trg_venue_photos_guard_media_attach ON public.venue_photos;
CREATE TRIGGER trg_venue_photos_guard_media_attach
  BEFORE INSERT OR UPDATE OF media_id, uploaded_by, venue_id ON public.venue_photos
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_entity_media_attach();

DROP TRIGGER IF EXISTS trg_problem_reports_guard_media_attach ON public.problem_reports;
CREATE TRIGGER trg_problem_reports_guard_media_attach
  BEFORE INSERT OR UPDATE OF media_id, reporter_id, venue_id ON public.problem_reports
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_entity_media_attach();

-- -----------------------------------------------------------------------------
-- 3. Harden guard_problem_report_media_update() to also cover media_id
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
      OR (
        v_active_role IN ('none', 'postgres', 'supabase_admin', 'supabase_auth_admin')
        AND session_user IN ('postgres', 'supabase_admin', 'supabase_auth_admin')
      )
    );
BEGIN
  IF NOT v_is_privileged THEN
    IF NEW.media_id IS DISTINCT FROM OLD.media_id THEN
      RAISE EXCEPTION 'IMMUTABLE_REPORT_FIELDS' USING ERRCODE = '42501';
    END IF;
    IF NOT public.is_mod_or_admin() THEN
      IF NEW.media_url IS DISTINCT FROM OLD.media_url
         OR NEW.media_type IS DISTINCT FROM OLD.media_type THEN
        RAISE EXCEPTION 'IMMUTABLE_REPORT_FIELDS' USING ERRCODE = '42501';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_problem_report_media_update() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.guard_problem_report_media_update() TO service_role;

-- -----------------------------------------------------------------------------
-- 4. Harden enqueue_media_deletion_on_entity_delete() with FOR UPDATE lock,
--    ownership/purpose/caller verification, and multi-reference preservation
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.enqueue_media_deletion_on_entity_delete()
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
      OR (
        v_active_role IN ('none', 'postgres', 'supabase_admin', 'supabase_auth_admin')
        AND session_user IN ('postgres', 'supabase_admin', 'supabase_auth_admin')
      )
    );
  v_media_id uuid;
  v_entity_owner_id uuid;
  v_entity_venue_id uuid;
  v_expected_purpose text;
  v_reason text;
  v_owner_matches boolean := false;
  v_is_authorized_caller boolean := false;
  v_obj public.media_objects%ROWTYPE;
BEGIN
  IF TG_TABLE_NAME = 'venue_photos' THEN
    IF TG_OP = 'DELETE' THEN
      v_media_id := OLD.media_id;
      v_reason := 'entity_delete';
    ELSIF TG_OP = 'UPDATE' AND OLD.media_id IS NOT NULL AND OLD.media_id IS DISTINCT FROM NEW.media_id THEN
      v_media_id := OLD.media_id;
      v_reason := CASE WHEN NEW.media_id IS NULL THEN 'entity_delete' ELSE 'replace' END;
    END IF;
    v_entity_owner_id := OLD.uploaded_by;
    v_entity_venue_id := OLD.venue_id;
    v_expected_purpose := 'venue_photo';

  ELSIF TG_TABLE_NAME = 'profiles' THEN
    IF TG_OP = 'DELETE' THEN
      v_media_id := OLD.avatar_media_id;
      v_reason := 'account_delete';
    ELSIF TG_OP = 'UPDATE' AND OLD.avatar_media_id IS NOT NULL AND OLD.avatar_media_id IS DISTINCT FROM NEW.avatar_media_id THEN
      v_media_id := OLD.avatar_media_id;
      v_reason := CASE WHEN NEW.avatar_media_id IS NULL THEN 'user_delete' ELSE 'replace' END;
    END IF;
    v_entity_owner_id := OLD.id;
    v_expected_purpose := 'avatar';

  ELSIF TG_TABLE_NAME = 'problem_reports' THEN
    IF TG_OP = 'DELETE' THEN
      v_media_id := OLD.media_id;
      v_reason := 'entity_delete';
    ELSIF TG_OP = 'UPDATE' AND OLD.media_id IS NOT NULL AND OLD.media_id IS DISTINCT FROM NEW.media_id THEN
      v_media_id := OLD.media_id;
      v_reason := CASE WHEN NEW.media_id IS NULL THEN 'entity_delete' ELSE 'replace' END;
    END IF;
    v_entity_owner_id := OLD.reporter_id;
    v_expected_purpose := 'report_media';
  END IF;

  IF v_media_id IS NULL THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  -- Lock target media_objects row to serialize reference checks against concurrent attaches/deletes
  SELECT * INTO v_obj
    FROM public.media_objects
   WHERE id = v_media_id
     FOR UPDATE;

  IF NOT FOUND OR v_obj.status = 'deleted' OR v_obj.deletion_status = 'deleted' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  -- Purpose MUST match the originating entity table
  IF v_obj.purpose IS DISTINCT FROM v_expected_purpose THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  -- Verify strict entity-to-media ownership alignment (defense-in-depth even if a
  -- mismatched row ever predated guard_entity_media_attach)
  v_owner_matches :=
    (
      v_obj.owner_id IS NOT NULL
      AND v_entity_owner_id IS NOT NULL
      AND v_obj.owner_id = v_entity_owner_id
    )
    OR (
      v_is_privileged
      AND v_obj.owner_id IS NULL
      AND v_entity_owner_id IS NULL
    )
    OR (
      -- Active moderator/admin removing an orphaned venue_photo whose uploader's account
      -- was previously deleted (ON DELETE SET NULL cleared both uploaded_by and owner_id).
      TG_TABLE_NAME = 'venue_photos'
      AND TG_OP = 'DELETE'
      AND public.is_mod_or_admin()
      AND v_obj.owner_id IS NULL
      AND v_entity_owner_id IS NULL
      AND (v_obj.entity_id IS NULL OR v_obj.entity_id = v_entity_venue_id)
    )
    OR (
      -- When auth.users -> profiles cascades ON DELETE, the FK ON DELETE SET NULL on
      -- media_objects(owner_id) may clear v_obj.owner_id before this AFTER DELETE trigger fires.
      v_is_privileged
      AND TG_TABLE_NAME = 'profiles'
      AND TG_OP = 'DELETE'
      AND v_obj.owner_id IS NULL
      AND (v_obj.entity_id IS NULL OR v_obj.entity_id = OLD.id)
    );

  IF NOT v_owner_matches THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  -- Verify caller authority
  v_is_authorized_caller := v_is_privileged
    OR (
      auth.uid() IS NOT NULL
      AND v_obj.owner_id IS NOT NULL
      AND auth.uid() = v_obj.owner_id
      AND public.is_not_banned()
    )
    OR (
      TG_TABLE_NAME = 'venue_photos'
      AND TG_OP = 'DELETE'
      AND public.is_mod_or_admin()
    );

  IF NOT v_is_authorized_caller THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  -- Multi-reference preservation: never enqueue deletion while ANY entity row still references v_media_id
  IF EXISTS (SELECT 1 FROM public.profiles p WHERE p.avatar_media_id = v_media_id)
     OR EXISTS (SELECT 1 FROM public.venue_photos vp WHERE vp.media_id = v_media_id)
     OR EXISTS (SELECT 1 FROM public.problem_reports pr WHERE pr.media_id = v_media_id) THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  UPDATE public.media_objects
     SET status = 'pending_delete',
         deletion_status = 'queued',
         updated_at = now()
   WHERE id = v_obj.id
     AND status <> 'deleted'
     AND deletion_status <> 'deleted';

  -- Non-blocking pre-check avoids speculative unique-index wait against an active
  -- complete_media_deletion_job() transaction holding the same outbox key.
  IF NOT EXISTS (
    SELECT 1
      FROM public.media_deletion_outbox o
     WHERE o.provider = v_obj.provider
       AND o.bucket = v_obj.bucket
       AND o.object_key = v_obj.object_key
       AND o.status IN ('pending', 'processing')
  ) THEN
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

DROP TRIGGER IF EXISTS trg_profiles_enqueue_avatar_replace ON public.profiles;
CREATE TRIGGER trg_profiles_enqueue_avatar_replace
  AFTER DELETE OR UPDATE OF avatar_media_id ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.enqueue_media_deletion_on_entity_delete();

DROP TRIGGER IF EXISTS trg_venue_photos_enqueue_media_delete ON public.venue_photos;
CREATE TRIGGER trg_venue_photos_enqueue_media_delete
  AFTER DELETE OR UPDATE OF media_id ON public.venue_photos
  FOR EACH ROW
  EXECUTE FUNCTION public.enqueue_media_deletion_on_entity_delete();

DROP TRIGGER IF EXISTS trg_problem_reports_enqueue_media_delete ON public.problem_reports;
CREATE TRIGGER trg_problem_reports_enqueue_media_delete
  AFTER DELETE OR UPDATE OF media_id ON public.problem_reports
  FOR EACH ROW
  EXECUTE FUNCTION public.enqueue_media_deletion_on_entity_delete();

COMMIT;
