import Link from 'next/link';
import { BrandMark } from '@/components/ui/BrandMark';
import { PUBLIC_SOURCE_REPO_URL, resolveSupportContact } from '@/lib/legal/support';

export function Footer() {
  const support = resolveSupportContact();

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

        <nav
          aria-label="Footer navigation"
          className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm text-ink-secondary"
        >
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
          <Link href="/privacy" className="hover:text-ink transition-colors">
            Privacy
          </Link>
          <Link href="/terms" className="hover:text-ink transition-colors">
            Terms
          </Link>
          <Link href="/account/delete" className="hover:text-ink transition-colors">
            Delete Account
          </Link>
          {support.supportUrl ? (
            <a
              href={support.supportUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="hover:text-ink transition-colors"
            >
              Support
            </a>
          ) : support.supportEmail ? (
            <a
              href={`mailto:${support.supportEmail}`}
              className="hover:text-ink transition-colors"
            >
              Support
            </a>
          ) : (
            <Link href="/privacy#support" className="hover:text-ink transition-colors">
              Support
            </Link>
          )}
          <a
            href={PUBLIC_SOURCE_REPO_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="hover:text-ink transition-colors"
          >
            Source Code
          </a>
        </nav>

        <p className="text-xs text-ink-muted">
          Map data &copy; OpenStreetMap contributors &middot; Tiles via OpenFreeMap
        </p>
      </div>
    </footer>
  );
}
