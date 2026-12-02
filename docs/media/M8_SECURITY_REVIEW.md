# RHYVIA M8.7 — Media Infrastructure Security & Privacy Review

> **Scope**: Threat model, access boundaries, and verified security controls across Backend/Web (`fishuvn/RHYVIA`), Android (`fishuvn/rhyvia-android`), and Apple (`fishuvn/rhyvia-apple`).

---

## 1. Security Invariants Enforced

| Security Control | Enforcement Point | Verified By |
| :--- | :--- | :--- |
| **No provider secrets in clients** | `CLOUDFLARE_R2_ACCESS_KEY_ID`, `CLOUDFLARE_R2_SECRET_ACCESS_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` live exclusively in server-only modules (`lib/media/config.ts`, `lib/media/r2-provider.ts`, `lib/media/supabase-repository.ts`). Clients receive only short-lived presigned `PUT` grants scoped to a single opaque key. | `tests/lib/media-m8.test.ts` + ESLint `components/**` server-import rules + Android/Apple CI secret-marker gates. |
| **No Supabase auth headers leaked to R2** | Presigned `PUT` requests send ONLY `grant.headers` (`Content-Type`), never `Authorization: Bearer` or `apikey`. | Android `MediaApiClientTest`, Apple `MediaAPIClientTests`, Web `lib/media/client.ts`. |
| **Server-controlled opaque keys & path-traversal prevention** | Keys follow `m/{vp\|av\|rm}/{yyyy}/{mm}/{mediaId}/src.{ext}` with zero PII (no user ID, email, username, GPS, or client filename). `isValidOpaqueObjectKey()` and `parseLegacySupabaseStorageUrl()` reject `..`, `%2e`, `\`, leading `/`, query strings, and foreign origins **prior to URL normalization**. | `tests/lib/media-m8.test.ts`. |
| **SSRF prevention** | `isSafePublicMediaOrigin()` blocks non-HTTPS schemes, embedded credentials, `localhost`, loopback, RFC1918 private IPs, and cloud metadata IPs (`169.254.169.254`). Server never fetches arbitrary client-supplied image URLs. | `tests/lib/media-m8.test.ts`. |
| **Magic-byte validation & decompression-bomb defense** | `LocalSafeImageProcessor` sniffs actual binary headers (JPEG/PNG/WebP/AVIF), rejects mismatched declared MIME types and SVG/HTML polyglots, parses real dimensions, and rejects `> 8192 px` edges or `> 25,000,000` total pixels before finalization. | `tests/lib/media-m8.test.ts`. |
| **EXIF & GPS metadata stripping** | Server strips JPEG `APP1`/`APP13`/`COM`/`APP2..15`, PNG `eXIf`/`tEXt`/`zTXt`/`iTXt`/`tIME`, and WebP `EXIF`/`XMP ` segments, and fails closed on unstripped AVIF `Exif` boxes. Native Android/Apple clients also re-encode images with orientation applied and EXIF removed before upload. | `tests/lib/media-m8.test.ts`, Android & Apple unit tests. |
| **Account suspension & ownership checks** | Every mutation checks authenticated caller, `!is_banned` (`403 SUSPENDED`), and ownership (`record.ownerId === actor.id` or `moderator`/`admin` for delete/private read). | `tests/lib/media-m8.test.ts`, `tests/actions/delete-venue-photo.test.ts`. |
| **Replay, expiry & double-finalization guards** | Upload authorizations expire in `300 s` (`410 UPLOAD_EXPIRED`), idempotent completion returns `idempotentReplay: true`, concurrent finalization is guarded by atomic `pending_upload -> processing` transition, and failed uploads are deleted/queued immediately. | `tests/lib/media-m8.test.ts`. |
| **Private media isolation (`report_media`)** | DB CHECK constraint `media_objects_report_private_check` enforces `purpose <> 'report_media' OR visibility = 'private'`. Private assets never generate public variant maps and require authenticated owner/mod verification to obtain short-lived signed URLs (`Cache-Control: private, no-store`). Native caches refuse to store private/signed URLs and wipe all caches on sign-out/account switch. | `tests/supabase/migrations.test.ts`, `tests/lib/media-m8.test.ts`, Android & Apple cache tests. |
| **RLS & `SECURITY DEFINER` least privilege** | `public.media_objects` has `SELECT`-only RLS (no direct client `INSERT`/`UPDATE`/`DELETE`). `public.media_deletion_outbox` has **zero** client policies. All 3 new `SECURITY DEFINER` functions pin `SET search_path = public, extensions, pg_temp`, enforce `current_setting('role', true) = 'service_role'`, revoke `PUBLIC, anon, authenticated`, and grant ONLY `service_role`. | `tests/supabase/migrations.test.ts` (35/35 `SECURITY DEFINER` functions audited). |

---

## 2. Known Pre-Existing Risk Tracked for Cutover Gate

- **Legacy Supabase `report-media` bucket (`public = true`)**: Identified in `M8_MEDIA_INVENTORY.md` (`supabase/migrations/202611300001_media_attachments.sql:24`). Left unmodified in M8 per authorization boundaries. Must be switched to `public = false` (or retired after migrating report images to private R2 objects) during a separately approved staging/production cutover gate.
- **Public R2 custom domain scoping**: When provisioning the Cloudflare R2 custom domain in the future staging gate, operators MUST ensure `m/rm/*` objects cannot be fetched via the public custom domain (either by isolating private media in a non-public bucket or blocking `/m/rm/*` at the Cloudflare WAF/edge rule).
- **Native problem-report attachments**: Not exposed on Android or Apple in M8, avoiding accidental private-evidence exposure until a separately reviewed private attachment contract is approved.
