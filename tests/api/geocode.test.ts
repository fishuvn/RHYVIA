import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

let GET: (request: Request) => Promise<Response>;

beforeEach(async () => {
  vi.resetModules();
  const mod = await import('@/app/api/geocode/route');
  GET = mod.GET;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('GET /api/geocode', () => {
  it('returns 400 when query is missing or shorter than 2 characters', async () => {
    const emptyRes = await GET(new Request('http://localhost/api/geocode'));
    expect(emptyRes.status).toBe(400);

    const shortRes = await GET(new Request('http://localhost/api/geocode?q=a'));
    expect(shortRes.status).toBe(400);

    const spacesRes = await GET(new Request('http://localhost/api/geocode?q=%20a%20'));
    expect(spacesRes.status).toBe(400);
  });

  it('returns 400 when query exceeds 120 characters', async () => {
    const longQuery = 'x'.repeat(121);
    const res = await GET(
      new Request(`http://localhost/api/geocode?q=${encodeURIComponent(longQuery)}`)
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/120/);
  });

  it('returns 504 gracefully when upstream geocoder aborts/times out', async () => {
    vi.spyOn(global, 'fetch').mockRejectedValueOnce(new DOMException('Timeout', 'AbortError'));
    const res = await GET(new Request('http://localhost/api/geocode?q=Shinjuku'));
    expect(res.status).toBe(504);
    const body = await res.json();
    expect(body.error).toMatch(/timed out/i);
  });

  it('returns 502 when upstream geocoder responds with an error status or network failure', async () => {
    vi.spyOn(global, 'fetch').mockResolvedValueOnce(
      new Response('Upstream Error', { status: 503 })
    );
    const res = await GET(new Request('http://localhost/api/geocode?q=Akihabara'));
    expect(res.status).toBe(502);

    vi.spyOn(global, 'fetch').mockRejectedValueOnce(new TypeError('fetch failed'));
    const netRes = await GET(new Request('http://localhost/api/geocode?q=Shibuya'));
    expect(netRes.status).toBe(502);
  });

  it('normalizes valid Photon GeoJSON responses, filters invalid coords, and caches results', async () => {
    const fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          type: 'FeatureCollection',
          features: [
            {
              type: 'Feature',
              geometry: { type: 'Point', coordinates: [139.7006, 35.6895] },
              properties: {
                name: 'Shinjuku',
                city: 'Tokyo',
                country: 'Japan',
                countrycode: 'jp',
              },
            },
            {
              type: 'Feature',
              geometry: { type: 'Point', coordinates: [999, 35.0] },
              properties: { name: 'Out of Range' },
            },
            {
              type: 'Feature',
              geometry: { type: 'Point', coordinates: [null, null] },
              properties: { name: 'Null Coords' },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const res = await GET(new Request('http://localhost/api/geocode?q=Shinjuku'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.results).toEqual([
      {
        label: 'Shinjuku, Tokyo, Japan',
        lat: 35.6895,
        lng: 139.7006,
        city: 'Tokyo',
        countryCode: 'JP',
      },
    ]);

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [calledUrl, calledInit] = fetchSpy.mock.calls[0];
    expect(String(calledUrl)).toContain('https://photon.komoot.io/api/?q=Shinjuku');
    const headers = calledInit?.headers as Record<string, string>;
    expect(headers['User-Agent']).toContain('RHYVIA/1.0');

    // Second identical request (case-insensitive) should hit TTL cache
    const cachedRes = await GET(new Request('http://localhost/api/geocode?q=shinjuku'));
    expect(cachedRes.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(await cachedRes.json()).toEqual(body);
  });

  it('enforces per-IP rate limiting at 30 requests per minute with 429', async () => {
    vi.spyOn(global, 'fetch').mockImplementation(async () =>
      new Response(JSON.stringify({ type: 'FeatureCollection', features: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    const headers = { 'x-forwarded-for': '203.0.113.42' };

    for (let i = 0; i < 30; i += 1) {
      const res = await GET(
        new Request('http://localhost/api/geocode?q=Tokyo', { headers })
      );
      expect(res.status).toBe(200);
    }

    const blocked = await GET(
      new Request('http://localhost/api/geocode?q=Tokyo', { headers })
    );
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get('Retry-After')).toBeTruthy();

    // A different IP should still be permitted
    const otherIp = await GET(
      new Request('http://localhost/api/geocode?q=Tokyo', {
        headers: { 'x-forwarded-for': '198.51.100.7' },
      })
    );
    expect(otherIp.status).toBe(200);
  });

  it('prefers cf-connecting-ip over x-forwarded-for and uses rightmost x-forwarded-for IP', async () => {
    vi.spyOn(global, 'fetch').mockImplementation(async () =>
      new Response(JSON.stringify({ type: 'FeatureCollection', features: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    // Exhaust limit using spoofed leftmost x-forwarded-for values with the same rightmost proxy IP
    for (let i = 0; i < 30; i += 1) {
      const res = await GET(
        new Request('http://localhost/api/geocode?q=Osaka', {
          headers: { 'x-forwarded-for': `10.0.0.${i}, 203.0.113.99` },
        })
      );
      expect(res.status).toBe(200);
    }

    // Spoofing another leftmost IP still shares rightmost 203.0.113.99 -> blocked
    const spoofBlocked = await GET(
      new Request('http://localhost/api/geocode?q=Osaka', {
        headers: { 'x-forwarded-for': '10.99.99.99, 203.0.113.99' },
      })
    );
    expect(spoofBlocked.status).toBe(429);

    // Trusted cf-connecting-ip takes precedence over x-forwarded-for
    for (let i = 0; i < 30; i += 1) {
      const res = await GET(
        new Request('http://localhost/api/geocode?q=Osaka', {
          headers: {
            'cf-connecting-ip': '198.51.100.55',
            'x-forwarded-for': `10.1.0.${i}, 203.0.113.${i}`,
          },
        })
      );
      expect(res.status).toBe(200);
    }

    const cfBlocked = await GET(
      new Request('http://localhost/api/geocode?q=Osaka', {
        headers: {
          'cf-connecting-ip': '198.51.100.55',
          'x-forwarded-for': '192.0.2.1',
        },
      })
    );
    expect(cfBlocked.status).toBe(429);
  });

  it('enforces hard rate-limit map eviction cap when > 5000 distinct IPs arrive within the window', async () => {
    vi.spyOn(global, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ type: 'FeatureCollection', features: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    // Fill the oldest IP (198.51.0.0) to its full 30-request limit
    const oldestHeaders = { 'cf-connecting-ip': '198.51.0.0' };
    for (let i = 0; i < 30; i += 1) {
      const res = await GET(
        new Request('http://localhost/api/geocode?q=Kyoto', { headers: oldestHeaders })
      );
      expect(res.status).toBe(200);
    }
    const initiallyBlocked = await GET(
      new Request('http://localhost/api/geocode?q=Kyoto', { headers: oldestHeaders })
    );
    expect(initiallyBlocked.status).toBe(429);

    // Send 5005 distinct active IPs within the same 1-minute window to trigger hard eviction
    for (let i = 1; i <= 5005; i += 1) {
      const res = await GET(
        new Request('http://localhost/api/geocode?q=Kyoto', {
          headers: { 'cf-connecting-ip': `198.51.${Math.floor(i / 256)}.${i % 256}` },
        })
      );
      expect(res.status).toBe(200);
    }

    // Oldest IP was evicted by the hard 5000-entry cap so it is allowed again
    const afterEviction = await GET(
      new Request('http://localhost/api/geocode?q=Kyoto', { headers: oldestHeaders })
    );
    expect(afterEviction.status).toBe(200);
  });

  it('returns 502 on malformed upstream payload and disables redirects', async () => {
    const fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify(null), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    const res = await GET(new Request('http://localhost/api/geocode?q=Nagoya'));
    expect(res.status).toBe(502);
    expect(fetchSpy.mock.calls[0]?.[1]?.redirect).toBe('error');
  });
});
