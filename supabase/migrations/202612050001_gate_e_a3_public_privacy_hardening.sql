-- =============================================================================
-- RHYVIA Migration 202612050001: Gate E A3 Public Profile, Media & Feature-Flag
-- Privacy Hardening
-- =============================================================================
-- Minimizes unintended public PostgREST exposure without breaking legitimate
-- application workflows or existing RLS protections:
--   1. public.get_public_profiles(uuid[]): trims returned columns to the
--      minimal public projection (id, username, display_name, avatar_url),
--      omitting bio, home_country, created_at, role, and is_banned.
--   2. public.media_objects: revokes anon SELECT and drops
--      media_objects_select_public so direct PostgREST queries cannot enumerate
--      internal owner_id, bucket, object_key, entity_id, or client_request_id
--      metadata. Owners and non-banned moderators/admins retain SELECT via
--      media_objects_select_owner_or_mod; public image bytes continue serving
--      from the public R2 CDN domain.
--   3. public.app_config: sets feature_flags.video_reports_enabled = false for
--      v1 image-only M8 capability parity.
--   4. public.problem_reports: restricts problem_reports_insert_auth WITH CHECK
--      to image-only attachments (media_type IS NULL OR media_type = 'image')
--      so direct PostgREST inserts cannot bypass v1 image-only enforcement.
-- =============================================================================

BEGIN;

SET LOCAL search_path = public, extensions, pg_temp;

-- -----------------------------------------------------------------------------
-- 1. Minimize public.get_public_profiles(uuid[]) projection
-- -----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.get_public_profiles(uuid[]);

CREATE OR REPLACE FUNCTION public.get_public_profiles(
  p_user_ids uuid[]
)
RETURNS TABLE (
  id uuid,
  username text,
  display_name text,
  avatar_url text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
  WITH requested_ids AS (
    SELECT DISTINCT u.id
    FROM unnest(COALESCE(p_user_ids, ARRAY[]::uuid[])) AS u(id)
    WHERE u.id IS NOT NULL
    LIMIT 100
  )
  SELECT
    p.id,
    p.username,
    p.display_name,
    p.avatar_url
  FROM public.profiles p
  INNER JOIN requested_ids r ON r.id = p.id;
$$;

REVOKE ALL ON FUNCTION public.get_public_profiles(uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_public_profiles(uuid[]) TO anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 2. Restrict public.media_objects SELECT to owner or non-banned mod/admin only
-- -----------------------------------------------------------------------------
REVOKE SELECT ON TABLE public.media_objects FROM anon;
DROP POLICY IF EXISTS media_objects_select_authorized ON public.media_objects;
DROP POLICY IF EXISTS media_objects_select_public ON public.media_objects;

-- Replace public-visibility SELECT with strictly owner or non-banned mod/admin SELECT
DROP POLICY IF EXISTS media_objects_select_owner_or_mod ON public.media_objects;
CREATE POLICY media_objects_select_owner_or_mod
  ON public.media_objects FOR SELECT
  TO authenticated
  USING (owner_id = auth.uid() OR public.is_mod_or_admin());

-- -----------------------------------------------------------------------------
-- 3. Align app_config default feature flag to image-only v1 (video_reports_enabled = false)
-- -----------------------------------------------------------------------------
UPDATE public.app_config
SET
  feature_flags = jsonb_set(
    COALESCE(feature_flags, '{}'::jsonb),
    '{video_reports_enabled}',
    'false'::jsonb,
    true
  ),
  updated_at = now()
WHERE id = 1;

-- -----------------------------------------------------------------------------
-- 4. Enforce image-only problem_reports attachments in PostgREST INSERT RLS
-- -----------------------------------------------------------------------------
DROP POLICY IF EXISTS problem_reports_insert_auth ON public.problem_reports;
CREATE POLICY problem_reports_insert_auth
  ON public.problem_reports FOR INSERT
  TO authenticated
  WITH CHECK (
    reporter_id = auth.uid()
    AND public.is_not_banned()
    AND status = 'open'
    AND resolved_by IS NULL
    AND resolved_at IS NULL
    AND resolution_note IS NULL
    AND (media_type IS NULL OR media_type = 'image')
  );

COMMIT;
