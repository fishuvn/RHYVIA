# RHYVIA Mobile — Discovery & Architecture Planning Suite

**Status:** Finalized Architecture & M0 Implementation Approval Gate  
**Canonical Domain:** `https://rhyvia.app`  
**Target Repositories (Independent Git Repos):** `/srv/antigravity/rhyvia-android/` (Android phones & tablets), `/srv/antigravity/rhyvia-apple/` (iPhone & iPad), and `/srv/antigravity/maimap/` (Web & Shared Backend)  
**Source of Truth Inspected:** `/srv/antigravity/maimap` (commit `76ce9fc`, Next.js 16 + Supabase PostgreSQL/PostGIS + MapLibre GL JS)  
**Master Brief:** `RHYVIA_MOBILE_ENGINEERING_MASTER_BRIEF.md`

> **Approval Boundary:** Architecture is finalized around the confirmed product decisions in [FINAL_PRODUCT_DECISIONS.md](./FINAL_PRODUCT_DECISIONS.md). No production backend migrations, credentials, or mobile app code have been executed yet. Implementation of `M0` starts only after explicit M0 approval of [M0_IMPLEMENTATION_PROPOSAL.md](./M0_IMPLEMENTATION_PROPOSAL.md).

---

## Document Map (Recommended Reading Order)

### Authoritative Product Decisions & M0 Approval Gate
| Document | Purpose |
| :--- | :--- |
| [FINAL_PRODUCT_DECISIONS.md](./FINAL_PRODUCT_DECISIONS.md) | Authoritative product decisions (`rhyvia.app`, independent repos, GitHub Actions macOS, v1.0 push notifications), dev/staging/prod environment matrix, and external prerequisites readiness table. |
| [M0_IMPLEMENTATION_PROPOSAL.md](./M0_IMPLEMENTATION_PROPOSAL.md) | Actionable M0 execution proposal (scope, files, SQL migrations, security, tests, rollback, prerequisites, acceptance criteria) awaiting explicit M0 approval. |

### Phase 1 — Discovery & Readiness
| Document | Purpose |
| :--- | :--- |
| [DISCOVERY_REPORT.md](./DISCOVERY_REPORT.md) | Executive findings: reusable assets, gaps, required backend changes, risks, and resolved product decisions. |
| [EXISTING_PROJECT_INVENTORY.md](./EXISTING_PROJECT_INVENTORY.md) | Verified inventory of RHYVIA's web app, 15 database tables, 10 RPCs, 4 REST routes, 32 Server Actions, design tokens, and known debt. |
| [SERVER_ACTIONS_MIGRATION_MATRIX.md](./SERVER_ACTIONS_MIGRATION_MATRIX.md) | Exhaustive audit & migration destination for all **32** exported Next.js Server Actions + newly discovered FK & RLS integrity fixes. |
| [BACKEND_READINESS.md](./BACKEND_READINESS.md) | Audit of backend readiness for Android + Apple clients, 7-part capability specs (`CAP-1`..`CAP-7`), and Revised Backend Readiness Checklist. |
| [FEATURE_READINESS_MATRIX.md](./FEATURE_READINESS_MATRIX.md) | Feature-by-feature readiness classification (`Ready`, `Partially ready`, `Not ready`, `Needs clarification`). |

### Phase 2 & 3 — Technology, Architecture & Shared Contracts
| Document | Purpose |
| :--- | :--- |
| [TECHNOLOGY_EVALUATION.md](./TECHNOLOGY_EVALUATION.md) | Android & Apple stack evaluation, comparison tables, and mandatory Android CPU ABI (`armeabi-v7a`, `arm64-v8a`, `x86`, `x86_64`) investigation. |
| [SHARED_SYSTEM_ARCHITECTURE.md](./SHARED_SYSTEM_ARCHITECTURE.md) | End-to-end architecture across Web, Android, Apple, Supabase, OpenFreeMap, Photon, and push services + offline/sync policy. |
| [API_CONTRACT_PLAN.md](./API_CONTRACT_PLAN.md) | Shared OpenAPI 3.1 (HTTP/Edge) & Supabase DB/RPC/RLS/Storage contract plan, error codes, pagination, and versioning. |
| [PUSH_NOTIFICATIONS_ARCHITECTURE.md](./PUSH_NOTIFICATIONS_ARCHITECTURE.md) | Shared v1.0 MVP push notification architecture (FCM + APNs), 6-event allowlist, deduplication, retry/invalidation, preferences, and deep links. |
| [ANDROID_ARCHITECTURE.md](./ANDROID_ARCHITECTURE.md) | Clean modular architecture, navigation, state, Hilt DI, Room/DataStore+Tink, MapLibre OpenGL/Vulkan, and directory layout for `rhyvia-android/`. |
| [APPLE_ARCHITECTURE.md](./APPLE_ARCHITECTURE.md) | Swift 6 + SwiftUI architecture, `@Observable`, adaptive iPhone/iPad `NavigationSplitView`, SwiftData, Keychain, MapLibre iOS 7, and layout for `rhyvia-apple/`. |
| [SECURITY_AND_PRIVACY.md](./SECURITY_AND_PRIVACY.md) | Threat model, token storage, RLS/RPC authorization boundaries, location privacy, community abuse controls, and App Store/Play deletion compliance. |

### Phase 4 & 5 — Design, QA, CI/CD & Execution Plan
| Document | Purpose |
| :--- | :--- |
| [DESIGN_AND_NAVIGATION.md](./DESIGN_AND_NAVIGATION.md) | Translation of Daylight & Night Editorial Cartography tokens to Material 3 + Apple HIG, plus navigation specs for phones and tablets. |
| [SCREEN_INVENTORY.md](./SCREEN_INVENTORY.md) | Complete screen-by-screen inventory (purpose, data/API deps, permissions, loading/empty/error/offline states, a11y). |
| [TESTING_STRATEGY.md](./TESTING_STRATEGY.md) | Unit, UI, integration, contract, accessibility, offline, ABI, push, and device-matrix testing strategy (local vs. CI). |
| [CI_CD_AND_RELEASE.md](./CI_CD_AND_RELEASE.md) | Independent GitHub Actions CI/CD (Linux Android + hosted `macos-15` Apple), signing, Play Console (AAB/APK + 16 KB ELF), TestFlight/App Store, and rollback playbooks. |
| [IMPLEMENTATION_ROADMAP.md](./IMPLEMENTATION_ROADMAP.md) | Revised M0–M7 v1.0 MVP delivery plan (including Push Notifications) + Post-MVP v1.1+ separation and prerequisites. |
| [IMPLEMENTATION_BACKLOG.md](./IMPLEMENTATION_BACKLOG.md) | Ordered task backlog (`SHARED-*`, `ANDROID-*`, `APPLE-*`) with dependencies, expected modules, and verification requirements. |

### Architecture Decision Records (`architecture/decisions/`)
- [0001-mobile-technology-stack.md](./architecture/decisions/0001-mobile-technology-stack.md) — Native Kotlin/Compose (`rhyvia-android`) + Native Swift 6/SwiftUI (`rhyvia-apple`) vs. cross-platform alternatives.
- [0002-authentication-strategy.md](./architecture/decisions/0002-authentication-strategy.md) — Official Supabase Auth PKCE + Tink/DataStore (Android) & Keychain (Apple) + `rhyvia.app` deep-link OAuth.
- [0003-api-contract-strategy.md](./architecture/decisions/0003-api-contract-strategy.md) — Hybrid Supabase PostgREST/RPC direct access + versioned `/api/v1` Edge/Next.js endpoints documented via OpenAPI 3.1 + Supabase Contract specs.
- [0004-offline-data-strategy.md](./architecture/decisions/0004-offline-data-strategy.md) — Read-through cache (`Room` on Android, `SwiftData` on Apple) for catalogs & recent venues; online-only mutations with idempotency keys.
- [0005-map-provider.md](./architecture/decisions/0005-map-provider.md) — MapLibre Native (`android-sdk-opengl` / `maplibre-gl-native-distribution` 7.x) over OpenFreeMap `liberty`/`dark` vector styles.
- [0006-push-notifications-v1.md](./architecture/decisions/0006-push-notifications-v1.md) — Shared Supabase + FCM HTTP v1 + APNs HTTP/2 push notification architecture promoted into v1.0 MVP.

### Architecture Diagrams (`architecture/diagrams/`)
1. [01-system-architecture.md](./architecture/diagrams/01-system-architecture.md) — Overall RHYVIA System Architecture
2. [02-auth-session-lifecycle.md](./architecture/diagrams/02-auth-session-lifecycle.md) — Authentication & Session Lifecycle (Email + OAuth PKCE + Refresh)
3. [03-api-request-flow.md](./architecture/diagrams/03-api-request-flow.md) — API, RPC & Storage Request/Response Flow
4. [04-android-architecture.md](./architecture/diagrams/04-android-architecture.md) — Android Clean Architecture & Module Graph
5. [05-apple-architecture.md](./architecture/diagrams/05-apple-architecture.md) — Apple Swift 6 / SwiftUI Architecture & iPad Adaptive Graph
6. [06-mobile-navigation.md](./architecture/diagrams/06-mobile-navigation.md) — Navigation Topologies (Android Phone/Tablet, iPhone/iPad)
7. [07-offline-sync.md](./architecture/diagrams/07-offline-sync.md) — Offline Read Cache & Network Resilience Flow
8. [08-cicd-release.md](./architecture/diagrams/08-cicd-release.md) — Independent Android & Apple CI/CD and Release Pipelines
