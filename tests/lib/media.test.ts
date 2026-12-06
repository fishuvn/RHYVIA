import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  isSafeMediaHttpsUrl,
  MAX_REPORT_IMAGE_BYTES,
  MAX_REPORT_VIDEO_BYTES,
  MAX_VENUE_IMAGE_BYTES,
  validateReportMediaFile,
  validateVenuePhotoFile,
} from '@/lib/media/validation';
import { problemReportSchema } from '@/lib/validation/schemas';

describe('media upload validation', () => {
  it('accepts valid venue images and rejects SVG, video, or >8MB images', () => {
    expect(
      validateVenuePhotoFile({ name: 'cab.jpg', type: 'image/jpeg', size: 1024 * 500 })
    ).toEqual({ ok: true, kind: 'image', ext: 'jpg' });
    expect(
      validateVenuePhotoFile({ name: 'xss.svg', type: 'image/svg+xml', size: 100 })
    ).toMatchObject({ ok: false });
    expect(
      validateVenuePhotoFile({ name: 'clip.mp4', type: 'video/mp4', size: 1024 })
    ).toMatchObject({ ok: false });
    expect(
      validateVenuePhotoFile({
        name: 'huge.png',
        type: 'image/png',
        size: MAX_VENUE_IMAGE_BYTES + 1,
      })
    ).toMatchObject({ ok: false });
  });

  it('accepts optional report images (<=8MB) and videos (<=25MB) and rejects dangerous types', () => {
    expect(
      validateReportMediaFile({ name: 'button.webp', type: 'image/webp', size: 2048 })
    ).toEqual({ ok: true, kind: 'image', ext: 'webp' });
    expect(
      validateReportMediaFile({ name: 'stuck.mp4', type: 'video/mp4', size: 5 * 1024 * 1024 })
    ).toEqual({ ok: true, kind: 'video', ext: 'mp4' });
    expect(
      validateReportMediaFile({
        name: 'huge.png',
        type: 'image/png',
        size: MAX_REPORT_IMAGE_BYTES + 1,
      })
    ).toMatchObject({ ok: false });
    expect(
      validateReportMediaFile({
        name: 'huge.mp4',
        type: 'video/mp4',
        size: MAX_REPORT_VIDEO_BYTES + 1,
      })
    ).toMatchObject({ ok: false });
    expect(
      validateReportMediaFile({ name: 'script.html', type: 'text/html', size: 200 })
    ).toMatchObject({ ok: false });
  });

  it('enforces paired mediaUrl + mediaType on problemReportSchema and strict HTTPS URLs', () => {
    expect(isSafeMediaHttpsUrl('https://abc.supabase.co/storage/v1/object/public/report-media/u/a.mp4')).toBe(true);
    expect(isSafeMediaHttpsUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeMediaHttpsUrl('http://insecure.example/a.jpg')).toBe(false);

    // Optional attachment omitted -> valid
    expect(
      problemReportSchema.safeParse({
        venueId: '11111111-1111-4111-8111-111111111111',
        category: 'hardware_issue',
        severity: 'high',
        title: 'Touch ring dead',
        description: 'Right side ring unresponsive during play.',
      }).success
    ).toBe(true);

    // Partial attachment (url without type) -> invalid
    expect(
      problemReportSchema.safeParse({
        venueId: '11111111-1111-4111-8111-111111111111',
        category: 'hardware_issue',
        severity: 'high',
        title: 'Touch ring dead',
        description: 'Right side ring unresponsive during play.',
        mediaUrl: 'https://abc.supabase.co/storage/v1/object/public/report-media/u/a.jpg',
      }).success
    ).toBe(false);

    // Full paired image attachment -> valid
    expect(
      problemReportSchema.safeParse({
        venueId: '11111111-1111-4111-8111-111111111111',
        category: 'hardware_issue',
        severity: 'high',
        title: 'Touch ring dead',
        description: 'Right side ring unresponsive during play.',
        mediaUrl: 'https://abc.supabase.co/storage/v1/object/public/report-media/u/a.jpg',
        mediaType: 'image',
      }).success
    ).toBe(true);

    // Video attachment -> rejected in image-only v1
    expect(
      problemReportSchema.safeParse({
        venueId: '11111111-1111-4111-8111-111111111111',
        category: 'hardware_issue',
        severity: 'high',
        title: 'Touch ring dead',
        description: 'Right side ring unresponsive during play.',
        mediaUrl: 'https://abc.supabase.co/storage/v1/object/public/report-media/u/a.mp4',
        mediaType: 'video',
      }).success
    ).toBe(false);
  });

  it('defines RLS, user-scoped storage policies, and media constraints in migration 0004', () => {
    const sql = fs.readFileSync(
      path.join(process.cwd(), 'supabase/migrations/202611300001_media_attachments.sql'),
      'utf8'
    );
    expect(sql).toContain('ALTER TABLE public.venue_photos ENABLE ROW LEVEL SECURITY;');
    expect(sql).toContain("(storage.foldername(name))[1] = auth.uid()::text");
    expect(sql).toContain('problem_reports_media_pair_check');
    expect(sql).toContain('SET search_path = public, extensions, pg_temp');
  });
});
