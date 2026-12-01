# Design System Adaptation & Mobile Navigation Plans

**Source of Truth:** `/srv/antigravity/maimap/DESIGN.md` & `app/globals.css` — **Daylight & Night Editorial Cartography**.  
**Design Rule:** Preserve RHYVIA's unmistakable visual identity and WCAG 2.2 AA rigor without copying desktop layouts onto mobile.  
See navigation diagrams in [06-mobile-navigation.md](./architecture/diagrams/06-mobile-navigation.md).

---

## 1. Design Token Translation (Web → Material 3 & Apple SwiftUI)

### 1.1 Color Palette (Exact Hex Parity)

| RHYVIA Semantic Token | Light (Daylight) | Dark (Night) | Android Material 3 Slot | Apple SwiftUI Asset (`Colors.xcassets`) |
| :--- | :---: | :---: | :--- | :--- |
| `bg-ground` | `#F6F4EF` | `#0E1117` | `background` | `RhyviaColor.ground` |
| `bg-surface` | `#FFFFFF` | `#161B24` | `surface` / `surfaceContainerLowest` | `RhyviaColor.surface` |
| `bg-subtle` | `#EDE9E0` | `#1F2633` | `surfaceVariant` / `surfaceContainer` | `RhyviaColor.subtle` |
| `border-default` | `#D9D4C8` | `#2B3445` | `outlineVariant` | `RhyviaColor.line` |
| `border-strong` | `#B8B0A0` | `#3F4C63` | `outline` | `RhyviaColor.lineStrong` |
| `ink-primary` | `#12151C` | `#F1EFEA` | `onBackground` / `onSurface` | `RhyviaColor.ink` |
| `ink-secondary` | `#464C59` | `#BCC4D3` | `onSurfaceVariant` | `RhyviaColor.inkSecondary` |
| `ink-muted` | `#636978` | `#8F9AAE` | Custom `RhyviaColors.inkMuted` | `RhyviaColor.inkMuted` |
| `accent-primary` (Signal Vermilion) | `#D9361F` | `#E0462E` | `primary` (`onPrimary = #FFFFFF`) | `RhyviaColor.vermilion` |
| `accent-map` (Cobalt Transit) | `#1756D6` | `#4D88FF` | `secondary` (`onSecondary = #FFFFFF`) | `RhyviaColor.cobalt` |
| `status-working` (Emerald) | `#0C7A4D` | `#34D399` | Custom `RhyviaColors.working` + `workingBg` | `RhyviaColor.working` + `workingBg` |
| `status-minor` (Amber) | `#9A5B00` | `#FBBF24` | Custom `RhyviaColors.minor` + `minorBg` | `RhyviaColor.minor` + `minorBg` |
| `status-broken` (Crimson) | `#C12232` | `#F87171` | `error` + `errorContainer` | `RhyviaColor.broken` + `brokenBg` |

- **Song Difficulty Badges:** Mirror all 5 high-contrast light/dark pairs (`BASIC`, `ADVANCED`, `EXPERT`, `MASTER`, `RE:MASTER`) verbatim from `app/globals.css`, always paired with text labels (never color-only).
- **Theme Switching:** Both platforms default to `System` (`prefers-color-scheme`) with a single sequential cycle control (`System → Light → Night → System`) in the top bar / settings that simultaneously updates the MapLibre OpenFreeMap style (`liberty` ↔ `dark`) and system status/navigation bars.

### 1.2 Typography & Dynamic Scaling
- **Display Headings:** `Bricolage Grotesque` (600–800) bundled as static TTF/OTF font assets on both platforms, scaled via Compose `sp` (respecting Android font scale up to 200%) and SwiftUI `.font(.custom("BricolageGrotesque-Bold", size: ..., relativeTo: .title2))` (respecting iOS Dynamic Type).
- **Body / UI:** `Public Sans` (400–600) or platform system sans fallback for CJK/multilingual glyph coverage (Japanese, Korean, Vietnamese, Chinese venue & song titles render crisply via OS fallback fonts).
- **Numeric / Levels / Coordinates:** `JetBrains Mono` with tabular numerals (`fontFeatureSettings = "tnum"` in Compose, `.monospacedDigit()` in SwiftUI) for chart levels (`14+`, `13.7`), BPM, coordinates, distances, and timestamps.

### 1.3 Component & Motion Adaptation
- **What stays consistent:** Zero eyebrows/kickers above headings, zero gradient text, zero nested cards, zero emoji icons (vector icons only: Material Symbols / Lucide-matched SVGs on Android; SF Symbols on Apple), minimum `48dp` (Android) / `44pt` (Apple) touch targets.
- **What adapts natively:**
  - Web modals → Android `ModalBottomSheet` (phones) / centered Dialog (tablets); Apple `.sheet` with detents (iPhone) / `.popover` or form sheet (iPad).
  - Web button press (`scale(0.97)` 150ms) → Android Material ripple + subtle press scale; Apple native button press + subtle `UIImpactFeedbackGenerator(.light)` haptic on "Confirm Working" and report submission (respecting Reduce Motion / `ANIMATOR_DURATION_SCALE`).
  - Web photo gallery → Native horizontal pager / full-screen pinch-to-zoom lightbox with swipe-to-dismiss.

---

## 2. Navigation Architecture by Platform & Form Factor

### 2.1 Primary Destinations (Shared Across Both Platforms)
1. **Map** (Default landing tab on mobile — gets players standing in a city straight to nearby arcades without a marketing landing page wall!)
2. **Songs** (Extensible rhythm-game directory + Song & Chart Database)
3. **Forum** (Community categories, global/venue/game discussions)
4. **Profile** (Sign-in prompt for guests; 4-tab account hub + Settings + Notifications inbox for signed-in users)
5. **Mod** *(Conditional 5th tab / sidebar item — shown ONLY when `profile.role` is `moderator` or `admin` and `!profile.is_banned`; server always enforces authorization)*

### 2.2 Platform-Specific Layouts

| Form Factor | Primary Navigation | Secondary / Detail Pattern | Search & Filter Access |
| :--- | :--- | :--- | :--- |
| **Android Phone** (`< 600dp`) | Bottom `NavigationBar` (4–5 tabs), edge-to-edge with bottom system-bar insets | Push screens on tab `NavHost`; Map shows live canvas first with draggable bottom sheet / toggle for **Filters & List** + floating `Nearby` & `Add Arcade` FAB | Top docked search bar on Map/Songs/Forum; filter chips strip; `ModalBottomSheet` for advanced filters |
| **Android Tablet** (`≥ 600dp`) | Left `NavigationRail` (`600–839dp`) or `PermanentNavigationDrawer` (`≥ 840dp`) | `ListDetailPaneScaffold` (Songs list+detail, Forum list+thread, Mod queue+diff); Map shows persistent 380–420dp side panel beside live MapLibre canvas | Inline filter rail / top search bar; zero modal sheet blocking map |
| **iPhone** (Compact `horizontalSizeClass`) | Native bottom `TabView` with per-tab `NavigationStack` | Standard right-to-left push + interactive swipe-back; Map shows live `MLNMapView` first with native `.sheet` detents (`.height(140)` peek / `.medium` / `.large`) for venue list & filters | `.searchable` modifier on Songs & Forum; floating top search pill + GPS button on Map |
| **iPad** (Regular `horizontalSizeClass`) | Native `NavigationSplitView` sidebar (`Map`, `Songs`, `Forum`, `Profile`, conditional `Mod`, plus quick Game shortcuts) | 2- and 3-column master-detail (`Map` + side directory inspector; `Songs` list + chart detail; `Forum` list + thread; `Mod` queue + diff/media review); supports Slide Over (collapses to compact `TabView`) & hardware `⌘F`/`⌘R` shortcuts | Persistent toolbar search + inline filter controls + pointer hover effects |

### 2.3 Deep-Link Routing Matrix (Universal Links & App Links)

| URL Pattern | Destination | Auth Required? |
| :--- | :--- | :---: |
| `https://rhyvia.app/auth/callback?...` / `rhyvia://auth/callback?...` | Auth PKCE code exchange → return to prior screen | No |
| `https://rhyvia.app/auth/reset-password?...` | Set New Password screen | Recovery token |
| `https://rhyvia.app/map?games=...&nearby=1` | Map tab with pre-applied game filter / Nearby prompt | No |
| `https://rhyvia.app/venues/{slug}` | Venue Detail screen | No |
| `https://rhyvia.app/venues/new` | Add Arcade submission flow (redirects to Sign In if guest) | Yes |
| `https://rhyvia.app/songs?game=...&q=...` | Songs tab with pre-applied filters | No |
| `https://rhyvia.app/forum/{id}` | Forum Thread Detail screen (optional `?post={postId}` highlight) | No |
| `https://rhyvia.app/profile?tab=...` | Profile tab at selected section (`info`, `security`, `linked`, `content`, `contributions`) | Yes |
| `https://rhyvia.app/mod?tab=...` | Moderation Console (redirects with notice if non-mod) | Mod / Admin |
