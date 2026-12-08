// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MAP_SESSION_STORAGE_KEY,
  MAP_SESSION_TTL_MS,
  clearMapSessionState,
  quantizeBoundsForPublicApi,
  readMapSessionState,
  writeMapSessionState,
} from '@/lib/venues/map-session-state';

describe('map-session-state', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    window.sessionStorage.clear();
  });

  it('round-trips valid persisted map state and strips unexpected/sensitive fields', () => {
    const now = 1_700_000_000_000;
    writeMapSessionState(
      {
        camera: { center: [139.6987, 35.6619], zoom: 13.5 },
        filters: {
          games: ['maimai-dx', 'CHUNITHM', 'maimai-dx'],
          verifiedOnly: true,
          workingOnly: false,
          minCabinets: 5,
          status: 'active',
          query: '  Shibuya  ',
          activePlaceLabel: '  Shibuya, Tokyo  ',
          radiusKm: 50,
        },
        selectedVenueId: '00000000-0000-4000-8000-000000000001',
        // Simulate accidental extra sensitive keys passed via unsafe cast
        ...({
          userLocation: { lat: 10.77, lng: 106.7 },
          accuracyMeters: 15,
          locationStatus: 'ready',
          searchMode: 'nearby',
          authToken: 'secret',
        } as Record<string, unknown>),
      },
      now
    );

    const raw = window.sessionStorage.getItem(MAP_SESSION_STORAGE_KEY);
    expect(raw).not.toBeNull();
    expect(raw).not.toContain('userLocation');
    expect(raw).not.toContain('accuracyMeters');
    expect(raw).not.toContain('locationStatus');
    expect(raw).not.toContain('searchMode');
    expect(raw).not.toContain('authToken');

    const restored = readMapSessionState(now + 1000);
    expect(restored).toEqual({
      version: 1,
      camera: { center: [139.6987, 35.6619], zoom: 13.5 },
      filters: {
        games: ['maimai-dx', 'chunithm'],
        verifiedOnly: true,
        workingOnly: false,
        minCabinets: 5,
        status: 'active',
        query: 'Shibuya',
        activePlaceLabel: 'Shibuya, Tokyo',
        radiusKm: 50,
      },
      selectedVenueId: '00000000-0000-4000-8000-000000000001',
      savedAt: now,
    });
  });

  it('enforces the 30-minute TTL and removes expired or future-skewed entries', () => {
    const savedAt = 1_700_000_000_000;
    writeMapSessionState(
      {
        camera: { center: [139.7, 35.68], zoom: 12 },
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
        selectedVenueId: null,
      },
      savedAt
    );

    // Exactly at 30m boundary is still valid
    expect(readMapSessionState(savedAt + MAP_SESSION_TTL_MS)).not.toBeNull();

    // 1ms past 30m TTL expires and clears storage
    expect(readMapSessionState(savedAt + MAP_SESSION_TTL_MS + 1)).toBeNull();
    expect(window.sessionStorage.getItem(MAP_SESSION_STORAGE_KEY)).toBeNull();

    // Future-skewed timestamp > 60s ahead is rejected and cleared
    window.sessionStorage.setItem(
      MAP_SESSION_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        camera: null,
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
        selectedVenueId: null,
        savedAt: savedAt + 120_000,
      })
    );
    expect(readMapSessionState(savedAt)).toBeNull();
    expect(window.sessionStorage.getItem(MAP_SESSION_STORAGE_KEY)).toBeNull();
  });

  it('clears corrupt JSON, unsupported schema versions, and missing filters safely', () => {
    window.sessionStorage.setItem(MAP_SESSION_STORAGE_KEY, '{not-valid-json');
    expect(readMapSessionState()).toBeNull();
    expect(window.sessionStorage.getItem(MAP_SESSION_STORAGE_KEY)).toBeNull();

    window.sessionStorage.setItem(
      MAP_SESSION_STORAGE_KEY,
      JSON.stringify({ version: 2, savedAt: Date.now(), filters: {} })
    );
    expect(readMapSessionState()).toBeNull();
    expect(window.sessionStorage.getItem(MAP_SESSION_STORAGE_KEY)).toBeNull();

    window.sessionStorage.setItem(
      MAP_SESSION_STORAGE_KEY,
      JSON.stringify({ version: 1, savedAt: Date.now(), camera: null, filters: null })
    );
    expect(readMapSessionState()).toBeNull();
    expect(window.sessionStorage.getItem(MAP_SESSION_STORAGE_KEY)).toBeNull();
  });

  it('clamps coordinates/zoom and strictly sanitizes slugs, lengths, and allowlists', () => {
    const now = 1_700_000_000_000;
    window.sessionStorage.setItem(
      MAP_SESSION_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        savedAt: now,
        camera: { center: [245.5, -99.9], zoom: 42 },
        filters: {
          games: [
            'maimai-dx',
            '../bad-slug',
            'UPPER-SLUG',
            'has space',
            'sound-voltex',
            'maimai-dx',
            42,
          ],
          verifiedOnly: 'yes',
          workingOnly: true,
          minCabinets: 999999.7,
          status: 'dropped_table',
          query: 'a'.repeat(150),
          activePlaceLabel: 'b'.repeat(220),
          radiusKm: 999,
        },
        selectedVenueId: '   ',
        userLocation: { lat: 1, lng: 2 },
      })
    );

    const restored = readMapSessionState(now);
    expect(restored).toEqual({
      version: 1,
      savedAt: now,
      camera: { center: [180, -85], zoom: 19 },
      filters: {
        games: ['maimai-dx', 'upper-slug', 'sound-voltex'],
        verifiedOnly: false,
        workingOnly: true,
        minCabinets: 10000,
        status: null,
        query: 'a'.repeat(100),
        activePlaceLabel: 'b'.repeat(160),
        radiusKm: 15,
      },
      selectedVenueId: null,
    });

    // Lower clamps and invalid non-finite camera
    window.sessionStorage.setItem(
      MAP_SESSION_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        savedAt: now,
        camera: { center: [-220, 95], zoom: -3 },
        filters: {
          games: [],
          verifiedOnly: false,
          workingOnly: false,
          minCabinets: -50,
          status: 'temporarily_closed',
          query: '',
          activePlaceLabel: null,
          radiusKm: 5,
        },
        selectedVenueId: 'venue-1',
      })
    );
    expect(readMapSessionState(now)?.camera).toEqual({ center: [-180, 85], zoom: 1 });
    expect(readMapSessionState(now)?.filters.minCabinets).toBe(0);
    expect(readMapSessionState(now)?.filters.status).toBe('temporarily_closed');
    expect(readMapSessionState(now)?.filters.radiusKm).toBe(5);
  });

  it('handles storage errors gracefully without throwing', () => {
    const throwingStorage = {
      getItem: vi.fn(() => {
        throw new Error('SecurityError');
      }),
      setItem: vi.fn(() => {
        throw new Error('QuotaExceededError');
      }),
      removeItem: vi.fn(() => {
        throw new Error('SecurityError');
      }),
      clear: vi.fn(),
      key: vi.fn(),
      length: 0,
    } as unknown as Storage;
    vi.spyOn(window, 'sessionStorage', 'get').mockReturnValue(throwingStorage);

    expect(() =>
      writeMapSessionState({
        camera: { center: [139.7, 35.68], zoom: 12 },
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
        selectedVenueId: null,
      })
    ).not.toThrow();
    expect(readMapSessionState()).toBeNull();
    expect(() => clearMapSessionState()).not.toThrow();
    expect(throwingStorage.setItem).toHaveBeenCalledTimes(1);
    expect(throwingStorage.getItem).toHaveBeenCalledTimes(1);
    expect(throwingStorage.removeItem).toHaveBeenCalledTimes(1);
  });

  it('quantizes public API bounds strictly outward to 2 decimal places without dropping edge venues', () => {
    const positive = quantizeBoundsForPublicApi({
      minLat: 35.65432,
      minLng: 139.69876,
      maxLat: 35.71234,
      maxLng: 139.77123,
    });
    expect(positive).toEqual({
      minLat: 35.65,
      minLng: 139.69,
      maxLat: 35.72,
      maxLng: 139.78,
    });

    const negative = quantizeBoundsForPublicApi({
      minLat: -33.8612,
      minLng: -122.4194,
      maxLat: -33.8101,
      maxLng: -122.3811,
    });
    expect(negative).toEqual({
      minLat: -33.87,
      minLng: -122.42,
      maxLat: -33.81,
      maxLng: -122.38,
    });

    // Exact 2-decimal values stay exact (no IEEE-754 drift), and polar/world limits clamp cleanly
    const exactAndClamped = quantizeBoundsForPublicApi({
      minLat: -90.4,
      minLng: 1.14,
      maxLat: 90.4,
      maxLng: 180.9,
    });
    expect(exactAndClamped).toEqual({
      minLat: -90,
      minLng: 1.14,
      maxLat: 90,
      maxLng: 180,
    });

    // Zero normalization (-0 -> 0)
    const aroundZero = quantizeBoundsForPublicApi({
      minLat: -0.001,
      minLng: -0.001,
      maxLat: -0.001,
      maxLng: -0.001,
    });
    expect(aroundZero).toEqual({
      minLat: -0.01,
      minLng: -0.01,
      maxLat: 0,
      maxLng: 0,
    });
    expect(Object.is(aroundZero.maxLat, -0)).toBe(false);
    expect(Object.is(aroundZero.maxLng, -0)).toBe(false);
  });

  it('persists filters cleanly with camera: null when no safe non-GPS camera has been recorded', () => {
    const now = 1_700_000_000_000;
    writeMapSessionState(
      {
        camera: null,
        filters: {
          games: ['chunithm'],
          verifiedOnly: true,
          workingOnly: false,
          minCabinets: 0,
          status: null,
          query: '',
          activePlaceLabel: null,
          radiusKm: 15,
        },
        selectedVenueId: null,
      },
      now
    );

    const restored = readMapSessionState(now + 100);
    expect(restored).toEqual({
      version: 1,
      camera: null,
      filters: {
        games: ['chunithm'],
        verifiedOnly: true,
        workingOnly: false,
        minCabinets: 0,
        status: null,
        query: '',
        activePlaceLabel: null,
        radiusKm: 15,
      },
      selectedVenueId: null,
      savedAt: now,
    });
  });
});
