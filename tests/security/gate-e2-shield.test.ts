// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import {
  resetTurnstileReplayCacheForTests,
  resolveTurnstileConfig,
  verifyTurnstileToken,
} from '@/lib/security/turnstile';
import { buildContentSecurityPolicy } from '@/lib/security/headers';
import {
  computeWorkerHmacSignature,
  parseOutboxDrainOptions,
  resetWorkerReplayCacheForTests,
  verifyOutboxWorkerRequest,
} from '@/lib/media/worker-auth';
import {
  hasSupabaseAuthCookie,
  isPrivateOrAccountPath,
  PRIVATE_NO_STORE_CACHE_CONTROL,
} from '@/lib/security/cache';
import { updateSessionAndGuard } from '@/lib/supabase/middleware';
import { MediaService } from '@/lib/media/service';
import {
  PRIVATE_MEDIA_CACHE_CONTROL,
  PUBLIC_MEDIA_CACHE_CONTROL,
} from '@/lib/media/variants';
import { GET as outboxDrainGet } from '@/app/api/v1/media/internal/outbox-drain/route';
import { GET as authCallbackGet } from '@/app/auth/callback/route';
import { GET as songsRouteGet } from '@/app/api/songs/route';
import { resetVenueRateLimitStore } from '@/lib/venues/rate-limit';

function buildCleanTestPng(width = 400, height = 300): Uint8Array {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  const makeChunk = (type: string, data: number[]) => {
    const len = data.length;
    return [
      (len >>> 24) & 0xff,
      (len >>> 16) & 0xff,
      (len >>> 8) & 0xff,
      len & 0xff,
      ...Array.from(type).map((c) => c.charCodeAt(0)),
      ...data,
      0,
      0,
      0,
      0,
    ];
  };
  const ihdr = [
    (width >>> 24) & 0xff,
    (width >>> 16) & 0xff,
    (width >>> 8) & 0xff,
    width & 0xff,
    (height >>> 24) & 0xff,
    (height >>> 16) & 0xff,
    (height >>> 8) & 0xff,
    height & 0xff,
    8,
    2,
    0,
    0,
    0,
  ];
  return new Uint8Array([
    ...sig,
    ...makeChunk('IHDR', ihdr),
    ...makeChunk('IDAT', [0x78, 0x9c, 0x63, 0x00, 0x00, 0x00, 0x02, 0x00, 0x01]),
    ...makeChunk('IEND', []),
  ]);
}

const VALID_PNG_BYTES = buildCleanTestPng(400, 300);

const BASE_TURNSTILE_ENV: Record<string, string> = {
  NODE_ENV: 'production',
  VERCEL: '1',
  NEXT_PUBLIC_SITE_URL: 'https://rhyvia.app',
  NEXT_PUBLIC_TURNSTILE_SITE_KEY: '0x4AAAAAA_TEST_SITEKEY',
  CLOUDFLARE_TURNSTILE_SECRET_KEY: '0x4AAAAAA_TEST_SECRET_VALUE',
  CLOUDFLARE_TURNSTILE_ALLOWED_HOSTNAMES: 'rhyvia.app',
  RHYVIA_TURNSTILE_ENFORCE: 'true',
};

describe('Gate E2.1 Shield — Turnstile verification', () => {
  beforeEach(() => {
    resetTurnstileReplayCacheForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('fails closed in production when Turnstile credentials are missing', async () => {
    const res = await verifyTurnstileToken({
      token: 'valid_token_abc123',
      expectedAction: 'login',
      env: {
        NODE_ENV: 'production',
        VERCEL: '1',
        NEXT_PUBLIC_SITE_URL: 'https://rhyvia.app',
      },
    });

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.reason).toBe('TURNSTILE_MISCONFIGURED');
      expect(res.status).toBe(503);
    }
  });

  it('rejects loopback hostnames in production config', () => {
    const cfg = resolveTurnstileConfig({
      NODE_ENV: 'production',
      VERCEL: '1',
      NEXT_PUBLIC_TURNSTILE_SITE_KEY: '0x4_key',
      CLOUDFLARE_TURNSTILE_SECRET_KEY: '0x4_sec',
      CLOUDFLARE_TURNSTILE_ALLOWED_HOSTNAMES: 'localhost,127.0.0.1',
    });
    expect(cfg.enforced).toBe(true);
    expect(cfg.allowedHostnames.size).toBe(0);
    expect(cfg.configError).toMatch(/non-loopback hostname/i);
  });

  it('verifies a valid fresh token and rejects replay of the same token', async () => {
    const now = Date.parse('2026-12-03T01:00:00Z');
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          success: true,
          challenge_ts: '2026-12-03T00:59:30Z',
          hostname: 'rhyvia.app',
          action: 'register',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const first = await verifyTurnstileToken({
      token: 'tok_unique_001',
      expectedAction: 'register',
      clientIp: '203.0.113.10',
      env: BASE_TURNSTILE_ENV,
      fetchImpl: fetchMock,
      now: () => now,
    });
    expect(first).toEqual({ ok: true, hostname: 'rhyvia.app', action: 'register' });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const replay = await verifyTurnstileToken({
      token: 'tok_unique_001',
      expectedAction: 'register',
      clientIp: '203.0.113.10',
      env: BASE_TURNSTILE_ENV,
      fetchImpl: fetchMock,
      now: () => now + 5_000,
    });
    expect(replay.ok).toBe(false);
    if (!replay.ok) {
      expect(replay.reason).toBe('TURNSTILE_REPLAY');
    }
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('rejects missing, malformed, expired, wrong-action, wrong-hostname, timeout, and duplicate tokens without leaking secrets', async () => {
    const now = Date.parse('2026-12-03T01:00:00Z');

    const missing = await verifyTurnstileToken({
      token: '',
      expectedAction: 'login',
      env: BASE_TURNSTILE_ENV,
    });
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.reason).toBe('TURNSTILE_MISSING_TOKEN');

    const malformed = await verifyTurnstileToken({
      token: 'bad token with spaces <script>',
      expectedAction: 'login',
      env: BASE_TURNSTILE_ENV,
    });
    expect(malformed.ok).toBe(false);
    if (!malformed.ok) expect(malformed.reason).toBe('TURNSTILE_MALFORMED_TOKEN');

    const oversized = await verifyTurnstileToken({
      token: 'a'.repeat(2049),
      expectedAction: 'login',
      env: BASE_TURNSTILE_ENV,
    });
    expect(oversized.ok).toBe(false);
    if (!oversized.ok) expect(oversized.reason).toBe('TURNSTILE_MALFORMED_TOKEN');

    const expired = await verifyTurnstileToken({
      token: 'tok_expired_1',
      expectedAction: 'login',
      env: BASE_TURNSTILE_ENV,
      now: () => now,
      fetchImpl: vi.fn<typeof fetch>().mockResolvedValue(
        new Response(
          JSON.stringify({
            success: true,
            challenge_ts: '2026-12-03T00:54:00Z',
            hostname: 'rhyvia.app',
            action: 'login',
          }),
          { status: 200 }
        )
      ),
    });
    expect(expired.ok).toBe(false);
    if (!expired.ok) expect(expired.reason).toBe('TURNSTILE_EXPIRED');

    const wrongAction = await verifyTurnstileToken({
      token: 'tok_wrong_action_1',
      expectedAction: 'reset_password',
      env: BASE_TURNSTILE_ENV,
      now: () => now,
      fetchImpl: vi.fn<typeof fetch>().mockResolvedValue(
        new Response(
          JSON.stringify({
            success: true,
            challenge_ts: '2026-12-03T00:59:50Z',
            hostname: 'rhyvia.app',
            action: 'login',
          }),
          { status: 200 }
        )
      ),
    });
    expect(wrongAction.ok).toBe(false);
    if (!wrongAction.ok) expect(wrongAction.reason).toBe('TURNSTILE_ACTION_MISMATCH');

    const wrongHost = await verifyTurnstileToken({
      token: 'tok_wrong_host_1',
      expectedAction: 'login',
      env: BASE_TURNSTILE_ENV,
      now: () => now,
      fetchImpl: vi.fn<typeof fetch>().mockResolvedValue(
        new Response(
          JSON.stringify({
            success: true,
            challenge_ts: '2026-12-03T00:59:50Z',
            hostname: 'evil.example',
            action: 'login',
          }),
          { status: 200 }
        )
      ),
    });
    expect(wrongHost.ok).toBe(false);
    if (!wrongHost.ok) expect(wrongHost.reason).toBe('TURNSTILE_HOSTNAME_MISMATCH');

    const timeoutErr = new DOMException('Timed out', 'TimeoutError');
    const timedOut = await verifyTurnstileToken({
      token: 'tok_timeout_1',
      expectedAction: 'login',
      env: BASE_TURNSTILE_ENV,
      fetchImpl: vi.fn<typeof fetch>().mockRejectedValue(timeoutErr),
    });
    expect(timedOut.ok).toBe(false);
    if (!timedOut.ok) {
      expect(timedOut.reason).toBe('TURNSTILE_TIMEOUT');
      expect(timedOut.message).not.toContain('0x4AAAAAA_TEST_SECRET_VALUE');
      expect(timedOut.message).not.toContain('tok_timeout_1');
    }

    const upstreamDup = await verifyTurnstileToken({
      token: 'tok_cf_dup_1',
      expectedAction: 'login',
      env: BASE_TURNSTILE_ENV,
      fetchImpl: vi.fn<typeof fetch>().mockResolvedValue(
        new Response(
          JSON.stringify({ success: false, 'error-codes': ['timeout-or-duplicate'] }),
          { status: 200 }
        )
      ),
    });
    expect(upstreamDup.ok).toBe(false);
    if (!upstreamDup.ok) expect(upstreamDup.reason).toBe('TURNSTILE_REPLAY');
  });

  it('allows https://challenges.cloudflare.com in CSP without adding unsafe-eval or weakening frame-ancestors', () => {
    const csp = buildContentSecurityPolicy({ NEXT_PUBLIC_SITE_URL: 'https://rhyvia.app' });
    expect(csp).toContain("script-src 'self' 'unsafe-inline' https://challenges.cloudflare.com");
    expect(csp).toContain("frame-src 'self' https://challenges.cloudflare.com");
    expect(csp).toContain('https://challenges.cloudflare.com');
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).not.toContain('unsafe-eval');
  });
});

describe('Gate E2.1 Shield — Outbox worker authentication, HMAC replay & bounded options', () => {
  const SECRET = 'super-strong-outbox-worker-secret-32bytes';

  beforeEach(() => {
    resetWorkerReplayCacheForTests();
  });

  it('rejects GET on outbox-drain with 405 and private no-store cache headers', async () => {
    const res = await outboxDrainGet();
    expect(res.status).toBe(405);
    expect(res.headers.get('Cache-Control')).toBe(PRIVATE_MEDIA_CACHE_CONTROL);
  });

  it('enforces HMAC timestamp, signature, and replay rejection when RHYVIA_MEDIA_WORKER_REQUIRE_HMAC=true', () => {
    const nowMs = Date.parse('2026-12-03T01:00:00Z');
    const ts = String(Math.floor(nowMs / 1000));
    const url = 'https://rhyvia.app/api/v1/media/internal/outbox-drain';
    const env = {
      RHYVIA_MEDIA_WORKER_SECRET: SECRET,
      RHYVIA_MEDIA_WORKER_REQUIRE_HMAC: 'true',
    };

    const unsignedReq = new Request(url, {
      method: 'POST',
      headers: { 'x-rhyvia-media-worker-secret': SECRET },
    });
    const unsignedRes = verifyOutboxWorkerRequest(unsignedReq, env, () => nowMs);
    expect(unsignedRes.ok).toBe(false);
    if (!unsignedRes.ok) expect(unsignedRes.status).toBe(401);

    const idemKey = 'tick-2026-12-03T01-00Z';
    const sig = computeWorkerHmacSignature(
      SECRET,
      ts,
      'POST',
      '/api/v1/media/internal/outbox-drain',
      idemKey
    );
    const signedReq = new Request(url, {
      method: 'POST',
      headers: {
        'x-rhyvia-worker-timestamp': ts,
        'x-rhyvia-worker-signature': sig,
        'x-rhyvia-worker-idempotency-key': idemKey,
      },
    });
    const first = verifyOutboxWorkerRequest(signedReq, env, () => nowMs);
    expect(first.ok).toBe(true);
    if (first.ok) expect(first.authMode).toBe('worker_hmac');

    const second = verifyOutboxWorkerRequest(signedReq, env, () => nowMs + 1_000);
    expect(second.ok).toBe(false);
    if (!second.ok) {
      expect(second.status).toBe(409);
      expect(second.code).toBe('WORKER_REPLAY');
    }

    const oldTs = String(Math.floor(nowMs / 1000) - 400);
    const oldSig = computeWorkerHmacSignature(
      SECRET,
      oldTs,
      'POST',
      '/api/v1/media/internal/outbox-drain',
      'tick-old'
    );
    const oldReq = new Request(url, {
      method: 'POST',
      headers: {
        'x-rhyvia-worker-timestamp': oldTs,
        'x-rhyvia-worker-signature': oldSig,
        'x-rhyvia-worker-idempotency-key': 'tick-old',
      },
    });
    const expired = verifyOutboxWorkerRequest(oldReq, env, () => nowMs);
    expect(expired.ok).toBe(false);
    if (!expired.ok) {
      expect(expired.status).toBe(401);
      expect(expired.code).toBe('WORKER_TIMESTAMP_EXPIRED');
    }
  });

  it('clamps outbox batch and execution budget options safely', () => {
    const opts = parseOutboxDrainOptions(
      new Request(
        'https://rhyvia.app/api/v1/media/internal/outbox-drain?sweepLimit=9999&drainLimit=500&leaseSeconds=5&maxDurationMs=999999'
      )
    );
    expect(opts).toEqual({
      sweepLimit: 100,
      drainLimit: 50,
      leaseSeconds: 30,
      maxDurationMs: 25_000,
    });
  });
});

describe('Gate E2.1 Shield — Cache-Control (F-C05), Rate Limiting & OAuth Callback Headers', () => {
  beforeEach(() => {
    resetVenueRateLimitStore();
  });

  it('always writes explicit Cache-Control metadata on finalized R2 objects even when EXIF-free (F-C05)', async () => {
    const putCalls: Array<{ objectKey: string; cacheControl?: string; contentType: string }> = [];
    const makeRecord = (visibility: 'public' | 'private', purpose: 'venue_photo' | 'report_media') => ({
      id: '11111111-1111-4111-8111-111111111111',
      ownerId: '22222222-2222-4222-8222-222222222222',
      provider: 'cloudflare_r2' as const,
      bucket: visibility === 'public' ? 'rhyvia' : 'rhyvia-media-private',
      objectKey:
        visibility === 'public'
          ? 'm/vp/2026/12/11111111-1111-4111-8111-111111111111/src.png'
          : 'm/rm/2026/12/11111111-1111-4111-8111-111111111111/src.png',
      purpose,
      visibility,
      mimeType: 'image/png' as const,
      expectedByteSize: VALID_PNG_BYTES.length,
      byteSize: null,
      width: null,
      height: null,
      orientation: null,
      sha256Checksum: null,
      exifStripped: false,
      variants: {},
      status: 'pending_upload' as const,
      deletionStatus: 'active' as const,
      clientRequestId: null,
      entityType: null,
      entityId: null,
      uploadExpiresAt: '2099-01-01T00:00:00Z',
      finalizedAt: null,
      failureCode: null,
      createdAt: '2026-12-03T00:00:00Z',
      updatedAt: '2026-12-03T00:00:00Z',
    });

    for (const [vis, purpose, expectedCC] of [
      ['public', 'venue_photo', PUBLIC_MEDIA_CACHE_CONTROL],
      ['private', 'report_media', PRIVATE_MEDIA_CACHE_CONTROL],
    ] as const) {
      const rec = makeRecord(vis, purpose);
      const storage = {
        providerName: 'cloudflare_r2' as const,
        bucket: rec.bucket,
        createPresignedUpload: vi.fn(),
        createPresignedDownload: vi.fn().mockResolvedValue({
          url: 'https://signed.example/private',
          expiresAt: '2099-01-01T00:05:00Z',
        }),
        headObject: vi.fn().mockResolvedValue({
          contentLength: VALID_PNG_BYTES.length,
          contentType: 'image/png',
          etag: '"etag-1"',
        }),
        getObjectBytes: vi.fn().mockResolvedValue(new Uint8Array(VALID_PNG_BYTES)),
        putObject: vi.fn().mockImplementation(async (args) => {
          putCalls.push(args);
          return { etag: '"etag-2"', byteSize: args.body.length };
        }),
        deleteObject: vi.fn().mockResolvedValue({ deleted: true, alreadyMissing: false }),
      };
      let currentRec: {
        status: 'pending_upload' | 'processing' | 'ready' | 'failed' | 'pending_delete' | 'deleted';
        byteSize: number | null;
        width: number | null;
        height: number | null;
        orientation: number | null;
        sha256Checksum: string | null;
        exifStripped: boolean;
        variants: Record<string, string>;
        finalizedAt: string | null;
      } & Omit<typeof rec, 'status'> = { ...rec };
      const repo = {
        findById: vi.fn().mockImplementation(async () => currentRec),
        findByOwnerAndClientRequestId: vi.fn().mockResolvedValue(null),
        getUserQuotaUsage: vi.fn().mockResolvedValue({
          activeObjectCount: 0,
          activeTotalBytes: 0,
          recentAuthorizations: 0,
        }),
        createPendingMedia: vi.fn().mockResolvedValue(rec),
        markProcessing: vi.fn().mockImplementation(async () => {
          currentRec = { ...currentRec, status: 'processing' as const };
          return true;
        }),
        markReady: vi.fn().mockImplementation(async (args) => {
          currentRec = {
            ...currentRec,
            status: 'ready' as const,
            byteSize: args.byteSize,
            width: args.width,
            height: args.height,
            orientation: args.orientation,
            sha256Checksum: args.sha256Checksum,
            exifStripped: true,
            variants: args.variants,
            finalizedAt: args.finalizedAt,
          };
          return currentRec;
        }),
        markFailed: vi.fn().mockResolvedValue(undefined),
        markDeleted: vi.fn().mockResolvedValue(true),
        detachMediaFromEntities: vi.fn().mockResolvedValue(undefined),
        markPendingDeleteAndEnqueue: vi.fn().mockResolvedValue(undefined),
        claimDeletionJobs: vi.fn().mockResolvedValue([]),
        completeDeletionJob: vi.fn().mockResolvedValue(undefined),
        listExpiredPendingUploads: vi.fn().mockResolvedValue([]),
      };

      const svc = new MediaService({
        repository: repo,
        provider: storage,
        privateProvider: storage,
        delivery: {
          publicBaseUrl: 'https://media.rhyvia.app',
          imagesTransformEnabled: false,
          imagesTransformBaseUrl: null,
          uploadTtlSeconds: 300,
          signedReadTtlSeconds: 300,
        },
      });

      const out = await svc.completeUpload(
        { id: rec.ownerId, role: 'user', is_banned: false },
        rec.id
      );
      expect(out.ok).toBe(true);
      expect(putCalls[putCalls.length - 1]?.cacheControl).toBe(expectedCC);
    }
  });

  it('applies private, no-store cache headers to private/auth/cookie routes while keeping public routes cacheable', async () => {
    expect(isPrivateOrAccountPath('/profile')).toBe(true);
    expect(isPrivateOrAccountPath('/mod')).toBe(true);
    expect(isPrivateOrAccountPath('/auth/login')).toBe(true);
    expect(isPrivateOrAccountPath('/map')).toBe(false);
    expect(hasSupabaseAuthCookie(['sb-abc-auth-token'])).toBe(true);
    expect(hasSupabaseAuthCookie(['theme'])).toBe(false);

    const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const prevKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    const prevSiteUrl = process.env.NEXT_PUBLIC_SITE_URL;
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    process.env.NEXT_PUBLIC_SITE_URL = 'https://rhyvia.app';
    try {
      const authRes = await updateSessionAndGuard(new NextRequest('https://rhyvia.app/auth/login'));
      expect(authRes.headers.get('Cache-Control')).toBe(PRIVATE_NO_STORE_CACHE_CONTROL);
      expect(authRes.headers.get('Vary')).toContain('Cookie');

      const mapWithCookie = new NextRequest('https://rhyvia.app/map', {
        headers: { cookie: 'sb-prodref-auth-token=opaque' },
      });
      const authMapRes = await updateSessionAndGuard(mapWithCookie);
      expect(authMapRes.headers.get('Cache-Control')).toBe(PRIVATE_NO_STORE_CACHE_CONTROL);

      const anonMapRes = await updateSessionAndGuard(new NextRequest('https://rhyvia.app/map'));
      expect(anonMapRes.headers.get('Cache-Control')).toBeNull();

      const cbRes = await authCallbackGet(new NextRequest('https://rhyvia.app/auth/callback'));
      expect(cbRes.headers.get('Cache-Control')).toBe(PRIVATE_NO_STORE_CACHE_CONTROL);
    } finally {
      if (prevUrl !== undefined) process.env.NEXT_PUBLIC_SUPABASE_URL = prevUrl;
      if (prevKey !== undefined) process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = prevKey;
      if (prevSiteUrl !== undefined) process.env.NEXT_PUBLIC_SITE_URL = prevSiteUrl;
      else delete process.env.NEXT_PUBLIC_SITE_URL;
    }
  });

  it('enforces per-IP rate limiting with 429 and no-store on /api/songs', async () => {
    const ip = '198.51.100.77';
    let lastStatus = 200;
    let lastCacheControl: string | null = null;
    for (let i = 0; i < 61; i += 1) {
      const res = await songsRouteGet(
        new Request('https://rhyvia.app/api/songs?limit=10', {
          headers: { 'cf-connecting-ip': ip },
        })
      );
      lastStatus = res.status;
      lastCacheControl = res.headers.get('Cache-Control');
    }
    expect(lastStatus).toBe(429);
    expect(lastCacheControl).toBe('no-store');
  });
});
