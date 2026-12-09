-- =============================================================================
-- RHYVIA Migration 202612080001: Gate E Atomic Account Deletion Fencing &
-- Last-Admin Invariant Protection
-- =============================================================================
-- Eliminates check-then-act races, same-account overlapping execution hazards,
-- mid-deletion role-promotion/unban races, and direct last-admin profile deletes.
--
-- Concurrency & Fencing Architecture:
--   1. Table `public.account_deletion_reservations` tracks EVERY in-progress
--      account deletion (active admins, banned admins, moderators, and ordinary
--      users), keyed by `user_id` (FK -> `public.profiles(id) ON DELETE CASCADE`)
--      and fenced by per-execution `execution_token uuid` + monotonic `generation`.
--      RLS is enabled with ZERO client policies and ALL table privileges are
--      revoked from PUBLIC, anon, and authenticated (service_role only).
--   2. Strict Deadlock-Free Global Lock Ordering:
--      Statement-level BEFORE triggers on `public.profiles` (`UPDATE` and `DELETE`),
--      `public.media_objects` (`DELETE`, which cascades `ON DELETE SET NULL` into
--      `public.profiles.avatar_media_id`), and all 5 reservation RPCs acquire the
--      shared advisory lock FIRST, BEFORE acquiring any row locks on `public.profiles`,
--      `public.media_objects`, `public.account_deletion_reservations`, or downstream
--      FK tables (`public.notifications`):
--        (0) `auth.users(id)` (GoTrue DELETE cascade only; never locked by code holding AdvLock)
--        (1) `pg_advisory_xact_lock(hashtextextended('rhyvia:admin_deletion_guard', 0))`
--        (2) `public.profiles(id)` / `public.media_objects(id)` (single or multi-row)
--        (3) `public.account_deletion_reservations(user_id)` / `public.notifications`
--      This eliminates deadlocks across single-row `set_user_ban` + `notifications`
--      actor FK vs `DELETE FROM auth.users`, hard `DELETE FROM media_objects` vs
--      `UPDATE profiles.avatar_media_id`, multi-row `DELETE`/`UPDATE` on `profiles`,
--      non-admin cascades, and concurrent `reserve_account_deletion` calls.
--   3. Transaction Isolation Contract (Explicitly Enforced):
--      Supported strictly under PostgreSQL's default `READ COMMITTED` isolation
--      (where each statement after `pg_advisory_xact_lock` obtains a fresh committed
--      snapshot; `READ UNCOMMITTED` behaves identically to `READ COMMITTED` in PG).
--      Both `REPEATABLE READ` and `SERIALIZABLE` freeze a transaction snapshot before
--      the advisory lock is acquired, and PostgreSQL `READ COMMITTED` transactions do
--      not acquire `SIREAD` predicate locks — so a mixed `READ COMMITTED` + `SERIALIZABLE`
--      interleaving suffers the same stale-snapshot write skew as `REPEATABLE READ`.
--      All guarded RPCs and triggers therefore reject non-`READ COMMITTED` isolation
--      levels fail-closed (`UNSUPPORTED_ISOLATION_LEVEL`, SQLSTATE `25001`).
--   4. Available Active Admin Invariant:
--      An account counts as an available active admin iff:
--        `role = 'admin' AND is_banned = false AND NOT EXISTS (active reservation)`.
--      Tracking ALL accounts in `account_deletion_reservations` ensures:
--      - Promoting/unbanning an account currently in `'reserved'` or `'deleting_auth'`
--        is blocked fail-closed (`ACCOUNT_DELETION_IN_PROGRESS`).
--      - Banning/demoting the last available active admin is blocked (`SOLE_ADMIN_BLOCKED`).
--      - Direct `DELETE FROM public.profiles` or `DELETE FROM auth.users` (via
--        `ON DELETE CASCADE`) of the last available active admin is blocked
--        (`SOLE_ADMIN_BLOCKED`) at the database layer.
--      - Intentionally unsupported superuser bypasses (e.g. `TRUNCATE`, `DROP TABLE`,
--        `DISABLE TRIGGER`, `session_replication_role = 'replica'`) remain outside
--        application trigger enforcement by PostgreSQL design.
--   5. Per-Execution Fencing & Recovery:
--      - Overlapping `'reserved'` requests for the same account fail closed with
--        `deletion_already_in_progress` instead of sharing ownership.
--      - Retries encountering `'deleting_auth'` rotate `execution_token` and bump
--        `generation` while preserving `'deleting_auth'` (never auto-expired) and
--        re-checking the admin invariant.
--      - Stale executions presenting an old `execution_token` are fenced out on
--        `mark_account_deletion_in_flight`, `release_account_deletion_reservation`,
--        and `finalize_account_deletion_reservation`.
--      - `finalize_account_deletion_reservation` refuses to clear a `'deleting_auth'`
--        row while `public.profiles(p_user_id)` still exists (`profile_still_exists`).
--      - `recover_stale_account_deletion_reservation` requires BOTH the exact
--        observed `execution_token` AND a minimum idle age (>= 300s, default 1800s)
--        so operator recovery cannot race an active Edge Function invocation.
--   6. All 5 RPCs and 3 trigger functions are `SECURITY DEFINER`, pin
--      `search_path = public, extensions, pg_temp`, revoke EXECUTE from
--      PUBLIC/anon/authenticated, and grant EXECUTE only to `service_role`.
--      All 5 RPCs enforce an internal database-execution-role guard.
--   7. Notification Actor FK Cascade Compatibility (`guard_notification_update`):
--      `public.notifications.actor_id` references `public.profiles(id) ON DELETE SET NULL`,
--      but the pre-existing `guard_notification_update()` trigger rejected all
--      changes to `actor_id` (`IMMUTABLE_NOTIFICATION_FIELDS`), breaking account
--      deletion for any user or admin referenced as `notifications.actor_id`.
--      This migration narrows the `actor_id` check to permit ONLY PostgreSQL's
--      own `ON DELETE SET NULL` referential-integrity cascade (`OLD.actor_id IS NOT NULL`,
--      `NEW.actor_id IS NULL`, `NEW.read_at IS NOT DISTINCT FROM OLD.read_at`,
--      `pg_trigger_depth() > 1`, `current_user` holds `BYPASSRLS`/superuser/profiles-owner,
--      and `NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = OLD.actor_id)`),
--      while preserving strict immutability for all client/direct/nested updates
--      and keeping `guard_notification_update()` `SECURITY INVOKER`.
--
-- Paired rollback: supabase/rollbacks/20261208_gate_e_atomic_admin_delete_reservation_down.sql
-- =============================================================================

BEGIN;

SET search_path = public, extensions;

CREATE TABLE IF NOT EXISTS public.account_deletion_reservations (
  user_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  execution_token uuid NOT NULL DEFAULT gen_random_uuid(),
  generation bigint NOT NULL DEFAULT 1 CHECK (generation >= 1),
  status text NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved', 'deleting_auth')),
  reserved_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_account_deletion_reservations_status_expires
  ON public.account_deletion_reservations (status, expires_at);

ALTER TABLE public.account_deletion_reservations ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.account_deletion_reservations FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.account_deletion_reservations TO service_role;

-- -----------------------------------------------------------------------------
-- Statement-Level Lock Trigger: acquire_admin_deletion_guard_lock
-- Fires BEFORE UPDATE and BEFORE DELETE (FOR EACH STATEMENT) on public.profiles
-- and BEFORE DELETE (FOR EACH STATEMENT) on public.media_objects so the global
-- advisory lock is ALWAYS acquired BEFORE PostgreSQL locks any profiles or
-- media_objects row (preventing single-row notification FK deadlocks, hard
-- media_objects DELETE -> avatar_media_id SET NULL deadlocks, multi-row DML
-- deadlocks, and non-admin cascade lock-order inversions). Rejects snapshot-
-- freezing isolation levels (REPEATABLE READ / SERIALIZABLE) fail-closed.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.acquire_admin_deletion_guard_lock()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
BEGIN
  IF lower(COALESCE(current_setting('transaction_isolation', true), 'read committed')) NOT IN ('read committed', 'read uncommitted') THEN
    RAISE EXCEPTION 'UNSUPPORTED_ISOLATION_LEVEL: Profile role/deletion guards require READ COMMITTED isolation.'
      USING ERRCODE = '25001';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('rhyvia:admin_deletion_guard', 0));
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.acquire_admin_deletion_guard_lock() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.acquire_admin_deletion_guard_lock() TO service_role;

DROP TRIGGER IF EXISTS trg_profiles_0_acquire_admin_deletion_guard_lock_upd ON public.profiles;
CREATE TRIGGER trg_profiles_0_acquire_admin_deletion_guard_lock_upd
  BEFORE UPDATE ON public.profiles
  FOR EACH STATEMENT
  EXECUTE FUNCTION public.acquire_admin_deletion_guard_lock();

DROP TRIGGER IF EXISTS trg_profiles_0_acquire_admin_deletion_guard_lock_del ON public.profiles;
CREATE TRIGGER trg_profiles_0_acquire_admin_deletion_guard_lock_del
  BEFORE DELETE ON public.profiles
  FOR EACH STATEMENT
  EXECUTE FUNCTION public.acquire_admin_deletion_guard_lock();

DROP TRIGGER IF EXISTS trg_media_objects_0_acquire_admin_deletion_guard_lock_del ON public.media_objects;
CREATE TRIGGER trg_media_objects_0_acquire_admin_deletion_guard_lock_del
  BEFORE DELETE ON public.media_objects
  FOR EACH STATEMENT
  EXECUTE FUNCTION public.acquire_admin_deletion_guard_lock();

-- -----------------------------------------------------------------------------
-- RPC 1: reserve_account_deletion
-- Atomically reserves a per-execution fenced deletion slot for ANY account
-- (enforcing >= 1 other available active admin when caller is an active admin).
-- Rejects overlapping pre-delete requests for the same account; rotates the
-- execution token on controlled retries of non-expiring 'deleting_auth' rows.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.reserve_account_deletion(
  p_user_id uuid,
  p_ttl_seconds integer DEFAULT 900
)
RETURNS TABLE (
  allowed boolean,
  reserved boolean,
  idempotent boolean,
  execution_token uuid,
  generation bigint,
  reservation_status text,
  active_admin_count integer,
  other_reserved_count integer,
  reason text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_active_role text := COALESCE(current_setting('role', true), '');
  v_ttl integer := LEAST(GREATEST(COALESCE(p_ttl_seconds, 900), 60), 3600);
  v_profile record;
  v_existing record;
  v_is_active_admin boolean := false;
  v_active_admins integer := 0;
  v_other_reserved_admins integer := 0;
  v_other_available_admins integer := 0;
  v_new_token uuid := NULL;
  v_new_generation bigint := 1;
BEGIN
  IF NOT (
    v_active_role = 'service_role'
    OR (v_active_role IN ('none', 'postgres', 'supabase_admin') AND session_user IN ('postgres', 'supabase_admin'))
  ) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;

  IF lower(COALESCE(current_setting('transaction_isolation', true), 'read committed')) NOT IN ('read committed', 'read uncommitted') THEN
    RAISE EXCEPTION 'UNSUPPORTED_ISOLATION_LEVEL: Account deletion reservation requires READ COMMITTED isolation.'
      USING ERRCODE = '25001';
  END IF;

  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'USER_ID_REQUIRED: p_user_id must not be NULL.'
      USING ERRCODE = '22023';
  END IF;

  -- Lock order step 1: acquire global advisory lock BEFORE reading or locking any row.
  PERFORM pg_advisory_xact_lock(hashtextextended('rhyvia:admin_deletion_guard', 0));

  -- Expire ONLY stale pre-delete ('reserved') leases.
  -- NEVER auto-expire 'deleting_auth' rows because Auth deletion outcome may be ambiguous.
  DELETE FROM public.account_deletion_reservations
   WHERE status = 'reserved'
     AND expires_at <= now();

  SELECT p.role, p.is_banned
    INTO v_profile
    FROM public.profiles p
   WHERE p.id = p_user_id;

  -- Profile already deleted (e.g., idempotent retry after Auth deletion cascaded).
  IF NOT FOUND THEN
    RETURN QUERY
    SELECT true, false, true, NULL::uuid, NULL::bigint, NULL::text, 0, 0, 'profile_not_found'::text;
    RETURN;
  END IF;

  v_is_active_admin := (v_profile.role = 'admin' AND v_profile.is_banned = false);

  SELECT count(*)::integer
    INTO v_active_admins
    FROM public.profiles p
   WHERE p.role = 'admin'
     AND p.is_banned = false;

  SELECT count(*)::integer
    INTO v_other_reserved_admins
    FROM public.account_deletion_reservations r
    JOIN public.profiles p ON p.id = r.user_id
   WHERE r.user_id <> p_user_id
     AND p.role = 'admin'
     AND p.is_banned = false;

  SELECT count(*)::integer
    INTO v_other_available_admins
    FROM public.profiles p
   WHERE p.id <> p_user_id
     AND p.role = 'admin'
     AND p.is_banned = false
     AND NOT EXISTS (
       SELECT 1
         FROM public.account_deletion_reservations r
        WHERE r.user_id = p.id
     );

  SELECT r.execution_token, r.generation, r.status, r.expires_at
    INTO v_existing
    FROM public.account_deletion_reservations r
   WHERE r.user_id = p_user_id;

  IF FOUND THEN
    -- Block overlapping same-account pre-delete requests fail-closed so an older
    -- execution can never share or release a newer execution's reservation.
    IF v_existing.status = 'reserved' THEN
      RETURN QUERY
      SELECT false, false, false, NULL::uuid, v_existing.generation, 'reserved'::text,
             v_active_admins, v_other_reserved_admins, 'deletion_already_in_progress'::text;
      RETURN;
    END IF;

    -- Controlled retry of an existing non-expiring 'deleting_auth' reservation:
    -- re-verify active-admin availability and rotate execution_token + generation
    -- while keeping status = 'deleting_auth' so older executions stay fenced out.
    IF v_is_active_admin AND v_other_available_admins < 1 THEN
      RETURN QUERY
      SELECT false, false, false, NULL::uuid, v_existing.generation, 'deleting_auth'::text,
             v_active_admins, v_other_reserved_admins, 'sole_admin_blocked'::text;
      RETURN;
    END IF;

    v_new_token := gen_random_uuid();
    v_new_generation := v_existing.generation + 1;

    UPDATE public.account_deletion_reservations
       SET execution_token = v_new_token,
           generation = v_new_generation,
           updated_at = now()
     WHERE user_id = p_user_id;

    RETURN QUERY
    SELECT true, true, true, v_new_token, v_new_generation, 'deleting_auth'::text,
           v_active_admins, v_other_reserved_admins, 'deleting_auth_retry_fenced'::text;
    RETURN;
  END IF;

  -- Fresh reservation: enforce >= 1 other available active admin for active admins.
  IF v_is_active_admin AND v_other_available_admins < 1 THEN
    RETURN QUERY
    SELECT false, false, false, NULL::uuid, NULL::bigint, NULL::text,
           v_active_admins, v_other_reserved_admins, 'sole_admin_blocked'::text;
    RETURN;
  END IF;

  v_new_token := gen_random_uuid();

  INSERT INTO public.account_deletion_reservations (
    user_id, execution_token, generation, status, reserved_at, updated_at, expires_at
  )
  VALUES (
    p_user_id, v_new_token, 1, 'reserved', now(), now(), now() + make_interval(secs => v_ttl)
  );

  RETURN QUERY
  SELECT true, true, false, v_new_token, 1::bigint, 'reserved'::text,
         v_active_admins, v_other_reserved_admins, 'reserved'::text;
END;
$$;

REVOKE ALL ON FUNCTION public.reserve_account_deletion(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_account_deletion(uuid, integer) TO service_role;

-- -----------------------------------------------------------------------------
-- RPC 2: mark_account_deletion_in_flight
-- Atomically promotes a fenced reservation matching (p_user_id, p_execution_token)
-- to non-expiring 'deleting_auth' immediately before auth.admin.deleteUser(),
-- re-verifying active-admin availability. Rejects expired or superseded tokens.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mark_account_deletion_in_flight(
  p_user_id uuid,
  p_execution_token uuid
)
RETURNS TABLE (
  updated boolean,
  reservation_status text,
  generation bigint,
  reason text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_active_role text := COALESCE(current_setting('role', true), '');
  v_profile record;
  v_reservation record;
  v_other_available_admins integer := 0;
BEGIN
  IF NOT (
    v_active_role = 'service_role'
    OR (v_active_role IN ('none', 'postgres', 'supabase_admin') AND session_user IN ('postgres', 'supabase_admin'))
  ) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;

  IF lower(COALESCE(current_setting('transaction_isolation', true), 'read committed')) NOT IN ('read committed', 'read uncommitted') THEN
    RAISE EXCEPTION 'UNSUPPORTED_ISOLATION_LEVEL: Account deletion promotion requires READ COMMITTED isolation.'
      USING ERRCODE = '25001';
  END IF;

  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'USER_ID_REQUIRED: p_user_id must not be NULL.'
      USING ERRCODE = '22023';
  END IF;

  IF p_execution_token IS NULL THEN
    RAISE EXCEPTION 'EXECUTION_TOKEN_REQUIRED: p_execution_token must not be NULL.'
      USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('rhyvia:admin_deletion_guard', 0));

  DELETE FROM public.account_deletion_reservations
   WHERE status = 'reserved'
     AND expires_at <= now();

  SELECT r.execution_token, r.generation, r.status, r.expires_at
    INTO v_reservation
    FROM public.account_deletion_reservations r
   WHERE r.user_id = p_user_id;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, NULL::text, NULL::bigint, 'reservation_missing_or_expired'::text;
    RETURN;
  END IF;

  IF v_reservation.execution_token <> p_execution_token THEN
    RETURN QUERY SELECT false, v_reservation.status, v_reservation.generation, 'execution_token_mismatch'::text;
    RETURN;
  END IF;

  SELECT p.role, p.is_banned
    INTO v_profile
    FROM public.profiles p
   WHERE p.id = p_user_id;

  IF NOT FOUND THEN
    RETURN QUERY SELECT true, NULL::text, v_reservation.generation, 'profile_not_found'::text;
    RETURN;
  END IF;

  IF v_profile.role = 'admin' AND v_profile.is_banned = false THEN
    SELECT count(*)::integer
      INTO v_other_available_admins
      FROM public.profiles p
     WHERE p.id <> p_user_id
       AND p.role = 'admin'
       AND p.is_banned = false
       AND NOT EXISTS (
         SELECT 1
           FROM public.account_deletion_reservations r
          WHERE r.user_id = p.id
       );

    IF v_other_available_admins < 1 THEN
      IF v_reservation.status = 'reserved' THEN
        DELETE FROM public.account_deletion_reservations
         WHERE user_id = p_user_id
           AND execution_token = p_execution_token
           AND status = 'reserved';
      END IF;
      RETURN QUERY
      SELECT false,
             CASE WHEN v_reservation.status = 'reserved' THEN NULL::text ELSE v_reservation.status END,
             v_reservation.generation,
             'sole_admin_blocked'::text;
      RETURN;
    END IF;
  END IF;

  UPDATE public.account_deletion_reservations
     SET status = 'deleting_auth',
         updated_at = now()
   WHERE user_id = p_user_id
     AND execution_token = p_execution_token;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, NULL::text, v_reservation.generation, 'reservation_missing_or_expired'::text;
    RETURN;
  END IF;

  RETURN QUERY SELECT true, 'deleting_auth'::text, v_reservation.generation, 'deleting_auth'::text;
END;
$$;

REVOKE ALL ON FUNCTION public.mark_account_deletion_in_flight(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mark_account_deletion_in_flight(uuid, uuid) TO service_role;

-- -----------------------------------------------------------------------------
-- RPC 3: release_account_deletion_reservation
-- Releases a pre-delete ('reserved') slot ONLY when execution_token matches.
-- Refuses to release mismatched tokens or 'deleting_auth' reservations.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.release_account_deletion_reservation(
  p_user_id uuid,
  p_execution_token uuid
)
RETURNS TABLE (
  released boolean,
  reason text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_active_role text := COALESCE(current_setting('role', true), '');
  v_res record;
BEGIN
  IF NOT (
    v_active_role = 'service_role'
    OR (v_active_role IN ('none', 'postgres', 'supabase_admin') AND session_user IN ('postgres', 'supabase_admin'))
  ) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;

  IF lower(COALESCE(current_setting('transaction_isolation', true), 'read committed')) NOT IN ('read committed', 'read uncommitted') THEN
    RAISE EXCEPTION 'UNSUPPORTED_ISOLATION_LEVEL: Account deletion release requires READ COMMITTED isolation.'
      USING ERRCODE = '25001';
  END IF;

  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'USER_ID_REQUIRED: p_user_id must not be NULL.'
      USING ERRCODE = '22023';
  END IF;

  IF p_execution_token IS NULL THEN
    RAISE EXCEPTION 'EXECUTION_TOKEN_REQUIRED: p_execution_token must not be NULL.'
      USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('rhyvia:admin_deletion_guard', 0));

  SELECT r.execution_token, r.status
    INTO v_res
    FROM public.account_deletion_reservations r
   WHERE r.user_id = p_user_id;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 'not_found'::text;
    RETURN;
  END IF;

  IF v_res.execution_token <> p_execution_token THEN
    RETURN QUERY SELECT false, 'execution_token_mismatch'::text;
    RETURN;
  END IF;

  IF v_res.status = 'deleting_auth' THEN
    RETURN QUERY SELECT false, 'in_flight_retained'::text;
    RETURN;
  END IF;

  DELETE FROM public.account_deletion_reservations
   WHERE user_id = p_user_id
     AND execution_token = p_execution_token
     AND status = 'reserved';

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 'not_found'::text;
    RETURN;
  END IF;

  RETURN QUERY SELECT true, 'released'::text;
END;
$$;

REVOKE ALL ON FUNCTION public.release_account_deletion_reservation(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.release_account_deletion_reservation(uuid, uuid) TO service_role;

-- -----------------------------------------------------------------------------
-- RPC 4: finalize_account_deletion_reservation
-- Idempotently clears a reservation matching (p_user_id, p_execution_token)
-- after confirmed Auth user deletion (complementing ON DELETE CASCADE).
-- Refuses to clear a newer execution's reservation if execution_token differs,
-- and refuses to clear a 'deleting_auth' row while public.profiles(p_user_id)
-- still exists (defending against false-positive alreadyGone handling).
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.finalize_account_deletion_reservation(
  p_user_id uuid,
  p_execution_token uuid
)
RETURNS TABLE (
  finalized boolean,
  reason text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_active_role text := COALESCE(current_setting('role', true), '');
  v_res record;
BEGIN
  IF NOT (
    v_active_role = 'service_role'
    OR (v_active_role IN ('none', 'postgres', 'supabase_admin') AND session_user IN ('postgres', 'supabase_admin'))
  ) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;

  IF lower(COALESCE(current_setting('transaction_isolation', true), 'read committed')) NOT IN ('read committed', 'read uncommitted') THEN
    RAISE EXCEPTION 'UNSUPPORTED_ISOLATION_LEVEL: Account deletion finalization requires READ COMMITTED isolation.'
      USING ERRCODE = '25001';
  END IF;

  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'USER_ID_REQUIRED: p_user_id must not be NULL.'
      USING ERRCODE = '22023';
  END IF;

  IF p_execution_token IS NULL THEN
    RAISE EXCEPTION 'EXECUTION_TOKEN_REQUIRED: p_execution_token must not be NULL.'
      USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('rhyvia:admin_deletion_guard', 0));

  SELECT r.execution_token, r.status
    INTO v_res
    FROM public.account_deletion_reservations r
   WHERE r.user_id = p_user_id;

  IF NOT FOUND THEN
    RETURN QUERY SELECT true, 'already_cleared'::text;
    RETURN;
  END IF;

  IF v_res.execution_token <> p_execution_token THEN
    RETURN QUERY SELECT false, 'execution_token_mismatch'::text;
    RETURN;
  END IF;

  IF v_res.status = 'deleting_auth'
     AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_user_id) THEN
    RETURN QUERY SELECT false, 'profile_still_exists'::text;
    RETURN;
  END IF;

  DELETE FROM public.account_deletion_reservations
   WHERE user_id = p_user_id
     AND execution_token = p_execution_token;

  IF NOT FOUND THEN
    RETURN QUERY SELECT true, 'already_cleared'::text;
    RETURN;
  END IF;

  RETURN QUERY SELECT true, 'finalized'::text;
END;
$$;

REVOKE ALL ON FUNCTION public.finalize_account_deletion_reservation(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finalize_account_deletion_reservation(uuid, uuid) TO service_role;

-- -----------------------------------------------------------------------------
-- RPC 5: recover_stale_account_deletion_reservation (Fenced Operator Recovery)
-- Clears an abandoned 'deleting_auth' reservation ONLY after verifying BOTH the
-- exact observed execution_token AND a minimum idle age (>= 300s, default 1800s)
-- strictly exceeding Edge Function wall-clock execution limits, preventing an
-- operator recovery action from racing an active deletion request.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.recover_stale_account_deletion_reservation(
  p_user_id uuid,
  p_expected_execution_token uuid,
  p_min_age_seconds integer DEFAULT 1800
)
RETURNS TABLE (
  recovered boolean,
  reason text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_active_role text := COALESCE(current_setting('role', true), '');
  v_min_age integer := GREATEST(COALESCE(p_min_age_seconds, 1800), 300);
  v_res record;
BEGIN
  IF NOT (
    v_active_role = 'service_role'
    OR (v_active_role IN ('none', 'postgres', 'supabase_admin') AND session_user IN ('postgres', 'supabase_admin'))
  ) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;

  IF lower(COALESCE(current_setting('transaction_isolation', true), 'read committed')) NOT IN ('read committed', 'read uncommitted') THEN
    RAISE EXCEPTION 'UNSUPPORTED_ISOLATION_LEVEL: Stale deletion recovery requires READ COMMITTED isolation.'
      USING ERRCODE = '25001';
  END IF;

  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'USER_ID_REQUIRED: p_user_id must not be NULL.'
      USING ERRCODE = '22023';
  END IF;

  IF p_expected_execution_token IS NULL THEN
    RAISE EXCEPTION 'EXECUTION_TOKEN_REQUIRED: p_expected_execution_token must not be NULL.'
      USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('rhyvia:admin_deletion_guard', 0));

  SELECT r.execution_token, r.status, r.updated_at
    INTO v_res
    FROM public.account_deletion_reservations r
   WHERE r.user_id = p_user_id;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 'not_found'::text;
    RETURN;
  END IF;

  IF v_res.execution_token <> p_expected_execution_token THEN
    RETURN QUERY SELECT false, 'execution_token_mismatch'::text;
    RETURN;
  END IF;

  IF v_res.status <> 'deleting_auth' THEN
    RETURN QUERY SELECT false, 'not_in_flight'::text;
    RETURN;
  END IF;

  IF v_res.updated_at > now() - make_interval(secs => v_min_age) THEN
    RETURN QUERY SELECT false, 'reservation_too_recent'::text;
    RETURN;
  END IF;

  DELETE FROM public.account_deletion_reservations
   WHERE user_id = p_user_id
     AND execution_token = p_expected_execution_token
     AND status = 'deleting_auth';

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 'not_found'::text;
    RETURN;
  END IF;

  RETURN QUERY SELECT true, 'recovered'::text;
END;
$$;

REVOKE ALL ON FUNCTION public.recover_stale_account_deletion_reservation(uuid, uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.recover_stale_account_deletion_reservation(uuid, uuid, integer) TO service_role;

-- -----------------------------------------------------------------------------
-- Trigger Guard 1: guard_last_active_admin_mutation
-- Named `trg_profiles_z_guard_last_active_admin_mutation` so it executes AFTER
-- `trg_profiles_guard_update` (authorization check fails first for unprivileged
-- self-promotion attempts). Statement trigger above already holds the advisory
-- lock and rejected REPEATABLE READ.
--   - Blocks promoting/unbanning any account holding an active deletion
--     reservation ('reserved' or 'deleting_auth') -> ACCOUNT_DELETION_IN_PROGRESS
--   - Blocks banning/demoting the last available active admin -> SOLE_ADMIN_BLOCKED
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.guard_last_active_admin_mutation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_other_available_admins integer := 0;
BEGIN
  IF OLD.role IS DISTINCT FROM NEW.role OR OLD.is_banned IS DISTINCT FROM NEW.is_banned THEN
    IF lower(COALESCE(current_setting('transaction_isolation', true), 'read committed')) NOT IN ('read committed', 'read uncommitted') THEN
      RAISE EXCEPTION 'UNSUPPORTED_ISOLATION_LEVEL: Profile role/ban guard requires READ COMMITTED isolation.'
        USING ERRCODE = '25001';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended('rhyvia:admin_deletion_guard', 0));

    DELETE FROM public.account_deletion_reservations
     WHERE status = 'reserved'
       AND expires_at <= now();

    -- Guard transition INTO active administrator status
    IF (OLD.role <> 'admin' OR OLD.is_banned = true)
       AND NEW.role = 'admin'
       AND NEW.is_banned = false THEN
      IF EXISTS (
        SELECT 1
          FROM public.account_deletion_reservations r
         WHERE r.user_id = NEW.id
      ) THEN
        RAISE EXCEPTION 'ACCOUNT_DELETION_IN_PROGRESS: Cannot promote or unban an account with an active deletion reservation.'
          USING ERRCODE = 'P0001';
      END IF;
    END IF;

    -- Guard transition AWAY from active administrator status
    IF OLD.role = 'admin' AND OLD.is_banned = false
       AND (NEW.role <> 'admin' OR NEW.is_banned = true) THEN
      SELECT count(*)::integer
        INTO v_other_available_admins
        FROM public.profiles p
       WHERE p.id <> OLD.id
         AND p.role = 'admin'
         AND p.is_banned = false
         AND NOT EXISTS (
           SELECT 1
             FROM public.account_deletion_reservations r
            WHERE r.user_id = p.id
         );

      IF v_other_available_admins < 1 THEN
        RAISE EXCEPTION 'SOLE_ADMIN_BLOCKED: Cannot ban or demote the last unreserved active admin.'
          USING ERRCODE = 'P0001';
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_last_active_admin_mutation() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.guard_last_active_admin_mutation() TO service_role;

DROP TRIGGER IF EXISTS trg_profiles_guard_last_active_admin_mutation ON public.profiles;
DROP TRIGGER IF EXISTS trg_profiles_z_guard_last_active_admin_mutation ON public.profiles;
CREATE TRIGGER trg_profiles_z_guard_last_active_admin_mutation
  BEFORE UPDATE OF role, is_banned ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_last_active_admin_mutation();

-- -----------------------------------------------------------------------------
-- Trigger Guard 2: guard_last_active_admin_delete
-- Serializes direct DELETE FROM public.profiles and cascaded DELETE FROM auth.users
-- under the same advisory lock (acquired at statement start) so deleting an active
-- non-banned admin can never leave zero available active admins.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.guard_last_active_admin_delete()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_other_available_admins integer := 0;
BEGIN
  IF OLD.role = 'admin' AND OLD.is_banned = false THEN
    IF lower(COALESCE(current_setting('transaction_isolation', true), 'read committed')) NOT IN ('read committed', 'read uncommitted') THEN
      RAISE EXCEPTION 'UNSUPPORTED_ISOLATION_LEVEL: Profile delete guard requires READ COMMITTED isolation.'
        USING ERRCODE = '25001';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended('rhyvia:admin_deletion_guard', 0));

    DELETE FROM public.account_deletion_reservations
     WHERE status = 'reserved'
       AND expires_at <= now();

    SELECT count(*)::integer
      INTO v_other_available_admins
      FROM public.profiles p
     WHERE p.id <> OLD.id
       AND p.role = 'admin'
       AND p.is_banned = false
       AND NOT EXISTS (
         SELECT 1
           FROM public.account_deletion_reservations r
          WHERE r.user_id = p.id
       );

    IF v_other_available_admins < 1 THEN
      RAISE EXCEPTION 'SOLE_ADMIN_BLOCKED: Cannot delete the last unreserved active admin.'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  RETURN OLD;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_last_active_admin_delete() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.guard_last_active_admin_delete() TO service_role;

DROP TRIGGER IF EXISTS trg_profiles_guard_last_active_admin_delete ON public.profiles;
CREATE TRIGGER trg_profiles_guard_last_active_admin_delete
  BEFORE DELETE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_last_active_admin_delete();

-- -----------------------------------------------------------------------------
-- Notification Actor FK Cascade Fix: guard_notification_update (SECURITY INVOKER)
-- Permits ONLY PostgreSQL's referential-integrity `ON DELETE SET NULL` cascade
-- when a referenced actor profile is deleted (`notifications.actor_id -> profiles.id`).
-- Preserves strict immutability for all direct client/service updates, nested
-- client triggers, nested SECURITY DEFINER triggers while the actor profile
-- still exists, non-NULL actor_id mutations, and all other immutable columns.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.guard_notification_update()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_is_actor_fk_cascade boolean := false;
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id THEN
    RAISE EXCEPTION 'IMMUTABLE_PRIMARY_KEY';
  END IF;

  IF OLD.actor_id IS NOT NULL
     AND NEW.actor_id IS NULL
     AND NEW.read_at IS NOT DISTINCT FROM OLD.read_at
     AND pg_trigger_depth() > 1
     AND EXISTS (
       SELECT 1
         FROM pg_catalog.pg_roles r
        WHERE r.rolname = current_user
          AND (
            r.rolsuper
            OR r.rolbypassrls
            OR EXISTS (
              SELECT 1
                FROM pg_catalog.pg_class c
                JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
               WHERE n.nspname = 'public'
                 AND c.relname = 'profiles'
                 AND c.relowner = r.oid
            )
          )
     )
     AND NOT EXISTS (
       SELECT 1
         FROM public.profiles p
        WHERE p.id = OLD.actor_id
     ) THEN
    v_is_actor_fk_cascade := true;
  END IF;

  IF NEW.recipient_id IS DISTINCT FROM OLD.recipient_id
     OR (NOT v_is_actor_fk_cascade AND NEW.actor_id IS DISTINCT FROM OLD.actor_id)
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

COMMIT;
