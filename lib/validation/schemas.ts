import { z } from 'zod';
import { sanitizeCuratedYoutubeUrl } from '@/lib/songs/youtube';
import type {
  CabinetAddPayload,
  CabinetChangePayload,
  CabinetUpdatePayload,
  CreateVenuePayload,
  UpdateVenuePayload,
} from '@/lib/types/database';

const UUID_SCHEMA = z.string().uuid();
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const COUNTRY_CODE_RE = /^[A-Z]{2}$/;
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const USERNAME_RE = /^[a-zA-Z0-9_-]{3,32}$/;
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function isSafeHttpUrl(raw: string, requireHttps: boolean): boolean {
  if (/\s/.test(raw)) {
    return false;
  }
  try {
    const parsed = new URL(raw);
    if (parsed.username || parsed.password) {
      return false;
    }
    if (requireHttps) {
      return parsed.protocol === 'https:';
    }
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function isRealCalendarDate(value: string): boolean {
  const match = value.match(ISO_DATE_RE);
  if (!match) {
    return false;
  }
  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  const day = Number.parseInt(match[3], 10);
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

const optionalSafeHttpsUrl = z
  .string()
  .trim()
  .max(500)
  .refine((value) => isSafeHttpUrl(value, true), {
    message: 'URL must use https:// without embedded credentials.',
  })
  .nullable()
  .optional();

const optionalSafeWebsiteUrl = z
  .string()
  .trim()
  .max(500)
  .refine((value) => isSafeHttpUrl(value, false), {
    message: 'Website URL must use http:// or https:// without embedded credentials.',
  })
  .nullable()
  .optional();

const optionalCuratedYoutubeUrl = z
  .string()
  .trim()
  .max(500)
  .refine((value) => sanitizeCuratedYoutubeUrl(value) !== null, {
    message: 'YouTube URL must be a valid https://www.youtube.com or https://youtu.be video link.',
  })
  .nullable()
  .optional();

export const paymentTypeSchema = z.enum(['coins', 'card', 'cashless', 'both']);
export const venueStatusSchema = z.enum(['active', 'temporarily_closed', 'permanently_closed']);
export const reportCategorySchema = z.enum([
  'hardware_issue',
  'network_offline',
  'payment_issue',
  'venue_closed',
  'wrong_location',
  'other',
]);
export const reportSeveritySchema = z.enum(['low', 'medium', 'high']);
export const reportMediaTypeSchema = z.enum(['image', 'video']);
export const venuePhotoTypeSchema = z.enum(['cabinet', 'atmosphere', 'entrance', 'other']);

export const venuePhotoProposalSchema = z
  .object({
    mediaUrl: z
      .string()
      .trim()
      .max(500)
      .refine((value) => isSafeHttpUrl(value, true), {
        message: 'Photo URL must use https:// without embedded credentials.',
      }),
    caption: z.string().trim().max(240).nullable().optional(),
    photoType: venuePhotoTypeSchema.default('atmosphere'),
  })
  .strict();

export const venuePhotoUploadSchema = z.object({
  venueId: UUID_SCHEMA,
  cabinetId: UUID_SCHEMA.nullable().optional(),
  mediaUrl: z
    .string()
    .trim()
    .max(500)
    .refine((value) => isSafeHttpUrl(value, true), {
      message: 'Photo URL must use https:// without embedded credentials.',
    }),
  caption: z.string().trim().max(240).nullable().optional(),
  photoType: venuePhotoTypeSchema.default('atmosphere'),
});

// -----------------------------------------------------------------------------
// 1. Problem Report Schema
// -----------------------------------------------------------------------------
export const problemReportSchema = z
  .object({
    venueId: UUID_SCHEMA,
    cabinetId: UUID_SCHEMA.nullable().optional(),
    category: reportCategorySchema,
    severity: reportSeveritySchema.default('medium'),
    title: z.string().trim().min(3).max(160),
    description: z.string().trim().min(5).max(2000),
    mediaUrl: optionalSafeHttpsUrl,
    mediaType: reportMediaTypeSchema.nullable().optional(),
  })
  .refine(
    (data) => Boolean(data.mediaUrl) === Boolean(data.mediaType),
    {
      message: 'Attachment URL and media type must be provided together.',
      path: ['mediaUrl'],
    }
  );

// -----------------------------------------------------------------------------
// 2. Cabinet Sub-Schemas (never allow condition/lastConfirmedAt overrides)
// -----------------------------------------------------------------------------
export const cabinetAddItemSchema = z
  .object({
    gameId: UUID_SCHEMA,
    label: z.string().trim().min(1).max(80),
    versionEdition: z.string().trim().max(80).nullable().optional(),
    paymentType: paymentTypeSchema.default('card'),
    priceAmount: z.number().min(0).max(99999999.99).nullable().optional(),
    priceCurrency: z.string().trim().max(16).nullable().optional(),
  })
  .strict();

export const cabinetUpdateItemSchema = z
  .object({
    cabinetId: UUID_SCHEMA,
    gameId: UUID_SCHEMA.optional(),
    label: z.string().trim().min(1).max(80).optional(),
    versionEdition: z.string().trim().max(80).nullable().optional(),
    paymentType: paymentTypeSchema.optional(),
    priceAmount: z.number().min(0).max(99999999.99).nullable().optional(),
    priceCurrency: z.string().trim().max(16).nullable().optional(),
  })
  .strict();

// -----------------------------------------------------------------------------
// 3. Create Venue Change Request Schema
// -----------------------------------------------------------------------------
export const createVenueRequestSchema = z.object({
  reason: z.string().trim().min(3).max(1000),
  payload: z
    .object({
      name: z.string().trim().min(1).max(160),
      address: z.string().trim().min(1).max(300),
      city: z.string().trim().min(1).max(100),
      region: z.string().trim().max(100).nullable().optional(),
      countryCode: z
        .string()
        .trim()
        .toUpperCase()
        .regex(COUNTRY_CODE_RE, 'Use ISO 3166-1 alpha-2 country code.'),
      lat: z.number().finite().min(-90).max(90),
      lng: z.number().finite().min(-180).max(180),
      hoursText: z.string().trim().max(500).nullable().optional(),
      websiteUrl: optionalSafeWebsiteUrl,
      notes: z.string().trim().max(2000).nullable().optional(),
      status: venueStatusSchema.default('active'),
      cabinets: z.array(cabinetAddItemSchema).max(100).optional(),
      photos: z.array(venuePhotoProposalSchema).max(8).optional(),
    })
    .strict(),
});

// -----------------------------------------------------------------------------
// 4. Update Venue Change Request Schema
// -----------------------------------------------------------------------------
export const updateVenueRequestSchema = z.object({
  venueId: UUID_SCHEMA,
  baseRevisionId: UUID_SCHEMA.nullable(),
  reason: z.string().trim().min(3).max(1000),
  payload: z
    .object({
      name: z.string().trim().min(1).max(160).optional(),
      address: z.string().trim().min(1).max(300).optional(),
      city: z.string().trim().min(1).max(100).optional(),
      region: z.string().trim().max(100).nullable().optional(),
      countryCode: z
        .string()
        .trim()
        .toUpperCase()
        .regex(COUNTRY_CODE_RE, 'Use ISO 3166-1 alpha-2 country code.')
        .optional(),
      lat: z.number().finite().min(-90).max(90).optional(),
      lng: z.number().finite().min(-180).max(180).optional(),
      hoursText: z.string().trim().max(500).nullable().optional(),
      websiteUrl: optionalSafeWebsiteUrl,
      notes: z.string().trim().max(2000).nullable().optional(),
      status: venueStatusSchema.optional(),
    })
    .strict()
    .refine((data) => (data.lat === undefined) === (data.lng === undefined), {
      message: 'Latitude and longitude must be provided together.',
      path: ['lat'],
    })
    .refine((data) => Object.keys(data).length > 0, {
      message: 'At least one venue field must be updated.',
    }),
});

// -----------------------------------------------------------------------------
// 5. Granular Cabinet Change Request Schema
// -----------------------------------------------------------------------------
export const cabinetChangeRequestSchema = z.object({
  venueId: UUID_SCHEMA,
  baseRevisionId: UUID_SCHEMA.nullable(),
  reason: z.string().trim().min(3).max(1000),
  payload: z
    .object({
      add: z.array(cabinetAddItemSchema).max(100).default([]),
      update: z.array(cabinetUpdateItemSchema).max(100).default([]),
      remove: z.array(UUID_SCHEMA).max(100).default([]),
    })
    .strict()
    .refine(
      (data) => data.add.length + data.update.length + data.remove.length > 0,
      {
        message: 'Cabinet change request must include at least one add, update, or remove operation.',
      }
    ),
});

// -----------------------------------------------------------------------------
// 6. Forum Thread & Post Schemas
// -----------------------------------------------------------------------------
export const forumThreadSchema = z.object({
  categoryId: UUID_SCHEMA,
  venueId: UUID_SCHEMA.nullable().optional(),
  gameId: UUID_SCHEMA.nullable().optional(),
  title: z.string().trim().min(3).max(180),
  body: z.string().trim().min(5).max(10000),
});

export const forumPostSchema = z.object({
  threadId: UUID_SCHEMA,
  parentId: UUID_SCHEMA.nullable().optional(),
  body: z.string().trim().min(1).max(6000),
});

// -----------------------------------------------------------------------------
// 7. Song & Chart Upsert Schema
// -----------------------------------------------------------------------------
export const songChartUpsertSchema = z.object({
  chartType: z.string().trim().min(1).max(24).default('STD'),
  difficulty: z.string().trim().min(1).max(32),
  levelDisplay: z.string().trim().min(1).max(16),
  levelValue: z.number().finite().min(0).max(99.9).nullable().optional(),
  noteDesigner: z.string().trim().max(120).nullable().optional(),
  totalNotes: z.number().int().min(0).max(100000).nullable().optional(),
  youtubeUrl: optionalCuratedYoutubeUrl,
});

export const songUpsertSchema = z.object({
  id: UUID_SCHEMA.optional(),
  gameId: UUID_SCHEMA,
  externalId: z.string().trim().min(1).max(120).nullable().optional(),
  title: z.string().trim().min(1).max(250),
  artist: z.string().trim().min(1).max(250),
  genre: z.string().trim().min(1).max(100),
  bpmText: z.string().trim().max(40).nullable().optional(),
  versionAdded: z.string().trim().max(100).nullable().optional(),
  releaseDate: z
    .string()
    .trim()
    .regex(ISO_DATE_RE, 'Use YYYY-MM-DD format.')
    .refine(isRealCalendarDate, {
      message: 'Release date must be a valid calendar date.',
    })
    .nullable()
    .optional(),
  jacketUrl: optionalSafeHttpsUrl,
  youtubeUrl: optionalCuratedYoutubeUrl,
  isLocked: z.boolean().optional(),
  charts: z.array(songChartUpsertSchema).min(1).max(30),
});

// -----------------------------------------------------------------------------
// 8. Profile Update Schema (strictly excludes role & is_banned)
// -----------------------------------------------------------------------------
export const profileUpdateSchema = z
  .object({
    username: z
      .string()
      .trim()
      .regex(USERNAME_RE, 'Username must be 3-32 characters (letters, numbers, _ or -).'),
    displayName: z.string().trim().max(64).nullable().optional(),
    avatarUrl: optionalSafeHttpsUrl,
    bio: z.string().trim().max(500).nullable().optional(),
    homeCountry: z
      .string()
      .trim()
      .toUpperCase()
      .regex(COUNTRY_CODE_RE, 'Use ISO 3166-1 alpha-2 country code.')
      .nullable()
      .optional(),
  })
  .strict();

// -----------------------------------------------------------------------------
// 9. Game Catalog Upsert Schema (Admin)
// -----------------------------------------------------------------------------
export const gameUpsertSchema = z.object({
  id: UUID_SCHEMA.optional(),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .min(2)
    .max(64)
    .regex(SLUG_RE, 'Slug must use lowercase letters, numbers, and hyphens.'),
  name: z.string().trim().min(1).max(100),
  shortName: z.string().trim().min(1).max(32),
  publisher: z.string().trim().min(1).max(100),
  accentColor: z
    .string()
    .trim()
    .regex(HEX_COLOR_RE, 'Accent color must be a 6-digit hex code (e.g. #0EA5E9).')
    .nullable()
    .optional(),
  isActive: z.boolean().default(true),
  sortOrder: z.number().int().min(0).max(9999).default(0),
});

export type ProblemReportInput = z.infer<typeof problemReportSchema>;
export type CreateVenueRequestInput = z.infer<typeof createVenueRequestSchema>;
export type UpdateVenueRequestInput = z.infer<typeof updateVenueRequestSchema>;
export type CabinetChangeRequestInput = z.infer<typeof cabinetChangeRequestSchema>;
export type ForumThreadInput = z.infer<typeof forumThreadSchema>;
export type ForumPostInput = z.infer<typeof forumPostSchema>;
export type SongUpsertInput = z.infer<typeof songUpsertSchema>;
export type ProfileUpdateInput = z.infer<typeof profileUpdateSchema>;
export type GameUpsertInput = z.infer<typeof gameUpsertSchema>;

// -----------------------------------------------------------------------------
// Canonical snake_case JSONB Payload Serializers (matches lib/types/database.ts)
// -----------------------------------------------------------------------------

function toCabinetAddPayload(item: z.infer<typeof cabinetAddItemSchema>): CabinetAddPayload {
  const out: CabinetAddPayload = {
    game_id: item.gameId,
    label: item.label,
    payment_type: item.paymentType,
  };
  if (item.versionEdition !== undefined) out.version_edition = item.versionEdition;
  if (item.priceAmount !== undefined) out.price_amount = item.priceAmount;
  if (item.priceCurrency !== undefined) out.price_currency = item.priceCurrency;
  return out;
}

function toCabinetUpdatePayload(item: z.infer<typeof cabinetUpdateItemSchema>): CabinetUpdatePayload {
  const out: CabinetUpdatePayload = {
    cabinet_id: item.cabinetId,
  };
  if (item.gameId !== undefined) out.game_id = item.gameId;
  if (item.label !== undefined) out.label = item.label;
  if (item.versionEdition !== undefined) out.version_edition = item.versionEdition;
  if (item.paymentType !== undefined) out.payment_type = item.paymentType;
  if (item.priceAmount !== undefined) out.price_amount = item.priceAmount;
  if (item.priceCurrency !== undefined) out.price_currency = item.priceCurrency;
  return out;
}

export function toCreateVenuePayload(
  input: CreateVenueRequestInput['payload']
): CreateVenuePayload {
  const out: CreateVenuePayload = {
    name: input.name,
    address: input.address,
    city: input.city,
    country_code: input.countryCode,
    lat: input.lat,
    lng: input.lng,
    status: input.status,
  };
  if (input.region !== undefined) out.region = input.region;
  if (input.hoursText !== undefined) out.hours_text = input.hoursText;
  if (input.websiteUrl !== undefined) out.website_url = input.websiteUrl;
  if (input.notes !== undefined) out.notes = input.notes;
  if (input.cabinets !== undefined) out.cabinets = input.cabinets.map(toCabinetAddPayload);
  if (input.photos !== undefined && input.photos.length > 0) {
    out.photos = input.photos.map((p) => ({
      media_url: p.mediaUrl,
      caption: p.caption ?? null,
      photo_type: p.photoType,
    }));
  }
  return out;
}

export function toUpdateVenuePayload(
  input: UpdateVenueRequestInput['payload']
): UpdateVenuePayload {
  const out: UpdateVenuePayload = {};
  if (input.name !== undefined) out.name = input.name;
  if (input.address !== undefined) out.address = input.address;
  if (input.city !== undefined) out.city = input.city;
  if (input.region !== undefined) out.region = input.region;
  if (input.countryCode !== undefined) out.country_code = input.countryCode;
  if (input.lat !== undefined) out.lat = input.lat;
  if (input.lng !== undefined) out.lng = input.lng;
  if (input.hoursText !== undefined) out.hours_text = input.hoursText;
  if (input.websiteUrl !== undefined) out.website_url = input.websiteUrl;
  if (input.notes !== undefined) out.notes = input.notes;
  if (input.status !== undefined) out.status = input.status;
  return out;
}

export function toCabinetChangePayload(
  input: CabinetChangeRequestInput['payload']
): CabinetChangePayload {
  return {
    add: input.add.map(toCabinetAddPayload),
    update: input.update.map(toCabinetUpdatePayload),
    remove: [...input.remove],
  };
}
