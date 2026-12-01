# Diagram 05 — Apple Swift 6 / SwiftUI Architecture & iPad Adaptive Graph (`rhyvia-apple/`)

Shows the Swift 6 strict-concurrency modular package architecture for `rhyvia-apple/`, adaptive iPhone/iPad routing (`TabView` vs. `NavigationSplitView`), `@Observable` feature coordinators, `UIViewRepresentable` MapLibre Native iOS `7.0.0`, SwiftData `@ModelActor`, and Apple Keychain isolation.

```mermaid
flowchart TD
    APP["RhyviaApp (Scene, RootNavigationView, DeepLinkRouter, VersionGate)"]

    subgraph Shell["Adaptive Presentation Shell (iOS 17+ / iPadOS 17+)"]
        IPHONE["iPhone Compact: TabView + NavigationStack + Detent Sheets"]
        IPAD["iPad Regular: NavigationSplitView + Sidebar + Keyboard/Pointer"]
    end

    subgraph Features["RhyviaFeatures (Swift Packages, @Observable + Swift 6 Concurrency)"]
        F_AUTH["AuthFeature (Email, ASWebAuthenticationSession PKCE)"]
        F_MAP["MapFeature (MLNMapView UIViewRepresentable + CoreLocation)"]
        F_GAMES["GamesFeature (Catalog Grid & Split Detail)"]
        F_SONGS["SongsFeature (search_songs, Charts, YouTube)"]
        F_VENUE["VenueFeature (Detail, PhotosPicker, AVPlayer/Upload, History)"]
        F_FORUM["ForumFeature (Threads, Replies, SafeMarkdownView, Flags)"]
        F_PROF["ProfileFeature (4-Tab Profile, ShareLink Export, Delete)"]
        F_NOTIF["NotificationsFeature (Inbox, Preferences, APNs, M6)"]
        F_MOD["ModerationFeature (Role-Gated Diffs, AVPlayer Reports, M6)"]
    end

    subgraph Core["Foundation Swift Packages (Sendable + Actor-Isolated)"]
        P_DS["RhyviaDesignSystem (Daylight/Night Assets, Dynamic Type, SafeMarkdown)"]
        P_NET["RhyviaNetworking (supabase-swift 2.55.8, URLSession, Sendable DTOs)"]
        P_AUTH["RhyviaAuth (AuthCoordinator, Keychain ThisDeviceOnly)"]
        P_DB["RhyviaPersistence (SwiftData @ModelActor Bounded Cache)"]
        P_CORE["RhyviaCore (Domain Models, Validators, YoutubeQueryBuilder)"]
    end

    APP --> IPHONE
    APP --> IPAD

    IPHONE --> Features
    IPAD --> Features

    F_AUTH --> P_DS
    F_AUTH --> P_AUTH
    F_MAP --> P_DS
    F_MAP --> P_NET
    F_MAP --> P_DB
    F_GAMES --> P_DS
    F_GAMES --> P_NET
    F_GAMES --> P_DB
    F_SONGS --> P_DS
    F_SONGS --> P_NET
    F_SONGS --> P_DB
    F_VENUE --> P_DS
    F_VENUE --> P_NET
    F_VENUE --> P_DB
    F_VENUE --> P_AUTH
    F_FORUM --> P_DS
    F_FORUM --> P_NET
    F_FORUM --> P_AUTH
    F_PROF --> P_DS
    F_PROF --> P_AUTH
    F_PROF --> P_NET
    F_NOTIF --> P_DS
    F_NOTIF --> P_NET
    F_MOD --> P_DS
    F_MOD --> P_NET
    F_MOD --> P_AUTH

    P_NET --> P_CORE
    P_DB --> P_CORE
    P_AUTH --> P_NET
    P_AUTH --> P_CORE
    P_DS --> P_CORE
```
