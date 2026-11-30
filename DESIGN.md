# RHYVIA Design System

## Visual World: Daylight & Night Editorial Cartography

**Physical Use Scene**: A rhythm-game player checking cabinet availability outdoors or inside a brightly lit station concourse or dim evening arcade on mobile, paired with desktop trip-planning, song-chart lookup, and community forum browsing.

Supports native OS `prefers-color-scheme` by default (`System`) with instant manual `Light` / `System` / `Night` switching in the navbar, zero-FOUC `<head>` theme initialization, native `color-scheme` form controls, and live OpenFreeMap `liberty` (Daylight) / `dark` (Night) vector tile switching.

## Color Tokens

| Role | Token | Light Hex | Night Hex | Usage |
|---|---|---|---|---|
| Ground | `--bg-ground` | `#F6F4EF` | `#0E1117` | Primary page canvas |
| Surface | `--bg-surface` | `#FFFFFF` | `#161B24` | Elevated panels, cards, drawers |
| Surface Muted | `--bg-subtle` | `#EDE9E0` | `#1F2633` | Filter bars, table headers, subtle fills |
| Border | `--border-default` | `#D9D4C8` | `#2B3445` | 1px structural hairlines |
| Border Strong | `--border-strong` | `#B8B0A0` | `#3F4C63` | Interactive control borders |
| Ink Primary | `--ink-primary` | `#12151C` | `#F1EFEA` | Headings, body copy |
| Ink Secondary | `--ink-secondary` | `#464C59` | `#BCC4D3` | Metadata, helper text |
| Ink Muted | `--ink-muted` | `#636978` | `#8F9AAE` | Timestamps, secondary labels |
| Signal Vermilion | `--accent-primary` | `#D9361F` | `#E0462E` | Primary CTAs, brand pulse |
| Cobalt Transit | `--accent-map` | `#1756D6` | `#4D88FF` | Live GPS beacon, map pins, links |
| Emerald Working | `--status-working` | `#0C7A4D` | `#34D399` | Working cabinets, verified badges |
| Amber Minor | `--status-minor` | `#9A5B00` | `#FBBF24` | Minor issues, pending change requests |
| Crimson Broken | `--status-broken` | `#C12232` | `#F87171` | Out-of-order cabinets, high-severity reports |

### Song Difficulty Badge Tokens

| Tier | Background | Ink |
|---|---|---|
| Basic / Beginner / Novice | `#E6F6EE` | `#0B6B43` |
| Advanced / Normal | `#FEF3DC` | `#8F5100` |
| Expert / Hyper / Exhaust | `#FDE8E8` | `#B4202F` |
| Master / Another / MXM | `#EFE9FE` | `#5B21B6` |
| Re:MASTER / Ultima / Special | `#FCE7F3` | `#9D174D` |

## Typography

- **Display**: `Bricolage Grotesque` (weights 600–800, tracking floor `-0.03em`, balanced headings)
- **Body / UI**: `Public Sans` (weights 400–600, body measure `65ch–72ch`)
- **Data / Coordinates / Levels**: `JetBrains Mono` (`font-variant-numeric: tabular-nums` strictly for numeric levels `14+`, coordinates, BPM, distances, and timestamps)

## Craft & Accessibility Rules

- WCAG 2.2 AA minimum contrast (>= 4.5:1 body, >= 3:1 large text & UI controls).
- Never convey cabinet status or difficulty by color alone — always include clear text labels and/or icons.
- Zero eyebrows/kickers above headings, zero gradient text, zero nested cards, zero emoji used as icons (Lucide icons + RHYVIA geometric SVG mark only).
- Consistent compositor-only motion: `150ms cubic-bezier(0.23, 1, 0.32, 1)` (`--ease-out-quart`) interactive transitions, `active:scale-[0.97]` press feedback, `180ms cubic-bezier(0.32, 0.72, 0, 1)` (`--ease-drawer`) mobile panels, `210ms` modal entrance, mouse-only hover lift (`@media (hover: hover) and (pointer: fine)`), and fade-only `prefers-reduced-motion` fallback.
- Mobile-native platform floor: `viewport-fit=cover`, `interactive-widget=resizes-content`, dynamic light/dark `theme-color`, `16px` inputs on `(pointer: coarse)` to prevent iOS Safari auto-zoom, `-webkit-tap-highlight-color: transparent`, `touch-action: manipulation`, safe-area insets, and `dvh` layout heights.
