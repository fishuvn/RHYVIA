# Diagram 04 — Android Clean Architecture & Module Graph (`rhyvia-android/`)

Depicts the modular Gradle architecture for `rhyvia-android/`: strict unidirectional dependency flow (`:app` -> `:feature:*` -> `:core:*`), UDF/MVVM presentation, zero native `.so` dependencies outside MapLibre OpenGL (`13.7.1`), and Hilt DI wiring.

```mermaid
flowchart TD
    APP[":app (MainActivity, Adaptive NavHost, Hilt Graph, Version Gate)"]

    subgraph Features["Feature Modules (Jetpack Compose + UDF ViewModels)"]
        F_AUTH[":feature:auth (Email, PKCE Custom Tabs, Reset)"]
        F_MAP[":feature:map (MapLibre OpenGL 13.7.1, Clustering, GPS)"]
        F_GAMES[":feature:games (Directory + Tablet ListDetail)"]
        F_SONGS[":feature:songs (search_songs, Charts, YouTube)"]
        F_VENUE[":feature:venue (Detail, Photos, Reports, Edits, History)"]
        F_FORUM[":feature:forum (Threads, Replies, SafeMarkdown, Flags)"]
        F_PROF[":feature:profile (4-Tab Profile, Export, Delete Account)"]
        F_NOTIF[":feature:notifications (Inbox, Preferences, M6)"]
        F_MOD[":feature:moderation (Role-Gated Queues, ExoPlayer, M6)"]
    end

    subgraph Core["Core Modules (Strict Lower Layers)"]
        C_DS[":core:designsystem (M3 Daylight/Night Tokens, SafeMarkdown)"]
        C_NET[":core:network (supabase-kt 3.9.0, Ktor OkHttp, OpenAPI DTOs)"]
        C_AUTH[":core:auth (SessionManager, DataStore + Google Tink)"]
        C_DB[":core:database (Room on OS SQLite - Zero Native .so)"]
        C_PUSH[":core:push (PushProvider Interface + FCM Impl, M6)"]
        C_MOD[":core:model (Pure Kotlin Domain Models & Validators)"]
    end

    APP --> F_AUTH
    APP --> F_MAP
    APP --> F_GAMES
    APP --> F_SONGS
    APP --> F_VENUE
    APP --> F_FORUM
    APP --> F_PROF
    APP --> F_NOTIF
    APP --> F_MOD

    F_AUTH --> C_DS
    F_AUTH --> C_AUTH
    F_MAP --> C_DS
    F_MAP --> C_NET
    F_MAP --> C_DB
    F_GAMES --> C_DS
    F_GAMES --> C_NET
    F_GAMES --> C_DB
    F_SONGS --> C_DS
    F_SONGS --> C_NET
    F_SONGS --> C_DB
    F_VENUE --> C_DS
    F_VENUE --> C_NET
    F_VENUE --> C_DB
    F_VENUE --> C_AUTH
    F_FORUM --> C_DS
    F_FORUM --> C_NET
    F_FORUM --> C_AUTH
    F_PROF --> C_DS
    F_PROF --> C_AUTH
    F_PROF --> C_NET
    F_NOTIF --> C_DS
    F_NOTIF --> C_NET
    F_NOTIF --> C_PUSH
    F_MOD --> C_DS
    F_MOD --> C_NET
    F_MOD --> C_AUTH

    C_NET --> C_MOD
    C_DB --> C_MOD
    C_AUTH --> C_NET
    C_AUTH --> C_MOD
    C_DS --> C_MOD
```
