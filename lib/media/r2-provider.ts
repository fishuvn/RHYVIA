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
    const res = await this.signedFetch('HEAD', objectKey);
    if (res.status === 404) return null;
    if (!res.ok) {
      throw this.classifyHttpError('HEAD', res.status);
    }
    const rawLength = res.headers.get('content-length');
    const contentLength = rawLength ? Number.parseInt(rawLength, 10) : 0;
    return {
      contentLength: Number.isFinite(contentLength) ? contentLength : 0,
      contentType: res.headers.get('content-type'),
      etag: res.headers.get('etag'),
    };
  }

  async getObjectBytes(objectKey: string, maxBytes: number): Promise<Uint8Array | null> {
    assertSafeKey(objectKey);
    const res = await this.signedFetch('GET', objectKey);
    if (res.status === 404) return null;
    if (!res.ok) {
      throw this.classifyHttpError('GET', res.status);
    }

    const contentLength = Number.parseInt(res.headers.get('content-length') ?? '0', 10);
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      throw new MediaProviderError(
        'PAYLOAD_TOO_LARGE',
        `Stored object exceeds maximum allowed byte ceiling (${maxBytes}).`,
        { retryable: false, httpStatus: 413 }
      );
    }

    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.byteLength > maxBytes) {
      throw new MediaProviderError(
        'PAYLOAD_TOO_LARGE',
        `Stored object exceeds maximum allowed byte ceiling (${maxBytes}).`,
        { retryable: false, httpStatus: 413 }
      );
    }
    return buf;
  }

  async putObject(input: PutObjectRequest): Promise<{ etag: string | null; byteSize: number }> {
    assertSafeKey(input.objectKey);
    const res = await this.signedFetch('PUT', input.objectKey, {
      body: input.body,
      extraHeaders: {
        'content-type': input.contentType,
        'cache-control': input.cacheControl,
      },
    });
    if (!res.ok) {
      throw this.classifyHttpError('PUT', res.status);
    }
    return {
      etag: res.headers.get('etag'),
      byteSize: input.body.byteLength,
    };
  }

  async deleteObject(objectKey: string): Promise<DeleteObjectResult> {
    assertSafeKey(objectKey);
    const res = await this.signedFetch('DELETE', objectKey);
    if (res.status === 404) {
      return { deleted: true, alreadyMissing: true };
    }
    if (res.status === 200 || res.status === 204) {
      return { deleted: true, alreadyMissing: false };
    }
    throw this.classifyHttpError('DELETE', res.status);
  }

  private async signedFetch(
    method: 'HEAD' | 'GET' | 'PUT' | 'DELETE',
    objectKey: string,
    options?: {
      body?: Uint8Array;
      extraHeaders?: Record<string, string>;
    }
  ): Promise<Response> {
    const canonicalUri = encodeObjectPath(this.bucket, objectKey);
    const url = `${this.config.endpoint}${canonicalUri}`;
    const payloadHash = options?.body ? await sha256Hex(options.body) : await sha256Hex('');

    let lastError: unknown;
    const maxAttempts = 1 + this.config.maxRetries;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const now = this.nowImpl();
      const { amzDate, dateStamp } = formatAmzDate(now);
      const credentialScope = `${dateStamp}/${R2_REGION}/${R2_SERVICE}/aws4_request`;

      const headerEntries: Array<[string, string]> = [
        ['host', this.host],
        ['x-amz-content-sha256', payloadHash],
        ['x-amz-date', amzDate],
      ];
      if (options?.extraHeaders) {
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
      if (options?.extraHeaders) {
        for (const [k, v] of Object.entries(options.extraHeaders)) {
          requestHeaders[k] = v;
        }
      }

      const controller = new AbortController();
      const timeoutHandle = setTimeout(() => controller.abort(), this.config.requestTimeoutMs);

      try {
        const bodyCopy = options?.body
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
        clearTimeout(timeoutHandle);

        if ((response.status === 429 || response.status >= 500) && attempt < maxAttempts) {
          this.logger('retryable_http_status', {
            method,
            status: response.status,
            attempt,
          });
          await this.sleepImpl(100 * 2 ** (attempt - 1));
          continue;
        }
        return response;
      } catch (err) {
        clearTimeout(timeoutHandle);
        lastError = err;
        const isAbort = err instanceof Error && err.name === 'AbortError';
        this.logger(isAbort ? 'request_timeout' : 'network_error', {
          method,
          attempt,
        });
        if (attempt < maxAttempts) {
          await this.sleepImpl(100 * 2 ** (attempt - 1));
          continue;
        }
        throw new MediaProviderError(
          isAbort ? 'TIMEOUT' : 'NETWORK_ERROR',
          isAbort ? 'Cloudflare R2 request timed out.' : 'Cloudflare R2 network request failed.',
          { retryable: true }
        );
      }
    }

    throw new MediaProviderError(
      'NETWORK_ERROR',
      lastError instanceof Error ? lastError.message : 'Cloudflare R2 request failed.',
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
