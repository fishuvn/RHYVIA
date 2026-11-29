import { describe, it, expect } from 'vitest';
import {
  buildYoutubeGameplaySearchUrl,
  sanitizeCuratedYoutubeUrl,
  parseLevelValue,
} from '@/lib/songs/youtube';

describe('song youtube & level helpers', () => {
  it('encodes unicode and symbol-heavy titles into YouTube search URLs', () => {
    const url = buildYoutubeGameplaySearchUrl({
      gameName: 'maimai DX',
      title: '☆*:.｡. o(≧▽≦)o .｡.:*☆',
      difficulty: 'MASTER',
      chartType: 'DX',
    });
    expect(url.startsWith('https://www.youtube.com/results?search_query=')).toBe(true);
    const q = new URL(url).searchParams.get('search_query');
    expect(q).toBe('maimai DX ☆*:.｡. o(≧▽≦)o .｡.:*☆ MASTER DX gameplay');
  });

  it('handles special characters and omits empty optional segments', () => {
    const url = buildYoutubeGameplaySearchUrl({
      gameName: 'SOUND VOLTEX',
      title: '†Яiпity† & #1',
    });
    const q = new URL(url).searchParams.get('search_query');
    expect(q).toBe('SOUND VOLTEX †Яiпity† & #1 gameplay');
  });

  it('canonicalizes valid https YouTube links, preserves validated integer t, and rejects unsafe or custom-port URLs', () => {
    expect(sanitizeCuratedYoutubeUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toBe(
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
    );
    expect(sanitizeCuratedYoutubeUrl('https://youtu.be/dQw4w9WgXcQ')).toBe(
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
    );
    expect(sanitizeCuratedYoutubeUrl('https://m.youtube.com/watch?v=dQw4w9WgXcQ&list=PL123&t=95')).toBe(
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=95'
    );
    expect(sanitizeCuratedYoutubeUrl('https://www.youtube.com/shorts/dQw4w9WgXcQ?feature=share')).toBe(
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
    );
    expect(sanitizeCuratedYoutubeUrl('https://youtu.be/dQw4w9WgXcQ?t=notanumber')).toBe(
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
    );
    // Reject unsafe schemes, non-default ports, credentials, and lookalike hosts
    expect(sanitizeCuratedYoutubeUrl('https://www.youtube.com:8443/watch?v=dQw4w9WgXcQ')).toBeNull();
    expect(sanitizeCuratedYoutubeUrl('https://youtu.be:444/dQw4w9WgXcQ')).toBeNull();
    expect(sanitizeCuratedYoutubeUrl('javascript:alert(1)')).toBeNull();
    expect(sanitizeCuratedYoutubeUrl('data:text/html,<script>alert(1)</script>')).toBeNull();
    expect(sanitizeCuratedYoutubeUrl('http://www.youtube.com/watch?v=dQw4w9WgXcQ')).toBeNull();
    expect(sanitizeCuratedYoutubeUrl('https://evil.example/watch?v=dQw4w9WgXcQ')).toBeNull();
    expect(sanitizeCuratedYoutubeUrl('https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ')).toBeNull();
    expect(sanitizeCuratedYoutubeUrl('https://user:pass@www.youtube.com/watch?v=dQw4w9WgXcQ')).toBeNull();
    expect(sanitizeCuratedYoutubeUrl('')).toBeNull();
    expect(sanitizeCuratedYoutubeUrl(null)).toBeNull();
  });

  it('parses plus-tier and decimal difficulty display strings into numeric values', () => {
    expect(parseLevelValue('13+')).toBe(13.7);
    expect(parseLevelValue('14')).toBe(14.0);
    expect(parseLevelValue('18')).toBe(18.0);
    expect(parseLevelValue('14.9')).toBe(14.9);
    expect(parseLevelValue('?')).toBeNull();
    expect(parseLevelValue('')).toBeNull();
    expect(parseLevelValue('-1')).toBeNull();
  });
});
