// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Modal } from '@/components/ui/Modal';
import { Navbar } from '@/components/layout/Navbar';
import { ThemeProvider } from '@/components/theme/ThemeProvider';
import { ThemeToggle } from '@/components/theme/ThemeToggle';

let mockPathname = '/';

vi.mock('next/navigation', () => ({
  usePathname: () => mockPathname,
}));

vi.mock('@/actions/auth', () => ({
  signOutAction: vi.fn(),
}));

const GLOBALS_CSS = fs.readFileSync(path.resolve(process.cwd(), 'app/globals.css'), 'utf8');
const LAYOUT_TSX = fs.readFileSync(path.resolve(process.cwd(), 'app/layout.tsx'), 'utf8');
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

  it('defines compositor-only route transitions with reduced-motion fade overrides and persistent layout shell', () => {
    expect(GLOBALS_CSS).toContain('@keyframes rhyvia-route-in-forward');
    expect(GLOBALS_CSS).toContain('@keyframes rhyvia-route-in-backward');
    expect(GLOBALS_CSS).toContain('@keyframes rhyvia-route-in-up');
    expect(GLOBALS_CSS).toContain('@keyframes rhyvia-route-in-neutral');
    expect(GLOBALS_CSS).toContain('.rhyvia-route-enter-forward');
    expect(GLOBALS_CSS).toContain('.rhyvia-route-enter-backward');
    expect(GLOBALS_CSS).toContain('.rhyvia-route-enter-up');
    expect(GLOBALS_CSS).toContain('.rhyvia-route-enter-neutral');
    expect(GLOBALS_CSS).toContain('.rhyvia-route-enter-reduced');
    expect(GLOBALS_CSS).toMatch(
      /\.rhyvia-route-enter-forward\s*\{[^}]*backwards;[^}]*\}/
    );
    expect(GLOBALS_CSS).toMatch(
      /@media \(prefers-reduced-motion: reduce\)[\s\S]*\.rhyvia-route-enter-forward,[\s\S]*\.rhyvia-route-enter-neutral\s*\{\s*animation:\s*rhyvia-backdrop-in 120ms ease backwards;/
    );

    expect(LAYOUT_TSX).toContain("import { RouteTransition } from '@/components/layout/RouteTransition'");
    expect(LAYOUT_TSX).toMatch(
      /<Navbar profile=\{profile\} \/>[\s\S]*<main id="main-content" tabIndex=\{-1\} className="flex-1 focus:outline-none">[\s\S]*<RouteTransition>\{children\}<\/RouteTransition>[\s\S]*<\/main>/
    );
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
