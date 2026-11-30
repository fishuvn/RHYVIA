# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

Next.js (App Router) + TypeScript + Tailwind CSS v4 + Supabase (PostgreSQL with PostGIS + Supabase Auth with Email, Discord & Google OAuth) + MapLibre GL JS / OpenStreetMap. Cloud deployment targeting Vercel (with Cloudflare compatibility kept clean).

## Users

- **Rhythm-game players worldwide** looking for arcades that have specific rhythm game cabinets (e.g., maimai DX, CHUNITHM, SOUND VOLTEX, DDR, IIDX, Taiko no Tatsujin, Pump It Up, WACCA, O.N.G.E.K.I.)—either near their current location while traveling/commuting or in another city/country they plan to visit.
- **Regular local arcade players** who check cabinet condition before making a trip, report broken buttons/screens/network outages immediately, propose venue/cabinet updates when lineups or prices change, and discuss local scenes, events, and hardware maintenance in the community forum.
- **Community moderators and admins** who review and approve venue additions/edits (with change history), manage problem reports, maintain the global rhythm-game catalog, and moderate forum discussions.

## Product Purpose

RHYVIA ("One rhythm. Many worlds.") is a global, community-driven arcade locator and community platform for rhythm-game enthusiasts worldwide. It replaces the legacy single-game `maimap` site with a clean rebuild covering all major rhythm games, live GPS location and nearby discovery, per-cabinet problem reporting, auditable venue updates, and an integrated global and per-venue forum.

Success means a player anywhere in the world can open RHYVIA without logging in, find working cabinets for their specific rhythm game nearby in seconds, trust the venue's current cabinet status, report issues on the spot when signed in, and connect with players through the integrated forum.

## Positioning

Unlike single-franchise locators or static spreadsheet directories, RHYVIA unifies multi-game worldwide cabinet discovery (PostGIS spatial nearby search on open-source MapLibre/OSM maps with zero Google Maps API lock-in), live community problem reporting, auditable moderator-verified venue history, and a first-class global + per-venue forum in one platform.

## Operating Context

- Used on mobile browsers while out in the city or traveling (finding nearby arcades with live GPS, reporting a broken cabinet standing right in front of it) and on desktop browsers when planning trips, updating venue lineups, moderating queues, or participating in forum discussions.
- Guests can browse the global map, run Find Nearby searches, inspect venue/cabinet statuses and problem reports, and read forum threads without creating an account.
- Signed-in users (Email, Discord, or Google via Supabase Auth) can immediately submit problem reports and forum posts/replies, and submit new venues or venue edits into a moderated verification flow with full change history.

## Capabilities and Constraints

- **Worldwide rhythm-game map & Find Nearby**: Interactive MapLibre GL / OpenStreetMap map with browser live geolocation (`watchPosition`), radius-based PostGIS nearby search, game-specific multi-select filtering, and cabinet condition filtering.
- **Extensible global rhythm-game catalog**: Pre-seeded with major global rhythm games (maimai DX, CHUNITHM, O.N.G.E.K.I., SOUND VOLTEX, DDR, beatmania IIDX, Taiko no Tatsujin, Pump It Up, WACCA, jubeat, pop'n music, GITADORA, GROOVE COASTER, DANCERUSH STARDOM), extensible by admins.
- **Per-venue cabinet & media tracking**: Tracks game titles, cabinet units/editions, payment method, credit/coin cost, working status, notes, categorized real machine/atmosphere venue photos (`venue-media`), and one-click external Google Maps directions.
- **Instant problem reporting**: Logged-in users can immediately report cabinet or venue issues (hardware, network, payment, closed venue, wrong pin) with optional photo or video evidence (`report-media`); reports surface immediately on the venue and can be resolved/dismissed by moderators.
- **Moderated venue updates with change history**: New venues and edits to venue details/coordinates/cabinets are submitted as change requests with diffs and applied atomically upon moderator approval, recording an auditable revision history.
- **Integrated forum**: Global categories plus venue-linked and game-tagged discussion threads with nested replies, reactions, search, and content flagging.
- **Rhythm-game song database** (inspired by `arcade-songs.zetaraku.dev`): Searchable, filterable song & chart catalog per rhythm game featuring song title, artist, genre/category, difficulty levels & chart types (e.g., BASIC/EXPERT/MASTER/Re:MASTER, level string & numeric constant), date added to the game & version, and direct YouTube gameplay-video search links (plus optional curated video links). Public read for all guests; extensible by admins/moderators (including bulk JSON import).
- **Clean fresh start**: Rebuilt cleanly on `main`; legacy `maimap` 60-venue dataset is wiped rather than migrated.
- **Undecided product facts**: Primary cloud host choice between Vercel and Cloudflare (architecture supports Vercel by default and avoids Node-only traps that block Cloudflare OpenNext); custom domain name and final OAuth app credentials (supplied at deploy time via environment variables).

## Brand Commitments

- **Name**: RHYVIA
- **Tagline**: "One rhythm. Many worlds."
- **Identity**: Community platform for rhythm-game enthusiasts worldwide (no longer limited to maimai DX or the old `MaiMap` name).

## Evidence on Hand

- Clean greenfield venue dataset on launch (no migrated legacy venues; do not fabricate venue counts, player counts, testimonials, or fake arcade listings in production copy).
- Pre-seeded canonical catalog of major global rhythm games.
- Existing repository (`fishuvn/maimap`) preserves legacy v1 code in git history prior to the clean rebuild.

## Product Principles

1. **Zero-friction discovery**: Guests find working cabinets for their game nearby immediately—no login wall, no map API key errors.
2. **Freshness over completeness**: Honest empty states and timestamped cabinet problem reports beat stale, unverified arcade directories.
3. **Fast reporting, safe editing**: Players flag broken cabinets in seconds (instant visibility), while venue metadata and new locations pass through auditable, reversible moderation.
4. **Community anchored to places**: Forum conversations connect seamlessly to specific venues and rhythm games while supporting broader global discussion.
5. **Mobile-in-the-arcade ergonomics**: Live GPS, Find Nearby, and problem reporting work effortlessly one-handed on a phone screen.

## Accessibility & Inclusion

- Target WCAG 2.2 AA compliance across all surfaces: keyboard-accessible map list alternatives, high-contrast status indicators (never color-only), accessible forms/dialogs, proper focus management, and `prefers-reduced-motion` support.
