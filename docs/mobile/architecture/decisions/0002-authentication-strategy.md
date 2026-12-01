# ADR-0002: Mobile Authentication, PKCE OAuth & Secure Token Storage

- **Status:** Proposed (Pending Approval)
- **Date:** 2026-12-01
- **Deciders:** RHYVIA Engineering
- **Related Docs:** [SECURITY_AND_PRIVACY.md](../../SECURITY_AND_PRIVACY.md), [BACKEND_READINESS.md](../../BACKEND_READINESS.md) (`CAP-1`, `CAP-7`), [02-auth-session-lifecycle.md](../diagrams/02-auth-session-lifecycle.md)

---

## Context

RHYVIA uses Supabase Auth with email/password plus Discord and Google OAuth. The web app relies on HTTP cookies managed by `@supabase/ssr` and `proxy.ts`. Native Android and Apple apps cannot share browser cookies, must survive cold restarts securely without leaking refresh tokens, must never use embedded WebViews for OAuth (blocked by Google OAuth policy and insecure), and must comply with Google Play & Apple App Store account-deletion mandates.

## Decision

1. **Auth Protocol:** Use official Supabase Auth SDKs (`supabase-kt` / `supabase-swift`) with **OAuth 2.0 Authorization Code Flow + PKCE** via system browser sessions:
   - **Android:** Chrome Custom Tabs (`androidx.browser:browser`) returning to App Links (`https://rhyvia.app/auth/callback`, staging `https://staging.rhyvia.app/auth/callback`) with fallback custom scheme (`rhyvia://auth/callback`).
   - **Apple:** `ASWebAuthenticationSession` (ephemeral/shared system sheet) returning to Universal Links (`https://rhyvia.app/auth/callback`) / `rhyvia://auth/callback`.
2. **Secure Local Token Storage:**
   - **Android:** **Jetpack DataStore (Preferences/Proto) encrypted with Google Tink (`tink-android`)** using an Android Keystore-backed master key (`AES256-GCM`). Explicitly reject deprecated `androidx.security:security-crypto` (`EncryptedSharedPreferences`). Set `allowBackup="false"` and explicit `dataExtractionRules` excluding session files.
   - **Apple:** **Apple Keychain** with `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly` (never synced to iCloud Keychain, never stored in `UserDefaults`).
3. **Guest Mode & Account Lifecycle:**
   - Unauthenticated guest browsing is supported across Map, Games, Songs, Venue Detail, and Forum read paths (matching public RLS read policies).
   - Authenticated writes prompt clean sign-in.
   - In-app **Account Deletion** (`POST /functions/v1/account-delete`) and **Data Export** (`GET /functions/v1/account-export`) run via authenticated Supabase Edge Functions holding `service_role` strictly server-side, followed by full local token + cache wipe.

## Alternatives Considered

| Alternative | Why Rejected |
| :--- | :--- |
| **Custom Next.js JWT/Cookie Auth Proxy** | Duplicates Supabase Auth token rotation, adds a single point of failure, and complicates direct Supabase Storage/PostgREST RLS calls. |
| **`androidx.security:security-crypto` (`EncryptedSharedPreferences`)** | Officially deprecated by Jetpack in 2025/2026; DataStore + Tink is Google's recommended replacement and has zero native `.so` dependencies. |
| **Embedded WebView for Discord/Google OAuth** | Explicitly blocked by Google OAuth (`disallowed_useragent`) and exposes user credentials to app host code. |
| **Store tokens in `UserDefaults` / plain `SharedPreferences`** | Fails mobile security baseline; tokens readable on rooted/jailbroken devices or device backups. |

## Consequences

- Zero secrets or `service_role` keys ever ship in mobile binaries.
- Requires `CAP-7` (`/.well-known/apple-app-site-association`, `/.well-known/assetlinks.json`, Supabase Redirect URL allowlist) and `CAP-1` (Account Deletion Edge Function) in Milestone `M0`.
- Requires graceful Keystore-corruption fallback on legacy Android 8–9 OEM devices (clear corrupted keyset and prompt re-login cleanly instead of crash-looping).

## Maintenance Implications

- Keep `proxy.ts` in `maimap` excluding `/.well-known/*` from redirects.
- Rotate OAuth provider client secrets only in Supabase Auth settings; mobile apps never embed OAuth client secrets.
