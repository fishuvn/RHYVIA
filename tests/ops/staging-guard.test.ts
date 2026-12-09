import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  ALLOWED_STAGING_ORIGIN,
  DEFAULT_UNCLASSIFIED_BLOCKED_REFS,
  validateStagingTarget,
} from '@/lib/ops/staging-guard';

const ROOT = path.resolve(__dirname, '../..');
const SAMPLE_STAGING_REF = 'abcdefghijklmnopqrst';
const SAMPLE_PROD_REF = 'zyxwvutsrqponmlkjihg';

describe('Staging target deployment safety guard', () => {
  it('accepts a valid explicit 20-char staging ref with rhyvia-staging.vercel.app origin in dry-run mode', () => {
    const res = validateStagingTarget({
      projectRef: SAMPLE_STAGING_REF,
      origin: ALLOWED_STAGING_ORIGIN,
      operation: 'migrate',
      prodProjectRef: SAMPLE_PROD_REF,
      dryRun: true,
    });

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.plan.projectRef).toBe(SAMPLE_STAGING_REF);
      expect(res.plan.origin).toBe('https://rhyvia-staging.vercel.app');
      expect(res.plan.dryRun).toBe(true);
      expect(res.plan.sqlFiles).toContain('supabase/migrations/202612020001_m3_venue_discovery.sql');
      expect(res.plan.sqlFiles).toContain('supabase/seed.sql');
    }
  });

  it('rejects missing, placeholder, malformed, production, and unclassified project refs', () => {
    const cases: Array<[string | null | undefined, string]> = [
      ['', 'MISSING_PROJECT_REF'],
      [null, 'MISSING_PROJECT_REF'],
      ['REPLACE_WITH_20_CHAR_STAGING_PROJECT_REF', 'INVALID_PROJECT_REF'],
      ['staging', 'INVALID_PROJECT_REF'],
      ['https://abcdefghijklmnopqrst.supabase.co', 'INVALID_PROJECT_REF'],
      [SAMPLE_PROD_REF, 'PRODUCTION_REF_BLOCKED'],
      ['dfngybicrsbgbdwcefin', 'UNCLASSIFIED_REF_BLOCKED'],
    ];

    expect(DEFAULT_UNCLASSIFIED_BLOCKED_REFS.has('dfngybicrsbgbdwcefin')).toBe(true);

    for (const [ref, expectedCode] of cases) {
      const res = validateStagingTarget({
        projectRef: ref,
        origin: ALLOWED_STAGING_ORIGIN,
        operation: 'migrate',
        prodProjectRef: SAMPLE_PROD_REF,
      });
      expect(res.ok, `Expected rejection for ref="${String(ref)}"`).toBe(false);
      if (!res.ok) {
        expect(res.code).toBe(expectedCode);
      }
    }
  });

  it('rejects production origins and non-staging hosts', () => {
    for (const badOrigin of [
      'https://rhyvia.fishu.io.vn',
      'https://staging.rhyvia.app',
      'https://rhyvia.app',
      'https://www.rhyvia.app',
      'http://localhost:3000',
      'https://evil.example.com',
    ]) {
      const res = validateStagingTarget({
        projectRef: SAMPLE_STAGING_REF,
        origin: badOrigin,
        operation: 'migrate',
      });
      expect(res.ok, `Expected FORBIDDEN_ORIGIN for "${badOrigin}"`).toBe(false);
      if (!res.ok) {
        expect(res.code).toBe('FORBIDDEN_ORIGIN');
      }
    }
  });

  it('enforces exact confirmation ref match on non-dry-run operations', () => {
    const mismatch = validateStagingTarget({
      projectRef: SAMPLE_STAGING_REF,
      operation: 'rollback-m3',
      dryRun: false,
      confirmRef: 'wrongrefabcdefghijkl',
    });
    expect(mismatch.ok).toBe(false);
    if (!mismatch.ok) {
      expect(mismatch.code).toBe('CONFIRMATION_MISMATCH');
    }

    const matched = validateStagingTarget({
      projectRef: SAMPLE_STAGING_REF,
      operation: 'rollback-m3',
      dryRun: false,
      confirmRef: SAMPLE_STAGING_REF,
    });
    expect(matched.ok).toBe(true);
    if (matched.ok) {
      expect(matched.plan.requiresInteractiveConfirmation).toBe(false);
      expect(matched.plan.sqlFiles).toEqual([
        'supabase/rollbacks/20261202_m3_venue_discovery_down.sql',
      ]);
    }
  });

  it('executes scripts/staging-migrate.mjs cleanly in --dry-run and rejects production/unclassified refs without reading .env.local', () => {
    const scriptPath = path.join(ROOT, 'scripts/staging-migrate.mjs');
    const cleanEnv: NodeJS.ProcessEnv = {
      NODE_ENV: 'test',
      PATH: process.env.PATH ?? '',
    };

    const stdout = execFileSync(
      process.execPath,
      [scriptPath, '--project-ref', SAMPLE_STAGING_REF, '--operation', 'reapply', '--dry-run'],
      { env: cleanEnv, encoding: 'utf8' }
    );
    expect(stdout).toContain(`Target Project Ref : ${SAMPLE_STAGING_REF}`);
    expect(stdout).toContain('DRY-RUN PASSED. No remote commands were executed.');
    expect(stdout).toContain('202612020001_m3_venue_discovery.sql');
    expect(stdout).toContain('202612040003_gate_e_media_deletion_auth_hardening.sql');

    // Unclassified local ref must exit non-zero
    expect(() =>
      execFileSync(
        process.execPath,
        [scriptPath, '--project-ref', 'dfngybicrsbgbdwcefin', '--dry-run'],
        { env: cleanEnv, encoding: 'utf8', stdio: 'pipe' }
      )
    ).toThrow();

    // Missing ref must NOT silently fall back to .env.local
    expect(() =>
      execFileSync(process.execPath, [scriptPath, '--dry-run'], {
        env: cleanEnv,
        encoding: 'utf8',
        stdio: 'pipe',
      })
    ).toThrow();
  });

  it('keeps scripts/staging-migrate.mjs, lib/ops/staging-guard.ts, and supabase/migrations/ in exact parity', () => {
    const scriptPath = path.join(ROOT, 'scripts/staging-migrate.mjs');
    const cleanEnv: NodeJS.ProcessEnv = {
      NODE_ENV: 'test',
      PATH: process.env.PATH ?? '',
    };

    const diskMigrations = fs
      .readdirSync(path.join(ROOT, 'supabase/migrations'))
      .filter((f) => f.endsWith('.sql'))
      .sort()
      .map((f) => `supabase/migrations/${f}`);

    for (const operation of ['migrate', 'reapply'] as const) {
      const guardRes = validateStagingTarget({
        projectRef: SAMPLE_STAGING_REF,
        origin: ALLOWED_STAGING_ORIGIN,
        operation,
        prodProjectRef: SAMPLE_PROD_REF,
        dryRun: true,
      });
      expect(guardRes.ok).toBe(true);
      if (!guardRes.ok) continue;

      if (operation === 'migrate') {
        expect(guardRes.plan.sqlFiles).toEqual([...diskMigrations, 'supabase/seed.sql']);
      } else {
        expect(guardRes.plan.sqlFiles).toEqual(
          diskMigrations.filter((f) => f >= 'supabase/migrations/202612010001_')
        );
      }

      const cliStdout = execFileSync(
        process.execPath,
        [scriptPath, '--project-ref', SAMPLE_STAGING_REF, '--operation', operation, '--dry-run'],
        { env: cleanEnv, encoding: 'utf8' }
      );
      const cliFiles = cliStdout
        .split('\n')
        .map((line) => line.match(/^\s+-\s+(supabase\/\S+\.sql)\s*$/)?.[1])
        .filter((file): file is string => Boolean(file));

      expect(cliFiles).toEqual([...guardRes.plan.sqlFiles]);
    }
  });
});

describe('Staging environment placeholder template (config/staging.env.template.json)', () => {
  it('contains strictly placeholder values, forbids production, and includes all required keys', () => {
    const raw = fs.readFileSync(path.join(ROOT, 'config/staging.env.template.json'), 'utf8');
    const parsed = JSON.parse(raw) as Record<string, unknown>;

    expect(parsed.allowProduction).toBe(false);
    expect(parsed.environment).toBe('staging-template-placeholder-only');

    // Never leak real JWTs, service_role keys, or unclassified local refs
    expect(raw).not.toMatch(/eyJ[A-Za-z0-9_-]{10,}\./);
    expect(raw).not.toContain('dfngybicrsbgbdwcefin');
    expect(raw).not.toContain('sb_secret_');

    const vercel = parsed.vercel as { env: Record<string, string> };
    expect(vercel.env.NEXT_PUBLIC_SITE_URL).toBe('https://rhyvia-staging.vercel.app');
    expect(vercel.env.NEXT_PUBLIC_SUPABASE_URL).toContain('REPLACE_WITH_');
    expect(vercel.env.NEXT_PUBLIC_SUPABASE_ANON_KEY).toContain('REPLACE_WITH_');

    const supabase = parsed.supabase as {
      edgeFunctions: { requiredFunctions: string[]; secrets: Record<string, string> };
      auth: { siteUrl: string; redirectAllowlist: string[] };
    };
    expect(supabase.auth.siteUrl).toBe('https://rhyvia.fishu.io.vn');
    expect(supabase.auth.redirectAllowlist).toContain('https://rhyvia-staging.vercel.app/auth/callback');
    expect(supabase.auth.redirectAllowlist).toContain('rhyvia-staging://auth/callback');
    expect(supabase.edgeFunctions.requiredFunctions).toEqual([
      'account-delete',
      'account-export',
      'dispatch-push',
    ]);
    expect(supabase.edgeFunctions.secrets.PUSH_DRY_RUN).toBe('true');
    expect(supabase.edgeFunctions.secrets.RHYVIA_CANONICAL_ORIGIN).toBe(
      'https://rhyvia.fishu.io.vn'
    );
  });
});
