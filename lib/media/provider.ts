import type { MediaProviderName } from '@/lib/media/types';

export type MediaProviderErrorCode =
  | 'UNCONFIGURED'
  | 'UNKNOWN_BUCKET'
  | 'PROVIDER_MISMATCH'
  | 'TIMEOUT'
  | 'NETWORK_ERROR'
  | 'RATE_LIMITED'
  | 'AUTH_ERROR'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'INVALID_INPUT'
  | 'PAYLOAD_TOO_LARGE'
  | 'PROVIDER_ERROR';

export class MediaProviderError extends Error {
  readonly code: MediaProviderErrorCode;
  readonly retryable: boolean;
  readonly httpStatus?: number;

  constructor(
    code: MediaProviderErrorCode,
    message: string,
    options: { retryable: boolean; httpStatus?: number }
  ) {
    super(message);
    this.name = 'MediaProviderError';
    this.code = code;
    this.retryable = options.retryable;
    this.httpStatus = options.httpStatus;
  }
}

export interface PresignedUploadRequest {
  objectKey: string;
  contentType: string;
  contentLength: number;
  expiresInSeconds: number;
  now?: Date;
}

export interface PresignedUploadGrant {
  method: 'PUT';
  url: string;
  headers: Record<string, string>;
  expiresAt: string;
}

export interface PresignedDownloadRequest {
  objectKey: string;
  expiresInSeconds: number;
  responseCacheControl?: string;
  now?: Date;
}

export interface PresignedDownloadGrant {
  url: string;
  expiresAt: string;
}

export interface StorageObjectHead {
  contentLength: number;
  contentType: string | null;
  etag: string | null;
}

export interface PutObjectRequest {
  objectKey: string;
  body: Uint8Array;
  contentType: string;
  cacheControl: string;
}

export interface DeleteObjectResult {
  deleted: boolean;
  alreadyMissing: boolean;
}

/**
 * Provider-independent object storage interface.
 * Application code depends only on this contract — never directly on Cloudflare R2 or Supabase Storage.
 */
export interface MediaStorageProvider {
  readonly providerName: MediaProviderName;
  readonly bucket: string;

  createPresignedUpload(input: PresignedUploadRequest): Promise<PresignedUploadGrant>;
  createPresignedDownload(input: PresignedDownloadRequest): Promise<PresignedDownloadGrant>;
  headObject(objectKey: string): Promise<StorageObjectHead | null>;
  getObjectBytes(objectKey: string, maxBytes: number): Promise<Uint8Array | null>;
  putObject(input: PutObjectRequest): Promise<{ etag: string | null; byteSize: number }>;
  deleteObject(objectKey: string): Promise<DeleteObjectResult>;
}
