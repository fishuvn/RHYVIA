# ADR-0006: Shared v1.0 MVP Push Notification Architecture (Supabase + FCM + APNs)

- **Status:** Accepted (Authoritative Product Decision, 2026-12-01)
- **Date:** 2026-12-01
- **Deciders:** Product Owner & RHYVIA Engineering
- **Related Docs:** [FINAL_PRODUCT_DECISIONS.md](../../FINAL_PRODUCT_DECISIONS.md), [PUSH_NOTIFICATIONS_ARCHITECTURE.md](../../PUSH_NOTIFICATIONS_ARCHITECTURE.md), [BACKEND_READINESS.md](../../BACKEND_READINESS.md) (`CAP-6`)

---

## Context

The product owner has confirmed that **push notifications are included in RHYVIA v1.0 MVP** across both Android (`rhyvia-android/`) and Apple (`rhyvia-apple/`), served from the canonical `https://rhyvia.app` domain and shared Supabase backend. Notifications must work coherently across platforms, prevent spam/abuse, respect user preferences and privacy, never embed provider credentials in mobile apps, and keep operational complexity lean.

## Decision

1. **Single Shared Backend Pipeline in Supabase:**
   - Store notification inbox (`notifications`), per-category preferences (`notification_preferences`), device registrations (`device_push_tokens`), and internal delivery tracking (`notification_deliveries`) in PostgreSQL under strict RLS.
   - Generate notifications exclusively via PostgreSQL triggers/helpers for an **explicit v1.0 event allowlist**: `forum_reply`, `forum_mention` (<= 5 mentions/post), `venue_request_approved`, `venue_request_rejected`, `problem_report_updated`, and mandatory `account_security`.
   - Dispatch pushes via one server-side Supabase Edge Function (`dispatch-push`) calling **FCM HTTP v1** (Android) and **APNs HTTP/2 JWT** (Apple, supporting `sandbox` and `production` environments per token).
2. **Reliability & Anti-Abuse:**
   - Deduplicate/coalesce via `(recipient_id, dedupe_key)` partial unique index (e.g., max 1 push per forum thread per 5 minutes) and cap push dispatches at 15/hour per recipient while still recording in-app inbox items.
   - Retry transient `429`/`5xx` failures with exponential backoff (up to 3 attempts) and immediately delete permanently invalid/unregistered tokens (`UNREGISTERED` / APNs `410`).
3. **Client Token Hygiene:**
   - Register tokens via `register_push_token` RPC (enforces max 10 tokens/user and safely transfers ownership if a device switches accounts).
   - Delete tokens on logout, global sign-out, account deletion, and admin ban.
   - Defer OS push permission prompts until contextual opt-in or first user contribution; never gate core app usage on push permission.

## Alternatives Considered

| Alternative | Why Rejected |
| :--- | :--- |
| **Third-Party Push SaaS (OneSignal / Knock / Novu)** | Adds vendor lock-in, extra billing tier, third-party PII/token sharing, and native Android SDK bloat (extra `.so`/Play Services coupling) when RHYVIA's v1.0 event set is 6 clean Postgres-triggered events. |
| **Separate Android-only & iOS-only Notification Backends** | Violates shared-backend principle, duplicates preferences/dedupe logic, and causes inconsistent unread counts across devices. |
| **Realtime WebSocket Push Replacement** | Fails when apps are suspended/terminated on iOS and Android Doze mode. |

## Consequences

- **Positive:** Unified unread inbox across Web/Android/Apple, zero third-party push SaaS lock-in, strict RLS & preference enforcement in PostgreSQL, zero extra native Android `.so` binaries (`:core:push` wraps pure-Java FCM SDK behind an interface).
- **Negative:** Requires managing FCM service account JSON and APNs `.p8` key in Supabase secrets, plus physical Android & iPhone/iPad testing for live push verification.
- **Schedule Impact:** Notification SQL contracts and `dispatch-push` Edge Function scaffold move into **M0**; mobile Notification Center, Preferences, FCM/APNs integration, and physical push QA ship inside the **v1.0 MVP delivery window (`M5`–`M7`)**.

## Maintenance Implications

- Monitor `notification_deliveries` failure rates in staging/prod; prune old read notifications (> 90 days) and old delivery logs (> 30 days) via scheduled `pg_cron` hygiene job.
- Rotate APNs `.p8` / FCM service-account keys exclusively in Supabase secrets without requiring mobile app updates.
