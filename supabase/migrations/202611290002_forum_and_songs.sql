-- =============================================================================
-- RHYVIA Migration 0002: Integrated Forum & Song/Chart Database Tables
-- =============================================================================
-- Creates forum tables (forum_categories, forum_threads, forum_posts,
-- forum_votes, content_flags) and song database tables (songs, song_charts).
-- =============================================================================

SET search_path = public, extensions;

-- -----------------------------------------------------------------------------
-- 8. forum_categories
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.forum_categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text UNIQUE NOT NULL
    CHECK (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'),
  name text NOT NULL
    CHECK (char_length(trim(name)) BETWEEN 1 AND 80),
  description text NOT NULL DEFAULT ''
    CHECK (char_length(description) <= 400),
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_forum_categories_sort ON public.forum_categories (sort_order, name);

-- -----------------------------------------------------------------------------
-- 9. forum_threads
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.forum_threads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category_id uuid NOT NULL REFERENCES public.forum_categories(id) ON DELETE RESTRICT,
  venue_id uuid REFERENCES public.venues(id) ON DELETE SET NULL,
  game_id uuid REFERENCES public.games(id) ON DELETE SET NULL,
  author_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  title text NOT NULL
    CHECK (char_length(trim(title)) BETWEEN 3 AND 180),
  body text NOT NULL
    CHECK (char_length(trim(body)) BETWEEN 5 AND 10000),
  is_pinned boolean NOT NULL DEFAULT false,
  is_locked boolean NOT NULL DEFAULT false,
  is_hidden boolean NOT NULL DEFAULT false,
  reply_count integer NOT NULL DEFAULT 0
    CHECK (reply_count >= 0),
  last_activity_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_forum_threads_category_activity
  ON public.forum_threads (category_id, is_pinned DESC, last_activity_at DESC);
CREATE INDEX IF NOT EXISTS idx_forum_threads_venue_activity
  ON public.forum_threads (venue_id, last_activity_at DESC)
  WHERE venue_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_forum_threads_game_activity
  ON public.forum_threads (game_id, last_activity_at DESC)
  WHERE game_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_forum_threads_author ON public.forum_threads (author_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_forum_threads_activity ON public.forum_threads (is_pinned DESC, last_activity_at DESC);
CREATE INDEX IF NOT EXISTS idx_forum_threads_title_trgm ON public.forum_threads USING GIN (title gin_trgm_ops);

DROP TRIGGER IF EXISTS trg_forum_threads_updated_at ON public.forum_threads;
CREATE TRIGGER trg_forum_threads_updated_at
  BEFORE UPDATE OF category_id, venue_id, game_id, title, body ON public.forum_threads
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- -----------------------------------------------------------------------------
-- 10. forum_posts (Threaded replies)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.forum_posts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  thread_id uuid NOT NULL REFERENCES public.forum_threads(id) ON DELETE CASCADE,
  parent_id uuid REFERENCES public.forum_posts(id) ON DELETE SET NULL,
  author_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  body text NOT NULL
    CHECK (char_length(trim(body)) BETWEEN 1 AND 6000),
  is_hidden boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_forum_posts_thread_created ON public.forum_posts (thread_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_forum_posts_parent ON public.forum_posts (parent_id) WHERE parent_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_forum_posts_author ON public.forum_posts (author_id, created_at DESC);

DROP TRIGGER IF EXISTS trg_forum_posts_updated_at ON public.forum_posts;
CREATE TRIGGER trg_forum_posts_updated_at
  BEFORE UPDATE ON public.forum_posts
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- Prevent cross-thread or self parent_id links
CREATE OR REPLACE FUNCTION public.validate_forum_post_parent()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, extensions
AS $$
BEGIN
  IF NEW.parent_id IS NOT NULL THEN
    IF NEW.parent_id = NEW.id THEN
      RAISE EXCEPTION 'INVALID_PARENT_POST';
    END IF;
    IF NOT EXISTS (
      SELECT 1
      FROM public.forum_posts p
      WHERE p.id = NEW.parent_id
        AND p.thread_id = NEW.thread_id
    ) THEN
      RAISE EXCEPTION 'PARENT_THREAD_MISMATCH';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_forum_posts_validate_parent ON public.forum_posts;
CREATE TRIGGER trg_forum_posts_validate_parent
  BEFORE INSERT OR UPDATE OF thread_id, parent_id ON public.forum_posts
  FOR EACH ROW
  EXECUTE FUNCTION public.validate_forum_post_parent();

-- Keep forum_threads.reply_count and last_activity_at strictly in sync
CREATE OR REPLACE FUNCTION public.sync_thread_reply_stats()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_thread_id uuid;
  v_reply_count integer;
  v_last_post_at timestamptz;
BEGIN
  v_thread_id := COALESCE(NEW.thread_id, OLD.thread_id);

  SELECT
    count(*)::integer,
    max(created_at)
  INTO v_reply_count, v_last_post_at
  FROM public.forum_posts
  WHERE thread_id = v_thread_id
    AND NOT is_hidden;

  UPDATE public.forum_threads
  SET
    reply_count = COALESCE(v_reply_count, 0),
    last_activity_at = GREATEST(created_at, COALESCE(v_last_post_at, created_at))
  WHERE id = v_thread_id;

  RETURN COALESCE(NEW, OLD);
END;
$$;

DROP TRIGGER IF EXISTS trg_forum_posts_sync_thread_stats ON public.forum_posts;
CREATE TRIGGER trg_forum_posts_sync_thread_stats
  AFTER INSERT OR DELETE OR UPDATE OF is_hidden ON public.forum_posts
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_thread_reply_stats();

-- -----------------------------------------------------------------------------
-- 11. forum_votes
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.forum_votes (
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  target_type text NOT NULL
    CHECK (target_type IN ('thread', 'post')),
  target_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, target_type, target_id)
);

CREATE INDEX IF NOT EXISTS idx_forum_votes_target ON public.forum_votes (target_type, target_id);

-- -----------------------------------------------------------------------------
-- 12. content_flags
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.content_flags (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  target_type text NOT NULL
    CHECK (target_type IN ('thread', 'post', 'problem_report')),
  target_id uuid NOT NULL,
  reason text NOT NULL
    CHECK (char_length(trim(reason)) BETWEEN 3 AND 500),
  status text NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'resolved', 'dismissed')),
  resolved_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_content_flags_status_created
  ON public.content_flags (status, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_content_flags_unique_open
  ON public.content_flags (reporter_id, target_type, target_id)
  WHERE status = 'open';

-- -----------------------------------------------------------------------------
-- 13. songs (Per-game rhythm-game song catalog)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.songs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  game_id uuid NOT NULL REFERENCES public.games(id) ON DELETE CASCADE,
  external_id text,
  title text NOT NULL
    CHECK (char_length(trim(title)) BETWEEN 1 AND 250),
  artist text NOT NULL
    CHECK (char_length(trim(artist)) BETWEEN 1 AND 250),
  genre text NOT NULL
    CHECK (char_length(trim(genre)) BETWEEN 1 AND 100),
  bpm_text text
    CHECK (bpm_text IS NULL OR char_length(bpm_text) <= 40),
  version_added text
    CHECK (version_added IS NULL OR char_length(version_added) <= 100),
  release_date date,
  jacket_url text
    CHECK (
      jacket_url IS NULL
      OR (char_length(jacket_url) <= 500 AND jacket_url ~* '^https://[^\s/@]+(?:/[^\s]*)?$')
    ),
  youtube_url text
    CHECK (
      youtube_url IS NULL
      OR (
        char_length(youtube_url) <= 500
        AND youtube_url !~ '\s'
        AND youtube_url ~* '^https://(www\.youtube\.com/|youtube\.com/|m\.youtube\.com/|youtu\.be/)'
      )
    ),
  is_locked boolean NOT NULL DEFAULT false,
  is_deleted boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_songs_game_external_id
  ON public.songs (game_id, external_id)
  WHERE external_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_songs_title_trgm ON public.songs USING GIN (title gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_songs_artist_trgm ON public.songs USING GIN (artist gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_songs_game_genre ON public.songs (game_id, genre);
CREATE INDEX IF NOT EXISTS idx_songs_game_release_date ON public.songs (game_id, release_date DESC NULLS LAST);
CREATE INDEX IF NOT EXISTS idx_songs_game_version ON public.songs (game_id, version_added);

DROP TRIGGER IF EXISTS trg_songs_updated_at ON public.songs;
CREATE TRIGGER trg_songs_updated_at
  BEFORE UPDATE ON public.songs
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- -----------------------------------------------------------------------------
-- 14. song_charts (Per-song difficulty charts)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.song_charts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  song_id uuid NOT NULL REFERENCES public.songs(id) ON DELETE CASCADE,
  chart_type text NOT NULL DEFAULT 'STD'
    CHECK (char_length(trim(chart_type)) BETWEEN 1 AND 24),
  difficulty text NOT NULL
    CHECK (char_length(trim(difficulty)) BETWEEN 1 AND 32),
  level_display text NOT NULL
    CHECK (char_length(trim(level_display)) BETWEEN 1 AND 16),
  level_value numeric(4, 1)
    CHECK (level_value IS NULL OR (level_value >= 0 AND level_value <= 99.9)),
  note_designer text
    CHECK (note_designer IS NULL OR char_length(note_designer) <= 120),
  total_notes integer
    CHECK (total_notes IS NULL OR total_notes >= 0),
  youtube_url text
    CHECK (
      youtube_url IS NULL
      OR (
        char_length(youtube_url) <= 500
        AND youtube_url !~ '\s'
        AND youtube_url ~* '^https://(www\.youtube\.com/|youtube\.com/|m\.youtube\.com/|youtu\.be/)'
      )
    ),
  UNIQUE (song_id, chart_type, difficulty)
);

CREATE INDEX IF NOT EXISTS idx_song_charts_song_id ON public.song_charts (song_id);
CREATE INDEX IF NOT EXISTS idx_song_charts_level_value ON public.song_charts (level_value);
CREATE INDEX IF NOT EXISTS idx_song_charts_difficulty ON public.song_charts (difficulty);
