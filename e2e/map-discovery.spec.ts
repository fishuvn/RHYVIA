import { test, expect, type Page } from '@playwright/test';

const MOCK_VENUES = [
  {
    id: '00000000-0000-4000-8000-000000000101',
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
    total_cabinet_count: 10,
    inventory_status: 'confirmed',
    games: [
      {
        slug: 'maimai-dx',
        name: 'maimai DX',
        short_name: 'maimai',
        accent_color: '#2563eb',
        cabinet_count: 6,
        working_count: 6,
      },
      {
        slug: 'chunithm',
        name: 'CHUNITHM',
        short_name: 'CHUNITHM',
        accent_color: '#eab308',
        cabinet_count: 4,
        working_count: 4,
      },
    ],
    open_reports_count: 0,
  },
  {
    id: '00000000-0000-4000-8000-000000000102',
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
    total_cabinet_count: 6,
    inventory_status: 'confirmed',
    games: [
      {
        slug: 'maimai-dx',
        name: 'maimai DX',
        short_name: 'maimai',
        accent_color: '#2563eb',
        cabinet_count: 6,
        working_count: 5,
      },
    ],
    open_reports_count: 1,
  },
  {
    id: '00000000-0000-4000-8000-000000000103',
    slug: 'verified-zero-osaka',
    name: 'Verified Zero Osaka',
    address: '1-1 Namba',
    city: 'Osaka',
    region: 'Osaka',
    country_code: 'JP',
    lat: 34.6669,
    lng: 135.5005,
    status: 'active',
    is_verified: true,
    verified_at: '2026-11-01T00:00:00Z',
    last_inventory_confirmed_at: null,
    total_cabinet_count: 0,
    inventory_status: 'zero_confirmed',
    games: [],
    open_reports_count: 0,
  },
  {
    id: '00000000-0000-4000-8000-000000000104',
    slug: 'unconfirmed-seoul',
    name: 'Unconfirmed Seoul Arcade',
    address: '100 Hongdae-ro',
    city: 'Seoul',
    region: 'Seoul',
    country_code: 'KR',
    lat: 37.5563,
    lng: 126.9236,
    status: 'active',
    is_verified: false,
    verified_at: null,
    last_inventory_confirmed_at: null,
    total_cabinet_count: 0,
    inventory_status: 'unknown',
    games: [],
    open_reports_count: 0,
  },
  {
    id: '00000000-0000-4000-8000-000000000105',
    slug: 'akiba-tower-3f',
    name: 'Akiba Tower 3F',
    address: '1-11-11 Sotokanda 3F',
    city: 'Tokyo',
    region: 'Tokyo',
    country_code: 'JP',
    lat: 35.6984,
    lng: 139.7731,
    status: 'active',
    is_verified: true,
    verified_at: '2026-10-20T00:00:00Z',
    last_inventory_confirmed_at: '2026-11-25T10:00:00Z',
    total_cabinet_count: 5,
    inventory_status: 'confirmed',
    games: [
      {
        slug: 'sound-voltex',
        name: 'SOUND VOLTEX',
        short_name: 'SDVX',
        accent_color: '#ec4899',
        cabinet_count: 5,
        working_count: 5,
      },
    ],
    open_reports_count: 0,
  },
  {
    id: '00000000-0000-4000-8000-000000000106',
    slug: 'akiba-tower-4f',
    name: 'Akiba Tower 4F',
    address: '1-11-11 Sotokanda 4F',
    city: 'Tokyo',
    region: 'Tokyo',
    country_code: 'JP',
    lat: 35.6984,
    lng: 139.7731,
    status: 'active',
    is_verified: true,
    verified_at: '2026-10-20T00:00:00Z',
    last_inventory_confirmed_at: '2026-11-25T10:00:00Z',
    total_cabinet_count: 3,
    inventory_status: 'confirmed',
    games: [
      {
        slug: 'sound-voltex',
        name: 'SOUND VOLTEX',
        short_name: 'SDVX',
        accent_color: '#ec4899',
        cabinet_count: 3,
        working_count: 3,
      },
    ],
    open_reports_count: 0,
  },
];

async function installVenueApiMocks(page: Page, options?: { truncated?: boolean }) {
  const boundsRequests: string[] = [];

  await page.route('**/api/venues/bounds**', async (route) => {
    const reqUrl = route.request().url();
    boundsRequests.push(reqUrl);
    const parsed = new URL(reqUrl);
    const gamesParam = parsed.searchParams.get('games');
    const gameSlugs = gamesParam
      ? gamesParam
          .split(',')
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean)
      : [];

    const filtered =
      gameSlugs.length === 0
        ? MOCK_VENUES
        : MOCK_VENUES.filter((v) => v.games.some((g) => gameSlugs.includes(g.slug)));

    const truncated = Boolean(options?.truncated && gameSlugs.length === 0);
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: {
        'Cache-Control': 'public, s-maxage=30, stale-while-revalidate=120',
      },
      body: JSON.stringify({
        venues: filtered,
        configured: true,
        meta: {
          count: filtered.length,
          totalInBounds: truncated ? 620 : filtered.length,
          truncated,
          limit: 500,
        },
      }),
    });
  });

  await page.route('**/api/venues/*', async (route) => {
    const reqUrl = route.request().url();
    if (reqUrl.includes('/bounds') || reqUrl.includes('/nearby')) {
      await route.fallback();
      return;
    }
    const slug = decodeURIComponent(reqUrl.split('/api/venues/')[1]?.split('?')[0] ?? '');
    const venue = MOCK_VENUES.find((v) => v.slug === slug) ?? MOCK_VENUES[0];
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        configured: true,
        venue: {
          ...venue,
          hours_text: 'Daily 10:00–23:30',
          website_url: null,
          notes: 'Mocked detail for Chromium E2E',
          updated_at: '2026-11-29T18:45:00Z',
          working_cabinet_count: venue.games.reduce((sum, g) => sum + g.working_count, 0),
          open_high_severity_reports_count: venue.open_reports_count,
        },
        games: venue.games,
        cabinets: venue.games.map((g, idx) => ({
          id: `cab-${venue.slug}-${idx}`,
          label: `${g.short_name} #1`,
          version_edition: 'Latest',
          payment_type: 'coins',
          price_amount: 100,
          price_currency: 'JPY',
          condition: 'working',
          condition_note: null,
          last_confirmed_at: venue.last_inventory_confirmed_at,
          open_reports_count: 0,
          has_high_severity_report: false,
          is_working: true,
          game: {
            slug: g.slug,
            name: g.name,
            short_name: g.short_name,
            publisher: 'RHYVIA Test',
            accent_color: g.accent_color,
          },
        })),
        photos: [],
      }),
    });
  });

  return { boundsRequests };
}

test.describe('RHYVIA Web Map Discovery (Real Chromium + MapLibre GL)', () => {
  test('initializes MapLibre GL with live OpenFreeMap tiles, cabinet markers, clusters, truncation, filters, Search This Area, and keyboard a11y', async ({
    page,
  }) => {
    const tileResponses: number[] = [];
    page.on('response', (res) => {
      if (res.url().includes('tiles.openfreemap.org')) {
        tileResponses.push(res.status());
      }
    });

    const { boundsRequests } = await installVenueApiMocks(page, { truncated: true });

    await page.goto('/map', { waitUntil: 'domcontentloaded' });

    // 1. MapLibre GL canvas initializes and attribution control renders
    const canvas = page.locator('.maplibregl-canvas');
    await expect(canvas).toBeVisible();
    const box = await canvas.boundingBox();
    expect(box?.width ?? 0).toBeGreaterThan(300);
    expect(box?.height ?? 0).toBeGreaterThan(300);

    await expect(page.locator('.maplibregl-ctrl-attrib')).toBeVisible();
    await expect(page.getByText('Loading map tiles...')).toBeHidden();

    // 2. Live OpenFreeMap style / vector tile responses loaded
    expect(tileResponses.some((code) => code === 200)).toBe(true);

    // 3. Synchronized totals, verified-zero ('0'), unknown ('?'), and truncation warning
    await expect(
      page
        .getByRole('complementary', { name: 'Arcade search and filters' })
        .getByText('24', { exact: true })
    ).toBeVisible();
    await expect(page.getByText(/Showing\s+6\s+of\s+620\s+venues in this area/i)).toBeVisible();

    await expect(page.getByRole('button', { name: /Select Verified Zero Osaka, Moderator verified: 0 cabinets/i })).toBeVisible();
    await expect(page.getByRole('button', { name: /Select Unconfirmed Seoul Arcade, Inventory unconfirmed/i })).toBeVisible();

    // 4. Cabinet-aware cluster selector chip is keyboard-accessible and opens ClusterPreviewCard
    const clusterChip = page.getByRole('button', { name: /Inspect cluster:/i }).first();
    await expect(clusterChip).toBeVisible();
    await clusterChip.focus();
    await page.keyboard.press('Enter');

    const clusterPreview = page.getByRole('region', { name: /Cluster preview:/i });
    await expect(clusterPreview).toBeVisible();
    await expect(clusterPreview.getByText(/More venues exist in this area \(620 total\)/i)).toBeVisible();

    // 5. Escape closes cluster preview (keyboard a11y)
    await page.keyboard.press('Escape');
    await expect(clusterPreview).toBeHidden();

    // 6. Re-open cluster and trigger "Zoom into cluster"
    await clusterChip.click();
    await expect(clusterPreview).toBeVisible();
    await page.getByRole('button', { name: /Zoom into cluster/i }).click();

    // 7. Filter by SDVX -> only co-located Akiba Tower 3F + 4F remain -> co-located cluster picker
    await page.getByRole('button', { name: 'SDVX', exact: true }).click();
    await expect(page).toHaveURL(/games=sound-voltex/);
    await expect(page.getByText('Akiba Tower 3F')).toBeVisible();
    await expect(page.getByText('Akiba Tower 4F')).toBeVisible();
    await expect(page.getByText('Round1 Shibuya')).toBeHidden();

    const colocatedChip = page.getByRole('button', { name: /Inspect cluster:/i }).first();
    await expect(colocatedChip).toBeVisible();
    await colocatedChip.click();
    await expect(page.getByText('Co-located venues')).toBeVisible();

    // Select a venue from inside the co-located cluster picker -> opens VenuePreviewCard with lazy detail fetch
    await clusterPreview.getByRole('button', { name: /Akiba Tower 3F/i }).click();
    await page.getByRole('button', { name: /Quick cabinet & hours details/i }).click();
    await expect(page.getByText(/SDVX #1/)).toBeVisible();
    await page.keyboard.press('Escape');

    // 8. Clear filter and drag/pan canvas -> "Search this area" button appears and refetches bounds
    await page.getByRole('button', { name: /Remove .* filter/i }).click();
    const requestsBeforePan = boundsRequests.length;

    const canvasBox = await canvas.boundingBox();
    expect(canvasBox).not.toBeNull();
    if (canvasBox) {
      const startX = canvasBox.x + canvasBox.width * 0.55;
      const startY = canvasBox.y + canvasBox.height * 0.45;
      await page.mouse.move(startX, startY);
      await page.mouse.down();
      await page.mouse.move(startX + 120, startY + 60, { steps: 10 });
      await page.mouse.up();
    }

    const searchAreaBtn = page.getByRole('button', { name: /Search this area/i });
    await expect(searchAreaBtn).toBeVisible();
    await searchAreaBtn.click();
    await expect.poll(() => boundsRequests.length).toBeGreaterThan(requestsBeforePan);
  });

  test('renders accessible WebGL-disabled fallback while keeping venue list and cabinet counts functional', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      const origGetContext = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function patchedGetContext(
        this: HTMLCanvasElement,
        contextId: string,
        ...args: unknown[]
      ) {
        if (
          contextId === 'webgl' ||
          contextId === 'webgl2' ||
          contextId === 'experimental-webgl'
        ) {
          return null;
        }
        return (origGetContext as (...a: unknown[]) => unknown).call(this, contextId, ...args);
      } as typeof HTMLCanvasElement.prototype.getContext;
    });

    await installVenueApiMocks(page, { truncated: false });

    await page.goto('/map', { waitUntil: 'domcontentloaded' });

    await expect(page.getByRole('region', { name: 'Map canvas fallback' })).toBeVisible();
    await expect(page.getByText('Interactive map unavailable on this browser')).toBeVisible();
    await expect(page.getByText('Round1 Shibuya')).toBeVisible();
    await expect(page.getByText('Verified Zero Osaka')).toBeVisible();
    await expect(page.getByText('Unconfirmed Seoul Arcade')).toBeVisible();
  });

  test('supports desktop Locate Me with standard accuracy, preserves geolocation=(self), and handles timeout/retry, permission denial, and stale callbacks', async ({
    browser,
  }) => {
    // 1. Simulated desktop location success: standard accuracy, nearby query, no URL/storage coordinate leak
    {
      const context = await browser.newContext({
        permissions: ['geolocation'],
        geolocation: { latitude: 35.6619, longitude: 139.6987, accuracy: 80 },
      });
      const page = await context.newPage();
      await installVenueApiMocks(page, { truncated: false });

      const nearbyRequests: string[] = [];
      await page.route('**/api/venues/nearby**', async (route) => {
        nearbyRequests.push(route.request().url());
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            venues: [MOCK_VENUES[0], MOCK_VENUES[1]],
            configured: true,
            meta: { count: 2 },
          }),
        });
      });

      await page.addInitScript(() => {
        const orig = navigator.geolocation.getCurrentPosition.bind(navigator.geolocation);
        (window as unknown as { __geoOpts?: Array<PositionOptions | undefined> }).__geoOpts = [];
        navigator.geolocation.getCurrentPosition = (success, error, options) => {
          (window as unknown as { __geoOpts?: Array<PositionOptions | undefined> }).__geoOpts?.push(
            options
          );
          return orig(success, error, options);
        };
      });

      const response = await page.goto('/map', { waitUntil: 'domcontentloaded' });
      expect(response?.headers()['permissions-policy']).toContain('geolocation=(self)');

      await page.getByRole('button', { name: 'Locate Me', exact: true }).click();
      await expect(page.getByRole('button', { name: 'Explore map' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Return to my location' })).toBeVisible();
      await expect.poll(() => nearbyRequests.length).toBeGreaterThanOrEqual(1);

      const recordedOpts = await page.evaluate(
        () => (window as unknown as { __geoOpts?: Array<PositionOptions | undefined> }).__geoOpts
      );
      expect(recordedOpts).toHaveLength(1);
      expect(recordedOpts?.[0]).toMatchObject({
        enableHighAccuracy: false,
        maximumAge: 300_000,
        timeout: 8_000,
      });

      expect(page.url()).not.toContain('35.6619');
      expect(page.url()).not.toContain('139.6987');
      const storedSession = await page.evaluate(() => JSON.stringify(window.sessionStorage));
      expect(storedSession).not.toContain('35.6619');
      expect(storedSession).not.toContain('139.6987');

      await context.close();
    }

    // 2. Timeout -> preserves selected city -> Retry recovers; plus permission denial & city search focus
    {
      const context = await browser.newContext();
      const page = await context.newPage();
      await installVenueApiMocks(page, { truncated: false });

      await page.route('**/api/geocode**', async (route) => {
        const q = new URL(route.request().url()).searchParams.get('q') ?? '';
        const results = q.toLowerCase().includes('osaka')
          ? [{ label: 'Osaka, Japan', lat: 34.6937, lng: 135.5023, countryCode: 'JP' }]
          : [{ label: 'Tokyo, Japan', lat: 35.6762, lng: 139.6503, countryCode: 'JP' }];
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ results }),
        });
      });

      const nearbyRequests: string[] = [];
      await page.route('**/api/venues/nearby**', async (route) => {
        nearbyRequests.push(route.request().url());
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            venues: [MOCK_VENUES[0]],
            configured: true,
            meta: { count: 1 },
          }),
        });
      });

      await page.addInitScript(() => {
        let attempt = 0;
        const win = window as unknown as {
          __fireStaleLocateSuccess?: () => void;
        };
        const mockGeo: Geolocation = {
          getCurrentPosition(success, error) {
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
                code: 1,
                message: 'User denied Geolocation',
                PERMISSION_DENIED: 1,
                POSITION_UNAVAILABLE: 2,
                TIMEOUT: 3,
              });
              return;
            }
            if (attempt === 3) {
              // Hold callback so manual place selection can supersede this request
              win.__fireStaleLocateSuccess = () => {
                success({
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
              };
              return;
            }
            success({
              coords: {
                latitude: 35.6619,
                longitude: 139.6987,
                accuracy: 75,
                altitude: null,
                altitudeAccuracy: null,
                heading: null,
                speed: null,
                toJSON: () => ({}),
              },
              timestamp: Date.now(),
              toJSON: () => ({}),
            });
          },
          watchPosition: () => 0,
          clearWatch: () => {},
        };
        Object.defineProperty(navigator, 'geolocation', {
          configurable: true,
          value: mockGeo,
        });
      });

      await page.goto('/map', { waitUntil: 'domcontentloaded' });

      // Select Tokyo first so we verify failure preserves selected place
      const searchBox = page.getByLabel(/Search city, station, or arcade name/i);
      await searchBox.fill('Tokyo');
      await page.getByRole('option', { name: /Tokyo, Japan/i }).click();
      await expect(page.getByText('Near Tokyo, Japan')).toBeVisible();

      // Attempt 1: Timeout preserves Tokyo, surfaces safe diagnostics, and offers Retry + Search by city
      await page.getByRole('button', { name: 'Locate Me', exact: true }).click();
      const alert = page.locator('[role="alert"][data-error-kind]');
      await expect(alert).toHaveAttribute('data-error-kind', 'timeout');
      await expect(alert).toHaveAttribute('data-error-code', '3');
      await expect(alert).toHaveAttribute('data-elapsed-ms', /^\d+$/);
      await expect(page.getByText('Near Tokyo, Japan')).toBeVisible();

      await alert.getByRole('button', { name: 'Search by city' }).click();
      await expect(searchBox).toBeFocused();

      // Attempt 2 via Retry: Permission denied shows distinct alert + safe diagnostics and preserves Tokyo
      await alert.getByRole('button', { name: 'Retry' }).click();
      await expect(alert).toHaveAttribute('data-error-kind', 'permission_denied');
      await expect(alert).toHaveAttribute('data-error-code', '1');
      await expect(alert).toHaveAttribute('data-permission-state', /denied|prompt|granted|unavailable/);
      await expect(page.getByText('Near Tokyo, Japan')).toBeVisible();
      expect(nearbyRequests).toHaveLength(0);

      // Attempt 3 via Retry: Pending request superseded by manual city selection -> late callback ignored
      await alert.getByRole('button', { name: 'Retry' }).click();
      await expect(page.getByRole('button', { name: 'Locating...' })).toBeVisible();
      await searchBox.fill('Osaka');
      await page.getByRole('option', { name: /Osaka, Japan/i }).click();
      await expect(page.getByText('Near Osaka, Japan')).toBeVisible();
      await page.evaluate(() => {
        (window as unknown as { __fireStaleLocateSuccess?: () => void }).__fireStaleLocateSuccess?.();
      });
      await expect(page.getByText('Near Osaka, Japan')).toBeVisible();
      expect(nearbyRequests).toHaveLength(0);

      // Attempt 4: Fresh Locate Me succeeds and transitions to nearby mode
      await page.getByRole('button', { name: 'Locate Me', exact: true }).click();
      await expect(alert).toBeHidden();
      await expect(page.getByRole('button', { name: 'Explore map' })).toBeVisible();
      await expect.poll(() => nearbyRequests.length).toBeGreaterThanOrEqual(1);

      await context.close();
    }
  });
});
