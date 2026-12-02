# App-Link & Universal-Link Association Readiness (`M7.9`)

> **Verification Status:** **BLOCKED ON REAL SIGNING IDENTITIES (NOT VERIFIED IN PRODUCTION).**
> Both `public/.well-known/assetlinks.json` and `public/.well-known/apple-app-site-association` are structurally valid JSON and served publicly with `Content-Type: application/json; charset=utf-8`, but currently retain **safe non-claiming placeholders** because real release signing identities are not yet provisioned. Never fabricate fingerprints or Team IDs.

---

## 1. Android Digital Asset Links (`/.well-known/assetlinks.json`)

| Environment | Application ID (`package_name`) | Required SHA-256 Certificate Fingerprint Format | Current Status |
| :--- | :--- | :--- | :--- |
| Production | `app.rhyvia.android` | Uppercase 32-byte colon-separated hex (`^([A-F0-9]{2}:){31}[A-F0-9]{2}$`) from Google Play App Signing / release upload keystore | **MISSING** (`REPLACE_WITH_ANDROID_RELEASE_SHA256_FINGERPRINT`) |
| Staging | `app.rhyvia.android.staging` | Uppercase 32-byte colon-separated hex from dedicated staging signing keystore (separate from production) | **MISSING** (not yet added) |

- **Required relation:** `["delegate_permission/common.handle_all_urls"]`
- **Required namespace:** `"android_app"`
- **Validation command (once real keystore exists):**
  ```bash
  keytool -list -v -keystore <keystore.jks> -alias <alias> | grep SHA256
  ```
- **Guardrail:** `lib/mobile/well-known.ts` (`validateAssetLinksDocument(doc, 'production')`) explicitly **fails** if any `REPLACE_WITH_*` placeholder or malformed SHA-256 string remains.

---

## 2. Apple Universal Links (`/.well-known/apple-app-site-association`)

| Environment | Bundle Identifier | Required Apple App ID Format | Current Status |
| :--- | :--- | :--- | :--- |
| Production | `app.rhyvia.apple` | `<10-char Team ID>.app.rhyvia.apple` (`^[A-Z0-9]{10}\.app\.rhyvia\.apple$`) | **MISSING** (`REPLACE_WITH_APPLE_TEAM_ID.app.rhyvia.apple`) |
| Staging | `app.rhyvia.apple.staging` | `<10-char Team ID>.app.rhyvia.apple.staging` | **MISSING** (not yet added) |

- **Associated-domain paths declared:**
  - `/auth/callback*`
  - `/auth/reset-password*`
  - `/venues/*`
  - `/songs*`
  - `/forum/*`
  - `/profile*`
- **Webcredentials section:** mirrors `<TEAM_ID>.app.rhyvia.apple`.
- **Guardrail:** `lib/mobile/well-known.ts` (`validateAasaDocument(doc, 'production')`) explicitly **fails** if any placeholder or invalid Team ID remains.

---

## 3. Transport, Routing & Header Verification

- `next.config.ts` sets `Content-Type: application/json; charset=utf-8` and `Cache-Control: public, max-age=300` on both `/.well-known/apple-app-site-association` and `/.well-known/assetlinks.json`.
- `proxy.ts` excludes **only** those two exact files from auth middleware so OS crawlers (Google Digital Asset Links verifier & Apple AASA CDN) receive HTTP `200` with zero redirects while all other paths remain guarded.
- Verified automatically by `tests/mobile/domain-association-and-contracts.test.ts`.
- **Do not** claim App Links or Universal Links are live-verified until real signing identities are populated, deployed to the target HTTPS origin without redirects, and validated on physical Android and iOS devices.
