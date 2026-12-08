#!/usr/bin/env node
/**
 * RHYVIA Staging-Only Migration & Rollback Guard CLI
 *
 * Safety invariants:
 * 1. NEVER loads .env, .env.local, or .env.production.
 * 2. Requires an explicit 20-character lowercase staging Supabase project ref.
 * 3. Rejects production origins (rhyvia.app), RHYVIA_PROD_PROJECT_REF,
 *    RHYVIA_BLOCKED_PROJECT_REFS, and unclassified local project refs.
 * 4. Displays the exact target ref + SQL file sequence before any write.
 * 5. Defaults to --dry-run. Non-dry-run execution requires interactive typed
 *    project-ref confirmation (or explicit --confirm-ref <ref>) and requires
 *    an authenticated Supabase CLI on PATH.
 */

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { fileURLToPath } from 'node:url';

const ALLOWED_STAGING_ORIGIN = 'https://staging.rhyvia.app';
const SUPABASE_PROJECT_REF_PATTERN = /^[a-z]{20}$/;
const UNCLASSIFIED_BLOCKED_REFS = new Set(['dfngybicrsbgbdwcefin']);

const OPERATION_SQL_FILES = {
  migrate: [
    'supabase/migrations/202611290001_extensions_and_core.sql',
    'supabase/migrations/202611290002_forum_and_songs.sql',
    'supabase/migrations/202611290003_rls_and_rpcs.sql',
    'supabase/migrations/202611300001_media_attachments.sql',
    'supabase/migrations/202612010001_mobile_readiness.sql',
    'supabase/migrations/202612010002_notifications_v1.sql',
    'supabase/migrations/202612020001_m3_venue_discovery.sql',
    'supabase/migrations/202612020002_harden_rpc_execute_grants.sql',
    'supabase/migrations/202612020003_m8_media_infrastructure.sql',
    'supabase/migrations/202612030001_gate_e1_security_hardening.sql',
    'supabase/migrations/202612040001_gate_e2_shield_privacy_rls.sql',
    'supabase/migrations/202612040002_gate_e2_3_outbox_bucket_scoping.sql',
    'supabase/migrations/202612040003_gate_e_media_deletion_auth_hardening.sql',
    'supabase/migrations/202612050001_gate_e_a3_public_privacy_hardening.sql',
    'supabase/migrations/202612080001_gate_e_atomic_admin_delete_reservation.sql',
    'supabase/seed.sql',
  ],
  'rollback-m3': ['supabase/rollbacks/20261202_m3_venue_discovery_down.sql'],
  'rollback-m0': ['supabase/rollbacks/20261201_mobile_readiness_down.sql'],
  reapply: [
    'supabase/migrations/202612010001_mobile_readiness.sql',
    'supabase/migrations/202612010002_notifications_v1.sql',
    'supabase/migrations/202612020001_m3_venue_discovery.sql',
    'supabase/migrations/202612020002_harden_rpc_execute_grants.sql',
    'supabase/migrations/202612020003_m8_media_infrastructure.sql',
    'supabase/migrations/202612030001_gate_e1_security_hardening.sql',
    'supabase/migrations/202612040001_gate_e2_shield_privacy_rls.sql',
    'supabase/migrations/202612040002_gate_e2_3_outbox_bucket_scoping.sql',
    'supabase/migrations/202612040003_gate_e_media_deletion_auth_hardening.sql',
    'supabase/migrations/202612050001_gate_e_a3_public_privacy_hardening.sql',
    'supabase/migrations/202612080001_gate_e_atomic_admin_delete_reservation.sql',
  ],
};

function parseArgs(argv) {
  const opts = {
    projectRef: process.env.RHYVIA_STAGING_PROJECT_REF ?? '',
    origin: process.env.RHYVIA_STAGING_ORIGIN ?? ALLOWED_STAGING_ORIGIN,
    operation: 'migrate',
    dryRun: true,
    confirmRef: '',
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--project-ref' && argv[i + 1]) {
      opts.projectRef = argv[++i];
    } else if (arg === '--origin' && argv[i + 1]) {
      opts.origin = argv[++i];
    } else if (arg === '--operation' && argv[i + 1]) {
      opts.operation = argv[++i];
    } else if (arg === '--confirm-ref' && argv[i + 1]) {
      opts.confirmRef = argv[++i];
    } else if (arg === '--dry-run') {
      opts.dryRun = true;
    } else if (arg === '--execute') {
      opts.dryRun = false;
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: node scripts/staging-migrate.mjs --project-ref <20-char-ref> [--operation migrate|rollback-m3|rollback-m0|reapply] [--origin https://staging.rhyvia.app] [--dry-run | --execute]'
      );
      process.exit(0);
    } else {
      console.error(`[staging-guard] Unknown argument: ${arg}`);
      process.exit(2);
    }
  }
  return opts;
}

function fail(code, message) {
  console.error(`[staging-guard:${code}] ${message}`);
  process.exit(1);
}

async function main() {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const opts = parseArgs(process.argv.slice(2));

  if (!(opts.operation in OPERATION_SQL_FILES)) {
    fail(
      'INVALID_OPERATION',
      `Unsupported operation "${opts.operation}". Use migrate, rollback-m3, rollback-m0, or reapply.`
    );
  }

  const normalizedOrigin = opts.origin.trim().replace(/\/+$/, '');
  if (normalizedOrigin !== ALLOWED_STAGING_ORIGIN) {
    fail(
      'FORBIDDEN_ORIGIN',
      `Refusing non-staging origin "${normalizedOrigin}". Expected "${ALLOWED_STAGING_ORIGIN}".`
    );
  }

  const projectRef = opts.projectRef.trim();
  if (!projectRef) {
    fail(
      'MISSING_PROJECT_REF',
      'Explicit staging project ref is required (--project-ref <ref> or RHYVIA_STAGING_PROJECT_REF). .env.local is intentionally ignored.'
    );
  }

  if (
    projectRef.includes('REPLACE_WITH_') ||
    projectRef.includes('example') ||
    !SUPABASE_PROJECT_REF_PATTERN.test(projectRef)
  ) {
    fail(
      'INVALID_PROJECT_REF',
      `Invalid staging project ref "${projectRef}". Must be a 20-character lowercase Supabase project ref.`
    );
  }

  const blocked = new Set();
  if (process.env.RHYVIA_PROD_PROJECT_REF) {
    blocked.add(process.env.RHYVIA_PROD_PROJECT_REF.trim().toLowerCase());
  }
  for (const item of (process.env.RHYVIA_BLOCKED_PROJECT_REFS ?? '').split(',')) {
    const cleaned = item.trim().toLowerCase();
    if (cleaned) blocked.add(cleaned);
  }

  if (blocked.has(projectRef)) {
    fail(
      'PRODUCTION_REF_BLOCKED',
      `Refusing blocked/production project ref "${projectRef}".`
    );
  }

  if (UNCLASSIFIED_BLOCKED_REFS.has(projectRef)) {
    fail(
      'UNCLASSIFIED_REF_BLOCKED',
      `Refusing unclassified local project ref "${projectRef}". Provision and confirm a dedicated rhyvia-staging ref first.`
    );
  }

  const sqlFiles = OPERATION_SQL_FILES[opts.operation];
  for (const relPath of sqlFiles) {
    const absPath = path.join(repoRoot, relPath);
    if (!fs.existsSync(absPath)) {
      fail('MISSING_SQL_FILE', `Expected SQL artifact not found: ${relPath}`);
    }
  }

  console.log('=== RHYVIA STAGING TARGET GUARD ===');
  console.log(`Target Project Ref : ${projectRef}`);
  console.log(`Target Origin      : ${normalizedOrigin}`);
  console.log(`Operation          : ${opts.operation}`);
  console.log(`Mode               : ${opts.dryRun ? 'DRY-RUN (zero remote writes)' : 'EXECUTE'}`);
  console.log(`Env File Policy    : .env.local IGNORED (explicit flags/env only)`);
  console.log('Ordered SQL files  :');
  for (const relPath of sqlFiles) {
    console.log(`  - ${relPath}`);
  }

  if (opts.dryRun) {
    console.log('DRY-RUN PASSED. No remote commands were executed.');
    process.exit(0);
  }

  let confirmed = opts.confirmRef.trim();
  if (!confirmed) {
    if (!input.isTTY) {
      fail(
        'CONFIRMATION_REQUIRED',
        'Non-interactive --execute requires --confirm-ref <exact-staging-project-ref>.'
      );
    }
    const rl = readline.createInterface({ input, output });
    try {
      confirmed = (
        await rl.question(`Type target staging project ref "${projectRef}" to confirm remote write: `)
      ).trim();
    } finally {
      rl.close();
    }
  }

  if (confirmed !== projectRef) {
    fail(
      'CONFIRMATION_MISMATCH',
      `Confirmation "${confirmed}" does not match target staging ref "${projectRef}". Aborted.`
    );
  }

  // Remote execution intentionally delegates to operator-authenticated Supabase CLI
  // (never silently connects using .env.local or hardcoded credentials).
  fail(
    'REMOTE_EXECUTION_REQUIRES_OPERATOR_SUPABASE_CLI',
    `Target "${projectRef}" confirmed. Run authenticated Supabase CLI commands documented in docs/ops/STAGING_SETUP_GUIDE.md Section 9 with explicit --project-ref ${projectRef}.`
  );
}

main().catch((err) => {
  console.error('[staging-guard:UNEXPECTED]', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
