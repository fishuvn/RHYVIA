-- =============================================================================
-- RHYVIA M0 Security Hardening — Paired Rollback (NOT RECOMMENDED FOR PROD)
-- =============================================================================
-- WARNING:
--   202612020002_harden_rpc_execute_grants.sql fixes a CRITICAL/HIGH Supabase
--   default-privilege exposure where `anon` and `authenticated` retained EXECUTE
--   on service-only SECURITY DEFINER RPCs.
--
--   Do NOT re-grant `anon` or `authenticated` on service-only RPCs in any
--   internet-facing environment. This paired script intentionally refuses to
--   re-open unauthorized grants and acts as a safe ACL-assertion no-op.
-- =============================================================================

SET search_path = public, extensions;

-- Keep least-privilege EXECUTE revocations intact even if internal guards are
-- temporarily reverted during incident diagnosis.
REVOKE ALL ON FUNCTION public.claim_notification_deliveries(integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_notification_deliveries(integer, integer) TO service_role;

REVOKE ALL ON FUNCTION public.complete_notification_delivery(uuid, text, text, timestamptz, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_notification_delivery(uuid, text, text, timestamptz, boolean) TO service_role;

REVOKE ALL ON FUNCTION public.enqueue_notification(uuid, uuid, text, text, text, text, text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enqueue_notification(uuid, uuid, text, text, text, text, text, uuid, text) TO service_role;

REVOKE ALL ON FUNCTION public.consume_rate_limit(uuid, text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_rate_limit(uuid, text, integer, integer) TO service_role;
