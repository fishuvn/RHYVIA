-- =============================================================================
-- RHYVIA M0 Migration 1: Mobile Backend Readiness & Hardening
-- =============================================================================
-- Covers CAP-1 (FK prerequisite), CAP-2 (atomic DB rate limiting + parent_id
-- integrity), CAP-3 (client_request_id idempotency), CAP-4 (5 atomic SECURITY
-- DEFINER RPCs), and CAP-5 (public.app_config version gate & feature flags).
--
-- STAGING FIRST: Validate on Supabase Staging before any production apply.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. CAP-1 Prerequisite: Relax 6 ON DELETE RESTRICT user FKs -> ON DELETE SET NULL
--    Allows auth.users / profiles deletion for active contributors while
--    preserving community threads, venue history, and moderation audit records
--    (clients display "Deleted User" when the author/reporter FK is NULL).
-- -----------------------------------------------------------------------------
ALTER TABLE public.problem_reports
  ALTER COLUMN reporter_id DROP NOT NULL;
ALTER TABLE public.problem_reports
  DROP CONSTRAINT IF EXISTS problem_reports_reporter_id_fkey;
ALTER TABLE public.problem_reports
  ADD CONSTRAINT problem_reports_reporter_id_fkey
  FOREIGN KEY (reporter_id) REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE public.venue_change_requests
  ALTER COLUMN submitted_by DROP NOT NULL;
ALTER TABLE public.venue_change_requests
  DROP CONSTRAINT IF EXISTS venue_change_requests_submitted_by_fkey;
ALTER TABLE public.venue_change_requests
  ADD CONSTRAINT venue_change_requests_submitted_by_fkey
  FOREIGN KEY (submitted_by) REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE public.venue_photos
  ALTER COLUMN uploaded_by DROP NOT NULL;
ALTER TABLE public.venue_photos
  DROP CONSTRAINT IF EXISTS venue_photos_uploaded_by_fkey;
ALTER TABLE public.venue_photos
  ADD CONSTRAINT venue_photos_uploaded_by_fkey
  FOREIGN KEY (uploaded_by) REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE public.forum_threads
  ALTER COLUMN author_id DROP NOT NULL;
ALTER TABLE public.forum_threads
  DROP CONSTRAINT IF EXISTS forum_threads_author_id_fkey;
ALTER TABLE public.forum_threads
  ADD CONSTRAINT forum_threads_author_id_fkey
  FOREIGN KEY (author_id) REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE public.forum_posts
  ALTER COLUMN author_id DROP NOT NULL;
ALTER TABLE public.forum_posts
  DROP CONSTRAINT IF EXISTS forum_posts_author_id_fkey;
ALTER TABLE public.forum_posts
  ADD CONSTRAINT forum_posts_author_id_fkey
  FOREIGN KEY (author_id) REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE public.content_flags
  ALTER COLUMN reporter_id DROP NOT NULL;
ALTER TABLE public.content_flags
  DROP CONSTRAINT IF EXISTS content_flags_reporter_id_fkey;
ALTER TABLE public.content_flags
  ADD CONSTRAINT content_flags_reporter_id_fkey
  FOREIGN KEY (reporter_id) REFERENCES public.profiles(id) ON DELETE SET NULL;

-- Ensure RLS INSERT policies still require non-null ownership matching auth.uid()
-- (Existing WITH CHECK clauses check col = auth.uid(), which evaluates FALSE when NULL,
--  guaranteeing clients can never insert anonymous rows.)

-- -----------------------------------------------------------------------------
-- 2. CAP-3: Idempotency Keys (client_request_id) on User Submission Tables
--    Scoped per owner so users cannot collide with or probe other users' UUIDs.
-- -----------------------------------------------------------------------------
ALTER TABLE public.problem_reports
  ADD COLUMN IF NOT EXISTS client_request_id uuid;
CREATE UNIQUE INDEX IF NOT EXISTS idx_problem_reports_idempotency
  ON public.problem_reports (reporter_id, client_request_id)
  WHERE client_request_id IS NOT NULL AND reporter_id IS NOT NULL;

ALTER TABLE public.venue_change_requests
  ADD COLUMN IF NOT EXISTS client_request_id uuid;
CREATE UNIQUE INDEX IF NOT EXISTS idx_venue_change_requests_idempotency
  ON public.venue_change_requests (submitted_by, client_request_id)
  WHERE client_request_id IS NOT NULL AND submitted_by IS NOT NULL;

ALTER TABLE public.venue_photos
  ADD COLUMN IF NOT EXISTS client_request_id uuid;
CREATE UNIQUE INDEX IF NOT EXISTS idx_venue_photos_idempotency
  ON public.venue_photos (uploaded_by, client_request_id)
  WHERE client_request_id IS NOT NULL AND uploaded_by IS NOT NULL;

ALTER TABLE public.forum_threads
  ADD COLUMN IF NOT EXISTS client_request_id uuid;
CREATE UNIQUE INDEX IF NOT EXISTS idx_forum_threads_idempotency
  ON public.forum_threads (author_id, client_request_id)
  WHERE client_request_id IS NOT NULL AND author_id IS NOT NULL;

ALTER TABLE public.forum_posts
  ADD COLUMN IF NOT EXISTS client_request_id uuid;
CREATE UNIQUE INDEX IF NOT EXISTS idx_forum_posts_idempotency
  ON public.forum_posts (author_id, client_request_id)
  WHERE client_request_id IS NOT NULL AND author_id IS NOT NULL;

-- -----------------------------------------------------------------------------
-- 3. CAP-2: Atomic Concurrency-Safe Rate Limiting & forum_posts.parent_id Guard
-- -----------------------------------------------------------------------------
-- Internal rate-limit bucket table: zero client policies (RLS enabled, default deny).
-- Concurrent requests serialize on the primary key (user_id, action, bucket_start)
-- via atomic INSERT ... ON CONFLICT DO UPDATE, preventing MVCC count races.
CREATE TABLE IF NOT EXISTS public.rate_limit_buckets (
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  action text NOT NULL CHECK (
    action IN (
      'create_thread',
      'create_reply',
      'toggle_vote',
      'submit_flag',
      'submit_report',
      'submit_venue_change',
      'upload_venue_photo',
      'mod_action'
    )
  ),
  bucket_start timestamptz NOT NULL,
  hit_count integer NOT NULL DEFAULT 1 CHECK (hit_count >= 1),
  PRIMARY KEY (user_id, action, bucket_start)
);

CREATE INDEX IF NOT EXISTS idx_rate_limit_buckets_cleanup
  ON public.rate_limit_buckets (bucket_start);

ALTER TABLE public.rate_limit_buckets ENABLE ROW LEVEL SECURITY;

-- Atomic fixed-window counter backed by PK row lock + transaction advisory lock.
-- Raises SQLSTATE 'P0001' with 'RATE_LIMITED:<action>' when limit is exceeded.
CREATE OR REPLACE FUNCTION public.consume_rate_limit(
  p_user_id uuid,
  p_action text,
  p_window_seconds integer,
  p_max_hits integer
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_bucket_start timestamptz;
  v_hits integer;
BEGIN
  IF p_user_id IS NULL THEN
    RETURN 0;
  END IF;

  IF p_window_seconds IS NULL OR p_window_seconds <= 0 OR p_max_hits IS NULL OR p_max_hits <= 0 THEN
    RAISE EXCEPTION 'INVALID_RATE_LIMIT_CONFIG';
  END IF;

  -- Serialize concurrent transactions for the same (user_id, action)
  PERFORM pg_advisory_xact_lock(hashtext('rhyvia_rl:' || p_action || ':' || p_user_id::text));

  v_bucket_start := to_timestamp(
    floor(extract(epoch FROM now()) / p_window_seconds) * p_window_seconds
  );

  INSERT INTO public.rate_limit_buckets (user_id, action, bucket_start, hit_count)
  VALUES (p_user_id, p_action, v_bucket_start, 1)
  ON CONFLICT (user_id, action, bucket_start)
  DO UPDATE SET hit_count = public.rate_limit_buckets.hit_count + 1
  RETURNING hit_count INTO v_hits;

  IF v_hits > p_max_hits THEN
    RAISE EXCEPTION 'RATE_LIMITED:%', p_action USING ERRCODE = 'P0001';
  END IF;

  RETURN v_hits;
END;
$$;

REVOKE ALL ON FUNCTION public.consume_rate_limit(uuid, text, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.consume_rate_limit(uuid, text, integer, integer) TO service_role;

-- Trigger helper: enforces DB-level rate limits for direct PostgREST & web writes.
-- Skips quota consumption for service_role migrations/seeds AND for legitimate
-- idempotent retries where (owner, client_request_id) already exists (allowing
-- the unique index to return clean 23505 without burning quota).
CREATE OR REPLACE FUNCTION public.enforce_write_rate_limit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_uid uuid;
  v_is_duplicate boolean := false;
BEGIN
  v_uid := auth.uid();
  -- Allow server migrations / seeds running without an end-user JWT
  IF v_uid IS NULL THEN
    RETURN NEW;
  END IF;

  IF TG_TABLE_NAME = 'forum_threads' THEN
    IF NEW.client_request_id IS NOT NULL THEN
      SELECT EXISTS (
        SELECT 1 FROM public.forum_threads
        WHERE author_id = v_uid AND client_request_id = NEW.client_request_id
      ) INTO v_is_duplicate;
    END IF;
    IF NOT v_is_duplicate THEN
      PERFORM public.consume_rate_limit(v_uid, 'create_thread', 60, 3);
    END IF;
  ELSIF TG_TABLE_NAME = 'forum_posts' THEN
    IF NEW.client_request_id IS NOT NULL THEN
      SELECT EXISTS (
        SELECT 1 FROM public.forum_posts
        WHERE author_id = v_uid AND client_request_id = NEW.client_request_id
      ) INTO v_is_duplicate;
    END IF;
    IF NOT v_is_duplicate THEN
      PERFORM public.consume_rate_limit(v_uid, 'create_reply', 60, 10);
    END IF;
  ELSIF TG_TABLE_NAME = 'content_flags' THEN
    PERFORM public.consume_rate_limit(v_uid, 'submit_flag', 60, 5);
  ELSIF TG_TABLE_NAME = 'problem_reports' THEN
    IF NEW.client_request_id IS NOT NULL THEN
      SELECT EXISTS (
        SELECT 1 FROM public.problem_reports
        WHERE reporter_id = v_uid AND client_request_id = NEW.client_request_id
      ) INTO v_is_duplicate;
    END IF;
    IF NOT v_is_duplicate THEN
      PERFORM public.consume_rate_limit(v_uid, 'submit_report', 600, 5);
    END IF;
  ELSIF TG_TABLE_NAME = 'venue_change_requests' THEN
    IF NEW.client_request_id IS NOT NULL THEN
      SELECT EXISTS (
        SELECT 1 FROM public.venue_change_requests
        WHERE submitted_by = v_uid AND client_request_id = NEW.client_request_id
      ) INTO v_is_duplicate;
    END IF;
    IF NOT v_is_duplicate THEN
      PERFORM public.consume_rate_limit(v_uid, 'submit_venue_change', 600, 5);
    END IF;
  ELSIF TG_TABLE_NAME = 'venue_photos' THEN
    IF NEW.client_request_id IS NOT NULL THEN
      SELECT EXISTS (
        SELECT 1 FROM public.venue_photos
        WHERE uploaded_by = v_uid AND client_request_id = NEW.client_request_id
      ) INTO v_is_duplicate;
    END IF;
    IF NOT v_is_duplicate THEN
      PERFORM public.consume_rate_limit(v_uid, 'upload_venue_photo', 600, 10);
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_write_rate_limit() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_forum_threads_rate_limit ON public.forum_threads;
CREATE TRIGGER trg_forum_threads_rate_limit
  BEFORE INSERT ON public.forum_threads
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_write_rate_limit();

DROP TRIGGER IF EXISTS trg_forum_posts_rate_limit ON public.forum_posts;
CREATE TRIGGER trg_forum_posts_rate_limit
  BEFORE INSERT ON public.forum_posts
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_write_rate_limit();

DROP TRIGGER IF EXISTS trg_content_flags_rate_limit ON public.content_flags;
CREATE TRIGGER trg_content_flags_rate_limit
  BEFORE INSERT ON public.content_flags
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_write_rate_limit();

DROP TRIGGER IF EXISTS trg_problem_reports_rate_limit ON public.problem_reports;
CREATE TRIGGER trg_problem_reports_rate_limit
  BEFORE INSERT ON public.problem_reports
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_write_rate_limit();

DROP TRIGGER IF EXISTS trg_venue_change_requests_rate_limit ON public.venue_change_requests;
CREATE TRIGGER trg_venue_change_requests_rate_limit
  BEFORE INSERT ON public.venue_change_requests
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_write_rate_limit();

DROP TRIGGER IF EXISTS trg_venue_photos_rate_limit ON public.venue_photos;
CREATE TRIGGER trg_venue_photos_rate_limit
  BEFORE INSERT ON public.venue_photos
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_write_rate_limit();

-- Harden validate_forum_post_parent() to also block replying to a hidden parent post on INSERT
CREATE OR REPLACE FUNCTION public.validate_forum_post_parent()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, extensions, pg_temp
AS $$
BEGIN
  IF NEW.parent_id IS NOT NULL THEN
    IF NEW.parent_id = NEW.id THEN
      RAISE EXCEPTION 'INVALID_PARENT_POST';
    END IF;
    IF TG_OP = 'INSERT' THEN
      IF NOT EXISTS (
        SELECT 1
        FROM public.forum_posts p
        WHERE p.id = NEW.parent_id
          AND p.thread_id = NEW.thread_id
          AND NOT p.is_hidden
      ) THEN
        RAISE EXCEPTION 'INVALID_PARENT_POST';
      END IF;
    ELSE
      IF NOT EXISTS (
        SELECT 1
        FROM public.forum_posts p
        WHERE p.id = NEW.parent_id
          AND p.thread_id = NEW.thread_id
      ) THEN
        RAISE EXCEPTION 'PARENT_THREAD_MISMATCH';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

-- -----------------------------------------------------------------------------
-- 4. CAP-4: 5 Atomic SECURITY DEFINER RPCs
-- -----------------------------------------------------------------------------

-- RPC 11: toggle_forum_vote (atomic insert/delete + count + DB rate limit)
CREATE OR REPLACE FUNCTION public.toggle_forum_vote(
  p_target_type text,
  p_target_id uuid
)
RETURNS TABLE (
  voted boolean,
  vote_count integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_uid uuid;
  v_target_valid boolean := false;
  v_deleted integer := 0;
  v_voted boolean := false;
  v_count integer := 0;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL OR NOT public.is_not_banned() THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;

  IF p_target_type NOT IN ('thread', 'post') OR p_target_id IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_ERROR';
  END IF;

  PERFORM public.consume_rate_limit(v_uid, 'toggle_vote', 60, 40);

  IF p_target_type = 'thread' THEN
    SELECT EXISTS (
      SELECT 1 FROM public.forum_threads t
      WHERE t.id = p_target_id AND NOT t.is_hidden
    ) INTO v_target_valid;
  ELSE
    SELECT EXISTS (
      SELECT 1
      FROM public.forum_posts p
      JOIN public.forum_threads t ON t.id = p.thread_id
      WHERE p.id = p_target_id AND NOT p.is_hidden AND NOT t.is_hidden
    ) INTO v_target_valid;
  END IF;

  IF NOT v_target_valid THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;

  DELETE FROM public.forum_votes
  WHERE user_id = v_uid
    AND target_type = p_target_type
    AND target_id = p_target_id;
  GET DIAGNOSTICS v_deleted = ROW_COUNT;

  IF v_deleted > 0 THEN
    v_voted := false;
  ELSE
    INSERT INTO public.forum_votes (user_id, target_type, target_id)
    VALUES (v_uid, p_target_type, p_target_id)
    ON CONFLICT (user_id, target_type, target_id) DO NOTHING;
    v_voted := true;
  END IF;

  SELECT count(*)::integer
  INTO v_count
  FROM public.forum_votes
  WHERE target_type = p_target_type
    AND target_id = p_target_id;

  RETURN QUERY SELECT v_voted, COALESCE(v_count, 0);
END;
$$;

REVOKE ALL ON FUNCTION public.toggle_forum_vote(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.toggle_forum_vote(text, uuid) TO authenticated, service_role;

-- RPC 12: mod_update_problem_report (atomic report update + optional cabinet auto-restore)
CREATE OR REPLACE FUNCTION public.mod_update_problem_report(
  p_report_id uuid,
  p_status text,
  p_resolution_note text DEFAULT NULL,
  p_cabinet_condition text DEFAULT NULL,
  p_cabinet_condition_note text DEFAULT NULL,
  p_auto_restore_cabinet boolean DEFAULT false
)
RETURNS TABLE (
  report_id uuid,
  status text,
  cabinet_id uuid,
  cabinet_condition text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_uid uuid;
  v_cabinet_id uuid;
  v_remaining_open integer := 0;
  v_target_condition text;
  v_target_note text;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL OR NOT public.is_mod_or_admin() THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;

  IF p_status NOT IN ('open', 'acknowledged', 'resolved', 'dismissed') THEN
    RAISE EXCEPTION 'VALIDATION_ERROR';
  END IF;

  IF p_cabinet_condition IS NOT NULL
     AND p_cabinet_condition NOT IN ('working', 'minor_issue', 'out_of_order', 'unknown') THEN
    RAISE EXCEPTION 'VALIDATION_ERROR';
  END IF;

  PERFORM public.consume_rate_limit(v_uid, 'mod_action', 60, 60);

  SELECT pr.cabinet_id
  INTO v_cabinet_id
  FROM public.problem_reports pr
  WHERE pr.id = p_report_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND';
  END IF;

  UPDATE public.problem_reports
  SET
    status = p_status,
    resolved_by = CASE WHEN p_status IN ('resolved', 'dismissed') THEN v_uid ELSE NULL END,
    resolved_at = CASE WHEN p_status IN ('resolved', 'dismissed') THEN now() ELSE NULL END,
    resolution_note = NULLIF(left(trim(COALESCE(p_resolution_note, '')), 1000), '')
  WHERE id = p_report_id;

  v_target_condition := p_cabinet_condition;
  v_target_note := NULLIF(left(trim(COALESCE(p_cabinet_condition_note, '')), 500), '');

  IF v_cabinet_id IS NOT NULL THEN
    IF COALESCE(p_auto_restore_cabinet, false) AND p_status = 'resolved' THEN
      SELECT count(*)::integer
      INTO v_remaining_open
      FROM public.problem_reports pr
      WHERE pr.cabinet_id = v_cabinet_id
        AND pr.status IN ('open', 'acknowledged')
        AND pr.id <> p_report_id;

      IF v_remaining_open = 0 THEN
        v_target_condition := 'working';
        v_target_note := NULL;
      ELSE
        v_target_condition := NULL;
      END IF;
    END IF;

    IF v_target_condition IS NOT NULL THEN
      UPDATE public.venue_cabinets
      SET
        condition = v_target_condition,
        condition_note = v_target_note
      WHERE id = v_cabinet_id;
    END IF;
  END IF;

  RETURN QUERY SELECT p_report_id, p_status, v_cabinet_id, v_target_condition;
END;
$$;

REVOKE ALL ON FUNCTION public.mod_update_problem_report(uuid, text, text, text, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.mod_update_problem_report(uuid, text, text, text, text, boolean) TO authenticated, service_role;

-- RPC 13: mod_resolve_content_flag (atomic authoritative target hide + flag resolution)
CREATE OR REPLACE FUNCTION public.mod_resolve_content_flag(
  p_flag_id uuid,
  p_status text,
  p_hide_target boolean DEFAULT false
)
RETURNS TABLE (
  flag_id uuid,
  status text,
  target_type text,
  target_id uuid,
  target_hidden boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_uid uuid;
  v_flag record;
  v_hidden boolean := false;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL OR NOT public.is_mod_or_admin() THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;

  IF p_status NOT IN ('resolved', 'dismissed') THEN
    RAISE EXCEPTION 'VALIDATION_ERROR';
  END IF;

  PERFORM public.consume_rate_limit(v_uid, 'mod_action', 60, 60);

  SELECT cf.id, cf.target_type, cf.target_id, cf.status
  INTO v_flag
  FROM public.content_flags cf
  WHERE cf.id = p_flag_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND';
  END IF;

  IF COALESCE(p_hide_target, false) THEN
    IF v_flag.target_type = 'thread' THEN
      UPDATE public.forum_threads SET is_hidden = true WHERE id = v_flag.target_id;
      v_hidden := true;
    ELSIF v_flag.target_type = 'post' THEN
      UPDATE public.forum_posts SET is_hidden = true WHERE id = v_flag.target_id;
      v_hidden := true;
    ELSIF v_flag.target_type = 'problem_report' THEN
      UPDATE public.problem_reports
      SET
        status = 'dismissed',
        resolved_by = v_uid,
        resolved_at = now(),
        resolution_note = 'Dismissed via content flag review.'
      WHERE id = v_flag.target_id;
      v_hidden := true;
    END IF;
  END IF;

  UPDATE public.content_flags
  SET
    status = p_status,
    resolved_by = v_uid,
    resolved_at = now()
  WHERE id = v_flag.id;

  RETURN QUERY SELECT v_flag.id, p_status, v_flag.target_type, v_flag.target_id, v_hidden;
END;
$$;

REVOKE ALL ON FUNCTION public.mod_resolve_content_flag(uuid, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.mod_resolve_content_flag(uuid, text, boolean) TO authenticated, service_role;

-- RPC 14: mod_upsert_song (atomic song + charts upsert, mod/admin only)
CREATE OR REPLACE FUNCTION public.mod_upsert_song(
  p_song jsonb,
  p_charts jsonb DEFAULT '[]'::jsonb
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_uid uuid;
  v_song_id uuid;
  v_game_id uuid;
  v_title text;
  v_artist text;
  v_genre text;
  v_youtube_url text;
  v_chart jsonb;
  v_chart_yt text;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL OR NOT public.is_mod_or_admin() THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;

  IF p_song IS NULL OR jsonb_typeof(p_song) <> 'object' THEN
    RAISE EXCEPTION 'VALIDATION_ERROR';
  END IF;

  IF p_charts IS NOT NULL AND jsonb_typeof(p_charts) <> 'array' THEN
    RAISE EXCEPTION 'VALIDATION_ERROR';
  END IF;

  IF COALESCE(jsonb_array_length(p_charts), 0) > 40 THEN
    RAISE EXCEPTION 'PAYLOAD_TOO_LARGE';
  END IF;

  PERFORM public.consume_rate_limit(v_uid, 'mod_action', 60, 60);

  v_game_id := NULLIF(trim(COALESCE(p_song->>'game_id', '')), '')::uuid;
  v_title := NULLIF(trim(COALESCE(p_song->>'title', '')), '');
  v_artist := NULLIF(trim(COALESCE(p_song->>'artist', '')), '');
  v_genre := NULLIF(trim(COALESCE(p_song->>'genre', '')), '');
  v_youtube_url := NULLIF(trim(COALESCE(p_song->>'youtube_url', '')), '');

  IF v_game_id IS NULL OR v_title IS NULL OR v_artist IS NULL OR v_genre IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_ERROR';
  END IF;

  IF v_youtube_url IS NOT NULL
     AND v_youtube_url !~* '^https://(www\.|m\.)?(youtube\.com|youtu\.be)/' THEN
    RAISE EXCEPTION 'VALIDATION_ERROR';
  END IF;

  IF NULLIF(trim(COALESCE(p_song->>'id', '')), '') IS NOT NULL THEN
    v_song_id := (p_song->>'id')::uuid;
    UPDATE public.songs
    SET
      game_id = v_game_id,
      external_id = NULLIF(trim(COALESCE(p_song->>'external_id', '')), ''),
      title = v_title,
      artist = v_artist,
      genre = v_genre,
      bpm_text = NULLIF(trim(COALESCE(p_song->>'bpm_text', '')), ''),
      version_added = NULLIF(trim(COALESCE(p_song->>'version_added', '')), ''),
      release_date = NULLIF(trim(COALESCE(p_song->>'release_date', '')), '')::date,
      jacket_url = NULLIF(trim(COALESCE(p_song->>'jacket_url', '')), ''),
      youtube_url = v_youtube_url,
      is_locked = COALESCE((p_song->>'is_locked')::boolean, false)
    WHERE id = v_song_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'NOT_FOUND';
    END IF;
  ELSE
    INSERT INTO public.songs (
      game_id, external_id, title, artist, genre, bpm_text,
      version_added, release_date, jacket_url, youtube_url, is_locked
    )
    VALUES (
      v_game_id,
      NULLIF(trim(COALESCE(p_song->>'external_id', '')), ''),
      v_title,
      v_artist,
      v_genre,
      NULLIF(trim(COALESCE(p_song->>'bpm_text', '')), ''),
      NULLIF(trim(COALESCE(p_song->>'version_added', '')), ''),
      NULLIF(trim(COALESCE(p_song->>'release_date', '')), '')::date,
      NULLIF(trim(COALESCE(p_song->>'jacket_url', '')), ''),
      v_youtube_url,
      COALESCE((p_song->>'is_locked')::boolean, false)
    )
    RETURNING id INTO v_song_id;
  END IF;

  IF p_charts IS NOT NULL AND jsonb_array_length(p_charts) > 0 THEN
    FOR v_chart IN SELECT * FROM jsonb_array_elements(p_charts)
    LOOP
      v_chart_yt := NULLIF(trim(COALESCE(v_chart->>'youtube_url', '')), '');
      IF v_chart_yt IS NOT NULL
         AND v_chart_yt !~* '^https://(www\.|m\.)?(youtube\.com|youtu\.be)/' THEN
        RAISE EXCEPTION 'VALIDATION_ERROR';
      END IF;

      INSERT INTO public.song_charts (
        song_id, chart_type, difficulty, level_display, level_value,
        note_designer, total_notes, youtube_url
      )
      VALUES (
        v_song_id,
        COALESCE(NULLIF(trim(COALESCE(v_chart->>'chart_type', '')), ''), 'STD'),
        trim(v_chart->>'difficulty'),
        trim(v_chart->>'level_display'),
        CASE WHEN NULLIF(trim(COALESCE(v_chart->>'level_value', '')), '') IS NOT NULL
          THEN (v_chart->>'level_value')::numeric ELSE NULL END,
        NULLIF(trim(COALESCE(v_chart->>'note_designer', '')), ''),
        CASE WHEN NULLIF(trim(COALESCE(v_chart->>'total_notes', '')), '') IS NOT NULL
          THEN (v_chart->>'total_notes')::integer ELSE NULL END,
        v_chart_yt
      )
      ON CONFLICT (song_id, chart_type, difficulty)
      DO UPDATE SET
        level_display = EXCLUDED.level_display,
        level_value = EXCLUDED.level_value,
        note_designer = EXCLUDED.note_designer,
        total_notes = EXCLUDED.total_notes,
        youtube_url = EXCLUDED.youtube_url;
    END LOOP;
  END IF;

  RETURN v_song_id;
END;
$$;

REVOKE ALL ON FUNCTION public.mod_upsert_song(jsonb, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.mod_upsert_song(jsonb, jsonb) TO authenticated, service_role;

-- RPC 15: mod_upsert_game (admin only)
CREATE OR REPLACE FUNCTION public.mod_upsert_game(
  p_slug text,
  p_name text,
  p_short_name text,
  p_publisher text,
  p_accent_color text DEFAULT NULL,
  p_is_active boolean DEFAULT true,
  p_sort_order integer DEFAULT 0
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_uid uuid;
  v_game_id uuid;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL OR NOT public.is_admin() THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;

  IF NULLIF(trim(COALESCE(p_slug, '')), '') IS NULL
     OR NULLIF(trim(COALESCE(p_name, '')), '') IS NULL
     OR NULLIF(trim(COALESCE(p_short_name, '')), '') IS NULL
     OR NULLIF(trim(COALESCE(p_publisher, '')), '') IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_ERROR';
  END IF;

  PERFORM public.consume_rate_limit(v_uid, 'mod_action', 60, 60);

  INSERT INTO public.games (slug, name, short_name, publisher, accent_color, is_active, sort_order)
  VALUES (
    lower(trim(p_slug)),
    trim(p_name),
    trim(p_short_name),
    trim(p_publisher),
    NULLIF(trim(COALESCE(p_accent_color, '')), ''),
    COALESCE(p_is_active, true),
    COALESCE(p_sort_order, 0)
  )
  ON CONFLICT (slug)
  DO UPDATE SET
    name = EXCLUDED.name,
    short_name = EXCLUDED.short_name,
    publisher = EXCLUDED.publisher,
    accent_color = EXCLUDED.accent_color,
    is_active = EXCLUDED.is_active,
    sort_order = EXCLUDED.sort_order
  RETURNING id INTO v_game_id;

  RETURN v_game_id;
END;
$$;

REVOKE ALL ON FUNCTION public.mod_upsert_game(text, text, text, text, text, boolean, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.mod_upsert_game(text, text, text, text, text, boolean, integer) TO authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 5. CAP-5: Public Mobile Compatibility & Feature Flags Table (app_config)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.app_config (
  id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  min_android_version_code integer NOT NULL DEFAULT 1 CHECK (min_android_version_code >= 1),
  recommended_android_version_code integer NOT NULL DEFAULT 1 CHECK (recommended_android_version_code >= 1),
  min_ios_build integer NOT NULL DEFAULT 1 CHECK (min_ios_build >= 1),
  recommended_ios_build integer NOT NULL DEFAULT 1 CHECK (recommended_ios_build >= 1),
  maintenance_active boolean NOT NULL DEFAULT false,
  maintenance_message text CHECK (maintenance_message IS NULL OR char_length(maintenance_message) <= 500),
  map_style_light_url text NOT NULL DEFAULT 'https://tiles.openfreemap.org/styles/liberty'
    CHECK (map_style_light_url ~* '^https://'),
  map_style_dark_url text NOT NULL DEFAULT 'https://tiles.openfreemap.org/styles/dark'
    CHECK (map_style_dark_url ~* '^https://'),
  feature_flags jsonb NOT NULL DEFAULT '{"notifications_enabled": true, "mobile_moderation_enabled": true, "video_reports_enabled": true}'::jsonb
    CHECK (jsonb_typeof(feature_flags) = 'object'),
  updated_at timestamptz NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS trg_app_config_updated_at ON public.app_config;
CREATE TRIGGER trg_app_config_updated_at
  BEFORE UPDATE ON public.app_config
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.app_config ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS app_config_select_public ON public.app_config;
CREATE POLICY app_config_select_public
  ON public.app_config FOR SELECT
  USING (true);

DROP POLICY IF EXISTS app_config_write_admin ON public.app_config;
CREATE POLICY app_config_write_admin
  ON public.app_config FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

INSERT INTO public.app_config (id)
VALUES (1)
ON CONFLICT (id) DO NOTHING;
