// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import {
  DEFAULT_VENUE_MIN_ZOOM,
  RhyviaMap,
  computeCameraFlightOptions,
  computeFitBoundsOptions,
  easeOutCamera,
  prefersReducedMotion,
  resolveTargetZoom,
  type MapFlyToTarget,
} from '@/components/map/RhyviaMap';
import type { ClusterMarker } from '@/lib/venues/cluster-engine';

type MapListener = (event?: unknown) => void;

interface MockMapInstance {
  currentZoom: number;
  currentCenter: { lat: number; lng: number };
  layers: Set<string>;
  sources: Map<string, { setData: ReturnType<typeof vi.fn> }>;
  listeners: Map<string, MapListener[]>;
  layerListeners: Map<string, MapListener[]>;
  addControl: ReturnType<typeof vi.fn>;
  on: ReturnType<typeof vi.fn>;
  getSource: ReturnType<typeof vi.fn>;
  addSource: ReturnType<typeof vi.fn>;
  getLayer: ReturnType<typeof vi.fn>;
  addLayer: ReturnType<typeof vi.fn>;
  getZoom: ReturnType<typeof vi.fn>;
  getCenter: ReturnType<typeof vi.fn>;
  getBounds: ReturnType<typeof vi.fn>;
  getCanvas: ReturnType<typeof vi.fn>;
  queryRenderedFeatures: ReturnType<typeof vi.fn>;
  flyTo: ReturnType<typeof vi.fn>;
  jumpTo: ReturnType<typeof vi.fn>;
  fitBounds: ReturnType<typeof vi.fn>;
  isEasing: ReturnType<typeof vi.fn>;
  resize: ReturnType<typeof vi.fn>;
  setStyle: ReturnType<typeof vi.fn>;
  remove: ReturnType<typeof vi.fn>;
  emit: (event: string, payload?: unknown) => void;
}

let activeMockMap: MockMapInstance | null = null;
let latestMapConstructorOptions: Record<string, unknown> | null = null;

function createMockMapInstance(): MockMapInstance {
  const layers = new Set<string>();
  const sources = new Map<string, { setData: ReturnType<typeof vi.fn> }>();
  const listeners = new Map<string, MapListener[]>();
  const layerListeners = new Map<string, MapListener[]>();
  const canvas = { style: { cursor: '' } };

  const instance: MockMapInstance = {
    currentZoom: 2.1,
    currentCenter: { lat: 24, lng: 15 },
    layers,
    sources,
    listeners,
    layerListeners,
    addControl: vi.fn(),
    on: vi.fn((event: string, layerOrCb: string | MapListener, maybeCb?: MapListener) => {
      if (typeof layerOrCb === 'function') {
        const list = listeners.get(event) ?? [];
        list.push(layerOrCb);
        listeners.set(event, list);
      } else if (typeof maybeCb === 'function') {
        const key = `${event}:${layerOrCb}`;
        const list = layerListeners.get(key) ?? [];
        list.push(maybeCb);
        layerListeners.set(key, list);
      }
      return instance;
    }),
    getSource: vi.fn((id: string) => sources.get(id)),
    addSource: vi.fn((id: string) => {
      sources.set(id, { setData: vi.fn() });
    }),
    getLayer: vi.fn((id: string) => (layers.has(id) ? { id } : undefined)),
    addLayer: vi.fn((layer: { id: string }) => {
      layers.add(layer.id);
    }),
    getZoom: vi.fn(() => instance.currentZoom),
    getCenter: vi.fn(() => instance.currentCenter),
    getBounds: vi.fn(() => ({
      getSouth: () => -60,
      getNorth: () => 60,
      getWest: () => -120,
      getEast: () => 120,
    })),
    getCanvas: vi.fn(() => canvas),
    queryRenderedFeatures: vi.fn(() => []),
    flyTo: vi.fn(),
    jumpTo: vi.fn(),
    fitBounds: vi.fn(),
    isEasing: vi.fn(() => false),
    resize: vi.fn(),
    setStyle: vi.fn(),
    remove: vi.fn(),
    emit: (event: string, payload?: unknown) => {
      const list = listeners.get(event) ?? [];
      for (const cb of list) {
        cb(payload);
      }
    },
  };

  return instance;
}

vi.mock('maplibre-gl', () => {
  class MockMap {
    constructor(options: Record<string, unknown>) {
      latestMapConstructorOptions = options;
      activeMockMap = createMockMapInstance();
      if (Array.isArray(options.center) && options.center.length === 2) {
        activeMockMap.currentCenter = {
          lng: Number(options.center[0]),
          lat: Number(options.center[1]),
        };
      }
      if (typeof options.zoom === 'number') {
        activeMockMap.currentZoom = options.zoom;
      }
      return activeMockMap as unknown as MockMap;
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

function mockReducedMotion(matches: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)' ? matches : false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  });
}

const SAMPLE_VENUE_MARKER: ClusterMarker = {
  kind: 'venue',
  id: 'venue:v-1',
  venueId: 'v-1',
  slug: 'round1-shibuya',
  name: 'Round1 Shibuya',
  lat: 35.6619,
  lng: 139.6987,
  cabinetCount: 12,
  workingCount: 12,
  inventoryStatus: 'confirmed',
  badgeLabel: '12',
  isVerified: true,
  openReportsCount: 0,
};

describe('RhyviaMap camera helpers', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('computes cubic ease-out camera curve with clamping', () => {
    expect(easeOutCamera(-0.5)).toBe(0);
    expect(easeOutCamera(0)).toBe(0);
    expect(easeOutCamera(0.5)).toBeCloseTo(0.875, 6);
    expect(easeOutCamera(1)).toBe(1);
    expect(easeOutCamera(1.5)).toBe(1);
    expect(easeOutCamera(0.25)).toBeLessThan(easeOutCamera(0.5));
    expect(easeOutCamera(0.5)).toBeLessThan(easeOutCamera(0.75));
  });

  it('resolves target zoom preserving deeper zoom and applying minZoom floor', () => {
    expect(DEFAULT_VENUE_MIN_ZOOM).toBe(14.5);
    expect(resolveTargetZoom(2.1, { minZoom: 14.5 })).toBe(14.5);
    expect(resolveTargetZoom(16.5, { minZoom: 14.5 })).toBe(16.5);
    expect(resolveTargetZoom(14.5, { minZoom: 15 })).toBe(15);
    expect(resolveTargetZoom(16.5, { minZoom: 15 })).toBe(16.5);
    expect(resolveTargetZoom(16.5, { zoom: 12 })).toBe(12);
    expect(resolveTargetZoom(8, {})).toBe(DEFAULT_VENUE_MIN_ZOOM);
  });

  it('scales camera flight duration adaptively within [700, 1350]ms without essential: true', () => {
    const shortLocal = computeCameraFlightOptions({
      fromCenter: { lat: 35.6619, lng: 139.6987 },
      fromZoom: 14.5,
      toCenter: { lat: 35.6594, lng: 139.7016 },
      toZoom: 15,
    });
    const cityRegional = computeCameraFlightOptions({
      fromCenter: { lat: 35.6619, lng: 139.6987 },
      fromZoom: 9.5,
      toCenter: { lat: 34.6937, lng: 135.5023 },
      toZoom: 14.5,
    });
    const worldToVenue = computeCameraFlightOptions({
      fromCenter: { lat: 24, lng: 15 },
      fromZoom: 2.1,
      toCenter: { lat: 35.6619, lng: 139.6987 },
      toZoom: 14.5,
    });

    expect(shortLocal.duration).toBeGreaterThanOrEqual(700);
    expect(shortLocal.duration).toBeLessThanOrEqual(850);
    expect(cityRegional.duration).toBeGreaterThan(shortLocal.duration);
    expect(cityRegional.duration).toBeLessThanOrEqual(1350);
    expect(worldToVenue.duration).toBeGreaterThan(cityRegional.duration);
    expect(worldToVenue.duration).toBeLessThanOrEqual(1350);

    for (const opts of [shortLocal, cityRegional, worldToVenue]) {
      expect(opts.curve).toBe(1.35);
      expect(opts.easing).toBe(easeOutCamera);
      expect('essential' in opts).toBe(false);
    }
  });

  it('builds fitBounds options respecting reduced motion and never setting essential: true', () => {
    const reduced = computeFitBoundsOptions({
      fromZoom: 8,
      targetMaxZoom: 15,
      reducedMotion: true,
    });
    expect(reduced).toEqual({
      padding: 72,
      maxZoom: 15,
      animate: false,
    });
    expect('essential' in reduced).toBe(false);

    const animated = computeFitBoundsOptions({
      fromZoom: 8,
      targetMaxZoom: 13,
      reducedMotion: false,
    });
    expect(animated.padding).toBe(72);
    expect(animated.maxZoom).toBe(14);
    expect('duration' in animated && animated.duration).toBeGreaterThanOrEqual(650);
    expect('duration' in animated && animated.duration).toBeLessThanOrEqual(1100);
    expect('easing' in animated && animated.easing).toBe(easeOutCamera);
    expect('essential' in animated).toBe(false);
  });

  it('detects prefers-reduced-motion safely', () => {
    mockReducedMotion(true);
    expect(prefersReducedMotion()).toBe(true);
    mockReducedMotion(false);
    expect(prefersReducedMotion()).toBe(false);
  });
});

describe('RhyviaMap live camera transitions and click deduplication', () => {
  const originalGetContext = HTMLCanvasElement.prototype.getContext;

  beforeEach(() => {
    activeMockMap = null;
    latestMapConstructorOptions = null;
    mockReducedMotion(false);
    HTMLCanvasElement.prototype.getContext = vi.fn(() => ({} as WebGLRenderingContext)) as unknown as typeof HTMLCanvasElement.prototype.getContext;
  });

  afterEach(() => {
    cleanup();
    HTMLCanvasElement.prototype.getContext = originalGetContext;
    vi.restoreAllMocks();
  });

  it('reads live map.getZoom() at execution time, never zooms out from deep zoom, and omits essential: true', async () => {
    const onSelectMarker = vi.fn();

    const { rerender } = render(
      <RhyviaMap
        markers={[SAMPLE_VENUE_MARKER]}
        selectedMarkerId={null}
        onSelectMarker={onSelectMarker}
        userLocation={null}
        flyToTarget={null}
      />
    );

    await waitFor(() => expect(activeMockMap).not.toBeNull());
    act(() => {
      activeMockMap!.emit('load');
    });

    // World zoom (2.1) + minZoom 14.5 -> flies smoothly to 14.5
    activeMockMap!.currentZoom = 2.1;
    activeMockMap!.currentCenter = { lat: 24, lng: 15 };
    const worldTarget: MapFlyToTarget = {
      lat: 35.6619,
      lng: 139.6987,
      minZoom: 14.5,
      nonce: 1,
    };

    rerender(
      <RhyviaMap
        markers={[SAMPLE_VENUE_MARKER]}
        selectedMarkerId="venue:v-1"
        onSelectMarker={onSelectMarker}
        userLocation={null}
        flyToTarget={worldTarget}
      />
    );

    expect(activeMockMap!.flyTo).toHaveBeenCalledTimes(1);
    const firstCall = activeMockMap!.flyTo.mock.calls[0][0] as Record<string, unknown>;
    expect(firstCall.center).toEqual([139.6987, 35.6619]);
    expect(firstCall.zoom).toBe(14.5);
    expect(firstCall.curve).toBe(1.35);
    expect(firstCall.easing).toBe(easeOutCamera);
    expect(firstCall.duration).toBeGreaterThanOrEqual(700);
    expect(firstCall.duration).toBeLessThanOrEqual(1350);
    expect('essential' in firstCall).toBe(false);

    // Deep zoom (16.5) + minZoom 14.5 -> stays at 16.5 (never zooms out)
    activeMockMap!.currentZoom = 16.5;
    activeMockMap!.currentCenter = { lat: 35.6619, lng: 139.6987 };
    const closeTarget: MapFlyToTarget = {
      lat: 35.6594,
      lng: 139.7016,
      minZoom: 14.5,
      nonce: 2,
    };

    rerender(
      <RhyviaMap
        markers={[SAMPLE_VENUE_MARKER]}
        selectedMarkerId="venue:v-1"
        onSelectMarker={onSelectMarker}
        userLocation={null}
        flyToTarget={closeTarget}
      />
    );

    expect(activeMockMap!.flyTo).toHaveBeenCalledTimes(2);
    const secondCall = activeMockMap!.flyTo.mock.calls[1][0] as Record<string, unknown>;
    expect(secondCall.center).toEqual([139.7016, 35.6594]);
    expect(secondCall.zoom).toBe(16.5);
    expect('essential' in secondCall).toBe(false);
  });

  it('uses jumpTo for point targets and animate: false for bounds under prefers-reduced-motion: reduce', async () => {
    mockReducedMotion(true);
    const onSelectMarker = vi.fn();

    const { rerender } = render(
      <RhyviaMap
        markers={[SAMPLE_VENUE_MARKER]}
        selectedMarkerId={null}
        onSelectMarker={onSelectMarker}
        userLocation={null}
        flyToTarget={null}
      />
    );

    await waitFor(() => expect(activeMockMap).not.toBeNull());
    act(() => {
      activeMockMap!.emit('load');
    });

    activeMockMap!.currentZoom = 2.1;
    rerender(
      <RhyviaMap
        markers={[SAMPLE_VENUE_MARKER]}
        selectedMarkerId="venue:v-1"
        onSelectMarker={onSelectMarker}
        userLocation={null}
        flyToTarget={{
          lat: 35.6619,
          lng: 139.6987,
          minZoom: 14.5,
          nonce: 10,
        }}
      />
    );

    expect(activeMockMap!.flyTo).not.toHaveBeenCalled();
    expect(activeMockMap!.jumpTo).toHaveBeenCalledTimes(1);
    const jumpArg = activeMockMap!.jumpTo.mock.calls[0][0] as Record<string, unknown>;
    expect(jumpArg).toEqual({
      center: [139.6987, 35.6619],
      zoom: 14.5,
    });
    expect('essential' in jumpArg).toBe(false);

    rerender(
      <RhyviaMap
        markers={[SAMPLE_VENUE_MARKER]}
        selectedMarkerId={null}
        onSelectMarker={onSelectMarker}
        userLocation={null}
        flyToTarget={{
          lat: 35.68,
          lng: 139.73,
          zoom: 15,
          bounds: {
            minLat: 35.65,
            minLng: 139.69,
            maxLat: 35.71,
            maxLng: 139.78,
          },
          nonce: 11,
        }}
      />
    );

    expect(activeMockMap!.fitBounds).toHaveBeenCalledTimes(1);
    const [boundsArg, optionsArg] = activeMockMap!.fitBounds.mock.calls[0] as [
      unknown,
      Record<string, unknown>,
    ];
    expect(boundsArg).toEqual([
      [139.69, 35.65],
      [139.78, 35.71],
    ]);
    expect(optionsArg).toEqual({
      padding: 72,
      maxZoom: 15,
      animate: false,
    });
    expect('essential' in optionsArg).toBe(false);
  });

  it('deduplicates overlapping marker layer clicks so onSelectMarker fires exactly once per canvas click', async () => {
    const onSelectMarker = vi.fn();

    render(
      <RhyviaMap
        markers={[SAMPLE_VENUE_MARKER]}
        selectedMarkerId={null}
        onSelectMarker={onSelectMarker}
        userLocation={null}
        flyToTarget={null}
      />
    );

    await waitFor(() => expect(activeMockMap).not.toBeNull());
    act(() => {
      activeMockMap!.emit('load');
    });

    activeMockMap!.queryRenderedFeatures.mockReturnValue([
      {
        layer: { id: 'rhyvia-venue-label' },
        properties: { id: SAMPLE_VENUE_MARKER.id },
      },
      {
        layer: { id: 'rhyvia-venue-circle' },
        properties: { id: SAMPLE_VENUE_MARKER.id },
      },
    ]);

    act(() => {
      activeMockMap!.emit('click', { point: { x: 120, y: 240 } });
    });

    expect(activeMockMap!.queryRenderedFeatures).toHaveBeenCalledWith(
      { x: 120, y: 240 },
      {
        layers: [
          'rhyvia-venue-label',
          'rhyvia-venue-circle',
          'rhyvia-cluster-label',
          'rhyvia-cluster-circle',
        ],
      }
    );
    expect(onSelectMarker).toHaveBeenCalledTimes(1);
    expect(onSelectMarker).toHaveBeenCalledWith(SAMPLE_VENUE_MARKER);

    // Overlapping cluster + venue features at same pixel: venue takes priority over cluster
    onSelectMarker.mockClear();
    activeMockMap!.queryRenderedFeatures.mockReturnValue([
      {
        layer: { id: 'rhyvia-cluster-circle' },
        properties: { id: 'cluster:c-1', kind: 'cluster' },
      },
      {
        layer: { id: 'rhyvia-venue-circle' },
        properties: { id: SAMPLE_VENUE_MARKER.id, kind: 'venue' },
      },
    ]);
    act(() => {
      activeMockMap!.emit('click', { point: { x: 120, y: 240 } });
    });
    expect(onSelectMarker).toHaveBeenCalledTimes(1);
    expect(onSelectMarker).toHaveBeenCalledWith(SAMPLE_VENUE_MARKER);

    // Clicking empty map canvas does not invoke onSelectMarker
    onSelectMarker.mockClear();
    activeMockMap!.queryRenderedFeatures.mockReturnValue([]);
    act(() => {
      activeMockMap!.emit('click', { point: { x: 10, y: 10 } });
    });
    expect(onSelectMarker).not.toHaveBeenCalled();
  });

  it('classifies interrupted consecutive programmatic flights and post-noop manual pans accurately via MapLibre eventData', async () => {
    vi.useFakeTimers();
    try {
      const onViewportChange = vi.fn();

      const { rerender } = render(
        <RhyviaMap
          markers={[SAMPLE_VENUE_MARKER]}
          selectedMarkerId={null}
          onSelectMarker={vi.fn()}
          onViewportChange={onViewportChange}
          userLocation={null}
          flyToTarget={null}
        />
      );

      await vi.waitFor(() => expect(activeMockMap).not.toBeNull());
      act(() => {
        activeMockMap!.emit('load');
      });
      onViewportChange.mockClear();

      // Flight A starts (programmatic)
      let easingActive = false;
      activeMockMap!.isEasing.mockImplementation(() => easingActive);
      activeMockMap!.flyTo.mockImplementation(
        (_opts: unknown, eventData?: { rhyviaProgrammatic?: boolean }) => {
          if (easingActive) {
            // Simulate MapLibre stop() firing synchronous moveend for Flight A before Flight B starts
            activeMockMap!.emit('moveend', { rhyviaProgrammatic: true });
          }
          easingActive = true;
          activeMockMap!.emit('movestart', eventData);
        }
      );

      rerender(
        <RhyviaMap
          markers={[SAMPLE_VENUE_MARKER]}
          selectedMarkerId="venue:v-1"
          onSelectMarker={vi.fn()}
          onViewportChange={onViewportChange}
          userLocation={null}
          flyToTarget={{ lat: 35.6619, lng: 139.6987, minZoom: 14.5, nonce: 101 }}
        />
      );

      // Interrupt Flight A with Flight B before Flight A finishes
      rerender(
        <RhyviaMap
          markers={[SAMPLE_VENUE_MARKER]}
          selectedMarkerId="venue:v-1"
          onSelectMarker={vi.fn()}
          onViewportChange={onViewportChange}
          userLocation={null}
          flyToTarget={{ lat: 35.6997, lng: 139.7709, minZoom: 14.5, nonce: 102 }}
        />
      );

      // Mid-flight debounce must NOT emit bounds while Flight B is still easing
      act(() => {
        vi.advanceTimersByTime(250);
      });
      expect(onViewportChange).not.toHaveBeenCalled();

      // Flight B finishes and forwards MapLibre eventData
      const secondEventData = activeMockMap!.flyTo.mock.calls[1][1] as {
        rhyviaProgrammatic?: boolean;
      };
      expect(secondEventData).toEqual({ rhyviaProgrammatic: true });
      easingActive = false;
      act(() => {
        activeMockMap!.emit('moveend', secondEventData);
        vi.advanceTimersByTime(250);
      });
      expect(onViewportChange).toHaveBeenCalledTimes(1);
      expect(onViewportChange.mock.calls[0][0]).toMatchObject({ userInitiated: false });

      // No-op fitBounds (MapLibre returns without firing moveend) must NOT poison next manual pan
      onViewportChange.mockClear();
      activeMockMap!.fitBounds.mockImplementation(() => undefined);
      rerender(
        <RhyviaMap
          markers={[SAMPLE_VENUE_MARKER]}
          selectedMarkerId={null}
          onSelectMarker={vi.fn()}
          onViewportChange={onViewportChange}
          userLocation={null}
          flyToTarget={{
            lat: 35.68,
            lng: 139.73,
            zoom: 15,
            bounds: { minLat: 35.65, minLng: 139.69, maxLat: 35.71, maxLng: 139.78 },
            nonce: 103,
          }}
        />
      );

      // User manually pans afterward -> moveend has no rhyviaProgrammatic eventData -> userInitiated: true
      act(() => {
        activeMockMap!.emit('movestart');
        activeMockMap!.emit('moveend', {});
        vi.advanceTimersByTime(250);
      });
      expect(onViewportChange).toHaveBeenCalledTimes(1);
      expect(onViewportChange.mock.calls[0][0]).toMatchObject({ userInitiated: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it('passes resolveInitialCamera and initialCenter/initialZoom directly into new maplibregl.Map without world-zoom flash and emits wrapped center', async () => {
    vi.useFakeTimers();
    try {
      const onViewportChange = vi.fn();
      const resolveInitialCamera = vi.fn(() => ({
        center: [139.6987, 35.6619] as [number, number],
        zoom: 13.5,
      }));

      const { unmount } = render(
        <RhyviaMap
          markers={[SAMPLE_VENUE_MARKER]}
          selectedMarkerId={null}
          onSelectMarker={vi.fn()}
          onViewportChange={onViewportChange}
          userLocation={null}
          flyToTarget={null}
          initialCenter={[2.3522, 48.8566]}
          initialZoom={11}
          resolveInitialCamera={resolveInitialCamera}
        />
      );

      await vi.waitFor(() => expect(activeMockMap).not.toBeNull());
      expect(resolveInitialCamera).toHaveBeenCalledTimes(1);
      expect(latestMapConstructorOptions).toMatchObject({
        center: [139.6987, 35.6619],
        zoom: 13.5,
      });

      // Emit initial load with unwrapped longitude (e.g., 500 -> 140) -> snapshot includes wrapped center
      activeMockMap!.currentCenter = { lat: 35.6619, lng: 499.6987 };
      activeMockMap!.currentZoom = 13.5;
      act(() => {
        activeMockMap!.emit('load');
      });

      expect(onViewportChange).toHaveBeenCalledTimes(1);
      const loadSnapshot = onViewportChange.mock.calls[0][0] as {
        center?: { lat: number; lng: number };
        zoom: number;
        userInitiated: boolean;
      };
      expect(loadSnapshot.zoom).toBe(13.5);
      expect(loadSnapshot.userInitiated).toBe(false);
      expect(loadSnapshot.center?.lat).toBeCloseTo(35.6619, 4);
      expect(loadSnapshot.center?.lng).toBeCloseTo(139.6987, 4);

      // Subsequent moveend also emits wrapped center
      onViewportChange.mockClear();
      activeMockMap!.currentCenter = { lat: 34.6937, lng: -224.4977 };
      activeMockMap!.currentZoom = 12;
      act(() => {
        activeMockMap!.emit('moveend', {});
        vi.advanceTimersByTime(250);
      });
      expect(onViewportChange).toHaveBeenCalledTimes(1);
      const moveSnapshot = onViewportChange.mock.calls[0][0] as {
        center?: { lat: number; lng: number };
        zoom: number;
        userInitiated: boolean;
      };
      expect(moveSnapshot.zoom).toBe(12);
      expect(moveSnapshot.userInitiated).toBe(true);
      expect(moveSnapshot.center?.lat).toBeCloseTo(34.6937, 4);
      expect(moveSnapshot.center?.lng).toBeCloseTo(135.5023, 4);

      unmount();

      // Fallback to initialCenter/initialZoom when resolveInitialCamera returns null
      activeMockMap = null;
      latestMapConstructorOptions = null;
      render(
        <RhyviaMap
          markers={[SAMPLE_VENUE_MARKER]}
          selectedMarkerId={null}
          onSelectMarker={vi.fn()}
          userLocation={null}
          flyToTarget={null}
          initialCenter={[2.3522, 48.8566]}
          initialZoom={11}
          resolveInitialCamera={() => null}
        />
      );

      await vi.waitFor(() => expect(activeMockMap).not.toBeNull());
      expect(latestMapConstructorOptions).toMatchObject({
        center: [2.3522, 48.8566],
        zoom: 11,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('emits normalized mapInstance bounds, zoom, and center on the 2000ms fallback timer instead of FALLBACK_WORLD_BOUNDS', async () => {
    vi.useFakeTimers();
    try {
      const onViewportChange = vi.fn();

      render(
        <RhyviaMap
          markers={[SAMPLE_VENUE_MARKER]}
          selectedMarkerId={null}
          onSelectMarker={vi.fn()}
          onViewportChange={onViewportChange}
          userLocation={null}
          flyToTarget={null}
          resolveInitialCamera={() => ({
            center: [139.6987, 35.6619],
            zoom: 13.5,
          })}
        />
      );

      await vi.waitFor(() => expect(activeMockMap).not.toBeNull());
      activeMockMap!.getBounds.mockReturnValue({
        getSouth: () => 35.61,
        getNorth: () => 35.72,
        getWest: () => 139.62,
        getEast: () => 139.78,
      });
      activeMockMap!.currentCenter = { lat: 35.6619, lng: 139.6987 };
      activeMockMap!.currentZoom = 13.5;

      // Do not fire map 'load'; let the 2000ms initialBoundsTimer trigger
      act(() => {
        vi.advanceTimersByTime(2000);
      });

      expect(onViewportChange).toHaveBeenCalledTimes(1);
      const fallbackSnapshot = onViewportChange.mock.calls[0][0] as {
        bounds: { minLat: number; minLng: number; maxLat: number; maxLng: number };
        zoom: number;
        center?: { lat: number; lng: number };
        userInitiated: boolean;
      };
      expect(fallbackSnapshot.bounds.minLat).toBeCloseTo(35.61, 4);
      expect(fallbackSnapshot.bounds.minLng).toBeCloseTo(139.62, 4);
      expect(fallbackSnapshot.bounds.maxLat).toBeCloseTo(35.72, 4);
      expect(fallbackSnapshot.bounds.maxLng).toBeCloseTo(139.78, 4);
      expect(fallbackSnapshot.zoom).toBe(13.5);
      expect(fallbackSnapshot.center).toEqual({
        lat: 35.6619,
        lng: 139.6987,
      });
      expect(fallbackSnapshot.userInitiated).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
