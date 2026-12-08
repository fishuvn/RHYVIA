import { describe, it, expect, vi, afterEach } from 'vitest';
import { CloudflareR2Provider } from '@/lib/media/r2-provider';
import { MediaProviderError } from '@/lib/media/provider';
import type { CloudflareR2Config } from '@/lib/media/config';

const VALID_OBJECT_KEY = 'm/vp/2026/12/33333333-3333-4333-8333-333333333333/src.webp';

function makeConfig(overrides: Partial<CloudflareR2Config> = {}): CloudflareR2Config {
  return {
    provider: 'cloudflare_r2',
    accountId: 'acc123',
    bucket: 'rhyvia-media-staging',
    privateBucket: 'rhyvia-media-private-staging',
    accessKeyId: 'AKIA_SECRET_KEY_ID_NEVER_LOG',
    secretAccessKey: 'SUPER_SECRET_ACCESS_KEY_NEVER_LOG',
    endpoint: 'https://acc123.r2.cloudflarestorage.com',
    publicBaseUrl: 'https://media-staging.rhyvia.app',
    imagesTransformEnabled: false,
    imagesTransformBaseUrl: null,
    uploadTtlSeconds: 300,
    signedReadTtlSeconds: 300,
    requestTimeoutMs: 50,
    maxRetries: 0,
    ...overrides,
  };
}

describe('Fix B — Cloudflare R2 Response-Body Timeout, Bounded Streaming & Bounded Cancellation', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('aborts on header timeout and throws retryable MediaProviderError(TIMEOUT)', async () => {
    const logSpy = vi.fn();
    let abortedSignal = false;

    const mockFetch: typeof fetch = (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          'abort',
          () => {
            abortedSignal = true;
            const err = new Error('aborted');
            err.name = 'AbortError';
            reject(err);
          },
          { once: true }
        );
      });

    const provider = new CloudflareR2Provider(makeConfig({ requestTimeoutMs: 30, maxRetries: 0 }), {
      fetchImpl: mockFetch,
      sleepImpl: async () => {},
      logger: logSpy,
    });

    await expect(provider.getObjectBytes(VALID_OBJECT_KEY, 1024)).rejects.toMatchObject({
      name: 'MediaProviderError',
      code: 'TIMEOUT',
      retryable: true,
    });
    expect(abortedSignal).toBe(true);
    expect(JSON.stringify(logSpy.mock.calls)).not.toContain('SUPER_SECRET_ACCESS_KEY_NEVER_LOG');
    expect(JSON.stringify(logSpy.mock.calls)).not.toContain('AKIA_SECRET_KEY_ID_NEVER_LOG');
  });

  it('keeps timeout active through body consumption, aborts a stalled stream after fast headers, and cancels reader', async () => {
    const logSpy = vi.fn();
    let streamCancelled = false;

    const mockFetch: typeof fetch = async () => {
      const stalledStream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array([1, 2, 3, 4]));
        },
        cancel() {
          streamCancelled = true;
        },
      });
      return new Response(stalledStream, { status: 200 });
    };

    const provider = new CloudflareR2Provider(makeConfig({ requestTimeoutMs: 40, maxRetries: 0 }), {
      fetchImpl: mockFetch,
      sleepImpl: async () => {},
      logger: logSpy,
    });

    await expect(provider.getObjectBytes(VALID_OBJECT_KEY, 1024)).rejects.toMatchObject({
      name: 'MediaProviderError',
      code: 'TIMEOUT',
      retryable: true,
    });
    expect(streamCancelled).toBe(true);
    expect(logSpy).toHaveBeenCalledWith('request_timeout', { method: 'GET', attempt: 1 });
  });

  it('rejects oversized declared Content-Length immediately without reading body chunks and cancels stream', async () => {
    let pullCount = 0;
    let cancelled = false;

    const mockFetch: typeof fetch = async () => {
      const stream = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            pullCount += 1;
            controller.enqueue(new Uint8Array(512));
          },
          cancel() {
            cancelled = true;
          },
        },
        { highWaterMark: 0 }
      );
      return new Response(stream, {
        status: 200,
        headers: { 'content-length': '2048' },
      });
    };

    const provider = new CloudflareR2Provider(makeConfig({ maxRetries: 2 }), {
      fetchImpl: mockFetch,
      sleepImpl: async () => {},
      logger: vi.fn(),
    });

    await expect(provider.getObjectBytes(VALID_OBJECT_KEY, 1024)).rejects.toMatchObject({
      name: 'MediaProviderError',
      code: 'PAYLOAD_TOO_LARGE',
      retryable: false,
      httpStatus: 413,
    });
    expect(pullCount).toBe(0);
    expect(cancelled).toBe(true);
  });

  it('enforces maxBytes incrementally on missing Content-Length and cancels stream before reading remaining chunks', async () => {
    let chunksEmitted = 0;
    let streamCancelled = false;
    let fetchCalls = 0;

    const mockFetch: typeof fetch = async () => {
      fetchCalls += 1;
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          chunksEmitted += 1;
          if (chunksEmitted <= 10) {
            controller.enqueue(new Uint8Array(400).fill(chunksEmitted));
          } else {
            controller.close();
          }
        },
        cancel() {
          streamCancelled = true;
        },
      });
      return new Response(stream, { status: 200 });
    };

    const provider = new CloudflareR2Provider(makeConfig({ requestTimeoutMs: 5000, maxRetries: 2 }), {
      fetchImpl: mockFetch,
      sleepImpl: async () => {},
      logger: vi.fn(),
    });

    await expect(provider.getObjectBytes(VALID_OBJECT_KEY, 1000)).rejects.toMatchObject({
      name: 'MediaProviderError',
      code: 'PAYLOAD_TOO_LARGE',
      retryable: false,
      httpStatus: 413,
    });
    expect(streamCancelled).toBe(true);
    expect(chunksEmitted).toBeLessThanOrEqual(4);
    expect(fetchCalls).toBe(1);
  });

  it('rejects misleading small Content-Length when streamed payload exceeds maxBytes', async () => {
    let streamCancelled = false;
    let emitted = 0;

    const mockFetch: typeof fetch = async () => {
      const stream = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            emitted += 1;
            if (emitted <= 4) {
              controller.enqueue(new Uint8Array(600));
            } else {
              controller.close();
            }
          },
          cancel() {
            streamCancelled = true;
          },
        },
        { highWaterMark: 0 }
      );
      return new Response(stream, {
        status: 200,
        headers: { 'content-length': '128' },
      });
    };

    const provider = new CloudflareR2Provider(makeConfig({ requestTimeoutMs: 5000, maxRetries: 1 }), {
      fetchImpl: mockFetch,
      sleepImpl: async () => {},
      logger: vi.fn(),
    });

    await expect(provider.getObjectBytes(VALID_OBJECT_KEY, 1000)).rejects.toMatchObject({
      name: 'MediaProviderError',
      code: 'PAYLOAD_TOO_LARGE',
      retryable: false,
      httpStatus: 413,
    });
    expect(streamCancelled).toBe(true);
  });

  it('maps interrupted/errored streams cleanly to retryable MediaProviderError(NETWORK_ERROR)', async () => {
    const logSpy = vi.fn();
    let calls = 0;

    const mockFetch: typeof fetch = async () => {
      calls += 1;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array([10, 20]));
          controller.error(new Error('ECONNRESET'));
        },
      });
      return new Response(stream, { status: 200 });
    };

    const provider = new CloudflareR2Provider(makeConfig({ requestTimeoutMs: 5000, maxRetries: 1 }), {
      fetchImpl: mockFetch,
      sleepImpl: async () => {},
      logger: logSpy,
    });

    await expect(provider.getObjectBytes(VALID_OBJECT_KEY, 1024)).rejects.toMatchObject({
      name: 'MediaProviderError',
      code: 'NETWORK_ERROR',
      retryable: true,
    });
    expect(calls).toBe(2);
    expect(logSpy).toHaveBeenCalledWith('network_error', { method: 'GET', attempt: 1 });
    expect(logSpy).toHaveBeenCalledWith('network_error', { method: 'GET', attempt: 2 });
  });

  it('Finding 3 regression: never hangs when stream.cancel() never settles across Content-Length overflow, streaming overflow, retryable 503, pre-aborted entry, rejecting cancel, and abort during cancel', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);

    try {
      const makeHangingCancelStream = (initialChunk?: Uint8Array) => {
        let cancelCalled = false;
        const stream = new ReadableStream<Uint8Array>(
          {
            start(controller) {
              if (initialChunk) controller.enqueue(initialChunk);
            },
            pull() {},
            cancel() {
              cancelCalled = true;
              return new Promise<void>(() => {});
            },
          },
          { highWaterMark: 0 }
        );
        return { stream, wasCancelled: () => cancelCalled };
      };

      // 1. Oversized Content-Length + never-settling cancel() -> settles promptly with PAYLOAD_TOO_LARGE
      const s1 = makeHangingCancelStream();
      const p1 = new CloudflareR2Provider(makeConfig({ requestTimeoutMs: 120, maxRetries: 0 }), {
        fetchImpl: async () =>
          new Response(s1.stream, { status: 200, headers: { 'content-length': '99999' } }),
        sleepImpl: async () => {},
        logger: vi.fn(),
      });
      const t1 = Date.now();
      await expect(p1.getObjectBytes(VALID_OBJECT_KEY, 100)).rejects.toMatchObject({
        code: 'PAYLOAD_TOO_LARGE',
        retryable: false,
        httpStatus: 413,
      });
      expect(Date.now() - t1).toBeLessThan(120);
      expect(s1.wasCancelled()).toBe(true);

      // 2. Oversized streaming chunk + never-settling reader.cancel() -> settles promptly with PAYLOAD_TOO_LARGE
      const s2 = makeHangingCancelStream(new Uint8Array(250));
      const p2 = new CloudflareR2Provider(makeConfig({ requestTimeoutMs: 120, maxRetries: 0 }), {
        fetchImpl: async () => new Response(s2.stream, { status: 200 }),
        sleepImpl: async () => {},
        logger: vi.fn(),
      });
      const t2 = Date.now();
      await expect(p2.getObjectBytes(VALID_OBJECT_KEY, 100)).rejects.toMatchObject({
        code: 'PAYLOAD_TOO_LARGE',
        retryable: false,
        httpStatus: 413,
      });
      expect(Date.now() - t2).toBeLessThan(120);
      expect(s2.wasCancelled()).toBe(true);

      // 3. Retryable HTTP 503 with unread never-settling cancel body -> cancels boundedly and succeeds on retry
      const s3 = makeHangingCancelStream();
      let calls3 = 0;
      const p3 = new CloudflareR2Provider(makeConfig({ requestTimeoutMs: 120, maxRetries: 1 }), {
        fetchImpl: async () => {
          calls3 += 1;
          if (calls3 === 1) return new Response(s3.stream, { status: 503 });
          return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
        },
        sleepImpl: async () => {},
        logger: vi.fn(),
      });
      expect(await p3.getObjectBytes(VALID_OBJECT_KEY, 100)).toEqual(new Uint8Array([1, 2, 3]));
      expect(calls3).toBe(2);
      expect(s3.wasCancelled()).toBe(true);

      // 4. Timeout before body consumption begins (fetch resolves right after abort fires) + hanging cancel
      const s4 = makeHangingCancelStream();
      const p4 = new CloudflareR2Provider(makeConfig({ requestTimeoutMs: 25, maxRetries: 0 }), {
        fetchImpl: async () => {
          await new Promise((r) => setTimeout(r, 40));
          return new Response(s4.stream, { status: 200 });
        },
        sleepImpl: async () => {},
        logger: vi.fn(),
      });
      const t4 = Date.now();
      await expect(p4.getObjectBytes(VALID_OBJECT_KEY, 100)).rejects.toMatchObject({
        code: 'TIMEOUT',
        retryable: true,
      });
      expect(Date.now() - t4).toBeLessThan(150);

      // 5. Rejecting cancel() (both async rejection and delayed post-budget rejection) -> preserves PAYLOAD_TOO_LARGE & zero unhandledRejection
      const rejectStream = new ReadableStream<Uint8Array>(
        {
          pull() {},
          cancel() {
            return Promise.reject(new Error('CANCEL_STREAM_BOOM'));
          },
        },
        { highWaterMark: 0 }
      );
      const p5 = new CloudflareR2Provider(makeConfig({ requestTimeoutMs: 120, maxRetries: 0 }), {
        fetchImpl: async () =>
          new Response(rejectStream, { status: 200, headers: { 'content-length': '5000' } }),
        sleepImpl: async () => {},
        logger: vi.fn(),
      });
      await expect(p5.getObjectBytes(VALID_OBJECT_KEY, 100)).rejects.toMatchObject({
        code: 'PAYLOAD_TOO_LARGE',
        retryable: false,
      });

      const delayedRejectStream = new ReadableStream<Uint8Array>(
        {
          pull() {},
          cancel() {
            return new Promise<void>((_resolve, reject) => {
              setTimeout(() => reject(new Error('LATE_CANCEL_REJECT')), 40);
            });
          },
        },
        { highWaterMark: 0 }
      );
      const p5b = new CloudflareR2Provider(makeConfig({ requestTimeoutMs: 120, maxRetries: 0 }), {
        fetchImpl: async () =>
          new Response(delayedRejectStream, { status: 200, headers: { 'content-length': '5000' } }),
        sleepImpl: async () => {},
        logger: vi.fn(),
      });
      await expect(p5b.getObjectBytes(VALID_OBJECT_KEY, 100)).rejects.toMatchObject({
        code: 'PAYLOAD_TOO_LARGE',
        retryable: false,
      });
      await new Promise((r) => setTimeout(r, 60));

      // 6. Abort firing DURING cancellation (requestTimeoutMs shorter than MAX_CANCEL_WAIT_MS)
      const s6 = makeHangingCancelStream();
      const p6 = new CloudflareR2Provider(makeConfig({ requestTimeoutMs: 10, maxRetries: 0 }), {
        fetchImpl: async () =>
          new Response(s6.stream, { status: 200, headers: { 'content-length': '99999' } }),
        sleepImpl: async () => {},
        logger: vi.fn(),
      });
      const t6 = Date.now();
      await expect(p6.getObjectBytes(VALID_OBJECT_KEY, 100)).rejects.toMatchObject({
        code: 'PAYLOAD_TOO_LARGE',
        retryable: false,
        httpStatus: 413,
      });
      expect(Date.now() - t6).toBeLessThan(150);

      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('reads valid multi-chunk stream within maxBytes accurately and preserves exact buffer length', async () => {
    const mockFetch: typeof fetch = async (_url, init) => {
      const headers = init?.headers as Record<string, string>;
      expect(headers.Authorization).toContain('AWS4-HMAC-SHA256');
      expect(headers['x-amz-content-sha256']).toHaveLength(64);

      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array([1, 2, 3]));
          controller.enqueue(new Uint8Array(0));
          controller.enqueue(new Uint8Array([4, 5, 6, 7]));
          controller.close();
        },
      });
      return new Response(stream, { status: 200 });
    };

    const provider = new CloudflareR2Provider(makeConfig({ requestTimeoutMs: 5000 }), {
      fetchImpl: mockFetch,
      sleepImpl: async () => {},
      logger: vi.fn(),
    });

    const bytes = await provider.getObjectBytes(VALID_OBJECT_KEY, 7);
    expect(bytes).toEqual(new Uint8Array([1, 2, 3, 4, 5, 6, 7]));
    expect(bytes?.buffer.byteLength).toBe(7);
  });

  it('preserves 404 semantics for getObjectBytes, headObject, and deleteObject and rejects invalid maxBytes', async () => {
    const mockFetch: typeof fetch = async () => new Response(null, { status: 404 });
    const provider = new CloudflareR2Provider(makeConfig({ requestTimeoutMs: 5000 }), {
      fetchImpl: mockFetch,
      sleepImpl: async () => {},
      logger: vi.fn(),
    });

    expect(await provider.getObjectBytes(VALID_OBJECT_KEY, 1024)).toBeNull();
    expect(await provider.headObject(VALID_OBJECT_KEY)).toBeNull();
    expect(await provider.deleteObject(VALID_OBJECT_KEY)).toEqual({
      deleted: true,
      alreadyMissing: true,
    });
    await expect(provider.getObjectBytes(VALID_OBJECT_KEY, 0)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      retryable: false,
    });
  });

  it('clears timeout timers on every exit path (success, 404, HTTP error, PAYLOAD_TOO_LARGE, stream error, timeout, hanging cancel)', async () => {
    vi.useFakeTimers();

    const okProvider = new CloudflareR2Provider(makeConfig({ requestTimeoutMs: 10_000 }), {
      fetchImpl: async () => new Response(new Uint8Array([9, 8, 7]), { status: 200 }),
      sleepImpl: async () => {},
      logger: vi.fn(),
    });
    expect(await okProvider.getObjectBytes(VALID_OBJECT_KEY, 100)).toEqual(new Uint8Array([9, 8, 7]));
    expect(vi.getTimerCount()).toBe(0);

    const notFoundProvider = new CloudflareR2Provider(makeConfig({ requestTimeoutMs: 10_000 }), {
      fetchImpl: async () => new Response(null, { status: 404 }),
      sleepImpl: async () => {},
      logger: vi.fn(),
    });
    expect(await notFoundProvider.getObjectBytes(VALID_OBJECT_KEY, 100)).toBeNull();
    expect(vi.getTimerCount()).toBe(0);

    const authErrProvider = new CloudflareR2Provider(makeConfig({ requestTimeoutMs: 10_000 }), {
      fetchImpl: async () => new Response('denied', { status: 403 }),
      sleepImpl: async () => {},
      logger: vi.fn(),
    });
    await expect(authErrProvider.getObjectBytes(VALID_OBJECT_KEY, 100)).rejects.toBeInstanceOf(
      MediaProviderError
    );
    expect(vi.getTimerCount()).toBe(0);

    const bigProvider = new CloudflareR2Provider(makeConfig({ requestTimeoutMs: 10_000 }), {
      fetchImpl: async () =>
        new Response(new Uint8Array(50), { status: 200, headers: { 'content-length': '50' } }),
      sleepImpl: async () => {},
      logger: vi.fn(),
    });
    await expect(bigProvider.getObjectBytes(VALID_OBJECT_KEY, 10)).rejects.toMatchObject({
      code: 'PAYLOAD_TOO_LARGE',
    });
    expect(vi.getTimerCount()).toBe(0);

    const errStreamProvider = new CloudflareR2Provider(makeConfig({ requestTimeoutMs: 10_000 }), {
      fetchImpl: async () =>
        new Response(
          new ReadableStream({
            start(c) {
              c.error(new Error('reset'));
            },
          }),
          { status: 200 }
        ),
      sleepImpl: async () => {},
      logger: vi.fn(),
    });
    await expect(errStreamProvider.getObjectBytes(VALID_OBJECT_KEY, 100)).rejects.toMatchObject({
      code: 'NETWORK_ERROR',
    });
    expect(vi.getTimerCount()).toBe(0);

    let notifyFetchStarted!: () => void;
    const fetchStarted = new Promise<void>((resolve) => {
      notifyFetchStarted = resolve;
    });
    const timeoutProvider = new CloudflareR2Provider(makeConfig({ requestTimeoutMs: 100 }), {
      fetchImpl: async () => {
        notifyFetchStarted();
        return new Response(
          new ReadableStream({
            start(c) {
              c.enqueue(new Uint8Array([1]));
            },
          }),
          { status: 200 }
        );
      },
      sleepImpl: async () => {},
      logger: vi.fn(),
    });
    const pending = timeoutProvider.getObjectBytes(VALID_OBJECT_KEY, 100);
    const assertion = expect(pending).rejects.toMatchObject({ code: 'TIMEOUT' });
    await fetchStarted;
    await vi.advanceTimersByTimeAsync(120);
    await assertion;
    expect(vi.getTimerCount()).toBe(0);

    // Hanging cancel() timer also cleans up to 0 timers
    let notifyHangFetch!: () => void;
    const hangFetchStarted = new Promise<void>((resolve) => {
      notifyHangFetch = resolve;
    });
    const hangCancelProvider = new CloudflareR2Provider(makeConfig({ requestTimeoutMs: 500 }), {
      fetchImpl: async () => {
        notifyHangFetch();
        return new Response(
          new ReadableStream(
            {
              pull() {},
              cancel() {
                return new Promise<void>(() => {});
              },
            },
            { highWaterMark: 0 }
          ),
          { status: 200, headers: { 'content-length': '99999' } }
        );
      },
      sleepImpl: async () => {},
      logger: vi.fn(),
    });
    const hangPending = hangCancelProvider.getObjectBytes(VALID_OBJECT_KEY, 100);
    const hangAssert = expect(hangPending).rejects.toMatchObject({ code: 'PAYLOAD_TOO_LARGE' });
    await hangFetchStarted;
    await vi.advanceTimersByTimeAsync(30);
    await hangAssert;
    expect(vi.getTimerCount()).toBe(0);
  });

  it('never automatically retries PUT writes (429/500/502/503/504/timeout), retries safe GET timeouts, clamps negative maxRetries, and never leaks credentials', async () => {
    const logSpy = vi.fn();

    // 1. Ambiguous PUT network/timeout error -> strictly 1 attempt
    let putTimeoutCalls = 0;
    const putTimeoutProvider = new CloudflareR2Provider(
      makeConfig({ requestTimeoutMs: 5000, maxRetries: 2 }),
      {
        fetchImpl: async () => {
          putTimeoutCalls += 1;
          const err = new Error('socket hangup');
          err.name = 'AbortError';
          throw err;
        },
        sleepImpl: async () => {},
        logger: logSpy,
      }
    );

    await expect(
      putTimeoutProvider.putObject({
        objectKey: VALID_OBJECT_KEY,
        body: new Uint8Array([1, 2, 3]),
        contentType: 'image/webp',
        cacheControl: 'public, max-age=31536000, immutable',
      })
    ).rejects.toMatchObject({ code: 'TIMEOUT', retryable: true });
    expect(putTimeoutCalls).toBe(1);

    // 2. PUT HTTP 429/500/502/503/504 -> strictly 1 attempt each (caller must re-verify DB state before retrying)
    for (const [status, expectedCode] of [
      [429, 'RATE_LIMITED'],
      [500, 'PROVIDER_ERROR'],
      [502, 'PROVIDER_ERROR'],
      [503, 'PROVIDER_ERROR'],
      [504, 'PROVIDER_ERROR'],
    ] as const) {
      let calls = 0;
      const p = new CloudflareR2Provider(makeConfig({ requestTimeoutMs: 5000, maxRetries: 2 }), {
        fetchImpl: async () => {
          calls += 1;
          return new Response('upstream', { status });
        },
        sleepImpl: async () => {},
        logger: logSpy,
      });
      await expect(
        p.putObject({
          objectKey: VALID_OBJECT_KEY,
          body: new Uint8Array([1]),
          contentType: 'image/webp',
          cacheControl: 'public, max-age=31536000, immutable',
        })
      ).rejects.toMatchObject({ code: expectedCode, retryable: true, httpStatus: status });
      expect(calls).toBe(1);
    }

    // 3. GET retries safely after a mid-body timeout on attempt 1 and succeeds on attempt 2
    let getRetryCalls = 0;
    const getRetryProvider = new CloudflareR2Provider(
      makeConfig({ requestTimeoutMs: 35, maxRetries: 1 }),
      {
        fetchImpl: async () => {
          getRetryCalls += 1;
          if (getRetryCalls === 1) {
            return new Response(
              new ReadableStream<Uint8Array>({
                start(c) {
                  c.enqueue(new Uint8Array([99]));
                },
              }),
              { status: 200 }
            );
          }
          return new Response(new Uint8Array([7, 8, 9]), { status: 200 });
        },
        sleepImpl: async () => {},
        logger: logSpy,
      }
    );
    expect(await getRetryProvider.getObjectBytes(VALID_OBJECT_KEY, 100)).toEqual(
      new Uint8Array([7, 8, 9])
    );
    expect(getRetryCalls).toBe(2);

    // 4. Negative maxRetries is clamped safely to 1 attempt (never skips loop)
    let clampedCalls = 0;
    const clampedProvider = new CloudflareR2Provider(
      makeConfig({ requestTimeoutMs: 5000, maxRetries: -3 }),
      {
        fetchImpl: async () => {
          clampedCalls += 1;
          return new Response(new Uint8Array([42]), { status: 200 });
        },
        sleepImpl: async () => {},
        logger: logSpy,
      }
    );
    expect(await clampedProvider.getObjectBytes(VALID_OBJECT_KEY, 10)).toEqual(new Uint8Array([42]));
    expect(clampedCalls).toBe(1);

    // Zero credentials or Authorization headers in logs
    const serializedLogs = JSON.stringify(logSpy.mock.calls);
    expect(serializedLogs).not.toContain('SUPER_SECRET_ACCESS_KEY_NEVER_LOG');
    expect(serializedLogs).not.toContain('AKIA_SECRET_KEY_ID_NEVER_LOG');
    expect(serializedLogs).not.toContain('AWS4-HMAC-SHA256');
  });
});
