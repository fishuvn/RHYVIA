import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '../..');

describe('Self-hosted local typography invariants (zero build-time Google Fonts fetch)', () => {
  it('loads Bricolage Grotesque, Public Sans, and JetBrains Mono via next/font/local without next/font/google', () => {
    const layoutSource = fs.readFileSync(path.join(ROOT, 'app/layout.tsx'), 'utf8');
    const globalsCss = fs.readFileSync(path.join(ROOT, 'app/globals.css'), 'utf8');

    expect(layoutSource).toContain("from 'next/font/local'");
    expect(layoutSource).not.toContain('next/font/google');

    for (const cssVar of ['--font-bricolage', '--font-public-sans', '--font-jetbrains-mono']) {
      expect(layoutSource, `Missing ${cssVar} in app/layout.tsx`).toContain(cssVar);
      expect(globalsCss, `Missing ${cssVar} in app/globals.css`).toContain(cssVar);
    }
  });

  it('ships valid self-hosted WOFF2 variable font binaries with OFL license provenance', () => {
    const requiredFonts = [
      'app/fonts/bricolage-grotesque-latin-wght-normal.woff2',
      'app/fonts/public-sans-latin-wght-normal.woff2',
      'app/fonts/jetbrains-mono-latin-wght-normal.woff2',
    ];

    for (const relPath of requiredFonts) {
      const absPath = path.join(ROOT, relPath);
      expect(fs.existsSync(absPath), `Missing font asset ${relPath}`).toBe(true);
      const buf = fs.readFileSync(absPath);
      expect(buf.length, `Unexpectedly small font asset ${relPath}`).toBeGreaterThan(10_000);
      // WOFF2 file signature: ASCII "wOF2"
      expect(buf.subarray(0, 4).toString('ascii')).toBe('wOF2');
    }

    const licenseText = fs.readFileSync(path.join(ROOT, 'app/fonts/OFL-LICENSES.txt'), 'utf8');
    expect(licenseText).toContain('SIL OPEN FONT LICENSE');
    expect(licenseText).toContain('@fontsource-variable/bricolage-grotesque@5.3.0');
    expect(licenseText).toContain('@fontsource-variable/public-sans@5.3.0');
    expect(licenseText).toContain('@fontsource-variable/jetbrains-mono@5.3.0');
  });
});
