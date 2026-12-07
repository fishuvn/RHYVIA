import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { validateAasaDocument, validateAssetLinksDocument } from '@/lib/mobile/well-known';
import { config as proxyConfig } from '@/proxy';
import { mapSupabaseActionError } from '@/lib/errors';

const ROOT = path.resolve(__dirname, '../..');

describe('Domain association validation (AASA & Digital Asset Links)', () => {
  const aasaPath = path.join(ROOT, 'public/.well-known/apple-app-site-association');
  const assetLinksPath = path.join(ROOT, 'public/.well-known/assetlinks.json');

  it('repo AASA & assetlinks pass structural development checks but FAIL production checks while placeholders exist', () => {
    const aasa = JSON.parse(fs.readFileSync(aasaPath, 'utf8'));
    const assetLinks = JSON.parse(fs.readFileSync(assetLinksPath, 'utf8'));

    expect(validateAasaDocument(aasa, 'development')).toEqual({ valid: true, issues: [] });
    expect(validateAssetLinksDocument(assetLinks, 'development')).toEqual({ valid: true, issues: [] });

    const prodAasa = validateAasaDocument(aasa, 'production');
    expect(prodAasa.valid).toBe(false);
    expect(prodAasa.issues.some((i) => i.code === 'PLACEHOLDER_IN_PRODUCTION')).toBe(true);

    const prodAssetLinks = validateAssetLinksDocument(assetLinks, 'production');
    expect(prodAssetLinks.valid).toBe(false);
    expect(prodAssetLinks.issues.some((i) => i.code === 'PLACEHOLDER_IN_PRODUCTION')).toBe(true);
  });

  it('valid production AASA & assetlinks documents pass production release validation', () => {
    const validAasa = {
      applinks: {
        details: [
          {
            appIDs: ['AB12CD34EF.app.rhyvia.apple'],
            components: [
              { '/': '/auth/callback*' },
              { '/': '/auth/reset-password*' },
              { '/': '/venues/*' },
              { '/': '/songs*' },
              { '/': '/forum/*' },
            ],
          },
        ],
      },
    };
    expect(validateAasaDocument(validAasa, 'production')).toEqual({ valid: true, issues: [] });

    const validAssetLinks = [
      {
        relation: ['delegate_permission/common.handle_all_urls'],
        target: {
          namespace: 'android_app',
          package_name: 'app.rhyvia.android',
          sha256_cert_fingerprints: [
            'AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99',
          ],
        },
      },
    ];
    expect(validateAssetLinksDocument(validAssetLinks, 'production')).toEqual({ valid: true, issues: [] });
  });

  it('serves both .well-known association assets with explicit application/json Content-Type headers in next.config.ts', () => {
    const nextConfigText = fs.readFileSync(path.join(ROOT, 'next.config.ts'), 'utf8');
    expect(nextConfigText).toContain('/.well-known/apple-app-site-association');
    expect(nextConfigText).toContain('/.well-known/assetlinks.json');
    expect(nextConfigText).toContain('application/json; charset=utf-8');
  });
});

describe('proxy.ts matcher safety for .well-known exclusions', () => {
  it('excludes ONLY the two exact well-known files and continues guarding /mod, /profile, /venues/new, and unknown well-known paths', () => {
    const rawPattern = proxyConfig.matcher[0];
    // Next.js matcher string is anchored over pathname
    const matcherRe = new RegExp(`^${rawPattern}$`);

    // Excluded (must NOT match proxy middleware)
    expect(matcherRe.test('/.well-known/apple-app-site-association')).toBe(false);
    expect(matcherRe.test('/.well-known/assetlinks.json')).toBe(false);

    // Still guarded by proxy middleware
    expect(matcherRe.test('/mod')).toBe(true);
    expect(matcherRe.test('/mod/reports')).toBe(true);
    expect(matcherRe.test('/profile')).toBe(true);
    expect(matcherRe.test('/venues/new')).toBe(true);
    expect(matcherRe.test('/.well-known/other')).toBe(true);
    expect(matcherRe.test('/.well-known/apple-app-site-association/extra')).toBe(true);
    expect(matcherRe.test('/auth/login')).toBe(true);
  });
});

describe('OpenAPI 3.1, error-codes registry & DB error mapping', () => {
  it('maintains valid OpenAPI 3.1 endpoints, canonical rhyvia.fishu.io.vn server, and error registry', () => {
    const openapiText = fs.readFileSync(path.join(ROOT, 'docs/api/openapi.yaml'), 'utf8');
    expect(openapiText).toContain('openapi: 3.1.0');
    expect(openapiText).toContain('https://rhyvia.fishu.io.vn');
    expect(openapiText).toContain('https://rhyvia-staging.vercel.app');
    for (const p of [
      '/api/v1/meta:',
      '/api/geocode:',
      '/api/venues/bounds:',
      '/api/venues/nearby:',
      '/api/venues/{slug}:',
      '/api/songs:',
      '/functions/v1/account-delete:',
      '/functions/v1/account-export:',
      '/functions/v1/dispatch-push:',
    ]) {
      expect(openapiText, `Missing path ${p} in openapi.yaml`).toContain(p);
    }

    const errorRegistry = JSON.parse(
      fs.readFileSync(path.join(ROOT, 'docs/api/error-codes.json'), 'utf8')
    ) as { codes: Array<{ code: string }> };
    const codes = errorRegistry.codes.map((c) => c.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        'UNAUTHENTICATED',
        'FORBIDDEN',
        'VALIDATION_ERROR',
        'CONFLICT',
        'RATE_LIMITED',
        'PARTIAL_STORAGE_CLEANUP',
      ])
    );

    // Verify all golden fixtures parse as valid JSON
    for (const fixtureFile of [
      'meta.v1.json',
      'account-export.v1.json',
      'notifications.v1.json',
      'venue-clustering-golden.v1.json',
      'venues-bounds.v1.json',
      'venue-detail.v1.json',
    ]) {
      expect(() =>
        JSON.parse(fs.readFileSync(path.join(ROOT, 'docs/api/fixtures', fixtureFile), 'utf8'))
      ).not.toThrow();
    }
  });

  it('maps M0 PostgreSQL RATE_LIMITED and INVALID_PARENT_POST errors cleanly in web actions', () => {
    const rl = mapSupabaseActionError('test', { code: 'P0001', message: 'RATE_LIMITED:create_reply' }, 'fallback');
    expect(rl.ok).toBe(false);
    if (!rl.ok) expect(rl.code).toBe('RATE_LIMITED');

    const badParent = mapSupabaseActionError('test', { code: 'P0001', message: 'INVALID_PARENT_POST' }, 'fallback');
    expect(badParent.ok).toBe(false);
    if (!badParent.ok) expect(badParent.code).toBe('VALIDATION_ERROR');
  });
});
