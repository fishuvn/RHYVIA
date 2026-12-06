# RHYVIA — Shared Supabase Backup & Recovery Runbook (Gate E2.3 / R-02 + Gate E2.4.3 / M-1)

> **Scope:** Operational design and recovery runbook for RHYVIA's owner-approved shared-Supabase architecture (`dfngybicrsbgbdwcefin`, `ap-northeast-1`, PostgreSQL `17.x`) serving both `https://rhyvia-staging.vercel.app` and `https://rhyvia.app`.  
> **Non-Mutation Notice:** This document is a preparation and recovery runbook validated against **disposable local PostgreSQL 17 / PostGIS 3.5 containers only**. No paid tier upgrade, PITR activation, live database dump, live restore, or real user data export has been executed against `dfngybicrsbgbdwcefin`.

---

## 1. Current Verified Backup Posture (`dfngybicrsbgbdwcefin`)

- **Supabase Managed Physical Backups:** `backups: []` (none on Free tier).
- **Point-in-Time Recovery (PITR):** `pitr_enabled: false`.
- **Single-Database Blast Radius:** Because staging and production share `dfngybicrsbgbdwcefin`, any accidental `DELETE`, bad migration, or destructive script affects production immediately.
- **Hard Operational Prohibition:** `supabase/rollback.sql`, `supabase/rollbacks/20261201_mobile_readiness_down.sql`, `supabase/rollbacks/20261202_m3_venue_discovery_down.sql`, `supabase/rollbacks/20261202_m8_media_infrastructure_down.sql`, and `supabase db reset` are **permanently banned** on `dfngybicrsbgbdwcefin`.

---

## 2. Backup Options Comparison (Cost-Conscious)

> **RPO / RTO Honesty Notice:** No hosted end-to-end RPO or RTO guarantee has been measured on `dfngybicrsbgbdwcefin` yet. The only empirically measured timings to date are **disposable local PG 17.11 drill timings** on representative synthetic seed data (`321 KB` custom dump: `pg_dump` `309 ms`, `pg_restore` `1,301 ms`, `post_restore_reapply_acls.sql` `217 ms`). Hosted network transfer, decryption, operator coordination, Auth/Storage reconciliation, and larger data volumes are **unmeasured** until a real hosted drill is authorized.

| Option | Monthly Cost | Data-Loss Window (Design Target — Unmeasured on Hosted DB) | Recovery Duration (Unmeasured on Hosted DB) | What It Covers | Limitations | Recommended Phase |
|---|---|---|---|---|---|---|
| **Tier 0 — Encrypted Scheduled Off-Host Logical `pg_dump` (GitHub Actions -> Private R2 Backup Bucket)** | **$0/mo** (fits within GitHub Actions + R2 free tiers at early DB sizes < 500 MB) | Up to 1 snapshot interval (daily scheduled dump) + mandatory pre-migration on-demand snapshot right before any DDL window | Manual operator recovery (download, decrypt, checksum verify, restore, ACL repair, smoke verify — **no hosted RTO SLA claimed**) | `public` schema + data, `auth` schema (`auth.users`, `auth.identities`), `storage` metadata (`storage.buckets`, `storage.objects`) | No sub-day PITR; does **not** back up R2 object bytes, legacy Supabase Storage object bytes, Auth dashboard config, Edge Function secrets, Vercel env vars, or Cloudflare DNS/WAF | **Immediate pre-launch & early launch floor (owner approval required to activate)** |
| **Tier 1 — Supabase Pro Daily Physical Backups (Single Shared Project)** | **$25/mo** (no second Supabase project needed) | Up to 24h (7-day rolling retention, provider-managed) | Managed dashboard physical restore (**unmeasured on RHYVIA**) | Entire Postgres cluster physical state | Still does **not** back up Cloudflare R2 objects, Vercel env vars, or Cloudflare DNS/WAF; still daily RPO without PITR add-on | **Recommended once real community data accumulates** |
| **Tier 2 — Supabase Pro + PITR Add-On** | $25/mo + $100+/mo PITR | Continuous WAL archiving (provider-defined granularity) | Managed point-in-time restore (**unmeasured on RHYVIA**) | Point-in-time Postgres recovery | Higher recurring cost; defer until growth justifies spend | **Post-traction scale-up** |

---

## 3. Cost-Conscious Encrypted Backup Design (Tier 0)

> **Do NOT activate until the owner approves the dedicated private backup bucket, encryption public key, and GitHub Actions workflow in a separate approval gate.**

### 3.1 Encryption, Key Custody & Off-Host Retention
- Use **asymmetric encryption (`age` public-key encryption)** so the automated backup runner holds **only the `age` public key (`RHYVIA_BACKUP_AGE_RECIPIENT`)** and can encrypt backups without ever possessing the decryption private key.
- Store the `age` private decryption key **offline** in the owner's password manager / hardware-backed vault (never in GitHub Secrets, Vercel, Supabase, or the backup R2 bucket).
- Use a dedicated **read-only PostgreSQL backup role** (or read-only session transaction) and keep connection strings strictly masked in CI secrets; never print connection strings, dumps, or row contents to workflow logs.
- Store encrypted `.dump.age` + `.sha256` files off-host in a dedicated private R2 bucket (e.g. `rhyvia-db-backups-private`, **distinct** from `rhyvia`, `rhyvia-media-private`, and staging buckets) using a **write-only (`PutObject`) API token** for the backup runner so a compromised runner cannot delete or overwrite historical backups.
- Enforce retention lifecycle rules: **30 days** for daily snapshots, **90 days** for weekly snapshots, and **manual preservation** of pre-migration snapshots until post-migration stability is confirmed.

### 3.2 Exact Logical Backup Commands
Run all commands below from an ephemeral `chmod 700` scratch working directory (`cd "$BACKUP_SCRATCH_DIR"`) with `set -euo pipefail` so `sha256sum` records the bare filename `rhyvia_${TIMESTAMP_UTC}.dump` (with no leading directory prefix) and any failure stops before deleting plaintext files:

1. **Set UTC Timestamp & Dump Schema + Data (Custom Format, Compressed, PG 17 `pg_dump`):**
   ```bash
   set -euo pipefail
   export TIMESTAMP_UTC="$(date -u +%Y%m%dT%H%M%SZ)"
   pg_dump \
     --format=custom \
     --compress=6 \
     --no-owner \
     --schema=public \
     --schema=auth \
     --schema=storage \
     --file="rhyvia_${TIMESTAMP_UTC}.dump" \
     "$SUPABASE_BACKUP_DB_URL"
   ```
   > **Critical PostgreSQL `ALTER DEFAULT PRIVILEGES` Hazard (Gate E2.3.5 / NEW-H2):**  
   > Do **NOT** pass `--no-acl` — **AND** do **NOT** assume omitting `--no-acl` alone preserves least-privilege `REVOKE` rules on a hosted Supabase target! PostgreSQL `pg_dump` computes ACL deltas against PostgreSQL's built-in defaults (`acldefault()`), **not** Supabase's `ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES / EXECUTE ON FUNCTIONS TO anon, authenticated, service_role`. Consequently, `pg_dump` emits **zero** `REVOKE ... FROM anon` / `REVOKE ... FROM authenticated` statements. After **every** logical `pg_restore`, you **MUST** immediately execute [`supabase/ops/post_restore_reapply_acls.sql`](../../supabase/ops/post_restore_reapply_acls.sql) and verify effective privileges before opening traffic.
2. **Migration Lineage Snapshot (Separate Metadata File):**
   ```bash
   pg_dump \
     --format=custom \
     --compress=6 \
     --no-owner \
     --table=supabase_migrations.schema_migrations \
     --file="rhyvia_${TIMESTAMP_UTC}_migrations.dump" \
     "$SUPABASE_BACKUP_DB_URL"
   ```
3. **Archive Readability, Checksum & Encryption:**
   ```bash
   pg_restore --list "rhyvia_${TIMESTAMP_UTC}.dump" > "rhyvia_${TIMESTAMP_UTC}.toc"
   sha256sum "rhyvia_${TIMESTAMP_UTC}.dump" > "rhyvia_${TIMESTAMP_UTC}.sha256"
   age -r "$RHYVIA_BACKUP_AGE_RECIPIENT" -o "rhyvia_${TIMESTAMP_UTC}.dump.age" "rhyvia_${TIMESTAMP_UTC}.dump"
   sha256sum "rhyvia_${TIMESTAMP_UTC}_migrations.dump" > "rhyvia_${TIMESTAMP_UTC}_migrations.sha256"
   age -r "$RHYVIA_BACKUP_AGE_RECIPIENT" -o "rhyvia_${TIMESTAMP_UTC}_migrations.dump.age" "rhyvia_${TIMESTAMP_UTC}_migrations.dump"
   rm -f "rhyvia_${TIMESTAMP_UTC}.dump" "rhyvia_${TIMESTAMP_UTC}_migrations.dump"
   ```

---

## 4. Supabase-Managed Objects & Shared-Supabase Recovery Limitations

### 4.1 Supabase-Managed Internal Objects That Cannot or Should Not Be Restored Blindly

| Object / Schema | Dump Behavior | Restore Rule | Rationale |
|---|---|---|---|
| `SCHEMA - public` TOC entry | Included by `--schema=public` | **MUST filter out** from `pg_restore -L` list | Hosted and prepared targets already have `public` + Supabase `ALTER DEFAULT PRIVILEGES`; attempting `CREATE SCHEMA public` aborts `--exit-on-error`. |
| `public.rls_auto_enable()` + event trigger `ensure_rls` | `rls_auto_enable()` lives in `public` (`RETURNS event_trigger`, `SECURITY DEFINER`, `search_path=pg_catalog`); event triggers are cluster-level | **Preserve untouched** (`post_restore_reapply_acls.sql` skips only this exact signature); do **not** drop or revoke platform privileges | Supabase platform DDL hook; PostgreSQL forbids direct invocation of `RETURNS event_trigger` functions by any client role. |
| `extensions` schema (`postgis`, `pg_trgm`, `pgcrypto`, `uuid-ossp`, `pg_stat_statements`) | Excluded from `--schema=public/auth/storage` dump | **Pre-install in `extensions` schema** BEFORE `pg_restore` | Restoring PostGIS/pg_trgm types (`extensions.geography`) fails closed if extensions are absent or installed into `public` instead of `extensions`. |
| `auth` & `storage` internal platform schemas / GoTrue & Storage migrations | Metadata tables captured by `--schema=auth --schema=storage` | On a **disposable PG target**, restore cleanly into fresh DB; on a **live hosted Supabase project**, **never** overwrite platform-managed `auth.*` / `storage.*` DDL — extract data-only (`--data-only`) or targeted table recovery against matching GoTrue/Storage schema versions | Hosted Supabase owns `auth` and `storage` migrations, internal triggers, and `supabase_auth_admin` / `supabase_storage_admin` objects. |
| `supabase_migrations`, `vault`, `pgsodium`, `realtime`, `graphql`, `graphql_public`, `pg_catalog`, `information_schema` | Excluded from primary dump (`supabase_migrations` dumped separately for lineage audit only) | **Do not restore** platform schemas | Managed exclusively by Supabase infrastructure. |
| Cluster roles (`anon`, `authenticated`, `service_role`, `authenticator`, `supabase_admin`, `supabase_auth_admin`, `supabase_storage_admin`, `dashboard_user`) | Excluded by `pg_dump` (single-DB dump) and `--no-owner` | **Pre-create on disposable targets** BEFORE `pg_restore` (already exist on hosted Supabase) | `GRANT`/`CREATE POLICY` statements reference `anon`, `authenticated`, `service_role`; missing roles abort `--exit-on-error`. |

### 4.2 What a Database-Only Backup Does NOT Protect

| Asset | Protected by `pg_dump`? | Required Protection / Recovery Strategy |
|---|---|---|
| **Public domain tables (all 24 `public.*` tables)** | **Yes** (`--schema=public`) | Encrypted daily + mandatory pre-migration logical dumps |
| **Supabase Auth users (`auth.users`, `auth.identities`)** | **Only if `--schema=auth` is included** | Included in encrypted dumps; hosted recovery requires data-only/conflict-safe reconciliation against Supabase GoTrue migrations and `on_auth_user_created` |
| **Cloudflare R2 Media Objects (`rhyvia`, `rhyvia-media-private`, staging buckets)** | **No** (DB stores metadata keys only) | Enable R2 object versioning or periodic off-bucket snapshot; **never** rely on `media_objects` rows to recreate lost image bytes |
| **Legacy Supabase Storage Objects (`venue-media`, `report-media`)** | **No** (`storage.objects` holds metadata only) | Currently `0` objects verified on `dfngybicrsbgbdwcefin`; if ever populated, mirror bytes separately |
| **Supabase Project Configuration** (`site_url`, `uri_allow_list`, SMTP, OAuth secrets, PostgREST `max_rows`, Edge Function secrets) | **No** | Version non-secret config in `supabase/config.toml` / docs; store secret values in owner's offline vault |
| **Vercel Project Env Vars & Domain Config** (`rhyvia`, `rhyvia-staging`) | **No** | Maintain encrypted env var inventory in owner's offline vault |
| **Cloudflare DNS, WAF Rules & Turnstile Widgets** | **No** | Export DNS zone file + document WAF/Turnstile rules in owner's ops vault |

---

## 5. Exact Restore Procedure (Disposable Verification & Recovery)

Verify every backup artifact against a **local disposable PostgreSQL 17 / PostGIS 3.5 container** — **never** run drills against `dfngybicrsbgbdwcefin`:

### 5.1 Preparation: Decryption, Checksum Verification, Internal Roles & Extensions

1. **BEFORE touching Postgres**, download `"rhyvia_${BACKUP_ID}.dump.age"` and `"rhyvia_${BACKUP_ID}.sha256"` into an ephemeral `chmod 700` scratch directory, decrypt, and **verify the SHA-256 checksum** (abort immediately on any mismatch). The decrypted filename MUST match the bare filename recorded in the checksum manifest. Set `BACKUP_ID` to the exact `TIMESTAMP_UTC` (`YYYYMMDDTHHMMSSZ`) used when creating the archive, and run both commands from the same scratch directory with `set -euo pipefail`:
   ```bash
   set -euo pipefail
   export BACKUP_ID="YYYYMMDDTHHMMSSZ"
   export REPO_ROOT="/path/to/RHYVIA"
   age -d -i "$OFFLINE_AGE_PRIVATE_KEY" \
     -o "rhyvia_${BACKUP_ID}.dump" \
     "rhyvia_${BACKUP_ID}.dump.age"
   sha256sum -c "rhyvia_${BACKUP_ID}.sha256"
   ```
   The manifest generated in §3.2 records `rhyvia_${TIMESTAMP_UTC}.dump`; use that same timestamp as `BACKUP_ID`. Do not rename the decrypted dump between decryption and checksum verification. Stop immediately if `sha256sum -c` exits non-zero; do not prepare or restore the database.
2. Only **after** `sha256sum -c` exits `0`, start an ephemeral PG 17 container (`postgis/postgis:17-3.5-alpine`) and create a **clean target database** (never use the default `postgres` database of the PostGIS image, which pre-installs `postgis` into `public` instead of `extensions`):
   ```sql
   CREATE DATABASE restore_verify;
   ```
3. Prepare internal Supabase roles (on a disposable target):
   ```sql
   DO $$
   BEGIN
     IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
     IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
     IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
     IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticator') THEN CREATE ROLE authenticator NOINHERIT LOGIN; END IF;
     GRANT anon, authenticated, service_role TO authenticator;
     IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'supabase_admin') THEN CREATE ROLE supabase_admin NOLOGIN SUPERUSER; END IF;
     IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'supabase_auth_admin') THEN CREATE ROLE supabase_auth_admin NOLOGIN; END IF;
     IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'supabase_storage_admin') THEN CREATE ROLE supabase_storage_admin NOLOGIN; END IF;
     IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'dashboard_user') THEN CREATE ROLE dashboard_user NOLOGIN; END IF;
   END $$;
   ```
4. Prepare `extensions` schema and Supabase default privileges in `restore_verify`:
   ```sql
   CREATE SCHEMA IF NOT EXISTS extensions;
   CREATE EXTENSION IF NOT EXISTS postgis SCHEMA extensions;
   CREATE EXTENSION IF NOT EXISTS pg_trgm SCHEMA extensions;
   CREATE EXTENSION IF NOT EXISTS pgcrypto SCHEMA extensions;
   GRANT USAGE ON SCHEMA public, extensions TO anon, authenticated, service_role;
   ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
     GRANT ALL ON TABLES TO postgres, anon, authenticated, service_role;
   ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
     GRANT ALL ON SEQUENCES TO postgres, anon, authenticated, service_role;
   ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
     GRANT EXECUTE ON FUNCTIONS TO postgres, anon, authenticated, service_role;
   ```

### 5.2 Exact Restore & Mandatory ACL Repair Invocation

From the same `chmod 700` scratch directory (keeping `BACKUP_ID` and `REPO_ROOT` set from §5.1), filter `SCHEMA - public` from the TOC list (and `SCHEMA - (auth|storage)` if targeting an existing hosted Supabase instance where those schemas already exist), restore with `--exit-on-error`, and **immediately** run `post_restore_reapply_acls.sql`:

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

psql -v ON_ERROR_STOP=1 "$TARGET_DB_URL" -f "$REPO_ROOT/supabase/ops/post_restore_reapply_acls.sql"
```

### 5.3 Mandatory Post-Restore Verification (Fail-Closed)

Never declare a restored database healthy until **every** check below passes:

1. **Schema & RLS Integrity:** All `24/24` `public.*` tables exist with `rowsecurity = true`; `0` unvalidated constraints (`pg_constraint.convalidated = false`); `0` invalid/unready indexes (`pg_index.indisvalid = false OR NOT indisready`); expected trigger and policy counts match source manifest.
2. **Row Counts & Deterministic Data Checksums:** Row counts and deterministic table MD5 checksums (`md5(string_agg(row_to_json(t)::text, E'\n' ORDER BY row_to_json(t)::text))`) match the dump-time manifest across all domain tables.
3. **Effective Table Privileges (never check `PUBLIC` alone):**
   - `has_table_privilege('anon', 'public.problem_reports', 'SELECT') = false`
   - `has_table_privilege('anon', 'public.venue_revisions', 'SELECT') = false`
   - `has_table_privilege('anon', 'public.media_objects', 'SELECT') = false`
   - `INSERT`, `UPDATE`, and `DELETE` on `public.venue_revisions` return `false` for both `anon` and `authenticated` (`M0-SEC-L1`).
4. **Effective Function ACLs & `search_path`:**
   - All `43/43` RHYVIA-owned `SECURITY DEFINER` RPCs retain pinned `search_path = public, extensions, pg_temp`, `has_function_privilege('public', p.oid, 'EXECUTE') = false`, `service_role` `EXECUTE = true`, `anon`/`authenticated` `EXECUTE = false` on all 18 service-only RPCs, and `anon` `EXECUTE = false` on all 18 auth/mod-only RPCs.
   - Supabase's platform-managed event-trigger function `public.rls_auto_enable()` (`RETURNS event_trigger`, `SET search_path = pg_catalog`) remains untouched (`M0-DR-B1`), and `0` unclassified `SECURITY DEFINER` functions exist.
5. **PostgREST Role Matrix:** Verify `anon`, `user_a`, `user_b`, `moderator`, `admin`, `banned_user`, and `banned_mod` privacy/authorization boundaries before reopening traffic.
6. **Cleanup:** Securely delete decrypted `"rhyvia_${BACKUP_ID}.dump"` / `"rhyvia_${BACKUP_ID}.restore.list"` scratch files and destroy any ephemeral containers (`docker rm -f`).

---

## 6. Failure Handling, Downtime, Data-Loss Window & Operator Permissions

### 6.1 Fail-Closed Failure Handling Matrix

| Failure Mode | Expected Signal | Mandatory Operator Action |
|---|---|---|
| **Corrupted backup / checksum mismatch** | `sha256sum -c` non-zero OR `pg_restore --exit-on-error` non-zero (e.g., invalid UTF-8 / truncated archive) | **ABORT immediately.** Never ignore checksum failures or drop `--exit-on-error`. Select the next most recent checksum-verified snapshot and re-verify in disposable PG 17. |
| **Interrupted restore** | `pg_restore` exits non-zero / incomplete table or row counts | **NEVER serve a partially restored database.** Drop and recreate a clean target database (disposable) or keep traffic frozen and retry from a clean target state. |
| **Missing extension prerequisite** | `pg_restore` exits non-zero (`schema "extensions" does not exist` / `type "extensions.geography" does not exist`) | Drop failed target, run §5.1 step 4 (`CREATE SCHEMA extensions; CREATE EXTENSION postgis/pg_trgm/pgcrypto SCHEMA extensions`), then re-run §5.2 cleanly. |
| **Missing internal role prerequisite** | `pg_restore` exits non-zero (`role "anon"/"authenticated" does not exist`) | Run §5.1 step 3 role creation SQL on disposable target, recreate clean DB, and re-run §5.2. |
| **ACL repair failure / unclassified `SECURITY DEFINER`** | `post_restore_reapply_acls.sql` aborts (`UNCLASSIFIED_SECURITY_DEFINER` or `POST_RESTORE_ACL_VERIFY_FAILED`, `SQLSTATE 55000`) and **rolls back atomically** | **DO NOT open traffic.** Inspect the offending function in `pg_proc`. If legitimate new RHYVIA RPC, classify it in `post_restore_reapply_acls.sql` via reviewed PR; if unauthorized/tampered object, halt and escalate as a security incident. |
| **Post-restore verification drift** | Row count/MD5 mismatch, `rowsecurity = false`, or unexpected grant | **Mark restored DB UNHEALTHY**, keep traffic paused, investigate root cause in disposable PG 17, and re-restore cleanly before re-verifying. |

### 6.2 Expected Downtime & Data-Loss Window (Shared Staging + Production)

- **Expected Downtime During a Live Hosted Recovery:** Because `rhyvia-staging.vercel.app` and `rhyvia.app` share `dfngybicrsbgbdwcefin`, any live database restore requires a **coordinated maintenance window affecting BOTH staging and production simultaneously** (write freeze + outbox-drain pause + restore + mandatory `post_restore_reapply_acls.sql` + verification + R2/Auth reconciliation). Actual hosted downtime duration is **unmeasured** (depends on DB size, network bandwidth to `ap-northeast-1`, and reconciliation scope); no SLA guarantee is claimed.
- **Expected Data-Loss Window:** Under Tier 0 (daily scheduled backups, `pitr_enabled: false`), any unrecoverable incident loses **all commits written since the last verified encrypted snapshot** (up to 24 hours for routine incidents; near-zero for planned DDL windows when a fresh pre-migration backup is taken immediately after pausing writes). Any R2 object uploaded or deleted after the snapshot is **not** automatically rolled back by Postgres restore and must be reconciled against `public.media_objects` before re-enabling `outbox-drain`.

### 6.3 Required Operator Permissions

| System | Required Permission | Purpose |
|---|---|---|
| **Supabase (`dfngybicrsbgbdwcefin`)** | Owner / Admin DB connection (`postgres`) for restore & ACL repair; read-only backup role for routine dumps | Running `pg_dump`, `pg_restore`, `post_restore_reapply_acls.sql`, and read-only catalog verification |
| **Cloudflare R2 (`rhyvia-db-backups-private`)** | Write-only (`PutObject`) token for automated CI backup job; separate Owner read-only (`GetObject`) token for human restore operator | Preventing backup runner from deleting/tampering with historical archives |
| **Offline `age` Key Custody** | Physical/vault access to offline `age` decryption private key (Owner only) | Decrypting `.dump.age` locally during a drill or recovery |
| **Vercel (`rhyvia` & `rhyvia-staging`)** | Project Admin | Enabling maintenance freeze, pausing `outbox-drain` workers/cron, rolling back web deployments if needed |
| **GitHub (`fishuvn/RHYVIA`)** | Maintainer / Owner | Reviewing and approving runbook/ACL script PRs and owner checkpoints |

---

## 7. Incident Recovery Runbook

### Scenario A — Bad Migration (Gate E1, E2.1, E2.3, E-Auth, or A3)
1. **Pause writes / freeze workers** (pause `outbox-drain`, keep `PUSH_DRY_RUN=true`).
2. **Apply ONLY the paired non-destructive down-migrations in strict reverse order:**
   1. `supabase/rollbacks/20261205_gate_e_a3_public_privacy_hardening_down.sql`
   2. `supabase/rollbacks/20261204_gate_e_media_deletion_auth_hardening_down.sql`
   3. `supabase/rollbacks/20261204_gate_e2_3_outbox_bucket_scoping_down.sql` (drops 4-arg scoped RPC, installs fail-closed 2-arg stub raising `OUTBOX_UNSCOPED_CLAIM_DISABLED`, preserves repaired `complete_media_deletion_job` and all rows)
   4. `supabase/rollbacks/20261204_gate_e2_shield_privacy_rls_down.sql`
   5. `supabase/rollbacks/20261203_gate_e1_security_hardening_down.sql` *(only if rolling back all five; requires 2-arg `claim_media_deletion_jobs` from step 3)*
3. Roll back the Vercel deployment to the prior known-good commit and reconcile `supabase_migrations.schema_migrations`.
4. **Never** run `supabase/rollback.sql` or `supabase db reset`.

### Scenario B — Accidental Data Deletion / Corruption on Shared DB
1. **Freeze mutating workers immediately:** pause `outbox-drain` cron so `media_deletion_outbox` cannot purge R2 objects referenced by rows being restored; keep `PUSH_DRY_RUN=true` on `dispatch-push`.
2. **Inspect damage read-only** (`--read-only` SQL counts) and select the latest verified encrypted `.dump.age` snapshot prior to corruption.
3. **Dry-run restore locally first** in disposable PG 17 (`postgis/postgis:17-3.5-alpine`) per §5 to verify checksum, data integrity, and extract affected tables or validate full recovery SQL.
4. **Execute targeted table/row recovery** (preferred when only a subset of rows/tables was impacted) OR full restore during a maintenance window with explicit owner sign-off, followed **immediately** by `psql -v ON_ERROR_STOP=1 "$DB_URL" -f supabase/ops/post_restore_reapply_acls.sql` before restoring traffic.
5. **Post-recovery reconciliation:** reconcile `media_objects` against live R2 keys before re-enabling `outbox-drain`; verify `auth.users` <-> `public.profiles` 1:1 integrity; run §5.3 post-restore verification checks.

---

## 8. Owner Approval Checkpoints

| Checkpoint | Action | Production-Impacting? | Status |
|---|---|---|---|
| **BP-1** | Approve creating private backup R2 bucket (`rhyvia-db-backups-private`) + write-only R2 token + offline `age` keypair | No (isolated backup storage) | **Pending owner approval** |
| **BP-2** | Approve adding automated daily encrypted `pg_dump` GitHub Actions workflow targeting `dfngybicrsbgbdwcefin` (read-only) | `[PRODUCTION-IMPACTING]` (read load on shared DB) | **Pending owner approval** |
| **BP-3** | Mandatory pre-migration on-demand logical backup + disposable PG 17 restore verification before applying `202612030001`, `202612040001`, `202612040002`, `202612040003`, `202612050001` | `[PRODUCTION-IMPACTING]` (gate before shared DB migration) | **Pending owner approval** |
| **BP-4** | Optional future upgrade of `dfngybicrsbgbdwcefin` to Supabase Pro ($25/mo) for managed daily physical backups | `[PRODUCTION-IMPACTING]` (billing + DB plan change) | **Deferred (budget-controlled)** |
