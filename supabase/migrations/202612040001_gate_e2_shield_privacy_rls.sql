-- =============================================================================
-- RHYVIA Migration 202612040001: Gate E2.1 Shield Direct PostgREST Privacy RLS
-- =============================================================================
-- Closes Gate E / E2-Prep direct PostgREST exposure findings:
--   1. public.profiles: replaces public SELECT (which exposed role, is_banned,
--      and enabled full user enumeration) with own-row or non-banned mod/admin
--      SELECT only (profiles_select_own_or_mod).
--   2. public.problem_reports: revokes anon SELECT and replaces public SELECT
--      (which exposed reporter_id, media_id, media_url, and resolved_by) with
--      reporter-own or non-banned mod/admin SELECT only.
--   3. public.venue_revisions: revokes anon SELECT and replaces public SELECT
--      (which exposed submitted_by, approved_by, and change_request_id) with
--      submitter-own or non-banned mod/admin SELECT only.
--   4. Exposes strictly bounded, column-minimized SECURITY DEFINER RPCs
--      (search_path pinned to public, extensions, pg_temp) for the minimal
--      public fields legitimately needed by public catalog/community pages:
--        - public.get_public_profiles(uuid[])
--        - public.get_public_venue_problem_reports(uuid, integer)
--        - public.get_recent_public_problem_reports(integer)
--        - public.get_public_venue_revisions(uuid, integer)
--   5. Adds minimal aggregate/boolean SECURITY DEFINER helpers so SECURITY INVOKER
--      discovery RPCs (search_nearby_venues, get_venues_in_bounds) and
--      content_flags_insert_auth keep working accurately without reading
--      reporter_id/media_id/resolved_by from public.problem_reports:
--        - public.venue_open_report_count(uuid)
--        - public.cabinet_has_open_high_report(uuid)
--        - public.is_flaggable_problem_report(uuid)
-- =============================================================================

SET search_path = public, extensions;

-- -----------------------------------------------------------------------------
-- 1. Restrict public.profiles SELECT to own profile or non-banned mod/admin
-- -----------------------------------------------------------------------------
DROP POLICY IF EXISTS profiles_select_public ON public.profiles;
DROP POLICY IF EXISTS profiles_select_own_or_mod ON public.profiles;
CREATE POLICY profiles_select_own_or_mod
  ON public.profiles FOR SELECT
  TO authenticated
  USING (id = auth.uid() OR public.is_mod_or_admin());

-- -----------------------------------------------------------------------------
-- 2. Restrict public.problem_reports SELECT to reporter or non-banned mod/admin
-- -----------------------------------------------------------------------------
REVOKE SELECT ON public.problem_reports FROM anon;

DROP POLICY IF EXISTS problem_reports_select_public ON public.problem_reports;
DROP POLICY IF EXISTS problem_reports_select_authorized ON public.problem_reports;
CREATE POLICY problem_reports_select_authorized
  ON public.problem_reports FOR SELECT
  TO authenticated
  USING (reporter_id = auth.uid() OR public.is_mod_or_admin());

-- -----------------------------------------------------------------------------
-- 3. Restrict public.venue_revisions SELECT to submitter or non-banned mod/admin
-- -----------------------------------------------------------------------------
REVOKE SELECT ON public.venue_revisions FROM anon;

DROP POLICY IF EXISTS venue_revisions_select_public ON public.venue_revisions;
DROP POLICY IF EXISTS venue_revisions_select_authorized ON public.venue_revisions;
CREATE POLICY venue_revisions_select_authorized
  ON public.venue_revisions FOR SELECT
  TO authenticated
  USING (submitted_by = auth.uid() OR public.is_mod_or_admin());

-- -----------------------------------------------------------------------------
-- 4. Minimal bounded public-read RPCs (zero role/is_banned/reporter_id/media_id/resolved_by)
-- -----------------------------------------------------------------------------

-- 4a. Bounded public profile lookup by explicit UUID list (max 100 IDs, no role/is_banned)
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

-- 4b. Public non-PII venue problem reports (omits reporter_id, resolved_by, media_id, media_url)
CREATE OR REPLACE FUNCTION public.get_public_venue_problem_reports(
  p_venue_id uuid,
  p_limit integer DEFAULT 40
)
RETURNS TABLE (
  id uuid,
  venue_id uuid,
  cabinet_id uuid,
  cabinet_label text,
  category text,
  severity text,
  title text,
  description text,
  status text,
  resolution_note text,
  created_at timestamptz,
  resolved_at timestamptz,
  has_media boolean
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
  SELECT
    pr.id,
    pr.venue_id,
    pr.cabinet_id,
    vc.label AS cabinet_label,
    pr.category,
    pr.severity,
    pr.title,
    pr.description,
    pr.status,
    pr.resolution_note,
    pr.created_at,
    pr.resolved_at,
    (pr.media_id IS NOT NULL OR pr.media_url IS NOT NULL) AS has_media
  FROM public.problem_reports pr
  LEFT JOIN public.venue_cabinets vc ON vc.id = pr.cabinet_id
  WHERE pr.venue_id = p_venue_id
    AND pr.status <> 'dismissed'
  ORDER BY pr.created_at DESC
  LIMIT LEAST(GREATEST(COALESCE(p_limit, 40), 1), 100);
$$;

REVOKE ALL ON FUNCTION public.get_public_venue_problem_reports(uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_public_venue_problem_reports(uuid, integer) TO anon, authenticated, service_role;

-- 4c. Public recent open/acknowledged problem report summaries for home overview
CREATE OR REPLACE FUNCTION public.get_recent_public_problem_reports(
  p_limit integer DEFAULT 4
)
RETURNS TABLE (
  id uuid,
  title text,
  category text,
  severity text,
  created_at timestamptz,
  venue_slug text,
  venue_name text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
  SELECT
    pr.id,
    pr.title,
    pr.category,
    pr.severity,
    pr.created_at,
    v.slug AS venue_slug,
    v.name AS venue_name
  FROM public.problem_reports pr
  INNER JOIN public.venues v ON v.id = pr.venue_id
  WHERE pr.status IN ('open', 'acknowledged')
  ORDER BY pr.created_at DESC
  LIMIT LEAST(GREATEST(COALESCE(p_limit, 4), 1), 20);
$$;

REVOKE ALL ON FUNCTION public.get_recent_public_problem_reports(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_recent_public_problem_reports(integer) TO anon, authenticated, service_role;

-- 4d. Public non-PII venue revision log (omits submitted_by, approved_by, change_request_id)
CREATE OR REPLACE FUNCTION public.get_public_venue_revisions(
  p_venue_id uuid,
  p_limit integer DEFAULT 30
)
RETURNS TABLE (
  id uuid,
  venue_id uuid,
  action text,
  summary text,
  created_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
  SELECT
    vr.id,
    vr.venue_id,
    vr.action,
    vr.summary,
    vr.created_at
  FROM public.venue_revisions vr
  WHERE vr.venue_id = p_venue_id
  ORDER BY vr.created_at DESC, vr.id DESC
  LIMIT LEAST(GREATEST(COALESCE(p_limit, 30), 1), 100);
$$;

REVOKE ALL ON FUNCTION public.get_public_venue_revisions(uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_public_venue_revisions(uuid, integer) TO anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 5. Non-PII operational helpers for SECURITY INVOKER discovery RPCs & flagging
-- -----------------------------------------------------------------------------

-- 5a. Count open/acknowledged reports for a venue (integer only, zero PII)
CREATE OR REPLACE FUNCTION public.venue_open_report_count(
  p_venue_id uuid
)
RETURNS bigint
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
  SELECT count(*)
  FROM public.problem_reports pr
  WHERE pr.venue_id = p_venue_id
    AND pr.status IN ('open', 'acknowledged');
$$;

REVOKE ALL ON FUNCTION public.venue_open_report_count(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.venue_open_report_count(uuid) TO anon, authenticated, service_role;

-- 5b. Check if a cabinet has an open high-severity report (boolean only, zero PII)
CREATE OR REPLACE FUNCTION public.cabinet_has_open_high_report(
  p_cabinet_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.problem_reports pr_hi
    WHERE pr_hi.cabinet_id = p_cabinet_id
      AND pr_hi.status = 'open'
      AND pr_hi.severity = 'high'
  );
$$;

REVOKE ALL ON FUNCTION public.cabinet_has_open_high_report(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cabinet_has_open_high_report(uuid) TO anon, authenticated, service_role;

-- 5c. Check if a problem report target exists & is flaggable by authenticated users
CREATE OR REPLACE FUNCTION public.is_flaggable_problem_report(
  p_report_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.problem_reports pr
    WHERE pr.id = p_report_id
      AND pr.status <> 'dismissed'
  );
$$;

REVOKE ALL ON FUNCTION public.is_flaggable_problem_report(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_flaggable_problem_report(uuid) TO authenticated, service_role;

-- 5d. Update content_flags_insert_auth to use is_flaggable_problem_report()
DROP POLICY IF EXISTS content_flags_insert_auth ON public.content_flags;
CREATE POLICY content_flags_insert_auth
  ON public.content_flags FOR INSERT
  TO authenticated
  WITH CHECK (
    reporter_id = auth.uid()
    AND public.is_not_banned()
    AND (
      (
        target_type = 'thread'
        AND EXISTS (
          SELECT 1
          FROM public.forum_threads t
          WHERE t.id = target_id
            AND NOT t.is_hidden
        )
      )
      OR (
        target_type = 'post'
        AND EXISTS (
          SELECT 1
          FROM public.forum_posts p
          JOIN public.forum_threads t ON t.id = p.thread_id
          WHERE p.id = target_id
            AND NOT p.is_hidden
            AND NOT t.is_hidden
        )
      )
      OR (
        target_type = 'problem_report'
        AND public.is_flaggable_problem_report(target_id)
      )
    )
  );

-- 5e. Preserve SECURITY INVOKER on search_nearby_venues & get_venues_in_bounds
--     while routing problem_reports counts through the non-PII aggregate helpers
CREATE OR REPLACE FUNCTION public.search_nearby_venues(
  p_lat double precision,
  p_lng double precision,
  p_radius_km double precision DEFAULT 25,
  p_game_slugs text[] DEFAULT NULL,
  p_status text DEFAULT NULL,
  p_verified_only boolean DEFAULT false,
  p_working_only boolean DEFAULT false,
  p_query text DEFAULT NULL,
  p_limit integer DEFAULT 50,
  p_offset integer DEFAULT 0,
  p_min_cabinets integer DEFAULT 0
)
RETURNS TABLE (
  id uuid,
  slug text,
  name text,
  address text,
  city text,
  region text,
  country_code char(2),
  lat double precision,
  lng double precision,
  status text,
  is_verified boolean,
  verified_at timestamptz,
  last_inventory_confirmed_at timestamptz,
  total_cabinet_count integer,
  inventory_status text,
  distance_km double precision,
  games jsonb,
  open_reports_count bigint
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_origin geography;
  v_radius_km double precision;
  v_radius_m double precision;
  v_limit integer;
  v_offset integer;
  v_min_cabinets integer;
  v_search_pattern text;
  v_has_game_filter boolean;
BEGIN
  IF p_lat IS NULL OR p_lng IS NULL
     OR p_lat = 'NaN'::double precision OR p_lng = 'NaN'::double precision
     OR abs(p_lat) = 'Infinity'::double precision OR abs(p_lng) = 'Infinity'::double precision
     OR p_lat < -90 OR p_lat > 90 OR p_lng < -180 OR p_lng > 180 THEN
    RAISE EXCEPTION 'INVALID_COORDINATES';
  END IF;

  v_radius_km := COALESCE(p_radius_km, 25);
  IF v_radius_km = 'NaN'::double precision OR abs(v_radius_km) = 'Infinity'::double precision THEN
    RAISE EXCEPTION 'INVALID_RADIUS';
  END IF;

  IF p_status IS NOT NULL
     AND p_status NOT IN ('active', 'temporarily_closed', 'permanently_closed', 'all') THEN
    RAISE EXCEPTION 'INVALID_STATUS';
  END IF;

  IF p_min_cabinets IS NOT NULL AND p_min_cabinets < 0 THEN
    RAISE EXCEPTION 'INVALID_MIN_CABINETS';
  END IF;

  v_origin := ST_SetSRID(ST_MakePoint(p_lng, p_lat), 4326)::geography;
  v_radius_m := LEAST(GREATEST(v_radius_km, 0.5), 500.0) * 1000.0;
  v_limit := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200);
  v_offset := GREATEST(COALESCE(p_offset, 0), 0);
  v_min_cabinets := LEAST(GREATEST(COALESCE(p_min_cabinets, 0), 0), 10000);
  v_has_game_filter := p_game_slugs IS NOT NULL AND COALESCE(array_length(p_game_slugs, 1), 0) > 0;

  IF p_query IS NOT NULL AND trim(p_query) <> '' THEN
    v_search_pattern := '%' || regexp_replace(trim(p_query), '([\\%_])', '\\\1', 'g') || '%';
  END IF;

  RETURN QUERY
  SELECT
    v.id,
    v.slug,
    v.name,
    v.address,
    v.city,
    v.region,
    v.country_code,
    v.lat,
    v.lng,
    v.status,
    v.is_verified,
    v.verified_at,
    cab_stats.last_inventory_confirmed_at,
    cab_stats.total_cabinet_count,
    CASE
      WHEN cab_stats.total_cabinet_count > 0 THEN 'confirmed'
      WHEN v.is_verified THEN 'zero_confirmed'
      ELSE 'unknown'
    END::text AS inventory_status,
    round((ST_Distance(v.location, v_origin) / 1000.0)::numeric, 3)::double precision AS distance_km,
    cab_stats.games,
    public.venue_open_report_count(v.id) AS open_reports_count
  FROM public.venues v
  CROSS JOIN LATERAL (
    SELECT
      COALESCE(sum(agg.cabinet_count), 0)::integer AS total_cabinet_count,
      max(agg.last_confirmed_at) AS last_inventory_confirmed_at,
      COALESCE(
        jsonb_agg(
          jsonb_build_object(
            'slug', agg.slug,
            'name', agg.name,
            'short_name', agg.short_name,
            'accent_color', agg.accent_color,
            'cabinet_count', agg.cabinet_count,
            'working_count', agg.working_count
          )
          ORDER BY agg.sort_order ASC, agg.name ASC
        ),
        '[]'::jsonb
      ) AS games,
      COALESCE(
        sum(
          CASE
            WHEN NOT v_has_game_filter OR agg.slug = ANY(p_game_slugs) THEN
              CASE WHEN COALESCE(p_working_only, false) THEN agg.working_count ELSE agg.cabinet_count END
            ELSE 0
          END
        ),
        0
      )::integer AS qualifying_cabinet_count
    FROM (
      SELECT
        g.slug,
        g.name,
        g.short_name,
        g.accent_color,
        g.sort_order,
        count(vc.id)::integer AS cabinet_count,
        count(vc.id) FILTER (
          WHERE vc.condition = 'working'
            AND NOT public.cabinet_has_open_high_report(vc.id)
        )::integer AS working_count,
        max(vc.last_confirmed_at) AS last_confirmed_at
      FROM public.venue_cabinets vc
      JOIN public.games g ON g.id = vc.game_id
      WHERE vc.venue_id = v.id
      GROUP BY g.id, g.slug, g.name, g.short_name, g.accent_color, g.sort_order
    ) agg
  ) cab_stats
  WHERE ST_DWithin(v.location, v_origin, v_radius_m)
    AND (
      CASE
        WHEN p_status IS NULL THEN v.status <> 'permanently_closed'
        WHEN p_status = 'all' THEN true
        ELSE v.status = p_status
      END
    )
    AND (NOT COALESCE(p_verified_only, false) OR v.is_verified = true)
    AND (
      v_search_pattern IS NULL
      OR v.name ILIKE v_search_pattern ESCAPE '\'
      OR v.city ILIKE v_search_pattern ESCAPE '\'
      OR v.address ILIKE v_search_pattern ESCAPE '\'
    )
    AND (
      CASE
        WHEN v_has_game_filter OR COALESCE(p_working_only, false) THEN
          cab_stats.qualifying_cabinet_count >= GREATEST(v_min_cabinets, 1)
        WHEN v_min_cabinets > 0 THEN
          cab_stats.qualifying_cabinet_count >= v_min_cabinets
        ELSE true
      END
    )
  ORDER BY ST_Distance(v.location, v_origin) ASC, v.name ASC, v.id ASC
  LIMIT v_limit
  OFFSET v_offset;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_venues_in_bounds(
  p_min_lat double precision,
  p_min_lng double precision,
  p_max_lat double precision,
  p_max_lng double precision,
  p_game_slugs text[] DEFAULT NULL,
  p_verified_only boolean DEFAULT false,
  p_working_only boolean DEFAULT false,
  p_query text DEFAULT NULL,
  p_status text DEFAULT NULL,
  p_min_cabinets integer DEFAULT 0,
  p_limit integer DEFAULT 500
)
RETURNS TABLE (
  id uuid,
  slug text,
  name text,
  address text,
  city text,
  region text,
  country_code char(2),
  lat double precision,
  lng double precision,
  status text,
  is_verified boolean,
  verified_at timestamptz,
  last_inventory_confirmed_at timestamptz,
  total_cabinet_count integer,
  inventory_status text,
  games jsonb,
  open_reports_count bigint,
  total_in_bounds bigint
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_min_lat double precision;
  v_max_lat double precision;
  v_min_lng double precision;
  v_max_lng double precision;
  v_min_cabinets integer;
  v_limit integer;
  v_search_pattern text;
  v_has_game_filter boolean;
BEGIN
  IF p_min_lat IS NULL OR p_max_lat IS NULL OR p_min_lng IS NULL OR p_max_lng IS NULL
     OR p_min_lat = 'NaN'::double precision OR p_max_lat = 'NaN'::double precision
     OR p_min_lng = 'NaN'::double precision OR p_max_lng = 'NaN'::double precision
     OR abs(p_min_lat) = 'Infinity'::double precision OR abs(p_max_lat) = 'Infinity'::double precision
     OR abs(p_min_lng) = 'Infinity'::double precision OR abs(p_max_lng) = 'Infinity'::double precision THEN
    RAISE EXCEPTION 'INVALID_BOUNDS';
  END IF;

  IF p_status IS NOT NULL
     AND p_status NOT IN ('active', 'temporarily_closed', 'permanently_closed', 'all') THEN
    RAISE EXCEPTION 'INVALID_STATUS';
  END IF;

  IF p_min_cabinets IS NOT NULL AND p_min_cabinets < 0 THEN
    RAISE EXCEPTION 'INVALID_MIN_CABINETS';
  END IF;

  v_min_lat := LEAST(GREATEST(p_min_lat, -90.0), 90.0);
  v_max_lat := LEAST(GREATEST(p_max_lat, -90.0), 90.0);
  IF v_min_lat > v_max_lat THEN
    RAISE EXCEPTION 'INVALID_BOUNDS';
  END IF;

  IF (p_max_lng - p_min_lng) >= 360.0 THEN
    v_min_lng := -180.0;
    v_max_lng := 180.0;
  ELSE
    IF p_min_lng = 180.0 THEN
      v_min_lng := 180.0;
    ELSE
      v_min_lng := ((mod((p_min_lng + 180.0)::numeric, 360.0) + 360.0) % 360.0 - 180.0)::double precision;
      IF v_min_lng = -180.0 AND p_min_lng > 0 THEN
        v_min_lng := 180.0;
      END IF;
    END IF;

    IF p_max_lng = 180.0 THEN
      v_max_lng := 180.0;
    ELSE
      v_max_lng := ((mod((p_max_lng + 180.0)::numeric, 360.0) + 360.0) % 360.0 - 180.0)::double precision;
      IF v_max_lng = -180.0 AND p_max_lng > 0 THEN
        v_max_lng := 180.0;
      END IF;
    END IF;
  END IF;

  v_min_cabinets := LEAST(GREATEST(COALESCE(p_min_cabinets, 0), 0), 10000);
  v_limit := LEAST(GREATEST(COALESCE(p_limit, 500), 1), 500);
  v_has_game_filter := p_game_slugs IS NOT NULL AND COALESCE(array_length(p_game_slugs, 1), 0) > 0;

  IF p_query IS NOT NULL AND trim(p_query) <> '' THEN
    v_search_pattern := '%' || regexp_replace(trim(p_query), '([\\%_])', '\\\1', 'g') || '%';
  END IF;

  RETURN QUERY
  WITH matching_venues AS (
    SELECT
      v.id,
      v.slug,
      v.name,
      v.address,
      v.city,
      v.region,
      v.country_code,
      v.lat,
      v.lng,
      v.status,
      v.is_verified,
      v.verified_at,
      cab_stats.last_inventory_confirmed_at,
      cab_stats.total_cabinet_count,
      CASE
        WHEN cab_stats.total_cabinet_count > 0 THEN 'confirmed'
        WHEN v.is_verified THEN 'zero_confirmed'
        ELSE 'unknown'
      END::text AS inventory_status,
      cab_stats.games,
      public.venue_open_report_count(v.id) AS open_reports_count
    FROM public.venues v
    CROSS JOIN LATERAL (
      SELECT
        COALESCE(sum(agg.cabinet_count), 0)::integer AS total_cabinet_count,
        max(agg.last_confirmed_at) AS last_inventory_confirmed_at,
        COALESCE(
          jsonb_agg(
            jsonb_build_object(
              'slug', agg.slug,
              'name', agg.name,
              'short_name', agg.short_name,
              'accent_color', agg.accent_color,
              'cabinet_count', agg.cabinet_count,
              'working_count', agg.working_count
            )
            ORDER BY agg.sort_order ASC, agg.name ASC
          ),
          '[]'::jsonb
        ) AS games,
        COALESCE(
          sum(
            CASE
              WHEN NOT v_has_game_filter OR agg.slug = ANY(p_game_slugs) THEN
                CASE WHEN COALESCE(p_working_only, false) THEN agg.working_count ELSE agg.cabinet_count END
              ELSE 0
            END
          ),
          0
        )::integer AS qualifying_cabinet_count
      FROM (
        SELECT
          g.slug,
          g.name,
          g.short_name,
          g.accent_color,
          g.sort_order,
          count(vc.id)::integer AS cabinet_count,
          count(vc.id) FILTER (
            WHERE vc.condition = 'working'
              AND NOT public.cabinet_has_open_high_report(vc.id)
          )::integer AS working_count,
          max(vc.last_confirmed_at) AS last_confirmed_at
        FROM public.venue_cabinets vc
        JOIN public.games g ON g.id = vc.game_id
        WHERE vc.venue_id = v.id
        GROUP BY g.id, g.slug, g.name, g.short_name, g.accent_color, g.sort_order
      ) agg
    ) cab_stats
    WHERE (
        CASE
          WHEN v_min_lng > v_max_lng THEN
            ST_Intersects(v.location::geometry, ST_MakeEnvelope(v_min_lng, v_min_lat, 180.0, v_max_lat, 4326))
            OR ST_Intersects(v.location::geometry, ST_MakeEnvelope(-180.0, v_min_lat, v_max_lng, v_max_lat, 4326))
          ELSE
            ST_Intersects(v.location::geometry, ST_MakeEnvelope(v_min_lng, v_min_lat, v_max_lng, v_max_lat, 4326))
        END
      )
      AND (
        CASE
          WHEN p_status IS NULL THEN v.status <> 'permanently_closed'
          WHEN p_status = 'all' THEN true
          ELSE v.status = p_status
        END
      )
      AND (NOT COALESCE(p_verified_only, false) OR v.is_verified = true)
      AND (
        v_search_pattern IS NULL
        OR v.name ILIKE v_search_pattern ESCAPE '\'
        OR v.city ILIKE v_search_pattern ESCAPE '\'
        OR v.address ILIKE v_search_pattern ESCAPE '\'
      )
      AND (
        CASE
          WHEN v_has_game_filter OR COALESCE(p_working_only, false) THEN
            cab_stats.qualifying_cabinet_count >= GREATEST(v_min_cabinets, 1)
          WHEN v_min_cabinets > 0 THEN
            cab_stats.qualifying_cabinet_count >= v_min_cabinets
          ELSE true
        END
      )
  )
  SELECT
    mv.id,
    mv.slug,
    mv.name,
    mv.address,
    mv.city,
    mv.region,
    mv.country_code,
    mv.lat,
    mv.lng,
    mv.status,
    mv.is_verified,
    mv.verified_at,
    mv.last_inventory_confirmed_at,
    mv.total_cabinet_count,
    mv.inventory_status,
    mv.games,
    mv.open_reports_count,
    count(*) OVER () AS total_in_bounds
  FROM matching_venues mv
  ORDER BY mv.is_verified DESC, mv.total_cabinet_count DESC, mv.name ASC, mv.id ASC
  LIMIT v_limit;
END;
$$;

REVOKE ALL ON FUNCTION public.search_nearby_venues(
  double precision, double precision, double precision, text[], text, boolean, boolean, text, integer, integer, integer
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.search_nearby_venues(
  double precision, double precision, double precision, text[], text, boolean, boolean, text, integer, integer, integer
) TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.get_venues_in_bounds(
  double precision, double precision, double precision, double precision, text[], boolean, boolean, text, text, integer, integer
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_venues_in_bounds(
  double precision, double precision, double precision, double precision, text[], boolean, boolean, text, text, integer, integer
) TO anon, authenticated, service_role;
