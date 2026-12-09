// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { RhyviaMapProps } from '@/components/map/RhyviaMap';
import type { ActiveGameOption, MapVenueItem } from '@/lib/data/venues';
import type { ClusterMarker } from '@/lib/venues/cluster-engine';
import {
  MAP_SESSION_STORAGE_KEY,
  readMapSessionState,
  writeMapSessionState,
} from '@/lib/venues/map-session-state';

let latestMapProps: RhyviaMapProps | null = null;

vi.mock('@/components/map/RhyviaMap', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/map/RhyviaMap')>();
  return {
    ...actual,
    RhyviaMap: (props: RhyviaMapProps) => {
      latestMapProps = props;
      return (
        <div data-testid="mock-rhyvia-map" data-selected-marker={props.selectedMarkerId ?? ''}>
          {props.markers.map((marker: ClusterMarker) => (
            <button
              key={marker.id}
              type="button"
              data-testid={`marker-${marker.id}`}
              data-marker-kind={marker.kind}
              data-badge={marker.badgeLabel}
              onClick={() => props.onSelectMarker(marker)}
            >
              {marker.kind}:{marker.badgeLabel}
            </button>
          ))}
          <button
            type="button"
            data-testid="emit-initial-z2"
            onClick={() =>
              props.onViewportChange?.({
                bounds: { minLat: -85, minLng: -180, maxLat: 85, maxLng: 180 },
                zoom: 2.1,
                userInitiated: false,
              })
            }
          >
            Init z2
          </button>
          <button
            type="button"
            data-testid="emit-initial-z8"
            onClick={() =>
              props.onViewportChange?.({
                bounds: { minLat: 35.4, minLng: 139.4, maxLat: 35.9, maxLng: 140.0 },
                zoom: 8,
                userInitiated: false,
              })
            }
          >
            Init z8
          </button>
          <button
            type="button"
            data-testid="emit-initial-z14"
            onClick={() =>
              props.onViewportChange?.({
                bounds: { minLat: 35.65, minLng: 139.69, maxLat: 35.71, maxLng: 139.78 },
                zoom: 14,
                userInitiated: false,
              })
            }
          >
            Init z14
          </button>
          <button
            type="button"
            data-testid="emit-initial-z15"
            onClick={() =>
              props.onViewportChange?.({
                bounds: { minLat: 10.79, minLng: 106.6, maxLat: 10.81, maxLng: 106.63 },
                zoom: 15,
                userInitiated: false,
              })
            }
          >
            Init z15
          </button>
          <button
            type="button"
            data-testid="emit-tiny-pan"
            onClick={() =>
              props.onViewportChange?.({
                bounds: { minLat: 35.405, minLng: 139.405, maxLat: 35.905, maxLng: 140.005 },
                zoom: 8.1,
                userInitiated: true,
              })
            }
          >
            Tiny Pan
          </button>
          <button
            type="button"
            data-testid="emit-big-pan"
            onClick={() =>
              props.onViewportChange?.({
                bounds: { minLat: 34.4, minLng: 135.2, maxLat: 34.9, maxLng: 135.8 },
                zoom: 8,
                userInitiated: true,
              })
            }
          >
            Big Pan
          </button>
          <button
            type="button"
            data-testid="emit-tokyo-pan"
            onClick={() =>
              props.onViewportChange?.({
                bounds: { minLat: 35.6123, minLng: 139.5812, maxLat: 35.7412, maxLng: 139.7289 },
                zoom: 11,
                center: { lat: 35.6762, lng: 139.6503 },
                userInitiated: true,
              })
            }
          >
            Tokyo Pan
          </button>
          <button
            type="button"
            data-testid="emit-gps-moveend"
            onClick={() =>
              props.onViewportChange?.({
                bounds: { minLat: 10.72, minLng: 106.64, maxLat: 10.83, maxLng: 106.76 },
                zoom: 11.5,
                center: { lat: 10.7769, lng: 106.7009 },
                userInitiated: false,
              })
            }
          >
            GPS Moveend
          </button>
          <button
            type="button"
            data-testid="emit-near-gps-zoom-pan"
            onClick={() =>
              props.onViewportChange?.({
                bounds: { minLat: 10.76, minLng: 106.68, maxLat: 10.797, maxLng: 106.725 },
                zoom: 13.5,
                center: { lat: 10.7785, lng: 106.7025 },
                userInitiated: true,
              })
            }
          >
            Near GPS Zoom Pan
          </button>
          <button
            type="button"
            data-testid="emit-fractional-z14"
            onClick={() =>
              props.onViewportChange?.({
                bounds: { minLat: 35.65432, minLng: 139.69876, maxLat: 35.71234, maxLng: 139.77123 },
                zoom: 14,
                center: { lat: 35.6833, lng: 139.735 },
                userInitiated: false,
              })
            }
          >
            Fractional z14
          </button>
        </div>
      );
    },
  };
});

import { MapExplorer } from '@/components/map/MapExplorer';

const GAMES: ActiveGameOption[] = [
  { slug: 'maimai-dx', name: 'maimai DX', short_name: 'maimai', publisher: 'SEGA', accent_color: '#2563eb' },
  { slug: 'chunithm', name: 'CHUNITHM', short_name: 'CHUNI', publisher: 'SEGA', accent_color: '#eab308' },
  { slug: 'sound-voltex', name: 'SOUND VOLTEX', short_name: 'SDVX', publisher: 'Konami', accent_color: '#ec4899' },
];

const TOKYO_VENUES: MapVenueItem[] = [
  {
    id: '00000000-0000-4000-8000-000000000001',
    slug: 'round1-shibuya',
    name: 'Round1 Shibuya',
    address: '1-12-10 Udagawacho',
    city: 'Tokyo',
    region: 'Tokyo',
    country_code: 'JP',
    lat: 35.6619,
    lng: 139.6987,
    status: 'active',
    is_verified: true,
    verified_at: '2026-10-15T09:30:00Z',
    last_inventory_confirmed_at: '2026-11-28T14:20:00Z',
    total_cabinet_count: 12,
    inventory_status: 'confirmed',
    open_reports_count: 0,
    games: [
      { slug: 'maimai-dx', name: 'maimai DX', short_name: 'maimai', accent_color: '#2563eb', cabinet_count: 4, working_count: 4 },
      { slug: 'chunithm', name: 'CHUNITHM', short_name: 'CHUNI', accent_color: '#eab308', cabinet_count: 4, working_count: 4 },
      { slug: 'sound-voltex', name: 'SOUND VOLTEX', short_name: 'SDVX', accent_color: '#ec4899', cabinet_count: 4, working_count: 4 },
    ],
  },
  {
    id: '00000000-0000-4000-8000-000000000002',
    slug: 'gigo-shibuya',
    name: 'GiGO Shibuya',
    address: '2-24-12 Dogenzaka',
    city: 'Tokyo',
    region: 'Tokyo',
    country_code: 'JP',
    lat: 35.6594,
    lng: 139.7016,
    status: 'active',
    is_verified: true,
    verified_at: '2026-10-12T08:00:00Z',
    last_inventory_confirmed_at: '2026-11-29T18:45:00Z',
    total_cabinet_count: 8,
    inventory_status: 'confirmed',
    open_reports_count: 1,
    games: [
      { slug: 'maimai-dx', name: 'maimai DX', short_name: 'maimai', accent_color: '#2563eb', cabinet_count: 3, working_count: 2 },
      { slug: 'chunithm', name: 'CHUNITHM', short_name: 'CHUNI', accent_color: '#eab308', cabinet_count: 5, working_count: 5 },
    ],
  },
  {
    id: '00000000-0000-4000-8000-000000000003',
    slug: 'hey-akihabara',
    name: 'Taito HEY Akihabara',
    address: '1-10-5 Sotokanda',
    city: 'Tokyo',
    region: 'Tokyo',
    country_code: 'JP',
    lat: 35.6997,
    lng: 139.7709,
    status: 'active',
    is_verified: true,
    verified_at: '2026-10-01T00:00:00Z',
    last_inventory_confirmed_at: '2026-11-20T10:00:00Z',
    total_cabinet_count: 15,
    inventory_status: 'confirmed',
    open_reports_count: 0,
    games: [
      { slug: 'maimai-dx', name: 'maimai DX', short_name: 'maimai', accent_color: '#2563eb', cabinet_count: 5, working_count: 5 },
      { slug: 'sound-voltex', name: 'SOUND VOLTEX', short_name: 'SDVX', accent_color: '#ec4899', cabinet_count: 10, working_count: 10 },
    ],
  },
  {
    id: '00000000-0000-4000-8000-000000000004',
    slug: 'gigo-akihabara-3',
    name: 'GiGO Akihabara Building 3',
    address: '1-11-11 Sotokanda',
    city: 'Tokyo',
    region: 'Tokyo',
    country_code: 'JP',
    lat: 35.6986,
    lng: 139.7715,
    status: 'active',
    is_verified: true,
    verified_at: '2026-10-05T00:00:00Z',
    last_inventory_confirmed_at: '2026-11-21T10:00:00Z',
    total_cabinet_count: 13,
    inventory_status: 'confirmed',
    open_reports_count: 0,
    games: [
      { slug: 'chunithm', name: 'CHUNITHM', short_name: 'CHUNI', accent_color: '#eab308', cabinet_count: 13, working_count: 13 },
    ],
  },
];

const DEFAULT_INITIAL_FILTERS = {
  games: [] as string[],
  verifiedOnly: false,
  workingOnly: false,
  minCabinets: 0,
  status: null as null,
  autoNearby: false,
  query: '',
  radiusKm: 15,
};

function makeJsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

describe('MapExplorer M3.3 cabinet-aware venue discovery', () => {
  const originalFetch = global.fetch;
  const originalGeolocationDescriptor = Object.getOwnPropertyDescriptor(navigator, 'geolocation');
  const originalPermissionsDescriptor = Object.getOwnPropertyDescriptor(navigator, 'permissions');

  beforeEach(() => {
    latestMapProps = null;
    window.sessionStorage.clear();
    window.history.replaceState({}, '', '/map');
    vi.restoreAllMocks();
  });

  afterEach(() => {
    cleanup();
    window.sessionStorage.clear();
    global.fetch = originalFetch;
    if (originalGeolocationDescriptor) {
      Object.defineProperty(navigator, 'geolocation', originalGeolocationDescriptor);
    } else {
      delete (navigator as unknown as { geolocation?: unknown }).geolocation;
    }
    if (originalPermissionsDescriptor) {
      Object.defineProperty(navigator, 'permissions', originalPermissionsDescriptor);
    } else {
      delete (navigator as unknown as { permissions?: unknown }).permissions;
    }
  });

  it('enforces static architecture invariants (no MapLibre point_count clustering, no watchPosition)', () => {
    const rhyviaMapSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'components/map/RhyviaMap.tsx'),
      'utf8'
    );
    const explorerSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'components/map/MapExplorer.tsx'),
      'utf8'
    );

    expect(rhyviaMapSrc).toContain('cluster: false');
    expect(rhyviaMapSrc).not.toMatch(/['"]point_count(?:_abbreviated)?['"]/);
    expect(rhyviaMapSrc).not.toContain('getClusterExpansionZoom');
    expect(explorerSrc).toContain('getCurrentPosition');
    expect(explorerSrc).not.toMatch(/watchPosition\s*\(/);
    expect(explorerSrc).not.toMatch(/clearWatch\s*\(/);
  });

  it('renders cabinet-summed cluster markers (48 cabs / 4 venues), updates totals on game & workingOnly filters, and is input-order invariant', async () => {
    const reversedVenues = [...TOKYO_VENUES].reverse();
    const fetchMock = vi.fn().mockImplementation(async () =>
      makeJsonResponse({
        venues: reversedVenues,
        configured: true,
        meta: { count: 4, totalInBounds: 4, truncated: false, limit: 500 },
      })
    );
    global.fetch = fetchMock;

    render(
      <MapExplorer
        games={GAMES}
        supabaseConfigured={true}
        initialFilters={DEFAULT_INITIAL_FILTERS}
      />
    );

    fireEvent.click(screen.getByTestId('emit-initial-z8'));

    // Single cluster displaying cabinet sum 48 (never venue count 4)
    const clusterBtn = await screen.findByText('cluster:48');
    expect(clusterBtn.getAttribute('data-badge')).toBe('48');

    // Clicking cluster opens ClusterPreviewCard with cabinet total separated from venue count
    fireEvent.click(clusterBtn);
    const preview = screen.getByRole('region', { name: /cluster preview/i });
    expect(within(preview).getByText('48 cabinets')).toBeTruthy();
    expect(within(preview).getByText('4')).toBeTruthy();
    expect(within(preview).getByText(/venues/i)).toBeTruthy();
    expect(within(preview).getByRole('button', { name: /zoom into cluster/i })).toBeTruthy();

    // Filter by maimai-dx -> recalculates cluster sum to 12 across 3 venues
    fireEvent.click(screen.getByRole('button', { name: 'maimai' }));
    await waitFor(() => {
      expect(screen.getByText('cluster:12')).toBeTruthy();
    });
    expect(screen.getByRole('button', { name: /remove maimai filter/i })).toBeTruthy();

    // Toggle Working only -> maimai-dx drops from 12 to 11 (GiGO has 1 cabinet under high-severity report)
    fireEvent.click(screen.getByRole('button', { name: /working only/i }));
    await waitFor(() => {
      expect(screen.getByText('cluster:11')).toBeTruthy();
    });

    // Removing filters restores 48
    fireEvent.click(screen.getByRole('button', { name: /clear all/i }));
    await waitFor(() => {
      expect(screen.getByText('cluster:48')).toBeTruthy();
    });
  });

  it('distinguishes confirmed, zero_confirmed (0), and unknown (?) inventory and supports colocated venue picker', async () => {
    const mixedVenues: MapVenueItem[] = [
      {
        ...TOKYO_VENUES[0],
        id: 'coloc-1',
        slug: 'aeon-3f',
        name: 'AEON Arcade 3F',
        lat: 10.8012,
        lng: 106.6174,
        total_cabinet_count: 6,
        inventory_status: 'confirmed',
        games: [
          { slug: 'maimai-dx', name: 'maimai DX', short_name: 'maimai', accent_color: '#2563eb', cabinet_count: 6, working_count: 6 },
        ],
      },
      {
        ...TOKYO_VENUES[1],
        id: 'coloc-2',
        slug: 'aeon-4f',
        name: 'AEON Arcade 4F',
        lat: 10.80125,
        lng: 106.61744,
        is_verified: false,
        verified_at: null,
        last_inventory_confirmed_at: null,
        total_cabinet_count: 0,
        inventory_status: 'unknown',
        open_reports_count: 0,
        games: [],
      },
      {
        ...TOKYO_VENUES[2],
        id: 'solo-zero',
        slug: 'verified-zero-arcade',
        name: 'Verified Zero Arcade',
        lat: 10.808,
        lng: 106.625,
        is_verified: true,
        verified_at: '2026-11-01T00:00:00Z',
        last_inventory_confirmed_at: null,
        total_cabinet_count: 0,
        inventory_status: 'zero_confirmed',
        open_reports_count: 0,
        games: [],
      },
    ];

    global.fetch = vi.fn().mockResolvedValue(
      makeJsonResponse({
        venues: mixedVenues,
        configured: true,
        meta: { count: 3, totalInBounds: 3, truncated: false, limit: 500 },
      })
    );

    render(
      <MapExplorer
        games={GAMES}
        supabaseConfigured={true}
        initialFilters={DEFAULT_INITIAL_FILTERS}
      />
    );

    fireEvent.click(screen.getByTestId('emit-initial-z15'));

    // At z15: AEON 3F + 4F stay a colocated cluster (badge 6, 1 unknown), Verified Zero is solo marker (badge 0)
    const colocClusterBtn = await screen.findByText('cluster:6');
    expect(screen.getByText('venue:0')).toBeTruthy();

    // Open colocated cluster picker
    fireEvent.click(colocClusterBtn);
    const clusterPreview = screen.getByRole('region', { name: /cluster preview/i });
    expect(within(clusterPreview).getByText('Co-located venues')).toBeTruthy();
    expect(within(clusterPreview).getByText('?')).toBeTruthy();

    // Pick the unknown-inventory member venue -> opens VenuePreviewCard showing '?' (never '0')
    fireEvent.click(within(clusterPreview).getByRole('button', { name: /aeon arcade 4f/i }));
    const venuePreview = screen.getByRole('region', { name: /venue preview: aeon arcade 4f/i });
    expect(within(venuePreview).getByLabelText('Cabinet count: ?')).toBeTruthy();
    expect(within(venuePreview).getByText('Inventory unconfirmed')).toBeTruthy();
  });

  it('synchronizes map/list selection, shows distinct freshness timestamps, and loads public GET /api/venues/[slug] details', async () => {
    const fetchMock = vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/venues/bounds')) {
        return makeJsonResponse({
          venues: [TOKYO_VENUES[0]],
          configured: true,
          meta: { count: 1, totalInBounds: 1, truncated: false, limit: 500 },
        });
      }
      if (url === '/api/venues/round1-shibuya') {
        return makeJsonResponse({
          venue: {
            id: TOKYO_VENUES[0].id,
            slug: 'round1-shibuya',
            name: 'Round1 Shibuya',
            address: '1-12-10 Udagawacho',
            city: 'Tokyo',
            region: 'Tokyo',
            country_code: 'JP',
            lat: 35.6619,
            lng: 139.6987,
            hours_text: 'Daily 10:00-23:50',
            website_url: null,
            notes: null,
            status: 'active',
            is_verified: true,
            verified_at: '2026-10-15T09:30:00Z',
            last_inventory_confirmed_at: '2026-11-28T14:20:00Z',
            total_cabinet_count: 12,
            working_cabinet_count: 12,
            inventory_status: 'confirmed',
            open_reports_count: 0,
            open_high_severity_reports_count: 0,
            updated_at: '2026-11-28T14:20:00Z',
          },
          games: TOKYO_VENUES[0].games,
          cabinets: [
            {
              id: 'cab-1',
              label: 'maimai DX #1',
              version_edition: 'PRiSM',
              payment_type: 'both',
              price_amount: 100,
              price_currency: 'JPY',
              condition: 'working',
              condition_note: null,
              last_confirmed_at: '2026-11-28T14:20:00Z',
              open_reports_count: 0,
              has_high_severity_report: false,
              is_working: true,
              game: { slug: 'maimai-dx', name: 'maimai DX', short_name: 'maimai', publisher: 'SEGA', accent_color: '#2563eb' },
            },
          ],
          photos: [],
        });
      }
      return makeJsonResponse({ error: 'Not found' }, 404);
    });
    global.fetch = fetchMock;

    render(
      <MapExplorer
        games={GAMES}
        supabaseConfigured={true}
        initialFilters={DEFAULT_INITIAL_FILTERS}
      />
    );

    fireEvent.click(screen.getByTestId('emit-initial-z14'));
    await screen.findByText('venue:12');

    // Click "Focus on map" in synchronized list
    fireEvent.click(screen.getByRole('button', { name: /focus on map/i }));
    expect(latestMapProps?.selectedMarkerId).toBe(`venue:${TOKYO_VENUES[0].id}`);

    const preview = screen.getByRole('region', { name: /venue preview: round1 shibuya/i });
    expect(within(preview).getByText('Moderator verified')).toBeTruthy();
    expect(within(preview).getByText('Inventory confirmed')).toBeTruthy();
    expect(within(preview).getByRole('link', { name: /open full venue page/i }).getAttribute('href')).toBe(
      '/venues/round1-shibuya'
    );

    // Expand quick cabinet details -> fetches GET /api/venues/round1-shibuya
    fireEvent.click(within(preview).getByRole('button', { name: /quick cabinet & hours details/i }));
    await waitFor(() => {
      expect(within(preview).getByText(/Daily 10:00-23:50/)).toBeTruthy();
      expect(within(preview).getByText(/maimai DX #1/)).toBeTruthy();
    });
  });

  it('implements Search This Area threshold, one-shot Locate Me, and cancels obsolete requests', async () => {
    const abortSignals: AbortSignal[] = [];
    const fetchMock = vi.fn().mockImplementation(async (_url: RequestInfo | URL, init?: RequestInit) => {
      if (init?.signal) abortSignals.push(init.signal);
      return makeJsonResponse({
        venues: [TOKYO_VENUES[0]],
        configured: true,
        meta: { count: 1, totalInBounds: 1, truncated: false, limit: 500 },
      });
    });
    global.fetch = fetchMock;

    const getCurrentPosition = vi.fn((success: PositionCallback) => {
      success({
        coords: {
          latitude: 35.661,
          longitude: 139.699,
          accuracy: 25,
          altitude: null,
          altitudeAccuracy: null,
          heading: null,
          speed: null,
          toJSON: () => ({}),
        },
        timestamp: Date.now(),
        toJSON: () => ({}),
      });
    });
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: { getCurrentPosition },
    });

    render(
      <MapExplorer
        games={GAMES}
        supabaseConfigured={true}
        initialFilters={DEFAULT_INITIAL_FILTERS}
      />
    );

    fireEvent.click(screen.getByTestId('emit-initial-z8'));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    // Tiny pan does NOT show "Search this area" or refetch
    fireEvent.click(screen.getByTestId('emit-tiny-pan'));
    expect(screen.queryByRole('button', { name: /search this area/i })).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Meaningful pan shows "Search this area" without auto-fetching until clicked
    fireEvent.click(screen.getByTestId('emit-big-pan'));
    const searchAreaBtn = screen.getByRole('button', { name: /search this area/i });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fireEvent.click(searchAreaBtn);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

    // One-shot Locate Me calls getCurrentPosition and queries /api/venues/nearby
    fireEvent.click(screen.getByRole('button', { name: /locate me/i }));
    expect(getCurrentPosition).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      const lastUrl = String(fetchMock.mock.calls.at(-1)?.[0] ?? '');
      expect(lastUrl).toContain('/api/venues/nearby');
    });
    expect(abortSignals.length).toBeGreaterThanOrEqual(2);
    expect(abortSignals[0].aborted).toBe(true);
  });

  it('surfaces 429 rate limits, network errors with stale-data preservation, truncated bounds, and unconfigured states clearly', async () => {
    let callNum = 0;
    global.fetch = vi.fn().mockImplementation(async () => {
      callNum += 1;
      if (callNum === 1) {
        return makeJsonResponse({
          venues: TOKYO_VENUES,
          configured: true,
          meta: { count: 4, totalInBounds: 620, truncated: true, limit: 500 },
        });
      }
      if (callNum === 2) {
        return makeJsonResponse(
          { error: 'Rate limit exceeded.' },
          429,
          { 'Retry-After': '18' }
        );
      }
      throw new Error('Offline');
    });

    render(
      <MapExplorer
        games={GAMES}
        supabaseConfigured={true}
        initialFilters={DEFAULT_INITIAL_FILTERS}
      />
    );

    fireEvent.click(screen.getByTestId('emit-initial-z8'));

    // Truncated banner appears
    await screen.findByText(/zoom in to load all results/i);
    expect(screen.getByText('620')).toBeTruthy();

    // Refresh triggers 429 -> shows 429 banner AND preserves prior results marked Stale data
    fireEvent.click(screen.getByRole('button', { name: /refresh venues/i }));
    await screen.findByText(/too many venue requests \(429\)/i);
    expect(screen.getByText(/wait 18s/i)).toBeTruthy();
    expect(screen.getByText(/stale data/i)).toBeTruthy();
    expect(screen.getByText('Round1 Shibuya')).toBeTruthy();

    // Next refresh triggers network failure -> shows error banner & preserves stale results
    fireEvent.click(screen.getByRole('button', { name: /refresh venues/i }));
    await screen.findByText(/network error while loading arcades/i);
    expect(screen.getByText(/stale data/i)).toBeTruthy();

    cleanup();

    // Unconfigured backend shows clear message without calling fetch
    const unconfFetch = vi.fn();
    global.fetch = unconfFetch;
    render(
      <MapExplorer
        games={GAMES}
        supabaseConfigured={false}
        initialFilters={DEFAULT_INITIAL_FILTERS}
      />
    );
    expect(screen.getByText(/database connection not configured yet/i)).toBeTruthy();
    expect(unconfFetch).not.toHaveBeenCalled();
  });

  it('flies smoothly to solo venue marker from world zoom (z2.1), syncs sidebar aria-pressed & scrollIntoView, and renders VenuePreviewCard', async () => {
    const soloVenue = TOKYO_VENUES[0];
    const scrollIntoViewSpy = vi.fn();
    const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = scrollIntoViewSpy;

    try {
      global.fetch = vi.fn().mockResolvedValue(
        makeJsonResponse({
          venues: [soloVenue],
          configured: true,
          meta: { count: 1, totalInBounds: 1, truncated: false, limit: 500 },
        })
      );

      render(
        <MapExplorer
          games={GAMES}
          supabaseConfigured={true}
          initialFilters={DEFAULT_INITIAL_FILTERS}
        />
      );

      fireEvent.click(screen.getByTestId('emit-initial-z2'));

      const venueMarker = await screen.findByTestId(`marker-venue:${soloVenue.id}`);
      expect(latestMapProps?.flyToTarget).toBeNull();

      fireEvent.click(venueMarker);

      expect(latestMapProps?.selectedMarkerId).toBe(`venue:${soloVenue.id}`);
      expect(latestMapProps?.flyToTarget).toMatchObject({
        lat: soloVenue.lat,
        lng: soloVenue.lng,
        minZoom: 14.5,
      });
      expect(latestMapProps?.flyToTarget?.zoom).toBeUndefined();

      expect(
        screen.getByRole('region', { name: /venue preview: round1 shibuya/i })
      ).toBeTruthy();

      const list = screen.getByRole('list', { name: /matching arcades/i });
      const selectedItem = list.querySelector('li[data-selected="true"]');
      expect(selectedItem).not.toBeNull();
      expect(
        within(selectedItem as HTMLElement)
          .getByRole('button', { name: /select round1 shibuya/i })
          .getAttribute('aria-pressed')
      ).toBe('true');
      expect(
        within(selectedItem as HTMLElement)
          .getByRole('button', { name: /focus on map/i })
          .getAttribute('aria-pressed')
      ).toBe('true');
      expect(scrollIntoViewSpy).toHaveBeenCalledWith({
        block: 'nearest',
        behavior: 'smooth',
      });
    } finally {
      HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
    }
  });

  it('keeps cluster click free of premature zoom, zooms into cluster bounds on action, flies to member venues with minZoom 15, and closes cards on Escape', async () => {
    global.fetch = vi.fn().mockResolvedValue(
      makeJsonResponse({
        venues: TOKYO_VENUES,
        configured: true,
        meta: { count: 4, totalInBounds: 4, truncated: false, limit: 500 },
      })
    );

    render(
      <MapExplorer
        games={GAMES}
        supabaseConfigured={true}
        initialFilters={DEFAULT_INITIAL_FILTERS}
      />
    );

    fireEvent.click(screen.getByTestId('emit-initial-z8'));

    const clusterBtn = await screen.findByText('cluster:48');
    fireEvent.click(clusterBtn);

    // Selecting cluster opens ClusterPreviewCard without premature flyToTarget
    expect(latestMapProps?.flyToTarget).toBeNull();
    expect(screen.getByRole('region', { name: /cluster preview/i })).toBeTruthy();

    // Escape closes ClusterPreviewCard
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('region', { name: /cluster preview/i })).toBeNull();

    // Re-open cluster and click "Zoom into cluster" -> triggers flyToTarget with bounds + zoom
    fireEvent.click(clusterBtn);
    const reopenedClusterPreview = screen.getByRole('region', { name: /cluster preview/i });
    fireEvent.click(within(reopenedClusterPreview).getByRole('button', { name: /zoom into cluster/i }));

    expect(latestMapProps?.flyToTarget?.bounds).toBeDefined();
    expect(typeof latestMapProps?.flyToTarget?.zoom).toBe('number');
    expect(screen.queryByRole('region', { name: /cluster preview/i })).toBeNull();

    // Re-open cluster and pick a member venue -> flies to exact member [lat, lng] with minZoom 15
    fireEvent.click(clusterBtn);
    const memberClusterPreview = screen.getByRole('region', { name: /cluster preview/i });
    fireEvent.click(within(memberClusterPreview).getByRole('button', { name: /taito hey akihabara/i }));

    expect(latestMapProps?.selectedMarkerId).toBe(`venue:${TOKYO_VENUES[2].id}`);
    expect(latestMapProps?.flyToTarget).toMatchObject({
      lat: TOKYO_VENUES[2].lat,
      lng: TOKYO_VENUES[2].lng,
      minZoom: 15,
    });
    expect(latestMapProps?.flyToTarget?.zoom).toBeUndefined();
    expect(
      screen.getByRole('region', { name: /venue preview: taito hey akihabara/i })
    ).toBeTruthy();

    // Escape closes VenuePreviewCard
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('region', { name: /venue preview: taito hey akihabara/i })).toBeNull();
    expect(latestMapProps?.selectedMarkerId).toBeNull();
  });

  it('restores saved filters, camera, and selectedVenueId on bare /map and quantizes /api/venues/bounds outward', async () => {
    writeMapSessionState({
      camera: { center: [139.6987, 35.6619], zoom: 14 },
      filters: {
        games: ['maimai-dx', 'non-existent-game'],
        verifiedOnly: true,
        workingOnly: true,
        minCabinets: 2,
        status: 'active',
        query: 'Shibuya',
        activePlaceLabel: null,
        radiusKm: 50,
      },
      selectedVenueId: TOKYO_VENUES[0].id,
    });

    const fetchMock = vi.fn().mockResolvedValue(
      makeJsonResponse({
        venues: [TOKYO_VENUES[0]],
        configured: true,
        meta: { count: 1, totalInBounds: 1, truncated: false, limit: 500 },
      })
    );
    global.fetch = fetchMock;

    render(
      <MapExplorer
        games={GAMES}
        supabaseConfigured={true}
        initialFilters={{ ...DEFAULT_INITIAL_FILTERS, hasExplicitFilterParams: false }}
      />
    );

    // resolveInitialCamera synchronously returns saved Tokyo camera before MapLibre init
    expect(latestMapProps?.resolveInitialCamera?.()).toEqual({
      center: [139.6987, 35.6619],
      zoom: 14,
    });

    // Saved valid game filter restored (invalid game slug dropped), toggles restored
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'maimai' }).getAttribute('aria-pressed')).toBe('true');
      expect(screen.getByRole('button', { name: /verified only/i }).getAttribute('aria-pressed')).toBe('true');
      expect(screen.getByRole('button', { name: /working only/i }).getAttribute('aria-pressed')).toBe('true');
    });
    expect((screen.getByRole('combobox', { name: 'Minimum cabinets' }) as HTMLSelectElement).value).toBe('2');
    expect((screen.getByRole('combobox', { name: 'Venue status' }) as HTMLSelectElement).value).toBe('active');
    expect(
      (screen.getByLabelText(/search city, station, or arcade name/i) as HTMLInputElement).value
    ).toBe('Shibuya');

    // Emit fractional bounds -> /api/venues/bounds receives 2-decimal outward-rounded coords & restores selectedVenueId
    fireEvent.click(screen.getByTestId('emit-fractional-z14'));

    await waitFor(() => {
      const boundsCall = fetchMock.mock.calls.find((call) =>
        String(call[0]).startsWith('/api/venues/bounds')
      );
      expect(boundsCall).toBeDefined();
      const url = new URL(String(boundsCall![0]), 'https://rhyvia.example');
      expect(url.searchParams.get('minLat')).toBe('35.65');
      expect(url.searchParams.get('minLng')).toBe('139.69');
      expect(url.searchParams.get('maxLat')).toBe('35.72');
      expect(url.searchParams.get('maxLng')).toBe('139.78');
      expect(url.searchParams.get('games')).toBe('maimai-dx');
    });

    expect(
      await screen.findByRole('region', { name: /venue preview: round1 shibuya/i })
    ).toBeTruthy();
    expect(latestMapProps?.selectedMarkerId).toBe(`venue:${TOKYO_VENUES[0].id}`);
  });

  it('lets explicit URL filter params override saved sessionStorage filters', async () => {
    writeMapSessionState({
      camera: { center: [139.6987, 35.6619], zoom: 13 },
      filters: {
        games: ['maimai-dx'],
        verifiedOnly: true,
        workingOnly: true,
        minCabinets: 5,
        status: 'active',
        query: 'Saved Query',
        activePlaceLabel: 'Tokyo, JP',
        radiusKm: 50,
      },
      selectedVenueId: null,
    });

    global.fetch = vi.fn().mockResolvedValue(
      makeJsonResponse({
        venues: TOKYO_VENUES,
        configured: true,
        meta: { count: 4, totalInBounds: 4, truncated: false, limit: 500 },
      })
    );

    render(
      <MapExplorer
        games={GAMES}
        supabaseConfigured={true}
        initialFilters={{
          ...DEFAULT_INITIAL_FILTERS,
          games: ['chunithm'],
          verifiedOnly: false,
          workingOnly: false,
          minCabinets: 0,
          status: null,
          query: '',
          hasExplicitFilterParams: true,
        }}
      />
    );

    // Explicit URL filters take precedence over saved filters
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'CHUNI' }).getAttribute('aria-pressed')).toBe('true');
    });
    expect(screen.getByRole('button', { name: 'maimai' }).getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByRole('button', { name: /verified only/i }).getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByRole('button', { name: /working only/i }).getAttribute('aria-pressed')).toBe('false');
    expect(
      (screen.getByLabelText(/search city, station, or arcade name/i) as HTMLInputElement).value
    ).toBe('');

    // Non-nearby camera restoration remains available
    expect(latestMapProps?.resolveInitialCamera?.()).toEqual({
      center: [139.6987, 35.6619],
      zoom: 13,
    });
  });

  it('skips restored camera and selectedVenueId when arriving with ?nearby=1', async () => {
    writeMapSessionState({
      camera: { center: [139.6987, 35.6619], zoom: 14 },
      filters: {
        games: [],
        verifiedOnly: false,
        workingOnly: false,
        minCabinets: 0,
        status: null,
        query: '',
        activePlaceLabel: null,
        radiusKm: 15,
      },
      selectedVenueId: TOKYO_VENUES[0].id,
    });

    const getCurrentPosition = vi.fn();
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: { getCurrentPosition },
    });

    global.fetch = vi.fn().mockResolvedValue(
      makeJsonResponse({
        venues: [TOKYO_VENUES[0]],
        configured: true,
        meta: { count: 1, totalInBounds: 1, truncated: false, limit: 500 },
      })
    );

    render(
      <MapExplorer
        games={GAMES}
        supabaseConfigured={true}
        initialFilters={{ ...DEFAULT_INITIAL_FILTERS, autoNearby: true, hasExplicitFilterParams: false }}
      />
    );

    expect(latestMapProps?.resolveInitialCamera?.()).toBeNull();
    fireEvent.click(screen.getByTestId('emit-initial-z14'));
    await screen.findByText('venue:12');

    expect(latestMapProps?.selectedMarkerId).toBeNull();
    expect(screen.queryByRole('region', { name: /venue preview: round1 shibuya/i })).toBeNull();
  });

  it('tracks GPS provenance and never persists GPS coordinates to sessionStorage', async () => {
    global.fetch = vi.fn().mockResolvedValue(
      makeJsonResponse({
        venues: TOKYO_VENUES,
        configured: true,
        meta: { count: 4, totalInBounds: 4, truncated: false, limit: 500 },
      })
    );

    const getCurrentPosition = vi.fn((success: PositionCallback) => {
      success({
        coords: {
          latitude: 10.7769,
          longitude: 106.7009,
          accuracy: 18,
          altitude: null,
          altitudeAccuracy: null,
          heading: null,
          speed: null,
          toJSON: () => ({}),
        },
        timestamp: Date.now(),
        toJSON: () => ({}),
      });
    });
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: { getCurrentPosition },
    });

    render(
      <MapExplorer
        games={GAMES}
        supabaseConfigured={true}
        initialFilters={{ ...DEFAULT_INITIAL_FILTERS, hasExplicitFilterParams: false }}
      />
    );

    // 1. Initial world load, then user manually pans to Tokyo -> Tokyo saved as last safe camera
    fireEvent.click(screen.getByTestId('emit-initial-z2'));
    fireEvent.click(screen.getByTestId('emit-tokyo-pan'));

    await waitFor(() => {
      expect(readMapSessionState()?.camera).toEqual({
        center: [139.6503, 35.6762],
        zoom: 11,
      });
    });

    // 2. Click Locate Me -> GPS coordinates (Ho Chi Minh City) activate nearby mode
    fireEvent.click(screen.getByRole('button', { name: /locate me/i }));
    expect(getCurrentPosition).toHaveBeenCalledTimes(1);

    // Simulate map settling on GPS location and user toggling a filter while in nearby mode
    fireEvent.click(screen.getByTestId('emit-gps-moveend'));
    fireEvent.click(screen.getByRole('button', { name: /working only/i }));

    await waitFor(() => {
      expect(readMapSessionState()?.filters.workingOnly).toBe(true);
    });

    // 3. sessionStorage MUST still hold Tokyo (last safe non-GPS camera) and ZERO GPS fields/coords
    const persisted = readMapSessionState();
    expect(persisted?.camera).toEqual({
      center: [139.6503, 35.6762],
      zoom: 11,
    });

    const raw = window.sessionStorage.getItem(MAP_SESSION_STORAGE_KEY) ?? '';
    expect(raw).not.toContain('10.7769');
    expect(raw).not.toContain('106.7009');
    expect(raw).not.toContain('userLocation');
    expect(raw).not.toContain('accuracyMeters');
    expect(raw).not.toContain('locationStatus');
    expect(raw).not.toContain('searchMode');
  });

  it('never writes GPS coordinates to sessionStorage when clicking Explore map before a delayed GPS moveend fires', async () => {
    global.fetch = vi.fn().mockResolvedValue(
      makeJsonResponse({
        venues: TOKYO_VENUES,
        configured: true,
        meta: { count: 4, totalInBounds: 4, truncated: false, limit: 500 },
      })
    );

    const getCurrentPosition = vi.fn((success: PositionCallback) => {
      success({
        coords: {
          latitude: 10.7769,
          longitude: 106.7009,
          accuracy: 20,
          altitude: null,
          altitudeAccuracy: null,
          heading: null,
          speed: null,
          toJSON: () => ({}),
        },
        timestamp: Date.now(),
        toJSON: () => ({}),
      });
    });
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: { getCurrentPosition },
    });

    render(
      <MapExplorer
        games={GAMES}
        supabaseConfigured={true}
        initialFilters={{ ...DEFAULT_INITIAL_FILTERS, hasExplicitFilterParams: false }}
      />
    );

    // Establish a safe non-GPS camera (Tokyo) first
    fireEvent.click(screen.getByTestId('emit-initial-z2'));
    fireEvent.click(screen.getByTestId('emit-tokyo-pan'));
    await waitFor(() => {
      expect(readMapSessionState()?.camera).toEqual({
        center: [139.6503, 35.6762],
        zoom: 11,
      });
    });

    // Activate Locate Me (GPS flies toward HCMC), then click "Explore map" BEFORE delayed GPS moveend arrives
    fireEvent.click(screen.getByRole('button', { name: /locate me/i }));
    const exploreMapBtn = await screen.findByRole('button', { name: /explore map/i });
    fireEvent.click(exploreMapBtn);

    // Delayed programmatic GPS moveend (userInitiated: false) now arrives while searchMode === 'bounds'
    fireEvent.click(screen.getByTestId('emit-gps-moveend'));

    // Trigger a filter write to confirm sessionStorage flushes only the safe non-GPS camera
    fireEvent.click(screen.getByRole('button', { name: /verified only/i }));
    await waitFor(() => {
      expect(readMapSessionState()?.filters.verifiedOnly).toBe(true);
    });

    expect(readMapSessionState()?.camera).toEqual({
      center: [139.6503, 35.6762],
      zoom: 11,
    });
    const raw = window.sessionStorage.getItem(MAP_SESSION_STORAGE_KEY) ?? '';
    expect(raw).not.toContain('10.7769');
    expect(raw).not.toContain('106.7009');
  });

  it('never writes GPS coordinates to sessionStorage when clicking Search this area near the GPS pin, preserving last safe non-GPS camera', async () => {
    global.fetch = vi.fn().mockResolvedValue(
      makeJsonResponse({
        venues: TOKYO_VENUES,
        configured: true,
        meta: { count: 4, totalInBounds: 4, truncated: false, limit: 500 },
      })
    );

    const getCurrentPosition = vi.fn((success: PositionCallback) => {
      success({
        coords: {
          latitude: 10.7769,
          longitude: 106.7009,
          accuracy: 15,
          altitude: null,
          altitudeAccuracy: null,
          heading: null,
          speed: null,
          toJSON: () => ({}),
        },
        timestamp: Date.now(),
        toJSON: () => ({}),
      });
    });
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: { getCurrentPosition },
    });

    render(
      <MapExplorer
        games={GAMES}
        supabaseConfigured={true}
        initialFilters={{ ...DEFAULT_INITIAL_FILTERS, hasExplicitFilterParams: false }}
      />
    );

    // 1. Save safe non-GPS Tokyo camera
    fireEvent.click(screen.getByTestId('emit-initial-z2'));
    fireEvent.click(screen.getByTestId('emit-tokyo-pan'));
    await waitFor(() => {
      expect(readMapSessionState()?.camera).toEqual({
        center: [139.6503, 35.6762],
        zoom: 11,
      });
    });

    // 2. Locate Me -> GPS settles at HCMC -> click Explore map
    fireEvent.click(screen.getByRole('button', { name: /locate me/i }));
    fireEvent.click(screen.getByTestId('emit-gps-moveend'));
    fireEvent.click(await screen.findByRole('button', { name: /explore map/i }));

    // 3. User zooms/pans slightly while still < 2km from GPS pin (~0.25 km away) -> Search this area appears
    fireEvent.click(screen.getByTestId('emit-near-gps-zoom-pan'));
    const searchAreaBtn = await screen.findByRole('button', { name: /search this area/i });
    fireEvent.click(searchAreaBtn);

    // Force a filter persistence write and confirm Tokyo is still preserved with zero GPS coords
    fireEvent.click(screen.getByRole('button', { name: /working only/i }));
    await waitFor(() => {
      expect(readMapSessionState()?.filters.workingOnly).toBe(true);
    });

    expect(readMapSessionState()?.camera).toEqual({
      center: [139.6503, 35.6762],
      zoom: 11,
    });
    const raw = window.sessionStorage.getItem(MAP_SESSION_STORAGE_KEY) ?? '';
    expect(raw).not.toContain('10.7769');
    expect(raw).not.toContain('106.7009');
    expect(raw).not.toContain('10.7785');
    expect(raw).not.toContain('106.7025');

    // 4. Panning far away from GPS (> 2km, Osaka) and clicking Search this area DOES persist the safe camera
    fireEvent.click(screen.getByTestId('emit-big-pan'));
    fireEvent.click(await screen.findByRole('button', { name: /search this area/i }));
    await waitFor(() => {
      expect(readMapSessionState()?.camera).toEqual({
        center: [135.5, 34.65],
        zoom: 8,
      });
    });
  });

  it('does not restore stale selectedVenueId when opening /map?games=chunithm (hasExplicitFilterParams: true) and skips unintended writes on StrictMode double-mount', async () => {
    writeMapSessionState({
      camera: { center: [139.6987, 35.6619], zoom: 14 },
      filters: {
        games: ['maimai-dx'],
        verifiedOnly: true,
        workingOnly: true,
        minCabinets: 5,
        status: 'active',
        query: 'Saved Query',
        activePlaceLabel: 'Shibuya, Tokyo',
        radiusKm: 50,
      },
      selectedVenueId: TOKYO_VENUES[0].id,
    });
    const persistedBeforeMount = window.sessionStorage.getItem(MAP_SESSION_STORAGE_KEY);

    global.fetch = vi.fn().mockResolvedValue(
      makeJsonResponse({
        venues: TOKYO_VENUES,
        configured: true,
        meta: { count: 4, totalInBounds: 4, truncated: false, limit: 500 },
      })
    );

    render(
      <StrictMode>
        <MapExplorer
          games={GAMES}
          supabaseConfigured={true}
          initialFilters={{
            ...DEFAULT_INITIAL_FILTERS,
            games: ['chunithm'],
            hasExplicitFilterParams: true,
          }}
        />
      </StrictMode>
    );

    fireEvent.click(screen.getByTestId('emit-initial-z14'));
    await screen.findByText('Round1 Shibuya');

    // Explicit URL game filter applied without restoring stale selectedVenueId or saved filters
    expect(screen.getByRole('button', { name: 'CHUNI' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'maimai' }).getAttribute('aria-pressed')).toBe('false');
    expect(latestMapProps?.selectedMarkerId).toBeNull();
    expect(screen.queryByRole('region', { name: /venue preview: round1 shibuya/i })).toBeNull();

    // StrictMode double-mount must NOT overwrite sessionStorage before user interaction
    expect(window.sessionStorage.getItem(MAP_SESSION_STORAGE_KEY)).toBe(persistedBeforeMount);
  });

  it('does not restore stale query, activePlaceLabel, status, or selectedVenueId when opening /map?nearby=1 (autoNearby: true)', async () => {
    writeMapSessionState({
      camera: { center: [139.6987, 35.6619], zoom: 14 },
      filters: {
        games: ['maimai-dx'],
        verifiedOnly: true,
        workingOnly: true,
        minCabinets: 5,
        status: 'temporarily_closed',
        query: 'Stale Query',
        activePlaceLabel: 'Shibuya, Tokyo',
        radiusKm: 50,
      },
      selectedVenueId: TOKYO_VENUES[0].id,
    });

    const getCurrentPosition = vi.fn();
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: { getCurrentPosition },
    });

    global.fetch = vi.fn().mockResolvedValue(
      makeJsonResponse({
        venues: [TOKYO_VENUES[0]],
        configured: true,
        meta: { count: 1, totalInBounds: 1, truncated: false, limit: 500 },
      })
    );

    render(
      <MapExplorer
        games={GAMES}
        supabaseConfigured={true}
        initialFilters={{ ...DEFAULT_INITIAL_FILTERS, autoNearby: true, hasExplicitFilterParams: false }}
      />
    );

    expect(latestMapProps?.resolveInitialCamera?.()).toBeNull();
    fireEvent.click(screen.getByTestId('emit-initial-z14'));
    await screen.findByText('venue:12');

    // Saved query, activePlaceLabel, status, game toggles, and selectedVenueId must NOT bleed into ?nearby=1
    expect(
      (screen.getByLabelText(/search city, station, or arcade name/i) as HTMLInputElement).value
    ).toBe('');
    expect(screen.queryByText(/near shibuya, tokyo/i)).toBeNull();
    expect((screen.getByRole('combobox', { name: 'Venue status' }) as HTMLSelectElement).value).toBe('');
    expect((screen.getByRole('combobox', { name: 'Minimum cabinets' }) as HTMLSelectElement).value).toBe('0');
    expect(screen.getByRole('button', { name: 'maimai' }).getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByRole('button', { name: /verified only/i }).getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByRole('button', { name: /working only/i }).getAttribute('aria-pressed')).toBe('false');
    expect(latestMapProps?.selectedMarkerId).toBeNull();
    expect(screen.queryByRole('region', { name: /venue preview: round1 shibuya/i })).toBeNull();
  });

  it('clears selectedVenueId when resetting filters via Clear all', async () => {
    global.fetch = vi.fn().mockResolvedValue(
      makeJsonResponse({
        venues: [TOKYO_VENUES[0]],
        configured: true,
        meta: { count: 1, totalInBounds: 1, truncated: false, limit: 500 },
      })
    );

    render(
      <MapExplorer
        games={GAMES}
        supabaseConfigured={true}
        initialFilters={{ ...DEFAULT_INITIAL_FILTERS, hasExplicitFilterParams: false }}
      />
    );

    fireEvent.click(screen.getByTestId('emit-initial-z14'));
    await screen.findByText('venue:12');

    fireEvent.click(screen.getByRole('button', { name: 'maimai' }));
    fireEvent.click(screen.getByRole('button', { name: /focus on map/i }));
    expect(screen.getByRole('region', { name: /venue preview: round1 shibuya/i })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /clear all/i }));

    await waitFor(() => {
      expect(screen.queryByRole('region', { name: /venue preview: round1 shibuya/i })).toBeNull();
      expect(latestMapProps?.selectedMarkerId).toBeNull();
      expect(readMapSessionState()?.selectedVenueId).toBeNull();
    });
  });

  it('uses one standard-accuracy Locate Me request, supports Return to my location, and keeps coordinates out of URL, storage, and console logs', async () => {
    const consoleSpies = [
      vi.spyOn(console, 'log').mockImplementation(() => {}),
      vi.spyOn(console, 'info').mockImplementation(() => {}),
      vi.spyOn(console, 'warn').mockImplementation(() => {}),
      vi.spyOn(console, 'error').mockImplementation(() => {}),
    ];

    const fetchMock = vi.fn().mockResolvedValue(
      makeJsonResponse({
        venues: [TOKYO_VENUES[0]],
        configured: true,
        meta: { count: 1, totalInBounds: 1, truncated: false, limit: 500 },
      })
    );
    global.fetch = fetchMock;

    const capturedOptions: Array<PositionOptions | undefined> = [];
    const getCurrentPosition = vi.fn(
      (success: PositionCallback, _error?: PositionErrorCallback | null, options?: PositionOptions) => {
        capturedOptions.push(options);
        success({
          coords: {
            latitude: 35.661234,
            longitude: 139.698765,
            accuracy: 120,
            altitude: null,
            altitudeAccuracy: null,
            heading: null,
            speed: null,
            toJSON: () => ({}),
          },
          timestamp: Date.now(),
          toJSON: () => ({}),
        });
      }
    );
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: { getCurrentPosition },
    });

    render(
      <MapExplorer
        games={GAMES}
        supabaseConfigured={true}
        initialFilters={DEFAULT_INITIAL_FILTERS}
      />
    );

    fireEvent.click(screen.getByTestId('emit-initial-z8'));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole('button', { name: /locate me/i }));

    expect(getCurrentPosition).toHaveBeenCalledTimes(1);
    expect(capturedOptions[0]).toEqual({
      enableHighAccuracy: false,
      maximumAge: 300_000,
      timeout: 8_000,
    });

    await waitFor(() => {
      const lastUrl = String(fetchMock.mock.calls.at(-1)?.[0] ?? '');
      expect(lastUrl).toContain('/api/venues/nearby');
    });

    expect(latestMapProps?.userLocation).toEqual({
      lat: 35.661234,
      lng: 139.698765,
      accuracyMeters: 120,
    });
    expect(latestMapProps?.flyToTarget).toMatchObject({
      lat: 35.661234,
      lng: 139.698765,
      zoom: 11.5,
    });

    // "Return to my location" re-centers on cached userLocation without another geolocation prompt
    const flyNonceBeforeReturn = latestMapProps?.flyToTarget?.nonce;
    fireEvent.click(screen.getByRole('button', { name: /return to my location/i }));
    expect(getCurrentPosition).toHaveBeenCalledTimes(1);
    expect(latestMapProps?.flyToTarget?.nonce).not.toBe(flyNonceBeforeReturn);

    // Coordinates must never leak into page URL, storage, or console logs
    expect(window.location.href).not.toContain('35.661234');
    expect(window.location.href).not.toContain('139.698765');
    expect(window.sessionStorage.getItem(MAP_SESSION_STORAGE_KEY) ?? '').not.toContain('35.661234');
    expect(window.localStorage?.getItem?.(MAP_SESSION_STORAGE_KEY) ?? '').not.toContain('35.661234');
    expect(document.cookie).not.toContain('35.661234');
    for (const spy of consoleSpies) {
      for (const call of spy.mock.calls) {
        const serialized = call.map(String).join(' ');
        expect(serialized).not.toContain('35.661234');
        expect(serialized).not.toContain('139.698765');
      }
    }
  });

  it('distinguishes timeout and position unavailable, preserves selected place and venue, focuses city search, and recovers on Retry', async () => {
    const fetchMock = vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/geocode')) {
        return makeJsonResponse({
          results: [{ label: 'Tokyo, Japan', lat: 35.6762, lng: 139.6503, countryCode: 'JP' }],
        });
      }
      return makeJsonResponse({
        venues: [TOKYO_VENUES[0]],
        configured: true,
        meta: { count: 1, totalInBounds: 1, truncated: false, limit: 500 },
      });
    });
    global.fetch = fetchMock;

    let attempt = 0;
    const getCurrentPosition = vi.fn(
      (success: PositionCallback, error?: PositionErrorCallback | null) => {
        attempt += 1;
        if (attempt === 1) {
          error?.({
            code: 3,
            message: 'Timeout expired',
            PERMISSION_DENIED: 1,
            POSITION_UNAVAILABLE: 2,
            TIMEOUT: 3,
          });
          return;
        }
        if (attempt === 2) {
          error?.({
            code: 2,
            message: 'Position unavailable',
            PERMISSION_DENIED: 1,
            POSITION_UNAVAILABLE: 2,
            TIMEOUT: 3,
          });
          return;
        }
        success({
          coords: {
            latitude: 35.6619,
            longitude: 139.6987,
            accuracy: 95,
            altitude: null,
            altitudeAccuracy: null,
            heading: null,
            speed: null,
            toJSON: () => ({}),
          },
          timestamp: Date.now(),
          toJSON: () => ({}),
        });
      }
    );
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: { getCurrentPosition },
    });

    render(
      <MapExplorer
        games={GAMES}
        supabaseConfigured={true}
        initialFilters={DEFAULT_INITIAL_FILTERS}
      />
    );

    fireEvent.click(screen.getByTestId('emit-initial-z14'));
    await screen.findByText('venue:12');

    // Select a city and a venue before trying Locate Me
    const searchInput = screen.getByLabelText(/search city, station, or arcade name/i);
    fireEvent.focus(searchInput);
    fireEvent.change(searchInput, { target: { value: 'Tokyo' } });
    fireEvent.click(await screen.findByRole('option', { name: /tokyo, japan/i }));
    expect(screen.getByText('Near Tokyo, Japan')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /focus on map/i }));
    expect(screen.getByRole('region', { name: /venue preview: round1 shibuya/i })).toBeTruthy();
    const flyTargetBeforeLocate = latestMapProps?.flyToTarget;

    // Attempt 1: TIMEOUT -> preserves selected place, selected venue, and map camera
    fireEvent.click(screen.getByRole('button', { name: /locate me/i }));
    const timeoutAlert = await screen.findByRole('alert');
    expect(timeoutAlert.getAttribute('data-error-kind')).toBe('timeout');
    expect(timeoutAlert.textContent).toMatch(/timed out/i);
    expect(screen.getByText('Near Tokyo, Japan')).toBeTruthy();
    expect(screen.getByRole('region', { name: /venue preview: round1 shibuya/i })).toBeTruthy();
    expect(latestMapProps?.flyToTarget).toBe(flyTargetBeforeLocate);
    expect(
      fetchMock.mock.calls.some((call) => String(call[0]).includes('/api/venues/nearby'))
    ).toBe(false);

    // Clicking "Search by city" focuses the city search input directly
    fireEvent.click(within(timeoutAlert).getByRole('button', { name: /search by city/i }));
    expect(document.activeElement).toBe(searchInput);

    // Attempt 2 via Retry: POSITION_UNAVAILABLE -> distinct message, place still preserved
    fireEvent.click(within(timeoutAlert).getByRole('button', { name: /retry/i }));
    const unavailableAlert = await screen.findByRole('alert');
    expect(unavailableAlert.getAttribute('data-error-kind')).toBe('position_unavailable');
    expect(unavailableAlert.getAttribute('data-error-code')).toBe('2');
    expect(unavailableAlert.textContent).toMatch(/location unavailable/i);
    expect(screen.getByText('Near Tokyo, Japan')).toBeTruthy();

    // Attempt 3 via Retry: SUCCESS -> enters nearby mode, clears activePlaceLabel, queries nearby API
    fireEvent.click(within(unavailableAlert).getByRole('button', { name: /retry/i }));
    expect(getCurrentPosition).toHaveBeenCalledTimes(3);
    await waitFor(() => {
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.queryByText('Near Tokyo, Japan')).toBeNull();
      expect(screen.getByRole('button', { name: /explore map/i })).toBeTruthy();
      expect(
        fetchMock.mock.calls.some((call) => String(call[0]).includes('/api/venues/nearby'))
      ).toBe(true);
    });
  });

  it('distinguishes permission denial, keeps selected place intact, and offers Retry and Search by city', async () => {
    const fetchMock = vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/geocode')) {
        return makeJsonResponse({
          results: [{ label: 'Osaka, Japan', lat: 34.6937, lng: 135.5023, countryCode: 'JP' }],
        });
      }
      return makeJsonResponse({
        venues: [TOKYO_VENUES[0]],
        configured: true,
        meta: { count: 1, totalInBounds: 1, truncated: false, limit: 500 },
      });
    });
    global.fetch = fetchMock;

    const getCurrentPosition = vi.fn(
      (_success: PositionCallback, error?: PositionErrorCallback | null) => {
        error?.({
          code: 1,
          message: 'User denied Geolocation',
          PERMISSION_DENIED: 1,
          POSITION_UNAVAILABLE: 2,
          TIMEOUT: 3,
        });
      }
    );
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: { getCurrentPosition },
    });

    render(
      <MapExplorer
        games={GAMES}
        supabaseConfigured={true}
        initialFilters={DEFAULT_INITIAL_FILTERS}
      />
    );

    const searchInput = screen.getByLabelText(/search city, station, or arcade name/i);
    fireEvent.focus(searchInput);
    fireEvent.change(searchInput, { target: { value: 'Osaka' } });
    fireEvent.click(await screen.findByRole('option', { name: /osaka, japan/i }));
    expect(screen.getByText('Near Osaka, Japan')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /locate me/i }));
    const deniedAlert = await screen.findByRole('alert');
    expect(deniedAlert.getAttribute('data-error-kind')).toBe('permission_denied');
    expect(deniedAlert.getAttribute('data-permission-state')).toBe('denied');
    expect(deniedAlert.getAttribute('data-error-code')).toBe('1');
    expect(Number(deniedAlert.getAttribute('data-elapsed-ms'))).toBeGreaterThanOrEqual(0);
    expect(deniedAlert.textContent).toMatch(/permission denied/i);
    expect(within(deniedAlert).getByRole('button', { name: /retry/i })).toBeTruthy();
    expect(within(deniedAlert).getByRole('button', { name: /search by city/i })).toBeTruthy();
    expect(screen.getByText('Near Osaka, Japan')).toBeTruthy();
    expect(
      fetchMock.mock.calls.some((call) => String(call[0]).includes('/api/venues/nearby'))
    ).toBe(false);
  });

  it('ignores stale geolocation callbacks after a newer request, manual place selection, or unmount', async () => {
    const pendingRequests: Array<{
      success: PositionCallback;
      error?: PositionErrorCallback | null;
    }> = [];
    const getCurrentPosition = vi.fn(
      (success: PositionCallback, error?: PositionErrorCallback | null) => {
        pendingRequests.push({ success, error });
      }
    );
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: { getCurrentPosition },
    });

    const fetchMock = vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/geocode')) {
        return makeJsonResponse({
          results: [{ label: 'Seoul, South Korea', lat: 37.5665, lng: 126.978, countryCode: 'KR' }],
        });
      }
      return makeJsonResponse({
        venues: [TOKYO_VENUES[0]],
        configured: true,
        meta: { count: 1, totalInBounds: 1, truncated: false, limit: 500 },
      });
    });
    global.fetch = fetchMock;

    const { unmount } = render(
      <MapExplorer
        games={GAMES}
        supabaseConfigured={true}
        initialFilters={DEFAULT_INITIAL_FILTERS}
      />
    );

    // 1. Start Request 1, then manually select a city before Request 1 resolves
    fireEvent.click(screen.getByRole('button', { name: /locate me/i }));
    expect(pendingRequests).toHaveLength(1);
    expect(screen.getByRole('button', { name: /locating/i })).toBeTruthy();

    const searchInput = screen.getByLabelText(/search city, station, or arcade name/i);
    fireEvent.focus(searchInput);
    fireEvent.change(searchInput, { target: { value: 'Seoul' } });
    fireEvent.click(await screen.findByRole('option', { name: /seoul, south korea/i }));
    expect(screen.getByText('Near Seoul, South Korea')).toBeTruthy();

    // Late success from superseded Request 1 must be ignored
    act(() => {
      pendingRequests[0].success({
        coords: {
          latitude: 1.3521,
          longitude: 103.8198,
          accuracy: 50,
          altitude: null,
          altitudeAccuracy: null,
          heading: null,
          speed: null,
          toJSON: () => ({}),
        },
        timestamp: Date.now(),
        toJSON: () => ({}),
      });
    });
    expect(screen.getByText('Near Seoul, South Korea')).toBeTruthy();
    expect(latestMapProps?.userLocation).toBeNull();
    expect(
      fetchMock.mock.calls.some((call) => String(call[0]).includes('/api/venues/nearby'))
    ).toBe(false);

    // 2. Start Request 2, fail it with timeout, Retry into Request 3 -> stale Request 2 callback ignored
    fireEvent.click(screen.getByRole('button', { name: /locate me/i }));
    expect(pendingRequests).toHaveLength(2);
    act(() => {
      pendingRequests[1].error?.({
        code: 3,
        message: 'Timeout',
        PERMISSION_DENIED: 1,
        POSITION_UNAVAILABLE: 2,
        TIMEOUT: 3,
      });
    });
    const alertAfterReq2 = await screen.findByRole('alert');
    fireEvent.click(within(alertAfterReq2).getByRole('button', { name: /retry/i }));
    expect(pendingRequests).toHaveLength(3);

    // Stale late success from Request 2 (Singapore) must NOT override Request 3 (Tokyo)
    act(() => {
      pendingRequests[1].success({
        coords: {
          latitude: 1.3521,
          longitude: 103.8198,
          accuracy: 50,
          altitude: null,
          altitudeAccuracy: null,
          heading: null,
          speed: null,
          toJSON: () => ({}),
        },
        timestamp: Date.now(),
        toJSON: () => ({}),
      });
    });
    expect(latestMapProps?.userLocation).toBeNull();

    // Request 3 succeeds with Tokyo coordinates
    act(() => {
      pendingRequests[2].success({
        coords: {
          latitude: 35.6619,
          longitude: 139.6987,
          accuracy: 60,
          altitude: null,
          altitudeAccuracy: null,
          heading: null,
          speed: null,
          toJSON: () => ({}),
        },
        timestamp: Date.now(),
        toJSON: () => ({}),
      });
    });
    await waitFor(() => {
      expect(latestMapProps?.userLocation).toEqual({
        lat: 35.6619,
        lng: 139.6987,
        accuracyMeters: 60,
      });
    });

    // 3. Start Request 4, unmount before it settles -> late callbacks do nothing and do not throw
    fireEvent.click(screen.getByRole('button', { name: /locate me/i }));
    expect(pendingRequests).toHaveLength(4);
    unmount();

    expect(() => {
      pendingRequests[3].success({
        coords: {
          latitude: 10.7769,
          longitude: 106.7009,
          accuracy: 40,
          altitude: null,
          altitudeAccuracy: null,
          heading: null,
          speed: null,
          toJSON: () => ({}),
        },
        timestamp: Date.now(),
        toJSON: () => ({}),
      });
      pendingRequests[3].error?.({
        code: 2,
        message: 'Unavailable',
        PERMISSION_DENIED: 1,
        POSITION_UNAVAILABLE: 2,
        TIMEOUT: 3,
      });
    }).not.toThrow();
  });

  it('bounds an allowed stalled geolocation request with a watchdog timeout, emits safe diagnostics, and ignores late callbacks', async () => {
    vi.useFakeTimers();
    try {
      const pending: Array<{ success: PositionCallback }> = [];
      const getCurrentPosition = vi.fn((success: PositionCallback) => {
        pending.push({ success });
      });
      Object.defineProperty(navigator, 'geolocation', {
        configurable: true,
        value: { getCurrentPosition },
      });
      Object.defineProperty(navigator, 'permissions', {
        configurable: true,
        value: {
          query: vi.fn().mockResolvedValue({
            state: 'granted' as PermissionState,
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
          }),
        },
      });

      global.fetch = vi.fn().mockResolvedValue(
        makeJsonResponse({
          venues: [TOKYO_VENUES[0]],
          configured: true,
          meta: { count: 1, totalInBounds: 1, truncated: false, limit: 500 },
        })
      );

      render(
        <MapExplorer
          games={GAMES}
          supabaseConfigured={true}
          initialFilters={DEFAULT_INITIAL_FILTERS}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: /locate me/i }));
      expect(pending).toHaveLength(1);
      expect(screen.getByRole('button', { name: /locating/i })).toBeTruthy();

      // Flush permissions.query microtask so the post-grant acquisition watchdog arms
      await act(async () => {
        await Promise.resolve();
      });

      act(() => {
        vi.advanceTimersByTime(9_500);
      });

      const alert = screen.getByRole('alert');
      expect(alert.getAttribute('data-error-kind')).toBe('timeout');
      expect(alert.getAttribute('data-permission-state')).toBe('granted');
      expect(alert.getAttribute('data-error-code')).toBe('3');
      expect(Number(alert.getAttribute('data-elapsed-ms'))).toBeGreaterThanOrEqual(9_500);
      expect(alert.textContent).toMatch(/location timed out/i);
      expect(alert.textContent).toMatch(/Permission:\s*granted\s*·\s*Code:\s*3/i);
      expect(within(alert).getByRole('button', { name: /retry/i })).toBeTruthy();
      expect(within(alert).getByRole('button', { name: /search by city/i })).toBeTruthy();

      // Late browser callback after watchdog fence must be ignored and never leak coordinates
      act(() => {
        pending[0].success({
          coords: {
            latitude: 35.6619,
            longitude: 139.6987,
            accuracy: 50,
            altitude: null,
            altitudeAccuracy: null,
            heading: null,
            speed: null,
            toJSON: () => ({}),
          },
          timestamp: Date.now(),
          toJSON: () => ({}),
        });
      });
      expect(latestMapProps?.userLocation).toBeNull();
      expect(alert.textContent).not.toContain('35.6619');
      expect(alert.textContent).not.toContain('139.6987');
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not time out while awaiting a delayed permission prompt, then succeeds or times out only after permission is granted', async () => {
    vi.useFakeTimers();
    try {
      const pending: Array<{
        success: PositionCallback;
        error?: PositionErrorCallback | null;
      }> = [];
      const getCurrentPosition = vi.fn(
        (success: PositionCallback, error?: PositionErrorCallback | null) => {
          pending.push({ success, error });
        }
      );
      Object.defineProperty(navigator, 'geolocation', {
        configurable: true,
        value: { getCurrentPosition },
      });

      const listeners = new Set<() => void>();
      const permissionStatus: {
        state: PermissionState;
        addEventListener: (type: string, cb: () => void) => void;
        removeEventListener: (type: string, cb: () => void) => void;
      } = {
        state: 'prompt',
        addEventListener: (_type, cb) => listeners.add(cb),
        removeEventListener: (_type, cb) => listeners.delete(cb),
      };
      const transitionPermission = (next: PermissionState) => {
        permissionStatus.state = next;
        for (const cb of [...listeners]) cb();
      };

      Object.defineProperty(navigator, 'permissions', {
        configurable: true,
        value: {
          query: vi.fn().mockResolvedValue(permissionStatus),
        },
      });

      const fetchMock = vi.fn().mockResolvedValue(
        makeJsonResponse({
          venues: [TOKYO_VENUES[0]],
          configured: true,
          meta: { count: 1, totalInBounds: 1, truncated: false, limit: 500 },
        })
      );
      global.fetch = fetchMock;

      render(
        <MapExplorer
          games={GAMES}
          supabaseConfigured={true}
          initialFilters={DEFAULT_INITIAL_FILTERS}
        />
      );

      // 1. User clicks Locate Me while permission is in 'prompt'
      fireEvent.click(screen.getByRole('button', { name: /locate me/i }));
      await act(async () => {
        await Promise.resolve();
      });
      expect(screen.getByText(/waiting for browser location permission/i)).toBeTruthy();

      // 20s pass while user reads browser prompt -> MUST NOT fire false acquisition timeout
      act(() => {
        vi.advanceTimersByTime(20_000);
      });
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.getByRole('button', { name: /locating/i })).toBeTruthy();

      // User clicks Allow after 20s -> permission transitions to 'granted' and position arrives cleanly
      act(() => {
        transitionPermission('granted');
      });
      expect(screen.queryByText(/waiting for browser location permission/i)).toBeNull();

      act(() => {
        vi.advanceTimersByTime(1_200);
        pending[0].success({
          coords: {
            latitude: 35.6619,
            longitude: 139.6987,
            accuracy: 80,
            altitude: null,
            altitudeAccuracy: null,
            heading: null,
            speed: null,
            toJSON: () => ({}),
          },
          timestamp: Date.now(),
          toJSON: () => ({}),
        });
      });

      expect(screen.queryByRole('alert')).toBeNull();
      expect(latestMapProps?.userLocation).toEqual({
        lat: 35.6619,
        lng: 139.6987,
        accuracyMeters: 80,
      });

      // 2. Second attempt: delayed prompt (15s) -> user grants -> allowed acquisition stalls 9.5s -> watchdog fires timeout
      permissionStatus.state = 'prompt';
      fireEvent.click(screen.getByRole('button', { name: /locate me/i }));
      await act(async () => {
        await Promise.resolve();
      });

      act(() => {
        vi.advanceTimersByTime(15_000);
      });
      expect(screen.queryByRole('alert')).toBeNull();

      act(() => {
        transitionPermission('granted');
      });
      act(() => {
        vi.advanceTimersByTime(9_499);
      });
      expect(screen.queryByRole('alert')).toBeNull();

      act(() => {
        vi.advanceTimersByTime(1);
      });
      const alert = screen.getByRole('alert');
      expect(alert.getAttribute('data-error-kind')).toBe('timeout');
      expect(alert.getAttribute('data-permission-state')).toBe('granted');
      expect(alert.getAttribute('data-error-code')).toBe('3');
      // Elapsed time measures post-grant acquisition (9.5s), not the 15s prompt wait
      expect(Number(alert.getAttribute('data-elapsed-ms'))).toBe(9_500);
      expect(listeners.size).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('handles delayed permission denial and OS-blocked granted denial without firing acquisition timeout', async () => {
    vi.useFakeTimers();
    try {
      const pending: Array<{
        success: PositionCallback;
        error?: PositionErrorCallback | null;
      }> = [];
      const getCurrentPosition = vi.fn(
        (success: PositionCallback, error?: PositionErrorCallback | null) => {
          pending.push({ success, error });
        }
      );
      Object.defineProperty(navigator, 'geolocation', {
        configurable: true,
        value: { getCurrentPosition },
      });

      const listeners = new Set<() => void>();
      const permissionStatus: {
        state: PermissionState;
        addEventListener: (type: string, cb: () => void) => void;
        removeEventListener: (type: string, cb: () => void) => void;
      } = {
        state: 'prompt',
        addEventListener: (_type, cb) => listeners.add(cb),
        removeEventListener: (_type, cb) => listeners.delete(cb),
      };

      Object.defineProperty(navigator, 'permissions', {
        configurable: true,
        value: {
          query: vi.fn().mockResolvedValue(permissionStatus),
        },
      });

      global.fetch = vi.fn().mockResolvedValue(
        makeJsonResponse({
          venues: [TOKYO_VENUES[0]],
          configured: true,
          meta: { count: 1, totalInBounds: 1, truncated: false, limit: 500 },
        })
      );

      render(
        <MapExplorer
          games={GAMES}
          supabaseConfigured={true}
          initialFilters={DEFAULT_INITIAL_FILTERS}
        />
      );

      // 1. User sits on prompt for 12s then clicks Block -> reports permission_denied (never timeout)
      fireEvent.click(screen.getByRole('button', { name: /locate me/i }));
      await act(async () => {
        await Promise.resolve();
      });

      act(() => {
        vi.advanceTimersByTime(12_000);
      });
      expect(screen.queryByRole('alert')).toBeNull();

      act(() => {
        permissionStatus.state = 'denied';
        for (const cb of [...listeners]) cb();
        pending[0].error?.({
          code: 1,
          message: 'User denied Geolocation',
          PERMISSION_DENIED: 1,
          POSITION_UNAVAILABLE: 2,
          TIMEOUT: 3,
        });
      });

      const deniedAlert = screen.getByRole('alert');
      expect(deniedAlert.getAttribute('data-error-kind')).toBe('permission_denied');
      expect(deniedAlert.getAttribute('data-permission-state')).toBe('denied');
      expect(deniedAlert.getAttribute('data-error-code')).toBe('1');
      expect(Number(deniedAlert.getAttribute('data-elapsed-ms'))).toBe(12_000);
      expect(listeners.size).toBe(0);

      // 2. Browser permission is 'granted' while OS location service denies with code 1 -> surfaces Permission: granted · Code: 1
      permissionStatus.state = 'granted';
      fireEvent.click(within(deniedAlert).getByRole('button', { name: /retry/i }));
      await act(async () => {
        await Promise.resolve();
      });

      act(() => {
        vi.advanceTimersByTime(350);
        pending[1].error?.({
          code: 1,
          message: 'OS location disabled',
          PERMISSION_DENIED: 1,
          POSITION_UNAVAILABLE: 2,
          TIMEOUT: 3,
        });
      });

      const osDeniedAlert = screen.getByRole('alert');
      expect(osDeniedAlert.getAttribute('data-error-kind')).toBe('permission_denied');
      expect(osDeniedAlert.getAttribute('data-permission-state')).toBe('granted');
      expect(osDeniedAlert.getAttribute('data-error-code')).toBe('1');
      expect(Number(osDeniedAlert.getAttribute('data-elapsed-ms'))).toBe(350);
      expect(osDeniedAlert.textContent).toMatch(/Permission:\s*granted\s*·\s*Code:\s*1\s*·\s*350ms/i);
    } finally {
      vi.useRealTimers();
    }
  });

  it('ignores delayed Locate Me success after selecting a venue from a map marker, venue list, or cluster', async () => {
    const pendingSuccessCallbacks: PositionCallback[] = [];
    const getCurrentPosition = vi.fn((success: PositionCallback) => {
      pendingSuccessCallbacks.push(success);
    });
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: { getCurrentPosition },
    });

    const fetchMock = vi.fn().mockResolvedValue(
      makeJsonResponse({
        venues: TOKYO_VENUES,
        configured: true,
        meta: { count: TOKYO_VENUES.length, totalInBounds: TOKYO_VENUES.length, truncated: false, limit: 500 },
      })
    );
    global.fetch = fetchMock;

    const deliverDelayedLocation = (cb: PositionCallback) => {
      act(() => {
        cb({
          coords: {
            latitude: 1.3521,
            longitude: 103.8198,
            accuracy: 45,
            altitude: null,
            altitudeAccuracy: null,
            heading: null,
            speed: null,
            toJSON: () => ({}),
          },
          timestamp: Date.now(),
          toJSON: () => ({}),
        });
      });
    };

    render(
      <MapExplorer
        games={GAMES}
        supabaseConfigured={true}
        initialFilters={DEFAULT_INITIAL_FILTERS}
      />
    );

    // 1. Selecting a venue from a map marker invalidates a pending Locate Me request
    fireEvent.click(screen.getByTestId('emit-initial-z14'));
    const markerBtn = await screen.findByTestId(`marker-venue:${TOKYO_VENUES[0].id}`);

    fireEvent.click(screen.getByRole('button', { name: /locate me/i }));
    expect(pendingSuccessCallbacks).toHaveLength(1);
    expect(screen.getByRole('button', { name: /locating/i })).toBeTruthy();

    fireEvent.click(markerBtn);
    const markerFlyTarget = latestMapProps?.flyToTarget;
    expect(latestMapProps?.selectedMarkerId).toBe(`venue:${TOKYO_VENUES[0].id}`);
    expect(markerFlyTarget).toMatchObject({
      lat: TOKYO_VENUES[0].lat,
      lng: TOKYO_VENUES[0].lng,
      minZoom: 14.5,
    });

    deliverDelayedLocation(pendingSuccessCallbacks[0]);
    expect(latestMapProps?.selectedMarkerId).toBe(`venue:${TOKYO_VENUES[0].id}`);
    expect(latestMapProps?.flyToTarget).toBe(markerFlyTarget);
    expect(screen.getByRole('region', { name: /venue preview: round1 shibuya/i })).toBeTruthy();
    expect(latestMapProps?.userLocation).toBeNull();
    expect(
      fetchMock.mock.calls.some((call) => String(call[0]).includes('/api/venues/nearby'))
    ).toBe(false);

    // 2. Selecting a venue from the venue list invalidates a pending Locate Me request
    fireEvent.click(screen.getByRole('button', { name: /locate me/i }));
    expect(pendingSuccessCallbacks).toHaveLength(2);

    fireEvent.click(screen.getByRole('button', { name: /select gigo shibuya/i }));
    const listFlyTarget = latestMapProps?.flyToTarget;
    expect(latestMapProps?.selectedMarkerId).toBe(`venue:${TOKYO_VENUES[1].id}`);
    expect(listFlyTarget).toMatchObject({
      lat: TOKYO_VENUES[1].lat,
      lng: TOKYO_VENUES[1].lng,
      minZoom: 14.5,
    });

    deliverDelayedLocation(pendingSuccessCallbacks[1]);
    expect(latestMapProps?.selectedMarkerId).toBe(`venue:${TOKYO_VENUES[1].id}`);
    expect(latestMapProps?.flyToTarget).toBe(listFlyTarget);
    expect(screen.getByRole('region', { name: /venue preview: gigo shibuya/i })).toBeTruthy();
    expect(latestMapProps?.userLocation).toBeNull();
    expect(
      fetchMock.mock.calls.some((call) => String(call[0]).includes('/api/venues/nearby'))
    ).toBe(false);

    // 3. Selecting a venue from a cluster invalidates a pending Locate Me request
    fireEvent.click(screen.getByTestId('emit-initial-z8'));
    const clusterBtn = await screen.findByText('cluster:48');
    fireEvent.click(clusterBtn);
    const clusterPreview = screen.getByRole('region', { name: /cluster preview/i });

    fireEvent.click(screen.getByRole('button', { name: /locate me/i }));
    expect(pendingSuccessCallbacks).toHaveLength(3);

    fireEvent.click(within(clusterPreview).getByRole('button', { name: /taito hey akihabara/i }));
    const clusterVenueFlyTarget = latestMapProps?.flyToTarget;
    expect(latestMapProps?.selectedMarkerId).toBe(`venue:${TOKYO_VENUES[2].id}`);
    expect(clusterVenueFlyTarget).toMatchObject({
      lat: TOKYO_VENUES[2].lat,
      lng: TOKYO_VENUES[2].lng,
      minZoom: 15,
    });

    deliverDelayedLocation(pendingSuccessCallbacks[2]);
    expect(latestMapProps?.selectedMarkerId).toBe(`venue:${TOKYO_VENUES[2].id}`);
    expect(latestMapProps?.flyToTarget).toBe(clusterVenueFlyTarget);
    expect(
      screen.getByRole('region', { name: /venue preview: taito hey akihabara/i })
    ).toBeTruthy();
    expect(latestMapProps?.userLocation).toBeNull();
    expect(
      fetchMock.mock.calls.some((call) => String(call[0]).includes('/api/venues/nearby'))
    ).toBe(false);
  });
});
