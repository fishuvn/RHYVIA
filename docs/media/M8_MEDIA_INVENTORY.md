# RHYVIA M8.1 — Existing Media Audit & Inventory

> **Status**: Completed (M8.1 read-only codebase audit; no live buckets, objects, policies, or credentials modified).
> **Repositories audited**:
> - Backend / Web: `fishuvn/RHYVIA` (`/srv/antigravity/maimap`, base `c57bd89b4f960f7df2f8b3b8a2c4797d920270cf`)
> - Android: `fishuvn/rhyvia-android` (`/srv/antigravity/rhyvia-android`, base `bf3d4cd45ae89f654c4deb52b90e6d5b185604c1`)
> - Apple: `fishuvn/rhyvia-apple` (`/srv/antigravity/rhyvia-apple`, base `a534247bb5092e4e55bb552f8560faa147345560`)

---

## 1. Existing Implementation Map

### Backend / Web (`fishuvn/RHYVIA`)

| Surface | Path & Lines | Current Role |
| :--- | :--- | :--- |
| Storage buckets & RLS | `supabase/migrations/202611300001_media_attachments.sql:6-87` | Creates `venue-media` and `report-media` buckets (`public = true`) and 3 `storage.objects` policies (`SELECT`, `INSERT`, `DELETE`; no `UPDATE`). |
| Venue photos table & triggers | `supabase/migrations/202611300001_media_attachments.sql:90-174, 243-310` | `public.venue_photos` table, `validate_venue_photo_cabinet()`, and `sync_approved_venue_photos()` on `venue_revisions`. |
| Problem report media columns | `supabase/migrations/202611300001_media_attachments.sql:177-240` | Nullable paired `media_url` + `media_type` (`image`/`video`) on `public.problem_reports` + `guard_problem_report_media_update()`. |
| Profile avatar column | `supabase/migrations/202611290001_extensions_and_core.sql:40-44, 105-151` | `public.profiles.avatar_url` (nullable HTTPS URL <= 500 chars), populated only from OAuth metadata in `handle_new_user()`. |
| Account-delete FK relaxation | `supabase/migrations/202612010001_mobile_readiness.sql:17-63` | Relaxes `venue_photos.uploaded_by`, `problem_reports.reporter_id`, `venue_change_requests.submitted_by` to `ON DELETE SET NULL`. |
| Trigger execute-grant hardening | `supabase/migrations/202612020002_harden_rpc_execute_grants.sql:417-442` | Revokes `PUBLIC, anon, authenticated` EXECUTE on media trigger functions. |
| Browser upload helper | `lib/media/upload.ts:1-75` | Only client `.storage.from(...)` call site (`uploadVenuePhotoFile`, `uploadReportMediaFile`); uses `getPublicUrl()` directly. |
| Validation & path helpers | `lib/media/validation.ts:1-105` | Client MIME/size allowlists, `isSafeMediaHttpsUrl`, `buildUserMediaStoragePath`. No magic-byte, EXIF, or dimension checks. |
| Server Actions | `actions/venue-photos.ts:17-93`, `actions/reports.ts:18-85`, `actions/venue-changes.ts:21-65`, `actions/profile.ts:27-81` | `addVenuePhotoAction`, `deleteVenuePhotoAction` (DB-only — **confirmed orphan bug**), `submitProblemReportAction`, `submitNewVenueRequestAction`. `updateProfileAction` ignores `avatarUrl`. |
| Web UI | `components/venues/VenuePhotoGallery.tsx`, `components/venues/NewVenueForm.tsx`, `components/venues/VenueDetailClient.tsx`, `components/mod/ModConsoleClient.tsx`, `components/songs/SongCard.tsx` | Raw `<img>` (`referrerPolicy="no-referrer"`) and `<video controls preload="metadata">`. Zero `next/image` usage; `next.config.ts` sets `images: { unoptimized: true }`. Zero avatar upload/display UI. |
| Edge Functions | `supabase/functions/account-delete/index.ts`, `supabase/functions/_shared/account-lifecycle.ts`, `supabase/functions/account-export/index.ts` | `account-delete` recursively deletes `{uid}/` in `venue-media` and `report-media` (only server Storage call site); `account-export` exports DB rows including URLs. |

---

## 2. Existing Bucket Inventory

Only two buckets are defined in migrations. **No `avatars` bucket exists.**

| Bucket ID | `public` Flag | Size Limit | Allowed MIME Types | Upload Path Pattern | RLS Policies (`storage.objects`) |
| :--- | :--- | ---: | :--- | :--- | :--- |
| `venue-media` | `true` | `8,388,608` (8 MB) | `image/jpeg`, `image/png`, `image/webp`, `image/avif` | `{auth.uid()}/{uuid}.{ext}` | `rhyvia_media_public_read` (SELECT all), `rhyvia_media_auth_upload_own_folder` (INSERT own folder, `!is_banned`), `rhyvia_media_delete_own_or_mod` (DELETE own folder or mod/admin). No UPDATE policy. |
| `report-media` | `true` (**Privacy risk**) | `26,214,400` (25 MB) | `image/jpeg`, `image/png`, `image/webp`, `image/avif`, `video/mp4`, `video/webm`, `video/quicktime` | `{auth.uid()}/{uuid}.{ext}` | Same 3 policies as `venue-media` — **publicly readable without authentication**. |
| `avatars` | *Does not exist* | — | — | — | None (`profiles.avatar_url` currently holds third-party OAuth URLs only). |

> [!WARNING]
> **Critical Privacy Finding**: `report-media` is configured with `public = true` and `rhyvia_media_public_read` in `202611300001_media_attachments.sql:24,49-52`. Per M8 authorization boundaries, existing staging/production bucket policies are NOT modified in M8; however, the M8 media metadata layer (`public.media_objects`) enforces `visibility = 'private'` for `purpose = 'report_media'` and serves private R2 objects exclusively via short-lived authorized signed URLs after server-side reporter/moderator ownership checks.

---

## 3. Existing Upload, Download & Delete Flows

### Current Venue Photo & Report Media Flow (Legacy Supabase Storage)

```mermaid
sequenceDiagram
  participant C as Web Browser
  participant SB as Supabase Storage
  participant SA as Next.js Server Action
  participant DB as PostgreSQL (RLS)

  Note over C,SB: 1. Direct Client Upload (No Magic-Byte / EXIF / Quota Gate)
  C->>SB: storage.from(bucket).upload("{uid}/{uuid}.{ext}", file)
  SB-->>C: OK (object stored immediately)
  C->>SB: getPublicUrl(path)
  SB-->>C: Permanent public HTTPS URL

  Note over C,DB: 2. Separate Metadata Write (Abandonment = Orphan)
  C->>SA: addVenuePhotoAction / submitProblemReportAction
  SA->>DB: INSERT venue_photos / problem_reports (accepts any https:// URL)
  DB-->>SA: row id

  Note over C,DB: 3. Venue Photo Deletion (CONFIRMED ORPHAN BUG)
  C->>SA: deleteVenuePhotoAction(photoId, venueSlug)
  SA->>DB: DELETE FROM venue_photos WHERE id = photoId
  DB-->>SA: OK (Storage object NEVER deleted!)
```

### Current Account Deletion Flow (`account-delete` Edge Function)

```mermaid
flowchart LR
  U["Authenticated User"] --> AD["Edge Function: account-delete"]
  AD --> L["List & remove {uid}/* in venue-media + report-media"]
  L -->|Failure| E502["502 PARTIAL_STORAGE_CLEANUP (retryable)"]
  L -->|Success| PT["Delete device_push_tokens"]
  PT --> AU["admin.deleteUser(uid)"]
  AU --> FK["FK ON DELETE SET NULL on venue_photos / problem_reports / venue_change_requests"]
  FK --> GAP["GAP: media_url remains populated -> permanent 404 URLs in galleries & feeds"]
```

---

## 4. Data Ownership & Access Boundaries

| Media Category | Canonical DB Owner | Current Read Boundary | Target M8 Visibility |
| :--- | :--- | :--- | :--- |
| Venue Photos (`venue_photos`) | `uploaded_by` (`profiles.id`, nullable on user delete) + `venue_id` (`venues.id`) | Public (`SELECT USING (true)`) | `public` (delivered via R2 public origin / Cloudflare Images approved variants) |
| User Avatars (`profiles.avatar_url`) | `profiles.id` | Public (`profiles` public read for non-PII fields) | `public` (240px `thumb` / 640px `card` variants; immutable versioned keys) |
| Proposed New Venue Photos (`venue_change_requests.payload->'photos'`) | `submitted_by` (`profiles.id`) | Pending requests readable by submitter & moderators; promoted to `venue_photos` on approval | `public` once attached to approved venue; tracked by `media_id` so rejected requests trigger cleanup |
| Problem Report Media (`problem_reports.media_url`) | `reporter_id` (`profiles.id`) + `venue_id` | DB row readable by public on venue detail currently; Storage bucket `report-media` is `public = true` | `private` in M8 `media_objects` (authorized to `reporter_id`, `moderator`, `admin` only; never leaked to public metadata/OG tags; native clients do not add report attachments in M8) |

---

## 5. Confirmed Bugs & Orphan-Object Risks

1. **Confirmed Bug — `deleteVenuePhotoAction` (`actions/venue-photos.ts:70-93`)**:
   - Deletes only the `public.venue_photos` row (`supabase.from('venue_photos').delete().eq('id', photoId)`).
   - Never fetches `media_url` / `media_id`, never removes the Supabase Storage object, and never enqueues R2 deletion.
   - **Fix in M8**: Fetch target photo (verifying existence & ownership/mod role), enqueue durable deletion / delete backing object (supporting both M8 `media_objects` via outbox and legacy Supabase Storage `venue-media` objects), and prevent claiming success when deletion cannot be safely scheduled or executed.
2. **Confirmed Orphan Risk — Pre-Submit Abandonment & Draft Removal**:
   - `VenuePhotoGallery.tsx:58-74`, `NewVenueForm.tsx:96-107,611-618`, and `VenueDetailClient.tsx:128-154,1143-1154` upload objects to Storage on file selection before the parent DB record exists. Closing modals, re-selecting files, clicking Remove, or hitting a Server Action validation/rate-limit failure leaves unreferenced objects permanently in Storage.
   - **Fix in M8**: Pending `media_objects` rows carry `status = 'pending_upload'` + `expires_at` and transition to `'ready'` only on backend finalization; unattached/expired pending records are deterministically swept by the orphan-cleanup job.
3. **Confirmed Orphan Risk — Rejected `create_venue` Requests**:
   - `reject_venue_change_request` rejects requests containing `payload->'photos'` without deleting uploaded `venue-media` objects.
4. **Confirmed Dangling-URL & Hardcoded-Bucket Risk — `account-delete` (`supabase/functions/account-delete/index.ts`, `_shared/account-lifecycle.ts`)**:
   - Deletes `{uid}/` blobs in `venue-media` and `report-media`, then `auth.users` deletion triggers `ON DELETE SET NULL` on `venue_photos.uploaded_by` and `problem_reports.reporter_id`, leaving broken 404 `media_url` strings in `venue_photos` and `problem_reports`.
   - Bucket list is hardcoded to `'venue-media' | 'report-media'` (`account-lifecycle.ts:10`); R2 objects and future avatars would be orphaned without integrating with `media_objects` + `media_deletion_outbox`.
5. **Confirmed Security Gap — Arbitrary HTTPS URL Acceptance**:
   - `isSafeMediaHttpsUrl`, Zod `isSafeHttpUrl`, and DB CHECK constraints allow any `https://` URL (no origin/bucket allowlist), permitting arbitrary external tracking/hotlinked URLs in `venue_photos`, `problem_reports`, and `profiles.avatar_url`.
6. **Confirmed Security & Cost Gap — No Magic-Byte, Dimension, Decompression-Bomb, or EXIF/GPS Stripping**:
   - Web uploads trust browser `file.type` and upload raw camera JPEGs verbatim with intact GPS EXIF tags and arbitrary dimensions.
7. **Confirmed Abuse Gap — Zero Storage-Layer Rate Limits or Byte Quotas**:
   - DB rate-limit triggers (`upload_venue_photo`: 10/600s) run only on `INSERT INTO venue_photos`, not on direct Storage uploads. A malicious authenticated user could spam `storage.objects` directly without creating DB rows.
8. **Confirmed Cascade Gap — Venue Hard Delete**:
   - While venues normally soft-close (`permanently_closed`), `venue_photos.venue_id` uses `ON DELETE CASCADE`; any administrative hard delete would orphan associated objects unless a trigger enqueues `media_deletion_outbox`.

---

## 6. Current Media Consumers by Client

### Web (`fishuvn/RHYVIA`)
- **Venue Photos**: Uploaded & deleted via `VenuePhotoGallery.tsx`; proposed via `NewVenueForm.tsx`; reviewed in `ModConsoleClient.tsx`; rendered via raw `<img>` with no responsive variants or layout-shift protection (`width`/`height` / `aspect-ratio` missing in some cards).
- **Avatars**: Unwired (`profiles.avatar_url` fetched in `lib/supabase/server.ts:55` and accepted in `profileUpdateSchema`, ignored by `updateProfileAction` and `ProfileEditor.tsx`).
- **Report Media**: Uploaded via `VenueDetailClient.tsx:128-145`; rendered in `VenueDetailClient.tsx:578-603` and `ModConsoleClient.tsx:565-590`.
- **Song Jackets**: External URLs (`SongCard.tsx:70-84`), outside user-upload storage scope.

### Android (`fishuvn/rhyvia-android`)
- **Rendering**: Zero image-loading libraries (no Coil/Glide), zero rendered venue photos, zero rendered avatars, zero pickers/uploaders. `PublicVenuePhoto.mediaUrl`, `UserProfile.avatarUrl`, and `Song.jacketUrl` are parsed in models only.
- **Problem Reports**: Zero attachment fields (`ProblemReportDraft`, `ProblemReportInsertBody`, `ProblemReportDialog`, `ModerationProblemReportItem`). **Must remain without report attachments in M8.**
- **Direct Supabase Storage**: Zero calls (`libs.supabase.storage` declared in Gradle, 0 Kotlin imports).
- **Caching & Offline Gaps**: Room v4 caches `PublicVenueDetailResponse` (including `photos[].media_url`) for 15 minutes without signed-URL expiry awareness; `CachedAccountProfileEntity` omits `avatarUrl` (drops to `null` offline); `AuthSessionCoordinator.signOutLocally()` wipes Room profile & Tink tokens only (no image cache wipe yet).
- **Constraints**: `scripts/check_elf_alignment.sh` enforces a strict `.so` allowlist (`libmaplibre.so`, `libandroidx.graphics.path.so`, `libdatastore_shared_counter.so`). New media dependencies must add **zero native `.so` binaries**. `ActivityResultContracts.PickVisualMedia` requires zero storage permissions.

### Apple (`fishuvn/rhyvia-apple`)
- **Rendering**: Zero `AsyncImage`/Kingfisher/SDWebImage, zero rendered venue photos, zero rendered avatars, zero `PhotosPicker`/uploaders. `PublicVenuePhoto.mediaURL`, `UserProfile.avatarURL`, and `Song.jacketURL` are parsed in models only.
- **Problem Reports**: Zero attachment fields (`ProblemReportDraft`, `ProblemReportInsertBody`, `ProblemReportSheetView`, `ModerationProblemReportItem`). **Must remain without report attachments in M8.**
- **Direct Supabase Storage**: Zero calls (`supabase-swift` pinned in `project.yml`, 0 Swift imports; `RhyviaKit` has zero external SPM dependencies).
- **Caching & Offline Gaps**: `URLSession.shared` default cache is unconfigured and never cleared on sign-out/account-switch; SwiftData `CachedRecentVenue` caches `photos[].media_url` for 15 minutes; `CachedAccountProfile` omits `avatarURL`; `RhyviaCacheStore.wipeAccountScopedData()` wipes only `CachedAccountProfile`.
- **Constraints**: Swift 6 strict concurrency (`complete`), `swift test` runs on macOS (`Package.swift` targets `.iOS(.v17)` and `.macOS(.v14)`), zero ATS exceptions, `PrivacyInfo.xcprivacy` already declares `NSPrivacyCollectedDataTypePhotosorVideos` and `UserDefaults` (`CA92.1`), and `Info.plist` already declares `NSCameraUsageDescription` and `NSPhotoLibraryUsageDescription`.

---

## 7. Proposed Migration Boundaries

- **In Scope for M8 (Staging/Local Code + Migration Readiness Only)**:
  - Additive DB schema (`public.media_objects`, `public.media_deletion_outbox`, nullable `media_id` links on `venue_photos`, `profiles`, `problem_reports`) + paired rollback SQL (not applied to staging/prod).
  - Provider-independent backend media layer (`lib/media/*`) with Cloudflare R2 S3v4 adapter, bounded pure-TS binary validation & EXIF stripping, variant URL resolution (Cloudflare Images + direct R2 fallback), authenticated upload authorization/completion/resolution/deletion API routes (`/api/v1/media/*`), fixed `deleteVenuePhotoAction`, and `account-delete` media-outbox awareness.
  - Web integration for venue photos and user avatars (preserving legacy read fallback and existing `problem_reports` behavior without changing live bucket privacy).
  - Android and Apple native integration for venue photo and avatar media contracts, bounded on-device image prep & orientation preservation, variant-aware rendering, private-safe caching & sign-out invalidation, and shared cross-platform golden fixtures.
- **Out of Scope for M8 (Deferred to Separately Approved Gates)**:
  - Provisioning Cloudflare R2 buckets, Cloudflare Images, custom domains, or API tokens.
  - Applying SQL migrations or deploying Edge Functions / Vercel.
  - Copying, migrating, rewriting, or deleting any live Supabase Storage object.
  - Adding problem-report attachment uploads to Android/Apple native clients.

---

## 8. Unknowns Requiring Verification Before Live Migration

Because M8 prohibits configuring credentials or mutating live environments, the following live-data unknowns must be verified via read-only SQL/CLI inspection in a future staging/production readiness gate (queries provided in `docs/media/M8_MIGRATION_PLAN.md`):

1. Exact object counts and total bytes currently stored in `storage.objects` for `venue-media` and `report-media` on staging (`dfngybicrsbgbdwcefin`) and production.
2. Number of existing `venue_photos.media_url`, `problem_reports.media_url`, and `profiles.avatar_url` rows referencing Supabase Storage vs. external third-party hosts (e.g., Discord/Google OAuth avatar CDNs).
3. Count of existing orphaned objects in `storage.objects` (objects with no referencing row in `venue_photos`, `problem_reports`, or pending `venue_change_requests`).
4. Count of existing broken/404 `media_url` rows caused by prior account deletions or `deleteVenuePhotoAction` calls.
5. Account-level Cloudflare billing tier & Images transformation allowance confirmation before enabling `/cdn-cgi/image` on custom domains.
