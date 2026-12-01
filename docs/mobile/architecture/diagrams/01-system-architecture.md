# Diagram 01 — Overall RHYVIA System Architecture

Visualizes how the existing Next.js web client (`maimap`) and the two independent native mobile applications (`rhyvia-android/` and `rhyvia-apple/`) share Supabase (Auth, PostgreSQL/PostGIS with RLS + `SECURITY DEFINER` RPCs, Storage, Edge Functions), targeted HTTP endpoints (`/api/geocode`, `/api/v1/meta`), OpenFreeMap vector tiles, and push delivery services.

```mermaid
flowchart TB
    subgraph Clients["Client Applications (Independent Repositories)"]
        WEB["RHYVIA Web (Next.js 16 / React 19 / MapLibre GL JS)"]
        AND["rhyvia-android (Kotlin / Compose / MapLibre OpenGL)"]
        IOS["rhyvia-apple (Swift 6 / SwiftUI / MapLibre Metal)"]
    end

    subgraph WebEdge["RHYVIA Web & Edge HTTP Layer (maimap)"]
        API_GEO["GET /api/geocode (Photon Proxy + Rate Limit)"]
        API_META["GET /api/v1/meta (Version Gate + Feature Flags)"]
        WELLKNOWN["/.well-known (AASA & assetlinks.json)"]
        WEB_ACC["/account/delete & /auth/reset-password"]
    end

    subgraph Supabase["Supabase Shared Backend"]
        AUTH["Supabase Auth (Email + Discord/Google PKCE)"]
        POSTGREST["PostgREST & RPC Gateway (RLS Enforced)"]
        DB["PostgreSQL + PostGIS + pg_trgm (19 Tables incl. Notifications, Triggers, 17 RPCs)"]
        STORAGE["Supabase Storage (venue-media <= 8MB, report-media <= 25MB)"]
        EF_ACC["Edge Functions: account-delete & account-export"]
        EF_PUSH["Edge Function: dispatch-push (v1.0 MVP)"]
    end

    subgraph External["External Services"]
        OFM["OpenFreeMap Vector Styles (liberty / dark)"]
        PHOTON["Photon Geocoder (photon.komoot.io)"]
        YT["YouTube External Search"]
        PUSH["FCM (Android) & APNs (Apple)"]
    end

    WEB --> API_GEO
    AND --> API_GEO
    IOS --> API_GEO

    AND --> API_META
    IOS --> API_META
    AND --> WELLKNOWN
    IOS --> WELLKNOWN
    WEB --> WEB_ACC

    WEB --> AUTH
    AND --> AUTH
    IOS --> AUTH

    WEB --> POSTGREST
    AND --> POSTGREST
    IOS --> POSTGREST

    POSTGREST --> DB
    AUTH --> DB

    WEB --> STORAGE
    AND --> STORAGE
    IOS --> STORAGE

    AND --> EF_ACC
    IOS --> EF_ACC
    EF_ACC --> DB
    EF_ACC --> STORAGE
    EF_ACC --> AUTH

    DB --> EF_PUSH
    EF_PUSH --> PUSH
    PUSH --> AND
    PUSH --> IOS

    WEB --> OFM
    AND --> OFM
    IOS --> OFM

    API_GEO --> PHOTON
    WEB --> YT
    AND --> YT
    IOS --> YT
```
