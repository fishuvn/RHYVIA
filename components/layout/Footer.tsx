import Link from 'next/link';
import { BrandMark } from '@/components/ui/BrandMark';

export function Footer() {
  return (
    <footer className="border-t border-line bg-ground pb-[env(safe-area-inset-bottom)]">
      <div className="mx-auto flex max-w-7xl flex-col gap-6 px-4 py-10 sm:px-6 lg:flex-row lg:items-center lg:justify-between lg:px-8">
        <div className="flex items-center gap-3">
          <BrandMark className="h-6 w-6 shrink-0" />
          <div>
            <p className="font-display text-sm font-bold tracking-tight text-ink">RHYVIA</p>
            <p className="text-xs text-ink-secondary">One rhythm. Many worlds.</p>
          </div>
        </div>

        <nav aria-label="Footer navigation" className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm text-ink-secondary">
          <Link href="/map" className="hover:text-ink transition-colors">
            Arcade Map
          </Link>
          <Link href="/songs" className="hover:text-ink transition-colors">
            Song Database
          </Link>
          <Link href="/forum" className="hover:text-ink transition-colors">
            Community Forum
          </Link>
          <Link href="/venues/new" className="hover:text-ink transition-colors">
            Add an Arcade
          </Link>
        </nav>

        <p className="text-xs text-ink-muted">
          Map data &copy; OpenStreetMap contributors &middot; Tiles via OpenFreeMap
        </p>
      </div>
    </footer>
  );
}
