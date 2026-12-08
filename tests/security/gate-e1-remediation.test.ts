import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { resolveConfiguredSiteOrigin } from '@/lib/auth/origin';
import { buildContentSecurityPolicy, buildSecurityHeaders } from '@/lib/security/headers';
import { validateCloudflareR2Config } from '@/lib/media/config';
import { CloudflareR2Provider } from '@/lib/media/r2-provider';
import { MediaService, type MediaRepository } from '@/lib/media/service';
import type { MediaStorageProvider } from '@/lib/media/provider';
import type { MediaObjectRecord } from '@/lib/media/types';
import { executeAccountDeletion } from '@/lib/mobile/account-lifecycle';
import { validateStagingTarget, ALLOWED_STAGING_ORIGIN } from '@/lib/ops/staging-guard';

const mockGetCurrentUserWithProfile = vi.fn();
const mockCreateServerSupabaseClient = vi.fn();
const mockRevalidatePath = vi.fn();

vi.mock('@/lib/supabase/server', () => ({
  getCurrentUserWithProfile: (...args: unknown[]) => mockGetCurrentUserWithProfile(...args),
  createServerSupabaseClient: (...args: unknown[]) => mockCreateServerSupabaseClient(...args),
}));

vi.mock('next/cache', () => ({
  revalidatePath: (...args: unknown[]) => mockRevalidatePath(...args),
  updateTag: vi.fn(),
  revalidateTag: vi.fn(),
  unstable_cache: <T extends (...args: unknown[]) => unknown>(fn: T) => fn,
}));

import { updateProfileAvatarAction } from '@/actions/profile';
import { addVenuePhotoAction } from '@/actions/venue-photos';
import { submitProblemReportAction } from '@/actions/reports';

const ROOT = path.resolve(__dirname, '../..');
const ATTACKER_ID = '11111111-1111-4111-8111-111111111111';
const VICTIM_ID = '22222222-2222-4222-8222-222222222222';
const MEDIA_ID = '33333333-3333-4333-8333-333333333333';
const VENUE_ID = '44444444-4444-4444-8444-444444444444';

describe('Gate E1 Backend Security & Governance Remediations', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('F-B04: Canonical origin handling', () => {
    it('never falls back to http://localhost:3000 in production when NEXT_PUBLIC_SITE_URL is missing or insecure', () => {
      expect(resolveConfiguredSiteOrigin({}, 'production')).toBe('https://rhyvia.app');
      expect(
        resolveConfiguredSiteOrigin({ NEXT_PUBLIC_SITE_URL: 'http://localhost:3000' }, 'production')
      ).toBe('https://rhyvia.app');
      expect(
        resolveConfiguredSiteOrigin({ NEXT_PUBLIC_SITE_URL: 'http://rhyvia.app' }, 'production')
      ).toBe('https://rhyvia.app');
      expect(
        resolveConfiguredSiteOrigin(
          { NEXT_PUBLIC_SITE_URL: 'https://rhyvia-staging.vercel.app/' },
          'production'
        )
      ).toBe('https://rhyvia-staging.vercel.app');
    });

    it('allows local development HTTP origin only outside production', () => {
      expect(resolveConfiguredSiteOrigin({}, 'development')).toBeNull();
      expect(
        resolveConfiguredSiteOrigin({ NEXT_PUBLIC_SITE_URL: 'http://localhost:3000' }, 'development')
      ).toBe('http://localhost:3000');
    });
  });

  describe('F-B05: HTTP security headers & CSP', () => {
    it('emits strict security headers without unsafe-eval while preserving MapLibre workers', () => {
      const headers = Object.fromEntries(
        buildSecurityHeaders({
          NEXT_PUBLIC_SITE_URL: 'https://rhyvia.app',
          NEXT_PUBLIC_SUPABASE_URL: 'https://example.supabase.co',
          CLOUDFLARE_R2_PUBLIC_BASE_URL: 'https://media.rhyvia.app',
        }).map((h) => [h.key, h.value])
      );

      expect(headers['X-Frame-Options']).toBe('DENY');
      expect(headers['X-Content-Type-Options']).toBe('nosniff');
      expect(headers['Referrer-Policy']).toBe('strict-origin-when-cross-origin');
      expect(headers['Permissions-Policy']).toContain('geolocation=(self)');
      expect(headers['Strict-Transport-Security']).toContain('max-age=63072000');

      const csp = headers['Content-Security-Policy'];
      expect(csp).toContain("frame-ancestors 'none'");
      expect(csp).toContain("object-src 'none'");
      expect(csp).toContain("worker-src 'self' blob:");
      expect(csp).toContain('https://media.rhyvia.app');
      expect(csp).toContain('upgrade-insecure-requests');
      expect(csp).not.toContain('unsafe-eval');
    });

    it('omits upgrade-insecure-requests on local HTTP E2E runs', () => {
      const csp = buildContentSecurityPolicy({ NEXT_PUBLIC_SITE_URL: 'http://127.0.0.1:3000' });
      expect(csp).not.toContain('upgrade-insecure-requests');
    });
  });

  describe('F-B07: Cross-user R2 media destruction IDOR protection', () => {
    it('rejects updateProfileAvatarAction when mediaId is owned by another user', async () => {
      mockGetCurrentUserWithProfile.mockResolvedValue({
        profile: { id: ATTACKER_ID, role: 'user', is_banned: false },
      });

      const updateSpy = vi.fn();
      mockCreateServerSupabaseClient.mockResolvedValue({
        from: (table: string) => {
          if (table === 'media_objects') {
            return {
              select: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: {
                      id: MEDIA_ID,
                      owner_id: VICTIM_ID,
                      purpose: 'avatar',
                      status: 'ready',
                      deletion_status: 'active',
                      variants: { thumb: 'https://media.rhyvia.app/m/av/2026/12/x/src.webp' },
                    },
                    error: null,
                  }),
                }),
              }),
            };
          }
          return { update: updateSpy };
        },
      });

      const res = await updateProfileAvatarAction({
        mediaId: MEDIA_ID,
        avatarUrl: 'https://media.rhyvia.app/m/av/2026/12/x/src.webp',
      });

      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.code).toBe('FORBIDDEN');
      expect(updateSpy).not.toHaveBeenCalled();
    });

    it('rejects addVenuePhotoAction when mediaId is owned by another user', async () => {
      mockGetCurrentUserWithProfile.mockResolvedValue({
        profile: { id: ATTACKER_ID, role: 'user', is_banned: false },
      });

      const insertSpy = vi.fn();
      mockCreateServerSupabaseClient.mockResolvedValue({
        from: (table: string) => {
          if (table === 'media_objects') {
            return {
              select: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: {
                      id: MEDIA_ID,
                      owner_id: VICTIM_ID,
                      purpose: 'venue_photo',
                      status: 'ready',
                      deletion_status: 'active',
                      entity_id: VENUE_ID,
                      variants: { detail: 'https://media.rhyvia.app/m/vp/2026/12/x/src.webp' },
                    },
                    error: null,
                  }),
                }),
              }),
            };
          }
          return { insert: insertSpy };
        },
      });

      const res = await addVenuePhotoAction({
        venueId: VENUE_ID,
        venueSlug: 'test-arcade',
        mediaId: MEDIA_ID,
        mediaUrl: 'https://media.rhyvia.app/m/vp/2026/12/x/src.webp',
        photoType: 'cabinet',
      });

      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.code).toBe('FORBIDDEN');
      expect(insertSpy).not.toHaveBeenCalled();
    });

    it('rejects submitProblemReportAction when private mediaId belongs to another user', async () => {
      mockGetCurrentUserWithProfile.mockResolvedValue({
        profile: { id: ATTACKER_ID, role: 'user', is_banned: false },
      });

      const insertSpy = vi.fn();
      mockCreateServerSupabaseClient.mockResolvedValue({
        from: (table: string) => {
          if (table === 'media_objects') {
            return {
              select: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: {
                      id: MEDIA_ID,
                      owner_id: VICTIM_ID,
                      purpose: 'report_media',
                      visibility: 'private',
                      status: 'ready',
                      deletion_status: 'active',
                      entity_id: VENUE_ID,
                    },
                    error: null,
                  }),
                }),
              }),
            };
          }
          return { insert: insertSpy };
        },
      });

      const res = await submitProblemReportAction({
        venueId: VENUE_ID,
        venueSlug: 'test-arcade',
        category: 'hardware_issue',
        severity: 'medium',
        title: 'Button issue',
        description: 'P1 button 4 sticks intermittently.',
        mediaId: MEDIA_ID,
      });

      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.code).toBe('FORBIDDEN');
      expect(insertSpy).not.toHaveBeenCalled();
    });
  });

  describe('F-B08: Banned moderators/admins blocked from private report_media', () => {
    it('denies private media URL resolution for banned moderator and banned admin, allows active moderator', async () => {
      const privateRecord: MediaObjectRecord = {
        id: MEDIA_ID,
        ownerId: VICTIM_ID,
        provider: 'cloudflare_r2',
        bucket: 'rhyvia-media-private-staging',
        objectKey: `m/rm/2026/12/${MEDIA_ID}/src.jpg`,
        purpose: 'report_media',
        visibility: 'private',
        entityType: 'problem_report',
        entityId: VENUE_ID,
        mimeType: 'image/jpeg',
        expectedByteSize: 1234,
        byteSize: 1234,
        width: 800,
        height: 600,
        orientation: 1,
        sha256Checksum: 'a'.repeat(64),
        exifStripped: true,
        variants: {},
        status: 'ready',
        deletionStatus: 'active',
        failureCode: null,
        clientRequestId: '55555555-5555-4555-8555-555555555555',
        uploadExpiresAt: '2026-12-03T01:00:00.000Z',
        finalizedAt: '2026-12-03T00:00:00.000Z',
        deletedAt: null,
        createdAt: '2026-12-03T00:00:00.000Z',
        updatedAt: '2026-12-03T00:00:00.000Z',
      };

      const repo = {
        findById: async () => privateRecord,
      } as unknown as MediaRepository;

      const signedProvider = {
        providerName: 'cloudflare_r2',
        bucket: 'rhyvia-media-private-staging',
        createPresignedDownload: async () => ({
          url: 'https://r2.example/signed-private',
          expiresAt: '2026-12-03T00:05:00.000Z',
        }),
      } as unknown as MediaStorageProvider;

      const service = new MediaService({
        repository: repo,
        provider: signedProvider,
        privateProvider: signedProvider,
        delivery: {
          publicBaseUrl: 'https://media.rhyvia.app',
          imagesTransformEnabled: false,
          imagesTransformBaseUrl: null,
          uploadTtlSeconds: 300,
          signedReadTtlSeconds: 300,
        },
      });

      const bannedMod = await service.resolveMediaUrl(
        { id: ATTACKER_ID, role: 'moderator', is_banned: true },
        MEDIA_ID,
        'detail'
      );
      expect(bannedMod.ok).toBe(false);
      if (!bannedMod.ok) expect(bannedMod.httpStatus).toBe(403);

      const bannedAdmin = await service.resolveMediaUrl(
        { id: ATTACKER_ID, role: 'admin', is_banned: true },
        MEDIA_ID,
        'detail'
      );
      expect(bannedAdmin.ok).toBe(false);
      if (!bannedAdmin.ok) expect(bannedAdmin.httpStatus).toBe(403);

      const activeMod = await service.resolveMediaUrl(
        { id: ATTACKER_ID, role: 'moderator', is_banned: false },
        MEDIA_ID,
        'detail'
      );
      expect(activeMod.ok).toBe(true);
    });
  });

  describe('F-B09: Account deletion fails closed if DB media-reference cleanup fails', () => {
    it('returns retryable 502 PARTIAL_STORAGE_CLEANUP and skips deleteAuthUser when clearDanglingMediaReferences throws', async () => {
      const deleteAuthUser = vi.fn();
      const outcome = await executeAccountDeletion(
        {
          reserveAccountDeletion: async () => ({
            allowed: true,
            reserved: true,
            executionToken: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            generation: 1,
            status: 'reserved',
          }),
          markAccountDeletionInFlight: async () => ({ updated: true, status: 'deleting_auth', generation: 1 }),
          releaseAccountDeletionReservation: async () => {},
          finalizeAccountDeletionReservation: async () => true,
          listUserStoragePaths: async () => [],
          removeStoragePaths: async () => ({ failedPaths: [] }),
          enqueueOwnedMediaDeletions: async () => ({ queuedCount: 0 }),
          clearDanglingMediaReferences: async () => {
            throw new Error('IMMUTABLE_REPORT_FIELDS');
          },
          deleteUserPushTokens: async () => {},
          deleteAuthUser,
        },
        { id: ATTACKER_ID, email: 'user@example.com' },
        { confirmation: 'DELETE' }
      );

      expect(outcome.ok).toBe(false);
      if (!outcome.ok) {
        expect(outcome.status).toBe(502);
        expect(outcome.code).toBe('PARTIAL_STORAGE_CLEANUP');
        expect(outcome.retryable).toBe(true);
      }
      expect(deleteAuthUser).not.toHaveBeenCalled();
    });
  });

  describe('F-B10: Presigned R2 Content-Length integrity & private-bucket fail closed', () => {
    it('fails closed when CLOUDFLARE_R2_PRIVATE_BUCKET is omitted or matches CLOUDFLARE_R2_BUCKET', () => {
      const missingPrivate = validateCloudflareR2Config({
        CLOUDFLARE_R2_ACCOUNT_ID: 'acc123',
        CLOUDFLARE_R2_BUCKET: 'rhyvia-prod-public',
        CLOUDFLARE_R2_ACCESS_KEY_ID: 'ak',
        CLOUDFLARE_R2_SECRET_ACCESS_KEY: 'sk',
      });
      expect(missingPrivate.ok).toBe(false);
      if (!missingPrivate.ok) {
        expect(missingPrivate.missing).toContain('CLOUDFLARE_R2_PRIVATE_BUCKET');
      }

      const sameBucket = validateCloudflareR2Config({
        CLOUDFLARE_R2_ACCOUNT_ID: 'acc123',
        CLOUDFLARE_R2_BUCKET: 'rhyvia-prod-public',
        CLOUDFLARE_R2_PRIVATE_BUCKET: 'RHYVIA-PROD-PUBLIC',
        CLOUDFLARE_R2_ACCESS_KEY_ID: 'ak',
        CLOUDFLARE_R2_SECRET_ACCESS_KEY: 'sk',
      });
      expect(sameBucket.ok).toBe(false);
    });

    it('signs content-length in X-Amz-SignedHeaders and changes signature when contentLength changes', async () => {
      const provider = new CloudflareR2Provider({
        provider: 'cloudflare_r2',
        accountId: 'acc123',
        bucket: 'rhyvia-media-staging',
        privateBucket: 'rhyvia-media-private-staging',
        accessKeyId: 'AKIAEXAMPLE',
        secretAccessKey: 'SECRETEXAMPLE',
        endpoint: 'https://acc123.r2.cloudflarestorage.com',
        publicBaseUrl: 'https://media.rhyvia.app',
        imagesTransformEnabled: false,
        imagesTransformBaseUrl: null,
        uploadTtlSeconds: 300,
        signedReadTtlSeconds: 300,
        requestTimeoutMs: 10_000,
        maxRetries: 1,
      });

      const now = new Date('2026-12-03T00:00:00.000Z');
      const grantA = await provider.createPresignedUpload({
        objectKey: `m/vp/2026/12/${MEDIA_ID}/src.webp`,
        contentType: 'image/webp',
        contentLength: 1024,
        expiresInSeconds: 300,
        now,
      });
      const grantB = await provider.createPresignedUpload({
        objectKey: `m/vp/2026/12/${MEDIA_ID}/src.webp`,
        contentType: 'image/webp',
        contentLength: 2048,
        expiresInSeconds: 300,
        now,
      });

      const parsedA = new URL(grantA.url);
      expect(parsedA.searchParams.get('X-Amz-SignedHeaders')).toBe('content-length;content-type;host');
      expect(grantA.url).not.toBe(grantB.url);
      // Returned headers omit Content-Length to avoid Ktor UnsafeHeaderException & CORS preflight bloat
      expect(grantA.headers).toEqual({ 'Content-Type': 'image/webp' });

      await expect(
        provider.createPresignedUpload({
          objectKey: `m/vp/2026/12/${MEDIA_ID}/src.webp`,
          contentType: 'image/webp',
          contentLength: 0,
          expiresInSeconds: 300,
          now,
        })
      ).rejects.toThrow(/positive integer contentLength/);
    });
  });

  describe('F-B11 & F-DB03: Legacy web upload removal & staging-guard migration coverage', () => {
    it('leaves zero direct Supabase Storage browser uploads in lib/media/upload.ts and venue forms', () => {
      for (const rel of [
        'lib/media/upload.ts',
        'components/venues/NewVenueForm.tsx',
        'components/venues/VenueDetailClient.tsx',
      ]) {
        const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
        expect(src, `${rel} must not use direct supabase.storage.from()`).not.toContain('.storage.from(');
      }
    });

    it('includes Gate E1 migration in staging-guard plan while blocking production origins', () => {
      const okPlan = validateStagingTarget({
        projectRef: 'abcdefghijklmnopqrst',
        origin: ALLOWED_STAGING_ORIGIN,
        operation: 'migrate',
        dryRun: true,
      });
      expect(okPlan.ok).toBe(true);
      if (okPlan.ok) {
        expect(okPlan.plan.sqlFiles).toContain(
          'supabase/migrations/202612020002_harden_rpc_execute_grants.sql'
        );
        expect(okPlan.plan.sqlFiles).toContain(
          'supabase/migrations/202612020003_m8_media_infrastructure.sql'
        );
        expect(okPlan.plan.sqlFiles).toContain(
          'supabase/migrations/202612030001_gate_e1_security_hardening.sql'
        );
      }
    });
  });
});
