import Link from 'next/link';
import { ArrowUpRight, PlaySquare } from 'lucide-react';
import { Badge, difficultyToBadgeVariant } from '@/components/ui/Badge';
import type { HomeFeaturedSong, HomeFeaturedVenue } from '@/lib/data/home';
import { buildYoutubeGameplaySearchUrl } from '@/lib/songs/youtube';

export interface HeroAtlasPreviewProps {
  featuredVenue: HomeFeaturedVenue | null;
  featuredSong: HomeFeaturedSong | null;
  venueCount: number;
}

export function HeroAtlasPreview({
  featuredVenue,
  featuredSong,
  venueCount,
}: HeroAtlasPreviewProps) {
  return (
    <div className="space-y-3">
      {/* Architectural cartographic viewport panel matching approved comp (adapts to daylight/night) */}
      <div className="relative overflow-hidden rounded-2xl border border-line-strong bg-subtle shadow-sm">
        <svg
          viewBox="0 0 640 420"
          className="block h-auto w-full select-none"
          role="img"
          aria-label="Interactive arcade map preview with live GPS location beacon"
        >
          <rect width="640" height="420" fill="var(--atlas-ground)" />
          {/* Park & water blocks */}
          <rect x="28" y="24" width="110" height="72" rx="6" fill="var(--atlas-park)" />
          <rect x="492" y="278" width="120" height="106" rx="6" fill="var(--atlas-park)" />
          <path d="M295 0 L328 0 L282 420 L248 420 Z" fill="var(--atlas-water)" opacity="0.72" />

          {/* Urban street grid */}
          <g stroke="var(--atlas-road)" strokeWidth="5" fill="none" strokeLinecap="round">
            <path d="M0 95 L640 82" />
            <path d="M0 185 L640 165" />
            <path d="M0 288 L640 272" />
            <path d="M0 368 L640 358" />
            <path d="M112 0 L94 420" />
            <path d="M214 0 L198 420" />
            <path d="M352 0 L330 420" />
            <path d="M462 0 L446 420" />
            <path d="M562 0 L554 420" />
          </g>
          {/* Major transit arterial */}
          <path
            d="M366 0 C350 130 330 250 302 420"
            stroke="var(--atlas-arterial)"
            strokeWidth="8"
            fill="none"
          />
          <path
            d="M366 0 C350 130 330 250 302 420"
            stroke="var(--atlas-road)"
            strokeWidth="3"
            strokeDasharray="10 8"
            fill="none"
          />
          <path
            d="M0 176 C140 120 260 156 368 188 C472 218 552 212 640 194"
            stroke="var(--atlas-arterial-alt)"
            strokeWidth="7"
            fill="none"
          />

          {/* Cluster pin 1 */}
          <g transform="translate(152 84)">
            <path
              d="M0 -24 C-11 -24 -20 -15 -20 -4 C-20 9 0 24 0 24 C0 24 20 9 20 -4 C20 -15 11 -24 0 -24 Z"
              fill="var(--atlas-pin)"
            />
            <text
              x="0"
              y="1"
              textAnchor="middle"
              fill="var(--atlas-pin-ink)"
              fontSize="14"
              fontWeight="700"
              fontFamily="var(--font-jetbrains-mono), monospace"
            >
              {venueCount > 0 ? Math.max(1, Math.min(venueCount, 9)) : '1'}
            </text>
          </g>

          {/* Cluster pin 2 */}
          <g transform="translate(524 88)">
            <path
              d="M0 -24 C-11 -24 -20 -15 -20 -4 C-20 9 0 24 0 24 C0 24 20 9 20 -4 C20 -15 11 -24 0 -24 Z"
              fill="var(--atlas-pin)"
            />
            <text
              x="0"
              y="1"
              textAnchor="middle"
              fill="var(--atlas-pin-ink)"
              fontSize="14"
              fontWeight="700"
              fontFamily="var(--font-jetbrains-mono), monospace"
            >
              +
            </text>
          </g>

          {/* Cobalt Blue live GPS dot */}
          <g transform="translate(332 198)">
            <circle cx="0" cy="0" r="38" fill="var(--accent-map)" opacity="0.16" />
            <circle cx="0" cy="0" r="22" fill="var(--accent-map)" opacity="0.22" />
            <circle cx="0" cy="0" r="10" fill="var(--accent-map)" stroke="var(--atlas-beacon-stroke)" strokeWidth="3.5" />
          </g>
        </svg>

        {/* Anchored live venue card or clean empty-state card */}
        <div className="absolute bottom-3.5 left-3.5 right-3.5 sm:right-auto sm:w-80 rounded-xl border border-line bg-surface/98 p-3.5 shadow-md">
          {featuredVenue ? (
            <Link href={`/venues/${featuredVenue.slug}`} className="block group">
              <div className="flex items-start justify-between gap-2">
                <p className="font-display text-base font-bold text-ink group-hover:text-cobalt transition-colors">
                  {featuredVenue.name}
                </p>
                <ArrowUpRight className="h-4 w-4 shrink-0 text-ink-muted group-hover:text-cobalt" aria-hidden="true" />
              </div>
              <p className="text-xs text-ink-secondary">
                {featuredVenue.city}, {featuredVenue.country_code}
              </p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {featuredVenue.is_verified ? <Badge variant="verified">Verified</Badge> : null}
                <Badge variant="working">Active</Badge>
                {featuredVenue.games.slice(0, 3).map((g) => (
                  <Badge key={g} variant="neutral">
                    {g}
                  </Badge>
                ))}
              </div>
            </Link>
          ) : (
            <div>
              <div className="flex items-center justify-between gap-2">
                <p className="font-display text-base font-bold text-ink">Global Atlas Ready</p>
                <Badge variant="cobalt">Live GPS</Badge>
              </div>
              <p className="mt-1 text-xs text-ink-secondary">
                Clean launch dataset — no venues listed yet. Pin your local arcade to start mapping.
              </p>
              <div className="mt-2.5 flex flex-wrap items-center gap-2">
                <Link
                  href="/map?nearby=1"
                  className="text-xs font-semibold text-cobalt hover:underline"
                >
                  Open Live Map
                </Link>
                <span className="text-line-strong" aria-hidden="true">
                  &middot;
                </span>
                <Link
                  href="/venues/new"
                  className="text-xs font-semibold text-vermilion hover:underline"
                >
                  Add First Arcade
                </Link>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Song chart strip directly below map matching approved comp */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-surface px-4 py-3">
        {featuredSong ? (
          <>
            <div className="min-w-0">
              <Link
                href={`/songs?game=${encodeURIComponent(featuredSong.game_slug)}`}
                className="block truncate text-sm font-semibold text-ink hover:text-cobalt"
              >
                {featuredSong.title}{' '}
                <span className="font-normal text-ink-secondary">&middot; {featuredSong.artist}</span>
              </Link>
            </div>
            <div className="flex items-center gap-2">
              {featuredSong.top_levels.map((chart, idx) => (
                <Badge
                  key={`${chart.difficulty}-${chart.level_display}-${idx}`}
                  variant={difficultyToBadgeVariant(chart.difficulty)}
                  className="font-mono tabular-nums"
                >
                  {chart.difficulty} {chart.level_display}
                </Badge>
              ))}
              <a
                href={buildYoutubeGameplaySearchUrl({
                  gameName: featuredSong.game_name,
                  title: featuredSong.title,
                  difficulty: featuredSong.top_levels[0]?.difficulty,
                })}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={`Search ${featuredSong.title} gameplay on YouTube`}
                className="rounded-md p-1.5 text-ink-secondary hover:bg-subtle hover:text-ink"
              >
                <PlaySquare className="h-4 w-4" aria-hidden="true" />
              </a>
            </div>
          </>
        ) : (
          <>
            <div className="min-w-0">
              <p className="text-sm font-semibold text-ink">Song &amp; Chart Database</p>
              <p className="text-xs text-ink-secondary">
                Filter by game, genre, difficulty level, date added, and YouTube gameplay search.
              </p>
            </div>
            <Link
              href="/songs"
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-cobalt hover:underline shrink-0"
            >
              Explore Songs
              <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          </>
        )}
      </div>
    </div>
  );
}
