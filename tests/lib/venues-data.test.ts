import { describe, it, expect } from 'vitest';
import {
  parseNearbySearchParams,
  parseBoundsSearchParams,
  normalizeBoundsRow,
  normalizeNearbyRow,
} from '@/lib/data/venues';

describe('parseNearbySearchParams', () => {
  it('parses valid coordinates with defaults aligned to bounds (omitted status -> null)', () => {
    const res = parseNearbySearchParams(new URLSearchParams('lat=35.6895&lng=139.6917'));
    expect(res).toEqual({
      ok: true,
      data: {
        lat: 35.6895,
        lng: 139.6917,
        radiusKm: 25,
        games: [],
        verifiedOnly: false,
        workingOnly: false,
        minCabinets: 0,
        q: null,
        status: null,
        limit: 50,
        offset: 0,
      },
    });
  });

  it('parses explicit, mixed (all), empty, and invalid status parameters identically to bounds', () => {
    const validCases: Array<[string, 'active' | 'temporarily_closed' | 'permanently_closed' | 'all' | null]> = [
      ['lat=35.6&lng=139.7', null],
      ['lat=35.6&lng=139.7&status=', null],
      ['lat=35.6&lng=139.7&status=%20%20', null],
      ['lat=35.6&lng=139.7&status=active', 'active'],
      ['lat=35.6&lng=139.7&status=ACTIVE', 'active'],
      ['lat=35.6&lng=139.7&status=temporarily_closed', 'temporarily_closed'],
      ['lat=35.6&lng=139.7&status=permanently_closed', 'permanently_closed'],
      ['lat=35.6&lng=139.7&status=all', 'all'],
    ];

    for (const [qs, expectedStatus] of validCases) {
      const res = parseNearbySearchParams(new URLSearchParams(qs));
      expect(res.ok, `Expected valid status parse for "${qs}"`).toBe(true);
      if (res.ok) {
        expect(res.data.status).toBe(expectedStatus);
      }
    }

    for (const badStatus of ['invalid', 'deleted', 'open', 'active,temporarily_closed']) {
      const res = parseNearbySearchParams(
        new URLSearchParams(`lat=35.6&lng=139.7&status=${encodeURIComponent(badStatus)}`)
      );
      expect(res.ok, `Expected rejection for nearby status="${badStatus}"`).toBe(false);
    }
  });

  it('clamps radiusKm to [1, 250], limit to [1, 100], offset to [0, 10000], and minCabinets to [0, 10000]', () => {
    const low = parseNearbySearchParams(
      new URLSearchParams('lat=10&lng=106&radiusKm=0.1&limit=0&offset=-10&minCabinets=0')
    );
    expect(low.ok).toBe(true);
    if (low.ok) {
      expect(low.data.radiusKm).toBe(1);
      expect(low.data.limit).toBe(1);
      expect(low.data.offset).toBe(0);
      expect(low.data.minCabinets).toBe(0);
    }

    const high = parseNearbySearchParams(
      new URLSearchParams('lat=10&lng=106&radiusKm=999&limit=500&offset=999999&minCabinets=99999')
    );
    expect(high.ok).toBe(true);
    if (high.ok) {
      expect(high.data.radiusKm).toBe(250);
      expect(high.data.limit).toBe(100);
      expect(high.data.offset).toBe(10000);
      expect(high.data.minCabinets).toBe(10000);
    }

    const inRange = parseNearbySearchParams(
      new URLSearchParams('lat=10&lng=106&offset=25&minCabinets=4')
    );
    expect(inRange.ok).toBe(true);
    if (inRange.ok) {
      expect(inRange.data.offset).toBe(25);
      expect(inRange.data.minCabinets).toBe(4);
    }
  });

  it('splits, sanitizes, and deduplicates comma-separated game slugs and parses booleans', () => {
    const res = parseNearbySearchParams(
      new URLSearchParams(
        'lat=35.6&lng=139.7&games=MAIMAI-DX,chunithm,maimai-dx,../evil,bad slug!,sound-voltex&verifiedOnly=true&workingOnly=1&q=%20Round1%20'
      )
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.data.games).toEqual(['maimai-dx', 'chunithm', 'sound-voltex']);
      expect(res.data.verifiedOnly).toBe(true);
      expect(res.data.workingOnly).toBe(true);
      expect(res.data.q).toBe('Round1');
    }
  });

  it('rejects missing, NaN, Infinity, negative minCabinets, or out-of-range lat/lng values', () => {
    const cases = [
      '',
      'lat=35.6',
      'lng=139.7',
      'lat=&lng=139.7',
      'lat=NaN&lng=139.7',
      'lat=Infinity&lng=139.7',
      'lat=35.6&lng=-Infinity',
      'lat=91&lng=139.7',
      'lat=-90.1&lng=0',
      'lat=0&lng=181',
      'lat=0&lng=-180.5',
      'lat=abc&lng=100',
      'lat=10&lng=106&minCabinets=-1',
      'lat=10&lng=106&minCabinets=NaN',
    ];

    for (const qs of cases) {
      const res = parseNearbySearchParams(new URLSearchParams(qs));
      expect(res.ok, `Expected failure for "${qs}"`).toBe(false);
    }
  });
});

describe('parseBoundsSearchParams', () => {
  it('parses valid standard viewport bounds and filters with M3 defaults', () => {
    const res = parseBoundsSearchParams(
      new URLSearchParams(
        'minLat=10.5&minLng=106.5&maxLat=11.0&maxLng=107.0&games=maimai-dx,ddr&verifiedOnly=1&workingOnly=true&q=Saigon'
      )
    );
    expect(res).toEqual({
      ok: true,
      data: {
        minLat: 10.5,
        minLng: 106.5,
        maxLat: 11.0,
        maxLng: 107.0,
        games: ['maimai-dx', 'ddr'],
        verifiedOnly: true,
        workingOnly: true,
        minCabinets: 0,
        status: null,
        limit: 500,
        q: 'Saigon',
      },
    });
  });

  it('parses explicit status, minCabinets, and limit clamped to [1, 500]', () => {
    const res = parseBoundsSearchParams(
      new URLSearchParams(
        'minLat=35&minLng=139&maxLat=36&maxLng=140&status=temporarily_closed&minCabinets=5&limit=999'
      )
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.data.status).toBe('temporarily_closed');
      expect(res.data.minCabinets).toBe(5);
      expect(res.data.limit).toBe(500);
    }

    const lowLimit = parseBoundsSearchParams(
      new URLSearchParams('minLat=35&minLng=139&maxLat=36&maxLng=140&limit=0')
    );
    expect(lowLimit.ok).toBe(true);
    if (lowLimit.ok) {
      expect(lowLimit.data.limit).toBe(1);
    }
  });

  it('accepts antimeridian-crossing and MapLibre unwrapped longitudes', () => {
    const crossing = parseBoundsSearchParams(
      new URLSearchParams('minLat=-40&minLng=170&maxLat=40&maxLng=-170')
    );
    expect(crossing.ok).toBe(true);
    if (crossing.ok) {
      expect(crossing.data.minLng).toBe(170);
      expect(crossing.data.maxLng).toBe(-170);
    }

    const unwrapped = parseBoundsSearchParams(
      new URLSearchParams('minLat=15&minLng=175&maxLat=45&maxLng=205')
    );
    expect(unwrapped.ok).toBe(true);
    if (unwrapped.ok) {
      expect(unwrapped.data.minLng).toBe(175);
      expect(unwrapped.data.maxLng).toBe(205);
    }
  });

  it('rejects invalid bounds, invalid status, negative minCabinets, or non-finite limit', () => {
    const badCases = [
      'minLat=10&minLng=106&maxLat=11',
      'minLat=NaN&minLng=106&maxLat=11&maxLng=107',
      'minLat=10&minLng=Infinity&maxLat=11&maxLng=107',
      'minLat=20&minLng=106&maxLat=10&maxLng=107',
      'minLat=-95&minLng=106&maxLat=10&maxLng=107',
      'minLat=10&minLng=106&maxLat=95&maxLng=107',
      'minLat=10&minLng=106&maxLat=11&maxLng=107&status=deleted',
      'minLat=10&minLng=106&maxLat=11&maxLng=107&minCabinets=-3',
      'minLat=10&minLng=106&maxLat=11&maxLng=107&limit=abc',
    ];

    for (const qs of badCases) {
      const res = parseBoundsSearchParams(new URLSearchParams(qs));
      expect(res.ok, `Expected failure for "${qs}"`).toBe(false);
    }
  });
});

describe('M3 and legacy venue row normalization', () => {
  it('preserves explicit M3 cabinet and freshness fields', () => {
    const row = normalizeNearbyRow({
      id: 'v1',
      slug: 'round1-shibuya',
      name: 'Round1 Shibuya',
      address: 'Shibuya',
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
      distance_km: 1.234,
      games: [
        {
          slug: 'maimai-dx',
          name: 'maimai DX',
          short_name: 'maimai',
          accent_color: '#2563eb',
          cabinet_count: 12,
          working_count: 11,
        },
      ],
      open_reports_count: 1,
    });

    expect(row.total_cabinet_count).toBe(12);
    expect(row.inventory_status).toBe('confirmed');
    expect(row.verified_at).toBe('2026-10-15T09:30:00Z');
    expect(row.last_inventory_confirmed_at).toBe('2026-11-28T14:20:00Z');
    expect(row.distance_km).toBe(1.234);
  });

  it('derives total_cabinet_count and inventory_status gracefully for pre-M3 legacy rows', () => {
    const unverifiedEmpty = normalizeBoundsRow({
      id: 'v-legacy-1',
      slug: 'legacy-unknown',
      name: 'Legacy Unknown',
      address: 'Main St',
      city: 'Osaka',
      region: null,
      country_code: 'JP',
      lat: 34.7,
      lng: 135.5,
      status: 'active',
      is_verified: false,
      games: [],
      open_reports_count: 0,
    });

    expect(unverifiedEmpty.total_cabinet_count).toBe(0);
    expect(unverifiedEmpty.inventory_status).toBe('unknown');
    expect(unverifiedEmpty.verified_at).toBeNull();
    expect(unverifiedEmpty.last_inventory_confirmed_at).toBeNull();

    const verifiedEmpty = normalizeBoundsRow({
      id: 'v-legacy-2',
      slug: 'legacy-zero',
      name: 'Legacy Zero',
      address: 'Main St',
      city: 'Osaka',
      region: null,
      country_code: 'JP',
      lat: 34.7,
      lng: 135.5,
      status: 'active',
      is_verified: true,
      games: [],
      open_reports_count: 0,
    });

    expect(verifiedEmpty.total_cabinet_count).toBe(0);
    expect(verifiedEmpty.inventory_status).toBe('zero_confirmed');
  });
});
