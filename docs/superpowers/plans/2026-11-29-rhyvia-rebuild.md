# RHYVIA Clean Rebuild Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rebuild `fishuvn/maimap` cleanly on `main` into **RHYVIA** (*"One rhythm. Many worlds."*) — a global multi-rhythm-game arcade locator with live GPS/nearby search, instant problem reporting, moderated venue updates with revision history, an integrated global + per-venue forum, and a searchable rhythm-game song & chart database.

**Architecture:** Next.js App Router + TypeScript + Tailwind CSS v4 frontend backed by Supabase (PostgreSQL + PostGIS spatial RPCs, Row-Level Security, and Supabase Auth with Email, Discord, and Google OAuth) and MapLibre GL JS over free OpenFreeMap vector tiles. All mutations validate inputs with Zod in Next.js Server Actions / Route Handlers and enforce authorization in Postgres RLS and `SECURITY DEFINER` RPCs; landing surface `/` follows Impeccable comp-first design (`buildPath: "comp"`), while app workspaces (`/map`, `/venues`, `/songs`, `/forum`, `/mod`) follow code-first design anchored to `DESIGN.md`.

**Tech Stack:** Next.js 16 (App Router), React 19, TypeScript 5, Tailwind CSS v4, `@supabase/supabase-js`, `@supabase/ssr`, PostgreSQL + PostGIS + `pg_trgm`, `maplibre-gl`, `zod`, `lucide-react`, `date-fns`, Vitest, Testing Library, Playwright.

**Spec:** `docs/superpowers/specs/2026-11-29-rhyvia-rebuild-design.md`

## Global Constraints

- Brand name is **RHYVIA**; tagline is **"One rhythm. Many worlds."**; legacy `MaiMap` branding, SQLite (`better-sqlite3`), Leaflet, Google Maps (`@vis.gl/react-google-maps`), and the old 60-venue `data/locations.json` must be removed from `main` (old commits stay in git history).
- Fresh empty `venues` table on launch; never fabricate fake arcade venues, player counts, or testimonials in production UI or seed scripts. Only the 14 canonical rhythm games and 5 forum categories are pre-seeded.
- Guests must be able to browse `/`, `/map`, Find Nearby, `/venues/[slug]`, `/songs`, `/forum`, and `/forum/[id]` without signing in.
- Instant `problem_reports` stay advisory (never silently overwrite `venue_cabinets.condition`); `working_only` requires `condition = 'working'` and zero open `high`-severity reports.
- `venues.is_verified` is a separate on-site verification tier (default `false` on venue creation unless checked by approving mod; coordinate updates reset it to `false` unless re-confirmed).
- `cabinet_change` uses granular `{ add, update, remove }` keyed by `cabinet_id` with `base_revision_id` optimistic concurrency checks; every approved/direct/reverted venue change writes an immutable `venue_revisions` row.
- Banned users (`profiles.is_banned = true`) are blocked from all writes (RLS + actions) and restricted routes (`/venues/new`, `/mod`) with an "Account Suspended" banner while keeping read-only public browsing.
- Target Vercel (Node runtime) without local-disk writes or native DB addons so Cloudflare OpenNext stays cleanly portable; meet WCAG 2.2 AA across all surfaces.

## Review Focus

- **Antimeridian viewport bounds on `/map`**: Panning across 180° longitude yields `minLng > maxLng` (e.g. `170` to `-170`); bounds normalization and `get_venues_in_bounds` must split the envelope instead of returning zero venues. (Pinned in Task 2)
- **Stale concurrent venue edits & cabinet FK preservation**: Approving a `venue_change_requests` row whose `base_revision_id` lags the venue's latest revision must raise a conflict unless `p_force_apply = true`, and cabinet updates must never wipe `cabinet_id` rows referenced by `problem_reports`. (Pinned in Task 2 & Task 6)
- **XSS and unsafe URL schemes in forum posts, venue notes, and song YouTube URLs**: Raw HTML/script tags and `javascript:`/`data:` URLs in Markdown or `youtube_url` fields must be rejected or stripped; curated `youtube_url` allows only `https://www.youtube.com/...` or `https://youtu.be/...`. (Pinned in Task 2 & Task 8)
- **Unicode / special characters & "+" difficulty parsing in Song Database**: Song titles containing symbols/CJK (`☆*:.｡. o(≧▽≦)o .｡.:*☆`, `†Яiпity†`) and levels like `"13+"` (`13.7`) must encode cleanly into YouTube search URLs and parse/filter reliably by numeric level range. (Pinned in Task 2 & Task 7)
- **Unconfigured Supabase env vars & upstream geocoder / geolocation failures**: Missing `NEXT_PUBLIC_SUPABASE_URL`/`ANON_KEY` must not crash builds or SSR, and `/api/geocode` must reject short/abusive queries and handle Photon/Nominatim timeouts gracefully. (Pinned in Task 1 & Task 5)

---

### Task 1: Clean Slate Reset, Next.js/Supabase Scaffold & Route Guards

**Files:**
- Delete: legacy `app/`, `components/`, `data/`, `lib/`, `public/favicon.ico`, `public/icon.png`, `proxy.ts`
- Modify: `package.json`, `next.config.ts`, `tsconfig.json`, `.gitignore`
- Create: `.env.example`, `vitest.config.ts`, `lib/env.ts`, `lib/supabase/client.ts`, `lib/supabase/server.ts`, `lib/supabase/middleware.ts`, `lib/auth/route-policy.ts`, `proxy.ts`
- Test: `tests/lib/env.test.ts`, `tests/lib/route-policy.test.ts`

**Interfaces:**
- Consumes: none (foundation task)
- Produces:
  - `lib/env.ts`: `getPublicEnv(): { supabaseUrl: string | null; supabaseAnonKey: string | null; mapStyleUrl: string; siteUrl: string }`, `isSupabaseConfigured(): boolean`
  - `lib/supabase/client.ts`: `createBrowserSupabaseClient()`
  - `lib/supabase/server.ts`: `createServerSupabaseClient()`, `getCurrentUserWithProfile()`
  - `lib/auth/route-policy.ts`: `evaluateRouteAccess(pathname: string, session: { authenticated: boolean; role: UserRole; isBanned: boolean } | null): { allow: true } | { allow: false; redirectTo: string; reason: 'unauthenticated' | 'banned' | 'forbidden' }`

- [ ] **Step 1: Reset legacy files and configure clean dependencies**

Remove legacy `app/`, `components/`, `data/`, `lib/`, `proxy.ts`, `public/favicon.ico`, `public/icon.png` (keep `.git`, `LICENSE`, `PRODUCT.md`, `.impeccable/`, `docs/`). Update `package.json` to name `"rhyvia"`, remove `better-sqlite3`, `bcryptjs`, `jose`, `leaflet`, `react-leaflet`, `@vis.gl/react-google-maps`, and add `@supabase/supabase-js`, `@supabase/ssr`, `maplibre-gl`, `zod`, `vitest`, `@vitejs/plugin-react`, `@testing-library/react`, `jsdom`. Run `npm install`. Create `.env.example` with `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `NEXT_PUBLIC_MAP_STYLE_URL` (default `https://tiles.openfreemap.org/styles/liberty`), `NEXT_PUBLIC_SITE_URL`.

- [ ] **Step 2: Write failing tests for env resilience and route access policy**

In `tests/lib/env.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { getPublicEnv, isSupabaseConfigured } from '@/lib/env';

describe('env config', () => {
  it('returns unconfigured state and default OpenFreeMap style when env vars are absent', () => {
    const env = getPublicEnv({});
    expect(env.supabaseUrl).toBeNull();
    expect(env.supabaseAnonKey).toBeNull();
    expect(env.mapStyleUrl).toBe('https://tiles.openfreemap.org/styles/liberty');
    expect(isSupabaseConfigured({})).toBe(false);
  });

  it('detects configured Supabase env and respects custom map style override', () => {
    const raw = {
      NEXT_PUBLIC_SUPABASE_URL: 'https://abc.supabase.co',
      NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon-key',
      NEXT_PUBLIC_MAP_STYLE_URL: 'https://example.com/style.json',
    };
    expect(isSupabaseConfigured(raw)).toBe(true);
    expect(getPublicEnv(raw).mapStyleUrl).toBe('https://example.com/style.json');
  });
});
```

In `tests/lib/route-policy.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { evaluateRouteAccess } from '@/lib/auth/route-policy';

describe('evaluateRouteAccess', () => {
  it('allows guests on public discovery and read routes', () => {
    for (const path of ['/', '/map', '/venues/round1-shinjuku', '/songs', '/forum', '/forum/123']) {
      expect(evaluateRouteAccess(path, null)).toEqual({ allow: true });
    }
  });

  it('redirects unauthenticated users from /venues/new, /profile, and /mod', () => {
    expect(evaluateRouteAccess('/venues/new', null)).toEqual({
      allow: false,
      redirectTo: '/auth/login?next=%2Fvenues%2Fnew',
      reason: 'unauthenticated',
    });
    expect(evaluateRouteAccess('/mod', null)).toEqual({
      allow: false,
      redirectTo: '/auth/login?next=%2Fmod',
      reason: 'unauthenticated',
    });
  });

  it('blocks banned users on /venues/new and /mod while allowing read-only routes', () => {
    const banned = { authenticated: true, role: 'user' as const, isBanned: true };
    expect(evaluateRouteAccess('/map', banned)).toEqual({ allow: true });
    expect(evaluateRouteAccess('/songs', banned)).toEqual({ allow: true });
    expect(evaluateRouteAccess('/venues/new', banned)).toEqual({
      allow: false,
      redirectTo: '/map?notice=suspended',
      reason: 'banned',
    });
    expect(evaluateRouteAccess('/mod', { authenticated: true, role: 'moderator', isBanned: true })).toEqual({
      allow: false,
      redirectTo: '/map?notice=suspended',
      reason: 'banned',
    });
  });

  it('restricts /mod to non-banned moderators and admins', () => {
    expect(evaluateRouteAccess('/mod', { authenticated: true, role: 'user', isBanned: false })).toEqual({
      allow: false,
      redirectTo: '/map',
      reason: 'forbidden',
    });
    expect(evaluateRouteAccess('/mod', { authenticated: true, role: 'moderator', isBanned: false })).toEqual({
      allow: true,
    });
  });
});
```

- [ ] **Step 3: Run tests to verify they fail**

Run: `npx vitest run tests/lib/env.test.ts tests/lib/route-policy.test.ts`
Expected: FAIL (modules not found).

- [ ] **Step 4: Implement env helper, Supabase SSR helpers, route policy, and `proxy.ts`**

Implement `lib/env.ts`, `lib/auth/route-policy.ts`, `lib/supabase/client.ts`, `lib/supabase/server.ts`, `lib/supabase/middleware.ts`, and `proxy.ts` (Next.js 16 proxy entrypoint calling `updateSession` and `evaluateRouteAccess`, bypassing Supabase calls cleanly when `!isSupabaseConfigured()`).

- [ ] **Step 5: Run tests to verify pass and commit**

Run: `npx vitest run tests/lib/env.test.ts tests/lib/route-policy.test.ts`
Expected: PASS (all tests green).

```bash
git add -A
git commit -m "chore: reset repo for RHYVIA rebuild with Next.js, Supabase SSR, and route guards"
```

---

### Task 2: Supabase PostGIS Schema, RLS Policies, RPCs, Seed & Shared Domain Logic

**Files:**
- Create: `supabase/migrations/202611290001_extensions_and_core.sql`
- Create: `supabase/migrations/202611290002_forum_and_songs.sql`
- Create: `supabase/migrations/202611290003_rls_and_rpcs.sql`
- Create: `supabase/seed.sql`
- Create: `lib/types/database.ts`
- Create: `lib/geo/bounds.ts`
- Create: `lib/songs/youtube.ts`
- Create: `lib/validation/schemas.ts`
- Test: `tests/lib/bounds.test.ts`, `tests/lib/youtube.test.ts`, `tests/lib/validation.test.ts`, `tests/supabase/migrations.test.ts`

**Interfaces:**
- Consumes: `lib/env.ts`
- Produces:
  - SQL tables: `profiles`, `games`, `venues`, `venue_cabinets`, `problem_reports`, `venue_change_requests`, `venue_revisions`, `forum_categories`, `forum_threads`, `forum_posts`, `forum_votes`, `content_flags`, `songs`, `song_charts`
  - SQL RPCs: `search_nearby_venues`, `get_venues_in_bounds`, `confirm_cabinet_working`, `approve_venue_change_request`, `reject_venue_change_request`, `mod_update_venue`, `set_venue_verified`, `revert_venue_revision`, `set_user_ban`, `search_songs`
  - `lib/geo/bounds.ts`: `splitAntimeridianBounds(bounds: ViewportBounds): ViewportBounds[]`, `haversineDistanceKm(a: LatLng, b: LatLng): number`
  - `lib/songs/youtube.ts`: `buildYoutubeGameplaySearchUrl(params: { gameName: string; title: string; difficulty?: string; chartType?: string }): string`, `sanitizeCuratedYoutubeUrl(raw: string | null | undefined): string | null`, `parseLevelValue(levelDisplay: string): number | null`
  - `lib/validation/schemas.ts`: `problemReportSchema`, `createVenueRequestSchema`, `updateVenueRequestSchema`, `cabinetChangeRequestSchema`, `forumThreadSchema`, `forumPostSchema`, `songUpsertSchema`, `profileUpdateSchema`
  - `lib/types/database.ts`: strict TypeScript interfaces matching all tables and RPC returns.

- [ ] **Step 1: Write failing tests for antimeridian bounds, YouTube/level parsing, Zod schemas, and SQL security invariants**

In `tests/lib/bounds.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { splitAntimeridianBounds, haversineDistanceKm } from '@/lib/geo/bounds';

describe('geo bounds', () => {
  it('keeps normal bounding box intact', () => {
    const b = { minLat: 10, minLng: 105, maxLat: 22, maxLng: 110 };
    expect(splitAntimeridianBounds(b)).toEqual([b]);
  });

  it('splits antimeridian-crossing viewport into eastern and western envelopes', () => {
    const boxes = splitAntimeridianBounds({ minLat: -40, minLng: 170, maxLat: 40, maxLng: -170 });
    expect(boxes).toEqual([
      { minLat: -40, minLng: 170, maxLat: 40, maxLng: 180 },
      { minLat: -40, minLng: -180, maxLat: 40, maxLng: -170 },
    ]);
  });

  it('computes Tokyo to Osaka distance within expected range', () => {
    const km = haversineDistanceKm({ lat: 35.6762, lng: 139.6503 }, { lat: 34.6937, lng: 135.5023 });
    expect(km).toBeGreaterThan(390);
    expect(km).toBeLessThan(410);
  });
});
```

In `tests/lib/youtube.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { buildYoutubeGameplaySearchUrl, sanitizeCuratedYoutubeUrl, parseLevelValue } from '@/lib/songs/youtube';

describe('song youtube & level helpers', () => {
  it('encodes unicode and symbol-heavy titles into YouTube search URLs', () => {
    const url = buildYoutubeGameplaySearchUrl({
      gameName: 'maimai DX',
      title: '☆*:.｡. o(≧▽≦)o .｡.:*☆',
      difficulty: 'MASTER',
      chartType: 'DX',
    });
    expect(url.startsWith('https://www.youtube.com/results?search_query=')).toBe(true);
    const q = new URL(url).searchParams.get('search_query');
    expect(q).toBe('maimai DX ☆*:.｡. o(≧▽≦)o .｡.:*☆ MASTER DX gameplay');
  });

  it('accepts only https YouTube links and rejects javascript: or non-YouTube URLs', () => {
    expect(sanitizeCuratedYoutubeUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toBe('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    expect(sanitizeCuratedYoutubeUrl('https://youtu.be/dQw4w9WgXcQ')).toBe('https://youtu.be/dQw4w9WgXcQ');
    expect(sanitizeCuratedYoutubeUrl('javascript:alert(1)')).toBeNull();
    expect(sanitizeCuratedYoutubeUrl('https://evil.example/watch?v=123')).toBeNull();
  });

  it('parses plus-tier difficulty display strings into numeric values', () => {
    expect(parseLevelValue('13+')).toBe(13.7);
    expect(parseLevelValue('14')).toBe(14.0);
    expect(parseLevelValue('18')).toBe(18.0);
    expect(parseLevelValue('?')).toBeNull();
  });
});
```

In `tests/lib/validation.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { cabinetChangeRequestSchema, problemReportSchema, songUpsertSchema } from '@/lib/validation/schemas';

describe('validation schemas', () => {
  it('requires base_revision_id and granular add/update/remove arrays on cabinetChangeRequestSchema', () => {
    const ok = cabinetChangeRequestSchema.safeParse({
      venueId: '11111111-1111-4111-8111-111111111111',
      baseRevisionId: '22222222-2222-4222-8222-222222222222',
      reason: 'Added second maimai DX cab and updated pricing',
      payload: {
        add: [{ gameId: '33333333-3333-4333-8333-333333333333', label: 'Cab #2', paymentType: 'card', priceAmount: 20000, priceCurrency: 'VND' }],
        update: [],
        remove: [],
      },
    });
    expect(ok.success).toBe(true);
  });

  it('rejects empty cabinet change requests with zero operations', () => {
    const bad = cabinetChangeRequestSchema.safeParse({
      venueId: '11111111-1111-4111-8111-111111111111',
      baseRevisionId: '22222222-2222-4222-8222-222222222222',
      reason: 'No-op edit',
      payload: { add: [], update: [], remove: [] },
    });
    expect(bad.success).toBe(false);
  });

  it('rejects non-YouTube URLs in songUpsertSchema', () => {
    const bad = songUpsertSchema.safeParse({
      gameId: '33333333-3333-4333-8333-333333333333',
      title: 'Altale',
      artist: 'Sakuzyo',
      genre: 'VARIETY',
      youtubeUrl: 'javascript:alert(1)',
      charts: [{ chartType: 'DX', difficulty: 'MASTER', levelDisplay: '13+', levelValue: 13.7 }],
    });
    expect(bad.success).toBe(false);
  });
});
```

In `tests/supabase/migrations.test.ts`:
- Assert all 14 tables exist across `supabase/migrations/*.sql` and every single one has `ENABLE ROW LEVEL SECURITY`.
- Assert `supabase/seed.sql` seeds exactly the 14 canonical games and 5 forum categories, and contains **zero** `INSERT INTO venues` statements.
- Assert `202611290003_rls_and_rpcs.sql` defines all 10 RPCs, includes `p_min_lng > p_max_lng` antimeridian split, checks `base_revision_id`, checks `auth.uid() = p_target_user_id` self-ban guard, and enforces `working_only` excluding open `high`-severity reports.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/lib/bounds.test.ts tests/lib/youtube.test.ts tests/lib/validation.test.ts tests/supabase/migrations.test.ts`
Expected: FAIL.

- [ ] **Step 3: Write SQL migrations, `supabase/seed.sql`, types, helpers, and Zod schemas**

Create the 3 migration files implementing the exact schema, PostGIS indexes, `pg_trgm` GIN indexes, `handle_new_user` trigger, RLS policies, and `SECURITY DEFINER` RPCs from Spec Sections 5.2–5.4. Create `supabase/seed.sql` with the 14 canonical games and 5 forum categories (zero venues). Implement `lib/types/database.ts`, `lib/geo/bounds.ts`, `lib/songs/youtube.ts`, and `lib/validation/schemas.ts`.

- [ ] **Step 4: Run tests to verify pass and commit**

Run: `npx vitest run tests/lib/bounds.test.ts tests/lib/youtube.test.ts tests/lib/validation.test.ts tests/supabase/migrations.test.ts`
Expected: PASS.

```bash
git add supabase lib tests
git commit -m "feat: add Supabase PostGIS schema, RLS, RPCs, song helpers, and validation"
```

---

### Task 3: Visual World (`DESIGN.md`), Comp-First Direction, App Shell & Supabase Auth

**Files:**
- Create: `DESIGN.md`, `.impeccable/design.json` (via Impeccable `new-work` direction flow; comp-first image generated for `/` before implementing landing in Task 4)
- Create: `app/globals.css`, `app/layout.tsx`
- Create: `components/layout/Navbar.tsx`, `components/layout/Footer.tsx`, `components/layout/SystemBanners.tsx`
- Create: `components/ui/Badge.tsx`, `components/ui/Button.tsx`, `components/ui/Card.tsx`, `components/ui/Input.tsx`, `components/ui/Modal.tsx`
- Create: `app/auth/login/page.tsx`, `app/auth/register/page.tsx`, `app/auth/callback/route.ts`, `app/profile/page.tsx`
- Create: `actions/auth.ts`, `actions/profile.ts`
- Test: `tests/components/system-banners.test.tsx`

**Interfaces:**
- Consumes: `lib/supabase/*`, `lib/env.ts`, `lib/types/database.ts`, `lib/validation/schemas.ts`
- Produces:
  - `DESIGN.md` & CSS custom properties in `app/globals.css` (palette, typography, radii, elevation, status semantics for `working`, `minor_issue`, `out_of_order`, `verified`, difficulty badges)
  - Shared UI primitives in `components/ui/*`
  - `actions/auth.ts`: `signInWithEmail`, `signUpWithEmail`, `signOut`, `getOAuthUrl(provider: 'discord' | 'google', nextPath?: string)`
  - `actions/profile.ts`: `updateProfile(formData)`

- [ ] **Step 1: Establish visual direction (`DESIGN.md`) and generate comp-first reference for `/`**

Follow `/home/fishu/.gemini/config/plugins/impeccable/skills/impeccable/reference/new-work.md` to define RHYVIA's visual world (distinctive rhythm-arcade editorial/cartographic identity—avoiding generic dark purple-blue AI-slop), record `DESIGN.md` and `.impeccable/design.json`, and produce the comp-first landing reference image using `image-generator` (matching `.impeccable/config.json` `"buildPath": "comp"`).

- [ ] **Step 2: Write failing test for system banners and suspended-account visibility**

In `tests/components/system-banners.test.tsx`:
```tsx
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { SystemBanners } from '@/components/layout/SystemBanners';

describe('SystemBanners', () => {
  it('renders Account Suspended banner for banned users', () => {
    render(<SystemBanners supabaseConfigured={true} isBanned={true} />);
    expect(screen.getByRole('status')).toHaveTextContent(/account suspended/i);
  });

  it('renders setup banner when Supabase env is not configured', () => {
    render(<SystemBanners supabaseConfigured={false} isBanned={false} />);
    expect(screen.getByRole('status')).toHaveTextContent(/NEXT_PUBLIC_SUPABASE_URL/i);
  });
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `npx vitest run tests/components/system-banners.test.tsx`
Expected: FAIL.

- [ ] **Step 4: Implement tokens, UI primitives, App Shell (`Navbar`, `Footer`, `SystemBanners`), Auth & Profile pages**

Implement `app/globals.css`, `app/layout.tsx`, `components/ui/*`, `components/layout/*`, `app/auth/{login,register,callback}`, `app/profile/page.tsx`, `actions/auth.ts`, `actions/profile.ts`. Ensure WCAG 2.2 AA focus rings, semantic landmarks (`header`, `nav`, `main`, `footer`), skip-to-content link, and Discord + Google OAuth buttons alongside Email/Password.

- [ ] **Step 5: Run test and verify TypeScript**

Run: `npx vitest run tests/components/system-banners.test.tsx && npx tsc --noEmit`
Expected: PASS, zero TS errors.

```bash
git add DESIGN.md .impeccable app components actions tests
git commit -m "feat: add RHYVIA design system, app shell, and Supabase auth flows"
```

---

### Task 4: Landing & Discovery Showcase (`/`, Comp-First)

**Files:**
- Create: `lib/data/home.ts`
- Create: `app/page.tsx`
- Create: `components/home/HeroSearchBar.tsx`, `components/home/GameQuickPills.tsx`, `components/home/LiveCommunityOverview.tsx`
- Test: `tests/components/home-overview.test.tsx`

**Interfaces:**
- Consumes: `lib/supabase/server.ts`, `lib/types/database.ts`, `components/ui/*`
- Produces:
  - `lib/data/home.ts`: `getHomeDiscoveryData(): Promise<{ games: Game[]; recentThreads: ForumThreadSummary[]; recentReports: ProblemReportSummary[]; venueCount: number; songCount: number }>`
  - `/` landing page matching the Task 3 comp-first direction.

- [ ] **Step 1: Write failing test ensuring honest empty states with zero fabricated counts**

In `tests/components/home-overview.test.tsx`:
```tsx
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { LiveCommunityOverview } from '@/components/home/LiveCommunityOverview';

describe('LiveCommunityOverview', () => {
  it('renders honest empty-state CTAs when fresh database has zero venues and threads', () => {
    render(
      <LiveCommunityOverview
        venueCount={0}
        songCount={0}
        recentThreads={[]}
        recentReports={[]}
      />
    );
    expect(screen.getByRole('link', { name: /add the first arcade/i })).toHaveAttribute('href', '/venues/new');
    expect(screen.getByRole('link', { name: /start a discussion/i })).toHaveAttribute('href', '/forum');
    expect(screen.queryByText(/60\+|1,000\+|thousands of arcades/i)).toBeNull();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/components/home-overview.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement `/` comp-first landing showcase and `lib/data/home.ts`**

Build `/` faithfully to the Task 3 visual comp: RHYVIA wordmark + *"One rhythm. Many worlds."*, primary **"Find Nearby"** action linking to `/map?nearby=1`, quick game filter pills linking to `/map?games=<slug>`, Song Database feature entry linking to `/songs`, and `LiveCommunityOverview` reading live Supabase counts/threads/reports (with honest zero-state prompts when empty or unconfigured).

- [ ] **Step 4: Run test and verify build**

Run: `npx vitest run tests/components/home-overview.test.tsx && npx tsc --noEmit`
Expected: PASS.

```bash
git add app/page.tsx lib/data/home.ts components/home tests/components/home-overview.test.tsx
git commit -m "feat: build comp-first RHYVIA landing showcase with honest empty states"
```

---

### Task 5: Global Map, Live GPS Location, Find Nearby & Geocoding Proxy (`/map` + `/api/geocode`)

**Files:**
- Create: `app/api/geocode/route.ts`
- Create: `app/api/venues/nearby/route.ts`
- Create: `app/api/venues/bounds/route.ts`
- Create: `lib/data/venues.ts`
- Create: `components/map/RhyviaMap.tsx`
- Create: `components/map/MapExplorer.tsx`
- Create: `app/map/page.tsx`
- Test: `tests/api/geocode.test.ts`, `tests/lib/venues-data.test.ts`

**Interfaces:**
- Consumes: `lib/env.ts`, `lib/geo/bounds.ts`, `lib/supabase/*`, `lib/types/database.ts`
- Produces:
  - `GET /api/geocode?q=<query>` -> `{ results: Array<{ label: string; lat: number; lng: number; city?: string; countryCode?: string }> }`
  - `GET /api/venues/nearby?lat=&lng=&radiusKm=&games=&verifiedOnly=&workingOnly=&q=`
  - `GET /api/venues/bounds?minLat=&minLng=&maxLat=&maxLng=&games=&verifiedOnly=&workingOnly=&q=`
  - `components/map/RhyviaMap.tsx`: reusable MapLibre GL map with GeoJSON clustering, pulsing live GPS marker + accuracy circle, keyboard-accessible list fallback when WebGL fails.

- [ ] **Step 1: Write failing tests for `/api/geocode` validation/timeout handling and nearby query parsing**

In `tests/api/geocode.test.ts`:
```ts
import { describe, it, expect, vi, afterEach } from 'vitest';
import { GET } from '@/app/api/geocode/route';

afterEach(() => vi.restoreAllMocks());

describe('GET /api/geocode', () => {
  it('returns 400 when query is shorter than 2 characters', async () => {
    const res = await GET(new Request('http://localhost/api/geocode?q=a'));
    expect(res.status).toBe(400);
  });

  it('returns 504 gracefully when upstream geocoder aborts/times out', async () => {
    vi.spyOn(global, 'fetch').mockRejectedValueOnce(new DOMException('Timeout', 'AbortError'));
    const res = await GET(new Request('http://localhost/api/geocode?q=Shinjuku'));
    expect(res.status).toBe(504);
    const body = await res.json();
    expect(body.error).toMatch(/timed out/i);
  });
});
```

In `tests/lib/venues-data.test.ts`:
- Test `parseNearbySearchParams(url.searchParams)` clamps `radiusKm` to `[1, 250]`, splits comma-separated `games`, parses booleans `verifiedOnly`/`workingOnly`, and rejects invalid lat/lng (`lat > 90` or `NaN`).

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/api/geocode.test.ts tests/lib/venues-data.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement geocoding proxy, venue spatial API routes, MapLibre GL canvas, and `/map` explorer**

Implement `/api/geocode` (Photon primary with explicit `User-Agent: RHYVIA/1.0`, 4s `AbortController` timeout, in-memory LRU cache + per-IP rate limit), `lib/data/venues.ts` calling `search_nearby_venues` & `get_venues_in_bounds`, `components/map/RhyviaMap.tsx` (dynamic import client-only MapLibre GL, `watchPosition` live GPS, clustering, pin popup card with games/working counts/open report badge), and `components/map/MapExplorer.tsx` + `app/map/page.tsx` (URL-synced filters, radius `5/15/50/100 km`, city search via `/api/geocode`, responsive mobile bottom sheet + desktop side drawer).

- [ ] **Step 4: Run tests and verify TypeScript**

Run: `npx vitest run tests/api/geocode.test.ts tests/lib/venues-data.test.ts && npx tsc --noEmit`
Expected: PASS.

```bash
git add app/api/geocode app/api/venues app/map lib/data/venues.ts components/map tests
git commit -m "feat: add MapLibre global map, live GPS, Find Nearby PostGIS search, and geocode proxy"
```

---

### Task 6: Venue Detail, Per-Cabinet Status, Instant Problem Reports & Venue Submissions (`/venues/[slug]` & `/venues/new`)

**Files:**
- Create: `lib/venues/cabinet-diff.ts`
- Create: `lib/data/venue-detail.ts`
- Create: `actions/reports.ts`
- Create: `actions/venue-changes.ts`
- Create: `components/map/PinPicker.tsx`
- Create: `components/venues/CabinetTable.tsx`
- Create: `components/venues/ProblemReportForm.tsx`
- Create: `components/venues/VenueChangeForm.tsx`
- Create: `components/venues/RevisionHistoryList.tsx`
- Create: `app/venues/[slug]/page.tsx`
- Create: `app/venues/new/page.tsx`
- Test: `tests/actions/reports-and-changes.test.ts`

**Interfaces:**
- Consumes: `lib/supabase/server.ts`, `lib/validation/schemas.ts`, `components/map/RhyviaMap.tsx`, `GET /api/geocode`
- Produces:
  - `actions/reports.ts`: `submitProblemReport(input)`, `resolveOwnProblemReport(reportId, note)`, `confirmCabinetWorking(cabinetId)`
  - `actions/venue-changes.ts`: `submitNewVenueRequest(input)`, `submitVenueUpdateRequest(input)`, `submitCabinetChangeRequest(input)`
  - `components/map/PinPicker.tsx`: draggable MapLibre pin picker used by `/venues/new` and `/venues/[slug]` edit form.

- [ ] **Step 1: Write failing tests for report/change action guards and granular cabinet diff builder**

In `tests/actions/reports-and-changes.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { buildCabinetDiffPayload } from '@/lib/venues/cabinet-diff';

describe('buildCabinetDiffPayload', () => {
  it('produces granular add/update/remove operations preserving untouched cabinet IDs', () => {
    const existing = [
      { id: 'cab-1', gameId: 'g-1', label: 'Cab #1', paymentType: 'card' as const, priceAmount: 20000, priceCurrency: 'VND', versionEdition: 'PRiSM' },
      { id: 'cab-2', gameId: 'g-1', label: 'Cab #2', paymentType: 'coins' as const, priceAmount: 2, priceCurrency: 'coins', versionEdition: 'PRiSM' },
    ];
    const draft = [
      { id: 'cab-1', gameId: 'g-1', label: 'Cab #1', paymentType: 'card' as const, priceAmount: 25000, priceCurrency: 'VND', versionEdition: 'PRiSM PLUS' },
      { gameId: 'g-2', label: 'CHUNITHM #1', paymentType: 'card' as const, priceAmount: 20000, priceCurrency: 'VND', versionEdition: 'VERSE' },
    ];
    const diff = buildCabinetDiffPayload(existing, draft);
    expect(diff.add).toHaveLength(1);
    expect(diff.update).toEqual([
      expect.objectContaining({ cabinetId: 'cab-1', priceAmount: 25000, versionEdition: 'PRiSM PLUS' }),
    ]);
    expect(diff.remove).toEqual(['cab-2']);
  });
});
```
Also assert `assertCanWrite(profile)` rejects `null` (unauthenticated) and `{ is_banned: true }` (suspended) before touching Supabase.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/actions/reports-and-changes.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement venue detail data, cabinet diff helper, Server Actions, PinPicker, `/venues/[slug]`, and `/venues/new`**

Build `lib/venues/cabinet-diff.ts`, `lib/data/venue-detail.ts`, `actions/reports.ts`, `actions/venue-changes.ts`, `components/map/PinPicker.tsx`, `components/venues/*`, `app/venues/[slug]/page.tsx` (Cabinets tab with 1-tap "Confirm working" + open-issue indicator; Problem Reports tab + instant report modal; Suggest Update + Revision History tab passing `baseRevisionId`; Venue Forum tab), and `app/venues/new/page.tsx`.

- [ ] **Step 4: Run test and verify TypeScript**

Run: `npx vitest run tests/actions/reports-and-changes.test.ts && npx tsc --noEmit`
Expected: PASS.

```bash
git add app/venues lib/data/venue-detail.ts lib/venues actions/reports.ts actions/venue-changes.ts components/venues components/map/PinPicker.tsx tests
git commit -m "feat: add venue detail, cabinet tracking, instant problem reports, and moderated venue submissions"
```

---

### Task 7: Rhythm-Game Song & Chart Database (`/songs` + Bulk JSON Importer)

**Files:**
- Create: `lib/songs/importer.ts`
- Create: `lib/data/songs.ts`
- Create: `app/api/songs/route.ts`
- Create: `components/songs/SongBrowser.tsx`
- Create: `components/songs/SongCard.tsx`
- Create: `app/songs/page.tsx`
- Test: `tests/lib/song-importer.test.ts`, `tests/components/song-browser.test.tsx`

**Interfaces:**
- Consumes: `lib/songs/youtube.ts`, `lib/validation/schemas.ts`, `lib/supabase/*`
- Produces:
  - `lib/songs/importer.ts`: `parseArcadeSongsJson(rawJson: unknown, gameId: string): { valid: NormalizedSongImport[]; errors: Array<{ index: number; message: string }> }` (accepts both RHYVIA native JSON and `arcade-songs.zetaraku.dev` / DPData `{ songs: [{ songId, category, title, artist, bpm, version, releaseDate, sheets: [{ type, difficulty, level, internalLevelValue, noteDesigner }] }] }` format!)
  - `GET /api/songs?game=&q=&genre=&difficulty=&minLevel=&maxLevel=&version=&sort=&page=`
  - `/songs` public song & chart database browser.

- [ ] **Step 1: Write failing tests for arcade-songs JSON importer and SongCard YouTube/date rendering**

In `tests/lib/song-importer.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { parseArcadeSongsJson } from '@/lib/songs/importer';

describe('parseArcadeSongsJson', () => {
  it('normalizes arcade-songs.zetaraku.dev style payload with charts, genre, artist, and releaseDate', () => {
    const sample = {
      songs: [
        {
          songId: 'maimai-001',
          category: 'ORIGINAL',
          title: 'PANDORA PARADOXXX',
          artist: '削除',
          bpm: 150,
          version: 'maimai FiNALE',
          releaseDate: '2019-06-27',
          sheets: [
            { type: 'std', difficulty: 'master', level: '14+', internalLevelValue: 14.9, noteDesigner: '某S氏' },
            { type: 'std', difficulty: 'remaster', level: '15', internalLevelValue: 15.0 },
          ],
        },
      ],
    };
    const res = parseArcadeSongsJson(sample, 'game-uuid-1');
    expect(res.errors).toEqual([]);
    expect(res.valid[0]).toMatchObject({
      gameId: 'game-uuid-1',
      externalId: 'maimai-001',
      title: 'PANDORA PARADOXXX',
      artist: '削除',
      genre: 'ORIGINAL',
      releaseDate: '2019-06-27',
    });
    expect(res.valid[0].charts[0]).toMatchObject({
      chartType: 'STD',
      difficulty: 'MASTER',
      levelDisplay: '14+',
      levelValue: 14.9,
    });
  });

  it('collects row-level errors without aborting valid rows', () => {
    const res = parseArcadeSongsJson({ songs: [{ title: '' }] }, 'game-uuid-1');
    expect(res.valid).toHaveLength(0);
    expect(res.errors).toHaveLength(1);
  });
});
```

In `tests/components/song-browser.test.tsx`:
- Render `SongCard` with a song containing `artist`, `genre`, `releaseDate`, `versionAdded`, and two charts (`EXPERT 12+`, `MASTER 14+`); assert title, artist, genre badge, formatted date added, difficulty badges, and clickable YouTube gameplay search links (`target="_blank"`, `rel="noopener noreferrer"`, valid `youtube.com` href) render cleanly.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/lib/song-importer.test.ts tests/components/song-browser.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement song importer, song query layer, `/api/songs`, and `/songs` browser**

Implement `lib/songs/importer.ts`, `lib/data/songs.ts` (calling `search_songs` RPC), `app/api/songs/route.ts`, `components/songs/SongCard.tsx`, `components/songs/SongBrowser.tsx` (game tabs, title/artist search, genre selector, difficulty tier & numeric level min/max inputs, version filter, sort dropdown, pagination, honest empty state prompting admins/mods to import songs), and `app/songs/page.tsx`.

- [ ] **Step 4: Run tests and verify TypeScript**

Run: `npx vitest run tests/lib/song-importer.test.ts tests/components/song-browser.test.tsx && npx tsc --noEmit`
Expected: PASS.

```bash
git add app/songs app/api/songs lib/songs lib/data/songs.ts components/songs tests
git commit -m "feat: add rhythm-game song & chart database with YouTube gameplay search and JSON importer"
```

---

### Task 8: Integrated Community Forum (`/forum` & `/forum/[id]`)

**Files:**
- Create: `lib/markdown/sanitize.ts`
- Create: `lib/data/forum.ts`
- Create: `actions/forum.ts`
- Create: `components/forum/ThreadList.tsx`
- Create: `components/forum/ThreadComposer.tsx`
- Create: `components/forum/ReplyTree.tsx`
- Create: `app/forum/page.tsx`
- Create: `app/forum/[id]/page.tsx`
- Test: `tests/lib/sanitize.test.ts`, `tests/actions/forum.test.ts`

**Interfaces:**
- Consumes: `lib/supabase/server.ts`, `lib/validation/schemas.ts`, `lib/types/database.ts`
- Produces:
  - `lib/markdown/sanitize.ts`: `renderSafePlainMarkdown(input: string): SafeBlock[]` (pure structured parser — headings, paragraphs, lists, code spans, safe `https://` links only; never emits raw HTML via `dangerouslySetInnerHTML`)
  - `actions/forum.ts`: `createForumThread`, `createForumReply`, `toggleForumVote`, `submitContentFlag`, `modUpdateThreadState`, `modToggleHidePost`

- [ ] **Step 1: Write failing tests for XSS-safe text/markdown parser and reply-tree nesting**

In `tests/lib/sanitize.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { renderSafePlainMarkdown, isSafeHttpUrl } from '@/lib/markdown/sanitize';

describe('safe markdown sanitizer', () => {
  it('treats raw HTML and script tags as escaped literal text, never executable elements', () => {
    const blocks = renderSafePlainMarkdown('<script>alert(1)</script> [click](javascript:alert(2)) [ok](https://example.com)');
    const serialized = JSON.stringify(blocks);
    expect(serialized).not.toContain('javascript:');
    expect(isSafeHttpUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeHttpUrl('data:text/html,hi')).toBe(false);
    expect(isSafeHttpUrl('https://rhyvia.example/map')).toBe(true);
  });
});
```

In `tests/actions/forum.test.ts`:
- Test `buildReplyTree(flatPosts)` nests replies under `parent_id`, handles orphaned `parent_id` gracefully by promoting to top level, and preserves chronological order.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/lib/sanitize.test.ts tests/actions/forum.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement safe markdown renderer, forum data & actions, `/forum`, and `/forum/[id]`**

Implement `lib/markdown/sanitize.ts` (zero `dangerouslySetInnerHTML`), `lib/data/forum.ts`, `actions/forum.ts`, `components/forum/*`, `app/forum/page.tsx` (category tabs, game/venue filter chips, search, sort, new thread composer linking optional venue/game), and `app/forum/[id]/page.tsx` (upvotes, nested replies, lock/pin/hide mod controls, content flag dialog).

- [ ] **Step 4: Run tests and verify TypeScript**

Run: `npx vitest run tests/lib/sanitize.test.ts tests/actions/forum.test.ts && npx tsc --noEmit`
Expected: PASS.

```bash
git add app/forum lib/markdown lib/data/forum.ts actions/forum.ts components/forum tests
git commit -m "feat: add integrated global and venue-linked community forum"
```

---

### Task 9: Moderator & Admin Workspace (`/mod`)

**Files:**
- Create: `lib/mod/diff.ts`
- Create: `lib/data/moderation.ts`
- Create: `actions/moderation.ts`
- Create: `components/mod/ChangeRequestsQueue.tsx`
- Create: `components/mod/ProblemReportsQueue.tsx`
- Create: `components/mod/FlagsQueue.tsx`
- Create: `components/mod/SongManagerPanel.tsx`
- Create: `components/mod/GameCatalogPanel.tsx`
- Create: `components/mod/UserManagementPanel.tsx`
- Create: `app/mod/page.tsx`
- Test: `tests/actions/moderation.test.ts`

**Interfaces:**
- Consumes: `lib/supabase/server.ts`, `lib/songs/importer.ts`, `lib/validation/schemas.ts`, SQL RPCs from Task 2
- Produces:
  - `actions/moderation.ts`: `approveChangeRequest`, `rejectChangeRequest`, `modDirectUpdateVenue`, `toggleVenueVerified`, `revertVenueToRevision`, `updateProblemReportStatus`, `resolveContentFlag`, `upsertGame`, `upsertSongWithCharts`, `bulkImportSongs`, `updateUserRole`, `setUserBan`
  - `/mod` multi-tab moderation & administration workspace.

- [ ] **Step 1: Write failing tests for admin self-protection and field-by-field venue diff computation**

In `tests/actions/moderation.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { computeVenueFieldDiffs, assertNotSelfAdminAction } from '@/lib/mod/diff';

describe('moderation helpers', () => {
  it('computes changed venue fields including coordinate delta', () => {
    const diffs = computeVenueFieldDiffs(
      { name: 'Round1', address: 'Old St', lat: 35.69, lng: 139.70, status: 'active' },
      { name: 'Round1 Shinjuku', lat: 35.6938, lng: 139.7036 }
    );
    expect(diffs.map((d) => d.field)).toEqual(['name', 'lat', 'lng']);
    expect(diffs[0]).toEqual({ field: 'name', before: 'Round1', after: 'Round1 Shinjuku' });
  });

  it('prevents admins from banning or demoting themselves', () => {
    expect(() => assertNotSelfAdminAction('admin-1', 'admin-1')).toThrow(/own account/i);
    expect(() => assertNotSelfAdminAction('admin-1', 'user-2')).not.toThrow();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/actions/moderation.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement moderation helpers, Server Actions, and `/mod` 6-tab workspace**

Implement `lib/mod/diff.ts`, `lib/data/moderation.ts`, `actions/moderation.ts`, and `components/mod/*` + `app/mod/page.tsx`:
1. Venue Change Requests (field-by-field diff + coordinate delta + stale `base_revision_id` force-apply confirmation + "Mark as Verified" checkbox + Approve/Reject).
2. Problem Reports (filter by status/severity, update linked cabinet condition, resolve/dismiss with note).
3. Forum Flags (hide content or dismiss).
4. Song Database (single song/chart editor + bulk JSON import with dry-run preview & error list).
5. Game Catalog (Admin: add/edit/toggle active games).
6. Users & Roles (Admin: change roles, ban/unban with optional "Also hide user's forum threads & replies" checkbox, self-protected).

- [ ] **Step 4: Run tests and verify TypeScript**

Run: `npx vitest run tests/actions/moderation.test.ts && npx tsc --noEmit`
Expected: PASS.

```bash
git add app/mod lib/mod lib/data/moderation.ts actions/moderation.ts components/mod tests
git commit -m "feat: add moderation console with venue diffs, reports, flags, song importer, and admin controls"
```

---

### Task 10: Documentation, Full Verification Suite & Accessibility / Visual Audit

**Files:**
- Modify: `README.md`
- Create: `tests/e2e/smoke.spec.ts` (Playwright smoke suite verifying `/`, `/map`, `/songs`, `/forum`, `/auth/login`, keyboard focus, zero console/page errors, and zero uncaught hydration mismatches)

**Interfaces:**
- Consumes: all routes and components from Tasks 1–9
- Produces: verified production build, passing unit + E2E smoke checks, and complete RHYVIA setup/deployment `README.md`.

- [ ] **Step 1: Rewrite `README.md` for RHYVIA**

Document **RHYVIA** (*"One rhythm. Many worlds."*), feature overview, local development setup, Supabase migration & seed steps (`supabase db push` / SQL Editor), enabling Discord & Google OAuth in Supabase Auth, environment variables, Song Database JSON import format (compatible with `arcade-songs.zetaraku.dev`), and Vercel + Cloudflare OpenNext deployment notes.

- [ ] **Step 2: Run full static, unit, and production build gates**

Run:
```bash
npx vitest run
npx tsc --noEmit
npm run lint
npm run build
```
Expected: All unit tests PASS, zero TypeScript errors, zero ESLint errors, clean production Next.js build.

- [ ] **Step 3: Run headless browser smoke & WCAG 2.2 AA verification**

Start production server (`npm run start`) in background, verify `/`, `/map`, `/songs`, `/forum`, and `/auth/login` render cleanly at desktop (`1440x900`) and mobile (`390x844`) viewports with zero console/page errors, working keyboard navigation, and proper contrast/states; fix any visual or accessibility findings immediately.

- [ ] **Step 4: Commit final documentation and verification updates**

```bash
git add README.md tests/e2e
git commit -m "docs: update README for RHYVIA and add end-to-end smoke verification"
```
