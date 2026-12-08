-- =============================================================================
-- RHYVIA Migration 202612080001: Gate E Atomic Admin Account Deletion Protection
-- =============================================================================
-- Eliminates the check-then-act race condition in `account-delete` where two or
-- more active non-banned admins concurrently calling `account-delete` could both
-- observe `countOtherActiveAdmins >= 1` and both delete their accounts, leaving
-- the platform with zero active admins.
--
-- Database-enforced atomic reservation invariants:
--   1. Table `public.admin_deletion_reservations` tracks in-progress deletions
--      for active non-banned admins (`user_id` PK -> `public.profiles(id) ON DELETE CASCADE`).
--      RLS is enabled with ZERO client policies and ALL table privileges are
--      revoked from PUBLIC, anon, and authenticated (service_role only).
--   2. Every reservation RPC acquires `pg_advisory_xact_lock(hashtextextended('rhyvia:admin_deletion_guard', 0))`
--      so concurrent reservations, in-flight transitions, releases, and finalizations
--      serialize strictly at the PostgreSQL transaction level.
--   3. For active non-banned admins, reservation succeeds ONLY when `(A - R) > 1`,
--      where `A` is active non-banned admins and `R` is other active non-banned
--      admins holding an active reservation (`reserved` or `deleting_auth`).
--   4. Two-phase reservation states:
--      - `reserved`: pre-irreversible phase (storage/outbox/push cleanup) with
--        bounded TTL (`expires_at`, default 900s, clamped [60, 3600]) so crashed
--        pre-delete attempts recover automatically without leaking slots.
--      - `deleting_auth`: entered atomically immediately before `auth.admin.deleteUser`
--        (re-verifying lease validity and `(A - R) > 1`). NEVER auto-expired and
--        NEVER released by `release_admin_account_deletion_reservation()`, so an
--        ambiguous `deleteAuthUser` failure retains protection until deletion
--        cascades (`ON DELETE CASCADE`), the same admin retries idempotently, or
--        explicit finalization completes.
--   5. Ordinary users, moderators, banned admins, and missing profiles bypass
--      reservation (`allowed = true, reserved = false`) and continue to self-delete.
--   6. All 4 RPCs are `SECURITY DEFINER`, pin `search_path = public, extensions, pg_temp`,
--      revoke EXECUTE from PUBLIC/anon/authenticated, grant EXECUTE only to
--      `service_role`, and enforce an internal database-execution-role guard.
--
-- Paired rollback: supabase/rollbacks/20261208_gate_e_atomic_admin_delete_reservation_down.sql
-- =============================================================================

BEGIN;

SET search_path = public, extensions;

CREATE TABLE IF NOT EXISTS public.admin_deletion_reservations (
  user_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved', 'deleting_auth')),
  reserved_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_admin_deletion_reservations_status_expires
  ON public.admin_deletion_reservations (status, expires_at);

ALTER TABLE public.admin_deletion_reservations ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.admin_deletion_reservations FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.admin_deletion_reservations TO service_role;

-- -----------------------------------------------------------------------------
-- RPC 1: reserve_admin_account_deletion
-- Atomically checks active admin count minus other active reservations and
-- reserves a deletion slot for an active non-banned admin (`A - R > 1`).
-- Idempotent for retries by the same admin while still enforcing `A - R > 1`.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.reserve_admin_account_deletion(
  p_user_id uuid,
  p_ttl_seconds integer DEFAULT 900
)
RETURNS TABLE (
  allowed boolean,
  reserved boolean,
  idempotent boolean,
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
  v_active_admins integer := 0;
  v_other_reserved integer := 0;
  v_existing_status text := NULL;
BEGIN
  IF NOT (
    v_active_role = 'service_role'
    OR (v_active_role IN ('none', 'postgres', 'supabase_admin') AND session_user IN ('postgres', 'supabase_admin'))
  ) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;

  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'USER_ID_REQUIRED: p_user_id must not be NULL.'
      USING ERRCODE = '22023';
  END IF;

  -- Serialize all admin deletion reservation checks & transitions transaction-wide.
  PERFORM pg_advisory_xact_lock(hashtextextended('rhyvia:admin_deletion_guard', 0));

  -- Expire ONLY stale pre-delete ('reserved') leases.
  -- NEVER auto-expire 'deleting_auth' rows because Auth deletion outcome may be ambiguous.
  DELETE FROM public.admin_deletion_reservations
   WHERE status = 'reserved'
     AND expires_at <= now();

  SELECT p.role, p.is_banned
    INTO v_profile
    FROM public.profiles p
   WHERE p.id = p_user_id;

  -- Ordinary users, moderators, banned admins, and already-deleted profiles do not require a slot.
  IF NOT FOUND OR v_profile.role <> 'admin' OR v_profile.is_banned THEN
    DELETE FROM public.admin_deletion_reservations
     WHERE user_id = p_user_id
       AND status = 'reserved';
    RETURN QUERY SELECT true, false, false, NULL::text, 0, 0, 'not_active_admin'::text;
    RETURN;
  END IF;

  SELECT count(*)::integer
    INTO v_active_admins
    FROM public.profiles p
   WHERE p.role = 'admin'
     AND p.is_banned = false;

  SELECT count(*)::integer
    INTO v_other_reserved
    FROM public.admin_deletion_reservations r
    JOIN public.profiles p ON p.id = r.user_id
   WHERE r.user_id <> p_user_id
     AND p.role = 'admin'
     AND p.is_banned = false;

  SELECT r.status
    INTO v_existing_status
    FROM public.admin_deletion_reservations r
   WHERE r.user_id = p_user_id;

  -- Enforce strict invariant: (A - R) > 1 so at least 1 unreserved active admin always remains.
  IF (v_active_admins - v_other_reserved) <= 1 THEN
    IF v_existing_status = 'reserved' THEN
      DELETE FROM public.admin_deletion_reservations
       WHERE user_id = p_user_id
         AND status = 'reserved';
      v_existing_status := NULL;
    END IF;
    RETURN QUERY SELECT false, false, false, v_existing_status, v_active_admins, v_other_reserved, 'sole_admin_blocked'::text;
    RETURN;
  END IF;

  -- Idempotent retry by the same admin: reuse existing reservation without double-counting.
  IF v_existing_status IS NOT NULL THEN
    UPDATE public.admin_deletion_reservations
       SET updated_at = now(),
           expires_at = CASE
             WHEN status = 'reserved' THEN now() + make_interval(secs => v_ttl)
             ELSE expires_at
           END
     WHERE user_id = p_user_id;
    RETURN QUERY SELECT true, true, true, v_existing_status, v_active_admins, v_other_reserved, 'reservation_reused'::text;
    RETURN;
  END IF;

  INSERT INTO public.admin_deletion_reservations (user_id, status, reserved_at, updated_at, expires_at)
  VALUES (p_user_id, 'reserved', now(), now(), now() + make_interval(secs => v_ttl));

  RETURN QUERY SELECT true, true, false, 'reserved'::text, v_active_admins, v_other_reserved, 'reserved'::text;
END;
$$;

REVOKE ALL ON FUNCTION public.reserve_admin_account_deletion(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_admin_account_deletion(uuid, integer) TO service_role;

-- -----------------------------------------------------------------------------
-- RPC 2: mark_admin_deletion_in_flight
-- Atomically promotes a valid reservation to 'deleting_auth' right before
-- calling auth.admin.deleteUser(), re-verifying lease validity and (A - R) > 1.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mark_admin_deletion_in_flight(
  p_user_id uuid
)
RETURNS TABLE (
  updated boolean,
  reservation_status text,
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
  v_active_admins integer := 0;
  v_other_reserved integer := 0;
BEGIN
  IF NOT (
    v_active_role = 'service_role'
    OR (v_active_role IN ('none', 'postgres', 'supabase_admin') AND session_user IN ('postgres', 'supabase_admin'))
  ) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;

  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'USER_ID_REQUIRED: p_user_id must not be NULL.'
      USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('rhyvia:admin_deletion_guard', 0));

  -- Expire stale pre-delete leases before verifying caller's reservation.
  DELETE FROM public.admin_deletion_reservations
   WHERE status = 'reserved'
     AND expires_at <= now();

  SELECT p.role, p.is_banned
    INTO v_profile
    FROM public.profiles p
   WHERE p.id = p_user_id;

  IF NOT FOUND OR v_profile.role <> 'admin' OR v_profile.is_banned THEN
    DELETE FROM public.admin_deletion_reservations
     WHERE user_id = p_user_id
       AND status = 'reserved';
    RETURN QUERY SELECT true, NULL::text, 'not_active_admin'::text;
    RETURN;
  END IF;

  SELECT r.status, r.expires_at
    INTO v_reservation
    FROM public.admin_deletion_reservations r
   WHERE r.user_id = p_user_id;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, NULL::text, 'reservation_missing_or_expired'::text;
    RETURN;
  END IF;

  SELECT count(*)::integer
    INTO v_active_admins
    FROM public.profiles p
   WHERE p.role = 'admin'
     AND p.is_banned = false;

  SELECT count(*)::integer
    INTO v_other_reserved
    FROM public.admin_deletion_reservations r
    JOIN public.profiles p ON p.id = r.user_id
   WHERE r.user_id <> p_user_id
     AND p.role = 'admin'
     AND p.is_banned = false;

  IF (v_active_admins - v_other_reserved) <= 1 THEN
    IF v_reservation.status = 'reserved' THEN
      DELETE FROM public.admin_deletion_reservations
       WHERE user_id = p_user_id
         AND status = 'reserved';
    END IF;
    RETURN QUERY SELECT false, NULL::text, 'sole_admin_blocked'::text;
    RETURN;
  END IF;

  UPDATE public.admin_deletion_reservations
     SET status = 'deleting_auth',
         updated_at = now()
   WHERE user_id = p_user_id;

  RETURN QUERY SELECT true, 'deleting_auth'::text, 'deleting_auth'::text;
END;
$$;

REVOKE ALL ON FUNCTION public.mark_admin_deletion_in_flight(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mark_admin_deletion_in_flight(uuid) TO service_role;

-- -----------------------------------------------------------------------------
-- RPC 3: release_admin_account_deletion_reservation
-- Releases a pre-delete ('reserved') slot after a definitive failure BEFORE
-- auth.admin.deleteUser(). Refuses to drop 'deleting_auth' reservations so
-- ambiguous auth deletion outcomes stay protected fail-closed.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.release_admin_account_deletion_reservation(
  p_user_id uuid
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
  v_status text := NULL;
BEGIN
  IF NOT (
    v_active_role = 'service_role'
    OR (v_active_role IN ('none', 'postgres', 'supabase_admin') AND session_user IN ('postgres', 'supabase_admin'))
  ) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;

  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'USER_ID_REQUIRED: p_user_id must not be NULL.'
      USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('rhyvia:admin_deletion_guard', 0));

  SELECT r.status
    INTO v_status
    FROM public.admin_deletion_reservations r
   WHERE r.user_id = p_user_id;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 'not_found'::text;
    RETURN;
  END IF;

  IF v_status = 'deleting_auth' THEN
    RETURN QUERY SELECT false, 'in_flight_retained'::text;
    RETURN;
  END IF;

  DELETE FROM public.admin_deletion_reservations
   WHERE user_id = p_user_id
     AND status = 'reserved';

  RETURN QUERY SELECT true, 'released'::text;
END;
$$;

REVOKE ALL ON FUNCTION public.release_admin_account_deletion_reservation(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.release_admin_account_deletion_reservation(uuid) TO service_role;

-- -----------------------------------------------------------------------------
-- RPC 4: finalize_admin_account_deletion_reservation
-- Idempotently clears any remaining reservation row after confirmed Auth user
-- deletion (complementing ON DELETE CASCADE from profiles).
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.finalize_admin_account_deletion_reservation(
  p_user_id uuid
)
RETURNS TABLE (
  finalized boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_active_role text := COALESCE(current_setting('role', true), '');
BEGIN
  IF NOT (
    v_active_role = 'service_role'
    OR (v_active_role IN ('none', 'postgres', 'supabase_admin') AND session_user IN ('postgres', 'supabase_admin'))
  ) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;

  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'USER_ID_REQUIRED: p_user_id must not be NULL.'
      USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('rhyvia:admin_deletion_guard', 0));

  DELETE FROM public.admin_deletion_reservations
   WHERE user_id = p_user_id;

  RETURN QUERY SELECT true;
END;
$$;

REVOKE ALL ON FUNCTION public.finalize_admin_account_deletion_reservation(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finalize_admin_account_deletion_reservation(uuid) TO service_role;

-- -----------------------------------------------------------------------------
-- Trigger Guard: guard_last_active_admin_mutation
-- Serializes admin ban/demotion updates on public.profiles against in-flight
-- admin account deletions under the same transaction advisory lock so concurrent
-- set_user_ban() or admin role demotion can never leave zero unreserved active
-- admins.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.guard_last_active_admin_mutation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_other_active_admins integer := 0;
  v_other_reserved integer := 0;
BEGIN
  IF OLD.role = 'admin' AND OLD.is_banned = false
     AND (NEW.role <> 'admin' OR NEW.is_banned = true) THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('rhyvia:admin_deletion_guard', 0));

    DELETE FROM public.admin_deletion_reservations
     WHERE status = 'reserved'
       AND expires_at <= now();

    SELECT count(*)::integer
      INTO v_other_active_admins
      FROM public.profiles p
     WHERE p.id <> OLD.id
       AND p.role = 'admin'
       AND p.is_banned = false;

    SELECT count(*)::integer
      INTO v_other_reserved
      FROM public.admin_deletion_reservations r
      JOIN public.profiles p ON p.id = r.user_id
     WHERE r.user_id <> OLD.id
       AND p.role = 'admin'
       AND p.is_banned = false;

    IF (v_other_active_admins - v_other_reserved) < 1 THEN
      RAISE EXCEPTION 'SOLE_ADMIN_BLOCKED: Cannot ban or demote the last unreserved active admin.'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_last_active_admin_mutation() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.guard_last_active_admin_mutation() TO service_role;

DROP TRIGGER IF EXISTS trg_profiles_guard_last_active_admin_mutation ON public.profiles;
CREATE TRIGGER trg_profiles_guard_last_active_admin_mutation
  BEFORE UPDATE OF role, is_banned ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_last_active_admin_mutation();

COMMIT;
