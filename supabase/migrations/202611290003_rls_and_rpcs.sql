-- =============================================================================
-- RHYVIA Migration 0003: Row-Level Security (RLS) & RPC Functions
-- =============================================================================
-- 1. Enables RLS on EVERY table (15/15: all 14 core tables + cabinet_confirmations)
-- 2. Defines SECURITY DEFINER RLS helper functions with pinned search_path + pg_temp
-- 3. Defines server-enforced timestamp triggers, PK/column-immutability guards,
--    and strict least-privilege RLS policies
-- 4. Defines all 10 application RPCs with explicit authorization & validation
-- =============================================================================

SET search_path = public, extensions;

-- -----------------------------------------------------------------------------
-- 1. Enable RLS on every table
-- -----------------------------------------------------------------------------
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.games ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.venues ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.venue_cabinets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cabinet_confirmations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.problem_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.venue_change_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.venue_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.forum_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.forum_threads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.forum_posts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.forum_votes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.content_flags ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.songs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.song_charts ENABLE ROW LEVEL SECURITY;

-- Enforce audit immutability at privilege level as well as RLS
REVOKE INSERT, UPDATE, DELETE ON public.venue_revisions FROM anon, authenticated;

-- -----------------------------------------------------------------------------
-- 2. RLS Helper Functions (SECURITY DEFINER, pinned search_path + pg_temp)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.current_user_role()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
  SELECT p.role
  FROM public.profiles p
  WHERE p.id = auth.uid();
$$;

CREATE OR REPLACE FUNCTION public.is_not_banned()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles p
    WHERE p.id = auth.uid()
      AND p.is_banned = false
  );
$$;

CREATE OR REPLACE FUNCTION public.is_mod_or_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles p
    WHERE p.id = auth.uid()
      AND p.is_banned = false
      AND p.role IN ('moderator', 'admin')
  );
$$;

CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles p
    WHERE p.id = auth.uid()
      AND p.is_banned = false
      AND p.role = 'admin'
  );
$$;

-- -----------------------------------------------------------------------------
-- 3. Server-Enforced Timestamp & Immutability Guards
-- -----------------------------------------------------------------------------

-- Server-enforced timestamps on INSERT so callers cannot spoof created_at/last_activity_at
CREATE OR REPLACE FUNCTION public.enforce_server_timestamps()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, extensions
AS $$
BEGIN
  NEW.created_at := now();
  IF TG_TABLE_NAME = 'forum_threads' THEN
    NEW.last_activity_at := NEW.created_at;
    NEW.updated_at := NEW.created_at;
  ELSIF TG_TABLE_NAME = 'forum_posts' THEN
    NEW.updated_at := NEW.created_at;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_forum_threads_server_timestamps ON public.forum_threads;
CREATE TRIGGER trg_forum_threads_server_timestamps
  BEFORE INSERT ON public.forum_threads
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_server_timestamps();

DROP TRIGGER IF EXISTS trg_forum_posts_server_timestamps ON public.forum_posts;
CREATE TRIGGER trg_forum_posts_server_timestamps
  BEFORE INSERT ON public.forum_posts
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_server_timestamps();

DROP TRIGGER IF EXISTS trg_problem_reports_server_timestamps ON public.problem_reports;
CREATE TRIGGER trg_problem_reports_server_timestamps
  BEFORE INSERT ON public.problem_reports
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_server_timestamps();

DROP TRIGGER IF EXISTS trg_venue_change_requests_server_timestamps ON public.venue_change_requests;
CREATE TRIGGER trg_venue_change_requests_server_timestamps
  BEFORE INSERT ON public.venue_change_requests
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_server_timestamps();

DROP TRIGGER IF EXISTS trg_content_flags_server_timestamps ON public.content_flags;
CREATE TRIGGER trg_content_flags_server_timestamps
  BEFORE INSERT ON public.content_flags
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_server_timestamps();

-- Guard profiles against PK/created_at mutation and unauthorized role/ban changes
CREATE OR REPLACE FUNCTION public.guard_profile_update()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, extensions
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id THEN
    RAISE EXCEPTION 'IMMUTABLE_PRIMARY_KEY';
  END IF;

  IF NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'IMMUTABLE_PROFILE_FIELDS';
  END IF;

  IF (NEW.role IS DISTINCT FROM OLD.role OR NEW.is_banned IS DISTINCT FROM OLD.is_banned)
     AND auth.uid() IS NOT NULL
     AND (NOT public.is_admin() OR NEW.id = auth.uid()) THEN
    RAISE EXCEPTION 'FORBIDDEN_PROFILE_PRIVILEGE_CHANGE';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_profiles_guard_update ON public.profiles;
CREATE TRIGGER trg_profiles_guard_update
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_profile_update();

-- Guard venue_cabinets against PK/venue_id reassignment and unaudited structural edits
CREATE OR REPLACE FUNCTION public.guard_venue_cabinet_update()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, extensions
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id THEN
    RAISE EXCEPTION 'IMMUTABLE_PRIMARY_KEY';
  END IF;

  IF NEW.venue_id IS DISTINCT FROM OLD.venue_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'IMMUTABLE_CABINET_OWNERSHIP';
  END IF;

  IF current_setting('app.audited_cabinet_rpc', true) IS DISTINCT FROM 'on' THEN
    IF NEW.game_id IS DISTINCT FROM OLD.game_id
       OR NEW.label IS DISTINCT FROM OLD.label
       OR NEW.version_edition IS DISTINCT FROM OLD.version_edition
       OR NEW.payment_type IS DISTINCT FROM OLD.payment_type
       OR NEW.price_amount IS DISTINCT FROM OLD.price_amount
       OR NEW.price_currency IS DISTINCT FROM OLD.price_currency
       OR NEW.last_confirmed_at IS DISTINCT FROM OLD.last_confirmed_at THEN
      RAISE EXCEPTION 'AUDITED_RPC_REQUIRED';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_venue_cabinets_guard_update ON public.venue_cabinets;
CREATE TRIGGER trg_venue_cabinets_guard_update
  BEFORE UPDATE ON public.venue_cabinets
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_venue_cabinet_update();

-- Guard problem_reports against PK mutation, non-mod tampering, and stamp resolved_at
CREATE OR REPLACE FUNCTION public.guard_problem_report_update()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, extensions
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id THEN
    RAISE EXCEPTION 'IMMUTABLE_PRIMARY_KEY';
  END IF;

  IF auth.uid() IS NOT NULL AND NOT public.is_mod_or_admin() THEN
    IF NEW.venue_id IS DISTINCT FROM OLD.venue_id
       OR NEW.cabinet_id IS DISTINCT FROM OLD.cabinet_id
       OR NEW.reporter_id IS DISTINCT FROM OLD.reporter_id
       OR NEW.category IS DISTINCT FROM OLD.category
       OR NEW.severity IS DISTINCT FROM OLD.severity
       OR NEW.title IS DISTINCT FROM OLD.title
       OR NEW.description IS DISTINCT FROM OLD.description
       OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION 'IMMUTABLE_REPORT_FIELDS';
    END IF;
  END IF;

  IF NEW.status = 'resolved' AND OLD.status IS DISTINCT FROM 'resolved' THEN
    NEW.resolved_at := now();
    IF auth.uid() IS NOT NULL AND NOT public.is_mod_or_admin() THEN
      NEW.resolved_by := auth.uid();
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_problem_reports_guard_update ON public.problem_reports;
CREATE TRIGGER trg_problem_reports_guard_update
  BEFORE UPDATE ON public.problem_reports
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_problem_report_update();

-- Guard forum_threads against PK mutation and non-mod moderation field tampering
CREATE OR REPLACE FUNCTION public.guard_forum_thread_update()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, extensions
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id THEN
    RAISE EXCEPTION 'IMMUTABLE_PRIMARY_KEY';
  END IF;

  -- Allow nested trigger updates from sync_thread_reply_stats
  IF pg_trigger_depth() > 1 THEN
    RETURN NEW;
  END IF;

  IF auth.uid() IS NOT NULL AND NOT public.is_mod_or_admin() THEN
    IF NEW.author_id IS DISTINCT FROM OLD.author_id
       OR NEW.is_pinned IS DISTINCT FROM OLD.is_pinned
       OR NEW.is_locked IS DISTINCT FROM OLD.is_locked
       OR NEW.is_hidden IS DISTINCT FROM OLD.is_hidden
       OR NEW.reply_count IS DISTINCT FROM OLD.reply_count
       OR NEW.last_activity_at IS DISTINCT FROM OLD.last_activity_at
       OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION 'FORBIDDEN_THREAD_FIELD_UPDATE';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_forum_threads_guard_update ON public.forum_threads;
CREATE TRIGGER trg_forum_threads_guard_update
  BEFORE UPDATE ON public.forum_threads
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_forum_thread_update();

-- Guard forum_posts against PK mutation and non-mod structural/hidden tampering
CREATE OR REPLACE FUNCTION public.guard_forum_post_update()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, extensions
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id THEN
    RAISE EXCEPTION 'IMMUTABLE_PRIMARY_KEY';
  END IF;

  IF pg_trigger_depth() > 1 THEN
    RETURN NEW;
  END IF;

  IF auth.uid() IS NOT NULL AND NOT public.is_mod_or_admin() THEN
    IF NEW.thread_id IS DISTINCT FROM OLD.thread_id
       OR NEW.parent_id IS DISTINCT FROM OLD.parent_id
       OR NEW.author_id IS DISTINCT FROM OLD.author_id
       OR NEW.is_hidden IS DISTINCT FROM OLD.is_hidden
       OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION 'FORBIDDEN_POST_FIELD_UPDATE';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_forum_posts_guard_update ON public.forum_posts;
CREATE TRIGGER trg_forum_posts_guard_update
  BEFORE UPDATE ON public.forum_posts
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_forum_post_update();

-- -----------------------------------------------------------------------------
-- 4. RLS Policies
-- -----------------------------------------------------------------------------

-- profiles: public read; own update strictly blocks role/is_banned tampering; admin manages other users
DROP POLICY IF EXISTS profiles_select_public ON public.profiles;
CREATE POLICY profiles_select_public
  ON public.profiles FOR SELECT
  USING (true);

DROP POLICY IF EXISTS profiles_update_own ON public.profiles;
CREATE POLICY profiles_update_own
  ON public.profiles FOR UPDATE
  TO authenticated
  USING (id = auth.uid() AND public.is_not_banned())
  WITH CHECK (
    id = auth.uid()
    AND public.is_not_banned()
    AND role = public.current_user_role()
    AND is_banned = false
  );

DROP POLICY IF EXISTS profiles_update_admin ON public.profiles;
CREATE POLICY profiles_update_admin
  ON public.profiles FOR UPDATE
  TO authenticated
  USING (public.is_admin() AND id <> auth.uid())
  WITH CHECK (public.is_admin() AND id <> auth.uid());

-- games: public read; admin write
DROP POLICY IF EXISTS games_select_public ON public.games;
CREATE POLICY games_select_public
  ON public.games FOR SELECT
  USING (true);

DROP POLICY IF EXISTS games_insert_admin ON public.games;
CREATE POLICY games_insert_admin
  ON public.games FOR INSERT
  TO authenticated
  WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS games_update_admin ON public.games;
CREATE POLICY games_update_admin
  ON public.games FOR UPDATE
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS games_delete_admin ON public.games;
CREATE POLICY games_delete_admin
  ON public.games FOR DELETE
  TO authenticated
  USING (public.is_admin());

-- venues: public read; all writes go through audited SECURITY DEFINER RPCs
DROP POLICY IF EXISTS venues_select_public ON public.venues;
CREATE POLICY venues_select_public
  ON public.venues FOR SELECT
  USING (true);

-- venue_cabinets: public read; mods/admins can update condition/condition_note; structural edits via audited RPCs
DROP POLICY IF EXISTS venue_cabinets_select_public ON public.venue_cabinets;
CREATE POLICY venue_cabinets_select_public
  ON public.venue_cabinets FOR SELECT
  USING (true);

DROP POLICY IF EXISTS venue_cabinets_update_mod ON public.venue_cabinets;
CREATE POLICY venue_cabinets_update_mod
  ON public.venue_cabinets FOR UPDATE
  TO authenticated
  USING (public.is_mod_or_admin())
  WITH CHECK (public.is_mod_or_admin());

-- cabinet_confirmations: own/mod read only; writes exclusively via confirm_cabinet_working RPC
DROP POLICY IF EXISTS cabinet_confirmations_select_own ON public.cabinet_confirmations;
CREATE POLICY cabinet_confirmations_select_own
  ON public.cabinet_confirmations FOR SELECT
  TO authenticated
  USING (user_id = auth.uid() OR public.is_mod_or_admin());

-- problem_reports: public reads non-dismissed; non-banned auth insert; reporter resolves own open; mod updates any
DROP POLICY IF EXISTS problem_reports_select_public ON public.problem_reports;
CREATE POLICY problem_reports_select_public
  ON public.problem_reports FOR SELECT
  USING (
    status <> 'dismissed'
    OR reporter_id = auth.uid()
    OR public.is_mod_or_admin()
  );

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

DROP POLICY IF EXISTS problem_reports_update_own_resolve ON public.problem_reports;
CREATE POLICY problem_reports_update_own_resolve
  ON public.problem_reports FOR UPDATE
  TO authenticated
  USING (
    reporter_id = auth.uid()
    AND public.is_not_banned()
    AND status = 'open'
  )
  WITH CHECK (
    reporter_id = auth.uid()
    AND public.is_not_banned()
    AND status = 'resolved'
    AND resolved_by = auth.uid()
  );

DROP POLICY IF EXISTS problem_reports_update_mod ON public.problem_reports;
CREATE POLICY problem_reports_update_mod
  ON public.problem_reports FOR UPDATE
  TO authenticated
  USING (public.is_mod_or_admin())
  WITH CHECK (public.is_mod_or_admin());

-- venue_change_requests: submitter & mods read; non-banned auth insert pending; review via RPCs
DROP POLICY IF EXISTS venue_change_requests_select ON public.venue_change_requests;
CREATE POLICY venue_change_requests_select
  ON public.venue_change_requests FOR SELECT
  TO authenticated
  USING (submitted_by = auth.uid() OR public.is_mod_or_admin());

DROP POLICY IF EXISTS venue_change_requests_insert_auth ON public.venue_change_requests;
CREATE POLICY venue_change_requests_insert_auth
  ON public.venue_change_requests FOR INSERT
  TO authenticated
  WITH CHECK (
    submitted_by = auth.uid()
    AND public.is_not_banned()
    AND status = 'pending'
    AND reviewed_by IS NULL
    AND reviewed_at IS NULL
    AND review_note IS NULL
  );

-- venue_revisions: strictly immutable public audit trail (SELECT only; zero UPDATE/DELETE policies)
DROP POLICY IF EXISTS venue_revisions_select_public ON public.venue_revisions;
CREATE POLICY venue_revisions_select_public
  ON public.venue_revisions FOR SELECT
  USING (true);

-- forum_categories: public read; admin write
DROP POLICY IF EXISTS forum_categories_select_public ON public.forum_categories;
CREATE POLICY forum_categories_select_public
  ON public.forum_categories FOR SELECT
  USING (true);

DROP POLICY IF EXISTS forum_categories_write_admin ON public.forum_categories;
CREATE POLICY forum_categories_write_admin
  ON public.forum_categories FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- forum_threads: public reads visible threads; non-banned auth insert/update own unlocked; mod updates any
DROP POLICY IF EXISTS forum_threads_select_public ON public.forum_threads;
CREATE POLICY forum_threads_select_public
  ON public.forum_threads FOR SELECT
  USING (NOT is_hidden OR public.is_mod_or_admin());

DROP POLICY IF EXISTS forum_threads_insert_auth ON public.forum_threads;
CREATE POLICY forum_threads_insert_auth
  ON public.forum_threads FOR INSERT
  TO authenticated
  WITH CHECK (
    author_id = auth.uid()
    AND public.is_not_banned()
    AND is_pinned = false
    AND is_locked = false
    AND is_hidden = false
    AND reply_count = 0
  );

DROP POLICY IF EXISTS forum_threads_update_author ON public.forum_threads;
CREATE POLICY forum_threads_update_author
  ON public.forum_threads FOR UPDATE
  TO authenticated
  USING (
    author_id = auth.uid()
    AND public.is_not_banned()
    AND NOT is_locked
    AND NOT is_hidden
  )
  WITH CHECK (
    author_id = auth.uid()
    AND public.is_not_banned()
    AND NOT is_locked
    AND NOT is_hidden
  );

DROP POLICY IF EXISTS forum_threads_update_mod ON public.forum_threads;
CREATE POLICY forum_threads_update_mod
  ON public.forum_threads FOR UPDATE
  TO authenticated
  USING (public.is_mod_or_admin())
  WITH CHECK (public.is_mod_or_admin());

-- forum_posts: public reads visible posts in visible threads; blocks writing to locked/hidden threads
DROP POLICY IF EXISTS forum_posts_select_public ON public.forum_posts;
CREATE POLICY forum_posts_select_public
  ON public.forum_posts FOR SELECT
  USING (
    (
      NOT is_hidden
      AND EXISTS (
        SELECT 1
        FROM public.forum_threads t
        WHERE t.id = thread_id
          AND NOT t.is_hidden
      )
    )
    OR public.is_mod_or_admin()
  );

DROP POLICY IF EXISTS forum_posts_insert_auth ON public.forum_posts;
CREATE POLICY forum_posts_insert_auth
  ON public.forum_posts FOR INSERT
  TO authenticated
  WITH CHECK (
    author_id = auth.uid()
    AND public.is_not_banned()
    AND is_hidden = false
    AND EXISTS (
      SELECT 1
      FROM public.forum_threads t
      WHERE t.id = thread_id
        AND NOT t.is_locked
        AND NOT t.is_hidden
    )
  );

DROP POLICY IF EXISTS forum_posts_update_author ON public.forum_posts;
CREATE POLICY forum_posts_update_author
  ON public.forum_posts FOR UPDATE
  TO authenticated
  USING (
    author_id = auth.uid()
    AND public.is_not_banned()
    AND NOT is_hidden
    AND EXISTS (
      SELECT 1
      FROM public.forum_threads t
      WHERE t.id = thread_id
        AND NOT t.is_locked
        AND NOT t.is_hidden
    )
  )
  WITH CHECK (
    author_id = auth.uid()
    AND public.is_not_banned()
    AND NOT is_hidden
  );

DROP POLICY IF EXISTS forum_posts_update_mod ON public.forum_posts;
CREATE POLICY forum_posts_update_mod
  ON public.forum_posts FOR UPDATE
  TO authenticated
  USING (public.is_mod_or_admin())
  WITH CHECK (public.is_mod_or_admin());

-- forum_votes: public read; non-banned auth insert/delete own votes on visible targets
DROP POLICY IF EXISTS forum_votes_select_public ON public.forum_votes;
CREATE POLICY forum_votes_select_public
  ON public.forum_votes FOR SELECT
  USING (true);

DROP POLICY IF EXISTS forum_votes_insert_auth ON public.forum_votes;
CREATE POLICY forum_votes_insert_auth
  ON public.forum_votes FOR INSERT
  TO authenticated
  WITH CHECK (
    user_id = auth.uid()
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
    )
  );

DROP POLICY IF EXISTS forum_votes_delete_auth ON public.forum_votes;
CREATE POLICY forum_votes_delete_auth
  ON public.forum_votes FOR DELETE
  TO authenticated
  USING (user_id = auth.uid() AND public.is_not_banned());

-- content_flags: reporter & mods read; non-banned auth insert on existing visible targets; mod update
DROP POLICY IF EXISTS content_flags_select ON public.content_flags;
CREATE POLICY content_flags_select
  ON public.content_flags FOR SELECT
  TO authenticated
  USING (reporter_id = auth.uid() OR public.is_mod_or_admin());

DROP POLICY IF EXISTS content_flags_insert_auth ON public.content_flags;
CREATE POLICY content_flags_insert_auth
  ON public.content_flags FOR INSERT
  TO authenticated
  WITH CHECK (
    reporter_id = auth.uid()
    AND public.is_not_banned()
    AND status = 'open'
    AND resolved_by IS NULL
    AND resolved_at IS NULL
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
        AND EXISTS (
          SELECT 1
          FROM public.problem_reports pr
          WHERE pr.id = target_id
            AND pr.status <> 'dismissed'
        )
      )
    )
  );

DROP POLICY IF EXISTS content_flags_update_mod ON public.content_flags;
CREATE POLICY content_flags_update_mod
  ON public.content_flags FOR UPDATE
  TO authenticated
  USING (public.is_mod_or_admin())
  WITH CHECK (public.is_mod_or_admin());

-- songs: public reads non-deleted; mods/admins insert & update; admin delete
DROP POLICY IF EXISTS songs_select_public ON public.songs;
CREATE POLICY songs_select_public
  ON public.songs FOR SELECT
  USING (NOT is_deleted OR public.is_mod_or_admin());

DROP POLICY IF EXISTS songs_insert_mod ON public.songs;
CREATE POLICY songs_insert_mod
  ON public.songs FOR INSERT
  TO authenticated
  WITH CHECK (public.is_mod_or_admin());

DROP POLICY IF EXISTS songs_update_mod ON public.songs;
CREATE POLICY songs_update_mod
  ON public.songs FOR UPDATE
  TO authenticated
  USING (public.is_mod_or_admin())
  WITH CHECK (public.is_mod_or_admin());

DROP POLICY IF EXISTS songs_delete_admin ON public.songs;
CREATE POLICY songs_delete_admin
  ON public.songs FOR DELETE
  TO authenticated
  USING (public.is_admin());

-- song_charts: public reads charts of visible songs; mods/admins manage charts
DROP POLICY IF EXISTS song_charts_select_public ON public.song_charts;
CREATE POLICY song_charts_select_public
  ON public.song_charts FOR SELECT
  USING (
    EXISTS (
      SELECT 1
      FROM public.songs s
      WHERE s.id = song_id
        AND (NOT s.is_deleted OR public.is_mod_or_admin())
    )
  );

DROP POLICY IF EXISTS song_charts_insert_mod ON public.song_charts;
CREATE POLICY song_charts_insert_mod
  ON public.song_charts FOR INSERT
  TO authenticated
  WITH CHECK (public.is_mod_or_admin());

DROP POLICY IF EXISTS song_charts_update_mod ON public.song_charts;
CREATE POLICY song_charts_update_mod
  ON public.song_charts FOR UPDATE
  TO authenticated
  USING (public.is_mod_or_admin())
  WITH CHECK (public.is_mod_or_admin());

DROP POLICY IF EXISTS song_charts_delete_mod ON public.song_charts;
CREATE POLICY song_charts_delete_mod
  ON public.song_charts FOR DELETE
  TO authenticated
  USING (public.is_mod_or_admin());

-- -----------------------------------------------------------------------------
-- 5. Application RPCs (10 functions)
-- -----------------------------------------------------------------------------

-- RPC 1: search_nearby_venues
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

-- RPC 2: get_venues_in_bounds (antimeridian & MapLibre unwrapped-longitude safe)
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

  -- Handle full-globe viewports and wrap MapLibre unwrapped longitudes modulo 360 into [-180, 180]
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
          -- Antimeridian-crossing envelope (evaluated on normalized longitudes)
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

-- RPC 3: confirm_cabinet_working (authenticated non-banned, 15-minute per-user cooldown)
CREATE OR REPLACE FUNCTION public.confirm_cabinet_working(
  p_cabinet_id uuid
)
RETURNS timestamptz
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_uid uuid;
  v_last_at timestamptz;
  v_now timestamptz := now();
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED';
  END IF;

  IF NOT public.is_not_banned() THEN
    RAISE EXCEPTION 'SUSPENDED';
  END IF;

  -- Lock cabinet row to verify existence
  PERFORM 1
  FROM public.venue_cabinets
  WHERE id = p_cabinet_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND';
  END IF;

  -- Enforce 15-minute per-user cooldown on this cabinet
  SELECT last_confirmed_at
  INTO v_last_at
  FROM public.cabinet_confirmations
  WHERE user_id = v_uid
    AND cabinet_id = p_cabinet_id
  FOR UPDATE;

  IF v_last_at IS NOT NULL AND v_last_at > (v_now - interval '15 minutes') THEN
    RAISE EXCEPTION 'COOLDOWN_ACTIVE';
  END IF;

  INSERT INTO public.cabinet_confirmations (user_id, cabinet_id, last_confirmed_at)
  VALUES (v_uid, p_cabinet_id, v_now)
  ON CONFLICT (user_id, cabinet_id)
  DO UPDATE SET last_confirmed_at = EXCLUDED.last_confirmed_at;

  PERFORM set_config('app.audited_cabinet_rpc', 'on', true);
  UPDATE public.venue_cabinets
  SET last_confirmed_at = v_now
  WHERE id = p_cabinet_id;
  PERFORM set_config('app.audited_cabinet_rpc', 'off', true);

  RETURN v_now;
END;
$$;

-- RPC 4: approve_venue_change_request (mod/admin only, optimistic concurrency, granular cabinet diffs)
CREATE OR REPLACE FUNCTION public.approve_venue_change_request(
  p_request_id uuid,
  p_review_note text DEFAULT NULL,
  p_mark_verified boolean DEFAULT false,
  p_force_apply boolean DEFAULT false
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_uid uuid;
  v_req public.venue_change_requests%ROWTYPE;
  v_venue public.venues%ROWTYPE;
  v_updated_venue public.venues%ROWTYPE;
  v_latest_rev_id uuid;
  v_venue_id uuid;
  v_slug_base text;
  v_slug text;
  v_slug_attempt integer := 0;
  v_new_lat double precision;
  v_new_lng double precision;
  v_coords_changed boolean := false;
  v_prev_snapshot jsonb;
  v_new_snapshot jsonb;
  v_prev_cabinets jsonb;
  v_new_cabinets jsonb;
  v_item jsonb;
  v_cab_id uuid;
  v_remove_id text;
  v_summary text;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL OR NOT public.is_mod_or_admin() THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;

  SELECT *
  INTO v_req
  FROM public.venue_change_requests
  WHERE id = p_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND';
  END IF;

  IF v_req.status <> 'pending' THEN
    RAISE EXCEPTION 'ALREADY_REVIEWED';
  END IF;

  IF v_req.payload IS NULL OR jsonb_typeof(v_req.payload) <> 'object' THEN
    RAISE EXCEPTION 'INVALID_PAYLOAD';
  END IF;

  v_summary := COALESCE(NULLIF(trim(COALESCE(p_review_note, '')), ''), v_req.reason);

  IF v_req.request_type = 'create_venue' THEN
    v_new_lat := (v_req.payload->>'lat')::double precision;
    v_new_lng := (v_req.payload->>'lng')::double precision;

    IF v_new_lat IS NULL OR v_new_lng IS NULL
       OR v_new_lat = 'NaN'::double precision OR v_new_lng = 'NaN'::double precision
       OR abs(v_new_lat) = 'Infinity'::double precision OR abs(v_new_lng) = 'Infinity'::double precision
       OR v_new_lat < -90 OR v_new_lat > 90 OR v_new_lng < -180 OR v_new_lng > 180 THEN
      RAISE EXCEPTION 'INVALID_COORDINATES';
    END IF;

    IF v_req.payload ? 'cabinets' THEN
      IF jsonb_typeof(v_req.payload->'cabinets') <> 'array' THEN
        RAISE EXCEPTION 'INVALID_PAYLOAD';
      END IF;
      IF jsonb_array_length(v_req.payload->'cabinets') > 100 THEN
        RAISE EXCEPTION 'PAYLOAD_TOO_LARGE';
      END IF;
    END IF;

    v_slug_base := lower(regexp_replace(
      COALESCE(NULLIF(trim(v_req.payload->>'slug'), ''), trim(COALESCE(v_req.payload->>'name', 'venue'))),
      '[^a-zA-Z0-9]+',
      '-',
      'g'
    ));
    v_slug_base := trim(both '-' FROM left(v_slug_base, 64));
    IF v_slug_base IS NULL OR v_slug_base = '' THEN
      v_slug_base := 'venue';
    END IF;

    -- Race-safe bounded retry loop on slug unique_violation
    LOOP
      v_slug_attempt := v_slug_attempt + 1;
      IF v_slug_attempt = 1 THEN
        v_slug := v_slug_base;
      ELSE
        v_slug := left(v_slug_base, 56) || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 6);
      END IF;

      BEGIN
        INSERT INTO public.venues (
          slug,
          name,
          address,
          city,
          region,
          country_code,
          location,
          lat,
          lng,
          hours_text,
          website_url,
          notes,
          status,
          is_verified,
          verified_by,
          verified_at,
          created_by
        )
        VALUES (
          v_slug,
          trim(v_req.payload->>'name'),
          trim(v_req.payload->>'address'),
          trim(v_req.payload->>'city'),
          NULLIF(trim(COALESCE(v_req.payload->>'region', '')), ''),
          upper(trim(COALESCE(v_req.payload->>'country_code', v_req.payload->>'countryCode'))),
          ST_SetSRID(ST_MakePoint(v_new_lng, v_new_lat), 4326)::geography,
          v_new_lat,
          v_new_lng,
          NULLIF(trim(COALESCE(v_req.payload->>'hours_text', v_req.payload->>'hoursText', '')), ''),
          NULLIF(trim(COALESCE(v_req.payload->>'website_url', v_req.payload->>'websiteUrl', '')), ''),
          NULLIF(trim(COALESCE(v_req.payload->>'notes', '')), ''),
          COALESCE(NULLIF(trim(v_req.payload->>'status'), ''), 'active'),
          COALESCE(p_mark_verified, false),
          CASE WHEN COALESCE(p_mark_verified, false) THEN v_uid ELSE NULL END,
          CASE WHEN COALESCE(p_mark_verified, false) THEN now() ELSE NULL END,
          v_req.submitted_by
        )
        RETURNING * INTO v_updated_venue;

        EXIT;
      EXCEPTION
        WHEN unique_violation THEN
          IF v_slug_attempt >= 12 THEN
            RAISE;
          END IF;
      END;
    END LOOP;

    v_venue_id := v_updated_venue.id;

    -- Optional initial cabinets array
    IF v_req.payload ? 'cabinets' THEN
      FOR v_item IN SELECT * FROM jsonb_array_elements(v_req.payload->'cabinets')
      LOOP
        INSERT INTO public.venue_cabinets (
          venue_id,
          game_id,
          label,
          version_edition,
          payment_type,
          price_amount,
          price_currency
        )
        VALUES (
          v_venue_id,
          COALESCE(v_item->>'game_id', v_item->>'gameId')::uuid,
          trim(v_item->>'label'),
          NULLIF(trim(COALESCE(v_item->>'version_edition', v_item->>'versionEdition', '')), ''),
          COALESCE(NULLIF(trim(COALESCE(v_item->>'payment_type', v_item->>'paymentType', '')), ''), 'card'),
          NULLIF(COALESCE(v_item->>'price_amount', v_item->>'priceAmount', ''), '')::numeric(10, 2),
          NULLIF(trim(COALESCE(v_item->>'price_currency', v_item->>'priceCurrency', '')), '')
        );
      END LOOP;
    END IF;

    SELECT COALESCE(jsonb_agg(to_jsonb(vc) ORDER BY vc.created_at, vc.id), '[]'::jsonb)
    INTO v_new_cabinets
    FROM public.venue_cabinets vc
    WHERE vc.venue_id = v_venue_id;

    v_new_snapshot := to_jsonb(v_updated_venue) || jsonb_build_object('cabinets', v_new_cabinets);

    INSERT INTO public.venue_revisions (
      venue_id,
      change_request_id,
      submitted_by,
      approved_by,
      action,
      previous_snapshot,
      new_snapshot,
      summary
    )
    VALUES (
      v_venue_id,
      v_req.id,
      v_req.submitted_by,
      v_uid,
      'created',
      NULL,
      v_new_snapshot,
      v_summary
    );

  ELSIF v_req.request_type = 'update_venue' THEN
    SELECT *
    INTO v_venue
    FROM public.venues
    WHERE id = v_req.venue_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'NOT_FOUND';
    END IF;

    v_venue_id := v_venue.id;

    -- Optimistic concurrency check against latest revision
    SELECT r.id
    INTO v_latest_rev_id
    FROM public.venue_revisions r
    WHERE r.venue_id = v_venue_id
    ORDER BY r.created_at DESC, r.id DESC
    LIMIT 1;

    IF v_latest_rev_id IS NOT NULL
       AND (v_req.base_revision_id IS DISTINCT FROM v_latest_rev_id)
       AND NOT COALESCE(p_force_apply, false) THEN
      RAISE EXCEPTION 'STALE_REVISION';
    END IF;

    v_prev_snapshot := to_jsonb(v_venue);

    v_new_lat := COALESCE((v_req.payload->>'lat')::double precision, v_venue.lat);
    v_new_lng := COALESCE((v_req.payload->>'lng')::double precision, v_venue.lng);
    IF v_new_lat = 'NaN'::double precision OR v_new_lng = 'NaN'::double precision
       OR abs(v_new_lat) = 'Infinity'::double precision OR abs(v_new_lng) = 'Infinity'::double precision
       OR v_new_lat < -90 OR v_new_lat > 90 OR v_new_lng < -180 OR v_new_lng > 180 THEN
      RAISE EXCEPTION 'INVALID_COORDINATES';
    END IF;

    v_coords_changed := (v_new_lat IS DISTINCT FROM v_venue.lat) OR (v_new_lng IS DISTINCT FROM v_venue.lng);

    UPDATE public.venues
    SET
      name = COALESCE(NULLIF(trim(v_req.payload->>'name'), ''), name),
      address = COALESCE(NULLIF(trim(v_req.payload->>'address'), ''), address),
      city = COALESCE(NULLIF(trim(v_req.payload->>'city'), ''), city),
      region = CASE
        WHEN v_req.payload ? 'region' THEN NULLIF(trim(COALESCE(v_req.payload->>'region', '')), '')
        ELSE region
      END,
      country_code = COALESCE(
        NULLIF(upper(trim(COALESCE(v_req.payload->>'country_code', v_req.payload->>'countryCode', ''))), ''),
        country_code
      ),
      lat = v_new_lat,
      lng = v_new_lng,
      hours_text = CASE
        WHEN v_req.payload ? 'hours_text' OR v_req.payload ? 'hoursText'
          THEN NULLIF(trim(COALESCE(v_req.payload->>'hours_text', v_req.payload->>'hoursText', '')), '')
        ELSE hours_text
      END,
      website_url = CASE
        WHEN v_req.payload ? 'website_url' OR v_req.payload ? 'websiteUrl'
          THEN NULLIF(trim(COALESCE(v_req.payload->>'website_url', v_req.payload->>'websiteUrl', '')), '')
        ELSE website_url
      END,
      notes = CASE
        WHEN v_req.payload ? 'notes' THEN NULLIF(trim(COALESCE(v_req.payload->>'notes', '')), '')
        ELSE notes
      END,
      status = COALESCE(NULLIF(trim(v_req.payload->>'status'), ''), status),
      is_verified = CASE
        WHEN COALESCE(p_mark_verified, false) THEN true
        WHEN v_coords_changed THEN false
        ELSE is_verified
      END,
      verified_by = CASE
        WHEN COALESCE(p_mark_verified, false) THEN v_uid
        WHEN v_coords_changed THEN NULL
        ELSE verified_by
      END,
      verified_at = CASE
        WHEN COALESCE(p_mark_verified, false) THEN now()
        WHEN v_coords_changed THEN NULL
        ELSE verified_at
      END
    WHERE id = v_venue_id
    RETURNING * INTO v_updated_venue;

    INSERT INTO public.venue_revisions (
      venue_id,
      change_request_id,
      submitted_by,
      approved_by,
      action,
      previous_snapshot,
      new_snapshot,
      summary
    )
    VALUES (
      v_venue_id,
      v_req.id,
      v_req.submitted_by,
      v_uid,
      'updated',
      v_prev_snapshot,
      to_jsonb(v_updated_venue),
      v_summary
    );

  ELSIF v_req.request_type = 'cabinet_change' THEN
    SELECT *
    INTO v_venue
    FROM public.venues
    WHERE id = v_req.venue_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'NOT_FOUND';
    END IF;

    v_venue_id := v_venue.id;

    -- Optimistic concurrency check against latest revision
    SELECT r.id
    INTO v_latest_rev_id
    FROM public.venue_revisions r
    WHERE r.venue_id = v_venue_id
    ORDER BY r.created_at DESC, r.id DESC
    LIMIT 1;

    IF v_latest_rev_id IS NOT NULL
       AND (v_req.base_revision_id IS DISTINCT FROM v_latest_rev_id)
       AND NOT COALESCE(p_force_apply, false) THEN
      RAISE EXCEPTION 'STALE_REVISION';
    END IF;

    -- Validate array bounds
    IF v_req.payload ? 'add' THEN
      IF jsonb_typeof(v_req.payload->'add') <> 'array' THEN
        RAISE EXCEPTION 'INVALID_PAYLOAD';
      END IF;
      IF jsonb_array_length(v_req.payload->'add') > 100 THEN
        RAISE EXCEPTION 'PAYLOAD_TOO_LARGE';
      END IF;
    END IF;
    IF v_req.payload ? 'update' THEN
      IF jsonb_typeof(v_req.payload->'update') <> 'array' THEN
        RAISE EXCEPTION 'INVALID_PAYLOAD';
      END IF;
      IF jsonb_array_length(v_req.payload->'update') > 100 THEN
        RAISE EXCEPTION 'PAYLOAD_TOO_LARGE';
      END IF;
    END IF;
    IF v_req.payload ? 'remove' THEN
      IF jsonb_typeof(v_req.payload->'remove') <> 'array' THEN
        RAISE EXCEPTION 'INVALID_PAYLOAD';
      END IF;
      IF jsonb_array_length(v_req.payload->'remove') > 100 THEN
        RAISE EXCEPTION 'PAYLOAD_TOO_LARGE';
      END IF;
    END IF;

    SELECT COALESCE(jsonb_agg(to_jsonb(vc) ORDER BY vc.created_at, vc.id), '[]'::jsonb)
    INTO v_prev_cabinets
    FROM public.venue_cabinets vc
    WHERE vc.venue_id = v_venue_id;

    PERFORM set_config('app.audited_cabinet_rpc', 'on', true);

    -- 1) Add new cabinets
    IF v_req.payload ? 'add' THEN
      FOR v_item IN SELECT * FROM jsonb_array_elements(v_req.payload->'add')
      LOOP
        INSERT INTO public.venue_cabinets (
          venue_id,
          game_id,
          label,
          version_edition,
          payment_type,
          price_amount,
          price_currency
        )
        VALUES (
          v_venue_id,
          COALESCE(v_item->>'game_id', v_item->>'gameId')::uuid,
          trim(v_item->>'label'),
          NULLIF(trim(COALESCE(v_item->>'version_edition', v_item->>'versionEdition', '')), ''),
          COALESCE(NULLIF(trim(COALESCE(v_item->>'payment_type', v_item->>'paymentType', '')), ''), 'card'),
          NULLIF(COALESCE(v_item->>'price_amount', v_item->>'priceAmount', ''), '')::numeric(10, 2),
          NULLIF(trim(COALESCE(v_item->>'price_currency', v_item->>'priceCurrency', '')), '')
        );
      END LOOP;
    END IF;

    -- 2) Update existing cabinets in place (preserving cabinet_id FKs and live condition/last_confirmed_at)
    IF v_req.payload ? 'update' THEN
      FOR v_item IN SELECT * FROM jsonb_array_elements(v_req.payload->'update')
      LOOP
        v_cab_id := COALESCE(v_item->>'cabinet_id', v_item->>'cabinetId')::uuid;
        UPDATE public.venue_cabinets
        SET
          game_id = COALESCE(NULLIF(COALESCE(v_item->>'game_id', v_item->>'gameId', ''), '')::uuid, game_id),
          label = COALESCE(NULLIF(trim(v_item->>'label'), ''), label),
          version_edition = CASE
            WHEN v_item ? 'version_edition' OR v_item ? 'versionEdition'
              THEN NULLIF(trim(COALESCE(v_item->>'version_edition', v_item->>'versionEdition', '')), '')
            ELSE version_edition
          END,
          payment_type = COALESCE(
            NULLIF(trim(COALESCE(v_item->>'payment_type', v_item->>'paymentType', '')), ''),
            payment_type
          ),
          price_amount = CASE
            WHEN v_item ? 'price_amount' OR v_item ? 'priceAmount'
              THEN NULLIF(COALESCE(v_item->>'price_amount', v_item->>'priceAmount', ''), '')::numeric(10, 2)
            ELSE price_amount
          END,
          price_currency = CASE
            WHEN v_item ? 'price_currency' OR v_item ? 'priceCurrency'
              THEN NULLIF(trim(COALESCE(v_item->>'price_currency', v_item->>'priceCurrency', '')), '')
            ELSE price_currency
          END
        WHERE id = v_cab_id
          AND venue_id = v_venue_id;

        IF NOT FOUND AND NOT COALESCE(p_force_apply, false) THEN
          RAISE EXCEPTION 'CABINET_NOT_FOUND';
        END IF;
      END LOOP;
    END IF;

    -- 3) Remove cabinets scoped strictly to this venue
    IF v_req.payload ? 'remove' THEN
      FOR v_remove_id IN SELECT * FROM jsonb_array_elements_text(v_req.payload->'remove')
      LOOP
        DELETE FROM public.venue_cabinets
        WHERE id = v_remove_id::uuid
          AND venue_id = v_venue_id;

        IF NOT FOUND AND NOT COALESCE(p_force_apply, false) THEN
          RAISE EXCEPTION 'CABINET_NOT_FOUND';
        END IF;
      END LOOP;
    END IF;

    PERFORM set_config('app.audited_cabinet_rpc', 'off', true);

    IF COALESCE(p_mark_verified, false) THEN
      UPDATE public.venues
      SET is_verified = true, verified_by = v_uid, verified_at = now()
      WHERE id = v_venue_id;
    END IF;

    SELECT COALESCE(jsonb_agg(to_jsonb(vc) ORDER BY vc.created_at, vc.id), '[]'::jsonb)
    INTO v_new_cabinets
    FROM public.venue_cabinets vc
    WHERE vc.venue_id = v_venue_id;

    v_prev_snapshot := jsonb_build_object('cabinets', v_prev_cabinets);
    v_new_snapshot := jsonb_build_object('cabinets', v_new_cabinets);

    IF COALESCE(p_mark_verified, false) THEN
      v_prev_snapshot := v_prev_snapshot || jsonb_build_object('is_verified', v_venue.is_verified);
      v_new_snapshot := v_new_snapshot || jsonb_build_object('is_verified', true);
    END IF;

    INSERT INTO public.venue_revisions (
      venue_id,
      change_request_id,
      submitted_by,
      approved_by,
      action,
      previous_snapshot,
      new_snapshot,
      summary
    )
    VALUES (
      v_venue_id,
      v_req.id,
      v_req.submitted_by,
      v_uid,
      'cabinets_updated',
      v_prev_snapshot,
      v_new_snapshot,
      v_summary
    );
  END IF;

  UPDATE public.venue_change_requests
  SET
    status = 'approved',
    reviewed_by = v_uid,
    reviewed_at = now(),
    review_note = NULLIF(trim(COALESCE(p_review_note, '')), '')
  WHERE id = p_request_id;

  RETURN v_venue_id;
END;
$$;

-- RPC 5: reject_venue_change_request (mod/admin only)
CREATE OR REPLACE FUNCTION public.reject_venue_change_request(
  p_request_id uuid,
  p_review_note text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_uid uuid;
  v_status text;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL OR NOT public.is_mod_or_admin() THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;

  IF char_length(trim(COALESCE(p_review_note, ''))) < 3 THEN
    RAISE EXCEPTION 'REVIEW_NOTE_REQUIRED';
  END IF;

  SELECT status
  INTO v_status
  FROM public.venue_change_requests
  WHERE id = p_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND';
  END IF;

  IF v_status <> 'pending' THEN
    RAISE EXCEPTION 'ALREADY_REVIEWED';
  END IF;

  UPDATE public.venue_change_requests
  SET
    status = 'rejected',
    reviewed_by = v_uid,
    reviewed_at = now(),
    review_note = trim(p_review_note)
  WHERE id = p_request_id;
END;
$$;

-- RPC 6: mod_update_venue (direct moderator edit with immutable venue_revisions audit)
CREATE OR REPLACE FUNCTION public.mod_update_venue(
  p_venue_id uuid,
  p_payload jsonb,
  p_summary text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_uid uuid;
  v_venue public.venues%ROWTYPE;
  v_updated_venue public.venues%ROWTYPE;
  v_new_lat double precision;
  v_new_lng double precision;
  v_coords_changed boolean := false;
  v_has_verified_flag boolean := false;
  v_verified_json jsonb;
  v_verified_bool boolean;
  v_rev_id uuid;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL OR NOT public.is_mod_or_admin() THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;

  IF p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' THEN
    RAISE EXCEPTION 'INVALID_PAYLOAD';
  END IF;

  IF char_length(trim(COALESCE(p_summary, ''))) < 3 THEN
    RAISE EXCEPTION 'SUMMARY_REQUIRED';
  END IF;

  IF p_payload ? 'is_verified' OR p_payload ? 'isVerified' THEN
    v_has_verified_flag := true;
    v_verified_json := CASE
      WHEN p_payload ? 'is_verified' THEN p_payload->'is_verified'
      ELSE p_payload->'isVerified'
    END;
    IF jsonb_typeof(v_verified_json) <> 'boolean' THEN
      RAISE EXCEPTION 'INVALID_PAYLOAD';
    END IF;
    v_verified_bool := (v_verified_json #>> '{}')::boolean;
  END IF;

  SELECT *
  INTO v_venue
  FROM public.venues
  WHERE id = p_venue_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND';
  END IF;

  v_new_lat := COALESCE((p_payload->>'lat')::double precision, v_venue.lat);
  v_new_lng := COALESCE((p_payload->>'lng')::double precision, v_venue.lng);
  IF v_new_lat = 'NaN'::double precision OR v_new_lng = 'NaN'::double precision
     OR abs(v_new_lat) = 'Infinity'::double precision OR abs(v_new_lng) = 'Infinity'::double precision
     OR v_new_lat < -90 OR v_new_lat > 90 OR v_new_lng < -180 OR v_new_lng > 180 THEN
    RAISE EXCEPTION 'INVALID_COORDINATES';
  END IF;

  v_coords_changed := (v_new_lat IS DISTINCT FROM v_venue.lat) OR (v_new_lng IS DISTINCT FROM v_venue.lng);

  UPDATE public.venues
  SET
    name = COALESCE(NULLIF(trim(p_payload->>'name'), ''), name),
    address = COALESCE(NULLIF(trim(p_payload->>'address'), ''), address),
    city = COALESCE(NULLIF(trim(p_payload->>'city'), ''), city),
    region = CASE
      WHEN p_payload ? 'region' THEN NULLIF(trim(COALESCE(p_payload->>'region', '')), '')
      ELSE region
    END,
    country_code = COALESCE(
      NULLIF(upper(trim(COALESCE(p_payload->>'country_code', p_payload->>'countryCode', ''))), ''),
      country_code
    ),
    lat = v_new_lat,
    lng = v_new_lng,
    hours_text = CASE
      WHEN p_payload ? 'hours_text' OR p_payload ? 'hoursText'
        THEN NULLIF(trim(COALESCE(p_payload->>'hours_text', p_payload->>'hoursText', '')), '')
      ELSE hours_text
    END,
    website_url = CASE
      WHEN p_payload ? 'website_url' OR p_payload ? 'websiteUrl'
        THEN NULLIF(trim(COALESCE(p_payload->>'website_url', p_payload->>'websiteUrl', '')), '')
      ELSE website_url
    END,
    notes = CASE
      WHEN p_payload ? 'notes' THEN NULLIF(trim(COALESCE(p_payload->>'notes', '')), '')
      ELSE notes
    END,
    status = COALESCE(NULLIF(trim(p_payload->>'status'), ''), status),
    is_verified = CASE
      WHEN v_has_verified_flag THEN v_verified_bool
      WHEN v_coords_changed THEN false
      ELSE is_verified
    END,
    verified_by = CASE
      WHEN v_has_verified_flag AND v_verified_bool = true THEN v_uid
      WHEN v_has_verified_flag AND v_verified_bool = false THEN NULL
      WHEN v_coords_changed THEN NULL
      ELSE verified_by
    END,
    verified_at = CASE
      WHEN v_has_verified_flag AND v_verified_bool = true THEN now()
      WHEN v_has_verified_flag AND v_verified_bool = false THEN NULL
      WHEN v_coords_changed THEN NULL
      ELSE verified_at
    END
  WHERE id = p_venue_id
  RETURNING * INTO v_updated_venue;

  INSERT INTO public.venue_revisions (
    venue_id,
    submitted_by,
    approved_by,
    action,
    previous_snapshot,
    new_snapshot,
    summary
  )
  VALUES (
    p_venue_id,
    v_uid,
    v_uid,
    'updated',
    to_jsonb(v_venue),
    to_jsonb(v_updated_venue),
    trim(p_summary)
  )
  RETURNING id INTO v_rev_id;

  RETURN v_rev_id;
END;
$$;

-- RPC 7: set_venue_verified (mod/admin only, writes venue_revisions)
CREATE OR REPLACE FUNCTION public.set_venue_verified(
  p_venue_id uuid,
  p_is_verified boolean
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_uid uuid;
  v_venue public.venues%ROWTYPE;
  v_updated_venue public.venues%ROWTYPE;
  v_rev_id uuid;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL OR NOT public.is_mod_or_admin() THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;

  SELECT *
  INTO v_venue
  FROM public.venues
  WHERE id = p_venue_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND';
  END IF;

  UPDATE public.venues
  SET
    is_verified = COALESCE(p_is_verified, false),
    verified_by = CASE WHEN COALESCE(p_is_verified, false) THEN v_uid ELSE NULL END,
    verified_at = CASE WHEN COALESCE(p_is_verified, false) THEN now() ELSE NULL END
  WHERE id = p_venue_id
  RETURNING * INTO v_updated_venue;

  INSERT INTO public.venue_revisions (
    venue_id,
    submitted_by,
    approved_by,
    action,
    previous_snapshot,
    new_snapshot,
    summary
  )
  VALUES (
    p_venue_id,
    v_uid,
    v_uid,
    'updated',
    to_jsonb(v_venue),
    to_jsonb(v_updated_venue),
    CASE WHEN COALESCE(p_is_verified, false)
      THEN 'Marked venue as physically verified'
      ELSE 'Removed venue verified status'
    END
  )
  RETURNING id INTO v_rev_id;

  RETURN v_rev_id;
END;
$$;

-- RPC 8: revert_venue_revision (mod/admin only, restores venue metadata snapshot)
CREATE OR REPLACE FUNCTION public.revert_venue_revision(
  p_venue_id uuid,
  p_revision_id uuid,
  p_reason text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_uid uuid;
  v_venue public.venues%ROWTYPE;
  v_updated_venue public.venues%ROWTYPE;
  v_rev public.venue_revisions%ROWTYPE;
  v_snap jsonb;
  v_new_lat double precision;
  v_new_lng double precision;
  v_coords_changed boolean := false;
  v_rev_id uuid;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL OR NOT public.is_mod_or_admin() THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;

  IF char_length(trim(COALESCE(p_reason, ''))) < 3 THEN
    RAISE EXCEPTION 'REASON_REQUIRED';
  END IF;

  SELECT *
  INTO v_venue
  FROM public.venues
  WHERE id = p_venue_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND';
  END IF;

  SELECT *
  INTO v_rev
  FROM public.venue_revisions
  WHERE id = p_revision_id
    AND venue_id = p_venue_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND';
  END IF;

  v_snap := v_rev.new_snapshot;
  IF NOT (v_snap ? 'name' AND v_snap ? 'address' AND v_snap ? 'lat' AND v_snap ? 'lng') THEN
    RAISE EXCEPTION 'UNREVERTABLE_REVISION';
  END IF;

  v_new_lat := (v_snap->>'lat')::double precision;
  v_new_lng := (v_snap->>'lng')::double precision;
  v_coords_changed := (v_new_lat IS DISTINCT FROM v_venue.lat) OR (v_new_lng IS DISTINCT FROM v_venue.lng);

  UPDATE public.venues
  SET
    name = v_snap->>'name',
    address = v_snap->>'address',
    city = v_snap->>'city',
    region = NULLIF(v_snap->>'region', ''),
    country_code = v_snap->>'country_code',
    lat = v_new_lat,
    lng = v_new_lng,
    hours_text = NULLIF(v_snap->>'hours_text', ''),
    website_url = NULLIF(v_snap->>'website_url', ''),
    notes = NULLIF(v_snap->>'notes', ''),
    status = COALESCE(NULLIF(v_snap->>'status', ''), status),
    is_verified = CASE WHEN v_coords_changed THEN false ELSE is_verified END,
    verified_by = CASE WHEN v_coords_changed THEN NULL ELSE verified_by END,
    verified_at = CASE WHEN v_coords_changed THEN NULL ELSE verified_at END
  WHERE id = p_venue_id
  RETURNING * INTO v_updated_venue;

  INSERT INTO public.venue_revisions (
    venue_id,
    submitted_by,
    approved_by,
    action,
    previous_snapshot,
    new_snapshot,
    summary
  )
  VALUES (
    p_venue_id,
    v_uid,
    v_uid,
    'reverted',
    to_jsonb(v_venue),
    to_jsonb(v_updated_venue),
    trim(p_reason)
  )
  RETURNING id INTO v_rev_id;

  RETURN v_rev_id;
END;
$$;

-- RPC 9: set_user_ban (admin only, blocks self-ban, optional bulk-hide forum content)
CREATE OR REPLACE FUNCTION public.set_user_ban(
  p_target_user_id uuid,
  p_is_banned boolean,
  p_hide_forum_content boolean DEFAULT false
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_uid uuid;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL OR NOT public.is_admin() THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;

  IF p_target_user_id IS NULL THEN
    RAISE EXCEPTION 'NOT_FOUND';
  END IF;

  IF auth.uid() = p_target_user_id THEN
    RAISE EXCEPTION 'CANNOT_BAN_SELF';
  END IF;

  UPDATE public.profiles
  SET is_banned = COALESCE(p_is_banned, false)
  WHERE id = p_target_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND';
  END IF;

  IF COALESCE(p_is_banned, false) = true AND COALESCE(p_hide_forum_content, false) = true THEN
    UPDATE public.forum_threads
    SET is_hidden = true
    WHERE author_id = p_target_user_id
      AND NOT is_hidden;

    UPDATE public.forum_posts
    SET is_hidden = true
    WHERE author_id = p_target_user_id
      AND NOT is_hidden;
  END IF;
END;
$$;

-- RPC 10: search_songs (multi-criteria song & chart search with aggregated charts)
CREATE OR REPLACE FUNCTION public.search_songs(
  p_game_slug text DEFAULT NULL,
  p_query text DEFAULT NULL,
  p_genre text DEFAULT NULL,
  p_difficulty text DEFAULT NULL,
  p_min_level numeric DEFAULT NULL,
  p_max_level numeric DEFAULT NULL,
  p_version text DEFAULT NULL,
  p_sort text DEFAULT 'release_date_desc',
  p_limit integer DEFAULT 40,
  p_offset integer DEFAULT 0
)
RETURNS TABLE (
  id uuid,
  game_id uuid,
  game_slug text,
  game_name text,
  external_id text,
  title text,
  artist text,
  genre text,
  bpm_text text,
  version_added text,
  release_date date,
  jacket_url text,
  youtube_url text,
  is_locked boolean,
  charts jsonb,
  max_level numeric,
  min_level numeric,
  total_count bigint
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public, extensions
AS $$
DECLARE
  v_limit integer;
  v_offset integer;
  v_search_pattern text;
  v_sort text;
BEGIN
  v_limit := LEAST(GREATEST(COALESCE(p_limit, 40), 1), 100);
  v_offset := GREATEST(COALESCE(p_offset, 0), 0);
  v_sort := COALESCE(NULLIF(trim(p_sort), ''), 'release_date_desc');

  IF p_query IS NOT NULL AND trim(p_query) <> '' THEN
    v_search_pattern := '%' || regexp_replace(trim(p_query), '([\\%_])', '\\\1', 'g') || '%';
  END IF;

  RETURN QUERY
  WITH filtered_songs AS (
    SELECT
      s.id,
      s.game_id,
      g.slug AS game_slug,
      g.name AS game_name,
      s.external_id,
      s.title,
      s.artist,
      s.genre,
      s.bpm_text,
      s.version_added,
      s.release_date,
      s.jacket_url,
      s.youtube_url,
      s.is_locked,
      COALESCE(
        (
          SELECT jsonb_agg(
            jsonb_build_object(
              'id', sc.id,
              'chart_type', sc.chart_type,
              'difficulty', sc.difficulty,
              'level_display', sc.level_display,
              'level_value', sc.level_value,
              'note_designer', sc.note_designer,
              'total_notes', sc.total_notes,
              'youtube_url', sc.youtube_url
            )
            ORDER BY sc.level_value ASC NULLS LAST, sc.chart_type ASC, sc.difficulty ASC
          )
          FROM public.song_charts sc
          WHERE sc.song_id = s.id
        ),
        '[]'::jsonb
      ) AS charts,
      (SELECT max(sc.level_value) FROM public.song_charts sc WHERE sc.song_id = s.id) AS max_level,
      (SELECT min(sc.level_value) FROM public.song_charts sc WHERE sc.song_id = s.id) AS min_level
    FROM public.songs s
    JOIN public.games g ON g.id = s.game_id
    WHERE NOT s.is_deleted
      AND (p_game_slug IS NULL OR trim(p_game_slug) = '' OR g.slug = trim(p_game_slug))
      AND (p_genre IS NULL OR trim(p_genre) = '' OR s.genre = trim(p_genre))
      AND (p_version IS NULL OR trim(p_version) = '' OR s.version_added = trim(p_version))
      AND (
        v_search_pattern IS NULL
        OR s.title ILIKE v_search_pattern ESCAPE '\'
        OR s.artist ILIKE v_search_pattern ESCAPE '\'
      )
      AND (
        (
          (p_difficulty IS NULL OR trim(p_difficulty) = '')
          AND p_min_level IS NULL
          AND p_max_level IS NULL
        )
        OR EXISTS (
          SELECT 1
          FROM public.song_charts sc
          WHERE sc.song_id = s.id
            AND (p_difficulty IS NULL OR trim(p_difficulty) = '' OR upper(sc.difficulty) = upper(trim(p_difficulty)))
            AND (p_min_level IS NULL OR sc.level_value >= p_min_level)
            AND (p_max_level IS NULL OR sc.level_value <= p_max_level)
        )
      )
  )
  SELECT
    fs.id,
    fs.game_id,
    fs.game_slug,
    fs.game_name,
    fs.external_id,
    fs.title,
    fs.artist,
    fs.genre,
    fs.bpm_text,
    fs.version_added,
    fs.release_date,
    fs.jacket_url,
    fs.youtube_url,
    fs.is_locked,
    fs.charts,
    fs.max_level,
    fs.min_level,
    count(*) OVER () AS total_count
  FROM filtered_songs fs
  ORDER BY
    CASE WHEN v_sort = 'release_date_desc' THEN fs.release_date END DESC NULLS LAST,
    CASE WHEN v_sort = 'level_desc' THEN fs.max_level END DESC NULLS LAST,
    CASE WHEN v_sort = 'level_asc' THEN fs.min_level END ASC NULLS LAST,
    CASE WHEN v_sort = 'title_asc' THEN lower(fs.title) END ASC,
    lower(fs.title) ASC,
    fs.id ASC
  LIMIT v_limit
  OFFSET v_offset;
END;
$$;

-- -----------------------------------------------------------------------------
-- 6. Function Execute Grants (Least Privilege + service_role preserved)
-- -----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.current_user_role() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_not_banned() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_mod_or_admin() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.search_nearby_venues(double precision, double precision, double precision, text[], text, boolean, boolean, text, integer, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_venues_in_bounds(double precision, double precision, double precision, double precision, text[], boolean, boolean, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.confirm_cabinet_working(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.approve_venue_change_request(uuid, text, boolean, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.reject_venue_change_request(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.mod_update_venue(uuid, jsonb, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.set_venue_verified(uuid, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.revert_venue_revision(uuid, uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.set_user_ban(uuid, boolean, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.search_songs(text, text, text, text, numeric, numeric, text, text, integer, integer) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.current_user_role() TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_not_banned() TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_mod_or_admin() TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_admin() TO anon, authenticated, service_role;

-- Public read RPCs
GRANT EXECUTE ON FUNCTION public.search_nearby_venues(double precision, double precision, double precision, text[], text, boolean, boolean, text, integer, integer) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_venues_in_bounds(double precision, double precision, double precision, double precision, text[], boolean, boolean, text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.search_songs(text, text, text, text, numeric, numeric, text, text, integer, integer) TO anon, authenticated, service_role;

-- Authenticated / Mod / Admin write RPCs (never granted to anon)
GRANT EXECUTE ON FUNCTION public.confirm_cabinet_working(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.approve_venue_change_request(uuid, text, boolean, boolean) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reject_venue_change_request(uuid, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mod_update_venue(uuid, jsonb, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_venue_verified(uuid, boolean) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.revert_venue_revision(uuid, uuid, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_user_ban(uuid, boolean, boolean) TO authenticated, service_role;
