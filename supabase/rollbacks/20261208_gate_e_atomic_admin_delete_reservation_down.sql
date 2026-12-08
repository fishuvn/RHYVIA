-- =============================================================================
-- RHYVIA Paired Down-Migration: 202612080001 Gate E Atomic Account Deletion Guard
-- =============================================================================
-- Reverts 202612080001_gate_e_atomic_admin_delete_reservation.sql cleanly and
-- idempotently.
--
-- SECURITY & OPERATIONAL WARNINGS (READ BEFORE EXECUTING):
--   1. DO NOT execute this rollback while any account deletion may still be in
--      flight: check `SELECT count(*) FROM public.account_deletion_reservations;`
--      and confirm ZERO rows remain (and quiesce `account-delete` traffic) before
--      dropping reservation state.
--   2. Redeploy the previous `account-delete` Edge Function revision BEFORE
--      dropping these RPCs so live requests do not fail with missing-function
--      errors — AND note that reverting to the previous Edge Function revision
--      reintroduces the pre-PR#17 last-admin concurrency vulnerability until a
--      replacement atomic guard is deployed.
--   3. Never run rollback drills against the shared production-impacting
--      Supabase project (`dfngybicrsbgbdwcefin`).
-- =============================================================================

BEGIN;

DROP TRIGGER IF EXISTS trg_media_objects_0_acquire_admin_deletion_guard_lock_del ON public.media_objects;
DROP TRIGGER IF EXISTS trg_profiles_guard_last_active_admin_delete ON public.profiles;
DROP TRIGGER IF EXISTS trg_profiles_z_guard_last_active_admin_mutation ON public.profiles;
DROP TRIGGER IF EXISTS trg_profiles_guard_last_active_admin_mutation ON public.profiles;
DROP TRIGGER IF EXISTS trg_profiles_0_acquire_admin_deletion_guard_lock_del ON public.profiles;
DROP TRIGGER IF EXISTS trg_profiles_0_acquire_admin_deletion_guard_lock_upd ON public.profiles;

DO $$
BEGIN
  IF to_regprocedure('public.acquire_admin_deletion_guard_lock()') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.acquire_admin_deletion_guard_lock() FROM PUBLIC, anon, authenticated;
  END IF;
  IF to_regprocedure('public.guard_last_active_admin_delete()') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.guard_last_active_admin_delete() FROM PUBLIC, anon, authenticated;
  END IF;
  IF to_regprocedure('public.guard_last_active_admin_mutation()') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.guard_last_active_admin_mutation() FROM PUBLIC, anon, authenticated;
  END IF;
  IF to_regprocedure('public.recover_stale_account_deletion_reservation(uuid, uuid, integer)') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.recover_stale_account_deletion_reservation(uuid, uuid, integer) FROM PUBLIC, anon, authenticated;
  END IF;
  IF to_regprocedure('public.finalize_account_deletion_reservation(uuid, uuid)') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.finalize_account_deletion_reservation(uuid, uuid) FROM PUBLIC, anon, authenticated;
  END IF;
  IF to_regprocedure('public.release_account_deletion_reservation(uuid, uuid)') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.release_account_deletion_reservation(uuid, uuid) FROM PUBLIC, anon, authenticated;
  END IF;
  IF to_regprocedure('public.mark_account_deletion_in_flight(uuid, uuid)') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.mark_account_deletion_in_flight(uuid, uuid) FROM PUBLIC, anon, authenticated;
  END IF;
  IF to_regprocedure('public.reserve_account_deletion(uuid, integer)') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.reserve_account_deletion(uuid, integer) FROM PUBLIC, anon, authenticated;
  END IF;
  IF to_regclass('public.account_deletion_reservations') IS NOT NULL THEN
    REVOKE ALL ON TABLE public.account_deletion_reservations FROM PUBLIC, anon, authenticated;
  END IF;
END;
$$;

DROP FUNCTION IF EXISTS public.acquire_admin_deletion_guard_lock();
DROP FUNCTION IF EXISTS public.guard_last_active_admin_delete();
DROP FUNCTION IF EXISTS public.guard_last_active_admin_mutation();
DROP FUNCTION IF EXISTS public.recover_stale_account_deletion_reservation(uuid, uuid, integer);
DROP FUNCTION IF EXISTS public.finalize_account_deletion_reservation(uuid, uuid);
DROP FUNCTION IF EXISTS public.release_account_deletion_reservation(uuid, uuid);
DROP FUNCTION IF EXISTS public.mark_account_deletion_in_flight(uuid, uuid);
DROP FUNCTION IF EXISTS public.reserve_account_deletion(uuid, integer);

DROP INDEX IF EXISTS public.idx_account_deletion_reservations_status_expires;
DROP TABLE IF EXISTS public.account_deletion_reservations;

COMMIT;
