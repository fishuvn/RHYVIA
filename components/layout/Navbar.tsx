'use client';

import { useState } from 'react';
import Link from 'next/link';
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
import { cn } from '@/lib/utils';
import type { ProfileSummary } from '@/lib/types/database';
import { signOutAction } from '@/actions/auth';

export interface NavbarProps {
  profile: ProfileSummary | null;
}

const PRIMARY_LINKS = [
  { href: '/map', label: 'Map', icon: Compass },
  { href: '/songs', label: 'Songs', icon: Music2 },
  { href: '/forum', label: 'Forum', icon: MessageSquare },
  { href: '/venues/new', label: 'Add Arcade', icon: PlusCircle },
];

export function Navbar({ profile }: NavbarProps) {
  const pathname = usePathname();
  const [openPathname, setOpenPathname] = useState<string | null>(null);
  if (openPathname !== null && openPathname !== pathname) {
    setOpenPathname(null);
  }
  const mobileOpen = openPathname === pathname;

  const isMod =
    profile && !profile.is_banned && (profile.role === 'moderator' || profile.role === 'admin');

  const isActive = (href: string) =>
    href === '/' ? pathname === '/' : pathname === href || pathname.startsWith(`${href}/`);

  return (
    <header className="sticky top-0 z-40 border-b border-line bg-ground/95 pt-[env(safe-area-inset-top)] backdrop-blur-xs">
      <div className="mx-auto flex h-16 max-w-7xl items-center justify-between px-4 sm:px-6 lg:px-8">
        <div className="flex items-center gap-8">
          <Link
            href="/"
            onClick={() => setOpenPathname(null)}
            className="flex items-center gap-2.5 text-ink hover:opacity-90 transition-opacity"
            aria-label="RHYVIA Home"
          >
            <BrandMark className="h-7 w-7 shrink-0" />
            <span className="font-display text-lg font-extrabold tracking-tight">RHYVIA</span>
          </Link>

          <nav aria-label="Primary" className="hidden md:flex items-center gap-1">
            {PRIMARY_LINKS.map((item) => {
              const active = isActive(item.href);
              const Icon = item.icon;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={active ? 'page' : undefined}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-medium transition-[color,background-color,border-color,transform] duration-150 ease-[var(--ease-out-quart)] active:scale-[0.98]',
                    active
                      ? 'bg-surface text-ink shadow-2xs border border-line'
                      : 'text-ink-secondary hover:bg-subtle hover:text-ink'
                  )}
                >
                  <Icon className="h-4 w-4" aria-hidden="true" />
                  {item.label}
                </Link>
              );
            })}
            {isMod ? (
              <Link
                href="/mod"
                aria-current={isActive('/mod') ? 'page' : undefined}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-medium transition-[color,background-color,border-color,transform] duration-150 ease-[var(--ease-out-quart)] active:scale-[0.98]',
                  isActive('/mod')
                    ? 'bg-cobalt-soft text-cobalt border border-cobalt/25'
                    : 'text-cobalt hover:bg-cobalt-soft/70'
                )}
              >
                <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                Mod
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
                aria-current={isActive('/profile') ? 'page' : undefined}
                className={cn(
                  'inline-flex items-center gap-2 rounded-lg border border-line bg-surface px-3 py-1.5 text-sm font-medium text-ink hover:border-line-strong transition-[color,background-color,border-color,transform] duration-150 ease-[var(--ease-out-quart)] active:scale-[0.98]',
                  isActive('/profile') && 'border-cobalt text-cobalt'
                )}
              >
                <User className="h-4 w-4" aria-hidden="true" />
                <span>{profile.display_name || profile.username}</span>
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
              <Link href="/auth/login" className={buttonLinkClasses('ghost', 'sm')}>
                Sign In
              </Link>
              <Link href="/auth/register" className={buttonLinkClasses('primary', 'sm')}>
                Join RHYVIA
              </Link>
            </>
          )}
        </div>

        <div className="flex items-center gap-2 md:hidden">
          <ThemeToggle />
          <button
            type="button"
            className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-line bg-surface text-ink transition-[transform,background-color] duration-150 ease-[var(--ease-out-quart)] active:scale-[0.95] cursor-pointer"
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
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  onClick={() => setOpenPathname(null)}
                  aria-current={active ? 'page' : undefined}
                  className={cn(
                    'flex items-center gap-2.5 rounded-lg px-3 py-2.5 text-sm font-medium',
                    active ? 'bg-subtle text-ink' : 'text-ink-secondary hover:bg-subtle'
                  )}
                >
                  <Icon className="h-4 w-4" aria-hidden="true" />
                  {item.label}
                </Link>
              );
            })}
            {isMod ? (
              <Link
                href="/mod"
                onClick={() => setOpenPathname(null)}
                aria-current={isActive('/mod') ? 'page' : undefined}
                className="flex items-center gap-2.5 rounded-lg px-3 py-2.5 text-sm font-medium text-cobalt hover:bg-cobalt-soft"
              >
                <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                Moderation Console
              </Link>
            ) : null}
          </nav>

          <div className="mt-4 flex flex-col gap-2 border-t border-line pt-4">
            {profile ? (
              <>
                <Link
                  href="/profile"
                  onClick={() => setOpenPathname(null)}
                  aria-current={isActive('/profile') ? 'page' : undefined}
                  className={buttonLinkClasses('secondary', 'md', 'w-full justify-start')}
                >
                  <User className="h-4 w-4" aria-hidden="true" />
                  {profile.display_name || profile.username}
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
                  onClick={() => setOpenPathname(null)}
                  className={buttonLinkClasses('secondary', 'md')}
                >
                  Sign In
                </Link>
                <Link
                  href="/auth/register"
                  onClick={() => setOpenPathname(null)}
                  className={buttonLinkClasses('primary', 'md')}
                >
                  Join RHYVIA
                </Link>
              </div>
            )}
          </div>
        </div>
      ) : null}
    </header>
  );
}
