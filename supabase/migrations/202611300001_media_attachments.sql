-- =============================================================================
-- RHYVIA Migration 0004: Venue Machine/Atmosphere Photos & Report Media Evidence
-- =============================================================================

-- 1. Storage buckets (public read, strict size & MIME restrictions)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'venue-media',
  'venue-media',
  true,
  8388608, -- 8 MB
  ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/avif']
)
ON CONFLICT (id) DO UPDATE
SET
  public = EXCLUDED.public,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'report-media',
  'report-media',
  true,
  26214400, -- 25 MB (supports short gameplay/hardware problem videos)
  ARRAY[
    'image/jpeg',
    'image/png',
    'image/webp',
    'image/avif',
    'video/mp4',
    'video/webm',
    'video/quicktime'
  ]
)
ON CONFLICT (id) DO UPDATE
SET
  public = EXCLUDED.public,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

-- Storage RLS policies: public read, authenticated non-banned upload to own uid folder only
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = 'rhyvia_media_public_read'
  ) THEN
    CREATE POLICY rhyvia_media_public_read
      ON storage.objects
      FOR SELECT
      USING (bucket_id IN ('venue-media', 'report-media'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = 'rhyvia_media_auth_upload_own_folder'
  ) THEN
    CREATE POLICY rhyvia_media_auth_upload_own_folder
      ON storage.objects
      FOR INSERT
      TO authenticated
      WITH CHECK (
        bucket_id IN ('venue-media', 'report-media')
        AND public.is_not_banned()
        AND (storage.foldername(name))[1] = auth.uid()::text
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = 'rhyvia_media_delete_own_or_mod'
  ) THEN
    CREATE POLICY rhyvia_media_delete_own_or_mod
      ON storage.objects
      FOR DELETE
      TO authenticated
      USING (
        bucket_id IN ('venue-media', 'report-media')
        AND (
          ((storage.foldername(name))[1] = auth.uid()::text AND public.is_not_banned())
          OR public.is_mod_or_admin()
        )
      );
  END IF;
END
$$;

-- 2. Venue Photos table (real machine photos & arcade atmosphere/environment)
CREATE TABLE IF NOT EXISTS public.venue_photos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id uuid NOT NULL REFERENCES public.venues(id) ON DELETE CASCADE,
  cabinet_id uuid REFERENCES public.venue_cabinets(id) ON DELETE SET NULL,
  uploaded_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  media_url text NOT NULL
    CHECK (
      char_length(media_url) <= 500
      AND media_url ~* '^https://[^\s/@]+(/[^\s]*)?$'
    ),
  caption text CHECK (caption IS NULL OR char_length(caption) <= 240),
  photo_type text NOT NULL DEFAULT 'atmosphere'
    CHECK (photo_type IN ('cabinet', 'atmosphere', 'entrance', 'other')),
  is_cover boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_venue_photos_venue_created
  ON public.venue_photos (venue_id, is_cover DESC, created_at DESC);

-- Ensure cabinet_id belongs to venue_id when specified
CREATE OR REPLACE FUNCTION public.validate_venue_photo_cabinet()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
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
  NEW.created_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_venue_photos_validate ON public.venue_photos;
CREATE TRIGGER trg_venue_photos_validate
  BEFORE INSERT OR UPDATE ON public.venue_photos
  FOR EACH ROW
  EXECUTE FUNCTION public.validate_venue_photo_cabinet();

ALTER TABLE public.venue_photos ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS venue_photos_select_public ON public.venue_photos;
CREATE POLICY venue_photos_select_public
  ON public.venue_photos
  FOR SELECT
  USING (true);

DROP POLICY IF EXISTS venue_photos_insert_auth ON public.venue_photos;
CREATE POLICY venue_photos_insert_auth
  ON public.venue_photos
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.is_not_banned()
    AND uploaded_by = auth.uid()
    AND (is_cover = false OR public.is_mod_or_admin())
  );

DROP POLICY IF EXISTS venue_photos_update_mod ON public.venue_photos;
CREATE POLICY venue_photos_update_mod
  ON public.venue_photos
  FOR UPDATE
  TO authenticated
  USING (public.is_mod_or_admin())
  WITH CHECK (public.is_mod_or_admin());

DROP POLICY IF EXISTS venue_photos_delete_own_or_mod ON public.venue_photos;
CREATE POLICY venue_photos_delete_own_or_mod
  ON public.venue_photos
  FOR DELETE
  TO authenticated
  USING (
    (uploaded_by = auth.uid() AND public.is_not_banned())
    OR public.is_mod_or_admin()
  );

-- 3. Optional Image / Video attachment columns on problem_reports
ALTER TABLE public.problem_reports
  ADD COLUMN IF NOT EXISTS media_url text,
  ADD COLUMN IF NOT EXISTS media_type text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'problem_reports_media_url_check'
  ) THEN
    ALTER TABLE public.problem_reports
      ADD CONSTRAINT problem_reports_media_url_check
      CHECK (
        media_url IS NULL
        OR (
          char_length(media_url) <= 500
          AND media_url ~* '^https://[^\s/@]+(/[^\s]*)?$'
        )
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'problem_reports_media_type_check'
  ) THEN
    ALTER TABLE public.problem_reports
      ADD CONSTRAINT problem_reports_media_type_check
      CHECK (media_type IS NULL OR media_type IN ('image', 'video'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'problem_reports_media_pair_check'
  ) THEN
    ALTER TABLE public.problem_reports
      ADD CONSTRAINT problem_reports_media_pair_check
      CHECK (
        (media_url IS NULL AND media_type IS NULL)
        OR (media_url IS NOT NULL AND media_type IS NOT NULL)
      );
  END IF;
END
$$;

-- Protect problem_reports.media_url / media_type from post-insert mutation by non-moderators
CREATE OR REPLACE FUNCTION public.guard_problem_report_media_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
BEGIN
  IF NOT public.is_mod_or_admin() THEN
    IF NEW.media_url IS DISTINCT FROM OLD.media_url
       OR NEW.media_type IS DISTINCT FROM OLD.media_type THEN
      RAISE EXCEPTION 'IMMUTABLE_REPORT_FIELDS';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_problem_reports_guard_media ON public.problem_reports;
CREATE TRIGGER trg_problem_reports_guard_media
  BEFORE UPDATE ON public.problem_reports
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_problem_report_media_update();

-- 4. Automatically attach initial proposed photos when a create_venue change request is approved
CREATE OR REPLACE FUNCTION public.sync_approved_venue_photos()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_req public.venue_change_requests%ROWTYPE;
  v_photo jsonb;
  v_url text;
  v_caption text;
  v_type text;
  v_idx integer := 0;
BEGIN
  IF NEW.action <> 'created' OR NEW.change_request_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT * INTO v_req
  FROM public.venue_change_requests
  WHERE id = NEW.change_request_id;

  IF NOT FOUND OR v_req.payload IS NULL OR jsonb_typeof(v_req.payload->'photos') <> 'array' THEN
    RETURN NEW;
  END IF;

  FOR v_photo IN
    SELECT value
    FROM jsonb_array_elements(v_req.payload->'photos')
    LIMIT 8
  LOOP
    v_url := COALESCE(v_photo->>'media_url', v_photo->>'mediaUrl');
    v_caption := NULLIF(btrim(COALESCE(v_photo->>'caption', '')), '');
    v_type := COALESCE(v_photo->>'photo_type', v_photo->>'photoType', 'atmosphere');

    IF v_url IS NOT NULL
       AND char_length(v_url) <= 500
       AND v_url ~* '^https://[^\s/@]+(/[^\s]*)?$'
       AND v_type IN ('cabinet', 'atmosphere', 'entrance', 'other') THEN
      INSERT INTO public.venue_photos (
        venue_id,
        uploaded_by,
        media_url,
        caption,
        photo_type,
        is_cover
      )
      VALUES (
        NEW.venue_id,
        v_req.submitted_by,
        v_url,
        left(v_caption, 240),
        v_type,
        (v_idx = 0)
      );
      v_idx := v_idx + 1;
    END IF;
  END LOOP;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_venue_revisions_attach_photos ON public.venue_revisions;
CREATE TRIGGER trg_venue_revisions_attach_photos
  AFTER INSERT ON public.venue_revisions
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_approved_venue_photos();
