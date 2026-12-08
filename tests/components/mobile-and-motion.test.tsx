// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Modal } from '@/components/ui/Modal';
import { Navbar } from '@/components/layout/Navbar';
import { ThemeProvider } from '@/components/theme/ThemeProvider';
import { ThemeToggle } from '@/components/theme/ThemeToggle';
import HomeLoading from '@/app/loading';
import MapLoading from '@/app/map/loading';
import SongsLoading from '@/app/songs/loading';
import ForumLoading from '@/app/forum/loading';
import ForumThreadLoading from '@/app/forum/[id]/loading';
import NewVenueLoading from '@/app/venues/new/loading';
import VenueDetailLoading from '@/app/venues/[slug]/loading';
import ProfileLoading from '@/app/profile/loading';
import ModLoading from '@/app/mod/loading';

let mockPathname = '/';

vi.mock('next/navigation', () => ({
  usePathname: () => mockPathname,
}));

vi.mock('next/link', () => ({
  default: ({
    href,
    prefetch,
    onNavigate: _onNavigate,
    children,
    ...rest
  }: {
    href: string | { pathname?: string };
    prefetch?: boolean | null;
    onNavigate?: () => void;
    children?: React.ReactNode;
    [key: string]: unknown;
  }) => {
    void _onNavigate;
    const resolvedHref = typeof href === 'string' ? href : (href.pathname ?? '');
    const prefetchAttr =
      prefetch === null ? 'null' : prefetch === undefined ? 'undefined' : String(prefetch);
    return (
      <a href={resolvedHref} data-prefetch={prefetchAttr} {...rest}>
        {children}
      </a>
    );
  },
  useLinkStatus: () => ({ pending: false }),
}));

vi.mock('@/actions/auth', () => ({
  signOutAction: vi.fn(),
}));

const GLOBALS_CSS = fs.readFileSync(path.resolve(process.cwd(), 'app/globals.css'), 'utf8');
const LAYOUT_TSX = fs.readFileSync(path.resolve(process.cwd(), 'app/layout.tsx'), 'utf8');
const NAVBAR_TSX = fs.readFileSync(path.resolve(process.cwd(), 'components/layout/Navbar.tsx'), 'utf8');
const BUTTON_TSX = fs.readFileSync(path.resolve(process.cwd(), 'components/ui/Button.tsx'), 'utf8');
const MAP_EXPLORER_TSX = fs.readFileSync(
  path.resolve(process.cwd(), 'components/map/MapExplorer.tsx'),
  'utf8'
);
const RHYVIA_MAP_TSX = fs.readFileSync(
  path.resolve(process.cwd(), 'components/map/RhyviaMap.tsx'),
  'utf8'
);

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (key: string) => store.get(key) ?? null,
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    removeItem: (key: string) => {
      store.delete(key);
    },
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
  };
}

describe('Mobile stability & compositor motion contracts', () => {
  beforeEach(() => {
    mockPathname = '/';
    Object.defineProperty(window, 'localStorage', {
      value: createMemoryStorage(),
      configurable: true,
      writable: true,
    });
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    });
    document.body.style.overflow = '';
    document.head.querySelectorAll('meta[data-rhyvia-theme]').forEach((el) => el.remove());
  });

  afterEach(() => {
    cleanup();
    document.body.style.overflow = '';
  });

  it('enforces mobile-native CSS baseline and compositor-only motion without transition-all', () => {
    expect(GLOBALS_CSS).toContain('-webkit-tap-highlight-color: transparent');
    expect(GLOBALS_CSS).toContain('-webkit-text-size-adjust: 100%');
    expect(GLOBALS_CSS).toContain('touch-action: manipulation');
    expect(GLOBALS_CSS).toMatch(/@media \(pointer: coarse\)[\s\S]*font-size:\s*16px/);
    expect(GLOBALS_CSS).toMatch(/@media \(hover: hover\) and \(pointer: fine\)/);
    expect(GLOBALS_CSS).toContain('@media (prefers-reduced-motion: reduce)');
    expect(GLOBALS_CSS).not.toMatch(/transition:\s*all\b/);
    expect(BUTTON_TSX).not.toContain('transition-all');
  });

  it('defines deliberate 380ms/350ms/140ms alternating compositor-only route transitions, map-safe pending dim, reduced-motion overrides, and persistent layout shell', () => {
    expect(GLOBALS_CSS).toContain('--ease-nav: cubic-bezier(0.22, 1, 0.36, 1);');
    expect(GLOBALS_CSS).toContain('@keyframes rhyvia-route-in-forward-a');
    expect(GLOBALS_CSS).toContain('@keyframes rhyvia-route-in-forward-b');
    expect(GLOBALS_CSS).toContain('@keyframes rhyvia-route-in-backward-a');
    expect(GLOBALS_CSS).toContain('@keyframes rhyvia-route-in-backward-b');
    expect(GLOBALS_CSS).toContain('@keyframes rhyvia-route-in-up-a');
    expect(GLOBALS_CSS).toContain('@keyframes rhyvia-route-in-up-b');
    expect(GLOBALS_CSS).toContain('@keyframes rhyvia-route-in-neutral-a');
    expect(GLOBALS_CSS).toContain('@keyframes rhyvia-route-in-neutral-b');
    expect(GLOBALS_CSS).toContain('@keyframes rhyvia-route-in-reduced-a');
    expect(GLOBALS_CSS).toContain('@keyframes rhyvia-route-in-reduced-b');

    expect(GLOBALS_CSS).toMatch(
      /\.rhyvia-route-enter-forward-a\s*\{[^}]*380ms var\(--ease-nav\) backwards;[^}]*\}/
    );
    expect(GLOBALS_CSS).toMatch(
      /\.rhyvia-route-enter-backward-b\s*\{[^}]*380ms var\(--ease-nav\) backwards;[^}]*\}/
    );
    expect(GLOBALS_CSS).toMatch(
      /\.rhyvia-route-enter-up-a\s*\{[^}]*380ms var\(--ease-nav\) backwards;[^}]*\}/
    );
    expect(GLOBALS_CSS).toMatch(
      /\.rhyvia-route-enter-neutral-a\s*\{[^}]*350ms var\(--ease-nav\) backwards;[^}]*\}/
    );
    expect(GLOBALS_CSS).toMatch(
      /\.rhyvia-route-enter-reduced-a\s*\{[^}]*140ms ease backwards;[^}]*\}/
    );
    expect(GLOBALS_CSS).toContain(
      '.rhyvia-route-shell[data-nav-pending="true"]:not([data-map-route="true"])'
    );
    expect(GLOBALS_CSS).toContain('.rhyvia-nav-progress');

    expect(GLOBALS_CSS).toMatch(
      /@media \(prefers-reduced-motion: reduce\)[\s\S]*\.rhyvia-nav-progress\s*\{[\s\S]*animation:\s*none;/
    );
    expect(GLOBALS_CSS).toMatch(
      /@media \(prefers-reduced-motion: reduce\)[\s\S]*\.rhyvia-route-enter-forward-a,[\s\S]*\.rhyvia-route-enter-reduced-a\s*\{\s*animation:\s*rhyvia-route-in-reduced-a 140ms ease backwards;/
    );
    expect(GLOBALS_CSS).toMatch(
      /@media \(prefers-reduced-motion: reduce\)[\s\S]*\.rhyvia-route-enter-forward-b,[\s\S]*\.rhyvia-route-enter-reduced-b\s*\{\s*animation:\s*rhyvia-route-in-reduced-b 140ms ease backwards;/
    );

    expect(LAYOUT_TSX).toContain(
      "import { NavigationIntentProvider } from '@/components/layout/NavigationIntentProvider'"
    );
    expect(LAYOUT_TSX).toContain(
      "import { RouteTransition } from '@/components/layout/RouteTransition'"
    );
    expect(LAYOUT_TSX).toMatch(
      /<NavigationIntentProvider>[\s\S]*<Navbar profile=\{profile\} \/>[\s\S]*<main id="main-content" tabIndex=\{-1\} className="flex-1 focus:outline-none">[\s\S]*<RouteTransition>\{children\}<\/RouteTransition>[\s\S]*<\/main>[\s\S]*<Footer \/>[\s\S]*<\/NavigationIntentProvider>/
    );
  });

  it('renders layout-matched zero-CLS loading.tsx skeletons with accessible status roles', () => {
    const cases: Array<{
      name: string;
      Component: () => React.JSX.Element;
      expectedClasses: string[];
    }> = [
      {
        name: 'home',
        Component: HomeLoading,
        expectedClasses: ['max-w-7xl', 'lg:grid-cols-12'],
      },
      {
        name: 'map',
        Component: MapLoading,
        expectedClasses: ['h-[calc(100dvh-4rem)]', 'lg:w-[420px]', 'xl:w-[440px]'],
      },
      {
        name: 'songs',
        Component: SongsLoading,
        expectedClasses: ['max-w-7xl'],
      },
      {
        name: 'forum',
        Component: ForumLoading,
        expectedClasses: ['max-w-6xl'],
      },
      {
        name: 'forum-detail',
        Component: ForumThreadLoading,
        expectedClasses: ['max-w-4xl'],
      },
      {
        name: 'venues-new',
        Component: NewVenueLoading,
        expectedClasses: ['max-w-4xl'],
      },
      {
        name: 'venues-detail',
        Component: VenueDetailLoading,
        expectedClasses: ['max-w-6xl'],
      },
      {
        name: 'profile',
        Component: ProfileLoading,
        expectedClasses: ['max-w-5xl', 'lg:col-span-8', 'lg:col-span-4'],
      },
      {
        name: 'mod',
        Component: ModLoading,
        expectedClasses: ['max-w-6xl'],
      },
    ];

    for (const { Component, expectedClasses } of cases) {
      const { unmount } = render(<Component />);
      const statusShell = screen.getByRole('status');
      expect(statusShell.getAttribute('data-testid')).toBe('route-loading-shell');
      expect(statusShell.getAttribute('aria-busy')).toBe('true');
      expect(statusShell.getAttribute('aria-label')).toBeNull();

      const srOnlyNodes = statusShell.querySelectorAll('.sr-only');
      expect(srOnlyNodes).toHaveLength(1);
      const srText = srOnlyNodes[0].textContent?.trim() ?? '';
      expect(srText).toMatch(/^Loading\s+\S+/);
      expect(statusShell.textContent?.trim()).toBe(srText);

      const nonSrChildren = Array.from(statusShell.children).filter(
        (child) => !child.classList.contains('sr-only')
      );
      expect(nonSrChildren.length).toBeGreaterThan(0);
      for (const visualBlock of nonSrChildren) {
        expect(visualBlock.getAttribute('aria-hidden')).toBe('true');
      }
      expect(statusShell.querySelectorAll('header, section')).toHaveLength(0);

      const markup = statusShell.outerHTML;
      for (const expectedClass of expectedClasses) {
        expect(markup).toContain(expectedClass);
      }
      unmount();
    }
  });

  it('configures safe-area viewport and dual themeColor without disabling user zoom', () => {
    expect(LAYOUT_TSX).toContain("viewportFit: 'cover'");
    expect(LAYOUT_TSX).toContain("interactiveWidget: 'resizes-content'");
    expect(LAYOUT_TSX).toContain("color: '#f6f4ef'");
    expect(LAYOUT_TSX).toContain("color: '#0e1117'");
    expect(LAYOUT_TSX).not.toMatch(/userScalable:\s*false/);
    expect(LAYOUT_TSX).not.toMatch(/maximumScale:\s*1\b/);
  });

  it('locks and restores body scroll on Modal open/close and responds to Escape', () => {
    const onClose = vi.fn();
    const { rerender } = render(
      <Modal open={true} onClose={onClose} title="Report Problem">
        <p>Modal content</p>
      </Modal>
    );

    expect(document.body.style.overflow).toBe('hidden');
    const dialog = screen.getByRole('dialog');
    expect(dialog.className).toContain('rhyvia-backdrop-enter');
    expect(dialog.innerHTML).toContain('max-h-[90dvh]');
    expect(dialog.innerHTML).toContain('overscroll-contain');

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);

    rerender(
      <Modal open={false} onClose={onClose} title="Report Problem">
        <p>Modal content</p>
      </Modal>
    );
    expect(document.body.style.overflow).toBe('');
  });

  it('toggles mobile navigation drawer cleanly with accessible state and closes on link tap', () => {
    render(
      <ThemeProvider>
        <Navbar profile={null} />
      </ThemeProvider>
    );

    const menuButton = screen.getByRole('button', { name: /open navigation menu/i });
    expect(menuButton.getAttribute('aria-expanded')).toBe('false');
    expect(document.getElementById('mobile-nav-menu')).toBeNull();

    fireEvent.click(menuButton);
    const mobileMenu = document.getElementById('mobile-nav-menu');
    expect(mobileMenu).not.toBeNull();
    expect(mobileMenu?.className).toContain('rhyvia-panel-enter');
    expect(mobileMenu?.className).toContain('overscroll-contain');

    const mapLink = screen.getAllByRole('link', { name: /^map$/i }).find((el) =>
      mobileMenu?.contains(el)
    );
    expect(mapLink).toBeDefined();
    fireEvent.click(mapLink!);
    expect(document.getElementById('mobile-nav-menu')).toBeNull();

    // Re-open drawer and verify Escape closes it and returns focus to menu toggle
    fireEvent.click(menuButton);
    expect(document.getElementById('mobile-nav-menu')).not.toBeNull();
    expect(menuButton.getAttribute('aria-expanded')).toBe('true');

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(document.getElementById('mobile-nav-menu')).toBeNull();
    expect(menuButton.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(menuButton);
  });

  it('scopes Navbar prefetch strictly to public routes, disables prefetch on auth links, and gates active scale with motion-safe', () => {
    render(
      <ThemeProvider>
        <Navbar
          profile={{
            id: 'mod-1',
            username: 'mod_user',
            display_name: 'Mod User',
            avatar_url: null,
            bio: null,
            home_country: 'JP',
            role: 'moderator',
            is_banned: false,
            created_at: '2026-11-29T00:00:00Z',
          }}
        />
      </ThemeProvider>
    );

    // Open mobile drawer so both desktop and mobile links are verified
    fireEvent.click(screen.getByRole('button', { name: /open navigation menu/i }));

    const linksByHref = (href: string) =>
      screen
        .getAllByRole('link')
        .filter((el) => el.getAttribute('href') === href);

    expect(linksByHref('/')).toHaveLength(1);
    expect(linksByHref('/')[0].getAttribute('data-prefetch')).toBe('true');

    expect(linksByHref('/map').length).toBeGreaterThanOrEqual(2);
    for (const el of linksByHref('/map')) {
      expect(el.getAttribute('data-prefetch')).toBe('true');
    }

    for (const semiDynamicHref of ['/songs', '/forum']) {
      const links = linksByHref(semiDynamicHref);
      expect(links.length).toBeGreaterThanOrEqual(2);
      for (const el of links) {
        expect(el.getAttribute('data-prefetch')).not.toBe('true');
        expect(el.getAttribute('data-prefetch')).toBe('null');
      }
    }

    for (const authHref of ['/venues/new', '/mod', '/profile']) {
      const links = linksByHref(authHref);
      expect(links.length).toBeGreaterThanOrEqual(2);
      for (const el of links) {
        expect(el.getAttribute('data-prefetch')).toBe('false');
      }
    }

    // All active:scale press transforms in Navbar must be motion-safe gated
    expect(NAVBAR_TSX).toContain('motion-safe:active:scale-[0.98]');
    expect(NAVBAR_TSX).toContain('motion-safe:active:scale-[0.95]');
    expect(NAVBAR_TSX).not.toMatch(/(?<!motion-safe:)active:scale-/);
  });

  it('auto-closes the mobile navigation drawer whenever pathname changes', () => {
    mockPathname = '/map';
    const { rerender } = render(
      <ThemeProvider>
        <Navbar profile={null} />
      </ThemeProvider>
    );

    const menuButton = screen.getByRole('button', { name: /open navigation menu/i });
    fireEvent.click(menuButton);
    expect(document.getElementById('mobile-nav-menu')).not.toBeNull();
    expect(menuButton.getAttribute('aria-expanded')).toBe('true');

    mockPathname = '/songs';
    rerender(
      <ThemeProvider>
        <Navbar profile={null} />
      </ThemeProvider>
    );

    expect(document.getElementById('mobile-nav-menu')).toBeNull();
    expect(
      screen.getByRole('button', { name: /open navigation menu/i }).getAttribute('aria-expanded')
    ).toBe('false');

    // Navigating back to the original route must NOT spontaneously re-open the drawer
    mockPathname = '/map';
    rerender(
      <ThemeProvider>
        <Navbar profile={null} />
      </ThemeProvider>
    );

    expect(document.getElementById('mobile-nav-menu')).toBeNull();
    expect(
      screen.getByRole('button', { name: /open navigation menu/i }).getAttribute('aria-expanded')
    ).toBe('false');
  });

  it('syncs mobile browser theme-color meta tag when cycling themes', () => {
    render(
      <ThemeProvider>
        <ThemeToggle />
      </ThemeProvider>
    );

    const getThemeMeta = () =>
      document.head.querySelector<HTMLMetaElement>('meta[name="theme-color"][data-rhyvia-theme]');

    expect(getThemeMeta()?.content).toBe('#f6f4ef');

    const toggle = screen.getByRole('button', { name: /theme:/i });
    fireEvent.click(toggle); // system -> light
    expect(getThemeMeta()?.content).toBe('#f6f4ef');

    fireEvent.click(toggle); // light -> dark
    expect(getThemeMeta()?.content).toBe('#0e1117');
  });

  it('prevents iOS Safari 0px MapLibre collapse, defaults mobile to map view, and handles insecure LAN GPS', () => {
    expect(MAP_EXPLORER_TSX).toContain('useState(false)');
    expect(MAP_EXPLORER_TSX).toContain('h-[calc(100dvh-4rem)]');
    expect(MAP_EXPLORER_TSX).toContain('absolute inset-0');
    expect(MAP_EXPLORER_TSX).toContain('window.isSecureContext === false');
    // containerRef must use explicit 100% height (NOT absolute inset-0) because unlayered
    // .maplibregl-map { position: relative; overflow: hidden } overrides @layer utilities .absolute
    expect(RHYVIA_MAP_TSX).toContain("style={{ width: '100%', height: '100%' }}");
    expect(RHYVIA_MAP_TSX).toContain('ResizeObserver');
    expect(RHYVIA_MAP_TSX).toContain('mapInstance.resize()');
  });
});
