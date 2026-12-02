# RHYVIA M8.7 — Controlled Media Migration Plan (Supabase Storage → Cloudflare R2)

> **Execution status**: **PLAN ONLY — NO MIGRATION EXECUTED IN M8.**
> No live objects were copied, rewritten, moved, or deleted, and no staging or production buckets/policies were modified.

---

## 1. Migration Objectives & Safety Invariants

1. **Zero media loss**: Legacy Supabase Storage buckets (`venue-media`, `report-media`) remain untouched and readable throughout migration until an explicit retirement gate passes.
2. **Reversibility**: Every migrated asset retains its legacy reference mapping so rollback to Supabase Storage requires flipping only configuration (`RHYVIA_MEDIA_PROVIDER=supabase_storage`) and restoring pre-cutover URL pointers.
3. **Privacy tightening for `report-media`**: Legacy `report-media` is currently `public = true` (`202611300001_media_attachments.sql:24`). Migrated report media MUST land in R2 with `media_objects.visibility = 'private'`, served exclusively via short-lived server-signed URLs (`Cache-Control: private, no-store`), never via public R2 origins or public `/cdn-cgi/image`.
4. **No silent provider fallback**: New uploads fail closed when R2 configuration is incomplete rather than silently writing to Supabase Storage.

---

## 2. Stage 1 — Read-Only Inventory & Baseline Counts

Run the following **read-only SQL queries** against staging (`dfngybicrsbgbdwcefin`) and later production before any object copy gate is approved:

```sql
-- 1. Bucket configuration & object counts
SELECT
  b.id AS bucket_id,
  b.public,
  b.file_size_limit,
  COUNT(o.id) AS object_count,
  COALESCE(SUM((o.metadata->>'size')::bigint), 0) AS total_bytes
FROM storage.buckets b
LEFT JOIN storage.objects o ON o.bucket_id = b.id
WHERE b.id IN ('venue-media', 'report-media')
GROUP BY b.id, b.public, b.file_size_limit
ORDER BY b.id;

-- 2. Application table reference counts
SELECT 'venue_photos' AS source, COUNT(*) AS rows_with_url FROM public.venue_photos WHERE media_url IS NOT NULL
UNION ALL
SELECT 'problem_reports', COUNT(*) FROM public.problem_reports WHERE media_url IS NOT NULL
UNION ALL
SELECT 'profiles_avatar', COUNT(*) FROM public.profiles WHERE avatar_url IS NOT NULL
UNION ALL
SELECT 'pending_venue_change_photos', COUNT(*)
FROM public.venue_change_requests
WHERE status = 'pending' AND jsonb_typeof(payload->'photos') = 'array';

-- 3. Detect orphaned storage objects (no referencing venue_photos or problem_reports row)
SELECT o.bucket_id, o.name, (o.metadata->>'size')::bigint AS bytes, o.created_at
FROM storage.objects o
WHERE o.bucket_id = 'venue-media'
  AND NOT EXISTS (
    SELECT 1 FROM public.venue_photos vp WHERE vp.media_url LIKE '%' || o.name
  )
  AND NOT EXISTS (
    SELECT 1 FROM public.venue_change_requests r
    WHERE r.status = 'pending' AND r.payload::text LIKE '%' || o.name || '%'
  )
ORDER BY o.created_at ASC;

-- 4. Detect dangling DB URLs (pointing to Supabase Storage objects that no longer exist)
SELECT vp.id, vp.venue_id, vp.media_url
FROM public.venue_photos vp
WHERE vp.media_url LIKE '%/storage/v1/object/public/venue-media/%'
  AND NOT EXISTS (
    SELECT 1 FROM storage.objects o
    WHERE o.bucket_id = 'venue-media'
      AND vp.media_url LIKE '%' || o.name
  );
```

---

## 3. Staged 10-Step Migration Sequence

| Stage | Scope | Gate / Verification |
| :--- | :--- | :--- |
| **1. Inventory & Baseline** | Run read-only SQL above on staging (`dfngybicrsbgbdwcefin`), record exact counts & bytes. | Baseline snapshot archived in run log. |
| **2. Ownership & Metadata Verification** | Verify every `venue_photos` row has valid `venue_id` (and nullable `uploaded_by`), every `problem_reports` row has valid `venue_id`, and classify `profiles.avatar_url` into external OAuth CDN URLs vs. managed storage. | Zero unmapped live objects; external OAuth avatars excluded from object copy. |
| **3. Anomaly Triage** | Quarantine malformed, >8 MB, unsupported MIME, orphaned, duplicate (same SHA-256), or inaccessible objects before copying. | Triage report approved; no silent deletes. |
| **4. Deterministic Source-to-Target Mapping** | Assign each source object a deterministic UUIDv5 `mediaId` derived from `(bucket, object_path)` and allocate opaque R2 key `m/{vp\|av\|rm}/{yyyy}/{mm}/{mediaId}/src.{ext}` (preserving creation year/month, stripping user IDs and filenames). | Dry-run manifest generated with 1:1 source → target mapping. |
| **5. Controlled Canary Copy (Separately Approved Gate)** | Copy a small staging sample (e.g., 5–10 `venue-media` objects) through `LocalSafeImageProcessor` (validating magic bytes, dimensions, bomb ceiling, stripping EXIF/GPS) into R2 staging bucket and insert `media_objects` (`status = 'ready'`) without mutating `venue_photos.media_url` yet. | Canary objects exist in R2 with verified SHA-256 & stripped EXIF. |
| **6. Checksum & Variant Verification** | Compare post-strip SHA-256 against `media_objects.sha256_checksum`; verify `thumb` (240px), `card` (640px), and `detail` (1600px) URLs return HTTP 200 with `fit=scale-down` and expected `Cache-Control`. | 100% canary variant & checksum match. |
| **7. Access & Privacy Comparison** | Verify public `venue_photo` variants load anonymously; verify migrated `report_media` objects return HTTP 403 anonymously & for non-owners, and HTTP 200 short-lived signed URLs (`Cache-Control: private, no-store`) for reporter & moderators. | Security checklist 100% PASS. |
| **8. Phased Backfill by Category** | Backfill in strict order: (a) `venue_photos`, (b) managed `avatars` (if any), (c) `problem_reports` image evidence (video attachments remain out of scope for Cloudflare Images and require separate policy approval). Update nullable `media_id` first, then switch read preference to `media_id`/R2 URLs. | Zero 404 regressions; error rate < 0.1%. |
| **9. Dual-Read Soak & Reconciliation** | Enable M8 R2 writes for new uploads while keeping legacy Supabase Storage readable for unmigrated URLs. Run daily reconciliation comparing `venue_photos.media_id`, `media_objects`, and `media_deletion_outbox` counts. | 7+ days soak with zero dead-letter outbox jobs & normal R2 Class A/B ops. |
| **10. Legacy Storage Retirement Gate** | Only after separate sign-off: restrict `report-media` bucket to private, freeze writes to Supabase Storage buckets, retain snapshot backup, and schedule legacy object cleanup. | Explicit production retirement approval. |

---

## 4. Category-Specific Handling

- **Venue Photos (`venue-media` → `purpose = 'venue_photo'`, `visibility = 'public'`)**:
  - Backfill `venue_photos.media_id` and update `venue_photos.media_url` to R2 canonical/detail URL only after R2 object verification succeeds.
  - Existing external URLs or unmigrated Supabase URLs continue rendering cleanly via `MediaImage` fallback.
- **User Avatars (`profiles.avatar_url` → `purpose = 'avatar'`, `visibility = 'public'`)**:
  - Existing OAuth avatars (Discord/Google CDNs) are **not** scraped/proxied (SSRF prevention); they remain as-is until a user uploads a new avatar via M8 (`profiles.avatar_media_id`).
- **Report Media (`report-media` → `purpose = 'report_media'`, `visibility = 'private'`)**:
  - Migrated images move to private R2 objects (`visibility = 'private'`), with `problem_reports.media_id` populated.
  - Signed URLs expire in 300s (`RHYVIA_MEDIA_SIGNED_READ_TTL_SECONDS`) and carry `Cache-Control: private, no-store`.
  - Legacy video attachments (`video/mp4`, `video/webm`, `video/quicktime` up to 25 MB) are NOT routed through the M8 image processor and stay untouched until a dedicated video policy is approved.

---

## 5. Cache Invalidation, Signed URLs & Rollback

- **Cache Invalidation**: Because every object key contains a unique immutable `mediaId` (`m/{slug}/{yyyy}/{mm}/{mediaId}/src.{ext}`), replacements (e.g., new avatar) allocate a **new key** rather than overwriting in place. Old URLs are never reused and are purged via `media_deletion_outbox`; `Cache-Control: public, max-age=31536000, immutable` stays safe without Cloudflare purge API calls.
- **Signed URL Expiration**: Clients (`Web`, `Android`, `Apple`) never persist signed URLs in shared caches or Room/SwiftData caches keyed by token query string; private assets resolve fresh URLs via `GET /api/v1/media/{mediaId}/url`.
- **Rollback to Supabase Storage**:
  1. Keep legacy Supabase Storage objects intact throughout Stages 1–9.
  2. To roll back writes/reads: revert `venue_photos.media_url` / `profiles.avatar_url` from the pre-cutover backup snapshot (captured in Stage 8) and switch feature/provider config back.
  3. To roll back the additive M8 DB schema (only if no live R2 assets depend on it, after exporting any pending `media_deletion_outbox` rows): execute `supabase/rollbacks/20261202_m8_media_infrastructure_down.sql`.
