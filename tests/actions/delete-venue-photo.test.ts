import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockRevalidatePath = vi.fn();
const mockUpdateTag = vi.fn();
const mockGetCurrentUserWithProfile = vi.fn();
const mockCreateServerSupabaseClient = vi.fn();
const mockCreateConfiguredMediaService = vi.fn();

vi.mock('next/cache', () => ({
  revalidatePath: (...args: unknown[]) => mockRevalidatePath(...args),
  updateTag: (...args: unknown[]) => mockUpdateTag(...args),
  revalidateTag: vi.fn(),
  unstable_cache: <T extends (...args: unknown[]) => unknown>(fn: T) => fn,
}));

vi.mock('@/lib/supabase/server', () => ({
  getCurrentUserWithProfile: () => mockGetCurrentUserWithProfile(),
  createServerSupabaseClient: () => mockCreateServerSupabaseClient(),
}));

vi.mock('@/lib/media/supabase-repository', () => ({
  createConfiguredMediaService: () => mockCreateConfiguredMediaService(),
}));

vi.mock('@/lib/env', () => ({
  getPublicEnv: () => ({
    supabaseUrl: 'https://dfngybicrsbgbdwcefin.supabase.co',
    supabaseAnonKey: 'anon-key',
    mapStyleUrl: 'https://tiles.openfreemap.org/styles/liberty',
    customMapStyleUrl: null,
    siteUrl: 'https://rhyvia-staging.vercel.app',
    supportUrl: null,
    supportEmail: null,
  }),
}));

import { deleteVenuePhotoAction } from '@/actions/venue-photos';

const PHOTO_ID = '11111111-1111-4111-8111-111111111111';
const OWNER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

describe('deleteVenuePhotoAction orphan-object fix', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('removes legacy Supabase Storage object BEFORE deleting DB row', async () => {
    mockGetCurrentUserWithProfile.mockResolvedValue({
      profile: { id: OWNER_ID, role: 'user', is_banned: false },
    });

    const removeSpy = vi.fn().mockResolvedValue({ error: null });
    const dbDeleteEqSpy = vi.fn().mockResolvedValue({ error: null });

    mockCreateServerSupabaseClient.mockResolvedValue({
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: {
                id: PHOTO_ID,
                uploaded_by: OWNER_ID,
                media_url:
                  'https://dfngybicrsbgbdwcefin.supabase.co/storage/v1/object/public/venue-media/uid/pic.jpg',
                media_id: null,
              },
              error: null,
            }),
          }),
        }),
        delete: () => ({
          eq: dbDeleteEqSpy,
        }),
      }),
      storage: {
        from: (bucket: string) => ({
          remove: (paths: string[]) => removeSpy(bucket, paths),
        }),
      },
    });

    const res = await deleteVenuePhotoAction(PHOTO_ID, 'gigo-shibuya');
    expect(res).toEqual({ ok: true, data: { deleted: true, deletionStatus: 'deleted' } });
    expect(removeSpy).toHaveBeenCalledWith('venue-media', ['uid/pic.jpg']);
    expect(dbDeleteEqSpy).toHaveBeenCalledWith('id', PHOTO_ID);
  });

  it('fails closed and does NOT delete DB row when legacy Storage removal fails', async () => {
    mockGetCurrentUserWithProfile.mockResolvedValue({
      profile: { id: OWNER_ID, role: 'user', is_banned: false },
    });

    const dbDeleteEqSpy = vi.fn().mockResolvedValue({ error: null });

    mockCreateServerSupabaseClient.mockResolvedValue({
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: {
                id: PHOTO_ID,
                uploaded_by: OWNER_ID,
                media_url:
                  'https://dfngybicrsbgbdwcefin.supabase.co/storage/v1/object/public/venue-media/uid/pic.jpg',
                media_id: null,
              },
              error: null,
            }),
          }),
        }),
        delete: () => ({
          eq: dbDeleteEqSpy,
        }),
      }),
      storage: {
        from: () => ({
          remove: async () => ({ error: { message: 'storage timeout' } }),
        }),
      },
    });

    const res = await deleteVenuePhotoAction(PHOTO_ID, 'gigo-shibuya');
    expect(res.ok).toBe(false);
    expect(dbDeleteEqSpy).not.toHaveBeenCalled();
  });

  it('rejects deleting another user photo when caller is neither owner nor moderator', async () => {
    mockGetCurrentUserWithProfile.mockResolvedValue({
      profile: { id: OTHER_ID, role: 'user', is_banned: false },
    });

    const dbDeleteEqSpy = vi.fn();
    mockCreateServerSupabaseClient.mockResolvedValue({
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: {
                id: PHOTO_ID,
                uploaded_by: OWNER_ID,
                media_url: 'https://media-staging.rhyvia.app/m/vp/2026/12/x/src.webp',
                media_id: null,
              },
              error: null,
            }),
          }),
        }),
        delete: () => ({ eq: dbDeleteEqSpy }),
      }),
    });

    const res = await deleteVenuePhotoAction(PHOTO_ID, 'gigo-shibuya');
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe('FORBIDDEN');
    expect(dbDeleteEqSpy).not.toHaveBeenCalled();
  });

  it('invalidates authoritative DB venue slug and CACHE_TAGS.VENUES even when caller passes a spoofed slug', async () => {
    const VENUE_ID = '22222222-2222-4222-8222-222222222222';
    mockGetCurrentUserWithProfile.mockResolvedValue({
      profile: { id: OWNER_ID, role: 'user', is_banned: false },
    });

    mockCreateServerSupabaseClient.mockResolvedValue({
      from: (table: string) => {
        if (table === 'venue_photos') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    id: PHOTO_ID,
                    venue_id: VENUE_ID,
                    uploaded_by: OWNER_ID,
                    media_url: 'https://cdn.example.com/photo.jpg',
                    media_id: null,
                  },
                  error: null,
                }),
              }),
            }),
            delete: () => ({
              eq: async () => ({ error: null }),
            }),
          };
        }
        if (table === 'venues') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: { slug: 'round1-shibuya' },
                  error: null,
                }),
              }),
            }),
          };
        }
        throw new Error(`Unexpected table ${table}`);
      },
    });

    const res = await deleteVenuePhotoAction(PHOTO_ID, '../../spoofed-slug');
    expect(res).toEqual({ ok: true, data: { deleted: true, deletionStatus: 'deleted' } });
    expect(mockUpdateTag).toHaveBeenCalledWith('venues');
    expect(mockUpdateTag).toHaveBeenCalledWith('venue:round1-shibuya');
    expect(mockRevalidatePath).toHaveBeenCalledWith('/venues/round1-shibuya');
    expect(mockRevalidatePath).not.toHaveBeenCalledWith('/venues/../../spoofed-slug');
  });
});
