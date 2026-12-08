# RHYVIA M8 — Staging Media Inventory Report (Read-Only)

- **Captured at (UTC)**: `2026-12-02T08:22:48.729Z`
- **Target Supabase Project**: `dfngybicrsbgbdwcefin` (`name: rhyvia`, `region: ap-northeast-1`, `status: ACTIVE_HEALTHY`)
- **Mode**: Strictly read-only SQL queries via Supabase Management API (zero rows, objects, buckets, or policies modified).

---

## 1. Storage Bucket Inventory (`storage.buckets` + `storage.objects`)

| Bucket ID | `public` | Size Limit (bytes) | Allowed MIME Types | Object Count | Total Bytes | Min / Max Bytes |
| :--- | :---: | ---: | :--- | ---: | ---: | :--- |
| `venue-media` | `true` | `8,388,608` (8 MB) | `image/jpeg`, `image/png`, `image/webp`, `image/avif` | `0` | `0` | `0` / `0` |
| `report-media` | `true` | `26,214,400` (25 MB) | `image/jpeg`, `image/png`, `image/webp`, `image/avif`, `video/mp4`, `video/webm`, `video/quicktime` | `0` | `0` | `0` / `0` |

- **MIME-type distribution**: Empty (`0` objects across all buckets).
- **Duplicate object paths**: `0`.
- **Metadata inconsistencies** (`missing_size`, `missing_mimetype`, `missing_owner`): `0`.
- **Orphaned storage objects**: `0`.

## 2. Storage RLS Policies (`storage.objects`)

| Policy Name | Command | Roles | Expression |
| :--- | :--- | :--- | :--- |
| `rhyvia_media_public_read` | `SELECT` | `{public}` | `bucket_id = ANY (ARRAY['venue-media', 'report-media'])` |
| `rhyvia_media_auth_upload_own_folder` | `INSERT` | `{authenticated}` | `bucket_id IN ('venue-media', 'report-media') AND is_not_banned() AND (storage.foldername(name))[1] = auth.uid()::text` |
| `rhyvia_media_delete_own_or_mod` | `DELETE` | `{authenticated}` | `bucket_id IN ('venue-media', 'report-media') AND (((storage.foldername(name))[1] = auth.uid()::text AND is_not_banned()) OR is_mod_or_admin())` |

## 3. Application Table Media References & Baseline Counts

| Table / Metric | Count |
| :--- | ---: |
| `public.venue_photos` (total / Supabase Storage / external / dangling) | `0` / `0` / `0` / `0` |
| `public.problem_reports` (total / with media / Supabase Storage / dangling) | `0` / `0` / `0` / `0` |
| `public.profiles` (total / with `avatar_url` / Supabase Storage) | `1` / `0` / `0` |
| Pending `venue_change_requests` with `payload->'photos'` | `0` |
| Baseline `public.venues` | `1` |
| Baseline `public.venue_cabinets` | `3` |
| Baseline `public.songs` | `0` |
| Baseline `public.forum_threads` | `0` |

## 4. Legacy `report-media` Privacy Safety Assessment (Staging)

- **Current staging impact**: `report-media` currently holds **`0` objects** and **`0` bytes**, with **`0` referencing `problem_reports` rows**.
- **Compatibility risk on staging**: **Zero** existing staging reports or media objects depend on public `report-media` reads.
- **Note on production**: This staging inventory does **not** prove zero `report-media` usage in production; production `report-media` privacy remains untouched and requires its own read-only inventory before any future production cutover gate.
