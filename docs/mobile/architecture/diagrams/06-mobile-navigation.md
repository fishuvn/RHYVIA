# Diagram 06 — Mobile Navigation Topologies (Phone & Tablet / iPad)

Compares how RHYVIA's top-level destinations adapt naturally across Android Phone, Android Tablet (`WindowSizeClass`), iPhone (`compact`), and iPad (`regular` `NavigationSplitView`), plus role-gated Moderation entry and deep-link routing.

```mermaid
flowchart LR
    subgraph DeepLinks["Inbound Deep Links (Universal Links / App Links / Push)"]
        DL_AUTH["/auth/callback & /auth/reset-password"]
        DL_VENUE["/venues/{id}"]
        DL_SONG["/songs/{id}"]
        DL_THREAD["/forum/{threadId}"]
    end

    subgraph AndroidPhone["Android Phone (Compact: NavigationBar)"]
        AP_NAV["Bottom NavigationBar: Map | Games | Songs | Community"]
        AP_TOP["TopBar Actions: Search, Notifications (M6), Profile"]
        AP_MAP["Map + Draggable BottomSheet -> Venue Detail"]
    end

    subgraph AndroidTablet["Android Tablet (Medium/Expanded: NavigationRail)"]
        AT_RAIL["NavigationRail: Map | Games | Songs | Community | Profile | Mod*"]
        AT_SPLIT["ListDetailPaneScaffold: Persistent List + Live Map / Detail Pane"]
    end

    subgraph AppleiPhone["iPhone (Compact: TabView)"]
        IP_TAB["Bottom TabView: Map | Games | Songs | Community"]
        IP_TOP["NavigationBar: Notifications (M6), Profile"]
        IP_MAP["Map + Detent Sheet -> Venue Detail"]
    end

    subgraph AppleiPad["iPad (Regular: NavigationSplitView)"]
        PD_SIDE["Sidebar: Map | Games | Songs | Community | Profile | Notifications | Mod*"]
        PD_COLS["2-Col / 3-Col Master-Detail + Cmd-F Search + Pointer Hover"]
    end

    subgraph SharedModals["Modal & Role-Gated Flows"]
        M_AUTH["Auth Sheet (Guest -> Sign In / OAuth PKCE)"]
        M_REPORT["Problem Report Sheet (Photo/Video)"]
        M_PROPOSE["Propose New Venue / Edit Sheet"]
        M_MOD["Moderation Console (Only if role in moderator, admin)"]
    end

    DL_AUTH --> M_AUTH
    DL_VENUE --> AP_MAP
    DL_VENUE --> AT_SPLIT
    DL_VENUE --> IP_MAP
    DL_VENUE --> PD_COLS
    DL_SONG --> AP_NAV
    DL_SONG --> PD_COLS
    DL_THREAD --> AP_NAV
    DL_THREAD --> PD_COLS

    AP_MAP --> M_REPORT
    AP_MAP --> M_PROPOSE
    IP_MAP --> M_REPORT
    IP_MAP --> M_PROPOSE
    AT_RAIL --> M_MOD
    PD_SIDE --> M_MOD
```
