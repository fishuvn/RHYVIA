import { describe, it, expect } from 'vitest';
import { assertNotSelfAdminAction, computeVenueFieldDiffs } from '@/lib/mod/diff';

describe('moderation helpers', () => {
  it('computes changed venue fields including coordinate delta and camelCase aliases', () => {
    const diffs = computeVenueFieldDiffs(
      {
        name: 'Round1',
        address: 'Old St',
        lat: 35.69,
        lng: 139.7,
        country_code: 'JP',
        status: 'active',
      },
      {
        name: 'Round1 Shinjuku',
        lat: 35.6938,
        lng: 139.7036,
        countryCode: 'JP',
      }
    );

    expect(diffs.map((d) => d.field)).toEqual(['name', 'lat', 'lng']);
    expect(diffs[0]).toEqual({ field: 'name', before: 'Round1', after: 'Round1 Shinjuku' });
  });

  it('prevents admins from banning or demoting themselves', () => {
    expect(() => assertNotSelfAdminAction('admin-1', 'admin-1')).toThrow(/own account/i);
    expect(() => assertNotSelfAdminAction('admin-1', 'user-2')).not.toThrow();
  });
});
