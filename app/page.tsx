import Link from 'next/link';
import { Crosshair, Music2, ShieldCheck, Compass, Wrench } from 'lucide-react';
import { buttonLinkClasses } from '@/components/ui/Button';
import { HeroAtlasPreview } from '@/components/home/HeroAtlasPreview';
import { LiveCommunityOverview } from '@/components/home/LiveCommunityOverview';
import { getHomeDiscoveryData } from '@/lib/data/home';

export const dynamic = 'force-dynamic';
export const unstable_dynamicStaleTime = 30;

export default async function HomePage() {
  const data = await getHomeDiscoveryData();

  return (
    <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
      {/* Comp-matched asymmetrical first viewport */}
      <section className="grid grid-cols-1 items-center gap-10 py-10 sm:py-12 lg:grid-cols-12 lg:gap-12 lg:py-16">
        <div className="lg:col-span-6 space-y-6">
          <h1 className="font-display text-4xl font-extrabold leading-[1.04] tracking-[-0.035em] text-ink sm:text-6xl">
            One rhythm.
            <br />
            Many worlds.
          </h1>

          <p className="rhyvia-rise rhyvia-rise-1 max-w-xl text-base leading-relaxed text-ink-secondary sm:text-lg">
            Locate rhythm-game arcades worldwide with live cabinet status, browse verified song
            charts, and join local player threads.
          </p>

          <div className="rhyvia-rise rhyvia-rise-2 flex flex-wrap items-center gap-3 pt-1">
            <Link href="/map?nearby=1" className={buttonLinkClasses('primary', 'lg', 'w-full sm:w-auto')}>
              <Crosshair className="h-4 w-4" aria-hidden="true" />
              Find Arcades Nearby
            </Link>
            <Link href="/songs" className={buttonLinkClasses('secondary', 'lg', 'w-full sm:w-auto')}>
              <Music2 className="h-4 w-4" aria-hidden="true" />
              Browse Song Database
            </Link>
          </div>

          <div className="rhyvia-rise rhyvia-rise-3 pt-2">
            <p className="sr-only">Filter map by rhythm game</p>
            <div className="flex flex-wrap gap-2">
              {data.games.slice(0, 10).map((game) => (
                <Link
                  key={game.slug}
                  href={`/map?games=${encodeURIComponent(game.slug)}`}
                  className="rhyvia-hover-lift inline-flex items-center rounded-full border border-line-strong bg-surface px-3.5 py-1.5 text-sm font-medium text-ink transition-[transform,background-color,border-color] duration-150 ease-[var(--ease-out-quart)] hover:border-ink hover:bg-subtle active:scale-[0.97]"
                >
                  {game.name}
                </Link>
              ))}
              {data.games.length > 10 ? (
                <Link
                  href="/map"
                  className="rhyvia-hover-lift inline-flex items-center rounded-full border border-dashed border-line-strong px-3.5 py-1.5 text-sm font-medium text-ink-secondary transition-[transform,border-color,color] duration-150 ease-[var(--ease-out-quart)] hover:border-ink hover:text-ink active:scale-[0.97]"
                >
                  +{data.games.length - 10} more games
                </Link>
              ) : null}
            </div>
          </div>
        </div>

        <div className="rhyvia-rise rhyvia-rise-4 lg:col-span-6">
          <HeroAtlasPreview
            featuredVenue={data.featuredVenue}
            featuredSong={data.featuredSong}
            venueCount={data.venueCount}
          />
        </div>
      </section>

      {/* Hairline three-column capability strip — zero nested cards */}
      <section
        aria-label="Platform capabilities"
        className="grid grid-cols-1 gap-8 border-t border-line py-12 md:grid-cols-3"
      >
        <div>
          <Compass className="h-5 w-5 text-cobalt" aria-hidden="true" />
          <h2 className="mt-3 text-lg font-bold text-ink">Live GPS &amp; Global Coverage</h2>
          <p className="mt-1.5 text-sm leading-relaxed text-ink-secondary">
            Filter worldwide arcades by exact rhythm game, verified status, and working cabinets
            using PostGIS radius search on open vector maps.
          </p>
        </div>

        <div>
          <Wrench className="h-5 w-5 text-vermilion" aria-hidden="true" />
          <h2 className="mt-3 text-lg font-bold text-ink">Instant Reports, Audited Edits</h2>
          <p className="mt-1.5 text-sm leading-relaxed text-ink-secondary">
            Flag broken buttons or offline networks on the spot for other players, while venue
            updates and new locations pass through moderator verification with full revision history.
          </p>
        </div>

        <div>
          <ShieldCheck className="h-5 w-5 text-working" aria-hidden="true" />
          <h2 className="mt-3 text-lg font-bold text-ink">Charts &amp; Community Together</h2>
          <p className="mt-1.5 text-sm leading-relaxed text-ink-secondary">
            Search songs by difficulty level, artist, genre, and release date with one-click
            YouTube gameplay links, then discuss venues and setups in the integrated forum.
          </p>
        </div>
      </section>

      <LiveCommunityOverview
        venueCount={data.venueCount}
        songCount={data.songCount}
        recentThreads={data.recentThreads}
        recentReports={data.recentReports}
      />
    </div>
  );
}
