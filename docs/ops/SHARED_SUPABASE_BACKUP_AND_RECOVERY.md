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
1. **Schema + Data Dump (Custom Format, Compressed — Preserving Security ACLs):**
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
   *(Important: **Do NOT pass `--no-acl`** to `pg_dump` or `pg_restore`. Omitting `--no-acl` preserves all `REVOKE`/`GRANT` hardening DDL from `202612020002`, `202612030001`, `202612040001`, and `202612040002` — including `REVOKE SELECT ON public.problem_reports, public.venue_revisions FROM anon` and `REVOKE EXECUTE FROM PUBLIC` on all 42 `SECURITY DEFINER` RPCs. Exclude `supabase_migrations` only if restoring over a pre-migrated target; keep `supabase_migrations.schema_migrations` in a separate metadata dump so migration lineage is auditable.)*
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

1. Start an ephemeral container (`postgis/postgis:17-3.5-alpine` or `postgis/postgis:16-3.4-alpine`) on localhost.
2. Decrypt the `.dump.age` artifact locally into an ephemeral tmpfs/scratch directory (`chmod 700`) and verify its SHA-256 checksum matches `.sha256`.
3. Install Supabase role/schema shims (`anon`, `authenticated`, `service_role`, `extensions`) if restoring into vanilla Postgres.
4. Run `pg_restore --no-owner --exit-on-error --dbname="$LOCAL_TEST_DB_URL" rhyvia_YYYYMMDD.dump` (never pass `--no-acl` so security `REVOKE`/`GRANT` privileges are restored faithfully).
5. Verify invariants:
   - All 24 `public.*` tables exist with `relrowsecurity = true`.
   - Row counts for `profiles`, `venues`, `venue_cabinets`, `games`, `forum_categories`, `media_objects`, and `media_deletion_outbox` match the manifest recorded at dump time.
   - All `SECURITY DEFINER` RPCs retain pinned `search_path = public, extensions, pg_temp` and least-privilege `EXECUTE` grants (`PUBLIC` revoked on all 42 definers; `service_role`-only on worker/trigger RPCs).
   - Direct `SELECT` on `public.problem_reports` and `public.venue_revisions` remains revoked from `anon`.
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
4. **Execute targeted table/row recovery** (preferred when only a subset of rows/tables was impacted) OR full restore during a maintenance window with explicit owner sign-off.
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
