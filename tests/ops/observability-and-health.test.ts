// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockIsSupabaseConfigured = vi.fn<() => boolean>();
const mockCreatePublicSupabaseClient = vi.fn();

vi.mock('@/lib/env', () => ({
  isSupabaseConfigured: () => mockIsSupabaseConfigured(),
}));

vi.mock('@/lib/supabase/public', () => ({
  createPublicSupabaseClient: () => mockCreatePublicSupabaseClient(),
}));

import { GET as getHealth } from '@/app/api/v1/health/route';
import { readMaintenanceState, type AppConfigQueryClient } from '@/lib/maintenance/server';
import { evaluateMaintenanceGate } from '@/lib/maintenance/status';
import {
  extractSafeErrorCode,
  logOpsEvent,
  REQUEST_ID_HEADER,
  resolveRequestId,
  sanitizeLogFields,
} from '@/lib/ops/observability';
import { resetVenueRateLimitStore } from '@/lib/venues/rate-limit';

describe('Phase 5 — Observability redaction & correlation IDs', () => {
  it('sanitizes inbound correlation IDs and rejects header/log injection values', () => {
    const reqGood = new Request('https://rhyvia.app/api/v1/health', {
      headers: { 'x-request-id': 'req_abc-123:trace.1' },
    });
    expect(resolveRequestId(reqGood)).toBe('req_abc-123:trace.1');

    const reqInjected = new Request('https://rhyvia.app/api/v1/health', {
      headers: { 'x-request-id': 'bad value with spaces' },
    });
    const fallback = resolveRequestId(reqInjected);
    expect(fallback).toMatch(/^[0-9a-f-]{36}$/i);
    expect(fallback).not.toContain('bad value');

    const reqCfRay = new Request('https://rhyvia.app/api/v1/health', {
      headers: { 'cf-ray': '8f1234567890abcd-NRT', 'x-request-id': 'spoofed-client-id' },
    });
    expect(resolveRequestId(reqCfRay)).toBe('8f1234567890abcd-NRT');

    const reqVercel = new Request('https://rhyvia.app/api/v1/health', {
      headers: { 'x-vercel-id': 'hkg1::iad1::abc123', 'x-request-id': 'spoofed-client-id' },
    });
    expect(resolveRequestId(reqVercel)).toBe('hkg1::iad1::abc123');
  });

  it('strictly redacts passwords, tokens, JWTs, SigV4 signatures, URI credentials, camelCase PII, emails, IPs, and GPS coordinates', () => {
    const sanitized = sanitizeLogFields({
      requestId: 'req-001',
      password: 'plain-password',
      service_role_key: 'sb_secret_super_secret_token_1234',
      serviceRole: 'camel-service-role',
      privateKey: 'camel-private-key',
      clientIp: '198.51.100.22',
      remoteIp: '198.51.100.23',
      accessToken: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1MSJ9.signaturesignature',
      signedUrl: 'https://r2.example/m/rm/1.jpg?X-Amz-Signature=abcdef1234567890',
      email: 'player@example.com',
      lat: 35.6595,
      lng: 139.7004,
      lon: 139.7004,
      ip: '203.0.113.10',
      note: 'Bearer supersecrettoken1234 contact alice@rhyvia.org key sb_secret_1234567890 X-Amz-Signature=deadbeef postgres://admin:db_secret_pass@localhost:5432/app',
      errorObj: new Error('Internal failure'),
      rawObj: { secret: 'must-not-appear' },
    });

    const serialized = JSON.stringify(sanitized);
    expect(sanitized.password).toBe('[REDACTED]');
    expect(sanitized.service_role_key).toBe('[REDACTED]');
    expect(sanitized.serviceRole).toBe('[REDACTED]');
    expect(sanitized.privateKey).toBe('[REDACTED]');
    expect(sanitized.clientIp).toBe('[REDACTED]');
    expect(sanitized.remoteIp).toBe('[REDACTED]');
    expect(sanitized.accessToken).toBe('[REDACTED]');
    expect(sanitized.signedUrl).toBe('[REDACTED]');
    expect(sanitized.email).toBe('[REDACTED]');
    expect(sanitized.lat).toBe('[REDACTED]');
    expect(sanitized.lng).toBe('[REDACTED]');
    expect(sanitized.lon).toBe('[REDACTED]');
    expect(sanitized.ip).toBe('[REDACTED]');
    expect(sanitized.rawObj).toBe('[OMITTED_OBJECT]');
    expect(serialized).not.toContain('plain-password');
    expect(serialized).not.toContain('super_secret_token');
    expect(serialized).not.toContain('camel-service-role');
    expect(serialized).not.toContain('camel-private-key');
    expect(serialized).not.toContain('198.51.100.22');
    expect(serialized).not.toContain('db_secret_pass');
    expect(serialized).not.toContain('signaturesignature');
    expect(serialized).not.toContain('abcdef1234567890');
    expect(serialized).not.toContain('player@example.com');
    expect(serialized).not.toContain('alice@rhyvia.org');
    expect(serialized).not.toContain('supersecrettoken1234');
    expect(serialized).not.toContain('deadbeef');
    expect(serialized).not.toContain('35.6595');
    expect(serialized).not.toContain('must-not-appear');
  });

  it('extracts bounded safe error codes without leaking SQL payloads', () => {
    expect(extractSafeErrorCode({ code: 'PGRST301', message: 'secret sql' })).toBe('PGRST301');
    expect(extractSafeErrorCode({ status: 503 })).toBe('HTTP_503');
    expect(extractSafeErrorCode({ code: 'DROP TABLE; --' }, 'SAFE_FALLBACK')).toBe('SAFE_FALLBACK');
  });
});

describe('Phase 5 — GET /api/v1/health & controlled failure detection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetVenueRateLimitStore();
    mockIsSupabaseConfigured.mockReturnValue(true);
  });

  it('remains reachable during active maintenance windows', () => {
    expect(
      evaluateMaintenanceGate(
        '/api/v1/health',
        { active: true, message: 'Scheduled maintenance' },
        null,
        { method: 'GET' }
      )
    ).toEqual({ action: 'allow' });
  });

  it('returns 200 healthy with private no-store headers, correlation ID, and zero secret exposure', async () => {
    mockCreatePublicSupabaseClient.mockReturnValue({
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: { maintenance_active: false, maintenance_message: null },
              error: null,
            }),
          }),
        }),
      }),
    });

    const req = new Request('https://rhyvia.app/api/v1/health', {
      headers: {
        'x-request-id': 'health-check-001',
        'cf-connecting-ip': '203.0.113.55',
      },
    });
    const res = await getHealth(req);
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('private, no-store, max-age=0');
    expect(res.headers.get(REQUEST_ID_HEADER)).toBe('health-check-001');

    const body = await res.json();
    expect(body).toMatchObject({
      ok: true,
      status: 'healthy',
      requestId: 'health-check-001',
      checks: {
        database: { status: 'ok' },
        maintenance: { active: false },
      },
    });
    expect(typeof body.checks.database.latencyMs).toBe('number');
    expect(typeof body.checks.capabilities.mediaPipelineConfigured).toBe('boolean');
  });

  it('detects and diagnoses controlled database failure with HTTP 503 + structured JSON alert log and zero secret leakage', async () => {
    mockCreatePublicSupabaseClient.mockReturnValue({
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: null,
              error: {
                code: 'PGRST500',
                message: 'postgres://postgres:SUPER_SECRET_PASS@db.internal:5432/postgres connection refused',
              },
            }),
          }),
        }),
      }),
    });

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const req = new Request('https://rhyvia.app/api/v1/health', {
        headers: {
          'x-request-id': 'drill-failure-trace-99',
          'cf-connecting-ip': '203.0.113.56',
        },
      });
      const res = await getHealth(req);
      expect(res.status).toBe(503);
      expect(res.headers.get('Cache-Control')).toBe('private, no-store, max-age=0');
      expect(res.headers.get(REQUEST_ID_HEADER)).toBe('drill-failure-trace-99');

      const body = await res.json();
      expect(body).toMatchObject({
        ok: false,
        status: 'unhealthy',
        requestId: 'drill-failure-trace-99',
        checks: {
          database: { status: 'error' },
        },
      });
      expect(JSON.stringify(body)).not.toContain('SUPER_SECRET_PASS');
      expect(JSON.stringify(body)).not.toContain('db.internal');

      expect(errorSpy).toHaveBeenCalledTimes(1);
      const logged = JSON.parse(String(errorSpy.mock.calls[0][0])) as Record<string, unknown>;
      expect(logged).toMatchObject({
        level: 'error',
        service: 'rhyvia-web',
        event: 'health_check_database_failed',
        requestId: 'drill-failure-trace-99',
        httpStatus: 503,
        errorCode: 'PGRST500',
      });
      expect(JSON.stringify(logged)).not.toContain('SUPER_SECRET_PASS');
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('distinguishes degraded unconfigured boot (200) from strict unconfigured failure (503)', async () => {
    mockIsSupabaseConfigured.mockReturnValue(false);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const soft = await getHealth(
        new Request('https://rhyvia.app/api/v1/health', {
          headers: { 'cf-connecting-ip': '203.0.113.57' },
        })
      );
      expect(soft.status).toBe(200);
      expect(await soft.json()).toMatchObject({
        ok: true,
        status: 'degraded',
        checks: { database: { status: 'unconfigured' } },
      });

      const strict = await getHealth(
        new Request('https://rhyvia.app/api/v1/health?strict=1', {
          headers: { 'cf-connecting-ip': '203.0.113.57' },
        })
      );
      expect(strict.status).toBe(503);
      expect(await strict.json()).toMatchObject({
        ok: false,
        status: 'unhealthy',
        checks: { database: { status: 'unconfigured' } },
      });
      expect(warnSpy).toHaveBeenCalledTimes(1);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('enforces 120 req/min/IP rate limiting with HTTP 429, Retry-After, private no-store, X-Request-Id, and zero DB probing', async () => {
    mockCreatePublicSupabaseClient.mockReturnValue({
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: { maintenance_active: false, maintenance_message: null },
              error: null,
            }),
          }),
        }),
      }),
    });

    for (let i = 0; i < 120; i += 1) {
      const res = await getHealth(
        new Request('https://rhyvia.fishu.io.vn/api/v1/health', {
          headers: {
            'cf-connecting-ip': '203.0.113.77',
            'x-request-id': `health-rl-${i}`,
          },
        })
      );
      expect(res.status).toBe(200);
    }

    expect(mockCreatePublicSupabaseClient).toHaveBeenCalledTimes(120);

    const limitedRes = await getHealth(
      new Request('https://rhyvia.fishu.io.vn/api/v1/health', {
        headers: {
          'cf-connecting-ip': '203.0.113.77',
          'x-request-id': 'health-rl-blocked-121',
        },
      })
    );
    expect(limitedRes.status).toBe(429);
    const retryAfter = Number(limitedRes.headers.get('Retry-After'));
    expect(Number.isInteger(retryAfter)).toBe(true);
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(retryAfter).toBeLessThanOrEqual(60);
    expect(limitedRes.headers.get('Cache-Control')).toBe('private, no-store, max-age=0');
    expect(limitedRes.headers.get(REQUEST_ID_HEADER)).toBe('health-rl-blocked-121');

    const limitedBody = await limitedRes.json();
    expect(limitedBody).toEqual({
      error: 'Rate limit exceeded. Please retry shortly.',
      requestId: 'health-rl-blocked-121',
    });

    // Database probe must not run after rate limiting
    expect(mockCreatePublicSupabaseClient).toHaveBeenCalledTimes(120);
  });

  it('aborts a stalled health database probe after 3s, returns 503 unhealthy, and emits a safe structured error log', async () => {
    vi.useFakeTimers();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      let aborted = false;
      mockCreatePublicSupabaseClient.mockReturnValue({
        from: () => ({
          select: () => ({
            eq: () => ({
              abortSignal: (signal: AbortSignal) => {
                signal.addEventListener('abort', () => {
                  aborted = true;
                });
                return { maybeSingle: () => new Promise(() => {}) };
              },
              maybeSingle: () => new Promise(() => {}),
            }),
          }),
        }),
      });

      const req = new Request('https://rhyvia.fishu.io.vn/api/v1/health', {
        headers: {
          'x-request-id': 'health-timeout-001',
          'cf-connecting-ip': '203.0.113.78',
        },
      });
      const resPromise = getHealth(req);
      await vi.advanceTimersByTimeAsync(3000);
      const res = await resPromise;

      expect(aborted).toBe(true);
      expect(res.status).toBe(503);
      expect(res.headers.get('Cache-Control')).toBe('private, no-store, max-age=0');
      expect(res.headers.get(REQUEST_ID_HEADER)).toBe('health-timeout-001');

      const body = await res.json();
      expect(body).toMatchObject({
        ok: false,
        status: 'unhealthy',
        requestId: 'health-timeout-001',
        checks: {
          database: { status: 'error' },
          maintenance: { active: false },
        },
      });
      expect(body.checks.database.latencyMs).toBeGreaterThanOrEqual(3000);
      expect(JSON.stringify(body)).not.toContain('postgres://');
      expect(JSON.stringify(body)).not.toContain('Database probe timed out');

      expect(errorSpy).toHaveBeenCalledTimes(1);
      const logged = JSON.parse(String(errorSpy.mock.calls[0][0])) as Record<string, unknown>;
      expect(logged).toMatchObject({
        level: 'error',
        service: 'rhyvia-web',
        event: 'health_check_database_failed',
        requestId: 'health-timeout-001',
        httpStatus: 503,
        errorCode: 'DB_PROBE_TIMEOUT',
      });
      expect(JSON.stringify(logged)).not.toContain('postgres://');
    } finally {
      errorSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it('handles late deferred query rejection after timeout abort cleanly in both health probe and readMaintenanceState', async () => {
    vi.useFakeTimers();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      // 1. Health endpoint deferred query rejecting after Promise.race settles on timeout
      let healthAborted = false;
      let rejectHealthQuery: ((reason?: unknown) => void) | undefined;
      mockCreatePublicSupabaseClient.mockReturnValue({
        from: () => ({
          select: () => ({
            eq: () => ({
              abortSignal: (signal: AbortSignal) => {
                signal.addEventListener('abort', () => {
                  healthAborted = true;
                });
                return {
                  maybeSingle: () =>
                    new Promise((_, reject) => {
                      rejectHealthQuery = reject;
                    }),
                };
              },
              maybeSingle: () =>
                new Promise((_, reject) => {
                  rejectHealthQuery = reject;
                }),
            }),
          }),
        }),
      });

      const healthResPromise = getHealth(
        new Request('https://rhyvia.fishu.io.vn/api/v1/health', {
          headers: {
            'x-request-id': 'health-late-reject-001',
            'cf-connecting-ip': '203.0.113.79',
          },
        })
      );
      await vi.advanceTimersByTimeAsync(3000);
      const healthRes = await healthResPromise;
      expect(healthAborted).toBe(true);
      expect(healthRes.status).toBe(503);

      // Trigger late rejection on the losing deferred promise after Promise.race settled
      rejectHealthQuery?.(new DOMException('The operation was aborted.', 'AbortError'));
      await Promise.resolve();

      // 2. readMaintenanceState deferred query rejecting after Promise.race resolves timeout
      let maintAborted = false;
      let rejectMaintQuery: ((reason?: unknown) => void) | undefined;
      const deferredMaintClient = {
        from: () => ({
          select: () => ({
            eq: () => ({
              abortSignal: (signal: AbortSignal) => {
                signal.addEventListener('abort', () => {
                  maintAborted = true;
                });
                return {
                  maybeSingle: () =>
                    new Promise((_, reject) => {
                      rejectMaintQuery = reject;
                    }),
                };
              },
              maybeSingle: () =>
                new Promise((_, reject) => {
                  rejectMaintQuery = reject;
                }),
            }),
          }),
        }),
      } as unknown as AppConfigQueryClient;

      const maintPromise = readMaintenanceState(deferredMaintClient, 2000);
      await vi.advanceTimersByTimeAsync(2000);
      const maintState = await maintPromise;
      expect(maintAborted).toBe(true);
      expect(maintState).toEqual({ active: false, message: null });

      rejectMaintQuery?.(new DOMException('The operation was aborted.', 'AbortError'));
      await Promise.resolve();
    } finally {
      errorSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it('bounds readMaintenanceState with a timeout and aborts the underlying query signal cleanly', async () => {
    let aborted = false;
    const stalledClient = {
      from: () => ({
        select: () => ({
          eq: () => ({
            abortSignal: (signal: AbortSignal) => {
              signal.addEventListener('abort', () => {
                aborted = true;
              });
              return { maybeSingle: () => new Promise(() => {}) };
            },
            maybeSingle: () => new Promise(() => {}),
          }),
        }),
      }),
    } as unknown as AppConfigQueryClient;

    const started = Date.now();
    const state = await readMaintenanceState(stalledClient, 40);
    expect(state).toEqual({ active: false, message: null });
    expect(aborted).toBe(true);
    expect(Date.now() - started).toBeLessThan(500);
  });

  it('emits structured JSON via logOpsEvent without allowing caller fields to clobber reserved envelope keys', () => {
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      const payload = logOpsEvent('info', 'drill_event', {
        requestId: 'req-info-1',
        ok: true,
        event: 'spoofed_event',
        level: 'error',
        service: 'spoofed-service',
      });
      expect(payload).toMatchObject({
        level: 'info',
        service: 'rhyvia-web',
        event: 'drill_event',
        requestId: 'req-info-1',
        ok: true,
      });
      expect(infoSpy).toHaveBeenCalledTimes(1);
    } finally {
      infoSpy.mockRestore();
    }
  });
});
