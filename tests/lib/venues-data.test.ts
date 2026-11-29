import { describe, it, expect } from 'vitest';
import {
  parseNearbySearchParams,
  parseBoundsSearchParams,
} from '@/lib/data/venues';

describe('parseNearbySearchParams', () => {
  it('parses valid coordinates with defaults', () => {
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
        q: null,
        status: 'active',
        limit: 50,
        offset: 0,
      },
    });
  });

  it('clamps radiusKm to [1, 250], limit to [1, 100], and offset to [0, 10000]', () => {
    const low = parseNearbySearchParams(
      new URLSearchParams('lat=10&lng=106&radiusKm=0.1&limit=0&offset=-10')
    );
    expect(low.ok).toBe(true);
    if (low.ok) {
      expect(low.data.radiusKm).toBe(1);
      expect(low.data.limit).toBe(1);
      expect(low.data.offset).toBe(0);
    }

    const high = parseNearbySearchParams(
      new URLSearchParams('lat=10&lng=106&radiusKm=999&limit=500&offset=999999')
    );
    expect(high.ok).toBe(true);
    if (high.ok) {
      expect(high.data.radiusKm).toBe(250);
      expect(high.data.limit).toBe(100);
      expect(high.data.offset).toBe(10000);
    }

    const inRange = parseNearbySearchParams(
      new URLSearchParams('lat=10&lng=106&offset=25')
    );
    expect(inRange.ok).toBe(true);
    if (inRange.ok) {
      expect(inRange.data.offset).toBe(25);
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

  it('rejects missing, NaN, Infinity, or out-of-range lat/lng values', () => {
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
    ];

    for (const qs of cases) {
      const res = parseNearbySearchParams(new URLSearchParams(qs));
      expect(res.ok, `Expected failure for "${qs}"`).toBe(false);
    }
  });
});

describe('parseBoundsSearchParams', () => {
  it('parses valid standard viewport bounds and filters', () => {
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
        q: 'Saigon',
      },
    });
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

  it('rejects non-finite, missing, inverted latitude, or out-of-range latitude bounds', () => {
    const badCases = [
      'minLat=10&minLng=106&maxLat=11',
      'minLat=NaN&minLng=106&maxLat=11&maxLng=107',
      'minLat=10&minLng=Infinity&maxLat=11&maxLng=107',
      'minLat=20&minLng=106&maxLat=10&maxLng=107',
      'minLat=-95&minLng=106&maxLat=10&maxLng=107',
      'minLat=10&minLng=106&maxLat=95&maxLng=107',
    ];

    for (const qs of badCases) {
      const res = parseBoundsSearchParams(new URLSearchParams(qs));
      expect(res.ok, `Expected failure for "${qs}"`).toBe(false);
    }
  });
});
