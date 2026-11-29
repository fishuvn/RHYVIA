import { describe, it, expect } from 'vitest';
import { sanitizeNextPath } from '@/lib/auth/safe-next';

describe('sanitizeNextPath', () => {
  it('allows relative app routes with query strings', () => {
    expect(sanitizeNextPath('/venues/new')).toBe('/venues/new');
    expect(sanitizeNextPath('/map?games=maimai-dx&nearby=1')).toBe('/map?games=maimai-dx&nearby=1');
  });

  it('blocks external URLs, protocol-relative URLs, and backslash bypasses', () => {
    expect(sanitizeNextPath('https://evil.example/phish')).toBe('/map');
    expect(sanitizeNextPath('//evil.example/phish')).toBe('/map');
    expect(sanitizeNextPath('/\\evil.example')).toBe('/map');
    expect(sanitizeNextPath('javascript:alert(1)')).toBe('/map');
  });
});
