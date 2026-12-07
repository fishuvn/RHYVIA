// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import {
  normalizePathname,
  POPSTATE_STALE_TIMEOUT_MS,
  resolveRouteTransitionMode,
  ROUTE_ANIMATION_NAMES,
  RouteTransition,
} from '@/components/layout/RouteTransition';
import { RhyviaMap, type MapFlyToTarget } from '@/components/map/RhyviaMap';
import { ThemeProvider } from '@/components/theme/ThemeProvider';

let mockPathname = '/';

vi.mock('next/navigation', () => ({
  usePathname: () => mockPathname,
}));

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

function dispatchAnimationEnd(target: Element, animationName: string) {
  const event = new Event('animationend', { bubbles: true });
  Object.defineProperty(event, 'animationName', {
    value: animationName,
    enumerable: true,
  });
  fireEvent(target, event);
}

describe('RouteTransition helpers', () => {
  it('normalizes empty, root, and trailing-slash pathnames consistently', () => {
    expect(normalizePathname(undefined)).toBe('/');
    expect(normalizePathname(null)).toBe('/');
    expect(normalizePathname('')).toBe('/');
    expect(normalizePathname('/')).toBe('/');
    expect(normalizePathname('///')).toBe('/');
    expect(normalizePathname('/map/')).toBe('/map');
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
});

describe('RouteTransition motion & navigation lifecycle', () => {
  const originalGetContext = HTMLCanvasElement.prototype.getContext;
  const originalResizeObserver = globalThis.ResizeObserver;

  beforeEach(() => {
    mockPathname = '/';
    window.history.replaceState({}, '', '/');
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
    expect(wrapper.className).toBe('');
  });

  it('applies exact forward, backward, and up classes across all primary and secondary routes without remounting children', () => {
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
      ['/map', 'forward'],
      ['/songs', 'forward'],
      ['/forum', 'forward'],
      ['/venues/new', 'forward'],
      ['/mod', 'forward'],
      ['/profile', 'forward'],
      ['/mod', 'backward'],
      ['/map', 'backward'],
      ['/venues/round1-shibuya', 'up'],
      ['/auth/login', 'up'],
      ['/songs', 'up'],
    ];

    for (const [nextPath, expectedMode] of transitions) {
      mockPathname = nextPath;
      rerender(
        <RouteTransition>
          <StableChild />
        </RouteTransition>
      );

      expect(wrapper.getAttribute('data-route-transition')).toBe(expectedMode);
      expect(wrapper.classList.contains(`rhyvia-route-enter-${expectedMode}`)).toBe(true);
    }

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
    expect(wrapper.classList.contains('rhyvia-route-enter-neutral')).toBe(true);

    // Immediate subsequent in-app navigation must NOT be misclassified as neutral.
    mockPathname = '/forum';
    rerender(
      <RouteTransition>
        <div>Content</div>
      </RouteTransition>
    );

    expect(wrapper.getAttribute('data-route-transition')).toBe('forward');
    expect(wrapper.classList.contains('rhyvia-route-enter-forward')).toBe(true);
    expect(wrapper.classList.contains('rhyvia-route-enter-neutral')).toBe(false);
  });

  it('clears pending popstate when an in-app navigation supersedes it and restarts rapid consecutive same-direction transitions cleanly', () => {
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
    expect(wrapper.classList.contains('rhyvia-route-enter-forward')).toBe(true);

    // Later in-app navigation to /songs must classify as backward (pending /songs was cleared)
    mockPathname = '/songs';
    rerender(
      <RouteTransition>
        <div>Content</div>
      </RouteTransition>
    );
    expect(wrapper.getAttribute('data-route-transition')).toBe('backward');

    // Rapid consecutive same-direction transitions cancel prior fallback timer cleanly
    mockPathname = '/map';
    rerender(
      <RouteTransition>
        <div>Content</div>
      </RouteTransition>
    );
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(wrapper.getAttribute('data-route-transition')).toBe('idle');

    // t=0: /map -> /songs (forward)
    mockPathname = '/songs';
    rerender(
      <RouteTransition>
        <div>Content</div>
      </RouteTransition>
    );
    expect(wrapper.getAttribute('data-route-transition')).toBe('forward');

    // t=100ms: /songs -> /forum (second consecutive forward)
    act(() => {
      vi.advanceTimersByTime(100);
    });
    mockPathname = '/forum';
    rerender(
      <RouteTransition>
        <div>Content</div>
      </RouteTransition>
    );
    expect(wrapper.getAttribute('data-route-transition')).toBe('forward');

    // t=260ms: first timer (t=0+260) was canceled, so second transition is still active
    act(() => {
      vi.advanceTimersByTime(160);
    });
    expect(wrapper.getAttribute('data-route-transition')).toBe('forward');

    // t=360ms: second fallback timer completes and cleans up to idle
    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(wrapper.getAttribute('data-route-transition')).toBe('idle');
    expect(wrapper.className).toBe('');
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
    expect(wrapper.className).toBe('');

    // Subsequent in-app navigation to /songs gets forward transition.
    mockPathname = '/songs';
    rerender(
      <RouteTransition>
        <div>Songs</div>
      </RouteTransition>
    );

    expect(wrapper.getAttribute('data-route-transition')).toBe('forward');
    expect(wrapper.classList.contains('rhyvia-route-enter-forward')).toBe(true);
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
    expect(wrapper.classList.contains('rhyvia-route-enter-forward')).toBe(true);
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
    expect(wrapper.classList.contains('rhyvia-route-enter-forward')).toBe(true);

    // 1. Nested child firing unrelated animationName -> must stay active.
    dispatchAnimationEnd(nestedChild, 'rhyvia-panel-in');
    expect(wrapper.getAttribute('data-route-transition')).toBe('forward');
    expect(wrapper.classList.contains('rhyvia-route-enter-forward')).toBe(true);

    // 2. Nested child firing a matching route animationName -> target !== currentTarget -> must stay active.
    dispatchAnimationEnd(nestedChild, 'rhyvia-route-in-forward');
    expect(wrapper.getAttribute('data-route-transition')).toBe('forward');
    expect(wrapper.classList.contains('rhyvia-route-enter-forward')).toBe(true);

    // 3. Wrapper itself firing an unrelated animationName -> not in ROUTE_ANIMATION_NAMES -> must stay active.
    expect(ROUTE_ANIMATION_NAMES.has('rhyvia-panel-in')).toBe(false);
    dispatchAnimationEnd(wrapper, 'rhyvia-panel-in');
    expect(wrapper.getAttribute('data-route-transition')).toBe('forward');
    expect(wrapper.classList.contains('rhyvia-route-enter-forward')).toBe(true);

    // 4. Wrapper itself firing its own route animationName -> cleans up deterministically.
    dispatchAnimationEnd(wrapper, 'rhyvia-route-in-forward');
    expect(wrapper.getAttribute('data-route-transition')).toBe('idle');
    expect(wrapper.classList.contains('rhyvia-route-enter-forward')).toBe(false);
  });

  it('cleans up active route transition via 260ms safety fallback timer when animationend does not fire', () => {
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
      vi.advanceTimersByTime(260);
    });
    expect(wrapper.getAttribute('data-route-transition')).toBe('idle');
    expect(wrapper.classList.contains('rhyvia-route-enter-forward')).toBe(false);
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
    expect(wrapper.classList.contains('rhyvia-route-enter-reduced')).toBe(true);
    expect(wrapper.classList.contains('rhyvia-route-enter-forward')).toBe(false);
    expect(wrapper.classList.contains('rhyvia-route-enter-backward')).toBe(false);
    expect(wrapper.classList.contains('rhyvia-route-enter-up')).toBe(false);
    expect(wrapper.classList.contains('rhyvia-route-enter-neutral')).toBe(false);
  });

  it('keeps real RhyviaMap MapLibre instance intact across same-route query/hash updates and cleanly recreates and flies on route leave/return', async () => {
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
    expect(wrapper.classList.contains('rhyvia-route-enter-forward')).toBe(true);

    // Return /songs -> /map (remounts RhyviaMap with a post-navigation camera target).
    const postReturnTarget: MapFlyToTarget = {
      lat: 35.6595,
      lng: 139.7004,
      zoom: 15,
      nonce: 1,
    };

    mockPathname = '/map';
    rerender(<AppShell showMap={true} flyToTarget={postReturnTarget} />);

    expect(wrapper.getAttribute('data-route-transition')).toBe('backward');
    expect(wrapper.classList.contains('rhyvia-route-enter-backward')).toBe(true);

    await waitFor(() => {
      expect(mapConstructorSpy).toHaveBeenCalledTimes(2);
    });

    // Finish route animation, then fire MapLibre 'load' so post-navigation flyTo executes cleanly.
    dispatchAnimationEnd(wrapper, 'rhyvia-route-in-backward');
    expect(wrapper.getAttribute('data-route-transition')).toBe('idle');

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
