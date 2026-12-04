# Security, Privacy & Community Safety Architecture

**Core Invariant:** Client-side checks are UX helpers only. Every security boundary — authentication, role checks, ban enforcement, rate limits, column immutability, and Storage folder ownership — is enforced on the RHYVIA backend (PostgreSQL RLS, `SECURITY DEFINER` RPCs, and Edge Functions).

---

## 1. Practical Threat Model (Brief §10.2 & Prompt §12)

| # | Threat | Attack Vector | Backend Mitigation (Authoritative) | Mobile Client Mitigation |
| :-: | :--- | :--- | :--- | :--- |
| 1 | **Auth token theft** | Rooted/jailbroken device filesystem read, backup extraction, or log scraping | Short-lived Supabase JWTs (1h default) + rotating refresh tokens + global session revocation (`scope: 'global'`) | Store tokens exclusively in **Android Tink + DataStore (Keystore master key)** and **Apple Keychain (`ThisDeviceOnly`)**; exclude from cloud/ADB backups (`android:allowBackup="false"`); never log tokens or Authorization headers. |
| 2 | **Session fixation / OAuth hijack** | Malicious app intercepts custom URL scheme `rhyvia://` | Supabase Auth enforces **PKCE (S256)** + strict Redirect URL allowlist | Prefer **Verified App Links (`https://`)** and **Universal Links (`applinks:`)** over raw custom schemes; use Chrome Custom Tabs (Android) & `ASWebAuthenticationSession` (Apple) — never embedded WebViews for OAuth. |
| 3 | **Unauthorized moderator/admin action** | Modified mobile binary calls moderation RPCs directly | Every mod RPC validates `is_mod_or_admin()` / `is_admin()` inside PostgreSQL (`SET search_path = public, extensions`); `guard_profile_update()` prevents role/ban self-elevation | UI hides `/mod` controls for regular users as UX hygiene only; handles `403/FORBIDDEN` cleanly if role is revoked mid-session. |
| 4 | **Account takeover** | Credential stuffing, weak password, unverified email change | Supabase Auth rate limits + password min-length (8–128 chars) + email confirmation + global sign-out | Prompt fresh re-authentication before password change, identity unlink, or account deletion; never cache raw passwords. |
| 5 | **Forum abuse & spam flooding** | Automated PostgREST `INSERT` loop bypassing web UI | **M0 Requirement (`CAP-2`):** PostgreSQL `BEFORE INSERT` rate-limit triggers on `forum_threads`, `forum_posts`, and `problem_reports` + `is_not_banned()` RLS | Disable submit button while in-flight; display server `RATE_LIMITED` cooldown cleanly. |
| 6 | **Malicious UGC (XSS / phishing / bad URLs)** | Script tags, `javascript:` links, or credentialed URLs in forum Markdown or report/venue fields | DB `CHECK` constraints enforce HTTPS-only URLs (`media_url`, `website_url`, `youtube_url`); `venue_photos` and `problem_reports` reject non-HTTPS | Render Markdown natively via AST (CommonMark → Compose `AnnotatedString` / SwiftUI `AttributedString`); **zero WebView HTML execution**; allowlist `https://` links only and confirm external navigation when ambiguous. |
| 7 | **API abuse & geocoder amplification** | Rapid autocomplete requests hitting `photon.komoot.io` | `app/api/geocode/route.ts` enforces 30 req/min/IP + 5-min LRU cache + 4s timeout (upgrade to shared KV limiter before high mobile volume) | Debounce search inputs (`350ms`), min 2 chars, cancel superseded requests automatically. |
| 8 | **Location & media privacy exposure** | Continuous GPS tracking or leaking EXIF GPS metadata from user photos | Backend never persists user GPS coordinates; `search_nearby_venues` processes `(lat, lng)` transiently without logging | Request foreground `When In Use` location **only when user taps Nearby**; support approximate accuracy; **strip EXIF/GPS metadata** from uploaded venue & report photos client-side before Storage upload. |
| 9 | **Duplicate / replayed submissions** | Flaky arcade cellular connection drops response after DB commit | **M0 Requirement (`CAP-3`):** Per-user `UNIQUE (user_id, client_request_id)` partial index on reports, change requests, threads, and posts | Generate a fresh UUID per draft; reuse same UUID on retry; clear UUID only after server confirmation. |
| 10 | **Modified mobile client** | Tampered APK/IPA sending invalid payloads or oversized files | Postgres `CHECK` constraints, `guard_*` immutability triggers, and Supabase Storage bucket MIME/size limits (8 MB / 25 MB) + folder RLS (`{auth.uid()}/...`) | Enable R8 obfuscation on Android release; do not rely on client obfuscation or Play Integrity/App Attest as authorization (treat them strictly as optional anti-abuse signals if ever added later). |
| 11 | **Third-party SDK supply-chain & tracking risk** | Compromised or telemetry-heavy SDKs | Minimal dependency policy | Zero ad/tracking SDKs; lockfile pinning (`libs.versions.toml` + `Package.resolved`); CI dependency vulnerability scanning + secret scanning; accurate Apple `PrivacyInfo.xcprivacy` and Google Play Data Safety declarations. |

---

## 2. Privacy & User Data Lifecycle (Brief §10.3 & Store Compliance)

1. **In-App Account Deletion (`CAP-1` — Mandatory for Store Approval):**
   - Accessible under **Profile → Security → Delete Account** in both Android and Apple apps (and on Web for Google Play's required web deletion URL).
   - Flow: Explain what is deleted vs. anonymized → require explicit `"DELETE"` confirmation + fresh session check → invoke `POST /functions/v1/account-delete` → clear local Keychain/DataStore, Room/SwiftData cache, image cache, and unregister push token → route to guest Map view.
   - **Data Retention Policy Proposal (for owner approval):** Delete `auth.users`, `profiles`, `device_push_tokens`, `notifications`, `forum_votes`, and user-uploaded files in `venue-media`/`report-media` (or replace `uploaded_by`/`reporter_id` references with `NULL` / anonymized `"deleted_user"` where immutable `venue_revisions` audit history must remain intact).
2. **Personal Data Export (`CAP-1`):**
   - **Profile → Security → Export My Data** calls `GET /functions/v1/account-export` and triggers native OS share/save sheet (`ACTION_CREATE_DOCUMENT` on Android, `ShareLink`/`UIDocumentPickerViewController` on iOS) for the downloaded JSON archive.
3. **Location Privacy Rules (Brief §10.4):**
   - Never ask for location permission on onboarding or cold launch.
   - Show an in-app rationale sheet before the OS prompt explaining that GPS is used solely to sort nearby arcades and is never saved or shared.
   - Never request background location (`ACCESS_BACKGROUND_LOCATION` / `Always`).
   - Manual city/district search (`/api/geocode`) and free map panning work identically when location is denied.
4. **Telemetry & Diagnostics Privacy (Brief §15):**
   - Structured logs strip emails, JWTs, passwords, precise `(lat, lng)` coordinates, and private account metadata.
   - Crash/error reporting (if enabled via privacy-conscious provider such as self-hosted/EU Sentry or native Play Vitals + Xcode Organizer) collects strictly stack traces, OS/device/ABI version, and app version — zero PII, zero ad identifiers (`IDFA`/`AAID`).

---

## 3. Moderation Audit Trail Limitation & Initial-Release Policy (M7.5 / Gate C — Option A)

- **Covered Server-Maintained Audit Sources:** `venue_revisions` (immutable revision log), `venue_change_requests` (`reviewed_by`, `reviewed_at`, `review_note`), `problem_reports` (`resolved_by`, `resolved_at`, `resolution_note`), and `content_flags` (`resolved_by`, `resolved_at`).
- **Documented Initial-Release Limitation:** Standalone `forum_threads` (`is_pinned`, `is_locked`, `is_hidden`) and `forum_posts` (`is_hidden`) moderation updates are server-authorized (`trg_forum_threads_guard_update`, `trg_forum_posts_guard_update`, and `is_mod_or_admin()`), but do **not** currently write to a dedicated immutable `moderation_logs` table (no actor ID or before/after boolean diff is persisted).
- **Mandatory Operational Control (Option A):** Restrict initial moderation privileges strictly to trusted **administrators**. Do **not** delegate forum pin/lock/hide privileges to community moderators until Option B — a server-controlled, trigger-written, immutable `public.moderation_logs` migration with zero client write grants — is approved under Gate C and deployed.
