-- =============================================================================
-- RHYVIA Paired Down-Migration: 202612080001 Gate E Atomic Admin Deletion Guard
-- =============================================================================
-- Reverts 202612080001_gate_e_atomic_admin_delete_reservation.sql cleanly and
-- idempotently. Deploy the previous account-delete Edge Function revision BEFORE
-- applying this rollback if downgrading an active environment.
-- =============================================================================

BEGIN;

DROP TRIGGER IF EXISTS trg_profiles_guard_last_active_admin_mutation ON public.profiles;

DO $$
BEGIN
  IF to_regprocedure('public.guard_last_active_admin_mutation()') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.guard_last_active_admin_mutation() FROM PUBLIC, anon, authenticated;
  END IF;
  IF to_regprocedure('public.finalize_admin_account_deletion_reservation(uuid)') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.finalize_admin_account_deletion_reservation(uuid) FROM PUBLIC, anon, authenticated;
  END IF;
  IF to_regprocedure('public.release_admin_account_deletion_reservation(uuid)') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.release_admin_account_deletion_reservation(uuid) FROM PUBLIC, anon, authenticated;
  END IF;
  IF to_regprocedure('public.mark_admin_deletion_in_flight(uuid)') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.mark_admin_deletion_in_flight(uuid) FROM PUBLIC, anon, authenticated;
  END IF;
  IF to_regprocedure('public.reserve_admin_account_deletion(uuid, integer)') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.reserve_admin_account_deletion(uuid, integer) FROM PUBLIC, anon, authenticated;
  END IF;
  IF to_regclass('public.admin_deletion_reservations') IS NOT NULL THEN
    REVOKE ALL ON TABLE public.admin_deletion_reservations FROM PUBLIC, anon, authenticated;
  END IF;
END;
$$;

DROP FUNCTION IF EXISTS public.guard_last_active_admin_mutation();
DROP FUNCTION IF EXISTS public.finalize_admin_account_deletion_reservation(uuid);
DROP FUNCTION IF EXISTS public.release_admin_account_deletion_reservation(uuid);
DROP FUNCTION IF EXISTS public.mark_admin_deletion_in_flight(uuid);
DROP FUNCTION IF EXISTS public.reserve_admin_account_deletion(uuid, integer);

DROP INDEX IF EXISTS public.idx_admin_deletion_reservations_status_expires;
DROP TABLE IF EXISTS public.admin_deletion_reservations;

COMMIT;
