# RHYVIA M8.7 — Media Storage & Delivery Cost Model

> **Pricing verification note**: Figures labeled **Confirmed** below were checked against Cloudflare's published documentation (`developers.cloudflare.com`) on `2026-12-02`. Account-level billing tiers, tax/regional adjustments, and actual community traffic volumes MUST be verified against the RHYVIA Cloudflare account before enabling paid overages.

---

## 1. Confirmed Provider Pricing vs. Planning Assumptions

### Cloudflare R2 Standard Storage (Confirmed Pricing)
- **Monthly Free Tier (ongoing, Standard class only)**:
  - **Storage**: `10 GB-month` / month
  - **Class A operations** (writes/mutations: `PutObject`, `CopyObject`, `ListObjects`, `CreateMultipartUpload`): `1,000,000` / month
  - **Class B operations** (reads: `GetObject`, `HeadObject`): `10,000,000` / month
  - **Egress (data transfer out)**: `$0.00` (zero egress fees)
- **Paid Overages (above free tier; rounded up to next billing unit)**:
  - **Storage**: `$0.015 / GB-month`
  - **Class A operations**: `$4.50 / 1,000,000` requests
  - **Class B operations**: `$0.36 / 1,000,000` requests
  - **Note**: `DeleteObject` is free on R2 (not billed as Class A or Class B).

### Cloudflare Images Transformations (Confirmed Pricing — Separate from R2!)
- **Free Tier**: `5,000` **unique** transformations per calendar month per account.
- **Paid Overage**: `$0.50` per `1,000` unique transformations/month (only billed on paid plans; Free plan stops with error `9422` instead of auto-charging).
- **Critical Distinction**: Cloudflare Images transformations are **NOT automatically free at scale** and are billed separately from R2 storage/operations. Because each uploaded venue photo with 3 variants (`thumb`, `card`, `detail`) can trigger up to 3 unique transformations in a month (or 0 if `CLOUDFLARE_IMAGES_ENABLED=false`), RHYVIA keeps `CLOUDFLARE_IMAGES_ENABLED=false` by default until staging traffic & cache hit rates are verified!

---

## 2. Hidden Cost Drivers & How M8 Controls Them

| Cost Driver | Risk Without Controls | M8 Architectural Control |
| :--- | :--- | :--- |
| **Unbounded Image Transformations** | Arbitrary `?w=123&h=456` query params allow cache-busting attacks that exhaust the 5,000/mo free cap in minutes. | Fixed 3-variant allowlist (`thumb` 240px, `card` 640px, `detail` 1600px); `avatar` limited to `thumb`+`card`; arbitrary parameters rejected with `400`. |
| **Duplicate Uploads & Retries** | Flaky mobile networks re-upload the same photo repeatedly, inflating Class A ops and storage. | Mandatory UUID `clientRequestId` idempotency on `/upload-authorizations` and `/complete` (`idempotentReplay: true`). |
| **Image Reprocessing** | Re-stripping or re-transforming on every request burns CPU and transformation quota. | EXIF stripping happens **once** during finalization; public keys are immutable (`Cache-Control: public, max-age=31536000, immutable`). |
| **Cache Misses** | Short TTLs or query-string signed tokens on public assets defeat CDN & device caching. | Public venue photos & avatars use stable immutable keys (1-year CDN TTL + on-device variant caching); signed URLs used ONLY for private `report_media`. |
| **Abandoned / Orphaned Uploads** | Pre-submit uploads never attached to a venue or left behind by `deleteVenuePhotoAction` grow storage indefinitely. | Fixed `deleteVenuePhotoAction` + durable `media_deletion_outbox` + 15-minute expired pending-upload sweeper. |
| **Unbounded File Sizes / Spam** | Users uploading 20 MB RAW photos or spamming uploads exhaust storage & Class A quotas. | Hard caps (`4 MB` avatar, `8 MB` venue photo, `8192px` max edge, `25 MP` max pixels) + per-user quotas (`200` active objects, `500 MB` active bytes, `20` authorizations / 10 min). |
| **Observability / Logging Overhead** | Logging full request bodies, signed URLs, or per-read image hits inflates log ingestion costs. | Structured server logs emit only error/retry events with zero payload/secret fields. |

---

## 3. Conservative Monthly Usage Scenarios (Assumptions Labeled)

> **Assumptions (Estimates — NOT Measured Production Traffic)**:
> - Average finalized compressed image size (after client downscale + EXIF strip): **`~350 KB`** per venue photo, **`~80 KB`** per avatar.
> - Each finalized upload consumes ~**3 Class A ops** (1 presigned `PUT` + 1 optional EXIF-stripped rewrite `PUT` + margin) and ~**2 Class B ops** (`HEAD` + `GET` during server validation).
> - CDN edge cache hit rate for immutable public assets (`max-age=31536000`): assumed **`85%`** (15% origin Class B reads).
> - Cloudflare Images transformations: estimated at **`2.5`** unique transforms per new public image in its upload month (assuming `CLOUDFLARE_IMAGES_ENABLED=true`; **`$0`** if kept `false`).

| Scenario | Active Users (MAU) | New Uploads / Mo | Stored Library (Cumulative) | Est. R2 Class A / Mo | Est. R2 Class B / Mo (Origin) | Est. Unique CF Transforms / Mo | Est. Monthly R2 Cost | Est. Monthly CF Images Cost |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **Small Community** | 1,000 | 500 | 3 GB (~9k images) | 1,500 | 150,000 | 1,250 | **$0.00** (within free tier) | **$0.00** (within 5k free tier) |
| **Medium Community** | 15,000 | 4,000 | 25 GB (~75k images) | 12,000 | 2,500,000 | 10,000 (if enabled) | **~$0.23** (15 GB overage × $0.015) | **$2.50** (5k overage × $0.50/1k; or **$0.00** if disabled) |
| **Larger Community** | 100,000 | 20,000 | 150 GB (~450k images) | 60,000 | 18,000,000 | 50,000 (if enabled) | **~$4.98** (140 GB storage $2.10 + 8M Class B $2.88) | **$22.50** (45k overage × $0.50/1k; or **$0.00** if pre-sized on client/R2) |

*Takeaway*: Even at 100,000 MAU with 150 GB stored, R2 Standard remains ~$5/month with **$0 egress**, whereas Cloudflare Images transformations dominate cost if enabled indiscriminately. On-device bounded resizing on Android/Apple (`<=1600px` venue photo, `<=640px` avatar) keeps direct R2 delivery viable at near-zero cost until traffic warrants edge transformations.

---

## 4. Binding Cost-Control Policy

- **Maximum upload sizes**: `4 MB` (`avatar`), `8 MB` (`venue_photo`, `report_media`).
- **Maximum dimensions & pixels**: `8192 px` per edge, `25,000,000` total pixels (25 MP).
- **Approved variants**: `thumb` (`240 px`), `card` (`640 px`), `detail` (`1600 px`); `avatar` restricted to `thumb` + `card`.
- **Per-user quotas**: `200` active objects, `500 MB` cumulative active bytes, `20` upload authorizations per `600 s` window.
- **Upload grant TTL**: `300 s` (bounded `60..900 s`).
- **Retry limits**: Provider HTTP retries capped at `2` (max `5`); deletion outbox retries capped at `8` attempts with exponential backoff before `dead_letter`.
- **Cache strategy**: `public, max-age=31536000, immutable` on public opaque keys; `private, no-store, max-age=0` on private signed URLs.
- **Orphan cleanup frequency**: Expired pending upload sweep every `15 min`; outbox drain every `5 min`.
