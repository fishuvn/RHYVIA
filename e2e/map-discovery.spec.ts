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
});
