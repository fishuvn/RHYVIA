// @vitest-environment node
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { computeWorkerHmacSignature } from '@/lib/media/worker-auth';
import { computeCanonicalWorkerHmac, isAllowedLoopbackTarget } from '@/scripts/verify-outbox-worker.mjs';

const ROOT = path.resolve(__dirname, '../..');

describe('Gate E A3.3 — Scheduled worker template & local HMAC verifier', () => {
  it('keeps config/workers.schedule.template.json placeholder-only, non-production, and aligned with POST+HMAC constraints', () => {
    const raw = fs.readFileSync(path.join(ROOT, 'config/workers.schedule.template.json'), 'utf8');
    const parsed = JSON.parse(raw) as {
      allowProduction: boolean;
      workers: {
        mediaOutboxDrain: {
          enabledForWebFirstLaunch: boolean;
          deployed: boolean;
          method: string;
          path: string;
          auth: { mode: string; vercelCronCompatible: boolean; secretValue: string };
        };
        pushDispatch: {
          scope: string;
          enabledForWebFirstLaunch: boolean;
          deployed: boolean;
          safetyDefaults: { PUSH_DRY_RUN: string };
        };
      };
    };

    expect(parsed.allowProduction).toBe(false);
    expect(raw).not.toMatch(/eyJ[A-Za-z0-9_-]{10,}\./);
    expect(raw).not.toContain('sb_secret_');
    expect(parsed.workers.mediaOutboxDrain.method).toBe('POST');
    expect(parsed.workers.mediaOutboxDrain.path).toBe('/api/v1/media/internal/outbox-drain');
    expect(parsed.workers.mediaOutboxDrain.deployed).toBe(false);
    expect(parsed.workers.mediaOutboxDrain.auth.mode).toBe('worker_hmac');
    expect(parsed.workers.mediaOutboxDrain.auth.vercelCronCompatible).toBe(false);
    expect(parsed.workers.mediaOutboxDrain.auth.secretValue).toContain('REPLACE_WITH_');

    expect(parsed.workers.pushDispatch.scope).toBe('mobile-only-deferred');
    expect(parsed.workers.pushDispatch.enabledForWebFirstLaunch).toBe(false);
    expect(parsed.workers.pushDispatch.deployed).toBe(false);
    expect(parsed.workers.pushDispatch.safetyDefaults.PUSH_DRY_RUN).toBe('true');

    // Confirm vercel.json was not altered to add an incompatible GET cron
    const vercelJson = fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8');
    expect(vercelJson).not.toContain('outbox-drain');
  });

  it('refuses non-loopback targets, matches server HMAC byte-for-byte, and redacts signature in --dry-run', () => {
    expect(isAllowedLoopbackTarget('http://127.0.0.1:3000/api/v1/media/internal/outbox-drain')).toBe(true);
    expect(isAllowedLoopbackTarget('http://localhost:3100/api/v1/media/internal/outbox-drain')).toBe(true);
    expect(isAllowedLoopbackTarget('http://127.0.0.1:3000/other-path')).toBe(false);
    expect(isAllowedLoopbackTarget('http://user:pass@127.0.0.1:3000/api/v1/media/internal/outbox-drain')).toBe(false);
    expect(isAllowedLoopbackTarget('https://rhyvia.app/api/v1/media/internal/outbox-drain')).toBe(false);
    expect(isAllowedLoopbackTarget('https://rhyvia-staging.vercel.app/api/v1/media/internal/outbox-drain')).toBe(false);

    const secret = '0123456789abcdef0123456789abcdef';
    const ts = '1796410000';
    const idem = 'tick-local-001';
    const pathname = '/api/v1/media/internal/outbox-drain';
    expect(computeCanonicalWorkerHmac(secret, ts, 'POST', pathname, idem)).toBe(
      computeWorkerHmacSignature(secret, ts, 'POST', pathname, idem)
    );

    const scriptPath = path.join(ROOT, 'scripts/verify-outbox-worker.mjs');
    const stdout = execFileSync(process.execPath, [scriptPath, '--dry-run'], { encoding: 'utf8' });
    const dryRun = JSON.parse(stdout) as { mode: string; method: string; headers: Record<string, string> };
    expect(dryRun.mode).toBe('dry-run');
    expect(dryRun.method).toBe('POST');
    expect(dryRun.headers['X-Rhyvia-Worker-Signature']).toContain('[redacted]');

    expect(() =>
      execFileSync(process.execPath, [scriptPath, '--dry-run', '--url', 'https://rhyvia.app/api/v1/media/internal/outbox-drain'], {
        encoding: 'utf8',
        stdio: 'pipe',
      })
    ).toThrow();
  });
});
