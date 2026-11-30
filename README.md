# RHYVIA

**One rhythm. Many worlds.**

The community platform for rhythm-game enthusiasts worldwide — find arcades with specific rhythm games near you, check live cabinet status and problem reports, browse song & chart databases with YouTube gameplay video search, and join local and global forum threads.

---

## Features

- **Worldwide Arcade Map & Live GPS (`/map`)** — MapLibre GL JS over free OpenFreeMap / OpenStreetMap vector tiles (no Google Maps API key lock-in), browser live geolocation (`watchPosition`), PostGIS radius & viewport search, multi-game filtering, verified & working-only toggles, and address/city search via `/api/geocode`.
- **Venue Detail, Cabinets & Audited Updates (`/venues/[slug]`, `/venues/new`)** — Per-cabinet tracking (edition, payment method, credit/coin cost, working status, 1-tap player "Confirm working"), categorized venue machine/atmosphere photo galleries, instant problem reports with optional photo/video evidence for logged-in users, moderated venue additions/edits with `base_revision_id` optimistic concurrency, granular cabinet diffs, and immutable public revision history (`venue_revisions`).
- **Song & Chart Database (`/songs`)** — Inspired by `arcade-songs.zetaraku.dev`. Searchable per-game song & chart database with title, artist, genre, BPM, version, date added to the game, per-chart difficulty badges & numeric level range filters, one-click YouTube gameplay video search links (plus optional curated links), and bulk JSON import.
- **Integrated Community Forum (`/forum`, `/forum/[id]`)** — Global categories plus venue-linked and game-tagged threads, nested replies, upvotes, content flags, and XSS-safe Markdown rendering (zero `dangerouslySetInnerHTML`).
- **Moderation & Admin Console (`/mod`)** — Side-by-side venue diff queue, problem reports queue, forum flag moderation, song database manager & bulk JSON importer (dry-run preview + error reporting), extensible rhythm-game catalog, and role/ban management with admin self-protection.
- **Guest-Friendly Discovery** — Guests browse the map, Find Nearby, venues, song database, and forum without creating an account.

---

## Tech Stack

| Layer | Technology |
|---|---|
| Framework | Next.js 16 (App Router) + React 19 + TypeScript 5 |
| Styling | Tailwind CSS v4 (Daylight & Night Editorial Cartography tokens in `DESIGN.md`) |
| Database & Auth | Supabase (PostgreSQL + PostGIS + `pg_trgm` + Row-Level Security + Email / Discord / Google OAuth) |
| Maps & Geocoding | MapLibre GL JS + OpenFreeMap vector tiles + server-side Photon proxy (`/api/geocode`) |
| Validation & Testing | Zod, Vitest, Testing Library |

---

## Local Development Setup

### 1. Install Dependencies

```bash
npm install
```

### 2. Configure Environment Variables

Copy `.env.example` to `.env.local` and supply your Supabase project keys:

```bash
cp .env.example .env.local
```

```env
NEXT_PUBLIC_SUPABASE_URL=https://your-project-ref.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=your-supabase-anon-key
NEXT_PUBLIC_SITE_URL=http://localhost:3000
# Optional custom MapLibre GL style JSON (defaults to OpenFreeMap Liberty)
NEXT_PUBLIC_MAP_STYLE_URL=https://tiles.openfreemap.org/styles/liberty
```

> The app boots cleanly and passes builds even before `.env.local` is populated, showing a setup banner until Supabase keys are configured.

### 3. Apply Database Migrations & Seed Catalog

Run the migrations in order against your Supabase Postgres database (via Supabase CLI `supabase db push` or SQL Editor):

1. `supabase/migrations/202611290001_extensions_and_core.sql`
2. `supabase/migrations/202611290002_forum_and_songs.sql`
3. `supabase/migrations/202611290003_rls_and_rpcs.sql`
4. `supabase/migrations/202611300001_media_attachments.sql` (creates `venue-media` / `report-media` Storage buckets, `venue_photos`, and problem report media columns)
5. `supabase/seed.sql` (seeds the 14 canonical rhythm games and 5 forum categories; `venues` starts clean/empty)

To roll back the entire RHYVIA schema cleanly in a dev/staging environment, run `supabase/rollback.sql`.

### 4. Configure OAuth Providers (Optional)

In Supabase Dashboard → **Authentication → Providers**:
- Enable **Email** (password auth)
- Enable **Discord** and/or **Google** OAuth
- Add `<YOUR_SITE_URL>/auth/callback` to **Authentication → URL Configuration → Redirect URLs**

### 5. Promote Your First Admin

After signing up with your own account, promote it in the Supabase SQL Editor:

```sql
update public.profiles set role = 'admin' where username = 'your_username';
```

### 6. Run Dev Server & Tests

```bash
npm run dev
npm test
npm run typecheck
npm run lint
npm run build
```

---

## Song Database Bulk JSON Import

Moderators and admins can bulk-import songs under `/mod?tab=songs` with a dry-run preview before writing. The importer accepts both `arcade-songs.zetaraku.dev` (DPData) payloads and RHYVIA native JSON:

```json
{
  "songs": [
    {
      "songId": "maimai-001",
      "category": "ORIGINAL",
      "title": "PANDORA PARADOXXX",
      "artist": "削除",
      "bpm": 150,
      "version": "maimai FiNALE",
      "releaseDate": "2019-06-27",
      "sheets": [
        {
          "type": "std",
          "difficulty": "master",
          "level": "14+",
          "internalLevelValue": 14.9,
          "noteDesigner": "某S氏"
        }
      ]
    }
  ]
}
```

---

## Deployment

### Vercel (Primary Target)
1. Import the repository into Vercel.
2. Add `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, and `NEXT_PUBLIC_SITE_URL` in Project Settings → Environment Variables.
3. Deploy — no native binary addons or local disk state required.

### Cloudflare Workers (Portable)
The codebase avoids filesystem persistence and native Node database drivers, keeping it compatible with `@opennextjs/cloudflare` if you choose Cloudflare Workers later.

---

## License

[MIT](LICENSE)
