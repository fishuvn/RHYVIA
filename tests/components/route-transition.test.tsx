// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  NAV_PROGRESS_DELAY_MS,
  NAV_SAFETY_TIMEOUT_MS,
  NavigationIntentProvider,
  useNavigationIntent,
} from '@/components/layout/NavigationIntentProvider';
import {
  normalizePathname,
  POPSTATE_STALE_TIMEOUT_MS,
  resolveRouteTransitionMode,
  ROUTE_ANIMATION_NAMES,
  RouteTransition,
  TRANSITION_FALLBACK_TIMEOUT_MS,
} from '@/components/layout/RouteTransition';
import { Navbar } from '@/components/layout/Navbar';
import { RhyviaMap, type MapFlyToTarget } from '@/components/map/RhyviaMap';
import { ThemeProvider } from '@/components/theme/ThemeProvider';

let mockPathname = '/';
let mockSearchParams = new URLSearchParams();
const routerRefreshSpy = vi.fn();

vi.mock('next/navigation', () => ({
  usePathname: () => mockPathname,
  useSearchParams: () => mockSearchParams,
  useRouter: () => ({
    refresh: routerRefreshSpy,
    push: vi.fn(),
    replace: vi.fn(),
    prefetch: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
  }),
}));

vi.mock('@/actions/auth', () => ({
  signOutAction: vi.fn(),
}));

const ROUTE_TRANSITION_TSX = fs.readFileSync(
  path.resolve(process.cwd(), 'components/layout/RouteTransition.tsx'),
  'utf8'
);

interface MockMapInstance {
  on: ReturnType<typeof vi.fn>;
  addControl: ReturnType<typeof vi.fn>;
  resize: ReturnType<typeof vi.fn>;
  remove: ReturnType<typeof vi.fn>;
  getSource: ReturnType<typeof vi.fn>;
  addSource: ReturnType<typeof vi.fn>;
  getLayer: ReturnType<typeof vi.fn>;
  addLayer: ReturnType<typeof vi.fn>;
  getBounds: ReturnType<typeof vi.fn>;
  getZoom: ReturnType<typeof vi.fn>;
  setStyle: ReturnType<typeof vi.fn>;
  getCanvas: ReturnType<typeof vi.fn>;
  flyTo: ReturnType<typeof vi.fn>;
  jumpTo: ReturnType<typeof vi.fn>;
  fitBounds: ReturnType<typeof vi.fn>;
  emit: (event: string) => void;
}

const mapInstances: MockMapInstance[] = [];
const mapConstructorSpy = vi.fn();
const mapRemoveSpy = vi.fn();
const mapFlyToSpy = vi.fn();
const mapJumpToSpy = vi.fn();
const mapFitBoundsSpy = vi.fn();

vi.mock('maplibre-gl', () => {
  class MockMap {
    private listeners = new Map<string, Array<() => void>>();
    private sources = new Map<string, { setData: ReturnType<typeof vi.fn> }>();
    private layers = new Set<string>();

    on = vi.fn((event: string, layerOrHandler: unknown, maybeHandler?: unknown) => {
      const handler =
        typeof layerOrHandler === 'function'
          ? (layerOrHandler as () => void)
          : typeof maybeHandler === 'function'
            ? (maybeHandler as () => void)
            : null;
      if (handler && typeof layerOrHandler === 'function') {
        const list = this.listeners.get(event) ?? [];
        list.push(handler);
        this.listeners.set(event, list);
      }
      return this;
    });

    addControl = vi.fn();
    resize = vi.fn();
    remove = vi.fn(() => {
      mapRemoveSpy();
    });

    getSource = vi.fn((id: string) => this.sources.get(id));
    addSource = vi.fn((id: string) => {
      this.sources.set(id, { setData: vi.fn() });
    });

    getLayer = vi.fn((id: string) => (this.layers.has(id) ? { id } : undefined));
    addLayer = vi.fn((layer: { id: string }) => {
      this.layers.add(layer.id);
    });

    getBounds = vi.fn(() => ({
      getSouth: () => 35.5,
      getNorth: () => 35.8,
      getWest: () => 139.5,
      getEast: () => 139.9,
    }));

    getZoom = vi.fn(() => 11);
    getCenter = vi.fn(() => ({ lat: 24, lng: 15 }));
    setStyle = vi.fn();
    setPaintProperty = vi.fn();
    setLayoutProperty = vi.fn();
    off = vi.fn();
    stop = vi.fn();
    easeTo = vi.fn();
    getCanvas = vi.fn(() => ({ style: { cursor: '' } }));

    flyTo = vi.fn((opts: unknown) => {
      mapFlyToSpy(opts);
    });

    jumpTo = vi.fn((opts: unknown) => {
      mapJumpToSpy(opts);
    });

    fitBounds = vi.fn((bounds: unknown, opts: unknown) => {
      mapFitBoundsSpy(bounds, opts);
    });

    emit = (event: string) => {
      for (const cb of this.listeners.get(event) ?? []) {
        cb();
      }
    };

    constructor(options: unknown) {
      mapConstructorSpy(options);
      mapInstances.push(this);
    }
  }

  class MockNavigationControl {}
  class MockScaleControl {}
  class MockMarker {
    setLngLat = vi.fn(() => this);
    addTo = vi.fn(() => this);
    remove = vi.fn();
  }

  return {
    default: {
      Map: MockMap,
      NavigationControl: MockNavigationControl,
      ScaleControl: MockScaleControl,
      Marker: MockMarker,
    },
  };
});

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

function mockMatchMedia({ reducedMotion = false }: { reducedMotion?: boolean } = {}) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)' ? reducedMotion : false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  });
}

function getWrapper(container: HTMLElement): HTMLDivElement {
  const wrapper = container.querySelector<HTMLDivElement>('[data-route-transition]');
  if (!wrapper) {
    throw new Error('RouteTransition wrapper not found');
  }
  return wrapper;
}

function hasAnyRouteEnterClass(el: HTMLElement, mode?: string): boolean {
  const prefix = mode ? `rhyvia-route-enter-${mode}-` : 'rhyvia-route-enter-';
  return Array.from(el.classList).some((cls) => cls.startsWith(prefix));
}

function getActiveRouteEnterClass(el: HTMLElement): string | null {
  return Array.from(el.classList).find((cls) => cls.startsWith('rhyvia-route-enter-')) ?? null;
}

function dispatchAnimationEnd(target: Element, animationName: string) {
  const event = new Event('animationend', { bubbles: true });
  Object.defineProperty(event, 'animationName', {
    value: animationName,
    enumerable: true,
  });
  fireEvent(target, event);
}

function dispatchPageShow(persisted: boolean) {
  const event = new Event('pageshow');
  Object.defineProperty(event, 'persisted', {
    value: persisted,
    enumerable: true,
  });
  window.dispatchEvent(event);
}

describe('RouteTransition helpers', () => {
  it('normalizes empty, root, trailing-slash, and query/hash pathnames consistently', () => {
    expect(normalizePathname(undefined)).toBe('/');
    expect(normalizePathname(null)).toBe('/');
    expect(normalizePathname('')).toBe('/');
    expect(normalizePathname('/')).toBe('/');
    expect(normalizePathname('///')).toBe('/');
    expect(normalizePathname('/map/')).toBe('/map');
    expect(normalizePathname('/map?games=maimai-dx#top')).toBe('/map');
    expect(normalizePathname('/venues/round1-shibuya///')).toBe('/venues/round1-shibuya');
  });

  it('resolves exact directional, up, popstate neutral, and reduced modes', () => {
    expect(
      resolveRouteTransitionMode('/map', '/map/', { isPopState: false, reducedMotion: false })
    ).toBeNull();
    expect(
      resolveRouteTransitionMode('/map', '/songs', { isPopState: false, reducedMotion: true })
    ).toBe('reduced');
    expect(
      resolveRouteTransitionMode('/map', '/songs', { isPopState: true, reducedMotion: false })
    ).toBe('neutral');
    expect(
      resolveRouteTransitionMode('/map', '/songs', { isPopState: false, reducedMotion: false })
    ).toBe('forward');
    expect(
      resolveRouteTransitionMode('/profile', '/forum', { isPopState: false, reducedMotion: false })
    ).toBe('backward');
    expect(
      resolveRouteTransitionMode('/map', '/venues/round1-shibuya', {
        isPopState: false,
        reducedMotion: false,
      })
    ).toBe('up');
    expect(
      resolveRouteTransitionMode('/venues/round1-shibuya', '/auth/login', {
        isPopState: false,
        reducedMotion: false,
      })
    ).toBe('up');
  });

  it('uses alternating -a/-b classes with zero synchronous offsetWidth layout reflow', () => {
    expect(ROUTE_TRANSITION_TSX).not.toContain('offsetWidth');
    expect(ROUTE_ANIMATION_NAMES.has('rhyvia-route-in-forward-a')).toBe(true);
    expect(ROUTE_ANIMATION_NAMES.has('rhyvia-route-in-forward-b')).toBe(true);
    expect(ROUTE_ANIMATION_NAMES.has('rhyvia-route-in-backward-a')).toBe(true);
    expect(ROUTE_ANIMATION_NAMES.has('rhyvia-route-in-backward-b')).toBe(true);
    expect(ROUTE_ANIMATION_NAMES.has('rhyvia-route-in-up-a')).toBe(true);
    expect(ROUTE_ANIMATION_NAMES.has('rhyvia-route-in-up-b')).toBe(true);
    expect(ROUTE_ANIMATION_NAMES.has('rhyvia-route-in-neutral-a')).toBe(true);
    expect(ROUTE_ANIMATION_NAMES.has('rhyvia-route-in-neutral-b')).toBe(true);
    expect(ROUTE_ANIMATION_NAMES.has('rhyvia-route-in-reduced-a')).toBe(true);
    expect(ROUTE_ANIMATION_NAMES.has('rhyvia-route-in-reduced-b')).toBe(true);
  });
});

describe('NavigationIntentProvider & optimistic navigation feedback', () => {
  beforeEach(() => {
    mockPathname = '/songs';
    mockSearchParams = new URLSearchParams();
    routerRefreshSpy.mockClear();
    Object.defineProperty(window, 'localStorage', {
      value: createMemoryStorage(),
      configurable: true,
      writable: true,
    });
    mockMatchMedia({ reducedMotion: false });
  });

  afterEach(() => {
    vi.useRealTimers();
    cleanup();
  });

  it('sets data-nav-pending synchronously before pathname commits, reveals progress bar at 100ms, handles interrupted navigation, and clears on commit', () => {
    vi.useFakeTimers();

    let navApi!: ReturnType<typeof useNavigationIntent>;
    function Harness() {
      navApi = useNavigationIntent();
      return (
        <ThemeProvider>
          <Navbar profile={null} />
          <RouteTransition>
            <div>Page body</div>
          </RouteTransition>
        </ThemeProvider>
      );
    }

    const { container, rerender } = render(
      <NavigationIntentProvider>
        <Harness />
      </NavigationIntentProvider>
    );
    const wrapper = getWrapper(container);

    // Idle initially
    expect(wrapper.getAttribute('data-nav-pending')).toBeNull();
    expect(screen.queryByTestId('nav-progress-bar')).toBeNull();

    // External URLs and same-route URLs are ignored
    act(() => {
      navApi.beginNavigation('https://example.com/forum');
      navApi.beginNavigation('/songs?sort=level_desc#top');
    });
    expect(wrapper.getAttribute('data-nav-pending')).toBeNull();
    expect(navApi.isPending).toBe(false);

    // Clicking Link A (/forum?sort=latest) -> immediate synchronous pending feedback (<1 frame)
    act(() => {
      navApi.beginNavigation('/forum?sort=latest');
    });
    expect(navApi.pendingPathname).toBe('/forum');
    expect(navApi.isPending).toBe(true);
    expect(wrapper.getAttribute('data-nav-pending')).toBe('true');
    // Progress bar stays hidden before 100ms so warm navigations never flash
    expect(screen.queryByTestId('nav-progress-bar')).toBeNull();
    const forumLink = screen.getAllByRole('link', { name: /^forum$/i })[0];
    expect(forumLink.getAttribute('data-nav-pending-target')).toBe('true');

    // Advance 60ms, then interrupt by clicking Link B (/venues/new)
    act(() => {
      vi.advanceTimersByTime(60);
    });
    expect(screen.queryByTestId('nav-progress-bar')).toBeNull();

    act(() => {
      navApi.beginNavigation('/venues/new');
    });
    expect(navApi.pendingPathname).toBe('/venues/new');
    expect(forumLink.getAttribute('data-nav-pending-target')).toBeNull();
    const addArcadeLink = screen.getAllByRole('link', { name: /add arcade/i })[0];
    expect(addArcadeLink.getAttribute('data-nav-pending-target')).toBe('true');

    // Once 100ms threshold passes, Cobalt progress hairline appears
    act(() => {
      vi.advanceTimersByTime(NAV_PROGRESS_DELAY_MS - 60);
    });
    expect(screen.getByTestId('nav-progress-bar')).toBeTruthy();

    // When /venues/new commits, pending state and progress bar clear immediately on that render
    mockPathname = '/venues/new';
    rerender(
      <NavigationIntentProvider>
        <Harness />
      </NavigationIntentProvider>
    );
    expect(navApi.pendingPathname).toBeNull();
    expect(navApi.isPending).toBe(false);
    expect(wrapper.getAttribute('data-nav-pending')).toBeNull();
    expect(screen.queryByTestId('nav-progress-bar')).toBeNull();
  });

  it('clears stuck pending navigation after 8000ms safety timeout and resets safety timer on interruption', () => {
    vi.useFakeTimers();

    let navApi!: ReturnType<typeof useNavigationIntent>;
    function Probe() {
      navApi = useNavigationIntent();
      return null;
    }

    render(
      <NavigationIntentProvider>
        <Probe />
      </NavigationIntentProvider>
    );

    act(() => {
      navApi.beginNavigation('/forum');
    });
    expect(navApi.isPending).toBe(true);

    // Interrupt at 5000ms -> resets 8000ms safety timer
    act(() => {
      vi.advanceTimersByTime(5000);
      navApi.beginNavigation('/profile');
    });
    expect(navApi.pendingPathname).toBe('/profile');

    // At t=9000ms (4000ms after interruption), still pending because timer was reset
    act(() => {
      vi.advanceTimersByTime(4000);
    });
    expect(navApi.isPending).toBe(true);

    // At 8000ms after interruption, safety timeout clears pending state
    act(() => {
      vi.advanceTimersByTime(NAV_SAFETY_TIMEOUT_MS - 4000);
    });
    expect(navApi.isPending).toBe(false);
    expect(navApi.pendingPathname).toBeNull();
  });

  it('does not re-arm a redundant 100ms progress timer when interrupting an already-slow navigation', () => {
    vi.useFakeTimers();

    let navApi!: ReturnType<typeof useNavigationIntent>;
    function Probe() {
      navApi = useNavigationIntent();
      return null;
    }

    render(
      <NavigationIntentProvider>
        <Probe />
      </NavigationIntentProvider>
    );

    act(() => {
      navApi.beginNavigation('/forum');
    });
    expect(vi.getTimerCount()).toBe(2); // 100ms progress + 8000ms safety

    act(() => {
      vi.advanceTimersByTime(NAV_PROGRESS_DELAY_MS);
    });
    expect(navApi.showProgressBar).toBe(true);
    expect(vi.getTimerCount()).toBe(1); // only safety timer remains

    // Interrupt after progress bar is already visible -> stays visible and does not re-arm 100ms timer
    act(() => {
      navApi.beginNavigation('/profile');
    });
    expect(navApi.showProgressBar).toBe(true);
    expect(navApi.pendingPathname).toBe('/profile');
    expect(vi.getTimerCount()).toBe(1);
  });

  it('clears pending navigation immediately when searchParams change on the same pathname', () => {
    vi.useFakeTimers();
    mockPathname = '/auth/login';
    mockSearchParams = new URLSearchParams();

    let navApi!: ReturnType<typeof useNavigationIntent>;
    function Harness() {
      navApi = useNavigationIntent();
      return (
        <ThemeProvider>
          <Navbar profile={null} />
          <RouteTransition>
            <div>Login Page</div>
          </RouteTransition>
        </ThemeProvider>
      );
    }

    const { container, rerender } = render(
      <NavigationIntentProvider>
        <Harness />
      </NavigationIntentProvider>
    );
    const wrapper = getWrapper(container);

    act(() => {
      navApi.beginNavigation('/venues/new');
      vi.advanceTimersByTime(NAV_PROGRESS_DELAY_MS);
    });
    expect(navApi.isPending).toBe(true);
    expect(navApi.pendingPathname).toBe('/venues/new');
    expect(wrapper.getAttribute('data-nav-pending')).toBe('true');
    expect(screen.getByTestId('nav-progress-bar')).toBeTruthy();

    // Server redirects back to /auth/login with updated query string (same pathname)
    mockSearchParams = new URLSearchParams('next=%2Fvenues%2Fnew');
    rerender(
      <NavigationIntentProvider>
        <Harness />
      </NavigationIntentProvider>
    );

    expect(navApi.isPending).toBe(false);
    expect(navApi.pendingPathname).toBeNull();
    expect(wrapper.getAttribute('data-nav-pending')).toBeNull();
    expect(screen.queryByTestId('nav-progress-bar')).toBeNull();
  });

  it('never applies parent opacity dim on /map while pending, while still highlighting Navbar target and progress bar', () => {
    vi.useFakeTimers();
    mockPathname = '/map';

    let navApi!: ReturnType<typeof useNavigationIntent>;
    function MapHarness() {
      navApi = useNavigationIntent();
      return (
        <ThemeProvider>
          <Navbar profile={null} />
          <RouteTransition>
            <div data-testid="map-root">MapLibre surface</div>
          </RouteTransition>
        </ThemeProvider>
      );
    }

    const { container } = render(
      <NavigationIntentProvider>
        <MapHarness />
      </NavigationIntentProvider>
    );
    const wrapper = getWrapper(container);

    expect(wrapper.getAttribute('data-map-route')).toBe('true');

    act(() => {
      navApi.beginNavigation('/songs');
    });

    // Wrapper on /map must NOT receive data-nav-pending (zero parent opacity dim over WebGL)
    expect(navApi.isPending).toBe(true);
    expect(wrapper.getAttribute('data-map-route')).toBe('true');
    expect(wrapper.getAttribute('data-nav-pending')).toBeNull();

    // Navbar still gives instant optimistic highlight + delayed progress bar
    const songsLink = screen.getAllByRole('link', { name: /^songs$/i })[0];
    expect(songsLink.getAttribute('data-nav-pending-target')).toBe('true');

    act(() => {
      vi.advanceTimersByTime(NAV_PROGRESS_DELAY_MS);
    });
    expect(screen.getByTestId('nav-progress-bar')).toBeTruthy();
  });

  it('refreshes server auth on bfcache pageshow restore across all routes including /, /songs, /forum, and /mod', () => {
    const routes = ['/', '/songs', '/forum', '/mod'];
    mockPathname = routes[0];
    const { rerender } = render(
      <NavigationIntentProvider>
        <div>Route Content</div>
      </NavigationIntentProvider>
    );

    // Non-persisted pageshow should NOT refresh
    act(() => {
      dispatchPageShow(false);
    });
    expect(routerRefreshSpy).not.toHaveBeenCalled();

    routes.forEach((route, index) => {
      mockPathname = route;
      rerender(
        <NavigationIntentProvider>
          <div>{route}</div>
        </NavigationIntentProvider>
      );

      act(() => {
        dispatchPageShow(true);
      });
      expect(routerRefreshSpy).toHaveBeenCalledTimes(index + 1);
    });
  });

  it('refreshes server auth on SPA popstate Back/Forward when destination pathname commits (role revocation & logout protection)', () => {
    vi.useFakeTimers();
    mockPathname = '/songs';
    window.history.replaceState({}, '', '/songs');

    const { rerender } = render(
      <NavigationIntentProvider>
        <div>Route Content</div>
      </NavigationIntentProvider>
    );

    expect(routerRefreshSpy).not.toHaveBeenCalled();

    // Browser Back from /songs -> /mod (popstate fires before usePathname updates)
    window.history.replaceState({}, '', '/mod');
    act(() => {
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(routerRefreshSpy).not.toHaveBeenCalled();

    // Next.js commits destination pathname /mod -> must immediately revalidate via router.refresh()
    mockPathname = '/mod';
    rerender(
      <NavigationIntentProvider>
        <div>Mod Console</div>
      </NavigationIntentProvider>
    );
    expect(routerRefreshSpy).toHaveBeenCalledTimes(1);

    // Subsequent normal forward Link navigation (/mod -> /forum) must NOT fire router.refresh()
    mockPathname = '/forum';
    window.history.replaceState({}, '', '/forum');
    rerender(
      <NavigationIntentProvider>
        <div>Forum</div>
      </NavigationIntentProvider>
    );
    expect(routerRefreshSpy).toHaveBeenCalledTimes(1);

    // Pure hash-only popstate (/forum -> /forum#main-content) must NOT trigger spurious router.refresh()
    window.history.replaceState({}, '', '/forum#main-content');
    act(() => {
      window.dispatchEvent(new PopStateEvent('popstate'));
      vi.advanceTimersByTime(0);
    });
    expect(routerRefreshSpy).toHaveBeenCalledTimes(1);

    // Same-pathname query popstate (/forum -> /forum?category=general) refreshes on next tick
    window.history.replaceState({}, '', '/forum?category=general');
    act(() => {
      window.dispatchEvent(new PopStateEvent('popstate'));
      vi.advanceTimersByTime(0);
    });
    expect(routerRefreshSpy).toHaveBeenCalledTimes(2);
  });
});

describe('RouteTransition motion & navigation lifecycle', () => {
  const originalGetContext = HTMLCanvasElement.prototype.getContext;
  const originalResizeObserver = globalThis.ResizeObserver;

  beforeEach(() => {
    mockPathname = '/';
    window.history.replaceState({}, '', '/');
    routerRefreshSpy.mockClear();
    mapInstances.length = 0;
    mapConstructorSpy.mockClear();
    mapRemoveSpy.mockClear();
    mapFlyToSpy.mockClear();
    mapJumpToSpy.mockClear();
    mapFitBoundsSpy.mockClear();
    Object.defineProperty(window, 'localStorage', {
      value: createMemoryStorage(),
      configurable: true,
      writable: true,
    });
    mockMatchMedia({ reducedMotion: false });
  });

  afterEach(() => {
    vi.useRealTimers();
    cleanup();
    HTMLCanvasElement.prototype.getContext = originalGetContext;
    globalThis.ResizeObserver = originalResizeObserver;
  });

  it('renders idle on initial mount with zero transition class and zero blank-screen flash', () => {
    mockPathname = '/map';
    const { container } = render(
      <RouteTransition>
        <div data-testid="page">Map Page</div>
      </RouteTransition>
    );

    const wrapper = getWrapper(container);
    expect(wrapper.getAttribute('data-route-transition')).toBe('idle');
    expect(wrapper.getAttribute('data-map-route')).toBe('true');
    expect(hasAnyRouteEnterClass(wrapper)).toBe(false);
  });

  it('applies alternating forward, backward, and up classes across routes without remounting children and skips WebGL wrapper transform on /map', () => {
    mockPathname = '/';
    const mountSpy = vi.fn();
    function StableChild() {
      mountSpy();
      return <div data-testid="stable-child">Page</div>;
    }

    const { container, rerender } = render(
      <RouteTransition>
        <StableChild />
      </RouteTransition>
    );
    const wrapper = getWrapper(container);
    const initialChildEl = container.querySelector('[data-testid="stable-child"]');

    const transitions: Array<[string, 'forward' | 'backward' | 'up']> = [
      ['/songs', 'forward'],
      ['/forum', 'forward'],
      ['/venues/new', 'forward'],
      ['/mod', 'forward'],
      ['/profile', 'forward'],
      ['/mod', 'backward'],
      ['/songs', 'backward'],
      ['/venues/round1-shibuya', 'up'],
      ['/auth/login', 'up'],
      ['/songs', 'up'],
    ];

    let previousClass: string | null = null;
    for (const [nextPath, expectedMode] of transitions) {
      mockPathname = nextPath;
      rerender(
        <RouteTransition>
          <StableChild />
        </RouteTransition>
      );

      expect(wrapper.getAttribute('data-route-transition')).toBe(expectedMode);
      expect(hasAnyRouteEnterClass(wrapper, expectedMode)).toBe(true);
      const currentClass = getActiveRouteEnterClass(wrapper);
      expect(currentClass).not.toBe(previousClass);
      previousClass = currentClass;
    }

    // Arriving on /map avoids parent transform/opacity compositing over MapLibre WebGL
    mockPathname = '/map';
    rerender(
      <RouteTransition>
        <StableChild />
      </RouteTransition>
    );
    expect(wrapper.getAttribute('data-map-route')).toBe('true');
    expect(wrapper.getAttribute('data-route-transition')).toBe('idle');
    expect(hasAnyRouteEnterClass(wrapper)).toBe(false);

    // Same DOM node kept intact (children never remounted by key={pathname}).
    expect(container.querySelector('[data-testid="stable-child"]')).toBe(initialChildEl);
  });

  it('preserves neutral popstate mode across deferred frames and restores directional mode on subsequent in-app navigation', () => {
    vi.useFakeTimers();
    mockPathname = '/map';
    window.history.replaceState({}, '', '/map');

    const { container, rerender } = render(
      <RouteTransition>
        <div>Content</div>
      </RouteTransition>
    );
    const wrapper = getWrapper(container);

    // Browser Back/Forward updates URL and fires popstate before Next.js commits usePathname().
    window.history.replaceState({}, '', '/songs');
    act(() => {
      window.dispatchEvent(new PopStateEvent('popstate'));
    });

    // Advance past multiple animation frames and 250ms while usePathname() still returns '/map'.
    const rafCalls: number[] = [];
    act(() => {
      window.requestAnimationFrame(() => rafCalls.push(1));
      window.requestAnimationFrame(() => rafCalls.push(2));
      vi.advanceTimersByTime(250);
    });
    expect(wrapper.getAttribute('data-route-transition')).toBe('idle');

    // Now Next.js commits the deferred pathname '/songs'.
    mockPathname = '/songs';
    rerender(
      <RouteTransition>
        <div>Content</div>
      </RouteTransition>
    );

    expect(wrapper.getAttribute('data-route-transition')).toBe('neutral');
    expect(hasAnyRouteEnterClass(wrapper, 'neutral')).toBe(true);

    // Immediate subsequent in-app navigation must NOT be misclassified as neutral.
    mockPathname = '/forum';
    rerender(
      <RouteTransition>
        <div>Content</div>
      </RouteTransition>
    );

    expect(wrapper.getAttribute('data-route-transition')).toBe('forward');
    expect(hasAnyRouteEnterClass(wrapper, 'forward')).toBe(true);
    expect(hasAnyRouteEnterClass(wrapper, 'neutral')).toBe(false);
  });

  it('clears pending popstate when an in-app navigation supersedes it and alternates -a/-b classes across rapid consecutive same-direction transitions', () => {
    vi.useFakeTimers();
    mockPathname = '/map';
    window.history.replaceState({}, '', '/map');

    const { container, rerender } = render(
      <RouteTransition>
        <div>Content</div>
      </RouteTransition>
    );
    const wrapper = getWrapper(container);

    // popstate targets /songs, but before /songs commits, user clicks in-app link to /forum
    window.history.replaceState({}, '', '/songs');
    act(() => {
      window.dispatchEvent(new PopStateEvent('popstate'));
    });

    mockPathname = '/forum';
    rerender(
      <RouteTransition>
        <div>Content</div>
      </RouteTransition>
    );
    expect(wrapper.getAttribute('data-route-transition')).toBe('forward');
    expect(hasAnyRouteEnterClass(wrapper, 'forward')).toBe(true);

    // Later in-app navigation to /songs must classify as backward (pending /songs was cleared)
    mockPathname = '/songs';
    rerender(
      <RouteTransition>
        <div>Content</div>
      </RouteTransition>
    );
    expect(wrapper.getAttribute('data-route-transition')).toBe('backward');

    // Move to /map and let timers settle
    mockPathname = '/map';
    rerender(
      <RouteTransition>
        <div>Content</div>
      </RouteTransition>
    );
    expect(wrapper.getAttribute('data-route-transition')).toBe('idle');

    // t=0: /map -> /songs (forward, cycle A or B)
    mockPathname = '/songs';
    rerender(
      <RouteTransition>
        <div>Content</div>
      </RouteTransition>
    );
    expect(wrapper.getAttribute('data-route-transition')).toBe('forward');
    const firstForwardClass = getActiveRouteEnterClass(wrapper);
    expect(firstForwardClass).toMatch(/^rhyvia-route-enter-forward-[ab]$/);

    // t=150ms: /songs -> /forum (second consecutive forward alternates to the other cycle)
    act(() => {
      vi.advanceTimersByTime(150);
    });
    mockPathname = '/forum';
    rerender(
      <RouteTransition>
        <div>Content</div>
      </RouteTransition>
    );
    expect(wrapper.getAttribute('data-route-transition')).toBe('forward');
    const secondForwardClass = getActiveRouteEnterClass(wrapper);
    expect(secondForwardClass).toMatch(/^rhyvia-route-enter-forward-[ab]$/);
    expect(secondForwardClass).not.toBe(firstForwardClass);

    // t=450ms: first fallback timer (t=0+450) was canceled, so second transition is still active
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(wrapper.getAttribute('data-route-transition')).toBe('forward');

    // t=600ms: second fallback timer completes (150 + 450) and cleans up to idle
    act(() => {
      vi.advanceTimersByTime(150);
    });
    expect(wrapper.getAttribute('data-route-transition')).toBe('idle');
    expect(hasAnyRouteEnterClass(wrapper)).toBe(false);
  });

  it('clears pending popstate immediately on same-pathname query/hash popstate without triggering a transition', () => {
    mockPathname = '/map';
    window.history.replaceState({}, '', '/map');

    const { container, rerender } = render(
      <RouteTransition>
        <div>Map</div>
      </RouteTransition>
    );
    const wrapper = getWrapper(container);

    window.history.replaceState({}, '', '/map?games=maimai-dx#main-content');
    act(() => {
      window.dispatchEvent(new PopStateEvent('popstate'));
    });

    expect(wrapper.getAttribute('data-route-transition')).toBe('idle');
    expect(hasAnyRouteEnterClass(wrapper)).toBe(false);

    // Subsequent in-app navigation to /songs gets forward transition.
    mockPathname = '/songs';
    rerender(
      <RouteTransition>
        <div>Songs</div>
      </RouteTransition>
    );

    expect(wrapper.getAttribute('data-route-transition')).toBe('forward');
    expect(hasAnyRouteEnterClass(wrapper, 'forward')).toBe(true);
  });

  it('expires uncommitted popstate targets after POPSTATE_STALE_TIMEOUT_MS so later in-app navigation uses directional motion', () => {
    vi.useFakeTimers();
    mockPathname = '/map';
    window.history.replaceState({}, '', '/map');

    const { container, rerender } = render(
      <RouteTransition>
        <div>Map</div>
      </RouteTransition>
    );
    const wrapper = getWrapper(container);

    window.history.replaceState({}, '', '/forum');
    act(() => {
      window.dispatchEvent(new PopStateEvent('popstate'));
    });

    act(() => {
      vi.advanceTimersByTime(POPSTATE_STALE_TIMEOUT_MS);
    });

    mockPathname = '/forum';
    rerender(
      <RouteTransition>
        <div>Forum</div>
      </RouteTransition>
    );

    expect(wrapper.getAttribute('data-route-transition')).toBe('forward');
    expect(hasAnyRouteEnterClass(wrapper, 'forward')).toBe(true);
  });

  it('ignores nested child and unrelated animationend events and cleans up strictly on own route animationend', () => {
    mockPathname = '/map';
    const { container, rerender } = render(
      <RouteTransition>
        <div data-testid="nested-panel">Nested animated child</div>
      </RouteTransition>
    );
    const wrapper = getWrapper(container);
    const nestedChild = container.querySelector('[data-testid="nested-panel"]')!;

    mockPathname = '/songs';
    rerender(
      <RouteTransition>
        <div data-testid="nested-panel">Nested animated child</div>
      </RouteTransition>
    );

    expect(wrapper.getAttribute('data-route-transition')).toBe('forward');
    expect(wrapper.classList.contains('rhyvia-route-enter-forward-a')).toBe(true);

    // 1. Nested child firing unrelated animationName -> must stay active.
    dispatchAnimationEnd(nestedChild, 'rhyvia-panel-in');
    expect(wrapper.getAttribute('data-route-transition')).toBe('forward');
    expect(wrapper.classList.contains('rhyvia-route-enter-forward-a')).toBe(true);

    // 2. Nested child firing a matching route animationName -> target !== currentTarget -> must stay active.
    dispatchAnimationEnd(nestedChild, 'rhyvia-route-in-forward-a');
    expect(wrapper.getAttribute('data-route-transition')).toBe('forward');
    expect(wrapper.classList.contains('rhyvia-route-enter-forward-a')).toBe(true);

    // 3. Wrapper itself firing an unrelated animationName -> not in ROUTE_ANIMATION_NAMES -> must stay active.
    expect(ROUTE_ANIMATION_NAMES.has('rhyvia-panel-in')).toBe(false);
    dispatchAnimationEnd(wrapper, 'rhyvia-panel-in');
    expect(wrapper.getAttribute('data-route-transition')).toBe('forward');
    expect(wrapper.classList.contains('rhyvia-route-enter-forward-a')).toBe(true);

    // 4. Wrapper itself firing its own route animationName -> cleans up deterministically.
    dispatchAnimationEnd(wrapper, 'rhyvia-route-in-forward-a');
    expect(wrapper.getAttribute('data-route-transition')).toBe('idle');
    expect(hasAnyRouteEnterClass(wrapper)).toBe(false);
  });

  it('cleans up active route transition via 450ms safety fallback timer when animationend does not fire', () => {
    vi.useFakeTimers();
    mockPathname = '/map';
    const { container, rerender } = render(
      <RouteTransition>
        <div>Map</div>
      </RouteTransition>
    );
    const wrapper = getWrapper(container);

    mockPathname = '/songs';
    rerender(
      <RouteTransition>
        <div>Songs</div>
      </RouteTransition>
    );

    expect(wrapper.getAttribute('data-route-transition')).toBe('forward');
    act(() => {
      vi.advanceTimersByTime(TRANSITION_FALLBACK_TIMEOUT_MS - 50);
    });
    expect(wrapper.getAttribute('data-route-transition')).toBe('forward');

    act(() => {
      vi.advanceTimersByTime(50);
    });
    expect(wrapper.getAttribute('data-route-transition')).toBe('idle');
    expect(hasAnyRouteEnterClass(wrapper)).toBe(false);
  });

  it('uses reduced-motion fade class with zero directional classes when prefers-reduced-motion: reduce is active', () => {
    mockMatchMedia({ reducedMotion: true });
    mockPathname = '/map';

    const { container, rerender } = render(
      <RouteTransition>
        <div>Map</div>
      </RouteTransition>
    );
    const wrapper = getWrapper(container);

    mockPathname = '/songs';
    rerender(
      <RouteTransition>
        <div>Songs</div>
      </RouteTransition>
    );

    expect(wrapper.getAttribute('data-route-transition')).toBe('reduced');
    expect(hasAnyRouteEnterClass(wrapper, 'reduced')).toBe(true);
    expect(hasAnyRouteEnterClass(wrapper, 'forward')).toBe(false);
    expect(hasAnyRouteEnterClass(wrapper, 'backward')).toBe(false);
    expect(hasAnyRouteEnterClass(wrapper, 'up')).toBe(false);
    expect(hasAnyRouteEnterClass(wrapper, 'neutral')).toBe(false);
  });

  it('keeps real RhyviaMap MapLibre instance intact across same-route query/hash updates and cleanly recreates and flies on route leave/return without transforming WebGL canvas', async () => {
    HTMLCanvasElement.prototype.getContext = vi.fn(() => ({}) as RenderingContext) as unknown as typeof HTMLCanvasElement.prototype.getContext;
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;

    mockPathname = '/map';
    window.history.replaceState({}, '', '/map');

    const onSelectMarker = vi.fn();

    function AppShell({
      showMap,
      flyToTarget,
    }: {
      showMap: boolean;
      flyToTarget: MapFlyToTarget | null;
    }) {
      return (
        <ThemeProvider>
          <RouteTransition>
            {showMap ? (
              <RhyviaMap
                markers={[]}
                selectedMarkerId={null}
                onSelectMarker={onSelectMarker}
                userLocation={null}
                flyToTarget={flyToTarget}
              />
            ) : (
              <div>Songs Catalog</div>
            )}
          </RouteTransition>
        </ThemeProvider>
      );
    }

    const { container, rerender } = render(<AppShell showMap={true} flyToTarget={null} />);
    const wrapper = getWrapper(container);

    await waitFor(() => {
      expect(mapConstructorSpy).toHaveBeenCalledTimes(1);
    });

    act(() => {
      mapInstances[0].emit('load');
    });

    // Same-route query & hash updates and same-pathname popstate must NOT recreate MapLibre or animate.
    window.history.replaceState({}, '', '/map?games=maimai-dx');
    rerender(<AppShell showMap={true} flyToTarget={null} />);

    window.history.replaceState({}, '', '/map?games=maimai-dx&verified=1');
    rerender(<AppShell showMap={true} flyToTarget={null} />);

    window.history.replaceState({}, '', '/map?games=maimai-dx#main-content');
    act(() => {
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    rerender(<AppShell showMap={true} flyToTarget={null} />);

    expect(mapConstructorSpy).toHaveBeenCalledTimes(1);
    expect(mapRemoveSpy).toHaveBeenCalledTimes(0);
    expect(wrapper.getAttribute('data-route-transition')).toBe('idle');

    // Leave /map -> /songs (unmounts RhyviaMap).
    mockPathname = '/songs';
    rerender(<AppShell showMap={false} flyToTarget={null} />);

    expect(mapRemoveSpy).toHaveBeenCalledTimes(1);
    expect(wrapper.getAttribute('data-route-transition')).toBe('forward');
    expect(hasAnyRouteEnterClass(wrapper, 'forward')).toBe(true);

    // Return /songs -> /map (remounts RhyviaMap with zero parent transform/opacity compositing).
    const postReturnTarget: MapFlyToTarget = {
      lat: 35.6595,
      lng: 139.7004,
      zoom: 15,
      nonce: 1,
    };

    mockPathname = '/map';
    rerender(<AppShell showMap={true} flyToTarget={postReturnTarget} />);

    expect(wrapper.getAttribute('data-map-route')).toBe('true');
    expect(wrapper.getAttribute('data-route-transition')).toBe('idle');
    expect(hasAnyRouteEnterClass(wrapper)).toBe(false);

    await waitFor(() => {
      expect(mapConstructorSpy).toHaveBeenCalledTimes(2);
    });

    act(() => {
      mapInstances[1].emit('load');
    });

    await waitFor(() => {
      expect(mapFlyToSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          center: [139.7004, 35.6595],
          zoom: 15,
        })
      );
    });
  });
});
