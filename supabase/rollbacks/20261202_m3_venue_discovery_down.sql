-- =============================================================================
-- RHYVIA M3 Down Migration: Roll back 202612020001_m3_venue_discovery.sql
-- =============================================================================
-- Restores the exact 202611290003_rls_and_rpcs.sql signatures, behavior, and
-- execute grants for public.search_nearby_venues and public.get_venues_in_bounds.
-- Reversible without data loss (no tables or columns were altered).
-- =============================================================================

BEGIN;

SET search_path = public, extensions;

DROP FUNCTION IF EXISTS public.search_nearby_venues(
  double precision, double precision, double precision, text[], text, boolean, boolean, text, integer, integer, integer
);
DROP FUNCTION IF EXISTS public.get_venues_in_bounds(
  double precision, double precision, double precision, double precision, text[], boolean, boolean, text, text, integer, integer
);

-- Restore 202611290003 search_nearby_venues
CREATE OR REPLACE FUNCTION public.search_nearby_venues(
  p_lat double precision,
  p_lng double precision,
  p_radius_km double precision DEFAULT 25,
  p_game_slugs text[] DEFAULT NULL,
  p_status text DEFAULT 'active',
  p_verified_only boolean DEFAULT false,
  p_working_only boolean DEFAULT false,
  p_query text DEFAULT NULL,
  p_limit integer DEFAULT 50,
  p_offset integer DEFAULT 0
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
  distance_km double precision,
  games jsonb,
  open_reports_count bigint
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public, extensions
AS $$
DECLARE
  v_origin geography;
  v_radius_km double precision;
  v_radius_m double precision;
  v_limit integer;
  v_offset integer;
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

  v_origin := ST_SetSRID(ST_MakePoint(p_lng, p_lat), 4326)::geography;
  v_radius_m := LEAST(GREATEST(v_radius_km, 0.5), 500.0) * 1000.0;
  v_limit := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200);
  v_offset := GREATEST(COALESCE(p_offset, 0), 0);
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
    round((ST_Distance(v.location, v_origin) / 1000.0)::numeric, 3)::double precision AS distance_km,
    COALESCE(
      (
        SELECT jsonb_agg(
          jsonb_build_object(
            'slug', agg.slug,
            'name', agg.name,
            'short_name', agg.short_name,
            'accent_color', agg.accent_color,
            'cabinet_count', agg.cabinet_count,
            'working_count', agg.working_count
          )
          ORDER BY agg.sort_order ASC, agg.name ASC
        )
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
                AND NOT EXISTS (
                  SELECT 1
                  FROM public.problem_reports pr_hi
                  WHERE pr_hi.cabinet_id = vc.id
                    AND pr_hi.status = 'open'
                    AND pr_hi.severity = 'high'
                )
            )::integer AS working_count
          FROM public.venue_cabinets vc
          JOIN public.games g ON g.id = vc.game_id
          WHERE vc.venue_id = v.id
          GROUP BY g.id, g.slug, g.name, g.short_name, g.accent_color, g.sort_order
        ) agg
      ),
      '[]'::jsonb
    ) AS games,
    (
      SELECT count(*)
      FROM public.problem_reports pr
      WHERE pr.venue_id = v.id
        AND pr.status IN ('open', 'acknowledged')
    ) AS open_reports_count
  FROM public.venues v
  WHERE ST_DWithin(v.location, v_origin, v_radius_m)
    AND (p_status IS NULL OR p_status = 'all' OR v.status = p_status)
    AND (NOT COALESCE(p_verified_only, false) OR v.is_verified = true)
    AND (
      v_search_pattern IS NULL
      OR v.name ILIKE v_search_pattern ESCAPE '\'
      OR v.city ILIKE v_search_pattern ESCAPE '\'
      OR v.address ILIKE v_search_pattern ESCAPE '\'
    )
    AND (
      (NOT v_has_game_filter AND NOT COALESCE(p_working_only, false))
      OR EXISTS (
        SELECT 1
        FROM public.venue_cabinets vc
        JOIN public.games g ON g.id = vc.game_id
        WHERE vc.venue_id = v.id
          AND (NOT v_has_game_filter OR g.slug = ANY(p_game_slugs))
          AND (
            NOT COALESCE(p_working_only, false)
            OR (
              vc.condition = 'working'
              AND NOT EXISTS (
                SELECT 1
                FROM public.problem_reports pr_hi
                WHERE pr_hi.cabinet_id = vc.id
                  AND pr_hi.status = 'open'
                  AND pr_hi.severity = 'high'
              )
            )
          )
      )
    )
  ORDER BY ST_Distance(v.location, v_origin) ASC, v.name ASC
  LIMIT v_limit
  OFFSET v_offset;
END;
$$;

-- Restore 202611290003 get_venues_in_bounds
CREATE OR REPLACE FUNCTION public.get_venues_in_bounds(
  p_min_lat double precision,
  p_min_lng double precision,
  p_max_lat double precision,
  p_max_lng double precision,
  p_game_slugs text[] DEFAULT NULL,
  p_verified_only boolean DEFAULT false,
  p_working_only boolean DEFAULT false,
  p_query text DEFAULT NULL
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
  games jsonb,
  open_reports_count bigint
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public, extensions
AS $$
DECLARE
  v_min_lat double precision;
  v_max_lat double precision;
  v_min_lng double precision;
  v_max_lng double precision;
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
    COALESCE(
      (
        SELECT jsonb_agg(
          jsonb_build_object(
            'slug', agg.slug,
            'name', agg.name,
            'short_name', agg.short_name,
            'accent_color', agg.accent_color,
            'cabinet_count', agg.cabinet_count,
            'working_count', agg.working_count
          )
          ORDER BY agg.sort_order ASC, agg.name ASC
        )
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
                AND NOT EXISTS (
                  SELECT 1
                  FROM public.problem_reports pr_hi
                  WHERE pr_hi.cabinet_id = vc.id
                    AND pr_hi.status = 'open'
                    AND pr_hi.severity = 'high'
                )
            )::integer AS working_count
          FROM public.venue_cabinets vc
          JOIN public.games g ON g.id = vc.game_id
          WHERE vc.venue_id = v.id
          GROUP BY g.id, g.slug, g.name, g.short_name, g.accent_color, g.sort_order
        ) agg
      ),
      '[]'::jsonb
    ) AS games,
    (
      SELECT count(*)
      FROM public.problem_reports pr
      WHERE pr.venue_id = v.id
        AND pr.status IN ('open', 'acknowledged')
    ) AS open_reports_count
  FROM public.venues v
  WHERE (
      CASE
        WHEN v_min_lng > v_max_lng THEN
          ST_Intersects(v.location::geometry, ST_MakeEnvelope(v_min_lng, v_min_lat, 180.0, v_max_lat, 4326))
          OR ST_Intersects(v.location::geometry, ST_MakeEnvelope(-180.0, v_min_lat, v_max_lng, v_max_lat, 4326))
        ELSE
          ST_Intersects(v.location::geometry, ST_MakeEnvelope(v_min_lng, v_min_lat, v_max_lng, v_max_lat, 4326))
      END
    )
    AND v.status <> 'permanently_closed'
    AND (NOT COALESCE(p_verified_only, false) OR v.is_verified = true)
    AND (
      v_search_pattern IS NULL
      OR v.name ILIKE v_search_pattern ESCAPE '\'
      OR v.city ILIKE v_search_pattern ESCAPE '\'
      OR v.address ILIKE v_search_pattern ESCAPE '\'
    )
    AND (
      (NOT v_has_game_filter AND NOT COALESCE(p_working_only, false))
      OR EXISTS (
        SELECT 1
        FROM public.venue_cabinets vc
        JOIN public.games g ON g.id = vc.game_id
        WHERE vc.venue_id = v.id
          AND (NOT v_has_game_filter OR g.slug = ANY(p_game_slugs))
          AND (
            NOT COALESCE(p_working_only, false)
            OR (
              vc.condition = 'working'
              AND NOT EXISTS (
                SELECT 1
                FROM public.problem_reports pr_hi
                WHERE pr_hi.cabinet_id = vc.id
                  AND pr_hi.status = 'open'
                  AND pr_hi.severity = 'high'
              )
            )
          )
      )
    )
  ORDER BY v.is_verified DESC, v.name ASC
  LIMIT 500;
END;
$$;

REVOKE ALL ON FUNCTION public.search_nearby_venues(
  double precision, double precision, double precision, text[], text, boolean, boolean, text, integer, integer
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.search_nearby_venues(
  double precision, double precision, double precision, text[], text, boolean, boolean, text, integer, integer
) TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.get_venues_in_bounds(
  double precision, double precision, double precision, double precision, text[], boolean, boolean, text
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_venues_in_bounds(
  double precision, double precision, double precision, double precision, text[], boolean, boolean, text
) TO anon, authenticated, service_role;

COMMIT;
