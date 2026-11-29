import { describe, it, expect } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/lib/types/database';
import {
  cabinetChangeRequestSchema,
  createVenueRequestSchema,
  updateVenueRequestSchema,
  problemReportSchema,
  forumThreadSchema,
  forumPostSchema,
  songUpsertSchema,
  profileUpdateSchema,
  gameUpsertSchema,
  toCreateVenuePayload,
  toUpdateVenuePayload,
  toCabinetChangePayload,
} from '@/lib/validation/schemas';

describe('validation schemas & canonical snake_case serializers', () => {
  it('requires baseRevisionId and granular add/update/remove arrays on cabinetChangeRequestSchema', () => {
    const parsed = cabinetChangeRequestSchema.safeParse({
      venueId: '11111111-1111-4111-8111-111111111111',
      baseRevisionId: '22222222-2222-4222-8222-222222222222',
      reason: 'Added second maimai DX cab and updated pricing',
      payload: {
        add: [
          {
            gameId: '33333333-3333-4333-8333-333333333333',
            label: 'Cab #2',
            versionEdition: 'PRiSM',
            paymentType: 'card',
            priceAmount: 20000,
            priceCurrency: 'VND',
          },
        ],
        update: [
          {
            cabinetId: '44444444-4444-4444-8444-444444444444',
            priceAmount: 25000,
          },
        ],
        remove: ['55555555-5555-4555-8555-555555555555'],
      },
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(toCabinetChangePayload(parsed.data.payload)).toEqual({
        add: [
          {
            game_id: '33333333-3333-4333-8333-333333333333',
            label: 'Cab #2',
            version_edition: 'PRiSM',
            payment_type: 'card',
            price_amount: 20000,
            price_currency: 'VND',
          },
        ],
        update: [
          {
            cabinet_id: '44444444-4444-4444-8444-444444444444',
            price_amount: 25000,
          },
        ],
        remove: ['55555555-5555-4555-8555-555555555555'],
      });
    }
  });

  it('rejects empty cabinet change requests with zero operations', () => {
    const bad = cabinetChangeRequestSchema.safeParse({
      venueId: '11111111-1111-4111-8111-111111111111',
      baseRevisionId: '22222222-2222-4222-8222-222222222222',
      reason: 'No-op edit',
      payload: { add: [], update: [], remove: [] },
    });
    expect(bad.success).toBe(false);
  });

  it('serializes createVenueRequestSchema and updateVenueRequestSchema to canonical snake_case', () => {
    const created = createVenueRequestSchema.parse({
      reason: 'Adding local arcade',
      payload: {
        name: 'Round1 Shinjuku',
        address: '1-1-1 Kabukicho',
        city: 'Tokyo',
        countryCode: 'jp',
        lat: 35.6938,
        lng: 139.7036,
        hoursText: '10:00 - 24:00',
        websiteUrl: 'https://round1.example',
      },
    });
    expect(toCreateVenuePayload(created.payload)).toEqual({
      name: 'Round1 Shinjuku',
      address: '1-1-1 Kabukicho',
      city: 'Tokyo',
      country_code: 'JP',
      lat: 35.6938,
      lng: 139.7036,
      hours_text: '10:00 - 24:00',
      website_url: 'https://round1.example',
      status: 'active',
    });

    const updated = updateVenueRequestSchema.parse({
      venueId: '11111111-1111-4111-8111-111111111111',
      baseRevisionId: '22222222-2222-4222-8222-222222222222',
      reason: 'Updated business hours',
      payload: { hoursText: '09:00 - 23:00' },
    });
    expect(toUpdateVenuePayload(updated.payload)).toEqual({
      hours_text: '09:00 - 23:00',
    });
  });

  it('rejects unknown fields on createVenueRequestSchema.payload (.strict())', () => {
    const injected = createVenueRequestSchema.safeParse({
      reason: 'Adding local arcade',
      payload: {
        name: 'Round1 Shinjuku',
        address: '1-1-1 Kabukicho',
        city: 'Tokyo',
        countryCode: 'JP',
        lat: 35.6938,
        lng: 139.7036,
        isVerified: true,
      },
    });
    expect(injected.success).toBe(false);
  });

  it('rejects non-YouTube URLs and impossible calendar dates in songUpsertSchema', () => {
    const badUrl = songUpsertSchema.safeParse({
      gameId: '33333333-3333-4333-8333-333333333333',
      title: 'Altale',
      artist: 'Sakuzyo',
      genre: 'VARIETY',
      youtubeUrl: 'javascript:alert(1)',
      charts: [{ chartType: 'DX', difficulty: 'MASTER', levelDisplay: '13+', levelValue: 13.7 }],
    });
    expect(badUrl.success).toBe(false);

    const impossibleDate = songUpsertSchema.safeParse({
      gameId: '33333333-3333-4333-8333-333333333333',
      title: 'Altale',
      artist: 'Sakuzyo',
      genre: 'VARIETY',
      releaseDate: '2026-02-31',
      charts: [{ chartType: 'DX', difficulty: 'MASTER', levelDisplay: '13+', levelValue: 13.7 }],
    });
    expect(impossibleDate.success).toBe(false);

    const nonLeapFeb29 = songUpsertSchema.safeParse({
      gameId: '33333333-3333-4333-8333-333333333333',
      title: 'Altale',
      artist: 'Sakuzyo',
      genre: 'VARIETY',
      releaseDate: '2025-02-29',
      charts: [{ chartType: 'DX', difficulty: 'MASTER', levelDisplay: '13+', levelValue: 13.7 }],
    });
    expect(nonLeapFeb29.success).toBe(false);

    const validLeapDate = songUpsertSchema.safeParse({
      gameId: '33333333-3333-4333-8333-333333333333',
      title: 'Altale',
      artist: 'Sakuzyo',
      genre: 'VARIETY',
      releaseDate: '2024-02-29',
      youtubeUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      charts: [{ chartType: 'DX', difficulty: 'MASTER', levelDisplay: '13+', levelValue: 13.7 }],
    });
    expect(validLeapDate.success).toBe(true);
  });

  it('validates problemReportSchema and rejects invalid severity or short descriptions', () => {
    expect(
      problemReportSchema.safeParse({
        venueId: '11111111-1111-4111-8111-111111111111',
        cabinetId: '22222222-2222-4222-8222-222222222222',
        category: 'hardware_issue',
        severity: 'high',
        title: 'Button 3 stuck on Player 1',
        description: 'Top-right button fails to register consistently during fast streams.',
      }).success
    ).toBe(true);

    expect(
      problemReportSchema.safeParse({
        venueId: '11111111-1111-4111-8111-111111111111',
        category: 'hardware_issue',
        severity: 'critical',
        title: 'Bad',
        description: 'x',
      }).success
    ).toBe(false);
  });

  it('requires paired lat/lng and rejects javascript: websiteUrl on venue schemas', () => {
    const partialCoords = updateVenueRequestSchema.safeParse({
      venueId: '11111111-1111-4111-8111-111111111111',
      baseRevisionId: '22222222-2222-4222-8222-222222222222',
      reason: 'Adjusted latitude only',
      payload: { lat: 35.69 },
    });
    expect(partialCoords.success).toBe(false);

    const xssWebsite = createVenueRequestSchema.safeParse({
      reason: 'Adding local arcade',
      payload: {
        name: 'Round1 Shinjuku',
        address: '1-1-1 Kabukicho',
        city: 'Tokyo',
        countryCode: 'JP',
        lat: 35.6938,
        lng: 139.7036,
        websiteUrl: 'javascript:alert(1)',
      },
    });
    expect(xssWebsite.success).toBe(false);
  });

  it('rejects role or is_banned injection on profileUpdateSchema', () => {
    const escalation = profileUpdateSchema.safeParse({
      username: 'rhythm_player',
      role: 'admin',
    });
    expect(escalation.success).toBe(false);

    const valid = profileUpdateSchema.safeParse({
      username: 'rhythm_player',
      displayName: 'Rhythm Player',
      homeCountry: 'JP',
    });
    expect(valid.success).toBe(true);
  });

  it('validates forumThreadSchema, forumPostSchema, and gameUpsertSchema', () => {
    expect(
      forumThreadSchema.safeParse({
        categoryId: '11111111-1111-4111-8111-111111111111',
        title: 'Best maimai spots in Shinjuku?',
        body: 'Looking for well-maintained cabinets with short queues on weekdays.',
      }).success
    ).toBe(true);

    expect(
      forumPostSchema.safeParse({
        threadId: '11111111-1111-4111-8111-111111111111',
        body: 'Try the basement floor on weekday mornings!',
      }).success
    ).toBe(true);

    expect(
      gameUpsertSchema.safeParse({
        slug: 'maimai-dx',
        name: 'maimai DX',
        shortName: 'maimai',
        publisher: 'SEGA',
        accentColor: '#00A8E8',
        isActive: true,
        sortOrder: 1,
      }).success
    ).toBe(true);
  });

  it('satisfies SupabaseClient<Database> generic schema constraints at compile time', () => {
    type TypedClient = SupabaseClient<Database>;
    type VenuesRow = Database['public']['Tables']['venues']['Row'];
    type NearbyReturns = Database['public']['Functions']['search_nearby_venues']['Returns'];
    const assertTyped: (client: TypedClient) => void = (client) => {
      void client.from('venues').select('id, slug, name');
      void client.rpc('search_nearby_venues', { p_lat: 35.69, p_lng: 139.7 });
    };
    const rowCheck: VenuesRow['slug'] = 'round1-shinjuku';
    const returnsCheck: NearbyReturns = [];
    expect(typeof assertTyped).toBe('function');
    expect(rowCheck).toBe('round1-shinjuku');
    expect(returnsCheck).toEqual([]);
  });
});
