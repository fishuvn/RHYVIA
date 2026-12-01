# ADR-0004: Offline Read-Through Cache & Online-Only Idempotent Mutations

- **Status:** Proposed (Pending Approval)
- **Date:** 2026-12-01
- **Deciders:** RHYVIA Engineering
- **Related Docs:** [SHARED_SYSTEM_ARCHITECTURE.md](../../SHARED_SYSTEM_ARCHITECTURE.md), [API_CONTRACT_PLAN.md](../../API_CONTRACT_PLAN.md), [07-offline-sync.md](../diagrams/07-offline-sync.md)

---

## Context

Arcade basements and multi-story shopping centers frequently have poor or intermittent cellular reception. Rhythm-game players need reliable access to the Games Directory, Song/Chart Database, and recently opened Venue Details even when signal drops temporarily. At the same time, RHYVIA's venue edits (`venue_change_requests` with `base_revision_id` optimistic locking), moderation approvals, cabinet confirmations, and photo/video uploads are inherently collaborative and stateful.

## Decision

Adopt a **Read-Through Local Cache + Online-Only Idempotent Mutations** strategy for v1.0 (no full bidirectional CRDT/offline-sync engine):

1. **Local Persistence Engines:**
   - **Android:** **Room** backed by the Android OS framework SQLite (zero bundled native `.so` binaries -> preserves 32-bit `armeabi-v7a` and 16 KB ELF cleanliness).
   - **Apple:** **SwiftData** isolated inside a dedicated `@ModelActor` (native iOS 17+ persistence, zero third-party C/C++ deps).
2. **What Is Cached Offline (Bounded LRU / TTL):**
   - **Games Catalog (`games`):** Full catalog cached locally (TTL: 24h soft refresh, always usable offline).
   - **Songs & Charts (`songs`, `song_charts`):** Recently viewed songs and last N search result pages (LRU cap: 500 songs, TTL: 7 days).
   - **Venues (`venues`, `venue_cabinets`, `venue_photos` metadata):** Recently viewed venue details (LRU cap: 50 venues, TTL: 24h) + Coil/Kingfisher bounded image disk cache (<= 150 MB).
   - **User Profile Summary:** Cached read-only summary for fast cold launch (wiped immediately on logout or account deletion).
3. **What Is Online-Only (With Resilient Retries & Draft Preservation):**
   - All mutations (`confirm_cabinet_working`, `venue_photos` upload, `problem_reports`, `venue_change_requests`, `forum_threads`, `forum_posts`, `toggle_forum_vote`, moderation RPCs) require active connectivity.
   - Forms preserve local in-memory/saved-state drafts if a network request fails so the user never loses typed text or selected photos.
   - Every submission attaches a client-generated `client_request_id` (`UUID`, `CAP-3`) so tapping "Retry" after a timeout never creates duplicate rows.
   - Vector map tiles rely solely on MapLibre Native's built-in HTTP tile cache (no downloadable offline region packs in v1.0).

## Alternatives Considered

| Alternative | Why Rejected |
| :--- | :--- |
| **Full Offline-First Bidirectional Sync Queue (e.g., PowerSync / ElectricSQL / Custom Outbox)** | High conflict-resolution complexity for `venue_change_requests` (`base_revision_id`), moderation bans, rate limits, and 25 MB video uploads; adds external infrastructure or heavy native `.so` dependencies unnecessary for v1.0. |
| **Zero Local Cache (Network-Only)** | Fails Brief §11 resilience requirements; breaks song/chart lookup and venue cabinet reference inside low-signal arcade basements. |
| **SQLCipher / Bundled SQLite Native Library on Android** | Adds native `.so` binaries across 4 ABIs and 16 KB alignment risk when cached data is public arcade/song catalog data (sensitive auth tokens are already encrypted separately via DataStore + Tink). |

## Consequences

- Players can inspect cached games, songs/charts, and recent venues inside signal-dead arcades with a clear non-blocking "Offline — showing cached data from X ago" banner.
- Zero risk of silent stale-mutation conflicts or multi-hour background video upload battery drain.
- Logout and Account Deletion MUST clear both the Room/SwiftData cache and image disk caches to prevent cross-account leakage on shared devices.

## Maintenance Implications

- Cache schema migrations use destructive fallback (`fallbackToDestructiveMigration()` on Room / lightweight reset on SwiftData) because local DB is strictly a disposable read-through cache, never the source of truth.
- If v1.2+ introduces user-requested offline regional map packs or queued text-only cabinet reports, the repository boundary already isolates local vs. remote sources cleanly.
