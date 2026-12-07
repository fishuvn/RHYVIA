# RHYVIA — Disaster Recovery Runbook (Phase 4)

- **Last Updated (UTC):** `2026-12-07`
- **Status:** Isolated DR drill `PASS` (reproducible via `npm run test:dr-drill`) · Pre-migration Tier 0 encrypted snapshot `20261206T085119Z` (USB SHA-256 verified + offline key vault + isolated PG 17 restore) `PASS` · Automated recurring off-host backup schedule (`BP-1`/`BP-2`) & hosted Supabase managed backups `BLOCKED`
- **Companion Reference:** Detailed shared-Supabase backup architecture, SQL object rules, and approval checkpoints live in [`docs/ops/SHARED_SUPABASE_BACKUP_AND_RECOVERY.md`](./SHARED_SUPABASE_BACKUP_AND_RECOVERY.md). This runbook records the authoritative step-by-step recovery procedure, executed isolated drill evidence, RPO/RTO observations, and incident rollback instructions for RHYVIA's single shared Supabase project (`dfngybicrsbgbdwcefin`).

---

## 1. Current Backup Posture & Limitations (Verified Honest State)

| Control | Current State | Label | Notes |
| :--- | :--- | :---: | :--- |
| **Hosted Supabase Managed Backups (`dfngybicrsbgbdwcefin`)** | `backups: []`, `pitr_enabled: false` (single Free-tier project shared across Web, Android, and Apple) | `BLOCKED` | No managed Supabase snapshot exists on Free tier; `BP-4` deferred |
| **On-Demand Tier 0 Pre-Migration Snapshot (`20261206T085119Z`)** | Encrypted `.dump.age` + migration lineage archive verified via SHA-256 on physically separate external USB drive, offline `age` key vaulted, isolated PG 17 restore + ACL repair verified (`2026-12-06`) | `PASS` | Point-in-time pre-migration floor only; does not replace automated recurring daily dumps |
| **Automated Off-Host Tier 0 Backup Schedule** | Designed & documented (`pg_dump` -> `age` public-key encryption -> write-only private R2 bucket `rhyvia-db-backups-private`) | `BLOCKED` | Requires owner approval (`BP-1`, `BP-2`) before creating bucket or recurring schedule |
| **Isolated End-to-End Restore Drill** | Reproducible script [`scripts/test-backup-restore-drill.mjs`](../../scripts/test-backup-restore-drill.mjs) (`npm run test:dr-drill`) | `PASS` | Historical snapshot executed `2026-12-06` against ephemeral PostGIS 17.11 + PostgREST v12.2.3 |
| **Mandatory Post-Restore ACL Repair** | [`supabase/ops/post_restore_reapply_acls.sql`](../../supabase/ops/post_restore_reapply_acls.sql) | `PASS` | Atomic `BEGIN; ... COMMIT;`; repairs table revocations + all 43 RHYVIA `SECURITY DEFINER` RPCs while preserving platform `rls_auto_enable()` |
| **Cloudflare R2 Media Object Recovery** | **Not covered by Postgres dumps** | `BLOCKED` | Postgres stores metadata keys only; R2 bucket versioning/snapshot & pausing `outbox-drain` during restore are required |

---

## 2. RPO & RTO Observations

> **Do NOT conflate isolated local timings with hosted SLAs.** Hosted network latency, larger production datasets, human incident response, and Auth/R2 reconciliation remain **unmeasured** until a live backup tier is provisioned and drilled.

| Metric | Isolated Local Drill (Measured `2026-12-06`) | Hosted Production Target (Unmeasured) |
| :--- | :--- | :--- |
| **RPO (Data-Loss Window)** | `0` rows lost against synthetic snapshot | **Current:** Unbounded for writes since the `20261206T085119Z` manual snapshot (`backups: []`, no automated schedule yet). **Tier 0 recurring target:** Up to 24h (daily dump) + near-zero for planned migrations (fresh pre-migration dump). **Tier 1 (Supabase Pro):** Up to 24h (7-day rolling). **Tier 2 (Pro + PITR):** Continuous WAL. |
| **Dump + Encrypt Time** | `346 ms` (`pg_dump`: `334 ms`, `age` encrypt: `12 ms` on `330,658 B` custom dump) | Live `20261206T085119Z` dump + manifest measured `31,744 ms` (`614,610 B` plaintext -> `616,413 B` `age`); scales with DB size & WAN throughput to `ap-northeast-1` |
| **Decrypt + SHA-256 Verify** | `6 ms` (1-byte tamper negative test verified fail-closed) | Live `20261206T085119Z` decrypt measured `11 ms` (seconds for < 500 MB) |
| **Restore + ACL Repair + API Connectivity** | **`2,202 ms`** (`pg_restore`: `1,242 ms`, `post_restore_reapply_acls.sql`: `99 ms`, PostgREST boot + 7 HTTP checks: `855 ms`) | Hosted target restore unmeasured (`NOT TESTED`); requires coordinated maintenance window affecting both `https://rhyvia-staging.vercel.app` and `https://rhyvia.fishu.io.vn` while they share `dfngybicrsbgbdwcefin` |

---

## 3. Executed Isolated Restore Drill Evidence (`2026-12-06`)

Command executed:
```bash
PG_TEST_IMAGE=postgis/postgis:17-3.5-alpine npm run test:dr-drill
```

Verified outputs:
- **PostgreSQL Engine:** `PostgreSQL 17.11 on x86_64-pc-linux-musl, compiled by gcc (Alpine 15.2.0) 15.2.0, 64-bit`
- **Migrations Applied Before Backup:** `14/14` (`202611290001`–`202612050001`) + `supabase/seed.sql` + representative synthetic domain data (`auth.users`, `profiles`, `venues`, `venue_cabinets`, `media_objects`, `problem_reports`, `venue_revisions`, `forum_threads`)
- **Archive Integrity:** `330,658` bytes custom dump -> `332,397` bytes `age` v1.4.0 ciphertext · SHA-256 `c1804e739a3254b110669fd86f9262ea7119acdf307db88a4a9e15c93e1f1719` · 1-byte ciphertext tamper check rejected non-zero (`tamperRejectionVerified: true`)
- **Restored Target Integrity:**
  - `24/24` `public.*` tables with `rowsecurity = true`
  - `0` unvalidated constraints · `0` invalid/unready indexes
  - `10/10` domain tables matched source row counts and deterministic MD5 checksums identically
  - `43/43` RHYVIA `SECURITY DEFINER` RPCs pinned to `public, extensions, pg_temp` with `PUBLIC` revoked; Supabase platform `rls_auto_enable()` preserved untouched
- **Application Connectivity Against Restored DB (`postgrest/postgrest:v12.2.3` -> `restore_db`):**
  - `GET /app_config?id=eq.1` -> `200` (`video_reports_enabled: false`)
  - `GET /venues?slug=eq.drill-arcade` -> `200` (`Drill Arcade Akiba`)
  - `GET /media_objects` -> `401/403` for `anon`, `[]` for `userB`, `1` row for owner `userA` and active `mod`
  - `POST /rpc/get_public_profiles` -> `200` with strictly 4 columns (`avatar_url`, `display_name`, `id`, `username`)

---

## 4. Operator Recovery Procedure (Step-by-Step)

### Prerequisites
- Owner-held offline `age` decryption private key (`OFFLINE_AGE_PRIVATE_KEY`)
- Verified `.dump.age` archive + `.sha256` manifest downloaded into an ephemeral `chmod 700` scratch directory
- `pg_restore` 17.x (`postgis/postgis:17-3.5-alpine` or matching host binary) and `psql`
- Repo checkout containing [`supabase/ops/post_restore_reapply_acls.sql`](../../supabase/ops/post_restore_reapply_acls.sql)

### Phase A — Freeze & Contain (Mandatory Before Any Hosted Restore)
1. Enable maintenance mode (`app_config.maintenance_active = true`) so non-admin traffic receives `503` while `/api/v1/health`, `/api/v1/meta`, `/auth/login`, `/profile`, `/privacy`, `/terms`, and `/account/delete` remain available.
2. **Pause `outbox-drain` scheduler immediately** so queued `media_deletion_outbox` jobs cannot delete live Cloudflare R2 objects still referenced by the snapshot being restored.
3. Confirm `dispatch-push` stays `PUSH_DRY_RUN=true`.

### Phase B — Decrypt & Verify Integrity (Fail-Closed)
```bash
set -euo pipefail
export BACKUP_ID="YYYYMMDDTHHMMSSZ"
export REPO_ROOT="/srv/antigravity/maimap"
age -d -i "$OFFLINE_AGE_PRIVATE_KEY" -o "rhyvia_${BACKUP_ID}.dump" "rhyvia_${BACKUP_ID}.dump.age"
sha256sum -c "rhyvia_${BACKUP_ID}.sha256"
```
**Abort immediately** if `age -d` or `sha256sum -c` exits non-zero; select the previous checksum-verified archive.

### Phase C — Dry-Run in Isolated Container First
Always validate the archive in a local disposable `postgis/postgis:17-3.5-alpine` container BEFORE touching any hosted database (matching `scripts/test-backup-restore-drill.mjs`).

> **Supabase PG 17.12 `pg_attver` Restore Compatibility Note (Observed `2026-12-06` Live Drill):**
> Hosted Supabase PostgreSQL `17.12` (`dfngybicrsbgbdwcefin`) emits Supabase-internal `ALTER TABLE ONLY ... ALTER COLUMN ... SET (pg_attver=<id>);` statements into `pg_dump` archives. Vanilla PostgreSQL 17 containers (`postgis/postgis:17-3.5-alpine`) reject those statements with `ERROR: unrecognized parameter "pg_attver"`. Always keep the original encrypted `.dump.age` unmodified (for Supabase restore targets). For **local vanilla PG 17 verification drills only**, render SQL via `pg_restore --no-owner -L "rhyvia_${BACKUP_ID}.restore.list" "rhyvia_${BACKUP_ID}.dump"`, strip only exact `^ALTER TABLE ONLY .+ ALTER COLUMN .+ SET \(pg_attver=[0-9]+\);$` lines, and pipe into `psql -v ON_ERROR_STOP=1 "$TARGET_DB_URL"` before running `post_restore_reapply_acls.sql`.

### Phase D — Restore & Mandatory Atomic ACL Repair
```bash
set -euo pipefail
pg_restore --list "rhyvia_${BACKUP_ID}.dump" \
  | grep -vE '^[0-9]+; [0-9]+ [0-9]+ SCHEMA - public ' \
  > "rhyvia_${BACKUP_ID}.restore.list"

pg_restore \
  --no-owner \
  --exit-on-error \
  -L "rhyvia_${BACKUP_ID}.restore.list" \
  --dbname="$TARGET_DB_URL" \
  "rhyvia_${BACKUP_ID}.dump"

psql -v ON_ERROR_STOP=1 "$TARGET_DB_URL" \
  -f "$REPO_ROOT/supabase/ops/post_restore_reapply_acls.sql"
```
> **Never skip `post_restore_reapply_acls.sql`.** Standard `pg_dump` omits `REVOKE ... FROM anon/authenticated` against Supabase's `ALTER DEFAULT PRIVILEGES`.

### Phase E — Post-Restore Verification & Reopen
1. Verify `24/24` RLS tables, `0` unvalidated constraints, `0` invalid indexes, `43/43` definer ACLs, and `has_table_privilege('anon', 'public.media_objects', 'SELECT') = false`.
2. Reconcile `public.media_objects` against live Cloudflare R2 object keys BEFORE re-enabling `outbox-drain`.
3. Verify `GET /api/v1/health?strict=1` returns `HTTP 200` (`status: "healthy"`) and `GET /api/v1/meta` returns expected flags.
4. Disable maintenance mode (`app_config.maintenance_active = false`), securely delete plaintext dump files from scratch directory, and re-enable scheduled workers.

---

## 5. Incident Response & Rollback Matrix

| Incident | Detection Signal | Immediate Action | Rollback / Recovery Path |
| :--- | :--- | :--- | :--- |
| **Bad Migration (`20261203`–`20261205`)** | `GET /api/v1/health` -> `503` (`health_check_database_failed`), API `500` spike | Enable maintenance mode; pause `outbox-drain` | Run **only** paired non-destructive down-migrations in reverse order (`20261205` -> `20261204_auth` -> `20261204_outbox` -> `20261204_shield` -> `20261203`); **never** run `supabase/rollback.sql` or `supabase db reset` on shared/prod DB |
| **Bad Web Deployment** | `GET /api/v1/health` -> `503` or `5xx` surge with `X-Request-Id` correlation | Inspect Vercel logs by `requestId` (`event`, `errorCode`) | Instant rollback to prior known-good deployment in Vercel Dashboard |
| **R2 Token / Outbox Backlog** | `media_outbox_drain_error` logs; `media_deletion_outbox` pending > 30m or `dead_letter >= 1` | Pause scheduler; rotate scoped R2 token | Update server-only R2 keys in Vercel; reset `dead_letter` rows (`status='pending', attempts=0`) and verify drain |
| **Database Corruption / Accidental Delete** | Missing rows or constraint/application errors | Freeze writes (`maintenance_active=true`); pause `outbox-drain` | Execute Phases B–E above from latest verified `.dump.age` snapshot |
| **Security / Abuse Spike** | Spike in `429`, `403`, or Turnstile/auth failures | Ban offending accounts via `set_user_ban()`; confirm `RHYVIA_TURNSTILE_ENFORCE=true` | Audit logs by `requestId`; escalate per [`SECURITY.md`](../../SECURITY.md) |
