# RHYVIA — Intellectual Property Audit & Safe Relicensing Preparation

**Audit Date:** 2026-12-01  
**GitHub Owner:** `fishuvn`  
**Scope:** Read-only forensic audit and relicensing preparation across three independent local Git repositories:
1. `/srv/antigravity/maimap/` (Web & Shared Backend — HEAD `8b6acfa`, 53 commits, tag `legacy-v1-backup`)
2. `/srv/antigravity/rhyvia-android/` (Native Android — HEAD `8587f21`, 1 commit)
3. `/srv/antigravity/rhyvia-apple/` (Native Apple iOS/iPadOS — HEAD `5b897ea`, 1 commit)

**Target Licensing Model (Owner Decisions):**
- **Backend / Web (`maimap`):** `AGPL-3.0-or-later` (or `AGPL-3.0-only` — legal decision noted in §11) with potential future commercial dual licensing.
- **Android (`rhyvia-android`):** `Apache-2.0`.
- **Apple (`rhyvia-apple`):** `Apache-2.0`.
- **Brand & Trademarks:** Protected separately from software copyright via `TRADEMARKS.md` and trademark filings.
- **Visibility:** Public GitHub repositories.

> **Audit Scope & Legal Disclaimer:** This report is an engineering and IP-hygiene preparation audit based on direct local repository inspection (`[VERIFIED]`), documented engineering assumptions (`[ASSUMPTION]`), and legal questions requiring review by qualified intellectual property counsel (`[REQUIRES IP LAWYER]`). It is **not** formal legal advice and does **not** modify any license, copyright header, repository setting, or Git history.

---

## 1. Executive Summary

| Repository | Current License (`[VERIFIED]`) | Target License | Local Git Authors (`[VERIFIED]`) | External Runtime Copyleft Blockers | Readiness Verdict |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`maimap`** (`8b6acfa`) | **MIT** (`LICENSE` + `README.md`; `package.json` has `"private": true`, no `"license"` field) | **AGPL-3.0** (+ future commercial dual license) | 53/53 commits by `fishuvn`; 0 `Co-Authored-By` trailers | None (all direct & transitive runtime deps are MIT/ISC/BSD/Apache/CC-BY-4.0; optional `sharp-libvips` is LGPL-3.0-or-later) | **CONDITIONAL GO** — safe prospectively **after** owner confirms sole legal ownership (no employer/contractor IP claims) & checks remote GitHub PR/contributor history |
| **`rhyvia-android`** (`8587f21`) | **None** (all-rights-reserved by default; never published) | **Apache-2.0** | 1/1 commit by `fishuvn` | None (all runtime deps Apache-2.0 / MIT / BSD-2-Clause; `junit` EPL-1.0 is test-only) | **GO (Ready on execution approval)** — add `LICENSE`, `NOTICE`, `THIRD_PARTY_NOTICES.md`, `TRADEMARKS.md`; review `META-INF/AL2.0` exclusion |
| **`rhyvia-apple`** (`5b897ea`) | **None** (all-rights-reserved by default; never published) | **Apache-2.0** | 1/1 commit by `fishuvn` | None (runtime deps MIT / BSD-2-Clause + Apple SDKs; Apache-2.0 is App Store compatible) | **GO (Ready on execution approval)** — add `LICENSE`, `NOTICE`, `THIRD_PARTY_NOTICES.md`, `TRADEMARKS.md`; audit full `Package.resolved` once resolved on macOS CI |

**Key Bottom-Line Findings:**
1. **Relicensing `maimap` from MIT to AGPL-3.0 is prospective only:** Prior public commits (`441a37e`..`76ce9fc`, including `legacy-v1-backup`) remain permanently available under MIT to anyone who already received them. Replacing `LICENSE` does **not** revoke existing MIT grants.
2. **Apache-2.0 for Android & Apple is strongly aligned with store & commercial goals:** Unlike AGPL-3.0/GPL-3.0 (which conflict with Apple App Store DRM/Terms of Service), Apache-2.0 is clean for both Google Play and the Apple App Store, grants an explicit patent license (§3), and prevents patent retaliation while keeping third-party BSD/MIT/OFL/ODbL obligations manageable.
3. **Dual licensing the backend requires a CLA before accepting external PRs:** A DCO alone does **not** grant `fishuvn` the right to relicense third-party AGPL-3.0 contributions under a proprietary/commercial license. Accepting even one un-CLA'd external PR into `maimap` will complicate or block future commercial dual licensing.
4. **Third-party rhythm-game IP & map data require explicit boundaries:** `maimap` catalogs 14 third-party commercial rhythm games (`SEGA`, `KONAMI`, `Bandai Namco`, `Andamiro`, `Marvelous`, `TAITO`), loads SIL OFL 1.1 Google Fonts, and renders OpenFreeMap/OpenStreetMap (ODbL 1.0) map data. None of those third-party assets, trademarks, or map datasets can be relicensed under AGPL-3.0 or Apache-2.0.

---

## 2. Repository Ownership Matrix (A–E File Classification)

**Important Evidentiary Warning (`[VERIFIED]` vs `[REQUIRES IP LAWYER]`):** Local Git history shows `100%` of commits across all three repositories authored and committed by `fishuvn` (`53` in `maimap`, `1` in `rhyvia-android`, `1` in `rhyvia-apple`) with `0` `Co-Authored-By` trailers. **Git author metadata alone does not prove legal copyright ownership.** Before relicensing, the owner must confirm: (a) no employer, university, or client contract claims work-for-hire or invention-assignment rights over these works; (b) no uncredited human contributor wrote substantial code; (c) no external GitHub pull requests exist on the remote `fishuvn/maimap` repository outside local `main`; and (d) how AI-assisted code generation affects copyrightability and ownership in target jurisdictions (`[REQUIRES IP LAWYER]`).

### Classification Legend
- **Class A:** Original RHYVIA work with single-owner local Git provenance (subject to owner legal-ownership attestation).
- **Class B:** Contributions/files whose ownership, provenance, or relicensing permission must be explicitly verified before relicensing.
- **Class C:** Third-party material (dependencies, fonts, map data, third-party trademarks/catalog names) that must retain original terms/notices.
- **Class D:** Generated, vendored, lockfile, or config-derived material requiring separate review or exclusion from blanket relicensing headers.
- **Class E:** Brand/trademark assets or non-public/operational materials that must **not** be relicensed under open-source code licenses without legal approval.

### 2.1 `/srv/antigravity/maimap/` (`8b6acfa`)

| File / Path Group | Class | Verified Current State | Relicensing Treatment |
| :--- | :---: | :--- | :--- |
| `app/**/*.ts(x)` (excluding `app/icon.svg`), `actions/*.ts`, `components/**/*.tsx`, `lib/**/*.ts`, `proxy.ts`, `next.config.ts`, `tests/**`, `supabase/migrations/*.sql`, `supabase/rollbacks/*.sql`, `supabase/rollback.sql`, `supabase/functions/**`, `docs/api/**`, `.github/workflows/ci.yml` | **A** *(verify B for AI/work-for-hire)* | Currently under MIT via root `LICENSE` (commits up to `76ce9fc` pushed publicly; `8b6acfa` local only). | Eligible for prospective **AGPL-3.0** once owner confirms sole legal title & zero external remote contributors. |
| `LICENSE` (root MIT file naming individual copyright holder) | **B** | MIT License, `Copyright (c) 2026 [Holder]`. | Preserve historical MIT record in `NOTICE`/changelog; replace root `LICENSE` with AGPL-3.0 **only** on prospective commits. Confirm whether copyright should remain in individual name or transfer to a legal entity. |
| `app/icon.svg` | **E** | Original geometric SVG brand mark (RHYVIA compass/pulse). | **Exclude from open-source trademark grant.** Copyright may remain reserved or restricted via `TRADEMARKS.md`; do not grant trademark rights under AGPL-3.0. |
| `supabase/seed.sql`, `lib/data/games-catalog.ts`, `lib/songs/game-presets.ts` | **A + C** | Original schema/code (**A**) containing factual references to 14 third-party game titles, 6 publishers, and `e-amusement`/`Aime` card names (**C**). | Code structure may be AGPL-3.0; third-party game/publisher trademarks & factual metadata carry explicit nominative-use & non-affiliation disclaimers (`TRADEMARKS.md`, `THIRD_PARTY_NOTICES.md`). |
| `app/layout.tsx` Google Font declarations (`Bricolage Grotesque`, `Public Sans`, `JetBrains Mono`) | **C** | Loaded via `next/font/google` (SIL OFL 1.1 fonts). | Retain SIL OFL 1.1 attribution in `THIRD_PARTY_NOTICES.md`; OFL fonts are never relicensed under AGPL-3.0. |
| Runtime map tiles & geocoder (`tiles.openfreemap.org`, `photon.komoot.io`) | **C** | OpenFreeMap styles + OpenStreetMap data (**ODbL 1.0**); Photon community geocoder. | Mandatory visible `© OpenStreetMap contributors` + OpenFreeMap attribution in UI & `THIRD_PARTY_NOTICES.md`. Not covered by RHYVIA's AGPL-3.0. |
| `package-lock.json`, `next-env.d.ts`, `tsconfig.json`, `eslint.config.mjs`, `.well-known/*` templates | **D** | Generated lockfile / framework scaffolding / domain-association templates. | Do not add blanket RHYVIA copyright headers to generated lockfiles or `next-env.d.ts`. |
| `docs/mobile/**`, `docs/superpowers/**`, `.impeccable/config.json`, `.impeccable/design.json`, untracked `.impeccable/mocks/rhyvia-landing-comp.jpg` & root `RHYVIA_MOBILE_*.md` | **B / E** | Planning docs, internal harness/design metadata, AI-generated comp image (`rhyvia-landing-comp.jpg`, untracked), untracked prompt briefs. | Review before publishing publicly: move proprietary business/operational strategy docs out of public repo; keep `.impeccable/mocks/` and root briefs untracked/private; do not ship AI-generated mock images in production without IP review. |
| `node_modules/**` (616 locked packages) | **C** | Gitignored third-party packages (MIT, Apache-2.0, ISC, BSD, MPL-2.0, LGPL-3.0-or-later, CC-BY-4.0). | Never committed; retain original licenses and include consolidated notices in `THIRD_PARTY_NOTICES.md`. |

### 2.2 `/srv/antigravity/rhyvia-android/` (`8587f21`)

| File / Path Group | Class | Verified Current State | Relicensing Treatment |
| :--- | :---: | :--- | :--- |
| `app/src/**`, `core/**/src/**` (Kotlin source, Compose UI, Room, Tink/DataStore, PKCE, unit tests), `scripts/check_elf_alignment.sh`, `.github/workflows/**`, `docs/**` | **A** *(verify B for work-for-hire/AI)* | Currently unlicensed (local commit `8587f21` only, never published). | Ready for **Apache-2.0** (`LICENSE` + `NOTICE` + optional SPDX `Apache-2.0` headers). |
| `core/network/src/test/resources/fixtures/meta.v1.json` | **A** | Copied from `maimap/docs/api/fixtures/meta.v1.json` (same owner `fishuvn`). | Safe to license under Apache-2.0 alongside `rhyvia-android` (sole owner may license identical data fixture under both Apache-2.0 and AGPL-3.0). |
| `gradle/libs.versions.toml`, `gradle-wrapper.properties`, `config/detekt/detekt.yml` | **D** | Build & linter configs referencing third-party artifacts. | Repo config files under Apache-2.0; referenced third-party artifacts retain their own licenses. |
| Future M2–M3 assets: bundled font files (SIL OFL 1.1), RHYVIA launcher icon/wordmark, OpenFreeMap/OSM map attribution | **C / E** | Not yet committed in M1. | When added: place OFL fonts under `THIRD_PARTY_NOTICES.md` (not Apache-2.0); protect RHYVIA app icon/logo under `TRADEMARKS.md` (Class **E**); display OSM ODbL attribution on map screens. |
| External Gradle dependencies (`org.maplibre.gl:android-sdk-opengl:13.7.1`, `supabase-kt:3.9.0`, Tink, Ktor, AndroidX, Hilt, JUnit) | **C** | Resolved externally at build time (never committed). | Retain original licenses (BSD-2-Clause, MIT, Apache-2.0, EPL-1.0 test-only). **Important:** `app/build.gradle.kts` excludes `/META-INF/{AL2.0,LGPL2.1}` during APK packaging, so consolidated Apache-2.0 & MapLibre BSD-2-Clause notices **must** be bundled in `THIRD_PARTY_NOTICES.md` and an in-app Open Source Licenses screen to satisfy Apache-2.0 §4(d) & BSD-2-Clause. |

### 2.3 `/srv/antigravity/rhyvia-apple/` (`5b897ea`)

| File / Path Group | Class | Verified Current State | Relicensing Treatment |
| :--- | :---: | :--- | :--- |
| `Rhyvia/App/RhyviaApp.swift`, `Packages/RhyviaKit/Sources/**`, `Packages/RhyviaKit/Tests/**`, `.github/workflows/**`, `docs/**` | **A** *(verify B for work-for-hire/AI)* | Currently unlicensed (local commit `5b897ea` only, never published). | Ready for **Apache-2.0** (`LICENSE` + `NOTICE` + optional SPDX headers). |
| `Packages/RhyviaKit/Tests/RhyviaNetworkingTests/Fixtures/meta.v1.json` | **A** | Copied from `maimap` (same owner `fishuvn`). | Safe under Apache-2.0. |
| `project.yml`, `Config/*.xcconfig`, `Rhyvia/Info.plist`, `Rhyvia/PrivacyInfo.xcprivacy`, `Rhyvia/Rhyvia.entitlements`, `.swiftlint.yml` | **D** | XcodeGen & Apple platform configuration manifests. | Keep clean of blanket license banners where plist/XML tools might strip comments; covered by root `LICENSE`. |
| External SPM packages (`supabase-swift:2.55.8`, `maplibre-gl-native-distribution:7.0.0`) + Apple SDKs | **C** | Resolved via SPM at build time (not committed). | Retain MIT (`supabase-swift`), BSD-2-Clause (`maplibre`), Apache-2.0 (transitive Swift packages), and Apple SDK terms. Audit generated `Package.resolved` on first `macos-15` CI run before public App Store release. |
| Future M2–M3 assets: bundled OFL fonts, RHYVIA AppIcon/logo, OpenFreeMap/OSM tiles | **C / E** | Not yet committed in M1. | Separate OFL notices, `TRADEMARKS.md` exclusion for AppIcon/logo, visible OSM ODbL attribution on MapLibre views. |

---

## 3. File-Level Licensing Exceptions

The following specific files and asset categories **cannot** simply be swept under a blanket RHYVIA AGPL-3.0 or Apache-2.0 grant:

1. **`maimap/app/icon.svg` (and future Android/Apple app icons & logos):** Protected as RHYVIA brand assets; governed by `TRADEMARKS.md` (explicitly carve out trademark & brand-asset rights from code licenses).
2. **`maimap/supabase/seed.sql`, `lib/data/games-catalog.ts`, `lib/songs/game-presets.ts`:** Third-party game titles, publisher names, and card-network names (`maimai DX`, `CHUNITHM`, `O.N.G.E.K.I.`, `SOUND VOLTEX`, `DanceDanceRevolution`, `beatmania IIDX`, `Taiko no Tatsujin`, `Pump It Up`, `WACCA`, `jubeat`, `pop'n music`, `GITADORA`, `GROOVE COASTER`, `DANCERUSH STARDOM`, `SEGA`, `KONAMI`, `Bandai Namco`, `Andamiro`, `Marvelous`, `TAITO`, `e-amusement`, `Aime`) belong exclusively to their respective owners and are referenced nominatively only.
3. **Google Fonts (`Bricolage Grotesque`, `Public Sans`, `JetBrains Mono`):** Governed by **SIL Open Font License 1.1 (OFL-1.1)**; must retain OFL notices and cannot be sold standalone or relicensed.
4. **OpenFreeMap / OpenStreetMap / Photon Data:** Map tile data is governed by **ODbL 1.0** (`© OpenStreetMap contributors`). User-submitted venue coordinates/notes stored in Supabase are RHYVIA community database content (governed by RHYVIA Terms of Service / UGC license, **not** automatically AGPL-3.0 source code!).
5. **Database Content vs. Database Schema (`supabase/migrations/*.sql`):** SQL DDL/RLS/RPC schema files in `supabase/migrations/` are source code (licensable under AGPL-3.0); live user-generated content (UGC: forum posts, venue photos, problem reports, profiles) stored in PostgreSQL & Storage is **not** AGPL source code and requires Terms of Service + Privacy Policy UGC licensing terms (`[REQUIRES IP LAWYER]`).
6. **`maimap/public/.well-known/*`:** Operational domain-association manifests; contain provisional `REPLACE_WITH_*` placeholders.
7. **`maimap/RHYVIA_MOBILE_*.md` & `.impeccable/mocks/rhyvia-landing-comp.jpg`:** Currently untracked; must **not** be committed to public repositories.
8. **Historical MIT Commits (`maimap` up to `76ce9fc`, including tag `legacy-v1-backup`):** Permanently retain MIT grant for recipients of those versions; do not rewrite Git history to erase MIT.

---

## 4. MIT-to-AGPL-3.0 Migration Feasibility (`maimap`)

### 4.1 Feasibility Assessment
- **Local Evidence (`[VERIFIED]`):** All 53 commits on local `main` list `fishuvn` as author & committer; zero external contributors appear locally.
- **Remote Check Required (`[ASSUMPTION / VERIFY]`):** Before executing relicensing, confirm on `https://github.com/fishuvn/maimap` that zero external PRs, forks merged back, or non-owner commits exist on any remote branch or tag.
- **Sole-Owner Legal Verification (`[REQUIRES IP LAWYER]`):** Confirm `fishuvn` (the individual named in `LICENSE`) holds unencumbered copyright (no employer/contractor assignment conflicts). If confirmed, **no external contributor consent is required**, and the **entire original codebase** in `maimap` can validly be relicensed prospectively from MIT to AGPL-3.0.

### 4.2 Historical MIT Grants & Non-Revocation Rule
- MIT is an **irrevocable** license for copies already distributed. Any party who cloned or forked `maimap` at or before the last MIT commit (including `legacy-v1-backup` and `76ce9fc`) retains perpetual MIT rights to those specific versions.
- **Required Practice:** Never rewrite Git history to remove the old `LICENSE`. Clearly note in `README.md` / `NOTICE` / release notes: *"Versions prior to commit `<relicense-commit>` were distributed under the MIT License; all versions from `<relicense-commit>` onward are licensed under AGPL-3.0."*

### 4.3 AGPL-3.0 Network-Use & Compliance Obligations (Section 13)
Because AGPL-3.0 §13 triggers **Corresponding Source** obligations whenever a **modified** AGPL-3.0 program interacts with users remotely over a computer network:
1. **Even for RHYVIA's Own Hosted Production (`https://rhyvia.app`):** While the sole copyright holder is technically not bound by their own license if using 100% self-owned code, **the moment any third-party AGPL-3.0 contribution is merged without a CLA (or if RHYVIA chooses to follow AGPL best practices publicly)**:
   - Provide a prominent **Source Code link** in the web Footer and mobile About/Legal screens pointing to the exact tagged commit/release on `https://github.com/fishuvn/maimap` (covering Next.js code, SQL migrations, and Supabase Edge Functions deployed to production).
   - Ensure hosted deployments match a tagged commit (or publish the exact deployed commit SHA in `/api/v1/meta` or footer) so network users receive complete Corresponding Source (excluding secrets, `.env`, user databases, and private operational infrastructure keys, which are not Corresponding Source under AGPL §1).
2. **AGPL-3.0-only vs. AGPL-3.0-or-later:** Decide with counsel whether to choose `AGPL-3.0-only` (predictable fixed terms) or `AGPL-3.0-or-later` (allows future FSF AGPLv4 upgrades).
3. **Deployment Hygiene:** Keep Supabase secrets, signing keys, and proprietary operational runbooks strictly outside the public AGPL repository.

---

## 5. Apache-2.0 Adoption Feasibility (`rhyvia-android` & `rhyvia-apple`)

- **Feasibility:** **High / Immediate GO** (subject to owner legal-title confirmation). Neither mobile repo has been publicly distributed yet, neither has external contributors, and neither has any GPL/AGPL runtime dependencies.
- **Store Compatibility:** Apache-2.0 is fully compatible with both **Google Play** and the **Apple App Store** (zero DRM conflict unlike GPL/AGPL).
- **Apache-2.0 §3 Patent Grant & Retaliation:** Apache-2.0 includes an express patent license from contributors to users, paired with automatic termination of that patent license if a user initiates patent litigation alleging the Work infringes a patent.
- **Apache-2.0 §4(d) `NOTICE` & Packaging Hygiene:**
  - Include a clean root `NOTICE` file in both `rhyvia-android` and `rhyvia-apple` stating RHYVIA copyright attribution and noting that trademarks/logos are excluded.
  - Because `rhyvia-android/app/build.gradle.kts` excludes `/META-INF/{AL2.0,LGPL2.1}` during APK/AAB packaging, **both apps must bundle a consolidated `THIRD_PARTY_NOTICES.md` and render an in-app "Open Source Licenses & Attributions" screen** (e.g., via AboutLibraries or generated JSON asset) before M7 store release so Apache-2.0, BSD-2-Clause (MapLibre), MIT (`supabase-kt`/`supabase-swift`), OFL-1.1 (fonts), and ODbL-1.0 (OpenStreetMap) notices are preserved in distributed binaries.
- **Copyright Header Recommendation:** Use concise SPDX headers on newly authored RHYVIA `.kt` and `.swift` files:
  ```text
  // Copyright (c) 2026 [Legal Copyright Holder]
  // SPDX-License-Identifier: Apache-2.0
  ```
  Do **not** add RHYVIA license headers to generated files, lockfiles, plist/XML templates, or third-party code.

---

## 6. Third-Party Dependency & External Data License Review

### 6.1 Backend / Web (`maimap` — `package-lock.json` Verified)
| Dependency / Service | License (`[VERIFIED]`) | Scope | AGPL-3.0 Compatibility | Action / Obligation |
| :--- | :--- | :--- | :---: | :--- |
| `next`, `react`, `react-dom`, `@supabase/supabase-js`, `@supabase/ssr`, `zod`, `clsx`, `date-fns`, `tailwind-merge` | MIT | Production runtime | Compatible | Retain MIT notices in `THIRD_PARTY_NOTICES.md` |
| `lucide-react` | ISC | Production runtime | Compatible | Retain ISC notice |
| `maplibre-gl` (`^5.3.0`) | BSD-3-Clause | Production runtime | Compatible | Retain BSD-3-Clause notice & non-endorsement clause |
| `caniuse-lite` (transitive via browserslist/Next) | CC-BY-4.0 | Transitive | Compatible (data) | Include attribution in `THIRD_PARTY_NOTICES.md` |
| `@img/sharp-libvips-*` (transitive optional via Next) | LGPL-3.0-or-later (+ Apache-2.0/MIT) | Optional runtime (`images.unoptimized: true` currently) | Compatible | If `sharp` image optimization is ever enabled in distributed containers, honor LGPL-3.0 dynamic-linking/notice rules |
| `lightningcss`, `axe-core` | MPL-2.0 | Dev / build / test | Compatible | No distribution trigger unless modified & distributed |
| `typescript`, `vitest`, `eslint`, `tailwindcss`, `@testing-library/*` | Apache-2.0 / MIT | Dev / test | Compatible | Build/dev only |
| OpenFreeMap + OpenStreetMap tiles | ODbL 1.0 (data) | External runtime service | Compatible (data) | Visible `© OpenStreetMap contributors` + OpenFreeMap attribution in map UI |
| Google Fonts (`Bricolage Grotesque`, `Public Sans`, `JetBrains Mono`) | SIL OFL 1.1 | Runtime typography | Compatible (fonts) | Include OFL-1.1 notices in `THIRD_PARTY_NOTICES.md` |

### 6.2 Android (`rhyvia-android` — `gradle/libs.versions.toml` Verified)
| Dependency | License | Scope | Apache-2.0 Compatibility | Action / Obligation |
| :--- | :--- | :--- | :---: | :--- |
| Kotlin, Coroutines, Serialization, AndroidX (Compose, M3 Adaptive, Lifecycle, Navigation, Room, DataStore, Browser), Hilt, Google Tink, Ktor, OkHttp, AGP, Detekt | Apache-2.0 | Runtime / Build | Fully compatible | Preserve notices (watch `META-INF` packaging exclusions -> ship in-app licenses screen) |
| `supabase-kt:3.9.0`, `ktlint-gradle`, Robolectric | MIT (Robolectric: MIT/Apache-2.0) | Runtime / Build / Test | Fully compatible | Include MIT notices |
| `org.maplibre.gl:android-sdk-opengl:13.7.1` | BSD-2-Clause (+ bundled C++ third-party notices) | Runtime native `.so` | Fully compatible | Preserve MapLibre BSD-2-Clause + upstream C++ attribution in `THIRD_PARTY_NOTICES.md` & in-app screen |
| `junit:junit:4.13.2` | EPL-1.0 | **Test-only** (`testImplementation`) | Compatible (not distributed) | Keep strictly in `testImplementation` (never `implementation`) |

### 6.3 Apple (`rhyvia-apple` — `project.yml` & `Package.swift` Verified)
| Dependency | License | Scope | Apache-2.0 Compatibility | Action / Obligation |
| :--- | :--- | :--- | :---: | :--- |
| `supabase-swift:2.55.8` (+ Swift Crypto / Swift HTTP Types transitive) | MIT (+ Apache-2.0 transitive) | Runtime | Fully compatible | Audit full `Package.resolved` on first `macos-15` CI run; ship notices in app |
| `maplibre-gl-native-distribution:7.0.0` | BSD-2-Clause (+ C++ notices) | Runtime XCFramework | Fully compatible | Preserve BSD-2-Clause + upstream C++ notices in `THIRD_PARTY_NOTICES.md` & Settings -> Licenses |
| Apple Frameworks (`SwiftUI`, `SwiftData`, `Security`, `CryptoKit`, `AuthenticationServices`) | Apple SDK License | System runtime | Compatible | Standard Apple platform linking; not under RHYVIA Apache-2.0 |
| `XcodeGen`, `SwiftLint` | MIT | CI-only | Compatible | Not distributed |

---

## 7. Contribution Agreement Recommendation (DCO vs. CLA) & Dual-Licensing Feasibility

### 7.1 Comparison: DCO vs. CLA

| Criterion | Developer Certificate of Origin (DCO) | Contributor License Agreement (CLA — Inbound-Grant) |
| :--- | :--- | :--- |
| **Mechanism** | `Signed-off-by:` Git commit trailer certifying contributor has the right to submit under the repo's *current* outbound license. | Signed agreement (individual + corporate entity) granting `fishuvn` (or RHYVIA entity) copyright & patent license (or assignment) including **explicit relicensing rights**. |
| **Enables Commercial Dual Licensing of AGPL Backend?** | **NO.** Under DCO-only, external PRs enter strictly under AGPL-3.0; `fishuvn` **cannot** sell commercial non-AGPL licenses to code containing those contributions without obtaining written consent from every contributor later. | **YES.** Grants the project owner an irrevocable right to sublicense contributions under both AGPL-3.0 and commercial/proprietary terms while contributor retains copyright to their own code. |
| **Contributor Friction & Admin Burden** | Very low (automated DCO bot). | Medium (automated CLA Assistant / GitHub App + attorney-drafted CLA text + corporate sign-off for employed contributors). |
| **Best Fit Across RHYVIA's 3 Repos** | **Suitable for `rhyvia-android` & `rhyvia-apple` (Apache-2.0)** — Apache-2.0 already permits commercial use/sublicensing, so DCO gives strong provenance with low friction. | **Mandatory for `maimap` (AGPL-3.0)** *before* merging any external contributor PR if commercial dual licensing is a real business objective. |

### 7.2 Recommended Strategy
1. **`maimap` (Backend / Web — AGPL-3.0):** Adopt an **attorney-reviewed Inbound-Grant CLA** (Individual + Entity/Corporate CLA, e.g., modeled after Apache ICLA/CCLA or Harmony CLA with explicit relicensing clause) enforced via GitHub CLA check **before merging any external PR**. Until counsel finalizes the CLA, state clearly in `CONTRIBUTING.md` that external code PRs are temporarily paused or reviewed only after CLA onboarding (issue reports and discussions remain open).
2. **`rhyvia-android` & `rhyvia-apple` (Apache-2.0):** Adopt **DCO (`Signed-off-by:`)** via GitHub DCO check (lightweight, high-provenance; Apache-2.0 §2/§3/§5 already allows commercial distribution and enterprise bundling without requiring a separate relicensing CLA).

### 7.3 CLA Requirements Brief for Legal Counsel (`[REQUIRES IP LAWYER]` — Not a Binding Agreement)
When engaging an IP lawyer to draft RHYVIA's backend CLA, request coverage of:
- **Legal Beneficiary:** Name either the individual owner (`fishuvn` legal name) or a newly formed RHYVIA legal entity, with explicit **assignability** so the CLA transfers seamlessly if the project incorporates or is acquired later.
- **Scope of Grant:** Perpetual, worldwide, non-exclusive, no-charge, royalty-free, irrevocable copyright & patent license to reproduce, prepare derivative works, publicly display/perform, **sublicense, and distribute under both open-source (AGPL-3.0) and commercial/proprietary licenses**.
- **Provenance & Employer Representation:** Contributor warrants they legally own the contribution or hold written employer authorization (plus separate Corporate CLA for company-sponsored PRs).
- **AI-Generated Code Disclosure Policy:** Explicit disclosure rule for AI-assisted submissions to preserve clean copyright provenance.
- **No Trademark Grant:** Explicit carve-out confirming the CLA grants no rights to RHYVIA trademarks.

### 7.4 Dual-Licensing Feasibility Verdict
- **Feasible NOW (Clean Window):** Because `maimap` currently has **0 external contributors**, `fishuvn` is at the ideal point to establish AGPL-3.0 + CLA *before* accepting external PRs.
- **Business Mechanics:** Under AGPL-3.0 + Commercial Dual Licensing:
  - Community / self-hosters who keep modifications open under AGPL-3.0 use `maimap` free.
  - Commercial operators / arcade chains / enterprise SaaS hosts who want to build closed-source modifications or white-label private networks purchase a commercial license from RHYVIA.
  - **Caveat:** Remember that anyone who already downloaded the pre-relicense **MIT** snapshot can legally build a closed fork from that older MIT commit (`<= 76ce9fc`), though they will miss all future M0+ mobile readiness, push notifications, and post-relicense features shipped exclusively under AGPL-3.0.

---

## 8. RHYVIA Brand & Trademark Protection Plan

### 8.1 Legal Distinctions
- **Software Copyright (`LICENSE`):** Protects source code expression (controlled via AGPL-3.0 / Apache-2.0). Open-source licenses intentionally allow anyone to fork and redistribute code.
- **Trademark Rights (`TRADEMARKS.md` + Registration):** Protect source-identifying marks (**RHYVIA** word mark, compass/pulse logo `app/icon.svg`, app icons, tagline *"One rhythm. Many worlds."*). Neither AGPL-3.0 (§7(e)) nor Apache-2.0 (§6) grants trademark rights!
- **Contractual Brand-Use Policy (`TRADEMARKS.md`):** Sets clear public rules distinguishing permitted nominative reference (*"Built on RHYVIA"*, *"Compatible with RHYVIA API"*) from prohibited confusing/commercial use (*"RHYVIA Pro"*, using the RHYVIA app icon on an unofficial fork).

### 8.2 Brand Protection Checklist
- [ ] **Word Mark (`RHYVIA`):** Define official spelling/casing and forbid forks from using "RHYVIA" in app names, domains, or store titles without written permission.
- [ ] **Logo & App Icons (`app/icon.svg`, future Android/iOS launcher icons):** Explicitly exclude from open-source trademark grant; require forks to replace logos, app icons, bundle IDs (`app.rhyvia.*`), and brand names before publishing to Google Play / App Store.
- [ ] **Official Domains & Handles:** Secure canonical domain `rhyvia.app` (plus defensive common TLDs if budget permits) and reserve matching official handles on GitHub (`fishuvn` / future `rhyvia` org), Discord, X, YouTube, etc.
- [ ] **Community Projects & Integrations:** Explicitly allow honest, non-endorsing community references (*"Unofficial client for RHYVIA"*, *"Song importer for RHYVIA"*) while prohibiting implied official endorsement.
- [ ] **Commercial Use:** Require a written trademark license (or commercial dual-license agreement) for any commercial product, paid service, or merchandise bearing the RHYVIA name or mark.

### 8.3 Trademark Research Checklist (Vietnam & Key Target Markets)
> **Unverified Availability Notice (`[REQUIRES IP LAWYER]`):** Do **not** assume `RHYVIA` is available or free of conflicting marks in any jurisdiction until formal trademark clearance searches are completed.

- **Nice Classification Classes to Search:**
  - **Class 9:** Downloadable mobile software applications (Android/iOS), computer software for maps, location finding, and music/rhythm-game databases.
  - **Class 41:** Entertainment information services, online gaming community forums, arcade/rhythm-game databases and event information.
  - **Class 42:** Software as a Service (SaaS), hosting web platforms and APIs for location/music-game communities.
- **Priority Jurisdictions to Clear & Consider Filing:**
  1. **Vietnam (NOIP / IP Vietnam — `ipvietnam.gov.vn`):** Owner's home jurisdiction; **first-to-file** system (critical to search & file early before public commercial launch!).
  2. **Japan (JPO):** Core global rhythm-game arcade market (SEGA/KONAMI/TAITO/Bandai Namco home market).
  3. **United States (USPTO — TESS/TM Search):** Primary App Store / Play Store legal & commercial jurisdiction.
  4. **European Union (EUIPO) & United Kingdom (UKIPO)** + **South Korea (KIPO)** / **Singapore (IPOS)** via **WIPO Madrid System** (once a Vietnam base application exists).
- **Clearance Checks:** Identical + phonetically/visually similar marks (e.g., *Rhyvia*, *Rivia*, *Rhyv*, *Rhythmia*), domain/app-store name collisions on Apple App Store & Google Play, and social handle conflicts.

---

## 9. Proposed Public Repository Documentation Layout (Proposal Only — No Files Created)

| Proposed File | `maimap` (AGPL-3.0) | `rhyvia-android` (Apache-2.0) | `rhyvia-apple` (Apache-2.0) | Purpose & Content Rules |
| :--- | :---: | :---: | :---: | :--- |
| `LICENSE` | Official FSF AGPL-3.0 full text | Official Apache-2.0 full text | Official Apache-2.0 full text | Authoritative outbound code license |
| `NOTICE` | Recommended (records historical MIT boundary + brand carve-out) | **Required** (Apache-2.0 §4(d)) | **Required** (Apache-2.0 §4(d)) | Attribution, brand carve-out, and required upstream notices |
| `TRADEMARKS.md` | **Required** | **Required** (synced) | **Required** (synced) | RHYVIA word mark, logo/icon rules, fork rebranding mandate, third-party rhythm-game trademark disclaimer |
| `THIRD_PARTY_NOTICES.md` | **Required** | **Required** | **Required** | Consolidated notices for MapLibre (BSD), Supabase (MIT), Fonts (OFL-1.1), OpenStreetMap (ODbL-1.0), `caniuse-lite` (CC-BY-4.0), Tink/Ktor/AndroidX (Apache-2.0) |
| `CONTRIBUTING.md` | **Required** (references CLA + AGPL) | **Required** (references DCO + Apache-2.0) | **Required** (references DCO + Apache-2.0) | Contribution workflow, AI-disclosure rules, security reporting |
| `CLA.md` / CLA Policy | **Required before external PRs** (lawyer-drafted) | Not required (DCO used) | Not required (DCO used) | Inbound copyright/patent/relicensing grant for backend |
| `DCO.md` | Optional | **Required** | **Required** | Standard Linux Foundation DCO 1.1 text + `git commit -s` guide |
| `README.md` (Licensing section) | Update MIT -> AGPL-3.0 + historical MIT note + commercial licensing contact + Trademark disclaimer | Add Apache-2.0 + Trademark disclaimer + Third-Party Notices link | Add Apache-2.0 + Trademark disclaimer + Third-Party Notices link | Clear public summary |

**Proprietary / Operational Hygiene Rule:** Keep commercial pricing models, internal incident/security runbooks, legal counsel memos, investor/monetization plans, and local prompt briefs (`RHYVIA_MOBILE_*.md`, `.impeccable/mocks/`) **out of public repositories** (store in a private repo or private vault). Review whether `docs/legal/RHYVIA_LICENSING_AND_IP_AUDIT.md` itself should remain private or be scrubbed before pushing `maimap` publicly.

---

## 10. Legal Risk Analysis Matrix

| Risk Area | Verified Evidence (`[VERIFIED]`) | Assumption (`[ASSUMPTION]`) | Legal Question (`[REQUIRES IP LAWYER]`) | Mitigation |
| :--- | :--- | :--- | :--- | :--- |
| **1. Existing MIT Grants (`maimap`)** | `LICENSE` is MIT; commits `<= 76ce9fc` & `legacy-v1-backup` were public. | Existing forks/clones may exist on GitHub. | Confirm clean prospective transition wording so no claim of retroactive revocation is implied. | Document exact cutoff commit; never rewrite Git history. |
| **2. Third-Party Contributions** | `0` non-`fishuvn` Git authors locally across all 3 repos. | Remote `fishuvn/maimap` has 0 merged external PRs (must verify on GitHub UI). | Confirm whether any uncredited human contributed code/assets. | Inspect GitHub Insights/PRs; require CLA on `maimap` & DCO on mobile before merging any external PR. |
| **3. Ownership & Work-for-Hire / AI Assistance** | `LICENSE` lists individual name; commits authored in 2026 with AI tooling assistance. | Owner wrote project independently outside any employer IP claim. | (a) Confirm no employment/university IP assignment covers side projects; (b) assess copyrightability of AI-assisted code in Vietnam/US/EU. | Obtain owner written attestation / legal review; document human architectural authorship; consider forming a clean legal entity if pursuing commercial licensing. |
| **4. AGPL-3.0 §13 Network Source Obligations** | `maimap` deploys Next.js + SQL migrations + Supabase Edge Functions over network. | Hosted `https://rhyvia.app` will track tagged public commits. | Confirm exact boundary between AGPL Corresponding Source vs. private ops config / Supabase managed platform. | Link exact deployed Git tag in web footer & mobile legal screen; keep secrets/private ops out of AGPL repo. |
| **5. Apache-2.0 Patent Provisions** | Target license for Android & Apple apps. | No known patents owned or infringed. | Verify comfort with Apache-2.0 §3 patent grant & defensive termination for commercial mobile clients. | Standard industry practice; keep backend proprietary-licensable via AGPL+CLA. |
| **6. Third-Party Dependencies** | Direct/transitive deps audited (`maimap` 616 pkgs; Android & Apple manifests verified). Zero GPL-2.0-only or proprietary runtime deps. | `sharp-libvips` (LGPL-3.0-or-later) is optional (`images.unoptimized: true`); Apple `Package.resolved` not yet generated on macOS. | Verify `META-INF/AL2.0` packaging exclusion on Android is satisfied by bundled in-app license screen + `THIRD_PARTY_NOTICES.md`. | Ship in-app Open Source Licenses screen in both mobile apps; audit `Package.resolved` on first `macos-15` CI run. |
| **7. Third-Party Rhythm-Game IP & UGC** | 14 game names, 6 publishers, `e-amusement`/`Aime` in `seed.sql`; `songs` table has `jacket_url`, `youtube_url`; users upload venue photos/videos. | Factual song titles/BPM/levels & YouTube search links are informational; users upload original arcade photos. | (a) Confirm nominative fair use boundaries for game/publisher names; (b) draft Terms of Service + DMCA/takedown process for user-uploaded cabinet photos/videos & jacket URLs; (c) never host official copyrighted jacket art/audio without license. | Keep `jacket_url` restricted/unhosted (no bundling publisher art in repo), add explicit non-affiliation disclaimer, publish Terms of Service + DMCA/notice-and-takedown workflow before public launch. |
| **8. Future Commercial Dual Licensing** | Zero external contributors today. | Owner may sell commercial backend licenses later. | Draft enforceable Individual + Corporate CLA & commercial license template; decide individual vs. corporate copyright holder. | Block external PR merges to `maimap` until attorney-approved CLA is active. |
| **9. Trademark Registration & Jurisdictions** | `RHYVIA` name and `app/icon.svg` exist in repo; no trademark filing confirmed. | Name has not yet been searched or registered in Vietnam or abroad. | Conduct formal clearance search (Classes 9, 41, 42) in Vietnam (NOIP — first-to-file!), Japan, US, EU before commercial launch. | File Vietnam base mark early after clearance; enforce `TRADEMARKS.md` on all repos. |

---

## 11. Proposed Implementation Sequence (Execute ONLY After Approval)

1. **Step 1 — Owner & Legal Pre-Checks (No Repo Edits):**
   - Verify remote GitHub `fishuvn/maimap` PR/contributor history confirms 0 external merged code contributions.
   - Owner confirms unencumbered ownership (no employer/contractor IP claims) and confirms legal copyright holder name (individual vs. company).
   - Decide `AGPL-3.0-only` vs. `AGPL-3.0-or-later` and whether to keep `docs/legal/` private before pushing `maimap`.
2. **Step 2 — Mobile Licensing Baseline (`rhyvia-android` & `rhyvia-apple`, Safe First):**
   - Add Apache-2.0 `LICENSE`, `NOTICE`, `TRADEMARKS.md`, `THIRD_PARTY_NOTICES.md`, `CONTRIBUTING.md`, `DCO.md`, and update `README.md` licensing section in both mobile repos.
   - Run first macOS CI pass on `rhyvia-apple` to inspect full transitive `Package.resolved` licenses.
3. **Step 3 — Backend Prospective Relicensing (`maimap`):**
   - Tag the final MIT commit cleanly (e.g., `v0.1.0-mit-final`) to preserve transparent historical provenance.
   - Replace `LICENSE` with AGPL-3.0, add `NOTICE` (preserving historical MIT boundary), `TRADEMARKS.md`, `THIRD_PARTY_NOTICES.md`, interim `CONTRIBUTING.md` (noting CLA prerequisite for external code PRs), update `README.md` & `package.json`, and add visible Source Code + `© OpenStreetMap contributors` + Third-Party Trademark footer notices.
4. **Step 4 — Legal Counsel Deliverables (Parallel / Pre-Public Commercial Launch):**
   - Formal trademark clearance search & Vietnam NOIP (Class 9/41/42) filing + Madrid planning.
   - Attorney-drafted Individual + Corporate CLA for `maimap` (enabled via GitHub CLA check before accepting external backend PRs).
   - Terms of Service, Privacy Policy, UGC photo/video licensing grant, and DMCA/takedown procedure for `https://rhyvia.app` and mobile stores.

---

## 12. Legal Questions Requiring Professional IP Counsel Review

1. **Ownership & Employer/Work-for-Hire Clearance:** Does any current or prior employment, university, or contractor agreement affect the owner's sole copyright over `maimap`, `rhyvia-android`, or `rhyvia-apple`?
2. **Copyright Holder Entity:** Should copyright notices, the CLA beneficiary, and trademark filings be held in the individual founder's legal name initially, or assigned to a newly incorporated company (Vietnam or international)?
3. **AI-Assisted Authorship Provenance:** How should AI-assisted code/documentation contributions be documented and disclosed to maintain enforceable copyright and commercial dual-licensing validity in Vietnam, the US, and the EU?
4. **AGPL Variant & Network-Use Scope:** Should `maimap` use `AGPL-3.0-only` or `AGPL-3.0-or-later`, and what exact disclosures satisfy §13 for a Supabase + Next.js + Edge Functions deployment?
5. **Attorney-Drafted Backend CLA:** Draft enforceable Individual and Corporate CLAs granting commercial relicensing rights with assignability.
6. **Rhythm-Game Metadata, Jacket URLs & UGC Takedown Policy:** Confirm safe boundaries for cataloging third-party arcade titles/songs/BPM/levels, handling external `jacket_url`/YouTube search links, and drafting a compliant UGC license + DMCA/takedown policy for user-uploaded arcade photos and videos.
7. **Trademark Clearance & Filing Strategy:** Perform formal clearance searches for `RHYVIA` and `app/icon.svg` in Vietnam (NOIP), Japan (JPO), US (USPTO), and EU (EUIPO) across Classes 9, 41, and 42.

---

## 13. Final Go / No-Go Recommendation Per Repository

| Repository | Recommendation | Conditions Required Before Executing License Changes |
| :--- | :---: | :--- |
| **`/srv/antigravity/rhyvia-android/`** (`8587f21`) | **GO (Apache-2.0)** | Owner confirms unencumbered title & copyright holder name; add `LICENSE`, `NOTICE`, `TRADEMARKS.md`, `THIRD_PARTY_NOTICES.md`, `CONTRIBUTING.md`, `DCO.md`; plan in-app Open Source Licenses screen prior to M7 store release. |
| **`/srv/antigravity/rhyvia-apple/`** (`5b897ea`) | **GO (Apache-2.0)** | Same as Android + verify complete transitive SPM licenses in `Package.resolved` on first `macos-15` CI run; plan in-app Open Source Licenses screen prior to M7 store release. |
| **`/srv/antigravity/maimap/`** (`8b6acfa`) | **CONDITIONAL GO (MIT -> AGPL-3.0 prospectively)** | (1) Verify remote `fishuvn/maimap` has 0 external merged code PRs; (2) owner confirms sole unencumbered title (no work-for-hire conflict); (3) tag final MIT commit & explicitly preserve prior MIT grants; (4) choose `AGPL-3.0-only` vs `AGPL-3.0-or-later`; (5) do **not** merge external backend code PRs until attorney-drafted CLA is live; (6) keep proprietary/prompt docs & `docs/legal/` review private if desired before public push. |

---

## 14. Post-Audit Implementation Record (Completed 2026-12-01 — Owner Proceeded Without Prior IP Counsel)

> **Distinction:** Sections 1–13 preserve the original pre-implementation audit findings verbatim. This section records the licensing implementation executed at the owner's explicit instruction without waiting for external legal review. All legal questions in Section 12 remain **unresolved until reviewed by qualified IP counsel** and are **not** represented as legally verified.

### 14.1 Remote GitHub Contributor Verification (`[VERIFIED]`)
- Inspected `https://github.com/fishuvn/RHYVIA` (formerly `fishuvn/maimap`, public, default branch `main`):
  - Remote `origin/main` matched local parent commit `76ce9fcaee98d09f713f34de19a6de680722f85d` (zero unexpected remote commits).
  - Remote contributors API returned **`fishuvn: 52` only** (`0` other contributors); pull requests API returned **`0` PRs** (all states).
  - Existing remote tag `legacy-v1-backup` (`29761aa7d3e10a5cf839b9442d7eb57abfb96391`) preserved untouched.

### 14.2 Implemented Licensing Decisions & Baseline Tags
| Repository | Chosen Variant | Baseline / Historical Preservation | Implemented Files |
| :--- | :--- | :--- | :--- |
| **`maimap`** (`https://github.com/fishuvn/RHYVIA`) | **`AGPL-3.0-only`** (prospective) | Annotated tag **`mit-legacy-final`** created on `8b6acfa` (final MIT baseline; prior public MIT commit `76ce9fc` and tag `legacy-v1-backup` intact; zero history rewritten). | `LICENSE` (verbatim FSF AGPL-3.0), `NOTICE`, `TRADEMARKS.md`, `THIRD_PARTY_NOTICES.md`, `CONTRIBUTING.md`, `DCO.md`, `README.md`, `docs/legal/RHYVIA_LICENSING_AND_IP_AUDIT.md` |
| **`rhyvia-android`** (`https://github.com/fishuvn/rhyvia-android`) | **`Apache-2.0`** | Initial license adoption on top of M1 root commit `8587f21`. | `LICENSE` (verbatim Apache-2.0), `NOTICE`, `TRADEMARKS.md`, `THIRD_PARTY_NOTICES.md`, `CONTRIBUTING.md`, `DCO.md`, `README.md` |
| **`rhyvia-apple`** (`https://github.com/fishuvn/rhyvia-apple`) | **`Apache-2.0`** | Initial license adoption on top of M1 root commit `5b897ea`. | `LICENSE` (verbatim Apache-2.0), `NOTICE`, `TRADEMARKS.md`, `THIRD_PARTY_NOTICES.md`, `CONTRIBUTING.md`, `DCO.md`, `README.md` |

### 14.3 Hosted Backend AGPL-3.0 §13 Operational Compliance Procedure
Publishing the GitHub repository alone does **not** automatically satisfy AGPL-3.0 §13 for every hosted deployment. To maintain compliance on hosted instances of `maimap`:
1. **Network Interaction Surfaces:** Users interact remotely with the Next.js web UI, HTTP API routes (`/api/*`), and Supabase Edge Functions (`supabase/functions/*`) backed by PostgreSQL RPCs (`supabase/migrations/*`).
2. **Matching Source to Running Release:** Every production release must deploy from a tagged Git commit on `https://github.com/fishuvn/RHYVIA` (or publish the exact deployed commit SHA/tag via the web Footer and `/api/v1/meta`), ensuring network users can obtain the exact Corresponding Source for the running version.
3. **Modifications & Deployment Scripts:** Any modified web routes, Edge Functions, SQL migrations, and build/installation scripts required to build and run the hosted service must be published in the Corresponding Source offer. Secrets, `.env` values, signing keys, user databases, and third-party managed cloud infrastructure internals are excluded from Corresponding Source.
4. **Third-Party Identification:** `THIRD_PARTY_NOTICES.md` and visible map attribution (`© OpenStreetMap contributors` + OpenFreeMap) remain shipped with the hosted service. Note: `next.config.ts` sets `images: { unoptimized: true }` and zero direct `sharp` imports exist in app source; if `sharp` image optimization is ever enabled in distributed server bundles, optional `@img/sharp-libvips-*` (LGPL-3.0-or-later) obligations must be re-verified.

### 14.4 Ongoing Uncertainties & Future Commercial Dual-Licensing Limitations
- **No CLA Yet:** `maimap` currently uses a DCO sign-off policy (`CONTRIBUTING.md` + `DCO.md`), which does **not** assign copyright or grant commercial relicensing permission over third-party contributions. Do not merge external backend code PRs intended for commercial dual licensing until an attorney-drafted CLA is adopted.
- **Unresolved Legal Reviews (Still Pending IP Counsel):** Individual vs. corporate copyright ownership, work-for-hire/employer clearance, AI-assisted code copyrightability, formal `RHYVIA` trademark clearance & registration (Vietnam NOIP first-to-file + JPO/USPTO/EUIPO), and Terms of Service / UGC DMCA takedown policy.
- **Mobile Release Compliance Gates Still Open:** Android in-app Open Source Licenses screen (mandatory before M7 due to `META-INF/AL2.0` exclusion) and Apple transitive `Package.resolved` license audit (required on first `macos-15` CI run).
