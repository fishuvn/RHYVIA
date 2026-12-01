# Diagram 07 — Offline Read Cache & Network Resilience Flow

Illustrates RHYVIA's v1.0 offline policy (ADR-0004): read-through bounded caching (`Room` / `SwiftData`) for Games, Songs/Charts, and recent Venues; graceful stale-data banners when offline; and online-only mutations with draft preservation and `client_request_id` idempotency.

```mermaid
flowchart TD
    REQ["User Action in Mobile UI"] --> TYPE{"Read or Write?"}

    TYPE -->|"Read (Games, Songs, Recent Venue)"| NET_R{"Network Online?"}
    NET_R -->|"Yes"| REMOTE["Fetch from Supabase PostgREST / RPC"]
    REMOTE --> OK_R{"Request Succeeded?"}
    OK_R -->|"Yes"| WRITE_CACHE["Upsert into Bounded Local Cache (Room / SwiftData, LRU + TTL)"]
    WRITE_CACHE --> RENDER_FRESH["Render Fresh Data"]
    OK_R -->|"Timeout / 5xx"| CHECK_CACHE["Query Local Cache"]
    NET_R -->|"No (Offline)"| CHECK_CACHE

    CHECK_CACHE --> HIT{"Cache Hit?"}
    HIT -->|"Yes"| RENDER_STALE["Render Cached Data + Non-Blocking Stale/Offline Banner"]
    HIT -->|"No"| RENDER_EMPTY["Render Offline Empty State + Retry Button"]

    TYPE -->|"Write (Report, Photo, Edit, Post, Vote)"| NET_W{"Network Online?"}
    NET_W -->|"No (Offline)"| DRAFT_OFF["Keep Local Form Draft Intact + Show 'Connect to Submit' Banner"]
    NET_W -->|"Yes"| IDEMP["Attach Stable client_request_id (UUID)"]
    IDEMP --> SEND_W["Execute Storage Upload (if media) + RPC / Insert"]
    SEND_W --> RES_W{"Outcome"}
    RES_W -->|"200 / 201 or 409 Duplicate client_request_id"| DONE_W["Clear Draft + Refresh Local Cache + Show Confirmation"]
    RES_W -->|"429 / P0001 Rate Limit"| RATE_W["Preserve Draft + Show Cooldown Message"]
    RES_W -->|"Network Drop / 5xx"| RETRY_W["Preserve Draft + Reuse Same client_request_id on Manual Retry"]

    LOGOUT["Sign Out or Account Delete"] --> WIPE["Wipe Auth Tokens + Room/SwiftData Cache + Image Disk Cache"]
```
