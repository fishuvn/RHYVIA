import type { CloudflareR2Config } from '@/lib/media/config';
import { isValidOpaqueObjectKey } from '@/lib/media/keys';
import {
  MediaProviderError,
  type DeleteObjectResult,
  type MediaStorageProvider,
  type PresignedDownloadGrant,
  type PresignedDownloadRequest,
  type PresignedUploadGrant,
  type PresignedUploadRequest,
  type PutObjectRequest,
  type StorageObjectHead,
} from '@/lib/media/provider';

const R2_REGION = 'auto';
const R2_SERVICE = 's3';
const UNSIGNED_PAYLOAD = 'UNSIGNED-PAYLOAD';
const MAX_CANCEL_WAIT_MS = 25;

const encoder = new TextEncoder();

function toHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function sha256Hex(data: string | Uint8Array): Promise<string> {
  let bytes: Uint8Array;
  if (typeof data === 'string') {
    bytes = encoder.encode(data);
  } else {
    bytes = new Uint8Array(data.byteLength);
    bytes.set(data);
  }
  const digest = await crypto.subtle.digest('SHA-256', bytes.buffer as ArrayBuffer);
  return toHex(digest);
}

async function hmacSha256(key: Uint8Array, message: string): Promise<Uint8Array> {
  const keyCopy = new Uint8Array(key.byteLength);
  keyCopy.set(key);
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    keyCopy.buffer,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', cryptoKey, encoder.encode(message));
  return new Uint8Array(sig);
}

async function deriveSigningKey(
  secretAccessKey: string,
  dateStamp: string
): Promise<Uint8Array> {
  const kDate = await hmacSha256(encoder.encode(`AWS4${secretAccessKey}`), dateStamp);
  const kRegion = await hmacSha256(kDate, R2_REGION);
  const kService = await hmacSha256(kRegion, R2_SERVICE);
  return hmacSha256(kService, 'aws4_request');
}

function formatAmzDate(date: Date): { amzDate: string; dateStamp: string } {
  const iso = date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  return { amzDate: iso, dateStamp: iso.slice(0, 8) };
}

function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

function encodeObjectPath(bucket: string, objectKey: string): string {
  const segments = [bucket, ...objectKey.split('/')].map(encodeRfc3986);
  return `/${segments.join('/')}`;
}

function asciiCompare(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function buildCanonicalQueryString(params: Array<[string, string]>): string {
  return [...params]
    .map(([k, v]) => [encodeRfc3986(k), encodeRfc3986(v)] as const)
    .sort(([aKey, aVal], [bKey, bVal]) =>
      aKey === bKey ? asciiCompare(aVal, bVal) : asciiCompare(aKey, bKey)
    )
    .map(([k, v]) => `${k}=${v}`)
    .join('&');
}

function assertSafeKey(objectKey: string): void {
  if (!isValidOpaqueObjectKey(objectKey)) {
    throw new MediaProviderError('PROVIDER_ERROR', 'Refused non-opaque or unsafe media object key.', {
      retryable: false,
    });
  }
}

function createAbortError(): Error {
  const err = new Error('Cloudflare R2 request timed out.');
  err.name = 'AbortError';
  return err;
}

function isAbortError(err: unknown): boolean {
  if (err instanceof Error && err.name === 'AbortError') {
    return true;
  }
  if (typeof DOMException !== 'undefined' && err instanceof DOMException && err.name === 'AbortError') {
    return true;
  }
  return false;
}

function boundedCancel(
  cancelFn: () => Promise<unknown>,
  signal?: AbortSignal,
  maxWaitMs = MAX_CANCEL_WAIT_MS
): Promise<void> {
  let cancelPromise: Promise<unknown>;
  try {
    cancelPromise = cancelFn();
  } catch {
    return Promise.resolve();
  }
  // Always attach a rejection handler so late/async cancel rejections never trigger
  // unhandledRejection even after the bounded wait settles.
  const settledCancel = Promise.resolve(cancelPromise).then(
    () => undefined,
    () => undefined
  );

  const waitMs = Math.max(0, Math.floor(maxWaitMs));
  if (signal?.aborted || waitMs === 0) {
    return Promise.resolve();
  }

  return new Promise<void>((resolve) => {
    let done = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = () => {
      if (done) return;
      done = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      signal?.removeEventListener('abort', finish);
      resolve();
    };

    signal?.addEventListener('abort', finish, { once: true });
    timer = setTimeout(finish, waitMs);
    void settledCancel.then(finish);
  });
}

async function safeCancelBody(
  response: Response,
  signal?: AbortSignal,
  maxWaitMs = MAX_CANCEL_WAIT_MS
): Promise<void> {
  const body = response.body;
  if (!body || response.bodyUsed) return;
  await boundedCancel(() => body.cancel(), signal, maxWaitMs);
}

function parseStrictContentLength(raw: string | null): number | null {
  if (raw === null) return null;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

async function readBoundedResponseBody(
  response: Response,
  maxBytes: number,
  signal: AbortSignal,
  getRemainingCancelMs: () => number
): Promise<Uint8Array> {
  if (signal.aborted) {
    await safeCancelBody(response, signal, 0);
    throw createAbortError();
  }

  const body = response.body;
  if (!body) {
    return new Uint8Array(0);
  }

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  let activeReject: ((err: Error) => void) | null = null;
  const onAbort = () => {
    const abortErr = createAbortError();
    const rejectCurrent = activeReject;
    activeReject = null;
    // Reject BEFORE cancelling the reader so reader.cancel()'s synchronous { done: true }
    // resolution can never beat the abort rejection and return truncated bytes.
    if (rejectCurrent) {
      rejectCurrent(abortErr);
    }
    void boundedCancel(() => reader.cancel(abortErr), signal, 0);
  };
  signal.addEventListener('abort', onAbort, { once: true });

  const readNextChunk = (): Promise<ReadableStreamReadResult<Uint8Array>> => {
    if (signal.aborted) {
      return Promise.reject(createAbortError());
    }
    return new Promise<ReadableStreamReadResult<Uint8Array>>((resolve, reject) => {
      activeReject = reject;
      reader.read().then(
        (result) => {
          activeReject = null;
          if (signal.aborted) {
            reject(createAbortError());
            return;
          }
          resolve(result);
        },
        (err) => {
          activeReject = null;
          reject(signal.aborted ? createAbortError() : err);
        }
      );
    });
  };

  try {
    while (true) {
      const result = await readNextChunk();
      if (result.done) {
        break;
      }
      const value = result.value;
      if (!value || value.byteLength === 0) {
        continue;
      }
      const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
      if (totalBytes + chunk.byteLength > maxBytes) {
        await boundedCancel(() => reader.cancel(), signal, getRemainingCancelMs());
        throw new MediaProviderError(
          'PAYLOAD_TOO_LARGE',
          `Stored object exceeds maximum allowed byte ceiling (${maxBytes}).`,
          { retryable: false, httpStatus: 413 }
        );
      }
      chunks.push(chunk);
      totalBytes += chunk.byteLength;
    }
    if (signal.aborted) {
      throw createAbortError();
    }
  } finally {
    activeReject = null;
    signal.removeEventListener('abort', onAbort);
    try {
      reader.releaseLock();
    } catch {
      // Lock already released or stream cancelled/errored.
    }
  }

  if (chunks.length === 0) {
    return new Uint8Array(0);
  }
  if (chunks.length === 1) {
    const only = chunks[0];
    return only.byteOffset === 0 && only.byteLength === only.buffer.byteLength
      ? only
      : only.slice();
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

export interface CloudflareR2AdapterDeps {
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  nowImpl?: () => Date;
  logger?: (event: string, fields: Record<string, unknown>) => void;
}

/**
 * Edge-portable, zero-native-addon Cloudflare R2 S3-compatible provider using
 * Web Crypto AWS Signature Version 4 (`AWS4-HMAC-SHA256`).
 */
export class CloudflareR2Provider implements MediaStorageProvider {
  readonly providerName = 'cloudflare_r2' as const;
  readonly bucket: string;

  private readonly config: CloudflareR2Config;
  private readonly host: string;
  private readonly fetchImpl: typeof fetch;
  private readonly sleepImpl: (ms: number) => Promise<void>;
  private readonly nowImpl: () => Date;
  private readonly logger: (event: string, fields: Record<string, unknown>) => void;

  constructor(config: CloudflareR2Config, deps: CloudflareR2AdapterDeps = {}) {
    this.config = config;
    this.bucket = config.bucket;
    this.host = new URL(config.endpoint).host;
    this.fetchImpl = deps.fetchImpl ?? globalThis.fetch;
    this.sleepImpl =
      deps.sleepImpl ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.nowImpl = deps.nowImpl ?? (() => new Date());
    this.logger =
      deps.logger ??
      ((event, fields) => {
        console.warn(`[rhyvia-media:r2] ${event}`, fields);
      });
  }

  async createPresignedUpload(input: PresignedUploadRequest): Promise<PresignedUploadGrant> {
    assertSafeKey(input.objectKey);
    if (!Number.isInteger(input.contentLength) || input.contentLength <= 0) {
      throw new Error('Presigned upload requires a positive integer contentLength.');
    }
    const now = input.now ?? this.nowImpl();
    const expires = Math.min(900, Math.max(60, Math.floor(input.expiresInSeconds)));
    const { amzDate, dateStamp } = formatAmzDate(now);
    const credentialScope = `${dateStamp}/${R2_REGION}/${R2_SERVICE}/aws4_request`;
    const canonicalUri = encodeObjectPath(this.bucket, input.objectKey);

    // Sign exact Content-Length alongside Content-Type and Host so R2 rejects oversized or mismatched PUTs at the edge.
    // Browsers, Ktor, and URLSession automatically transmit the exact Content-Length from the request body;
    // omitting Content-Length from returned `headers` avoids CORS preflight bloat and Ktor UnsafeHeaderException.
    const signedHeaders = 'content-length;content-type;host';
    const canonicalHeaders = `content-length:${input.contentLength}\ncontent-type:${input.contentType}\nhost:${this.host}\n`;
    const queryParams: Array<[string, string]> = [
      ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'],
      ['X-Amz-Credential', `${this.config.accessKeyId}/${credentialScope}`],
      ['X-Amz-Date', amzDate],
      ['X-Amz-Expires', String(expires)],
      ['X-Amz-SignedHeaders', signedHeaders],
    ];
    const canonicalQuery = buildCanonicalQueryString(queryParams);
    const canonicalRequest = [
      'PUT',
      canonicalUri,
      canonicalQuery,
      canonicalHeaders,
      signedHeaders,
      UNSIGNED_PAYLOAD,
    ].join('\n');

    const stringToSign = [
      'AWS4-HMAC-SHA256',
      amzDate,
      credentialScope,
      await sha256Hex(canonicalRequest),
    ].join('\n');

    const signingKey = await deriveSigningKey(this.config.secretAccessKey, dateStamp);
    const sigBytes = await hmacSha256(signingKey, stringToSign);
    const signature = toHex(sigBytes.buffer as ArrayBuffer);

    const url = `${this.config.endpoint}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
    const expiresAt = new Date(now.getTime() + expires * 1000).toISOString();

    return {
      method: 'PUT',
      url,
      headers: {
        'Content-Type': input.contentType,
      },
      expiresAt,
    };
  }

  async createPresignedDownload(input: PresignedDownloadRequest): Promise<PresignedDownloadGrant> {
    assertSafeKey(input.objectKey);
    const now = input.now ?? this.nowImpl();
    const expires = Math.min(900, Math.max(60, Math.floor(input.expiresInSeconds)));
    const { amzDate, dateStamp } = formatAmzDate(now);
    const credentialScope = `${dateStamp}/${R2_REGION}/${R2_SERVICE}/aws4_request`;
    const canonicalUri = encodeObjectPath(this.bucket, input.objectKey);

    const signedHeaders = 'host';
    const canonicalHeaders = `host:${this.host}\n`;
    const queryParams: Array<[string, string]> = [
      ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'],
      ['X-Amz-Credential', `${this.config.accessKeyId}/${credentialScope}`],
      ['X-Amz-Date', amzDate],
      ['X-Amz-Expires', String(expires)],
      ['X-Amz-SignedHeaders', signedHeaders],
    ];
    if (input.responseCacheControl) {
      queryParams.push(['response-cache-control', input.responseCacheControl]);
    }

    const canonicalQuery = buildCanonicalQueryString(queryParams);
    const canonicalRequest = [
      'GET',
      canonicalUri,
      canonicalQuery,
      canonicalHeaders,
      signedHeaders,
      UNSIGNED_PAYLOAD,
    ].join('\n');

    const stringToSign = [
      'AWS4-HMAC-SHA256',
      amzDate,
      credentialScope,
      await sha256Hex(canonicalRequest),
    ].join('\n');

    const signingKey = await deriveSigningKey(this.config.secretAccessKey, dateStamp);
    const sigBytes = await hmacSha256(signingKey, stringToSign);
    const signature = toHex(sigBytes.buffer as ArrayBuffer);

    return {
      url: `${this.config.endpoint}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`,
      expiresAt: new Date(now.getTime() + expires * 1000).toISOString(),
    };
  }

  async headObject(objectKey: string): Promise<StorageObjectHead | null> {
    assertSafeKey(objectKey);
    return this.signedFetch('HEAD', objectKey, {
      consumeResponse: async (res, signal, getRemainingCancelMs) => {
        await safeCancelBody(res, signal, getRemainingCancelMs());
        if (res.status === 404) return null;
        if (!res.ok) {
          throw this.classifyHttpError('HEAD', res.status);
        }
        const contentLength = parseStrictContentLength(res.headers.get('content-length')) ?? 0;
        return {
          contentLength,
          contentType: res.headers.get('content-type'),
          etag: res.headers.get('etag'),
        };
      },
    });
  }

  async getObjectBytes(objectKey: string, maxBytes: number): Promise<Uint8Array | null> {
    assertSafeKey(objectKey);
    if (!Number.isInteger(maxBytes) || maxBytes <= 0) {
      throw new MediaProviderError('INVALID_INPUT', 'maxBytes must be a positive integer.', {
        retryable: false,
      });
    }

    return this.signedFetch('GET', objectKey, {
      consumeResponse: async (res, signal, getRemainingCancelMs) => {
        if (res.status === 404) {
          await safeCancelBody(res, signal, getRemainingCancelMs());
          return null;
        }
        if (!res.ok) {
          await safeCancelBody(res, signal, getRemainingCancelMs());
          throw this.classifyHttpError('GET', res.status);
        }

        const declaredLength = parseStrictContentLength(res.headers.get('content-length'));
        if (declaredLength !== null && declaredLength > maxBytes) {
          await safeCancelBody(res, signal, getRemainingCancelMs());
          throw new MediaProviderError(
            'PAYLOAD_TOO_LARGE',
            `Stored object exceeds maximum allowed byte ceiling (${maxBytes}).`,
            { retryable: false, httpStatus: 413 }
          );
        }

        return readBoundedResponseBody(res, maxBytes, signal, getRemainingCancelMs);
      },
    });
  }

  async putObject(input: PutObjectRequest): Promise<{ etag: string | null; byteSize: number }> {
    assertSafeKey(input.objectKey);
    return this.signedFetch('PUT', input.objectKey, {
      body: input.body,
      extraHeaders: {
        'content-type': input.contentType,
        'cache-control': input.cacheControl,
      },
      consumeResponse: async (res, signal, getRemainingCancelMs) => {
        await safeCancelBody(res, signal, getRemainingCancelMs());
        if (!res.ok) {
          throw this.classifyHttpError('PUT', res.status);
        }
        return {
          etag: res.headers.get('etag'),
          byteSize: input.body.byteLength,
        };
      },
    });
  }

  async deleteObject(objectKey: string): Promise<DeleteObjectResult> {
    assertSafeKey(objectKey);
    return this.signedFetch('DELETE', objectKey, {
      consumeResponse: async (res, signal, getRemainingCancelMs) => {
        await safeCancelBody(res, signal, getRemainingCancelMs());
        if (res.status === 404) {
          return { deleted: true, alreadyMissing: true };
        }
        if (res.status === 200 || res.status === 204) {
          return { deleted: true, alreadyMissing: false };
        }
        throw this.classifyHttpError('DELETE', res.status);
      },
    });
  }

  private async signedFetch<T>(
    method: 'HEAD' | 'GET' | 'PUT' | 'DELETE',
    objectKey: string,
    options: {
      body?: Uint8Array;
      extraHeaders?: Record<string, string>;
      consumeResponse: (
        response: Response,
        signal: AbortSignal,
        getRemainingCancelMs: () => number
      ) => Promise<T>;
    }
  ): Promise<T> {
    const canonicalUri = encodeObjectPath(this.bucket, objectKey);
    const url = `${this.config.endpoint}${canonicalUri}`;
    const payloadHash = options.body ? await sha256Hex(options.body) : await sha256Hex('');

    const maxAttempts = 1 + Math.max(0, Math.floor(this.config.maxRetries));

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const now = this.nowImpl();
      const { amzDate, dateStamp } = formatAmzDate(now);
      const credentialScope = `${dateStamp}/${R2_REGION}/${R2_SERVICE}/aws4_request`;

      const headerEntries: Array<[string, string]> = [
        ['host', this.host],
        ['x-amz-content-sha256', payloadHash],
        ['x-amz-date', amzDate],
      ];
      if (options.extraHeaders) {
        for (const [k, v] of Object.entries(options.extraHeaders)) {
          headerEntries.push([k.toLowerCase(), v.trim()]);
        }
      }
      headerEntries.sort(([a], [b]) => asciiCompare(a, b));

      const canonicalHeaders = `${headerEntries.map(([k, v]) => `${k}:${v}`).join('\n')}\n`;
      const signedHeaders = headerEntries.map(([k]) => k).join(';');
      const canonicalRequest = [
        method,
        canonicalUri,
        '',
        canonicalHeaders,
        signedHeaders,
        payloadHash,
      ].join('\n');

      const stringToSign = [
        'AWS4-HMAC-SHA256',
        amzDate,
        credentialScope,
        await sha256Hex(canonicalRequest),
      ].join('\n');

      const signingKey = await deriveSigningKey(this.config.secretAccessKey, dateStamp);
      const sigBytes = await hmacSha256(signingKey, stringToSign);
      const signature = toHex(sigBytes.buffer as ArrayBuffer);

      const authorization = `AWS4-HMAC-SHA256 Credential=${this.config.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
      const requestHeaders: Record<string, string> = {
        Authorization: authorization,
        'x-amz-content-sha256': payloadHash,
        'x-amz-date': amzDate,
      };
      if (options.extraHeaders) {
        for (const [k, v] of Object.entries(options.extraHeaders)) {
          requestHeaders[k] = v;
        }
      }

      const controller = new AbortController();
      let timedOut = false;
      const attemptTimeoutMs = Math.max(1, Math.floor(this.config.requestTimeoutMs));
      const attemptDeadlineMs = Date.now() + attemptTimeoutMs;
      const getRemainingCancelMs = () =>
        Math.min(MAX_CANCEL_WAIT_MS, Math.max(0, attemptDeadlineMs - Date.now()));
      const timeoutHandle = setTimeout(() => {
        timedOut = true;
        controller.abort(createAbortError());
      }, attemptTimeoutMs);

      let shouldRetryAfterBackoff = false;

      try {
        const bodyCopy = options.body
          ? (() => {
              const copy = new Uint8Array(options.body.byteLength);
              copy.set(options.body);
              return copy.buffer;
            })()
          : undefined;
        const response = await this.fetchImpl(url, {
          method,
          headers: requestHeaders,
          body: bodyCopy,
          signal: controller.signal,
        });

        // Never automatically retry PUT writes inside the provider: HTTP 429/503 from
        // an edge gateway does not strictly prove non-commit, and blind provider retries
        // bypass MediaService's pre-write deletion check (risking deleted-object resurrection).
        // Callers receive a typed retryable MediaProviderError so they can re-verify DB state.
        const isRetryableStatus =
          method !== 'PUT' && (response.status === 429 || response.status >= 500);

        if (isRetryableStatus && attempt < maxAttempts) {
          await safeCancelBody(response, controller.signal, getRemainingCancelMs());
          this.logger('retryable_http_status', {
            method,
            status: response.status,
            attempt,
          });
          shouldRetryAfterBackoff = true;
        } else {
          // Keep the abort timeout active through complete response-body consumption.
          return await options.consumeResponse(response, controller.signal, getRemainingCancelMs);
        }
      } catch (err) {
        // Non-transport provider errors (e.g. PAYLOAD_TOO_LARGE, AUTH_ERROR, NOT_FOUND,
        // or terminal HTTP errors from consumeResponse) must propagate immediately without retry.
        if (err instanceof MediaProviderError) {
          throw err;
        }

        const isTimeout = timedOut || controller.signal.aborted || isAbortError(err);
        this.logger(isTimeout ? 'request_timeout' : 'network_error', {
          method,
          attempt,
        });

        // Never blindly retry ambiguous PUT transport/timeout failures where R2 may have committed.
        const canRetryTransport = method !== 'PUT';
        if (canRetryTransport && attempt < maxAttempts) {
          shouldRetryAfterBackoff = true;
        } else {
          throw new MediaProviderError(
            isTimeout ? 'TIMEOUT' : 'NETWORK_ERROR',
            isTimeout ? 'Cloudflare R2 request timed out.' : 'Cloudflare R2 network request failed.',
            { retryable: true }
          );
        }
      } finally {
        clearTimeout(timeoutHandle);
      }

      if (shouldRetryAfterBackoff) {
        await this.sleepImpl(100 * 2 ** (attempt - 1));
      }
    }

    throw new MediaProviderError(
      'NETWORK_ERROR',
      'Cloudflare R2 network request failed.',
      { retryable: true }
    );
  }

  private classifyHttpError(method: string, status: number): MediaProviderError {
    if (status === 401 || status === 403) {
      return new MediaProviderError(
        'AUTH_ERROR',
        `Cloudflare R2 ${method} authorization failed (HTTP ${status}).`,
        { retryable: false, httpStatus: status }
      );
    }
    if (status === 404) {
      return new MediaProviderError('NOT_FOUND', `Cloudflare R2 object not found.`, {
        retryable: false,
        httpStatus: 404,
      });
    }
    if (status === 429) {
      return new MediaProviderError(
        'RATE_LIMITED',
        `Cloudflare R2 ${method} rate-limited (HTTP 429).`,
        { retryable: true, httpStatus: 429 }
      );
    }
    return new MediaProviderError(
      'PROVIDER_ERROR',
      `Cloudflare R2 ${method} failed with HTTP ${status}.`,
      { retryable: status >= 500, httpStatus: status }
    );
  }
}
