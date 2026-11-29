export interface LatLng {
  lat: number;
  lng: number;
}

export interface ViewportBounds {
  minLat: number;
  minLng: number;
  maxLat: number;
  maxLng: number;
}

const EARTH_RADIUS_KM = 6371.0088;

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/**
 * Wraps an arbitrary longitude (including MapLibre unwrapped values like 190 or -200)
 * modulo 360 into [-180, 180], preserving 180 when lng === 180 (or positive multiples).
 */
export function wrapLongitude(lng: number): number {
  if (!Number.isFinite(lng)) {
    throw new RangeError('Longitude must be a finite number.');
  }
  if (lng === 180) {
    return 180;
  }
  const wrapped = ((((lng + 180) % 360) + 360) % 360) - 180;
  if (wrapped === -180 && lng > 0) {
    return 180;
  }
  return Object.is(wrapped, -0) ? 0 : wrapped;
}

/**
 * Normalizes a map viewport bounding box (including MapLibre unwrapped longitudes)
 * and splits it into two envelopes when panning across the 180° antimeridian (`minLng > maxLng`).
 * Rejects non-finite (`NaN`/`Infinity`) inputs.
 */
export function splitAntimeridianBounds(bounds: ViewportBounds): ViewportBounds[] {
  if (
    !Number.isFinite(bounds.minLat) ||
    !Number.isFinite(bounds.maxLat) ||
    !Number.isFinite(bounds.minLng) ||
    !Number.isFinite(bounds.maxLng)
  ) {
    throw new RangeError('Bounds coordinates must be finite numbers.');
  }

  const minLat = clamp(Math.min(bounds.minLat, bounds.maxLat), -90, 90);
  const maxLat = clamp(Math.max(bounds.minLat, bounds.maxLat), -90, 90);

  if (bounds.maxLng - bounds.minLng >= 360) {
    return [{ minLat, minLng: -180, maxLat, maxLng: 180 }];
  }

  const minLng = wrapLongitude(bounds.minLng);
  const maxLng = wrapLongitude(bounds.maxLng);

  if (minLng > maxLng) {
    return [
      { minLat, minLng, maxLat, maxLng: 180 },
      { minLat, minLng: -180, maxLat, maxLng },
    ];
  }

  return [{ minLat, minLng, maxLat, maxLng }];
}

function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

/**
 * Computes great-circle distance in kilometers between two WGS84 points.
 */
export function haversineDistanceKm(a: LatLng, b: LatLng): number {
  if (
    !Number.isFinite(a.lat) ||
    !Number.isFinite(a.lng) ||
    !Number.isFinite(b.lat) ||
    !Number.isFinite(b.lng)
  ) {
    throw new RangeError('Coordinates must be finite numbers.');
  }

  if (a.lat === b.lat && a.lng === b.lng) {
    return 0;
  }

  const dLat = toRadians(b.lat - a.lat);
  const dLng = toRadians(b.lng - a.lng);
  const lat1 = toRadians(a.lat);
  const lat2 = toRadians(b.lat);

  const sinDLat = Math.sin(dLat / 2);
  const sinDLng = Math.sin(dLng / 2);

  const h =
    sinDLat * sinDLat +
    Math.cos(lat1) * Math.cos(lat2) * sinDLng * sinDLng;

  const c = 2 * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
  return EARTH_RADIUS_KM * c;
}
