import { NextResponse } from 'next/server';
import {
  extractSafeErrorCode,
  logOpsEvent,
  REQUEST_ID_HEADER,
  resolveRequestId,
} from '@/lib/ops/observability';

export const dynamic = 'force-dynamic';

const MIN_QUERY_LENGTH = 2;
const MAX_QUERY_LENGTH = 120;
const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const MAX_CACHE_ENTRIES = 200;
const RATE_LIMIT_WINDOW_MS = 60 * 1000; // 1 minute
const RATE_LIMIT_MAX_REQUESTS = 30;
const MAX_RATE_LIMIT_CLIENTS = 5000;
const UPSTREAM_TIMEOUT_MS = 4000;
const PHOTON_BASE_URL = 'https://photon.komoot.io/api/';
const RHYVIA_USER_AGENT = 'RHYVIA/1.0 (https://github.com/fishuvn/RHYVIA)';

export interface GeocodeResult {
  label: string;
  lat: number;
  lng: number;
  city?: string;
  countryCode?: string;
}

interface CacheEntry {
  results: GeocodeResult[];
  expiresAt: number;
}

interface PhotonFeature {
  geometry?: {
    coordinates?: unknown;
  };
  properties?: {
    name?: unknown;
    street?: unknown;
    city?: unknown;
    town?: unknown;
    village?: unknown;
    county?: unknown;
    state?: unknown;
    country?: unknown;
    countrycode?: unknown;
  };
}

interface PhotonResponse {
  features?: unknown;
}

const geocodeCache = new Map<string, CacheEntry>();
const rateLimitLog = new Map<string, number[]>();

const MAX_IP_LENGTH = 64;

function extractRightmostIp(headerValue: string | null): string | null {
  if (!headerValue) return null;
  const parts = headerValue
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (parts.length === 0) return null;
  return parts[parts.length - 1].slice(0, MAX_IP_LENGTH);
}

function getClientIp(request: Request): string {
  // Prefer trusted single-value edge headers before x-forwarded-for
  const trustedHeaders = ['cf-connecting-ip', 'x-vercel-forwarded-for', 'x-real-ip'] as const;
  for (const headerName of trustedHeaders) {
    const candidate = extractRightmostIp(request.headers.get(headerName));
    if (candidate) return candidate;
  }

  // For x-forwarded-for, take the rightmost entry (appended by the trusted proxy)
  const forwarded = extractRightmostIp(request.headers.get('x-forwarded-for'));
  if (forwarded) return forwarded;

  return 'unknown';
}

function checkRateLimit(ip: string, now: number): { allowed: boolean; retryAfterSec: number } {
  const windowStart = now - RATE_LIMIT_WINDOW_MS;
  const existing = rateLimitLog.get(ip) ?? [];
  const recent = existing.filter((ts) => ts > windowStart);

  if (recent.length >= RATE_LIMIT_MAX_REQUESTS) {
    rateLimitLog.delete(ip);
    rateLimitLog.set(ip, recent);
    const oldest = recent[0] ?? now;
    const retryAfterSec = Math.max(1, Math.ceil((oldest + RATE_LIMIT_WINDOW_MS - now) / 1000));
    return { allowed: false, retryAfterSec };
  }

  recent.push(now);
  rateLimitLog.delete(ip);
  rateLimitLog.set(ip, recent);

  if (rateLimitLog.size > MAX_RATE_LIMIT_CLIENTS) {
    // First prune expired entries
    for (const [key, timestamps] of rateLimitLog.entries()) {
      const pruned = timestamps.filter((ts) => ts > windowStart);
      if (pruned.length === 0) {
        rateLimitLog.delete(key);
      } else {
        rateLimitLog.set(key, pruned);
      }
      if (rateLimitLog.size <= MAX_RATE_LIMIT_CLIENTS) break;
    }

    // Enforce hard eviction cap of oldest Map keys if still above ceiling
    while (rateLimitLog.size > MAX_RATE_LIMIT_CLIENTS) {
      const oldestKey = rateLimitLog.keys().next().value;
      if (oldestKey === undefined) break;
      rateLimitLog.delete(oldestKey);
    }
  }

  return { allowed: true, retryAfterSec: 0 };
}

function readFromCache(cacheKey: string, now: number): GeocodeResult[] | null {
  const entry = geocodeCache.get(cacheKey);
  if (!entry) return null;

  if (entry.expiresAt <= now) {
    geocodeCache.delete(cacheKey);
    return null;
  }

  // Refresh LRU order
  geocodeCache.delete(cacheKey);
  geocodeCache.set(cacheKey, entry);
  return entry.results;
}

function writeToCache(cacheKey: string, results: GeocodeResult[], now: number): void {
  if (geocodeCache.has(cacheKey)) {
    geocodeCache.delete(cacheKey);
  } else if (geocodeCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = geocodeCache.keys().next().value;
    if (oldestKey !== undefined) {
      geocodeCache.delete(oldestKey);
    }
  }

  geocodeCache.set(cacheKey, {
    results,
    expiresAt: now + CACHE_TTL_MS,
  });
}

function cleanText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function normalizePhotonFeatures(payload: PhotonResponse): GeocodeResult[] {
  if (!Array.isArray(payload.features)) return [];

  const results: GeocodeResult[] = [];
  const seen = new Set<string>();

  for (const rawFeature of payload.features) {
    if (!rawFeature || typeof rawFeature !== 'object') continue;
    const feature = rawFeature as PhotonFeature;
    const coords = feature.geometry?.coordinates;
    if (!Array.isArray(coords) || coords.length < 2) continue;

    const rawLng = coords[0];
    const rawLat = coords[1];
    if (typeof rawLng !== 'number' || typeof rawLat !== 'number') continue;
    if (
      !Number.isFinite(rawLat) ||
      !Number.isFinite(rawLng) ||
      rawLat < -90 ||
      rawLat > 90 ||
      rawLng < -180 ||
      rawLng > 180
    ) {
      continue;
    }

    const props = feature.properties ?? {};
    const name = cleanText(props.name) ?? cleanText(props.street);
    const city =
      cleanText(props.city) ??
      cleanText(props.town) ??
      cleanText(props.village) ??
      cleanText(props.county);
    const state = cleanText(props.state);
    const country = cleanText(props.country);
    const rawCode = cleanText(props.countrycode)?.toUpperCase();
    const countryCode = rawCode && /^[A-Z]{2}$/.test(rawCode) ? rawCode : undefined;

    const labelParts: string[] = [];
    const seenParts = new Set<string>();
    for (const part of [name, city, state, country]) {
      if (!part) continue;
      const lower = part.toLowerCase();
      if (!seenParts.has(lower)) {
        seenParts.add(lower);
        labelParts.push(part);
      }
    }

    const label =
      labelParts.length > 0
        ? labelParts.join(', ')
        : `${rawLat.toFixed(4)}, ${rawLng.toFixed(4)}`;

    const dedupeKey = `${label.toLowerCase()}|${rawLat.toFixed(4)}|${rawLng.toFixed(4)}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    const item: GeocodeResult = {
      label,
      lat: rawLat,
      lng: rawLng,
    };
    if (city) item.city = city;
    if (countryCode) item.countryCode = countryCode;

    results.push(item);
  }

  return results;
}

function isAbortError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  return (error as { name?: unknown }).name === 'AbortError';
}

export async function GET(request: Request): Promise<NextResponse> {
  const requestId = resolveRequestId(request);
  const { searchParams } = new URL(request.url);
  const rawQuery = searchParams.get('q') ?? '';
  const query = rawQuery.trim();

  if (query.length < MIN_QUERY_LENGTH || query.length > MAX_QUERY_LENGTH) {
    return NextResponse.json(
      {
        error: `Query must be between ${MIN_QUERY_LENGTH} and ${MAX_QUERY_LENGTH} characters.`,
      },
      { status: 400, headers: { 'Cache-Control': 'no-store', [REQUEST_ID_HEADER]: requestId } }
    );
  }

  const now = Date.now();
  const ip = getClientIp(request);
  const rateCheck = checkRateLimit(ip, now);
  if (!rateCheck.allowed) {
    return NextResponse.json(
      { error: 'Rate limit exceeded. Please try again shortly.' },
      {
        status: 429,
        headers: {
          'Cache-Control': 'no-store',
          'Retry-After': String(rateCheck.retryAfterSec),
          [REQUEST_ID_HEADER]: requestId,
        },
      }
    );
  }

  const cacheKey = query.toLowerCase();
  const cached = readFromCache(cacheKey, now);
  if (cached) {
    return NextResponse.json(
      { results: cached },
      {
        status: 200,
        headers: {
          'Cache-Control': 'public, max-age=300',
          [REQUEST_ID_HEADER]: requestId,
        },
      }
    );
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);

  try {
    const upstreamUrl = `${PHOTON_BASE_URL}?q=${encodeURIComponent(query)}&limit=6&lang=en`;
    const upstreamResponse = await fetch(upstreamUrl, {
      method: 'GET',
      redirect: 'error',
      headers: {
        'User-Agent': RHYVIA_USER_AGENT,
        Accept: 'application/json',
      },
      signal: controller.signal,
    });

    if (!upstreamResponse.ok) {
      logOpsEvent('warn', 'api_geocode_upstream_error', {
        requestId,
        httpStatus: 502,
        upstreamStatus: upstreamResponse.status,
      });
      return NextResponse.json(
        { error: 'Geocoder upstream service returned an error.' },
        { status: 502, headers: { 'Cache-Control': 'no-store', [REQUEST_ID_HEADER]: requestId } }
      );
    }

    const payload: unknown = await upstreamResponse.json();
    if (
      !payload ||
      typeof payload !== 'object' ||
      !Array.isArray((payload as PhotonResponse).features)
    ) {
      logOpsEvent('warn', 'api_geocode_invalid_payload', {
        requestId,
        httpStatus: 502,
      });
      return NextResponse.json(
        { error: 'Geocoder returned an invalid payload.' },
        { status: 502, headers: { 'Cache-Control': 'no-store', [REQUEST_ID_HEADER]: requestId } }
      );
    }

    const results = normalizePhotonFeatures(payload as PhotonResponse);
    writeToCache(cacheKey, results, Date.now());

    return NextResponse.json(
      { results },
      {
        status: 200,
        headers: {
          'Cache-Control': 'public, max-age=300',
          [REQUEST_ID_HEADER]: requestId,
        },
      }
    );
  } catch (error) {
    if (isAbortError(error)) {
      logOpsEvent('warn', 'api_geocode_timeout', {
        requestId,
        httpStatus: 504,
      });
      return NextResponse.json(
        { error: 'Geocoder request timed out' },
        { status: 504, headers: { 'Cache-Control': 'no-store', [REQUEST_ID_HEADER]: requestId } }
      );
    }
    logOpsEvent('error', 'api_geocode_network_error', {
      requestId,
      httpStatus: 502,
      errorCode: extractSafeErrorCode(error, 'GEOCODE_FETCH_ERROR'),
    });
    return NextResponse.json(
      { error: 'Failed to reach geocoder service.' },
      { status: 502, headers: { 'Cache-Control': 'no-store', [REQUEST_ID_HEADER]: requestId } }
    );
  } finally {
    clearTimeout(timeoutId);
  }
}
