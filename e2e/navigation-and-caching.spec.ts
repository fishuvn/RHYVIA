import { test, expect, type Page } from '@playwright/test';
import {
  HIDDEN_MOD_THREAD_TITLE,
  MOCK_BOUNDS_VENUES,
  MOCK_SONG_TITLE,
  PUBLIC_THREAD_TITLE,
  startMockAppEnvironment,
  type MockAppEnvironment,
} from './helpers/mock-supabase-server';

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? Number(((sorted[mid - 1] + sorted[mid]) / 2).toFixed(1))
    : Number(sorted[mid].toFixed(1));
}

function average(values: number[]): number {
  if (values.length === 0) return 0;
  const sum = values.reduce((acc, v) => acc + v, 0);
  return Number((sum / values.length).toFixed(1));
}

interface NavTimingProbeResult {
  feedbackMs: number | null;
  progressBarMs: number | null;
  shellMs: number | null;
}

async function armNavTimingProbe(page: Page): Promise<void> {
  await page.evaluate(() => {
    const win = window as unknown as {
      __rhyviaNavProbe?: {
        start: number;
        clickAt: number | null;
        feedbackAt: number | null;
        progressBarAt: number | null;
        shellAt: number | null;
        observer: MutationObserver;
        onClick: () => void;
      };
    };

    if (win.__rhyviaNavProbe?.observer) {
      win.__rhyviaNavProbe.observer.disconnect();
      window.removeEventListener('click', win.__rhyviaNavProbe.onClick, true);
    }

    const state = {
      start: performance.now(),
      clickAt: null as number | null,
      feedbackAt: null as number | null,
      progressBarAt: null as number | null,
      shellAt: null as number | null,
      observer: null as unknown as MutationObserver,
      onClick: () => {},
    };

    // Anchor timing at the actual browser click event (capture phase) rather than
    // before Playwright CDP actionability/IPC overhead so click-to-feedback measures
    // real client responsiveness deterministically on slower CI runners.
    state.onClick = () => {
      if (state.clickAt === null) {
        state.clickAt = performance.now();
      }
    };
    window.addEventListener('click', state.onClick, { capture: true, once: true });

    const inspect = () => {
      const now = performance.now();
      if (
        state.feedbackAt === null &&
        (document.querySelector('[data-nav-pending-target="true"]') !== null ||
          document.querySelector('[data-nav-pending="true"]') !== null ||
          document.querySelector('[data-link-status-pending="true"]') !== null)
      ) {
        state.feedbackAt = now;
      }
      if (
        state.progressBarAt === null &&
        document.querySelector('[data-testid="nav-progress-bar"]') !== null
      ) {
        state.progressBarAt = now;
      }
      if (
        state.shellAt === null &&
        document.querySelector('[data-testid="route-loading-shell"]') !== null
      ) {
        state.shellAt = now;
      }
    };

    const observer = new MutationObserver(() => {
      inspect();
    });
    observer.observe(document.documentElement, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: [
        'data-nav-pending-target',
        'data-nav-pending',
        'data-link-status-pending',
        'data-testid',
      ],
    });
    state.observer = observer;
    win.__rhyviaNavProbe = state;
  });
}

async function readNavTimingProbe(page: Page): Promise<NavTimingProbeResult> {
  return page.evaluate(() => {
    const win = window as unknown as {
      __rhyviaNavProbe?: {
        start: number;
        clickAt: number | null;
        feedbackAt: number | null;
        progressBarAt: number | null;
        shellAt: number | null;
        observer: MutationObserver;
        onClick: () => void;
      };
    };
    const probe = win.__rhyviaNavProbe;
    if (!probe) {
      return { feedbackMs: null, progressBarMs: null, shellMs: null };
    }
    probe.observer.disconnect();
    window.removeEventListener('click', probe.onClick, true);
    const origin = probe.clickAt ?? probe.start;
    return {
      feedbackMs:
        probe.feedbackAt !== null ? Number(Math.max(0, probe.feedbackAt - origin).toFixed(1)) : null,
      progressBarMs:
        probe.progressBarAt !== null
          ? Number(Math.max(0, probe.progressBarAt - origin).toFixed(1))
          : null,
      shellMs:
        probe.shellAt !== null ? Number(Math.max(0, probe.shellAt - origin).toFixed(1)) : null,
    };
  });
}

async function installFastMapMocks(page: Page): Promise<void> {
  await page.route('**/api/venues/bounds**', async (route) => {
    const parsed = new URL(route.request().url());
    const gamesParam = parsed.searchParams.get('games');
    const gameSlugs = gamesParam
      ? gamesParam
          .split(',')
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean)
      : [];
    const filtered =
      gameSlugs.length === 0
        ? MOCK_BOUNDS_VENUES
        : MOCK_BOUNDS_VENUES.filter((v) => v.games.some((g) => gameSlugs.includes(g.slug)));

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
          totalInBounds: filtered.length,
          truncated: false,
          limit: 500,
        },
      }),
    });
  });

  await page.route('**/api/venues/nearby**', async (route) => {
    const parsed = new URL(route.request().url());
    const lat = Number(parsed.searchParams.get('lat') ?? 35.6812);
    const lng = Number(parsed.searchParams.get('lng') ?? 139.7671);
    const radiusKm = Number(parsed.searchParams.get('radiusKm') ?? 15);
    const nearby = MOCK_BOUNDS_VENUES.map((v, idx) => ({
      ...v,
      distance_km: 1.2 + idx * 0.8,
    }));

    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: {
        'Cache-Control': 'private, no-store, max-age=0',
      },
      body: JSON.stringify({
        venues: nearby,
        configured: true,
        meta: {
          lat,
          lng,
          radiusKm,
          count: nearby.length,
          limit: 50,
          offset: 0,
        },
      }),
    });
  });
}

test.describe('RHYVIA Persistent UI Navigation, Caching & Security E2E', () => {
  let env: MockAppEnvironment;

  test.beforeAll(async () => {
    env = await startMockAppEnvironment();
  });

  test.afterAll(async () => {
    if (env) {
      await env.close();
    }
  });

  test('1. Artificial 800ms server latency: cold vs warm navigation, immediate feedback, loading shells, and unstable_cache hit proof', async ({
    browser,
  }) => {
    test.setTimeout(60_000);
    env.mock.setDbDelayMs(800);
    env.mock.setAuthDelayMs(800);
    env.mock.setUserState({ signedOut: true, role: 'user', isBanned: false });
    env.mock.resetCounts();

    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();

    try {
      // Load Home (cold) and wait for idle so Next.js finishes prefetching route loading shells
      await page.goto(`${env.appUrl}/`, { waitUntil: 'networkidle' });
      await expect(page.getByRole('heading', { name: /One rhythm\./i })).toBeVisible();

      // Measure Home -> Songs (COLD, 800ms DB delay)
      await armNavTimingProbe(page);
      const coldSongsStart = performance.now();
      await page.locator('header nav[aria-label="Primary"] a[href="/songs"]').click();

      await expect(page).toHaveURL(/\/songs$/);
      await expect(page.getByRole('heading', { name: 'Song & Chart Database' })).toBeVisible();
      await expect(page.getByRole('heading', { name: MOCK_SONG_TITLE, exact: true })).toBeVisible();
      const coldSongsUsableMs = Number((performance.now() - coldSongsStart).toFixed(1));
      const coldSongsProbe = await readNavTimingProbe(page);

      expect(coldSongsProbe.feedbackMs).not.toBeNull();
      expect(coldSongsProbe.feedbackMs!).toBeLessThan(200);
      expect(coldSongsProbe.shellMs).not.toBeNull();
      expect(coldSongsProbe.shellMs!).toBeLessThan(coldSongsUsableMs);
      expect(coldSongsUsableMs).toBeGreaterThanOrEqual(700);

      // Measure Songs -> Forum (COLD, 800ms DB delay)
      await armNavTimingProbe(page);
      const coldForumStart = performance.now();
      await page.locator('header nav[aria-label="Primary"] a[href="/forum"]').click();

      await expect(page).toHaveURL(/\/forum$/);
      await expect(page.getByRole('heading', { name: 'Community Forum' })).toBeVisible();
      await expect(page.getByText(PUBLIC_THREAD_TITLE)).toBeVisible();
      const coldForumUsableMs = Number((performance.now() - coldForumStart).toFixed(1));
      const coldForumProbe = await readNavTimingProbe(page);

      expect(coldForumProbe.feedbackMs).not.toBeNull();
      expect(coldForumProbe.feedbackMs!).toBeLessThan(200);
      expect(coldForumProbe.shellMs).not.toBeNull();
      expect(coldForumProbe.shellMs!).toBeLessThan(coldForumUsableMs);
      expect(coldForumUsableMs).toBeGreaterThanOrEqual(700);

      // Navigate Forum -> Map -> Home so the 5s maintenance TTL is refreshed cleanly
      // after the >4.5s cold /songs + /forum hops before timing the warm hops.
      await installFastMapMocks(page);
      await page.route('https://tiles.openfreemap.org/**', (route) => route.abort());
      await page.locator('header nav[aria-label="Primary"] a[href="/map"]').click();
      await expect(page).toHaveURL(/\/map$/);
      await expect(page.getByRole('heading', { name: 'Global Arcade Map' })).toBeVisible();
      await page.locator('.maplibregl-canvas').waitFor({ state: 'visible', timeout: 10_000 }).catch(() => {});

      await page.locator('header a[aria-label="RHYVIA Home"]').click();
      await expect(page).toHaveURL(/\/$/);
      await expect(page.getByRole('heading', { name: /One rhythm\./i })).toBeVisible();

      // Measure Home -> Songs (WARM! unstable_cache server hit inside 5s maintenance TTL)
      const songsDbCountBeforeWarm = env.mock.getCounts().songs;
      const appConfigBeforeWarmSongs = env.mock.getCounts().appConfig;
      const warmSongsStart = performance.now();
      await page.locator('header nav[aria-label="Primary"] a[href="/songs"]').click();
      await expect(page).toHaveURL(/\/songs$/);
      await expect(page.getByRole('heading', { name: 'Song & Chart Database' })).toBeVisible();
      await expect(page.getByRole('heading', { name: MOCK_SONG_TITLE, exact: true })).toBeVisible();
      const warmSongsUsableMs = Number((performance.now() - warmSongsStart).toFixed(1));
      const songsDbCountAfterWarm = env.mock.getCounts().songs;
      const appConfigAfterWarmSongs = env.mock.getCounts().appConfig;

      // Prove unstable_cache served /songs without hitting PostgREST again
      expect(songsDbCountAfterWarm).toBe(songsDbCountBeforeWarm);
      expect(warmSongsUsableMs).toBeLessThan(coldSongsUsableMs);

      // Measure Songs -> Forum (WARM! unstable_cache server hit)
      const forumDbCountBeforeWarm = env.mock.getCounts().forumThreads;
      const warmForumStart = performance.now();
      await page.locator('header nav[aria-label="Primary"] a[href="/forum"]').click();
      await expect(page).toHaveURL(/\/forum$/);
      await expect(page.getByRole('heading', { name: 'Community Forum' })).toBeVisible();
      await expect(page.getByText(PUBLIC_THREAD_TITLE)).toBeVisible();
      const warmForumUsableMs = Number((performance.now() - warmForumStart).toFixed(1));
      const forumDbCountAfterWarm = env.mock.getCounts().forumThreads;

      // Prove unstable_cache served /forum without hitting PostgREST again
      expect(forumDbCountAfterWarm).toBe(forumDbCountBeforeWarm);
      expect(warmForumUsableMs).toBeLessThan(coldForumUsableMs);

      // Measure Forum -> Home (WARM!)
      const warmHomeStart = performance.now();
      await page.locator('header a[aria-label="RHYVIA Home"]').click();
      await expect(page).toHaveURL(/\/$/);
      await expect(page.getByRole('heading', { name: /One rhythm\./i })).toBeVisible();
      const warmHomeUsableMs = Number((performance.now() - warmHomeStart).toFixed(1));

      // Verify delayed progress bar (>100ms) when navigating to a non-prefetched slow route
      let progressBarObservedMs: number | null = coldSongsProbe.progressBarMs ?? coldForumProbe.progressBarMs;
      if (progressBarObservedMs === null) {
        const slowPage = await context.newPage();
        try {
          await slowPage.route('**/auth/register**', async (route) => {
            if (route.request().headers()['next-router-prefetch']) {
              await route.abort();
              return;
            }
            if (route.request().headers()['rsc']) {
              await new Promise((r) => setTimeout(r, 300));
            }
            await route.continue();
          });
          await slowPage.goto(`${env.appUrl}/`, { waitUntil: 'domcontentloaded' });
          await expect(slowPage.getByRole('heading', { name: /One rhythm\./i })).toBeVisible();
          await armNavTimingProbe(slowPage);
          await slowPage.locator('header a[href="/auth/register"]').first().click();
          await expect(slowPage).toHaveURL(/\/auth\/register$/);
          const pbProbe = await readNavTimingProbe(slowPage);
          progressBarObservedMs = pbProbe.progressBarMs;
        } finally {
          await slowPage.close();
        }
      }
      expect(progressBarObservedMs).not.toBeNull();
      expect(progressBarObservedMs!).toBeGreaterThanOrEqual(80);

      const navBenchmark = {
        dbDelayMs: 800,
        authDelayMs: 800,
        coldSongs: {
          clickToFeedbackMs: coldSongsProbe.feedbackMs,
          clickToProgressBarMs: coldSongsProbe.progressBarMs,
          clickToShellMs: coldSongsProbe.shellMs,
          clickToUsableMs: coldSongsUsableMs,
        },
        coldForum: {
          clickToFeedbackMs: coldForumProbe.feedbackMs,
          clickToProgressBarMs: coldForumProbe.progressBarMs,
          clickToShellMs: coldForumProbe.shellMs,
          clickToUsableMs: coldForumUsableMs,
        },
        delayedProgressBarMs: progressBarObservedMs,
        warmSongs: {
          clickToUsableMs: warmSongsUsableMs,
          dbCallsDelta: songsDbCountAfterWarm - songsDbCountBeforeWarm,
          appConfigCallsDelta: appConfigAfterWarmSongs - appConfigBeforeWarmSongs,
        },
        warmForum: {
          clickToUsableMs: warmForumUsableMs,
          dbCallsDelta: forumDbCountAfterWarm - forumDbCountBeforeWarm,
        },
        warmHome: {
          clickToUsableMs: warmHomeUsableMs,
        },
      };

      console.log(`BENCHMARK_NAV_JSON: ${JSON.stringify(navBenchmark)}`);
    } finally {
      await context.close();
    }
  });

  test('2. Anonymous vs authenticated middleware latency and live API Cache-Control / cardinality headers', async () => {
    test.setTimeout(60_000);
    env.mock.setAuthDelayMs(800);
    env.mock.setDbDelayMs(80);
    env.mock.setUserState({ signedOut: false, role: 'user', isBanned: false });

    // Warm up process-local maintenance cache (5s TTL) with 1 anonymous request
    const warmupRes = await fetch(`${env.appUrl}/songs`, { cache: 'no-store' });
    expect(warmupRes.status).toBe(200);

    env.mock.resetCounts();

    const anonSongsMs: number[] = [];
    for (let i = 0; i < 5; i += 1) {
      const start = performance.now();
      const res = await fetch(`${env.appUrl}/songs`, { cache: 'no-store' });
      await res.text();
      anonSongsMs.push(Number((performance.now() - start).toFixed(1)));
      expect(res.status).toBe(200);
    }

    const anonMetaMs: number[] = [];
    for (let i = 0; i < 5; i += 1) {
      const start = performance.now();
      const res = await fetch(`${env.appUrl}/api/v1/meta`, { cache: 'no-store' });
      await res.text();
      anonMetaMs.push(Number((performance.now() - start).toFixed(1)));
      expect(res.status).toBe(200);
    }

    const anonAuthCalls = env.mock.getCounts().authUser;
    expect(anonAuthCalls).toBe(0);

    const authCookieHeader = env.mock.createAuthCookieHeader();
    env.mock.resetCounts();

    const authSongsMs: number[] = [];
    for (let i = 0; i < 5; i += 1) {
      const start = performance.now();
      const res = await fetch(`${env.appUrl}/songs`, {
        cache: 'no-store',
        headers: { Cookie: authCookieHeader },
      });
      await res.text();
      authSongsMs.push(Number((performance.now() - start).toFixed(1)));
      expect(res.status).toBe(200);
    }

    const authAuthCallsAfterSongs = env.mock.getCounts().authUser;
    // Exactly 1 authoritative auth.getUser() per /songs SSR (zero duplicate middleware round-trip
    // when session cookie is fresh and maintenance is inactive).
    expect(authAuthCallsAfterSongs).toBe(5);

    const authMetaMs: number[] = [];
    for (let i = 0; i < 5; i += 1) {
      const start = performance.now();
      const res = await fetch(`${env.appUrl}/api/v1/meta`, {
        cache: 'no-store',
        headers: { Cookie: authCookieHeader },
      });
      await res.text();
      authMetaMs.push(Number((performance.now() - start).toFixed(1)));
      expect(res.status).toBe(200);
    }

    const authAuthCalls = env.mock.getCounts().authUser;
    // Cookie-less public /api/v1/meta must NOT invoke redundant middleware auth.getUser() while
    // still enforcing private, no-store + Vary: Cookie below.
    expect(authAuthCalls).toBe(5);

    // Verify protected routes (/mod) STILL unconditionally invoke middleware auth.getUser()
    // even with a fresh session cookie (non-moderator -> immediate 307 redirect to /map).
    const modRes = await fetch(`${env.appUrl}/mod`, {
      cache: 'no-store',
      redirect: 'manual',
      headers: { Cookie: authCookieHeader },
    });
    expect(modRes.status).toBe(307);
    expect(modRes.headers.get('location')).toMatch(/\/map$/);
    expect(env.mock.getCounts().authUser).toBe(6);

    const mwBenchmark = {
      authDelayMs: 800,
      dbDelayMs: 80,
      anonymous: {
        authUserCalls: anonAuthCalls,
        songsMs: anonSongsMs,
        songsMedianMs: median(anonSongsMs),
        songsAvgMs: average(anonSongsMs),
        metaMs: anonMetaMs,
        metaMedianMs: median(anonMetaMs),
        metaAvgMs: average(anonMetaMs),
      },
      authenticated: {
        authUserCallsOnPublicSongsAndMeta: authAuthCalls,
        authUserCallsIncludingProtectedMod: env.mock.getCounts().authUser,
        songsMs: authSongsMs,
        songsMedianMs: median(authSongsMs),
        songsAvgMs: average(authSongsMs),
        metaMs: authMetaMs,
        metaMedianMs: median(authMetaMs),
        metaAvgMs: average(authMetaMs),
      },
    };

    console.log(`BENCHMARK_MW_JSON: ${JSON.stringify(mwBenchmark)}`);

    expect(mwBenchmark.anonymous.songsMedianMs).toBeLessThan(350);
    // Authenticated /songs runs exactly 1 authoritative auth.getUser() (no duplicate middleware round-trip)
    expect(mwBenchmark.authenticated.songsMedianMs).toBeGreaterThanOrEqual(750);
    expect(mwBenchmark.authenticated.songsMedianMs).toBeLessThan(1400);
    expect(mwBenchmark.anonymous.metaMedianMs).toBeLessThan(350);
    // Authenticated /api/v1/meta is a cookie-less public API: skips redundant middleware auth.getUser()
    // while still returning private, no-store + Vary: Cookie below
    expect(mwBenchmark.authenticated.metaMedianMs).toBeLessThan(350);

    // Live API Cache-Control & cardinality header assertions
    env.mock.setAuthDelayMs(0);
    env.mock.setDbDelayMs(0);

    // 1. /api/v1/meta
    const anonMetaRes = await fetch(`${env.appUrl}/api/v1/meta`, { cache: 'no-store' });
    expect(anonMetaRes.status).toBe(200);
    expect(anonMetaRes.headers.get('cache-control')).toBe(
      'public, s-maxage=60, stale-while-revalidate=300'
    );

    const authMetaRes = await fetch(`${env.appUrl}/api/v1/meta`, {
      cache: 'no-store',
      headers: { Cookie: authCookieHeader },
    });
    expect(authMetaRes.status).toBe(200);
    expect(authMetaRes.headers.get('cache-control')).toBe('private, no-store, max-age=0');
    expect(authMetaRes.headers.get('vary') ?? '').toContain('Cookie');

    // 2. /api/songs
    const anonSongsCatalogRes = await fetch(`${env.appUrl}/api/songs?game=maimai-dx`, {
      cache: 'no-store',
    });
    expect(anonSongsCatalogRes.status).toBe(200);
    const anonSongsCatalogCc = anonSongsCatalogRes.headers.get('cache-control') ?? '';
    expect(anonSongsCatalogCc).toBe(
      'public, max-age=15, s-maxage=60, stale-while-revalidate=120'
    );

    const anonSongsQueryRes = await fetch(`${env.appUrl}/api/songs?q=freedom`, {
      cache: 'no-store',
    });
    expect(anonSongsQueryRes.status).toBe(200);
    const anonSongsQueryCc = anonSongsQueryRes.headers.get('cache-control') ?? '';
    expect(anonSongsQueryCc).toContain('no-store');
    expect(anonSongsQueryCc).not.toContain('public');

    const anonSongsGenreRes = await fetch(`${env.appUrl}/api/songs?genre=arbitrary-random`, {
      cache: 'no-store',
    });
    expect(anonSongsGenreRes.status).toBe(200);
    const anonSongsGenreCc = anonSongsGenreRes.headers.get('cache-control') ?? '';
    expect(anonSongsGenreCc).toContain('no-store');
    expect(anonSongsGenreCc).not.toContain('public');

    // Unknown valid-format game slug & unknown query param -> never public CDN cached
    for (const uncacheableUrl of [
      `${env.appUrl}/api/songs?game=invented-rhythm-game`,
      `${env.appUrl}/api/songs?game=maimai-dx&cb=12345`,
    ]) {
      const res = await fetch(uncacheableUrl, { cache: 'no-store' });
      expect(res.status, uncacheableUrl).toBe(200);
      const cc = res.headers.get('cache-control') ?? '';
      expect(cc, uncacheableUrl).toContain('no-store');
      expect(cc, uncacheableUrl).not.toContain('public');
    }

    const authSongsRes = await fetch(`${env.appUrl}/api/songs`, {
      cache: 'no-store',
      headers: { Cookie: authCookieHeader },
    });
    expect(authSongsRes.status).toBe(200);
    expect(authSongsRes.headers.get('cache-control')).toBe('private, no-store, max-age=0');
    expect(authSongsRes.headers.get('vary') ?? '').toContain('Cookie');

    // 3. /api/venues/bounds
    const anonQuantizedBoundsRes = await fetch(
      `${env.appUrl}/api/venues/bounds?minLat=35.5&minLng=139.5&maxLat=35.8&maxLng=139.9`,
      { cache: 'no-store' }
    );
    expect(anonQuantizedBoundsRes.status).toBe(200);
    expect(anonQuantizedBoundsRes.headers.get('cache-control')).toBe(
      'public, s-maxage=30, stale-while-revalidate=120'
    );

    const anonUnquantizedBoundsRes1 = await fetch(
      `${env.appUrl}/api/venues/bounds?minLat=35.500001&minLng=139.5&maxLat=35.8&maxLng=139.9`,
      { cache: 'no-store' }
    );
    expect(anonUnquantizedBoundsRes1.status).toBe(200);
    const boundsCc1 = anonUnquantizedBoundsRes1.headers.get('cache-control') ?? '';
    expect(boundsCc1).toContain('no-store');
    expect(boundsCc1).not.toContain('public');

    const anonUnquantizedBoundsRes2 = await fetch(
      `${env.appUrl}/api/venues/bounds?minLat=35.500&minLng=139.5&maxLat=35.8&maxLng=139.9`,
      { cache: 'no-store' }
    );
    expect(anonUnquantizedBoundsRes2.status).toBe(200);
    const boundsCc2 = anonUnquantizedBoundsRes2.headers.get('cache-control') ?? '';
    expect(boundsCc2).toContain('no-store');
    expect(boundsCc2).not.toContain('public');

    // Unknown valid-format game slug, unknown query param, duplicate games, and non-canonical values -> never public CDN cached
    for (const uncacheableBoundsUrl of [
      `${env.appUrl}/api/venues/bounds?minLat=35.5&minLng=139.5&maxLat=35.8&maxLng=139.9&games=invented-rhythm-game`,
      `${env.appUrl}/api/venues/bounds?minLat=35.5&minLng=139.5&maxLat=35.8&maxLng=139.9&cb=12345`,
      `${env.appUrl}/api/venues/bounds?minLat=35.5&minLng=139.5&maxLat=35.8&maxLng=139.9&verifiedOnly=cachebust`,
    ]) {
      const res = await fetch(uncacheableBoundsUrl, { cache: 'no-store' });
      expect(res.status, uncacheableBoundsUrl).toBe(200);
      const cc = res.headers.get('cache-control') ?? '';
      expect(cc, uncacheableBoundsUrl).toContain('no-store');
      expect(cc, uncacheableBoundsUrl).not.toContain('public');
    }

    const authQuantizedBoundsRes = await fetch(
      `${env.appUrl}/api/venues/bounds?minLat=35.5&minLng=139.5&maxLat=35.8&maxLng=139.9`,
      {
        cache: 'no-store',
        headers: { Cookie: authCookieHeader },
      }
    );
    expect(authQuantizedBoundsRes.status).toBe(200);
    expect(authQuantizedBoundsRes.headers.get('cache-control')).toBe(
      'private, no-store, max-age=0'
    );
    expect(authQuantizedBoundsRes.headers.get('vary') ?? '').toContain('Cookie');
  });

  test('3. Authorization & router cache: role revocation + Back/Forward AND logout + Back/Forward', async ({
    browser,
  }) => {
    env.mock.setDbDelayMs(0);
    env.mock.setAuthDelayMs(0);
    env.mock.setUserState({ signedOut: false, role: 'moderator', isBanned: false });

    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await context.addCookies([env.mock.createPlaywrightAuthCookie()]);
    const page = await context.newPage();

    try {
      // 1. Moderator views /forum -> sees BOTH public and hidden mod-only thread
      await page.goto(`${env.appUrl}/forum`, { waitUntil: 'domcontentloaded' });
      await expect(page.getByText(PUBLIC_THREAD_TITLE)).toBeVisible();
      await expect(page.getByText(HIDDEN_MOD_THREAD_TITLE)).toBeVisible();

      // 2. Click to /mod -> Moderation Console renders
      await page.locator('header nav[aria-label="Primary"] a[href="/mod"]').click();
      await expect(page).toHaveURL(/\/mod$/);
      await expect(page.getByRole('heading', { name: 'Moderation Console' })).toBeVisible();

      // 3. Click to /songs -> moderator management link ("Import Songs") is visible
      await page.locator('header nav[aria-label="Primary"] a[href="/songs"]').click();
      await expect(page).toHaveURL(/\/songs$/);
      await expect(page.getByRole('link', { name: /Import Songs/i })).toBeVisible();

      // 4. REVOKE ROLE ON SERVER (moderator -> regular user)
      env.mock.setUserState({ signedOut: false, role: 'user', isBanned: false });

      // Press Browser Back -> /mod must immediately redirect away from /mod
      await page.goBack();
      await expect(page).not.toHaveURL(/\/mod$/);
      await expect(page).toHaveURL(/\/map$/);

      // Navigate to /forum -> hidden mod-only thread must NOT be in the DOM
      await page.locator('header nav[aria-label="Primary"] a[href="/forum"]').click();
      await expect(page).toHaveURL(/\/forum$/);
      await expect(page.getByText(PUBLIC_THREAD_TITLE)).toBeVisible();
      await expect(page.getByText(HIDDEN_MOD_THREAD_TITLE)).toHaveCount(0);

      // Also test Back from /songs -> /forum still never leaks hidden thread
      await page.locator('header nav[aria-label="Primary"] a[href="/songs"]').click();
      await expect(page).toHaveURL(/\/songs$/);
      await expect(page.getByRole('heading', { name: 'Song & Chart Database' })).toBeVisible();
      await expect(page.getByRole('link', { name: /Import Songs/i })).toHaveCount(0);

      await page.goBack();
      await expect(page).toHaveURL(/\/forum$/);
      await expect(page.getByText(PUBLIC_THREAD_TITLE)).toBeVisible();
      await expect(page.getByText(HIDDEN_MOD_THREAD_TITLE)).toHaveCount(0);

      // 5. Visit /profile -> authenticated profile renders
      await page.goto(`${env.appUrl}/profile`, { waitUntil: 'domcontentloaded' });
      await expect(page).toHaveURL(/\/profile$/);
      await expect(page.getByRole('heading', { name: 'E2E Rhythm Mod' })).toBeVisible();

      // Visit /songs so we can also test Browser Back to /profile after logout
      await page.locator('header nav[aria-label="Primary"] a[href="/songs"]').click();
      await expect(page).toHaveURL(/\/songs$/);

      // 6. LOGOUT (clear cookies + mark server session signed out)
      await context.clearCookies();
      env.mock.setUserState({ signedOut: true, role: 'user', isBanned: false });

      // Press Browser Back toward /profile -> must redirect to /auth/login
      await page.goBack();
      await expect(page).toHaveURL(/\/auth\/login/);
      await expect(page.getByRole('heading', { name: 'Sign in to RHYVIA' })).toBeVisible();

      // Direct navigation to /profile while signed out -> redirects to /auth/login
      await page.goto(`${env.appUrl}/profile`, { waitUntil: 'domcontentloaded' });
      await expect(page).toHaveURL(/\/auth\/login/);

      // /forum shows anonymous Sign in state and zero hidden threads
      await page.goto(`${env.appUrl}/forum`, { waitUntil: 'domcontentloaded' });
      await expect(page.getByRole('link', { name: /Sign in to start thread/i })).toBeVisible();
      await expect(page.locator('header a[href="/auth/login"]').first()).toBeVisible();
      await expect(page.getByText(PUBLIC_THREAD_TITLE)).toBeVisible();
      await expect(page.getByText(HIDDEN_MOD_THREAD_TITLE)).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  test('4. Browser Back/Forward, interrupted navigation, and same-pathname redirect reset', async ({
    browser,
  }) => {
    test.setTimeout(45_000);
    env.mock.setDbDelayMs(800);
    env.mock.setAuthDelayMs(0);
    env.mock.setUserState({ signedOut: true, role: 'user', isBanned: false });

    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();

    try {
      await page.goto(`${env.appUrl}/`, { waitUntil: 'domcontentloaded' });
      await expect(page.getByRole('heading', { name: /One rhythm\./i })).toBeVisible();

      // Keep /forum RSC response slow (800ms) even if server cache is warm from Test 1
      await page.route('**/forum**', async (route) => {
        if (route.request().headers()['rsc']) {
          await new Promise((r) => setTimeout(r, 800));
        }
        await route.continue();
      });

      // Click Forum (slow 800ms) -> wait 120ms -> interrupt by clicking Songs
      await page.locator('header nav[aria-label="Primary"] a[href="/forum"]').click();
      await page.waitForTimeout(120);
      await page.locator('header nav[aria-label="Primary"] a[href="/songs"]').click();

      await expect(page).toHaveURL(/\/songs$/);
      await expect(page.getByRole('heading', { name: 'Song & Chart Database' })).toBeVisible();
      await expect(page.getByRole('heading', { name: MOCK_SONG_TITLE, exact: true })).toBeVisible();
      await expect(page.locator('[data-testid="nav-progress-bar"]')).toHaveCount(0);
      await expect(page.locator('[data-nav-pending="true"]')).toHaveCount(0);

      // Browser Back & Forward
      await page.goBack();
      await expect(page.locator('[data-nav-pending="true"]')).toHaveCount(0);
      await page.goForward();
      await expect(page).toHaveURL(/\/songs$/);
      await expect(page.getByRole('heading', { name: 'Song & Chart Database' })).toBeVisible();
      await expect(page.locator('[data-nav-pending="true"]')).toHaveCount(0);

      // Same-pathname redirect reset: /auth/login -> click Add Arcade (/venues/new) -> middleware redirects back to /auth/login?next=%2Fvenues%2Fnew
      env.mock.setDbDelayMs(0);
      await page.goto(`${env.appUrl}/auth/login`, { waitUntil: 'domcontentloaded' });
      await expect(page.getByRole('heading', { name: 'Sign in to RHYVIA' })).toBeVisible();

      const redirectStart = performance.now();
      await page.locator('header nav[aria-label="Primary"] a[href="/venues/new"]').click();
      await expect(page).toHaveURL(/\/auth\/login\?next=%2Fvenues%2Fnew/);
      await expect(page.locator('[data-nav-pending="true"]')).toHaveCount(0, { timeout: 2_000 });
      await expect(page.locator('[data-nav-pending-target="true"]')).toHaveCount(0, {
        timeout: 2_000,
      });
      const redirectResetMs = performance.now() - redirectStart;
      expect(redirectResetMs).toBeLessThan(2_000);
    } finally {
      await context.close();
    }
  });

  test('5. Map continuity, zero world-zoom flash, zero WebGL compositing, and GPS privacy in real Chromium', async ({
    browser,
  }) => {
    test.setTimeout(60_000);
    env.mock.setDbDelayMs(0);
    env.mock.setAuthDelayMs(0);
    env.mock.setUserState({ signedOut: true, role: 'user', isBanned: false });

    const GPS_LAT = 35.6812;
    const GPS_LNG = 139.7671;

    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      permissions: ['geolocation'],
      geolocation: { latitude: GPS_LAT, longitude: GPS_LNG },
    });
    const page = await context.newPage();

    try {
      await installFastMapMocks(page);
      await page.goto(`${env.appUrl}/map`, { waitUntil: 'domcontentloaded' });

      const canvas = page.locator('.maplibregl-canvas');
      await expect(canvas).toBeVisible();
      await expect(page.getByText('Loading map tiles...')).toBeHidden();

      // Zero WebGL compositing on /map route shell
      const mapRouteShell = page.locator('[data-map-route="true"]');
      await expect(mapRouteShell).toHaveCount(1);
      const initialStyle = await mapRouteShell.evaluate((el) => {
        const cs = window.getComputedStyle(el);
        return { opacity: cs.opacity, transform: cs.transform };
      });
      expect(initialStyle.opacity).toBe('1');
      expect(initialStyle.transform).toBe('none');

      // Select game filter ("maimai") and pan the map canvas
      const maimaiFilterBtn = page
        .getByRole('complementary', { name: 'Arcade search and filters' })
        .getByRole('button', { name: 'maimai', exact: true });
      await expect(maimaiFilterBtn).toBeVisible();
      await maimaiFilterBtn.click();
      await expect(maimaiFilterBtn).toHaveAttribute('aria-pressed', 'true');

      const canvasBox = await canvas.boundingBox();
      expect(canvasBox).not.toBeNull();
      if (canvasBox) {
        const startX = canvasBox.x + canvasBox.width * 0.55;
        const startY = canvasBox.y + canvasBox.height * 0.45;
        await page.mouse.move(startX, startY);
        await page.mouse.down();
        await page.mouse.move(startX + 140, startY + 75, { steps: 10 });
        await page.mouse.up();
      }

      // Wait for debounced moveend persistence in sessionStorage (center shifts away from default [15, 24])
      await expect
        .poll(async () => {
          return page.evaluate(() => {
            const raw = window.sessionStorage.getItem('rhyvia:map-state:v1');
            if (!raw) return null;
            const parsed = JSON.parse(raw) as {
              camera: { center: [number, number]; zoom: number } | null;
              filters: { games: string[] };
            };
            if (!parsed.camera) return null;
            return Math.abs(parsed.camera.center[0] - 15) > 1 ? parsed : null;
          });
        })
        .not.toBeNull();

      const savedBeforeNav = await page.evaluate(() => {
        const raw = window.sessionStorage.getItem('rhyvia:map-state:v1');
        return raw
          ? (JSON.parse(raw) as {
              camera: { center: [number, number]; zoom: number } | null;
              filters: { games: string[] };
            })
          : null;
      });
      expect(savedBeforeNav?.filters.games).toContain('maimai-dx');
      expect(savedBeforeNav?.camera).not.toBeNull();

      // Navigate to /songs and return to /map via Navbar
      await page.locator('header nav[aria-label="Primary"] a[href="/songs"]').click();
      await expect(page).toHaveURL(/\/songs$/);
      await expect(page.getByRole('heading', { name: 'Song & Chart Database' })).toBeVisible();

      await page.locator('header nav[aria-label="Primary"] a[href="/map"]').click();
      // MapExplorer restores saved filters (e.g. ?games=maimai-dx) synchronously on mount
      await expect(page).toHaveURL(/\/map(?:\?|$)/);
      await expect(canvas).toBeVisible();

      // Verify zero WebGL compositing upon return to /map
      const returnedStyle = await page.locator('[data-map-route="true"]').evaluate((el) => {
        const cs = window.getComputedStyle(el);
        return { opacity: cs.opacity, transform: cs.transform };
      });
      expect(returnedStyle.opacity).toBe('1');
      expect(returnedStyle.transform).toBe('none');

      // Verify saved game filter & camera restored without resetting to world zoom 1.5
      const restoredMaimaiBtn = page
        .getByRole('complementary', { name: 'Arcade search and filters' })
        .getByRole('button', { name: 'maimai', exact: true });
      await expect(restoredMaimaiBtn).toHaveAttribute('aria-pressed', 'true');

      const savedAfterReturn = await page.evaluate(() => {
        const raw = window.sessionStorage.getItem('rhyvia:map-state:v1');
        return raw
          ? (JSON.parse(raw) as {
              camera: { center: [number, number]; zoom: number } | null;
              filters: { games: string[] };
            })
          : null;
      });
      expect(savedAfterReturn?.camera).not.toBeNull();
      expect(savedAfterReturn?.camera?.zoom).not.toBeCloseTo(1.5, 1);
      expect(savedAfterReturn?.camera?.center[0]).toBeCloseTo(
        savedBeforeNav!.camera!.center[0],
        1
      );
      expect(savedAfterReturn?.camera?.center[1]).toBeCloseTo(
        savedBeforeNav!.camera!.center[1],
        1
      );

      // GPS Privacy: trigger Locate Me, wait for nearby mode, then click Explore map
      const locateBtn = page.getByRole('button', { name: /Locate Me/i });
      await locateBtn.click();
      const exploreMapBtn = page.getByRole('button', { name: /Explore map/i });
      await expect(exploreMapBtn).toBeVisible();
      await page.waitForTimeout(400);

      await exploreMapBtn.click();
      const searchAreaBtn = page.getByRole('button', { name: /Search this area/i });
      if (await searchAreaBtn.isVisible().catch(() => false)) {
        await searchAreaBtn.click();
      }
      await page.waitForTimeout(400);

      const rawStorageAfterGps = await page.evaluate(() =>
        window.sessionStorage.getItem('rhyvia:map-state:v1')
      );
      expect(rawStorageAfterGps ?? '').not.toContain('35.6812');
      expect(rawStorageAfterGps ?? '').not.toContain('139.7671');

      if (rawStorageAfterGps) {
        const parsedAfterGps = JSON.parse(rawStorageAfterGps) as {
          camera: { center: [number, number]; zoom: number } | null;
        };
        if (parsedAfterGps.camera) {
          const [lng, lat] = parsedAfterGps.camera.center;
          const approxDistDeg = Math.hypot(lat - GPS_LAT, lng - GPS_LNG);
          // 2km privacy guard is ~0.018 degrees latitude; persisted camera must never be exact GPS location
          expect(approxDistDeg).toBeGreaterThan(0.02);
        }
      }
    } finally {
      await context.close();
    }
  });

  test('6. Mobile viewport (390x844) and prefers-reduced-motion: reduce', async ({ browser }) => {
    env.mock.setDbDelayMs(0);
    env.mock.setAuthDelayMs(0);
    env.mock.setUserState({ signedOut: true, role: 'user', isBanned: false });

    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      reducedMotion: 'reduce',
    });
    const page = await context.newPage();

    try {
      await page.goto(`${env.appUrl}/`, { waitUntil: 'domcontentloaded' });
      await expect(page.getByRole('heading', { name: /One rhythm\./i })).toBeVisible();

      const openMenuBtn = page.getByRole('button', { name: 'Open navigation menu' });
      await expect(openMenuBtn).toBeVisible();
      await openMenuBtn.click();

      const mobileMenu = page.locator('#mobile-nav-menu');
      await expect(mobileMenu).toBeVisible();

      // Escape closes mobile menu
      await page.keyboard.press('Escape');
      await expect(mobileMenu).toBeHidden();

      // Re-open mobile menu and navigate to Songs
      await openMenuBtn.click();
      await expect(mobileMenu).toBeVisible();
      await mobileMenu.locator('a[href="/songs"]').click();

      await expect(page).toHaveURL(/\/songs$/);
      await expect(page.getByRole('heading', { name: 'Song & Chart Database' })).toBeVisible();
      await expect(page.getByRole('heading', { name: MOCK_SONG_TITLE, exact: true })).toBeVisible();

      // Zero horizontal overflow and reduced-motion styles active
      const metrics = await page.evaluate(() => {
        const docStyle = window.getComputedStyle(document.documentElement);
        const bodyStyle = window.getComputedStyle(document.body);
        return {
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
          reducedMotionMatches: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
          scrollBehavior: docStyle.scrollBehavior,
          bodyTransitionDuration: bodyStyle.transitionDuration,
        };
      });

      expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.innerWidth + 1);
      expect(metrics.reducedMotionMatches).toBe(true);
      expect(metrics.scrollBehavior).toBe('auto');
      expect(Number.parseFloat(metrics.bodyTransitionDuration)).toBeLessThanOrEqual(0.001);
    } finally {
      await context.close();
    }
  });
});
