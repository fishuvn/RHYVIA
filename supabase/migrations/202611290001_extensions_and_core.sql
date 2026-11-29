-- =============================================================================
-- RHYVIA Migration 0001: Extensions & Core Tables
-- =============================================================================
-- Creates PostGIS, pg_trgm, and pgcrypto extensions plus core domain tables:
--   profiles, games, venues, venue_cabinets, cabinet_confirmations,
--   problem_reports, venue_change_requests, venue_revisions
-- =============================================================================

CREATE SCHEMA IF NOT EXISTS extensions;

CREATE EXTENSION IF NOT EXISTS postgis WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

SET search_path = public, extensions;

-- -----------------------------------------------------------------------------
-- Shared updated_at trigger function
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, extensions
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

-- -----------------------------------------------------------------------------
-- 1. profiles (1:1 with auth.users)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  username text UNIQUE NOT NULL
    CHECK (char_length(username) BETWEEN 3 AND 32 AND username ~ '^[a-zA-Z0-9_-]+$'),
  display_name text
    CHECK (display_name IS NULL OR char_length(display_name) <= 64),
  avatar_url text
    CHECK (
      avatar_url IS NULL
      OR (char_length(avatar_url) <= 500 AND avatar_url ~* '^https://[^\s/@]+(?:/[^\s]*)?$')
    ),
  bio text
    CHECK (bio IS NULL OR char_length(bio) <= 500),
  home_country char(2)
    CHECK (home_country IS NULL OR home_country ~ '^[A-Z]{2}$'),
  role text NOT NULL DEFAULT 'user'
    CHECK (role IN ('user', 'moderator', 'admin')),
  is_banned boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_profiles_role ON public.profiles (role);
CREATE INDEX IF NOT EXISTS idx_profiles_is_banned ON public.profiles (is_banned) WHERE is_banned = true;

DROP TRIGGER IF EXISTS trg_profiles_updated_at ON public.profiles;
CREATE TRIGGER trg_profiles_updated_at
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- Auto-create profile on auth.users signup with safe OAuth username deduplication
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_raw_name text;
  v_base text;
  v_candidate text;
  v_display_name text;
  v_avatar_url text;
  v_attempt integer := 0;
BEGIN
  v_raw_name := COALESCE(
    NULLIF(trim(NEW.raw_user_meta_data->>'preferred_username'), ''),
    NULLIF(trim(NEW.raw_user_meta_data->>'user_name'), ''),
    NULLIF(trim(NEW.raw_user_meta_data->>'full_name'), ''),
    NULLIF(trim(NEW.raw_user_meta_data->>'name'), ''),
    NULLIF(split_part(COALESCE(NEW.email, ''), '@', 1), ''),
    'player'
  );

  -- Sanitize to safe lowercase username characters
  v_base := lower(regexp_replace(v_raw_name, '[^a-zA-Z0-9_-]+', '_', 'g'));
  v_base := trim(both '_-' FROM v_base);
  v_base := left(v_base, 20);

  IF v_base IS NULL OR char_length(v_base) < 3 THEN
    v_base := 'player';
  END IF;

  v_display_name := NULLIF(left(trim(COALESCE(
    NEW.raw_user_meta_data->>'full_name',
    NEW.raw_user_meta_data->>'name',
    NEW.raw_user_meta_data->>'preferred_username',
    ''
  )), 64), '');

  v_avatar_url := NULLIF(trim(COALESCE(
    NEW.raw_user_meta_data->>'avatar_url',
    NEW.raw_user_meta_data->>'picture',
    ''
  )), '');

  IF v_avatar_url IS NOT NULL AND (
    char_length(v_avatar_url) > 500
    OR v_avatar_url !~* '^https://[^\s/@]+(?:/[^\s]*)?$'
  ) THEN
    v_avatar_url := NULL;
  END IF;

  LOOP
    v_attempt := v_attempt + 1;
    IF v_attempt = 1 THEN
      v_candidate := v_base;
    ELSE
      v_candidate := left(v_base, 24) || '_' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 6);
    END IF;

    BEGIN
      INSERT INTO public.profiles (
        id,
        username,
        display_name,
        avatar_url,
        role,
        is_banned
      )
      VALUES (
        NEW.id,
        v_candidate,
        v_display_name,
        v_avatar_url,
        'user',
        false
      )
      ON CONFLICT (id) DO NOTHING;

      EXIT;
    EXCEPTION
      WHEN unique_violation THEN
        IF v_attempt >= 12 THEN
          v_candidate := 'player_' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 12);
          INSERT INTO public.profiles (id, username, display_name, avatar_url, role, is_banned)
          VALUES (NEW.id, v_candidate, v_display_name, v_avatar_url, 'user', false)
          ON CONFLICT (id) DO NOTHING;
          EXIT;
        END IF;
    END;
  END LOOP;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_new_user();

-- -----------------------------------------------------------------------------
-- 2. games (Extensible rhythm-game catalog)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.games (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text UNIQUE NOT NULL
    CHECK (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'),
  name text NOT NULL
    CHECK (char_length(trim(name)) BETWEEN 1 AND 100),
  short_name text NOT NULL
    CHECK (char_length(trim(short_name)) BETWEEN 1 AND 32),
  publisher text NOT NULL
    CHECK (char_length(trim(publisher)) BETWEEN 1 AND 100),
  accent_color text
    CHECK (accent_color IS NULL OR accent_color ~ '^#[0-9a-fA-F]{6}$'),
  is_active boolean NOT NULL DEFAULT true,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_games_active_sort ON public.games (is_active, sort_order, name);

-- -----------------------------------------------------------------------------
-- 3. venues (PostGIS spatial arcade directory)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.venues (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text UNIQUE NOT NULL
    CHECK (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'),
  name text NOT NULL
    CHECK (char_length(trim(name)) BETWEEN 1 AND 160),
  address text NOT NULL
    CHECK (char_length(trim(address)) BETWEEN 1 AND 300),
  city text NOT NULL
    CHECK (char_length(trim(city)) BETWEEN 1 AND 100),
  region text
    CHECK (region IS NULL OR char_length(region) <= 100),
  country_code char(2) NOT NULL
    CHECK (country_code ~ '^[A-Z]{2}$'),
  location geography(Point, 4326) NOT NULL,
  lat double precision NOT NULL
    CHECK (lat BETWEEN -90 AND 90),
  lng double precision NOT NULL
    CHECK (lng BETWEEN -180 AND 180),
  hours_text text
    CHECK (hours_text IS NULL OR char_length(hours_text) <= 500),
  website_url text
    CHECK (
      website_url IS NULL
      OR (char_length(website_url) <= 500 AND website_url ~* '^https?://[^\s/@]+(?:/[^\s]*)?$')
    ),
  notes text
    CHECK (notes IS NULL OR char_length(notes) <= 2000),
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'temporarily_closed', 'permanently_closed')),
  is_verified boolean NOT NULL DEFAULT false,
  verified_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  verified_at timestamptz,
  created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_venues_location ON public.venues USING GIST (location);
CREATE INDEX IF NOT EXISTS idx_venues_location_geom ON public.venues USING GIST ((location::geometry));
CREATE INDEX IF NOT EXISTS idx_venues_status ON public.venues (status);
CREATE INDEX IF NOT EXISTS idx_venues_verified ON public.venues (is_verified) WHERE is_verified = true;
CREATE INDEX IF NOT EXISTS idx_venues_country_city ON public.venues (country_code, city);
CREATE INDEX IF NOT EXISTS idx_venues_name_trgm ON public.venues USING GIN (name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_venues_city_trgm ON public.venues USING GIN (city gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_venues_address_trgm ON public.venues USING GIN (address gin_trgm_ops);

CREATE OR REPLACE FUNCTION public.sync_venue_location()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, extensions
AS $$
BEGIN
  NEW.location := ST_SetSRID(ST_MakePoint(NEW.lng, NEW.lat), 4326)::geography;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_venues_sync_location ON public.venues;
CREATE TRIGGER trg_venues_sync_location
  BEFORE INSERT OR UPDATE ON public.venues
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_venue_location();

DROP TRIGGER IF EXISTS trg_venues_updated_at ON public.venues;
CREATE TRIGGER trg_venues_updated_at
  BEFORE UPDATE ON public.venues
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- -----------------------------------------------------------------------------
-- 4. venue_cabinets (Individual machines per venue + game)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.venue_cabinets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id uuid NOT NULL REFERENCES public.venues(id) ON DELETE CASCADE,
  game_id uuid NOT NULL REFERENCES public.games(id) ON DELETE RESTRICT,
  label text NOT NULL
    CHECK (char_length(trim(label)) BETWEEN 1 AND 80),
  version_edition text
    CHECK (version_edition IS NULL OR char_length(version_edition) <= 80),
  payment_type text NOT NULL DEFAULT 'card'
    CHECK (payment_type IN ('coins', 'card', 'cashless', 'both')),
  price_amount numeric(10, 2)
    CHECK (price_amount IS NULL OR price_amount >= 0),
  price_currency text
    CHECK (price_currency IS NULL OR char_length(price_currency) <= 16),
  condition text NOT NULL DEFAULT 'working'
    CHECK (condition IN ('working', 'minor_issue', 'out_of_order', 'unknown')),
  condition_note text
    CHECK (condition_note IS NULL OR char_length(condition_note) <= 500),
  last_confirmed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_venue_cabinets_venue_id ON public.venue_cabinets (venue_id);
CREATE INDEX IF NOT EXISTS idx_venue_cabinets_game_id ON public.venue_cabinets (game_id);
CREATE INDEX IF NOT EXISTS idx_venue_cabinets_venue_game ON public.venue_cabinets (venue_id, game_id);

DROP TRIGGER IF EXISTS trg_venue_cabinets_updated_at ON public.venue_cabinets;
CREATE TRIGGER trg_venue_cabinets_updated_at
  BEFORE UPDATE ON public.venue_cabinets
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- -----------------------------------------------------------------------------
-- 4b. cabinet_confirmations (Per-user cooldown table for confirm_cabinet_working)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.cabinet_confirmations (
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  cabinet_id uuid NOT NULL REFERENCES public.venue_cabinets(id) ON DELETE CASCADE,
  last_confirmed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, cabinet_id)
);

CREATE INDEX IF NOT EXISTS idx_cabinet_confirmations_cabinet ON public.cabinet_confirmations (cabinet_id);

-- -----------------------------------------------------------------------------
-- 5. problem_reports (Instant advisory reports for logged-in, non-banned users)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.problem_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id uuid NOT NULL REFERENCES public.venues(id) ON DELETE CASCADE,
  cabinet_id uuid REFERENCES public.venue_cabinets(id) ON DELETE SET NULL,
  reporter_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  category text NOT NULL
    CHECK (category IN ('hardware_issue', 'network_offline', 'payment_issue', 'venue_closed', 'wrong_location', 'other')),
  severity text NOT NULL DEFAULT 'medium'
    CHECK (severity IN ('low', 'medium', 'high')),
  title text NOT NULL
    CHECK (char_length(trim(title)) BETWEEN 3 AND 160),
  description text NOT NULL
    CHECK (char_length(trim(description)) BETWEEN 5 AND 2000),
  status text NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'acknowledged', 'resolved', 'dismissed')),
  resolved_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  resolved_at timestamptz,
  resolution_note text
    CHECK (resolution_note IS NULL OR char_length(resolution_note) <= 1000),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_problem_reports_venue_status ON public.problem_reports (venue_id, status);
CREATE INDEX IF NOT EXISTS idx_problem_reports_open_high
  ON public.problem_reports (cabinet_id)
  WHERE status = 'open' AND severity = 'high' AND cabinet_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_problem_reports_reporter ON public.problem_reports (reporter_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_problem_reports_created ON public.problem_reports (created_at DESC);

CREATE OR REPLACE FUNCTION public.validate_problem_report_cabinet()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, extensions
AS $$
BEGIN
  IF NEW.cabinet_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1
      FROM public.venue_cabinets vc
      WHERE vc.id = NEW.cabinet_id
        AND vc.venue_id = NEW.venue_id
    ) THEN
      RAISE EXCEPTION 'CABINET_VENUE_MISMATCH';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_problem_reports_validate_cabinet ON public.problem_reports;
CREATE TRIGGER trg_problem_reports_validate_cabinet
  BEFORE INSERT OR UPDATE OF venue_id, cabinet_id ON public.problem_reports
  FOR EACH ROW
  EXECUTE FUNCTION public.validate_problem_report_cabinet();

-- -----------------------------------------------------------------------------
-- 6. venue_change_requests (Moderated creation & edit queue)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.venue_change_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_type text NOT NULL
    CHECK (request_type IN ('create_venue', 'update_venue', 'cabinet_change')),
  venue_id uuid REFERENCES public.venues(id) ON DELETE CASCADE,
  base_revision_id uuid,
  submitted_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  payload jsonb NOT NULL
    CHECK (pg_column_size(payload) <= 65536),
  reason text NOT NULL
    CHECK (char_length(trim(reason)) BETWEEN 3 AND 1000),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected')),
  reviewed_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  reviewed_at timestamptz,
  review_note text
    CHECK (review_note IS NULL OR char_length(review_note) <= 1000),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_venue_change_request_target CHECK (
    (request_type = 'create_venue' AND venue_id IS NULL)
    OR (request_type IN ('update_venue', 'cabinet_change') AND venue_id IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_venue_change_requests_status_created
  ON public.venue_change_requests (status, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_venue_change_requests_venue
  ON public.venue_change_requests (venue_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_venue_change_requests_submitter
  ON public.venue_change_requests (submitted_by, created_at DESC);

-- -----------------------------------------------------------------------------
-- 7. venue_revisions (Immutable public audit history)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.venue_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id uuid NOT NULL REFERENCES public.venues(id) ON DELETE CASCADE,
  change_request_id uuid REFERENCES public.venue_change_requests(id) ON DELETE SET NULL,
  submitted_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  approved_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  action text NOT NULL
    CHECK (action IN ('created', 'updated', 'cabinets_updated', 'reverted')),
  previous_snapshot jsonb,
  new_snapshot jsonb NOT NULL,
  summary text NOT NULL
    CHECK (char_length(trim(summary)) BETWEEN 1 AND 1000),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_venue_revisions_venue_created
  ON public.venue_revisions (venue_id, created_at DESC, id DESC);

-- Wire circular FK from venue_change_requests.base_revision_id -> venue_revisions(id)
ALTER TABLE public.venue_change_requests
  DROP CONSTRAINT IF EXISTS fk_venue_change_requests_base_revision;
ALTER TABLE public.venue_change_requests
  ADD CONSTRAINT fk_venue_change_requests_base_revision
  FOREIGN KEY (base_revision_id) REFERENCES public.venue_revisions(id) ON DELETE SET NULL;

-- Defense-in-depth: block any UPDATE to venue_revisions even from privileged contexts
CREATE OR REPLACE FUNCTION public.prevent_venue_revisions_update()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, extensions
AS $$
BEGIN
  RAISE EXCEPTION 'VENUE_REVISIONS_IMMUTABLE';
END;
$$;

DROP TRIGGER IF EXISTS trg_venue_revisions_immutable ON public.venue_revisions;
CREATE TRIGGER trg_venue_revisions_immutable
  BEFORE UPDATE ON public.venue_revisions
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_venue_revisions_update();
