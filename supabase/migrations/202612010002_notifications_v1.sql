-- =============================================================================
-- RHYVIA M0 Migration 2: Shared v1.0 MVP Notifications & Push Pipeline (CAP-6)
-- =============================================================================
-- Defines notifications, notification_preferences, device_push_tokens,
-- server-only notification_deliveries, client RPCs (register_push_token,
-- mark_all_notifications_read), server worker RPCs (claim_notification_deliveries,
-- complete_notification_delivery), and domain triggers for the 6 allowlisted
-- v1.0 MVP events:
--   forum_reply | forum_mention | venue_request_approved |
--   venue_request_rejected | problem_report_updated | account_security
--
-- Delivery guarantee: AT-LEAST-ONCE (FOR UPDATE SKIP LOCKED + lease expiry).
-- STAGING FIRST: Validate on Supabase Staging before any production apply.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Tables & Strict RLS
-- -----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  actor_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  type text NOT NULL CHECK (
    type IN (
      'forum_reply',
      'forum_mention',
      'venue_request_approved',
      'venue_request_rejected',
      'problem_report_updated',
      'account_security'
    )
  ),
  title text NOT NULL CHECK (char_length(trim(title)) BETWEEN 1 AND 120),
  body text NOT NULL CHECK (char_length(trim(body)) BETWEEN 1 AND 240),
  deep_link_path text NOT NULL CHECK (
    char_length(deep_link_path) BETWEEN 1 AND 256
    AND deep_link_path ~ '^/[a-zA-Z0-9/_?=&%-]+$'
    AND deep_link_path !~ '\.\.'
  ),
  entity_type text CHECK (
    entity_type IS NULL OR entity_type IN ('thread', 'post', 'venue', 'change_request', 'problem_report', 'account')
  ),
  entity_id uuid,
  dedupe_key text CHECK (dedupe_key IS NULL OR char_length(dedupe_key) <= 180),
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_notifications_recipient_created
  ON public.notifications (recipient_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_recipient_unread
  ON public.notifications (recipient_id)
  WHERE read_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_notifications_dedupe
  ON public.notifications (recipient_id, dedupe_key)
  WHERE dedupe_key IS NOT NULL;

ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;

-- Guard notifications UPDATE so authenticated users can only mark read_at on their own rows
CREATE OR REPLACE FUNCTION public.guard_notification_update()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, extensions, pg_temp
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id THEN
    RAISE EXCEPTION 'IMMUTABLE_PRIMARY_KEY';
  END IF;

  IF NEW.recipient_id IS DISTINCT FROM OLD.recipient_id
     OR NEW.actor_id IS DISTINCT FROM OLD.actor_id
     OR NEW.type IS DISTINCT FROM OLD.type
     OR NEW.title IS DISTINCT FROM OLD.title
     OR NEW.body IS DISTINCT FROM OLD.body
     OR NEW.deep_link_path IS DISTINCT FROM OLD.deep_link_path
     OR NEW.entity_type IS DISTINCT FROM OLD.entity_type
     OR NEW.entity_id IS DISTINCT FROM OLD.entity_id
     OR NEW.dedupe_key IS DISTINCT FROM OLD.dedupe_key
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'IMMUTABLE_NOTIFICATION_FIELDS';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_notifications_guard_update ON public.notifications;
CREATE TRIGGER trg_notifications_guard_update
  BEFORE UPDATE ON public.notifications
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_notification_update();

DROP POLICY IF EXISTS notifications_select_own ON public.notifications;
CREATE POLICY notifications_select_own
  ON public.notifications FOR SELECT
  TO authenticated
  USING (recipient_id = auth.uid());

DROP POLICY IF EXISTS notifications_update_own_read ON public.notifications;
CREATE POLICY notifications_update_own_read
  ON public.notifications FOR UPDATE
  TO authenticated
  USING (recipient_id = auth.uid())
  WITH CHECK (recipient_id = auth.uid());

-- Per-user notification preferences
CREATE TABLE IF NOT EXISTS public.notification_preferences (
  user_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  push_enabled boolean NOT NULL DEFAULT true,
  forum_replies boolean NOT NULL DEFAULT true,
  forum_mentions boolean NOT NULL DEFAULT true,
  venue_updates boolean NOT NULL DEFAULT true,
  report_updates boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS trg_notification_preferences_updated_at ON public.notification_preferences;
CREATE TRIGGER trg_notification_preferences_updated_at
  BEFORE UPDATE ON public.notification_preferences
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.notification_preferences ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS notification_preferences_select_own ON public.notification_preferences;
CREATE POLICY notification_preferences_select_own
  ON public.notification_preferences FOR SELECT
  TO authenticated
  USING (user_id = auth.uid());

DROP POLICY IF EXISTS notification_preferences_insert_own ON public.notification_preferences;
CREATE POLICY notification_preferences_insert_own
  ON public.notification_preferences FOR INSERT
  TO authenticated
  WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS notification_preferences_update_own ON public.notification_preferences;
CREATE POLICY notification_preferences_update_own
  ON public.notification_preferences FOR UPDATE
  TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

-- Device push tokens (FCM / APNs)
CREATE TABLE IF NOT EXISTS public.device_push_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  platform text NOT NULL CHECK (platform IN ('android', 'ios')),
  provider text NOT NULL CHECK (provider IN ('fcm', 'apns')),
  environment text NOT NULL CHECK (environment IN ('sandbox', 'production')),
  token text NOT NULL CHECK (char_length(token) BETWEEN 32 AND 4096),
  device_id_hash text NOT NULL CHECK (char_length(device_id_hash) BETWEEN 16 AND 128),
  app_version text NOT NULL CHECK (char_length(app_version) BETWEEN 1 AND 32),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, token)
);

CREATE INDEX IF NOT EXISTS idx_device_push_tokens_user
  ON public.device_push_tokens (user_id, last_seen_at DESC);

ALTER TABLE public.device_push_tokens ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS device_push_tokens_select_own ON public.device_push_tokens;
CREATE POLICY device_push_tokens_select_own
  ON public.device_push_tokens FOR SELECT
  TO authenticated
  USING (user_id = auth.uid());

DROP POLICY IF EXISTS device_push_tokens_delete_own ON public.device_push_tokens;
CREATE POLICY device_push_tokens_delete_own
  ON public.device_push_tokens FOR DELETE
  TO authenticated
  USING (user_id = auth.uid());

-- Server-only push delivery queue (zero client policies -> default deny for anon/authenticated)
CREATE TABLE IF NOT EXISTS public.notification_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  notification_id uuid NOT NULL REFERENCES public.notifications(id) ON DELETE CASCADE,
  token_id uuid REFERENCES public.device_push_tokens(id) ON DELETE SET NULL,
  provider text NOT NULL CHECK (provider IN ('fcm', 'apns')),
  status text NOT NULL DEFAULT 'pending' CHECK (
    status IN ('pending', 'processing', 'sent', 'failed_retryable', 'failed_permanent', 'suppressed')
  ),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  claimed_at timestamptz,
  lease_expires_at timestamptz,
  next_retry_at timestamptz,
  provider_error_code text CHECK (provider_error_code IS NULL OR char_length(provider_error_code) <= 120),
  sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (notification_id, token_id)
);

CREATE INDEX IF NOT EXISTS idx_notification_deliveries_queue
  ON public.notification_deliveries (status, next_retry_at, created_at)
  WHERE status IN ('pending', 'failed_retryable', 'processing');

ALTER TABLE public.notification_deliveries ENABLE ROW LEVEL SECURITY;

-- -----------------------------------------------------------------------------
-- 2. Client-Facing Notification RPCs
-- -----------------------------------------------------------------------------

-- RPC 16: register_push_token (enforces max 10 tokens/user + atomic device transfer on account switch)
CREATE OR REPLACE FUNCTION public.register_push_token(
  p_platform text,
  p_provider text,
  p_environment text,
  p_token text,
  p_device_id_hash text,
  p_app_version text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_uid uuid;
  v_id uuid;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL OR NOT public.is_not_banned() THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;

  IF (p_platform = 'android' AND p_provider <> 'fcm')
     OR (p_platform = 'ios' AND p_provider <> 'apns')
     OR p_environment NOT IN ('sandbox', 'production') THEN
    RAISE EXCEPTION 'VALIDATION_ERROR';
  END IF;

  INSERT INTO public.device_push_tokens (
    user_id, platform, provider, environment, token, device_id_hash, app_version, last_seen_at
  )
  VALUES (
    v_uid, p_platform, p_provider, p_environment, trim(p_token),
    trim(p_device_id_hash), trim(p_app_version), now()
  )
  ON CONFLICT (provider, token)
  DO UPDATE SET
    user_id = v_uid,
    platform = EXCLUDED.platform,
    environment = EXCLUDED.environment,
    device_id_hash = EXCLUDED.device_id_hash,
    app_version = EXCLUDED.app_version,
    last_seen_at = now()
  RETURNING id INTO v_id;

  -- Enforce max 10 active tokens per user (evict oldest by last_seen_at)
  DELETE FROM public.device_push_tokens
  WHERE id IN (
    SELECT id
    FROM public.device_push_tokens
    WHERE user_id = v_uid
    ORDER BY last_seen_at DESC
    OFFSET 10
  );

  RETURN v_id;
END;
$$;

REVOKE ALL ON FUNCTION public.register_push_token(text, text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.register_push_token(text, text, text, text, text, text) TO authenticated, service_role;

-- RPC 17: mark_all_notifications_read
CREATE OR REPLACE FUNCTION public.mark_all_notifications_read()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_uid uuid;
  v_updated integer := 0;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED';
  END IF;

  UPDATE public.notifications
  SET read_at = now()
  WHERE recipient_id = v_uid
    AND read_at IS NULL;

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.mark_all_notifications_read() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.mark_all_notifications_read() TO authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 3. Internal Enqueue & Concurrency-Safe Dispatch Worker RPCs (service_role only)
-- -----------------------------------------------------------------------------

-- Enqueue notification idempotently (dedupe_key + preference check + 15/hr push cap)
CREATE OR REPLACE FUNCTION public.enqueue_notification(
  p_recipient_id uuid,
  p_actor_id uuid,
  p_type text,
  p_title text,
  p_body text,
  p_deep_link_path text,
  p_entity_type text DEFAULT NULL,
  p_entity_id uuid DEFAULT NULL,
  p_dedupe_key text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_is_banned boolean;
  v_prefs record;
  v_push_allowed boolean := true;
  v_recent_pushes integer := 0;
  v_notification_id uuid;
  v_delivery_status text := 'pending';
BEGIN
  IF p_recipient_id IS NULL THEN
    RETURN NULL;
  END IF;

  -- Never notify actor about their own non-security action
  IF p_actor_id IS NOT NULL AND p_actor_id = p_recipient_id AND p_type <> 'account_security' THEN
    RETURN NULL;
  END IF;

  SELECT is_banned INTO v_is_banned
  FROM public.profiles
  WHERE id = p_recipient_id;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  -- Banned users receive no community pushes (mandatory account_security still recorded in-app)
  IF v_is_banned AND p_type <> 'account_security' THEN
    RETURN NULL;
  END IF;

  SELECT push_enabled, forum_replies, forum_mentions, venue_updates, report_updates
  INTO v_prefs
  FROM public.notification_preferences
  WHERE user_id = p_recipient_id;

  IF FOUND AND p_type <> 'account_security' THEN
    v_push_allowed := COALESCE(v_prefs.push_enabled, true) AND CASE p_type
      WHEN 'forum_reply' THEN COALESCE(v_prefs.forum_replies, true)
      WHEN 'forum_mention' THEN COALESCE(v_prefs.forum_mentions, true)
      WHEN 'venue_request_approved' THEN COALESCE(v_prefs.venue_updates, true)
      WHEN 'venue_request_rejected' THEN COALESCE(v_prefs.venue_updates, true)
      WHEN 'problem_report_updated' THEN COALESCE(v_prefs.report_updates, true)
      ELSE false
    END;
  END IF;

  -- Insert in-app notification idempotently via (recipient_id, dedupe_key)
  INSERT INTO public.notifications (
    recipient_id, actor_id, type, title, body, deep_link_path,
    entity_type, entity_id, dedupe_key
  )
  VALUES (
    p_recipient_id,
    p_actor_id,
    p_type,
    left(trim(p_title), 120),
    left(trim(p_body), 240),
    p_deep_link_path,
    p_entity_type,
    p_entity_id,
    p_dedupe_key
  )
  ON CONFLICT (recipient_id, dedupe_key) WHERE dedupe_key IS NOT NULL
  DO NOTHING
  RETURNING id INTO v_notification_id;

  -- Duplicate event suppressed cleanly
  IF v_notification_id IS NULL THEN
    RETURN NULL;
  END IF;

  -- Enforce per-recipient hourly push cap (15 pushes/hr, except mandatory account_security)
  IF v_push_allowed AND p_type <> 'account_security' THEN
    SELECT count(*)::integer
    INTO v_recent_pushes
    FROM public.notification_deliveries d
    JOIN public.notifications n ON n.id = d.notification_id
    WHERE n.recipient_id = p_recipient_id
      AND d.status IN ('pending', 'processing', 'sent')
      AND d.created_at > now() - interval '1 hour';

    IF v_recent_pushes >= 15 THEN
      v_delivery_status := 'suppressed';
    END IF;
  ELSIF NOT v_push_allowed THEN
    v_delivery_status := 'suppressed';
  END IF;

  -- Enqueue deliveries for all registered tokens of this user
  INSERT INTO public.notification_deliveries (notification_id, token_id, provider, status)
  SELECT v_notification_id, t.id, t.provider, v_delivery_status
  FROM public.device_push_tokens t
  WHERE t.user_id = p_recipient_id
  ON CONFLICT (notification_id, token_id) DO NOTHING;

  RETURN v_notification_id;
END;
$$;

REVOKE ALL ON FUNCTION public.enqueue_notification(uuid, uuid, text, text, text, text, text, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.enqueue_notification(uuid, uuid, text, text, text, text, text, uuid, text) TO service_role;

-- Claim batch of deliveries atomically across concurrent dispatch-push workers
CREATE OR REPLACE FUNCTION public.claim_notification_deliveries(
  p_limit integer DEFAULT 50,
  p_lease_seconds integer DEFAULT 120
)
RETURNS TABLE (
  delivery_id uuid,
  notification_id uuid,
  token_id uuid,
  provider text,
  environment text,
  device_token text,
  attempt_count integer,
  notification_type text,
  title text,
  body text,
  deep_link_path text,
  dedupe_key text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_limit integer := GREATEST(1, LEAST(COALESCE(p_limit, 50), 200));
  v_lease integer := GREATEST(30, LEAST(COALESCE(p_lease_seconds, 120), 600));
BEGIN
  RETURN QUERY
  WITH claimable AS (
    SELECT d.id
    FROM public.notification_deliveries d
    WHERE (
      d.status IN ('pending', 'failed_retryable')
      AND (d.next_retry_at IS NULL OR d.next_retry_at <= now())
    ) OR (
      d.status = 'processing'
      AND d.lease_expires_at IS NOT NULL
      AND d.lease_expires_at < now()
    )
    ORDER BY d.created_at ASC
    LIMIT v_limit
    FOR UPDATE OF d SKIP LOCKED
  ),
  claimed AS (
    UPDATE public.notification_deliveries d
    SET
      status = 'processing',
      claimed_at = now(),
      lease_expires_at = now() + make_interval(secs => v_lease),
      attempt_count = d.attempt_count + 1
    FROM claimable c
    WHERE d.id = c.id
    RETURNING d.id, d.notification_id, d.token_id, d.provider, d.attempt_count
  )
  SELECT
    cl.id AS delivery_id,
    cl.notification_id,
    cl.token_id,
    cl.provider,
    t.environment,
    t.token AS device_token,
    cl.attempt_count,
    n.type AS notification_type,
    n.title,
    n.body,
    n.deep_link_path,
    n.dedupe_key
  FROM claimed cl
  JOIN public.notifications n ON n.id = cl.notification_id
  LEFT JOIN public.device_push_tokens t ON t.id = cl.token_id;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_notification_deliveries(integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.claim_notification_deliveries(integer, integer) TO service_role;

-- Complete delivery attempt; prunes permanently invalid tokens automatically
CREATE OR REPLACE FUNCTION public.complete_notification_delivery(
  p_delivery_id uuid,
  p_status text,
  p_error_code text DEFAULT NULL,
  p_next_retry_at timestamptz DEFAULT NULL,
  p_invalidate_token boolean DEFAULT false
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_token_id uuid;
BEGIN
  IF p_status NOT IN ('sent', 'failed_retryable', 'failed_permanent', 'suppressed') THEN
    RAISE EXCEPTION 'VALIDATION_ERROR';
  END IF;

  UPDATE public.notification_deliveries
  SET
    status = p_status,
    provider_error_code = NULLIF(left(COALESCE(p_error_code, ''), 120), ''),
    next_retry_at = CASE WHEN p_status = 'failed_retryable' THEN p_next_retry_at ELSE NULL END,
    sent_at = CASE WHEN p_status = 'sent' THEN now() ELSE sent_at END,
    lease_expires_at = NULL
  WHERE id = p_delivery_id
  RETURNING token_id INTO v_token_id;

  IF COALESCE(p_invalidate_token, false) AND v_token_id IS NOT NULL THEN
    DELETE FROM public.device_push_tokens WHERE id = v_token_id;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.complete_notification_delivery(uuid, text, text, timestamptz, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.complete_notification_delivery(uuid, text, text, timestamptz, boolean) TO service_role;

-- -----------------------------------------------------------------------------
-- 4. Domain Event Triggers (6 Allowlisted v1.0 MVP Events Only)
-- -----------------------------------------------------------------------------

-- Forum replies & @mentions (capped at 5 unique mentions; privacy-safe non-sensitive preview)
CREATE OR REPLACE FUNCTION public.notify_on_forum_post()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_thread record;
  v_parent_author uuid;
  v_bucket bigint;
  v_notified uuid[] := ARRAY[]::uuid[];
  v_mention text;
  v_mentioned_uid uuid;
BEGIN
  IF NEW.is_hidden THEN
    RETURN NEW;
  END IF;

  SELECT id, author_id, title INTO v_thread
  FROM public.forum_threads
  WHERE id = NEW.thread_id;

  IF NOT FOUND THEN
    RETURN NEW;
  END IF;

  -- 5-minute coalescing bucket for forum replies per thread
  v_bucket := floor(extract(epoch FROM now()) / 300)::bigint;

  IF v_thread.author_id IS NOT NULL AND v_thread.author_id IS DISTINCT FROM NEW.author_id THEN
    PERFORM public.enqueue_notification(
      v_thread.author_id,
      NEW.author_id,
      'forum_reply',
      'New reply on your thread',
      'Someone replied to "' || left(v_thread.title, 80) || '".',
      '/forum/' || NEW.thread_id::text || '?post=' || NEW.id::text,
      'post',
      NEW.id,
      'forum_reply:' || NEW.thread_id::text || ':' || v_bucket::text
    );
    v_notified := array_append(v_notified, v_thread.author_id);
  END IF;

  IF NEW.parent_id IS NOT NULL THEN
    SELECT author_id INTO v_parent_author
    FROM public.forum_posts
    WHERE id = NEW.parent_id;

    IF v_parent_author IS NOT NULL
       AND v_parent_author IS DISTINCT FROM NEW.author_id
       AND NOT (v_parent_author = ANY(v_notified)) THEN
      PERFORM public.enqueue_notification(
        v_parent_author,
        NEW.author_id,
        'forum_reply',
        'New reply to your comment',
        'Someone replied to your comment in "' || left(v_thread.title, 80) || '".',
        '/forum/' || NEW.thread_id::text || '?post=' || NEW.id::text,
        'post',
        NEW.id,
        'forum_reply:' || NEW.thread_id::text || ':' || v_bucket::text
      );
      v_notified := array_append(v_notified, v_parent_author);
    END IF;
  END IF;

  -- Parse up to 5 unique @username mentions; never double-notify users already notified above
  FOR v_mention IN
    SELECT DISTINCT lower(m[1])
    FROM regexp_matches(NEW.body, '(?:^|[^a-zA-Z0-9_-])@([a-zA-Z0-9_-]{3,32})', 'g') AS m
    LIMIT 5
  LOOP
    SELECT id INTO v_mentioned_uid
    FROM public.profiles
    WHERE lower(username) = v_mention
      AND NOT is_banned
    LIMIT 1;

    IF v_mentioned_uid IS NOT NULL
       AND v_mentioned_uid IS DISTINCT FROM NEW.author_id
       AND NOT (v_mentioned_uid = ANY(v_notified)) THEN
      PERFORM public.enqueue_notification(
        v_mentioned_uid,
        NEW.author_id,
        'forum_mention',
        'You were mentioned in the forum',
        'You were mentioned in "' || left(v_thread.title, 80) || '".',
        '/forum/' || NEW.thread_id::text || '?post=' || NEW.id::text,
        'post',
        NEW.id,
        'forum_mention:' || NEW.id::text
      );
      v_notified := array_append(v_notified, v_mentioned_uid);
    END IF;
  END LOOP;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.notify_on_forum_post() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_forum_posts_notify ON public.forum_posts;
CREATE TRIGGER trg_forum_posts_notify
  AFTER INSERT ON public.forum_posts
  FOR EACH ROW
  EXECUTE FUNCTION public.notify_on_forum_post();

-- Venue change request approved / rejected
CREATE OR REPLACE FUNCTION public.notify_on_venue_change_decision()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_slug text;
  v_deep_link text;
BEGIN
  IF OLD.status = 'pending' AND NEW.status IN ('approved', 'rejected') AND NEW.submitted_by IS NOT NULL THEN
    IF NEW.status = 'approved' THEN
      IF NEW.venue_id IS NOT NULL THEN
        SELECT slug INTO v_slug FROM public.venues WHERE id = NEW.venue_id;
      END IF;
      v_deep_link := CASE WHEN v_slug IS NOT NULL THEN '/venues/' || v_slug ELSE '/profile?tab=contributions' END;

      PERFORM public.enqueue_notification(
        NEW.submitted_by,
        NEW.reviewed_by,
        'venue_request_approved',
        'Venue submission approved',
        'Your arcade update request has been approved and published.',
        v_deep_link,
        'change_request',
        NEW.id,
        'venue_req:' || NEW.id::text || ':approved'
      );
    ELSE
      PERFORM public.enqueue_notification(
        NEW.submitted_by,
        NEW.reviewed_by,
        'venue_request_rejected',
        'Venue submission reviewed',
        'A moderator reviewed your venue request. Open your profile to see details.',
        '/profile?tab=contributions',
        'change_request',
        NEW.id,
        'venue_req:' || NEW.id::text || ':rejected'
      );
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.notify_on_venue_change_decision() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_venue_change_requests_notify ON public.venue_change_requests;
CREATE TRIGGER trg_venue_change_requests_notify
  AFTER UPDATE OF status ON public.venue_change_requests
  FOR EACH ROW
  EXECUTE FUNCTION public.notify_on_venue_change_decision();

-- Problem report updated by moderator (acknowledged / resolved / dismissed)
CREATE OR REPLACE FUNCTION public.notify_on_problem_report_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_slug text;
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status
     AND NEW.status IN ('acknowledged', 'resolved', 'dismissed')
     AND NEW.reporter_id IS NOT NULL
     AND NEW.resolved_by IS DISTINCT FROM NEW.reporter_id THEN
    SELECT slug INTO v_slug FROM public.venues WHERE id = NEW.venue_id;

    PERFORM public.enqueue_notification(
      NEW.reporter_id,
      NEW.resolved_by,
      'problem_report_updated',
      'Problem report updated',
      'Your cabinet or venue report status changed to ' || NEW.status || '.',
      CASE WHEN v_slug IS NOT NULL THEN '/venues/' || v_slug ELSE '/profile?tab=contributions' END,
      'problem_report',
      NEW.id,
      'report:' || NEW.id::text || ':' || NEW.status
    );
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.notify_on_problem_report_update() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_problem_reports_notify ON public.problem_reports;
CREATE TRIGGER trg_problem_reports_notify
  AFTER UPDATE OF status ON public.problem_reports
  FOR EACH ROW
  EXECUTE FUNCTION public.notify_on_problem_report_update();

-- Account security events (role change or ban) + immediate token purge on ban
CREATE OR REPLACE FUNCTION public.notify_on_profile_security_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
BEGIN
  IF NEW.is_banned = true AND COALESCE(OLD.is_banned, false) = false THEN
    -- Immediately purge device push tokens when an account is suspended
    DELETE FROM public.device_push_tokens WHERE user_id = NEW.id;

    PERFORM public.enqueue_notification(
      NEW.id,
      auth.uid(),
      'account_security',
      'Account status updated',
      'Your account status has changed. Sign in to review your account security.',
      '/profile?tab=security',
      'account',
      NEW.id,
      'sec_ban:' || NEW.id::text || ':' || floor(extract(epoch FROM now()))::text
    );
  ELSIF NEW.role IS DISTINCT FROM OLD.role THEN
    PERFORM public.enqueue_notification(
      NEW.id,
      auth.uid(),
      'account_security',
      'Account role updated',
      'Your account permissions were updated. Open Account Security for details.',
      '/profile?tab=security',
      'account',
      NEW.id,
      'sec_role:' || NEW.id::text || ':' || NEW.role || ':' || floor(extract(epoch FROM now()))::text
    );
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.notify_on_profile_security_change() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_profiles_security_notify ON public.profiles;
CREATE TRIGGER trg_profiles_security_notify
  AFTER UPDATE OF role, is_banned ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.notify_on_profile_security_change();
