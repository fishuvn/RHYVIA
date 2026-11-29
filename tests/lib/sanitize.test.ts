import { createElement } from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import {
  isSafeHttpUrl,
  normalizeSafeHttpUrl,
  renderSafePlainMarkdown,
} from '@/lib/markdown/sanitize';
import { SafeMarkdownBody } from '@/components/forum/SafeMarkdownBody';

describe('isSafeHttpUrl & normalizeSafeHttpUrl', () => {
  it('accepts valid http:// and https:// URLs without credentials and normalizes via URL.href', () => {
    expect(isSafeHttpUrl('https://rhyvia.example/map')).toBe(true);
    expect(isSafeHttpUrl('http://localhost:3000/forum')).toBe(true);
    expect(isSafeHttpUrl('https://arcade.example.jp/venues?q=shinjuku#top')).toBe(true);
    expect(normalizeSafeHttpUrl('HTTPS://RHYVIA.EXAMPLE')).toBe('https://rhyvia.example/');
  });

  it('rejects dangerous schemes, single-slash, backslashes, protocol-relative URLs, credentials, and control chars', () => {
    const unsafeUrls = [
      'javascript:alert(1)',
      'JAVASCRIPT:alert(1)',
      'java\tscript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'vbscript:msgbox(1)',
      'file:///etc/passwd',
      '//evil.example/phish',
      'https:/auth/logout',
      'http:/relative/path',
      'http:\\\\evil.com',
      'http:\\evil.com',
      'https://example.com\\@evil.com',
      'https://user:pass@example.com/secret',
      'https://user@example.com',
      'https://example.com/has space',
      '',
      'not-a-url',
    ];
    for (const url of unsafeUrls) {
      expect(isSafeHttpUrl(url), `expected unsafe URL to fail: ${url}`).toBe(false);
      expect(normalizeSafeHttpUrl(url), `expected normalize to return null: ${url}`).toBeNull();
    }
  });
});

describe('renderSafePlainMarkdown & SafeMarkdownBody', () => {
  it('treats raw HTML/script/onerror tags as literal text and strips unsafe link URLs', () => {
    const payload =
      '<script>alert(1)</script> <img src=x onerror=alert(2)> [click](javascript:alert(3)) [d](data:text/html,boom) [v](vbscript:run) [rel](//evil.example) [slash](https:/auth/logout) [bs](http:\\\\evil.com) [ok](https://example.com/guide)';
    const blocks = renderSafePlainMarkdown(payload);
    const serialized = JSON.stringify(blocks);

    expect(serialized).not.toContain('javascript:');
    expect(serialized).not.toContain('data:text/html');
    expect(serialized).not.toContain('vbscript:');
    expect(serialized).not.toContain('//evil.example');
    expect(serialized).not.toContain('https:/auth/logout');
    expect(serialized).not.toContain('evil.com');

    expect(blocks).toHaveLength(1);
    expect(blocks[0].type).toBe('paragraph');
    if (blocks[0].type === 'paragraph') {
      const links = blocks[0].inlines.filter((n) => n.type === 'link');
      expect(links).toEqual([
        { type: 'link', label: 'ok', href: 'https://example.com/guide' },
      ]);
    }
  });

  it('demotes unsafe links inside bold formatting too', () => {
    const blocks = renderSafePlainMarkdown(
      '**[bad](javascript:alert(1))** and **[good](https://rhyvia.example)**'
    );
    const serialized = JSON.stringify(blocks);
    expect(serialized).not.toContain('javascript:');
    expect(serialized).toContain('https://rhyvia.example/');
  });

  it('handles 10,000-char pathological bracket/paren inputs in linear time without CPU DoS', () => {
    const payloads = [
      '['.repeat(10_000),
      ']('.repeat(5_000),
      '[a]('.repeat(2_500),
      `${'['.repeat(5_000)}${'('.repeat(5_000)}`,
      `${'[a]('.repeat(2_000)}https://example.com)`,
    ];

    const start = performance.now();
    for (const payload of payloads) {
      const blocks = renderSafePlainMarkdown(payload);
      expect(blocks.length).toBeGreaterThan(0);
    }
    const elapsedMs = performance.now() - start;
    expect(elapsedMs).toBeLessThan(250);
  });

  it('parses headings, paragraphs, unordered lists, fenced code blocks, and inline code', () => {
    const md = [
      '# Maintenance Notes',
      '## Touch Ring Check',
      'Check **Sensor B4** with `diag-mode` before reporting.',
      '',
      '- Button 3 microswitch replaced',
      '* Screen cleaned with microfiber',
      '',
      '```txt',
      '<script>literal code block</script>',
      '```',
    ].join('\n');

    const blocks = renderSafePlainMarkdown(md);
    expect(blocks.map((b) => b.type)).toEqual([
      'heading',
      'heading',
      'paragraph',
      'list',
      'codeblock',
    ]);

    if (blocks[0].type === 'heading') {
      expect(blocks[0].level).toBe(1);
    }
    if (blocks[3].type === 'list') {
      expect(blocks[3].items).toHaveLength(2);
    }
    if (blocks[4].type === 'codeblock') {
      expect(blocks[4].language).toBe('txt');
      expect(blocks[4].code).toBe('<script>literal code block</script>');
    }
  });

  it('renders SafeMarkdownBody with zero script/img injection and normalized safe external link attributes', () => {
    const { container } = render(
      createElement(SafeMarkdownBody, {
        content:
          '<script>alert(1)</script> <img src=x onerror=alert(2)> [click](javascript:alert(3)) [logout](https:/auth/logout) [RHYVIA](HTTPS://RHYVIA.EXAMPLE/map)',
      })
    );

    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('img')).toBeNull();

    const links = container.querySelectorAll('a');
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAttribute('href', 'https://rhyvia.example/map');
    expect(links[0]).toHaveAttribute('target', '_blank');
    expect(links[0]).toHaveAttribute('rel', 'noopener noreferrer nofollow');

    expect(screen.getByText(/<script>alert\(1\)<\/script>/)).toBeInTheDocument();
    expect(screen.getByText(/click/)).toBeInTheDocument();
  });
});
