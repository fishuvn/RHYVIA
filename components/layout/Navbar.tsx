'use client';

import { useEffect, useRef, useState } from 'react';
import Link, { useLinkStatus } from 'next/link';
import { usePathname } from 'next/navigation';
import {
  Compass,
  Menu,
  MessageSquare,
  Music2,
  PlusCircle,
  ShieldCheck,
  User,
  X,
  LogOut,
} from 'lucide-react';
import { BrandMark } from '@/components/ui/BrandMark';
import { buttonLinkClasses } from '@/components/ui/Button';
import { ThemeToggle } from '@/components/theme/ThemeToggle';
import {
  normalizePathname,
  useNavigationIntent,
} from '@/components/layout/NavigationIntentProvider';
import { cn } from '@/lib/utils';
import type { ProfileSummary } from '@/lib/types/database';
import { signOutAction } from '@/actions/auth';

export interface NavbarProps {
  profile: ProfileSummary | null;
}

const PRIMARY_LINKS: ReadonlyArray<{
  href: string;
  label: string;
  icon: typeof Compass;
  prefetch: boolean | null;
}> = [
  { href: '/map', label: 'Map', icon: Compass, prefetch: true },
  { href: '/songs', label: 'Songs', icon: Music2, prefetch: null },
  { href: '/forum', label: 'Forum', icon: MessageSquare, prefetch: null },
  { href: '/venues/new', label: 'Add Arcade', icon: PlusCircle, prefetch: false },
];

function NavLinkPendingDot() {
  const { pending } = useLinkStatus();
  if (!pending) return null;
  return (
    <span
      aria-hidden="true"
      data-link-status-pending="true"
      className="pointer-events-none absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-cobalt motion-safe:animate-pulse"
    />
  );
}

function routeMatchesHref(targetPathname: string | null, href: string): boolean {
  if (!targetPathname) return false;
  const target = normalizePathname(targetPathname);
  const normalizedHref = normalizePathname(href);
  return normalizedHref === '/'
    ? target === '/'
    : target === normalizedHref || target.startsWith(`${normalizedHref}/`);
}

export function Navbar({ profile }: NavbarProps) {
  const pathname = usePathname();
  const { pendingPathname, showProgressBar, beginNavigation } = useNavigationIntent();
  const [openPathname, setOpenPathname] = useState<string | null>(null);
  const menuButtonRef = useRef<HTMLButtonElement | null>(null);
  if (openPathname !== null && openPathname !== pathname) {
    setOpenPathname(null);
  }
  const mobileOpen = openPathname === pathname;

  useEffect(() => {
    if (!mobileOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpenPathname(null);
        menuButtonRef.current?.focus();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [mobileOpen]);

  const isMod =
    profile && !profile.is_banned && (profile.role === 'moderator' || profile.role === 'admin');

  const isActive = (href: string) => routeMatchesHref(pathname, href);
  const isPendingTarget = (href: string) => routeMatchesHref(pendingPathname, href);

  return (
    <header className="sticky top-0 z-40 border-b border-line bg-ground/95 pt-[env(safe-area-inset-top)] backdrop-blur-xs">
      <div className="mx-auto flex h-16 max-w-7xl items-center justify-between px-4 sm:px-6 lg:px-8">
        <div className="flex items-center gap-8">
          <Link
            href="/"
            prefetch={true}
            onClick={() => setOpenPathname(null)}
            onNavigate={() => beginNavigation('/')}
            data-nav-pending-target={isPendingTarget('/') ? 'true' : undefined}
            className="flex items-center gap-2.5 text-ink hover:opacity-90 transition-opacity"
            aria-label="RHYVIA Home"
          >
            <BrandMark className="h-7 w-7 shrink-0" />
            <span className="font-display text-lg font-extrabold tracking-tight">RHYVIA</span>
          </Link>

          <nav aria-label="Primary" className="hidden md:flex items-center gap-1">
            {PRIMARY_LINKS.map((item) => {
              const active = isActive(item.href);
              const pendingTarget = isPendingTarget(item.href);
              const visualActive = pendingPathname !== null ? pendingTarget : active;
              const Icon = item.icon;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  prefetch={item.prefetch}
                  onNavigate={() => beginNavigation(item.href)}
                  aria-current={active ? 'page' : undefined}
                  data-nav-pending-target={pendingTarget ? 'true' : undefined}
                  className={cn(
                    'relative inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-sm font-medium transition-[color,background-color,border-color,transform] duration-150 ease-[var(--ease-out-quart)] motion-safe:active:scale-[0.98]',
                    visualActive
                      ? 'border-line bg-surface text-ink shadow-2xs'
                      : 'border-transparent text-ink-secondary hover:bg-subtle hover:text-ink'
                  )}
                >
                  <Icon className="h-4 w-4" aria-hidden="true" />
                  {item.label}
                  <NavLinkPendingDot />
                </Link>
              );
            })}
            {isMod ? (
              <Link
                href="/mod"
                prefetch={false}
                onNavigate={() => beginNavigation('/mod')}
                aria-current={isActive('/mod') ? 'page' : undefined}
                data-nav-pending-target={isPendingTarget('/mod') ? 'true' : undefined}
                className={cn(
                  'relative inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-sm font-medium transition-[color,background-color,border-color,transform] duration-150 ease-[var(--ease-out-quart)] motion-safe:active:scale-[0.98]',
                  (pendingPathname !== null ? isPendingTarget('/mod') : isActive('/mod'))
                    ? 'border-cobalt/25 bg-cobalt-soft text-cobalt'
                    : 'border-transparent text-cobalt hover:bg-cobalt-soft/70'
                )}
              >
                <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                Mod
                <NavLinkPendingDot />
              </Link>
            ) : null}
          </nav>
        </div>

        <div className="hidden md:flex items-center gap-2.5">
          <ThemeToggle />
          {profile ? (
            <>
              <Link
                href="/profile"
                prefetch={false}
                onNavigate={() => beginNavigation('/profile')}
                aria-current={isActive('/profile') ? 'page' : undefined}
                data-nav-pending-target={isPendingTarget('/profile') ? 'true' : undefined}
                className={cn(
                  'relative inline-flex items-center gap-2 rounded-lg border border-line bg-surface px-3 py-1.5 text-sm font-medium text-ink hover:border-line-strong transition-[color,background-color,border-color,transform] duration-150 ease-[var(--ease-out-quart)] motion-safe:active:scale-[0.98]',
                  (pendingPathname !== null ? isPendingTarget('/profile') : isActive('/profile')) &&
                    'border-cobalt text-cobalt'
                )}
              >
                <User className="h-4 w-4" aria-hidden="true" />
                <span>{profile.display_name || profile.username}</span>
                <NavLinkPendingDot />
              </Link>
              <form action={signOutAction}>
                <button
                  type="submit"
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg px-3 text-sm font-medium text-ink-secondary hover:bg-subtle hover:text-ink transition-colors cursor-pointer"
                  aria-label="Sign out"
                >
                  <LogOut className="h-4 w-4" aria-hidden="true" />
                  Sign out
                </button>
              </form>
            </>
          ) : (
            <>
              <Link
                href="/auth/login"
                prefetch={null}
                onNavigate={() => beginNavigation('/auth/login')}
                data-nav-pending-target={isPendingTarget('/auth/login') ? 'true' : undefined}
                className={buttonLinkClasses('ghost', 'sm')}
              >
                Sign In
              </Link>
              <Link
                href="/auth/register"
                prefetch={null}
                onNavigate={() => beginNavigation('/auth/register')}
                data-nav-pending-target={isPendingTarget('/auth/register') ? 'true' : undefined}
                className={buttonLinkClasses('primary', 'sm')}
              >
                Join RHYVIA
              </Link>
            </>
          )}
        </div>

        <div className="flex items-center gap-2 md:hidden">
          <ThemeToggle />
          <button
            ref={menuButtonRef}
            type="button"
            className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-line bg-surface text-ink transition-[transform,background-color] duration-150 ease-[var(--ease-out-quart)] motion-safe:active:scale-[0.95] cursor-pointer"
            aria-expanded={mobileOpen}
            aria-controls="mobile-nav-menu"
            aria-label={mobileOpen ? 'Close navigation menu' : 'Open navigation menu'}
            onClick={() => setOpenPathname((prev) => (prev === pathname ? null : pathname))}
          >
            {mobileOpen ? (
              <X className="h-5 w-5" aria-hidden="true" />
            ) : (
              <Menu className="h-5 w-5" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>

      {mobileOpen ? (
        <div
          id="mobile-nav-menu"
          className="rhyvia-panel-enter max-h-[calc(100dvh-4rem)] overflow-y-auto overscroll-contain border-t border-line bg-surface px-4 py-4 pb-[max(1rem,env(safe-area-inset-bottom))] md:hidden"
        >
          <nav aria-label="Mobile navigation" className="flex flex-col gap-1">
            {PRIMARY_LINKS.map((item) => {
              const Icon = item.icon;
              const active = isActive(item.href);
              const pendingTarget = isPendingTarget(item.href);
              const visualActive = pendingPathname !== null ? pendingTarget : active;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  prefetch={item.prefetch}
                  onClick={() => setOpenPathname(null)}
                  onNavigate={() => beginNavigation(item.href)}
                  aria-current={active ? 'page' : undefined}
                  data-nav-pending-target={pendingTarget ? 'true' : undefined}
                  className={cn(
                    'relative flex items-center gap-2.5 rounded-lg px-3 py-2.5 text-sm font-medium',
                    visualActive ? 'bg-subtle text-ink' : 'text-ink-secondary hover:bg-subtle'
                  )}
                >
                  <Icon className="h-4 w-4" aria-hidden="true" />
                  {item.label}
                  <NavLinkPendingDot />
                </Link>
              );
            })}
            {isMod ? (
              <Link
                href="/mod"
                prefetch={false}
                onClick={() => setOpenPathname(null)}
                onNavigate={() => beginNavigation('/mod')}
                aria-current={isActive('/mod') ? 'page' : undefined}
                data-nav-pending-target={isPendingTarget('/mod') ? 'true' : undefined}
                className={cn(
                  'relative flex items-center gap-2.5 rounded-lg px-3 py-2.5 text-sm font-medium text-cobalt hover:bg-cobalt-soft',
                  (pendingPathname !== null ? isPendingTarget('/mod') : isActive('/mod')) &&
                    'bg-cobalt-soft'
                )}
              >
                <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                Moderation Console
                <NavLinkPendingDot />
              </Link>
            ) : null}
          </nav>

          <div className="mt-4 flex flex-col gap-2 border-t border-line pt-4">
            {profile ? (
              <>
                <Link
                  href="/profile"
                  prefetch={false}
                  onClick={() => setOpenPathname(null)}
                  onNavigate={() => beginNavigation('/profile')}
                  aria-current={isActive('/profile') ? 'page' : undefined}
                  data-nav-pending-target={isPendingTarget('/profile') ? 'true' : undefined}
                  className={buttonLinkClasses('secondary', 'md', 'relative w-full justify-start')}
                >
                  <User className="h-4 w-4" aria-hidden="true" />
                  {profile.display_name || profile.username}
                  <NavLinkPendingDot />
                </Link>
                <form action={signOutAction}>
                  <button
                    type="submit"
                    className={buttonLinkClasses('ghost', 'md', 'w-full justify-start cursor-pointer')}
                  >
                    <LogOut className="h-4 w-4" aria-hidden="true" />
                    Sign out
                  </button>
                </form>
              </>
            ) : (
              <div className="grid grid-cols-2 gap-2">
                <Link
                  href="/auth/login"
                  prefetch={null}
                  onClick={() => setOpenPathname(null)}
                  onNavigate={() => beginNavigation('/auth/login')}
                  data-nav-pending-target={isPendingTarget('/auth/login') ? 'true' : undefined}
                  className={buttonLinkClasses('secondary', 'md')}
                >
                  Sign In
                </Link>
                <Link
                  href="/auth/register"
                  prefetch={null}
                  onClick={() => setOpenPathname(null)}
                  onNavigate={() => beginNavigation('/auth/register')}
                  data-nav-pending-target={isPendingTarget('/auth/register') ? 'true' : undefined}
                  className={buttonLinkClasses('primary', 'md')}
                >
                  Join RHYVIA
                </Link>
              </div>
            )}
          </div>
        </div>
      ) : null}

      {showProgressBar ? (
        <div
          data-testid="nav-progress-bar"
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-[2px] overflow-hidden"
        >
          <div className="rhyvia-nav-progress h-full w-full origin-left bg-cobalt" />
        </div>
      ) : null}
    </header>
  );
}
