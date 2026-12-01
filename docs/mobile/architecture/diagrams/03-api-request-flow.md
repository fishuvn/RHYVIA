# Diagram 03 — API, RPC & Storage Request/Response Flow

Illustrates the four canonical mobile data paths: (1) direct spatial/catalog RPC reads, (2) EXIF-stripped direct media uploads to Supabase Storage, (3) idempotent writes protected by `client_request_id` and DB rate-limit triggers, and (4) cached geocoding via `GET /api/geocode`.

```mermaid
sequenceDiagram
    participant UI as Mobile Feature ViewModel
    participant Repo as Repository Layer
    participant Cache as Local Cache (Room / SwiftData)
    participant API as Web API (/api/geocode, /api/v1/meta)
    participant Storage as Supabase Storage
    participant PG as Supabase PostgREST & Postgres RPC

    Note over UI,PG: 1. Read-Through Catalog & Spatial Query
    UI->>Repo: loadVenuesInBounds(bbox, filters)
    Repo->>PG: RPC get_venues_in_bounds(minLat, maxLat, minLng, maxLng)
    alt Online & 200 OK
        PG-->>Repo: Venue pins JSON
        Repo-->>UI: Render clustered pins
    else Offline or Timeout
        Repo->>Cache: Query recently viewed venues
        Cache-->>Repo: Cached venue summaries
        Repo-->>UI: Render cached list + Offline Banner
    end

    Note over UI,PG: 2. Geocoding Search Proxy
    UI->>Repo: searchPlace("Shinjuku") (debounced 350ms)
    Repo->>API: GET /api/geocode?q=Shinjuku
    API-->>Repo: Normalized places (cached + rate-limited)
    Repo-->>UI: Move MapLibre camera to selected coordinates

    Note over UI,PG: 3. Problem Report with Media & Idempotency
    UI->>Repo: submitReport(venueId, cabinetId, mediaUri, clientRequestId)
    Repo->>Repo: Validate MIME/size (<=8MB img / <=25MB vid) & strip EXIF GPS
    Repo->>Storage: PUT report-media/{uid}/{reportUuid}.{ext} (Bearer JWT)
    Storage-->>Repo: Uploaded storage object path
    Repo->>PG: INSERT problem_reports (..., attachment_path, client_request_id)
    alt Success
        PG-->>Repo: 201 Created (RLS + rate-limit trigger passed)
        Repo-->>UI: Success state
    else Duplicate Retry (23505 on client_request_id)
        PG-->>Repo: 409 Conflict (already recorded)
        Repo-->>UI: Treat as idempotent success
    else Rate Limited (P0001 RATE_LIMIT_EXCEEDED)
        PG-->>Repo: 400 / P0001 error
        Repo->>Storage: Best-effort delete orphan attachment
        Repo-->>UI: Show friendly cooldown message (preserve draft)
    end
```
