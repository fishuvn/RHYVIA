# Third-Party Notices — RHYVIA Web & Backend (`maimap`)

RHYVIA's own eligible source code in this repository is licensed prospectively under **AGPL-3.0-only** (see [LICENSE](./LICENSE) and [NOTICE](./NOTICE)). Third-party libraries, fonts, map data, and services retain their own licenses and copyrights below. Nothing in RHYVIA's license alters or supersedes third-party terms.

---

## 1. Direct Runtime & Build Dependencies (`package.json` / `package-lock.json`)

| Package | License | Role |
| :--- | :--- | :--- |
| `next`, `react`, `react-dom` | MIT | Web framework & UI runtime |
| `@supabase/supabase-js`, `@supabase/ssr` | MIT | Supabase Auth, PostgREST, RPC & Storage clients |
| `maplibre-gl` | BSD-3-Clause | Interactive WebGL vector map engine (retains BSD-3-Clause non-endorsement notice) |
| `lucide-react` | ISC | UI icon set |
| `zod`, `clsx`, `date-fns`, `tailwind-merge` | MIT | Validation, styling & date utilities |
| `typescript` | Apache-2.0 | TypeScript compiler (devDependency) |
| `tailwindcss`, `@tailwindcss/postcss`, `vitest`, `eslint`, `eslint-config-next`, `jsdom`, `@testing-library/*`, `@vitejs/plugin-react` | MIT | Build, lint & test tooling (devDependencies) |

## 2. Notable Transitive & Optional Dependencies (`package-lock.json`)

| Package(s) | License | Scope & Compliance Note |
| :--- | :--- | :--- |
| `caniuse-lite` | CC-BY-4.0 | Transitive browser-support dataset (© Fyrd / Can I Use; attribution preserved here). |
| `@img/sharp-libvips-*` / `@img/sharp-wasm32` / `@img/sharp-win32-*` | LGPL-3.0-or-later (and Apache-2.0 / MIT on platform wrappers) | Optional transitive Next.js image-optimization binaries. Verified: `next.config.ts` sets `images: { unoptimized: true }` and zero direct `sharp` imports exist in application code; if server-side `sharp` image optimization is ever enabled or distributed in container images, LGPL-3.0 notice/relinking terms must be observed. |
| `lightningcss*`, `axe-core` | MPL-2.0 | Dev/build/test dependencies only (not modified or redistributed as standalone libraries). |
| `deno` / `esm.sh/@supabase/supabase-js@2.49.4` | MIT | Used inside `supabase/functions/*` Edge Functions. |

## 3. Fonts (SIL Open Font License 1.1)

Self-hosted `.woff2` variable fonts loaded via `next/font/local` in `app/layout.tsx` (zero runtime requests to Google Fonts; full license text in `app/fonts/OFL-LICENSES.txt`):
- **Bricolage Grotesque** — SIL Open Font License 1.1 (OFL-1.1)
- **Public Sans** — SIL Open Font License 1.1 (OFL-1.1)
- **JetBrains Mono** — SIL Open Font License 1.1 (OFL-1.1)

These fonts remain governed strictly by SIL OFL 1.1 and are not relicensed under AGPL-3.0.

## 4. External Map Tiles & Geocoding Data

- **OpenStreetMap Data:** Vector map data rendered via OpenFreeMap is © **OpenStreetMap contributors**, licensed under the **Open Database License (ODbL) 1.0** (`https://www.openstreetmap.org/copyright`). Visible attribution is required on map surfaces.
- **OpenFreeMap (`tiles.openfreemap.org`):** Open-source vector map styles (`liberty`, `dark`).
- **Photon (`photon.komoot.io`):** Community geocoding service derived from OpenStreetMap data, proxied via `/api/geocode`.
