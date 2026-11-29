import { describe, it, expect } from 'vitest';
import { splitAntimeridianBounds, wrapLongitude, haversineDistanceKm } from '@/lib/geo/bounds';

describe('geo bounds', () => {
  it('keeps normal bounding box intact', () => {
    const b = { minLat: 10, minLng: 105, maxLat: 22, maxLng: 110 };
    expect(splitAntimeridianBounds(b)).toEqual([b]);
  });

  it('splits antimeridian-crossing viewport into eastern and western envelopes', () => {
    const boxes = splitAntimeridianBounds({ minLat: -40, minLng: 170, maxLat: 40, maxLng: -170 });
    expect(boxes).toEqual([
      { minLat: -40, minLng: 170, maxLat: 40, maxLng: 180 },
      { minLat: -40, minLng: -180, maxLat: 40, maxLng: -170 },
    ]);
  });

  it('normalizes MapLibre unwrapped longitudes and splits across 180 degrees', () => {
    expect(wrapLongitude(180)).toBe(180);
    expect(wrapLongitude(-180)).toBe(-180);
    expect(wrapLongitude(190)).toBe(-170);
    expect(wrapLongitude(-190)).toBe(170);

    // Unwrapped pan across the antimeridian: 170 -> 190 wraps to 170 -> -170
    expect(
      splitAntimeridianBounds({ minLat: -30, minLng: 170, maxLat: 30, maxLng: 190 })
    ).toEqual([
      { minLat: -30, minLng: 170, maxLat: 30, maxLng: 180 },
      { minLat: -30, minLng: -180, maxLat: 30, maxLng: -170 },
    ]);

    // Full-globe zoom (span >= 360) collapses cleanly to [-180, 180]
    expect(
      splitAntimeridianBounds({ minLat: -60, minLng: -200, maxLat: 60, maxLng: 200 })
    ).toEqual([{ minLat: -60, minLng: -180, maxLat: 60, maxLng: 180 }]);
  });

  it('clamps out-of-range latitudes cleanly', () => {
    const boxes = splitAntimeridianBounds({ minLat: -95, minLng: 10, maxLat: 95, maxLng: 20 });
    expect(boxes).toEqual([{ minLat: -90, minLng: 10, maxLat: 90, maxLng: 20 }]);
  });

  it('rejects NaN and Infinity bounds or coordinates', () => {
    expect(() =>
      splitAntimeridianBounds({ minLat: Number.NaN, minLng: 0, maxLat: 10, maxLng: 10 })
    ).toThrow(RangeError);
    expect(() =>
      splitAntimeridianBounds({ minLat: 0, minLng: -Infinity, maxLat: 10, maxLng: 10 })
    ).toThrow(RangeError);
    expect(() =>
      haversineDistanceKm({ lat: Number.NaN, lng: 0 }, { lat: 0, lng: 0 })
    ).toThrow(RangeError);
  });

  it('computes Tokyo to Osaka distance within expected range', () => {
    const km = haversineDistanceKm(
      { lat: 35.6762, lng: 139.6503 },
      { lat: 34.6937, lng: 135.5023 }
    );
    expect(km).toBeGreaterThan(390);
    expect(km).toBeLessThan(410);
  });

  it('returns zero distance for identical coordinates', () => {
    expect(
      haversineDistanceKm({ lat: 10.7769, lng: 106.7009 }, { lat: 10.7769, lng: 106.7009 })
    ).toBe(0);
  });
});
