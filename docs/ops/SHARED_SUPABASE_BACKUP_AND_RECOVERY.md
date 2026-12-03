# RHYVIA — Shared Supabase Backup & Recovery Runbook (Gate E2.3 / R-02)

> **Scope:** Operational design and recovery runbook for RHYVIA's owner-approved shared-Supabase architecture (`dfngybicrsbgbdwcefin`, `ap-northeast-1`, PostgreSQL 17.x) serving both `https://rhyvia-staging.vercel.app` and `https://rhyvia.app`.  
> **Non-Mutation Notice:** This document is a preparation and recovery runbook only. No paid tier upgrade, PITR activation, live database dump, or real user data export has been executed.

---

## 1. Current Verified Backup Posture (`dfngybicrsbgbdwcefin`)

- **Supabase Managed Physical Backups:** `backups: []` (none on Free tier).
- **Point-in-Time Recovery (PITR):** `pitr_enabled: false`.
- **Single-Database Blast Radius:** Because staging and production share `dfngybicrsbgbdwcefin`, any accidental `DELETE`, bad migration, or destructive script affects production immediately.
- **Hard Operational Prohibition:** `supabase/rollback.sql`, `supabase/rollbacks/20261201_mobile_readiness_down.sql`, `supabase/rollbacks/20261202_m3_venue_discovery_down.sql`, `supabase/rollbacks/20261202_m8_media_infrastructure_down.sql`, and `supabase db reset` are **permanently banned** on `dfngybicrsbgbdwcefin`.

---

## 2. Backup Options Comparison (Cost-Conscious)

| Option | Monthly Cost | RPO | RTO | What It Covers | Limitations | Recommended Phase |
|---|---|---|---|---|---|---|
| **Tier 0 — Encrypted Scheduled Off-Host Logical `pg_dump` (GitHub Actions -> Private R2 Backup Bucket)** | **$0/mo** (fits within GitHub Actions + R2 free tiers at early DB sizes < 500 MB) | <= 24 hours (daily) + mandatory pre-migration on-demand snapshots | ~30–120 min (manual restore + verification) | `public` schema + data, `auth` schema (`auth.users`, `auth.identities`), `storage` metadata (`storage.buckets`, `storage.objects`) | No sub-day PITR; does **not** back up R2 object bytes, legacy Supabase Storage object bytes, Auth dashboard config, Edge Function secrets, Vercel env vars, or Cloudflare DNS/WAF | **Immediate pre-launch & early launch floor (owner approval required to activate)** |
| **Tier 1 — Supabase Pro Daily Physical Backups (Single Shared Project)** | **$25/mo** (no second Supabase project needed) | <= 24 hours (7-day rolling retention) | ~15–45 min (managed dashboard restore) | Entire Postgres cluster physical state | Still does **not** back up Cloudflare R2 objects, Vercel env vars, or Cloudflare DNS/WAF; still 24h RPO without PITR add-on | **Recommended once real community data accumulates** |
| **Tier 2 — Supabase Pro + PITR Add-On** | $25/mo + $100+/mo PITR | ~2 minutes (WAL archiving) | ~15–30 min | Point-in-time Postgres recovery | Higher recurring cost; defer until growth justifies spend | **Post-traction scale-up** |

---

## 3. Cost-Conscious Encrypted Backup Design (Tier 0)

> **Do NOT activate until the owner approves the dedicated private backup bucket, encryption public key, and GitHub Actions workflow in a separate approval gate.**

### 3.1 Encryption & Key Custody
- Use **asymmetric encryption (`age` public-key encryption)** so the automated backup runner holds **only the `age` public key (`RHYVIA_BACKUP_AGE_RECIPIENT`)** and can encrypt backups without ever possessing the decryption private key.
- Store the `age` private decryption key offline in the owner's password manager / hardware-backed vault (never in GitHub Secrets, Vercel, or Supabase).
- Use a dedicated **read-only PostgreSQL backup role** (or read-only session transaction) and keep connection strings strictly masked in CI secrets; never print connection strings, dumps, or row contents to workflow logs.

### 3.2 Logical Dump Scope & Artifact Layout
1. **Schema + Data Dump (Custom Format, Compressed):**
   ```bash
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
   > *(Exclude `supabase_migrations` only if restoring over a pre-migrated target; keep `supabase_migrations.schema_migrations` in a separate metadata dump so migration lineage is auditable.)*
2. **Integrity & Encryption:**
   ```bash
   sha256sum "rhyvia_${TIMESTAMP_UTC}.dump" > "rhyvia_${TIMESTAMP_UTC}.sha256"
   age -r "$RHYVIA_BACKUP_AGE_RECIPIENT" -o "rhyvia_${TIMESTAMP_UTC}.dump.age" "rhyvia_${TIMESTAMP_UTC}.dump"
   rm -f "rhyvia_${TIMESTAMP_UTC}.dump"
   ```
3. **Off-Host Immutable Storage:**
   - Upload `rhyvia_${TIMESTAMP_UTC}.dump.age` and `rhyvia_${TIMESTAMP_UTC}.sha256` to a dedicated private R2 bucket (e.g., `rhyvia-db-backups-private`, **distinct** from `rhyvia` and `rhyvia-media-private`), using a **write-only (PutObject) API token** for the backup job so a compromised runner cannot delete historical backups.
   - Configure a lifecycle expiration rule (e.g., 30 days daily + 90 days weekly retention).

---

## 4. What a Database-Only Backup Does NOT Protect

A PostgreSQL `pg_dump` alone is **not** a complete disaster recovery backup. Each non-DB asset requires separate protection:

| Asset | Protected by `pg_dump`? | Required Protection / Recovery Strategy |
|---|---|---|
| **Public domain tables (`venues`, `venue_cabinets`, `problem_reports`, `forum_*`, `songs`, `media_objects`, `media_deletion_outbox`, etc.)** | **Yes** (`--schema=public`) | Encrypted daily + pre-migration logical dumps |
| **Supabase Auth users (`auth.users`, `auth.identities`, hashed passwords, OAuth links)** | **Only if `--schema=auth` is explicitly included** | Include `--schema=auth` in encrypted dumps; note restoring `auth.*` into a hosted Supabase project requires careful conflict handling against Supabase-managed `auth` migrations and triggers (`on_auth_user_created`) |
| **Cloudflare R2 Media Objects (`rhyvia`, `rhyvia-media-private`, staging buckets)** | **No** (DB stores metadata keys only) | Enable R2 object versioning or periodic off-bucket rclone/R2-to-R2 snapshot for `rhyvia` / `rhyvia-media-private`; **never** rely on `media_objects` rows to recreate lost image bytes |
| **Legacy Supabase Storage Objects (`venue-media`, `report-media`)** | **No** (`storage.objects` holds metadata only) | Currently `0` objects verified on `dfngybicrsbgbdwcefin`; if ever populated, mirror bytes separately |
| **Supabase Project Configuration** (`site_url`, `uri_allow_list`, SMTP config, OAuth Discord/Google/Apple client IDs/secrets, PostgREST `max_rows`, Edge Function secrets) | **No** | Version non-secret config in `supabase/config.toml` / docs; store secret values in owner's password vault |
| **Vercel Project Env Vars & Domain Config** (`rhyvia`, `rhyvia-staging`) | **No** | Maintain encrypted env var inventory in owner's password vault |
| **Cloudflare DNS, WAF Rules & Turnstile Widgets** | **No** | Export DNS zone file + document WAF/Turnstile rules in owner's ops vault |

---

## 5. Disposable Restore Verification Procedure (Zero Shared-DB Impact)

Verify every backup design and quarterly backup artifact against a **local disposable PostgreSQL container** — **never** against `dfngybicrsbgbdwcefin`:

1. Start an ephemeral container (`postgis/postgis:17-3.5-alpine` or `postgis/postgis:16-3.4-alpine`) on localhost and create a dedicated target database (`CREATE DATABASE restore_verify;`).
2. Decrypt the `.dump.age` artifact locally into an ephemeral tmpfs/scratch directory (`chmod 700`) and verify its SHA-256 checksum matches `.sha256`.
3. Prepare Supabase-compatible roles, extensions, and `public` schema in `restore_verify`:
   - Create required Supabase roles: `anon`, `authenticated`, `service_role`, `authenticator`, `supabase_admin`, `supabase_auth_admin`, `supabase_storage_admin`, `dashboard_user` (plus `ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES / SEQUENCES / EXECUTE ON FUNCTIONS TO postgres, anon, authenticated, service_role` to faithfully test Supabase's default-privilege hazard).
   - Install required extensions in the `extensions` schema:
     ```sql
     CREATE SCHEMA IF NOT EXISTS extensions;
     CREATE EXTENSION IF NOT EXISTS postgis SCHEMA extensions;
     CREATE EXTENSION IF NOT EXISTS pg_trgm SCHEMA extensions;
     CREATE EXTENSION IF NOT EXISTS pgcrypto SCHEMA extensions;
     GRANT USAGE ON SCHEMA extensions TO anon, authenticated, service_role;
     ```
   - Keep the pre-existing `public` schema (and its Supabase `ALTER DEFAULT PRIVILEGES`) intact by filtering the `SCHEMA - public` entry out of the restore TOC list so `pg_restore --exit-on-error` never aborts on `ERROR: schema "public" already exists`:
     ```bash
     pg_restore -l rhyvia_YYYYMMDD.dump | grep -vE '^[0-9]+; [0-9]+ [0-9]+ SCHEMA - public ' > rhyvia_restore.list
     ```
     *(If restoring into an existing hosted target where `auth` and `storage` schemas already exist, filter `SCHEMA - (public|auth|storage) ` similarly or scope restore to `--schema=public`.)*
4. Restore and **immediately re-harden least-privilege ACLs**:
   ```bash
   pg_restore --no-owner --exit-on-error -L rhyvia_restore.list --dbname="$LOCAL_TEST_DB_URL" rhyvia_YYYYMMDD.dump
   psql -v ON_ERROR_STOP=1 "$LOCAL_TEST_DB_URL" -f supabase/ops/post_restore_reapply_acls.sql
   ```
5. Verify **effective** security and data invariants (never check `PUBLIC` alone — always verify `anon`, `authenticated`, and `service_role`):
   - All 24 `public.*` tables exist with `relrowsecurity = true`.
   - Row counts for `profiles`, `venues`, `venue_cabinets`, `games`, `forum_categories`, `media_objects`, and `media_deletion_outbox` match the manifest recorded at dump time.
   - `SELECT has_table_privilege('anon', 'public.problem_reports', 'SELECT')` returns `false`, `SELECT has_table_privilege('anon', 'public.venue_revisions', 'SELECT')` returns `false`, and `INSERT`/`UPDATE`/`DELETE` on `public.venue_revisions` return `false` for both `anon` and `authenticated` (`M0-SEC-L1`).
   - All 42 RHYVIA-owned `SECURITY DEFINER` RPCs retain pinned `search_path = public, extensions, pg_temp`, `has_function_privilege('public', p.oid, 'EXECUTE') = false`, `has_function_privilege('service_role', p.oid, 'EXECUTE') = true`, `anon`/`authenticated` `EXECUTE = false` on all 17 service-only RPCs (including `claim_media_deletion_jobs(integer, integer, text, text[])` and `complete_media_deletion_job(uuid, boolean, text)`), and `anon` `EXECUTE = false` on all 18 auth/mod-only RPCs (including `set_user_ban`).
   - Supabase's platform-managed event-trigger function `public.rls_auto_enable()` (`RETURNS event_trigger`, `SET search_path = pg_catalog`) is preserved untouched (`M0-DR-B1`), while any unknown/unclassified `SECURITY DEFINER` function (including unexpected event-trigger functions) causes `post_restore_reapply_acls.sql` to roll back atomically.
6. Securely remove the decrypted `.dump` file and destroy the ephemeral container (`docker rm -f`).

---

## 6. Incident Recovery Runbook

### Scenario A — Bad Migration (Gate E2.1 or Gate E2.3)
1. **Pause writes / announce brief maintenance** (disable public write actions or enable Vercel maintenance mode).
2. **Apply ONLY the paired non-destructive down-migration** for the failing migration:
   - Gate E2.3 outbox scoping: `supabase/rollbacks/20261204_gate_e2_3_outbox_bucket_scoping_down.sql` (drops the 4-arg scoped RPC and installs a fail-closed paused stub raising `OUTBOX_UNSCOPED_CLAIM_DISABLED` — **never** restores an unscoped cross-environment claim path; re-apply `202612040002` to resume scoped draining)
   - Gate E2.1 privacy RLS: `supabase/rollbacks/20261204_gate_e2_shield_privacy_rls_down.sql`
3. Roll back the Vercel deployment to the prior known-good commit.
4. **Never** run `supabase/rollback.sql` or `supabase db reset`.

### Scenario B — Accidental Data Deletion / Corruption on Shared DB
1. **Freeze mutating workers immediately:**
   - Ensure `outbox-drain` cron is paused so `media_deletion_outbox` cannot purge R2 objects referenced by rows being restored.
   - Keep `PUSH_DRY_RUN=true` on `dispatch-push`.
2. **Inspect damage read-only** (`--read-only` SQL counts) and identify the latest verified encrypted `.dump.age` snapshot prior to corruption.
3. **Dry-run restore locally first** in disposable Postgres to extract affected tables or validate full restore SQL.
4. **Execute targeted table/row recovery** (preferred when only a subset of rows/tables was impacted) OR full restore during a maintenance window with explicit owner sign-off, followed **immediately** by `psql -v ON_ERROR_STOP=1 "$DB_URL" -f supabase/ops/post_restore_reapply_acls.sql` before restoring traffic.
5. **Post-recovery reconciliation:**
   - Reconcile `media_objects` against live R2 keys before re-enabling `outbox-drain`.
   - Verify `auth.users` <-> `public.profiles` 1:1 integrity.
   - Run read-only PostgREST privacy checks (`anon` blocked on `problem_reports`/`venue_revisions`, `0` rows on `profiles`).

---

## 7. Owner Approval Checkpoints

| Checkpoint | Action | Production-Impacting? | Status |
|---|---|---|---|
| **BP-1** | Approve creating private backup R2 bucket (`rhyvia-db-backups-private`) + write-only R2 token + offline `age` keypair | No (isolated backup storage) | **Pending owner approval** |
| **BP-2** | Approve adding automated daily encrypted `pg_dump` GitHub Actions workflow targeting `dfngybicrsbgbdwcefin` (read-only) | `[PRODUCTION-IMPACTING]` (read load on shared DB) | **Pending owner approval** |
| **BP-3** | Mandatory pre-migration on-demand logical backup + disposable restore verification before applying `202612030001`, `202612040001`, `202612040002` | `[PRODUCTION-IMPACTING]` (gate before shared DB migration) | **Pending owner approval** |
| **BP-4** | Optional future upgrade of `dfngybicrsbgbdwcefin` to Supabase Pro ($25/mo) for managed daily physical backups | `[PRODUCTION-IMPACTING]` (billing + DB plan change) | **Deferred (budget-controlled)** |
