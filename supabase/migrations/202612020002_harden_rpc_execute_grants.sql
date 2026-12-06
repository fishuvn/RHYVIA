-- =============================================================================
-- RHYVIA M0 Security Hardening: Function EXECUTE Grants & Internal Role Guards
-- =============================================================================
-- Context:
--   Hosted Supabase configures default privileges on `public` functions:
--     ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
--       GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
--
--   Earlier migrations executed `REVOKE ALL ON FUNCTION ... FROM PUBLIC;`,
--   which removes only the PUBLIC pseudo-role and leaves explicit `anon` and
--   `authenticated` EXECUTE grants intact on newly created functions.
--
-- What this forward migration enforces:
--   1. Adds database-execution-context authorization guards (NOT trusting
--      client-controlled JWT claims) inside all 4 service-role-only
--      SECURITY DEFINER RPCs:
--        - public.claim_notification_deliveries(integer, integer)
--        - public.complete_notification_delivery(uuid, text, text, timestamptz, boolean)
--        - public.enqueue_notification(uuid, uuid, text, text, text, text, text, uuid, text)
--        - public.consume_rate_limit(uuid, text, integer, integer)
--   2. Explicitly revokes EXECUTE from PUBLIC, anon, and authenticated on all
--      4 service-only RPCs and all 10 internal SECURITY DEFINER trigger
--      functions, granting EXECUTE only to service_role.
--   3. Explicitly revokes EXECUTE from PUBLIC and anon on all 17
--      authenticated-user-only and moderator/admin-only SECURITY DEFINER
--      functions (preserving authenticated + service_role).
--   4. Preserves anon, authenticated, and service_role EXECUTE on
--      public.is_mod_or_admin() ONLY, because public SELECT RLS policies on
--      forum_threads, forum_posts, problem_reports, songs, and song_charts
--      evaluate it for anonymous reads (returning false when auth.uid() IS NULL).
--
-- STAGING FIRST: Validate against dedicated Supabase staging before production.
-- Paired rollback: supabase/rollbacks/20261202_harden_rpc_execute_grants_down.sql
-- =============================================================================

SET search_path = public, extensions;

-- -----------------------------------------------------------------------------
-- 1. Defense-in-Depth Internal Authorization Guards on Service-Only RPCs
-- -----------------------------------------------------------------------------
-- Uses PostgreSQL's engine-enforced `role` GUC (`current_setting('role', true)`)
-- + `session_user` (and `pg_trigger_depth()` / `PG_CONTEXT` where internal
-- triggers or allowlisted server RPCs legitimately invoke the helper).
-- Never trusts unverified request headers or user-editable JWT payload claims.

-- 1a. consume_rate_limit:
-- Allowed callers:
--   - Active DB role is service_role
--   - Un-downgraded postgres / supabase_admin owner session
--   - Inside a server-defined trigger (pg_trigger_depth() > 0, e.g. enforce_write_rate_limit)
--   - Inside one of the 5 allowlisted server-side SECURITY DEFINER RPCs for the caller's own UID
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
  v_active_role text;
  v_is_service_context boolean;
  v_pg_context text;
  v_is_trusted_rpc_caller boolean := false;
  v_bucket_start timestamptz;
  v_hits integer;
BEGIN
  v_active_role := COALESCE(NULLIF(current_setting('role', true), ''), 'none');
  v_is_service_context := (
    v_active_role = 'service_role'
    OR (
      v_active_role IN ('none', 'postgres', 'supabase_admin')
      AND session_user IN ('postgres', 'supabase_admin')
    )
  );

  IF NOT (v_is_service_context OR pg_trigger_depth() > 0) THEN
    GET DIAGNOSTICS v_pg_context = PG_CONTEXT;
    v_is_trusted_rpc_caller := (
      v_active_role = 'authenticated'
      AND p_user_id IS NOT NULL
      AND p_user_id = auth.uid()
      AND v_pg_context ~ E'\nPL/pgSQL function (public\\.)?(toggle_forum_vote|mod_update_problem_report|mod_resolve_content_flag|mod_upsert_song|mod_upsert_game)\\('
    );
    IF NOT v_is_trusted_rpc_caller THEN
      RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
    END IF;
  END IF;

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

-- 1b. enqueue_notification:
-- Allowed callers:
--   - Active DB role is service_role
--   - Un-downgraded postgres / supabase_admin owner session
--   - Inside a server-defined trigger (pg_trigger_depth() > 0, e.g. notify_on_*)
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
  v_active_role text;
  v_is_service_context boolean;
  v_is_banned boolean;
  v_prefs record;
  v_push_allowed boolean := true;
  v_recent_pushes integer := 0;
  v_notification_id uuid;
  v_delivery_status text := 'pending';
BEGIN
  v_active_role := COALESCE(NULLIF(current_setting('role', true), ''), 'none');
  v_is_service_context := (
    v_active_role = 'service_role'
    OR (
      v_active_role IN ('none', 'postgres', 'supabase_admin')
      AND session_user IN ('postgres', 'supabase_admin')
    )
  );

  IF NOT (v_is_service_context OR pg_trigger_depth() > 0) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;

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

-- 1c. claim_notification_deliveries:
-- Allowed callers ONLY: service_role or un-downgraded postgres / supabase_admin.
-- Never invoked from triggers or client RPCs.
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
  v_active_role text;
  v_limit integer := GREATEST(1, LEAST(COALESCE(p_limit, 50), 200));
  v_lease integer := GREATEST(30, LEAST(COALESCE(p_lease_seconds, 120), 600));
BEGIN
  v_active_role := COALESCE(NULLIF(current_setting('role', true), ''), 'none');
  IF NOT (
    v_active_role = 'service_role'
    OR (
      v_active_role IN ('none', 'postgres', 'supabase_admin')
      AND session_user IN ('postgres', 'supabase_admin')
    )
  ) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;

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

-- 1d. complete_notification_delivery:
-- Allowed callers ONLY: service_role or un-downgraded postgres / supabase_admin.
-- Never invoked from triggers or client RPCs.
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
  v_active_role text;
  v_token_id uuid;
BEGIN
  v_active_role := COALESCE(NULLIF(current_setting('role', true), ''), 'none');
  IF NOT (
    v_active_role = 'service_role'
    OR (
      v_active_role IN ('none', 'postgres', 'supabase_admin')
      AND session_user IN ('postgres', 'supabase_admin')
    )
  ) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;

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

-- -----------------------------------------------------------------------------
-- 2. Explicit EXECUTE Privilege Hardening (All 32 RHYVIA SECURITY DEFINER Fns)
-- -----------------------------------------------------------------------------

-- 2a. Service-role-only RPCs (4): revoke PUBLIC, anon, authenticated; grant ONLY service_role
REVOKE ALL ON FUNCTION public.claim_notification_deliveries(integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_notification_deliveries(integer, integer) TO service_role;

REVOKE ALL ON FUNCTION public.complete_notification_delivery(uuid, text, text, timestamptz, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_notification_delivery(uuid, text, text, timestamptz, boolean) TO service_role;

REVOKE ALL ON FUNCTION public.enqueue_notification(uuid, uuid, text, text, text, text, text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enqueue_notification(uuid, uuid, text, text, text, text, text, uuid, text) TO service_role;

REVOKE ALL ON FUNCTION public.consume_rate_limit(uuid, text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_rate_limit(uuid, text, integer, integer) TO service_role;

-- 2b. Internal SECURITY DEFINER Trigger Functions (10):
-- PostgreSQL fires triggers without checking caller EXECUTE privilege;
-- revoking PUBLIC, anon, authenticated enforces strict least privilege.
REVOKE ALL ON FUNCTION public.enforce_write_rate_limit() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enforce_write_rate_limit() TO service_role;

REVOKE ALL ON FUNCTION public.guard_problem_report_media_update() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.guard_problem_report_media_update() TO service_role;

REVOKE ALL ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.handle_new_user() TO service_role;

REVOKE ALL ON FUNCTION public.notify_on_forum_post() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.notify_on_forum_post() TO service_role;

REVOKE ALL ON FUNCTION public.notify_on_problem_report_update() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.notify_on_problem_report_update() TO service_role;

REVOKE ALL ON FUNCTION public.notify_on_profile_security_change() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.notify_on_profile_security_change() TO service_role;

REVOKE ALL ON FUNCTION public.notify_on_venue_change_decision() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.notify_on_venue_change_decision() TO service_role;

REVOKE ALL ON FUNCTION public.sync_approved_venue_photos() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sync_approved_venue_photos() TO service_role;

REVOKE ALL ON FUNCTION public.sync_thread_reply_stats() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sync_thread_reply_stats() TO service_role;

REVOKE ALL ON FUNCTION public.validate_venue_photo_cabinet() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_venue_photo_cabinet() TO service_role;

-- 2c. Authenticated-user-only RPCs & RLS Helpers (7):
-- Revoke PUBLIC and anon; preserve authenticated and service_role.
REVOKE ALL ON FUNCTION public.confirm_cabinet_working(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.confirm_cabinet_working(uuid) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.toggle_forum_vote(text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.toggle_forum_vote(text, uuid) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.register_push_token(text, text, text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.register_push_token(text, text, text, text, text, text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.mark_all_notifications_read() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mark_all_notifications_read() TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.current_user_role() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.current_user_role() TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.is_not_banned() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_not_banned() TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_admin() TO authenticated, service_role;

-- 2d. Moderator / Admin-only RPCs (10):
-- Invoked by signed-in moderators/admins under the authenticated role (with
-- internal is_mod_or_admin() / is_admin() checks). Never grant to PUBLIC or anon.
REVOKE ALL ON FUNCTION public.approve_venue_change_request(uuid, text, boolean, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.approve_venue_change_request(uuid, text, boolean, boolean) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.reject_venue_change_request(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reject_venue_change_request(uuid, text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.mod_update_venue(uuid, jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mod_update_venue(uuid, jsonb, text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.set_venue_verified(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_venue_verified(uuid, boolean) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.revert_venue_revision(uuid, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.revert_venue_revision(uuid, uuid, text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.mod_update_problem_report(uuid, text, text, text, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mod_update_problem_report(uuid, text, text, text, text, boolean) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.mod_resolve_content_flag(uuid, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mod_resolve_content_flag(uuid, text, boolean) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.mod_upsert_song(jsonb, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mod_upsert_song(jsonb, jsonb) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.set_user_ban(uuid, boolean, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_user_ban(uuid, boolean, boolean) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.mod_upsert_game(text, text, text, text, text, boolean, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mod_upsert_game(text, text, text, text, text, boolean, integer) TO authenticated, service_role;

-- 2e. Public / Anonymous-by-Design RLS Helper (1):
-- Explicitly re-asserted: required by public SELECT RLS policies on
-- forum_threads, forum_posts, problem_reports, songs, and song_charts.
-- Returns false whenever auth.uid() IS NULL; exposes no sensitive data.
REVOKE ALL ON FUNCTION public.is_mod_or_admin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_mod_or_admin() TO anon, authenticated, service_role;
