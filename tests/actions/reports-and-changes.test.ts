import { describe, it, expect } from 'vitest';
import { buildCabinetDiffPayload } from '@/lib/venues/cabinet-diff';
import { checkWritePermission } from '@/lib/errors';

describe('buildCabinetDiffPayload', () => {
  it('produces granular add/update/remove operations preserving untouched cabinet IDs', () => {
    const existing = [
      {
        id: 'cab-1',
        gameId: 'g-1',
        label: 'Cab #1',
        paymentType: 'card' as const,
        priceAmount: 20000,
        priceCurrency: 'VND',
        versionEdition: 'PRiSM',
      },
      {
        id: 'cab-2',
        gameId: 'g-1',
        label: 'Cab #2',
        paymentType: 'coins' as const,
        priceAmount: 2,
        priceCurrency: 'coins',
        versionEdition: 'PRiSM',
      },
      {
        id: 'cab-3',
        gameId: 'g-3',
        label: 'SDVX #1',
        paymentType: 'card' as const,
        priceAmount: 15000,
        priceCurrency: 'VND',
        versionEdition: 'Exceed Gear',
      },
    ];
    const draft = [
      {
        id: 'cab-1',
        gameId: 'g-1',
        label: 'Cab #1',
        paymentType: 'card' as const,
        priceAmount: 25000,
        priceCurrency: 'VND',
        versionEdition: 'PRiSM PLUS',
      },
      {
        id: 'cab-3',
        gameId: 'g-3',
        label: 'SDVX #1',
        paymentType: 'card' as const,
        priceAmount: 15000,
        priceCurrency: 'VND',
        versionEdition: 'Exceed Gear',
      },
      {
        gameId: 'g-2',
        label: 'CHUNITHM #1',
        paymentType: 'card' as const,
        priceAmount: 20000,
        priceCurrency: 'VND',
        versionEdition: 'VERSE',
      },
    ];

    const diff = buildCabinetDiffPayload(existing, draft);
    expect(diff.add).toEqual([
      {
        game_id: 'g-2',
        label: 'CHUNITHM #1',
        version_edition: 'VERSE',
        payment_type: 'card',
        price_amount: 20000,
        price_currency: 'VND',
      },
    ]);
    expect(diff.update).toEqual([
      {
        cabinet_id: 'cab-1',
        version_edition: 'PRiSM PLUS',
        price_amount: 25000,
      },
    ]);
    expect(diff.remove).toEqual(['cab-2']);
  });
});

describe('checkWritePermission', () => {
  it('rejects unauthenticated and banned users before touching Supabase', () => {
    expect(checkWritePermission(null)).toMatchObject({ ok: false, code: 'UNAUTHENTICATED' });
    expect(
      checkWritePermission({ id: 'u-1', role: 'user', is_banned: true })
    ).toMatchObject({ ok: false, code: 'SUSPENDED' });
    expect(
      checkWritePermission({ id: 'u-2', role: 'user', is_banned: false }, 'moderator')
    ).toMatchObject({ ok: false, code: 'FORBIDDEN' });
    expect(
      checkWritePermission({ id: 'u-3', role: 'moderator', is_banned: false }, 'moderator')
    ).toMatchObject({ ok: true });
  });
});
