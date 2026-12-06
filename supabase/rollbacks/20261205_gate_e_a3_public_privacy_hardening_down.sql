-- =============================================================================
-- RHYVIA Paired Down Migration: 20261205_gate_e_a3_public_privacy_hardening_down.sql
-- Reverts 202612050001_gate_e_a3_public_privacy_hardening.sql non-destructively.
-- Note: Zero rows, tables, or columns are dropped. Security-preserving: keeps
-- public.media_objects anon SELECT revoked so rollback does not re-open direct
-- PostgREST enumeration of internal bucket/object_key/owner_id metadata.
-- =============================================================================

BEGIN;

SET LOCAL search_path = public, extensions, pg_temp;

DROP FUNCTION IF EXISTS public.get_public_profiles(uuid[]);

CREATE OR REPLACE FUNCTION public.get_public_profiles(
  p_user_ids uuid[]
)
RETURNS TABLE (
  id uuid,
  username text,
  display_name text,
  avatar_url text,
  bio text,
  home_country char(2),
  created_at timestamptz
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
    p.avatar_url,
    p.bio,
    p.home_country,
    p.created_at
  FROM public.profiles p
  INNER JOIN requested_ids r ON r.id = p.id;
$$;

REVOKE ALL ON FUNCTION public.get_public_profiles(uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_public_profiles(uuid[]) TO anon, authenticated, service_role;

UPDATE public.app_config
SET
  feature_flags = jsonb_set(
    COALESCE(feature_flags, '{}'::jsonb),
    '{video_reports_enabled}',
    'true'::jsonb,
    true
  ),
  updated_at = now()
WHERE id = 1;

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
  );

COMMIT;
