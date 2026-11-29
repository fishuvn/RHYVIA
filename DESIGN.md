# RHYVIA Design System

## Visual World: Daylight Editorial Cartography

**Physical Use Scene**: A rhythm-game player checking cabinet availability outdoors or inside a brightly lit station concourse or arcade mall on mobile, paired with desktop trip-planning, song-chart lookup, and community forum browsing.

Light architectural surfaces integrate seamlessly with OpenFreeMap vector cartography, maximize outdoor mobile contrast, and reject dark neon-purple arcade clichés.

## Color Tokens

| Role | Token | Hex | Usage |
|---|---|---|---|
| Ground | `--bg-ground` | `#F6F4EF` | Primary page canvas (warm architectural paper) |
| Surface | `--bg-surface` | `#FFFFFF` | Elevated panels, form containers, drawers |
| Surface Muted | `--bg-subtle` | `#EDE9E0` | Filter bars, table headers, subtle hover fills |
| Border | `--border-default` | `#D9D4C8` | 1px structural hairlines |
| Border Strong | `--border-strong` | `#B8B0A0` | Interactive control borders, active inputs |
| Ink Primary | `--ink-primary` | `#12151C` | Headings, body copy (15.8:1 on `#F6F4EF`) |
| Ink Secondary | `--ink-secondary` | `#464C59` | Metadata, helper text (7.9:1 on `#F6F4EF`) |
| Ink Muted | `--ink-muted` | `#636978` | Timestamps, secondary labels (5.0:1 on `#F6F4EF`) |
| Signal Vermilion | `--accent-primary` | `#D9361F` | Primary CTAs, active nav underline, brand pulse (5.0:1 with white text) |
| Signal Vermilion Hover | `--accent-primary-hover` | `#B82B17` | Primary CTA hover state |
| Cobalt Transit | `--accent-map` | `#1756D6` | Live GPS beacon, map pin accents, links (6.3:1 on light ground) |
| Emerald Working | `--status-working` | `#0C7A4D` | Working cabinets, verified badges |
| Amber Minor | `--status-minor` | `#9A5B00` | Minor issues, pending change requests |
| Crimson Broken | `--status-broken` | `#C12232` | Out-of-order cabinets, high-severity reports, errors |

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
- Consistent 180ms `cubic-bezier(0.22, 1, 0.36, 1)` interactive transitions, `active:scale-[0.98]` button press feedback, and full `prefers-reduced-motion` support.
