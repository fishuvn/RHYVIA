export interface VenueFieldDiff {
  field: string;
  before: unknown;
  after: unknown;
}

const TRACKED_VENUE_FIELDS = [
  'name',
  'address',
  'city',
  'region',
  'country_code',
  'lat',
  'lng',
  'hours_text',
  'website_url',
  'notes',
  'status',
] as const;

const CAMEL_ALIASES: Record<string, string> = {
  country_code: 'countryCode',
  hours_text: 'hoursText',
  website_url: 'websiteUrl',
};

export function computeVenueFieldDiffs(
  current: Record<string, unknown>,
  proposed: Record<string, unknown>
): VenueFieldDiff[] {
  const diffs: VenueFieldDiff[] = [];

  for (const field of TRACKED_VENUE_FIELDS) {
    const alias = CAMEL_ALIASES[field];
    const hasCanonical = Object.prototype.hasOwnProperty.call(proposed, field);
    const hasAlias = alias ? Object.prototype.hasOwnProperty.call(proposed, alias) : false;

    if (!hasCanonical && !hasAlias) continue;

    const after = hasCanonical ? proposed[field] : proposed[alias!];
    const before = current[field] ?? null;

    const normalizedBefore = before === undefined ? null : before;
    const normalizedAfter = after === undefined ? null : after;

    if (normalizedBefore !== normalizedAfter) {
      diffs.push({
        field,
        before: normalizedBefore,
        after: normalizedAfter,
      });
    }
  }

  return diffs;
}

export function assertNotSelfAdminAction(actorId: string, targetUserId: string): void {
  if (actorId === targetUserId) {
    throw new Error('Admins cannot ban or demote their own account.');
  }
}
