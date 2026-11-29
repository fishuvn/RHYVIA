import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { SongCard } from '@/components/songs/SongCard';
import { SongBrowser } from '@/components/songs/SongBrowser';
import { CANONICAL_RHYTHM_GAMES } from '@/lib/data/games-catalog';
import { defaultSongSearchParams } from '@/lib/data/songs';
import type { SearchSongRow } from '@/lib/types/database';

const SAMPLE_SONG: SearchSongRow = {
  id: 'song-1',
  game_id: 'game-1',
  game_slug: 'maimai-dx',
  game_name: 'maimai DX',
  external_id: 'maimai-001',
  title: '☆*:.｡. o(≧▽≦)o .｡.:*☆',
  artist: '削除 / Sakuzyo',
  genre: 'ORIGINAL',
  bpm_text: '180',
  version_added: 'maimai DX PRiSM',
  release_date: '2024-09-12',
  jacket_url: null,
  youtube_url: 'https://youtu.be/dQw4w9WgXcQ',
  is_locked: false,
  charts: [
    {
      id: 'chart-1',
      chart_type: 'DX',
      difficulty: 'EXPERT',
      level_display: '12+',
      level_value: 12.7,
      note_designer: '譜面-100号',
      total_notes: 820,
      youtube_url: null,
    },
    {
      id: 'chart-2',
      chart_type: 'DX',
      difficulty: 'MASTER',
      level_display: '14+',
      level_value: 14.8,
      note_designer: '某S氏',
      total_notes: 1180,
      youtube_url: 'javascript:alert(1)',
    },
  ],
  max_level: 14.8,
  min_level: 12.7,
  total_count: 1,
};

describe('SongCard', () => {
  it('renders song metadata, release date, difficulty badges, accessible chart toggle, and safe YouTube gameplay search links for unicode titles', () => {
    render(<SongCard song={SAMPLE_SONG} showGameBadge={true} />);

    expect(screen.getByRole('heading', { name: '☆*:.｡. o(≧▽≦)o .｡.:*☆' })).toBeInTheDocument();
    expect(screen.getByText('削除 / Sakuzyo')).toBeInTheDocument();
    expect(screen.getByText('ORIGINAL')).toBeInTheDocument();
    expect(screen.getByText('maimai DX')).toBeInTheDocument();
    expect(screen.getByText('Added 2024-09-12')).toBeInTheDocument();
    expect(screen.getByText('maimai DX PRiSM')).toBeInTheDocument();
    expect(screen.getByText('BPM 180')).toBeInTheDocument();

    // Accessible chart toggle button linked to panel via aria-controls
    const toggleBtn = screen.getByRole('button', {
      name: /hide charts for ☆\*:\.｡\. o\(≧▽≦\)o \.｡\.:\*☆/i,
    });
    expect(toggleBtn).toHaveAttribute('aria-expanded', 'true');
    const controlledId = toggleBtn.getAttribute('aria-controls');
    expect(controlledId).toBeTruthy();
    expect(document.getElementById(controlledId!)).not.toBeNull();

    // Difficulty badges and level values
    expect(screen.getByText('EXPERT')).toBeInTheDocument();
    expect(screen.getByText('12+')).toBeInTheDocument();
    expect(screen.getByText('(12.7)')).toBeInTheDocument();
    expect(screen.getByText('MASTER')).toBeInTheDocument();
    expect(screen.getByText('14+')).toBeInTheDocument();
    expect(screen.getByText('(14.8)')).toBeInTheDocument();

    // Deterministic YouTube gameplay search links for every chart
    const searchLinks = screen.getAllByRole('link', { name: /youtube gameplay/i });
    expect(searchLinks.length).toBe(2);
    for (const link of searchLinks) {
      const href = link.getAttribute('href') ?? '';
      expect(href.startsWith('https://www.youtube.com/results?search_query=')).toBe(true);
      expect(link).toHaveAttribute('target', '_blank');
      expect(link).toHaveAttribute('rel', 'noopener noreferrer');
      const decodedQuery = new URL(href).searchParams.get('search_query') ?? '';
      expect(decodedQuery).toContain('☆*:.｡. o(≧▽≦)o .｡.:*☆');
      expect(decodedQuery).toContain('maimai DX');
    }

    // Curated YouTube link falls back safely and NEVER renders javascript: URLs
    const allLinks = screen.getAllByRole('link');
    for (const link of allLinks) {
      const href = link.getAttribute('href') ?? '';
      expect(href.toLowerCase()).not.toContain('javascript:');
    }

    // Chart 1 inherits the valid song-level curated YouTube URL canonicalized
    const curatedLinks = screen.getAllByRole('link', { name: /watch video/i });
    expect(curatedLinks.length).toBeGreaterThanOrEqual(1);
    expect(curatedLinks[0]).toHaveAttribute(
      'href',
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
    );
  });

  it('renders both curated Watch video and YouTube gameplay search links when song has zero charts', () => {
    render(<SongCard song={{ ...SAMPLE_SONG, charts: [] }} />);

    const watchLink = screen.getByRole('link', { name: /watch video for/i });
    expect(watchLink).toHaveAttribute('href', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    expect(watchLink).toHaveAttribute('target', '_blank');
    expect(watchLink).toHaveAttribute('rel', 'noopener noreferrer');

    const searchLink = screen.getByRole('link', { name: /search youtube gameplay for/i });
    expect(searchLink.getAttribute('href')).toMatch(
      /^https:\/\/www\.youtube\.com\/results\?search_query=/
    );
  });
});

describe('SongBrowser', () => {
  it('renders honest empty state linking to /mod?tab=songs and displays game switcher pills', () => {
    render(
      <SongBrowser
        games={[...CANONICAL_RHYTHM_GAMES]}
        initialParams={defaultSongSearchParams()}
        initialResult={{
          songs: [],
          totalCount: 0,
          page: 1,
          limit: 24,
          totalPages: 0,
          configured: false,
        }}
        initialFacets={{ genres: [], versions: [] }}
        canManageSongs={true}
      />
    );

    expect(screen.getByRole('heading', { name: /song & chart database/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'All Games' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'maimai DX' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'SDVX' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /open song importer/i })).toHaveAttribute(
      'href',
      '/mod?tab=songs'
    );
  });

  it('maintains valid h1 -> h2 -> h3 heading hierarchy when songs are rendered', () => {
    render(
      <SongBrowser
        games={[...CANONICAL_RHYTHM_GAMES]}
        initialParams={defaultSongSearchParams()}
        initialResult={{
          songs: [SAMPLE_SONG],
          totalCount: 1,
          page: 1,
          limit: 24,
          totalPages: 1,
          configured: true,
        }}
        initialFacets={{ genres: ['ORIGINAL'], versions: ['maimai DX PRiSM'] }}
        canManageSongs={false}
      />
    );

    expect(screen.getByRole('heading', { level: 1, name: /song & chart database/i })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: /matching songs/i })).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { level: 3, name: '☆*:.｡. o(≧▽≦)o .｡.:*☆' })
    ).toBeInTheDocument();
  });
});
