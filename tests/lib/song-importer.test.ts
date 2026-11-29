import { describe, it, expect } from 'vitest';
import {
  MAX_RAW_CHARTS_PER_SONG,
  MAX_SONGS_PER_IMPORT,
  parseArcadeSongsJson,
} from '@/lib/songs/importer';
import { MAX_LEVEL_FILTER, parseSongSearchParams } from '@/lib/data/songs';

describe('parseArcadeSongsJson', () => {
  it('normalizes arcade-songs.zetaraku.dev / DPData style payload with charts, genre, artist, and releaseDate', () => {
    const sample = {
      songs: [
        {
          songId: 'maimai-001',
          category: 'ORIGINAL',
          title: 'PANDORA PARADOXXX',
          artist: '削除',
          bpm: 150,
          version: 'maimai FiNALE',
          releaseDate: '2019-06-27',
          imageName: 'pandora_paradoxxx.png',
          sheets: [
            {
              type: 'std',
              difficulty: 'master',
              level: '14+',
              internalLevelValue: 14.9,
              noteDesigner: '某S氏',
              noteCounts: { total: 1234 },
            },
            {
              type: 'std',
              difficulty: 'remaster',
              level: '15',
              internalLevelValue: 15.0,
            },
          ],
        },
      ],
    };

    const res = parseArcadeSongsJson(sample, 'game-uuid-1');
    expect(res.errors).toEqual([]);
    expect(res.duplicateCount).toBe(0);
    expect(res.valid).toHaveLength(1);
    expect(res.valid[0]).toMatchObject({
      gameId: 'game-uuid-1',
      externalId: 'maimai-001',
      title: 'PANDORA PARADOXXX',
      artist: '削除',
      genre: 'ORIGINAL',
      bpmText: '150',
      versionAdded: 'maimai FiNALE',
      releaseDate: '2019-06-27',
      jacketUrl: null,
      youtubeUrl: null,
    });
    expect(res.valid[0].charts).toHaveLength(2);
    expect(res.valid[0].charts[0]).toMatchObject({
      chartType: 'STD',
      difficulty: 'MASTER',
      levelDisplay: '14+',
      levelValue: 14.9,
      noteDesigner: '某S氏',
      totalNotes: 1234,
    });
    expect(res.valid[0].charts[1]).toMatchObject({
      chartType: 'STD',
      difficulty: 'REMASTER',
      levelDisplay: '15',
      levelValue: 15.0,
    });
  });

  it('normalizes RHYVIA native format as both wrapped object and top-level array', () => {
    const nativeArray = [
      {
        externalId: 'sdvx-99',
        title: '☆*:.｡. o(≧▽≦)o .｡.:*☆',
        artist: 'Camellia',
        genre: 'FLOOR',
        bpmText: '185-220',
        versionAdded: 'EXCEED GEAR',
        releaseDate: '2024-03-14',
        jacketUrl: 'https://cdn.example.com/jackets/sdvx-99.png',
        youtubeUrl: 'https://youtu.be/dQw4w9WgXcQ?t=42',
        charts: [
          {
            chartType: 'STD',
            difficulty: 'MXM',
            levelDisplay: '19',
            noteDesigner: 'PHQUASE',
            totalNotes: '2450',
          },
          {
            chartType: 'STD',
            difficulty: 'EXH',
            levelDisplay: '16+',
          },
        ],
      },
    ];

    const res = parseArcadeSongsJson(nativeArray, 'game-sdvx');
    expect(res.errors).toEqual([]);
    expect(res.valid).toHaveLength(1);
    expect(res.valid[0]).toMatchObject({
      gameId: 'game-sdvx',
      externalId: 'sdvx-99',
      title: '☆*:.｡. o(≧▽≦)o .｡.:*☆',
      bpmText: '185-220',
      versionAdded: 'EXCEED GEAR',
      releaseDate: '2024-03-14',
      jacketUrl: 'https://cdn.example.com/jackets/sdvx-99.png',
      youtubeUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42',
    });
    expect(res.valid[0].charts[0].levelValue).toBe(19);
    expect(res.valid[0].charts[0].totalNotes).toBe(2450);
    expect(res.valid[0].charts[1].levelValue).toBe(16.7);
  });

  it('deduplicates duplicate externalId songs and duplicate (chartType, difficulty) charts safely', () => {
    const payload = {
      songs: [
        {
          songId: 'dup-1',
          category: 'POPS',
          title: 'Old Title',
          artist: 'Artist A',
          sheets: [
            { type: 'dx', difficulty: 'master', level: '13', internalLevelValue: 13.1 },
            { type: 'DX', difficulty: 'MASTER', level: '13+', internalLevelValue: 13.8 },
          ],
        },
        {
          songId: 'dup-1',
          category: 'POPS',
          title: 'Updated Title',
          artist: 'Artist A',
          sheets: [
            { type: 'dx', difficulty: 'master', level: '13+', internalLevelValue: 13.9 },
            { type: 'DX', difficulty: 'MASTER', level: '14', internalLevelValue: 14.0 },
          ],
        },
        {
          category: 'VARIETY',
          title: 'No External ID',
          artist: 'Composer',
          sheets: [{ type: 'std', difficulty: 'expert', level: '11' }],
        },
        {
          category: 'VARIETY',
          title: 'no external id',
          artist: 'composer',
          sheets: [{ type: 'std', difficulty: 'expert', level: '12' }],
        },
      ],
    };

    const res = parseArcadeSongsJson(payload, 'game-uuid-1');
    expect(res.errors).toEqual([]);
    expect(res.duplicateCount).toBe(2);
    expect(res.valid).toHaveLength(2);
    expect(res.valid[0].title).toBe('Updated Title');
    expect(res.valid[0].charts).toHaveLength(1);
    expect(res.valid[0].charts[0]).toMatchObject({
      chartType: 'DX',
      difficulty: 'MASTER',
      levelDisplay: '14',
      levelValue: 14.0,
    });
    expect(res.valid[1].charts[0].levelDisplay).toBe('12');
  });

  it('collects row-level errors without aborting valid rows', () => {
    const res = parseArcadeSongsJson(
      {
        songs: [
          { title: '' },
          {
            songId: 'ok-1',
            category: 'ORIGINAL',
            title: 'Altale',
            artist: 'Sakuzyo',
            sheets: [{ type: 'dx', difficulty: 'master', level: '13+' }],
          },
          {
            songId: 'bad-charts',
            category: 'ORIGINAL',
            title: 'No Charts Song',
            artist: 'Someone',
            sheets: [],
          },
        ],
      },
      'game-uuid-1'
    );

    expect(res.valid).toHaveLength(1);
    expect(res.valid[0].title).toBe('Altale');
    expect(res.errors).toHaveLength(2);
    expect(res.errors.map((e) => e.index)).toEqual([0, 2]);
  });

  it('rejects oversized payloads exceeding 5,000 songs', () => {
    const oversized = Array.from({ length: MAX_SONGS_PER_IMPORT + 1 }, (_, i) => ({
      title: `Song ${i}`,
      artist: 'Artist',
      genre: 'ORIGINAL',
      charts: [{ difficulty: 'MASTER', levelDisplay: '13' }],
    }));

    const res = parseArcadeSongsJson({ songs: oversized }, 'game-uuid-1');
    expect(res.valid).toHaveLength(0);
    expect(res.errors).toHaveLength(1);
    expect(res.errors[0].message).toMatch(/5,000|5000/);
  });

  it('rejects malicious javascript: URLs and non-YouTube URLs in song and chart fields', () => {
    const res = parseArcadeSongsJson(
      {
        songs: [
          {
            title: 'Bad YT Song',
            artist: 'Artist',
            genre: 'ORIGINAL',
            youtubeUrl: 'javascript:alert(1)',
            charts: [{ difficulty: 'MASTER', levelDisplay: '13' }],
          },
          {
            title: 'Bad Jacket Song',
            artist: 'Artist',
            genre: 'ORIGINAL',
            jacketUrl: 'javascript:alert(2)',
            charts: [{ difficulty: 'MASTER', levelDisplay: '13' }],
          },
          {
            title: 'Bad Chart YT Song',
            artist: 'Artist',
            genre: 'ORIGINAL',
            charts: [
              {
                difficulty: 'MASTER',
                levelDisplay: '13',
                youtubeUrl: 'https://evil.example/watch?v=dQw4w9WgXcQ',
              },
            ],
          },
        ],
      },
      'game-uuid-1'
    );

    expect(res.valid).toHaveLength(0);
    expect(res.errors).toHaveLength(3);
  });

  it('rejects impossible calendar dates such as 2026-02-31', () => {
    const res = parseArcadeSongsJson(
      {
        songs: [
          {
            title: 'Impossible Date Song',
            artist: 'Artist',
            genre: 'ORIGINAL',
            releaseDate: '2026-02-31',
            charts: [{ difficulty: 'MASTER', levelDisplay: '13' }],
          },
        ],
      },
      'game-uuid-1'
    );

    expect(res.valid).toHaveLength(0);
    expect(res.errors).toHaveLength(1);
    expect(res.errors[0].message).toMatch(/date/i);
  });

  it('safely rejects non-primitive totalNotes payloads without throwing TypeError', () => {
    const res = parseArcadeSongsJson(
      {
        songs: [
          {
            title: 'Poisoned Object Notes',
            artist: 'Artist',
            genre: 'ORIGINAL',
            charts: [
              {
                difficulty: 'MASTER',
                levelDisplay: '13',
                totalNotes: { toString: null, valueOf: null },
              },
            ],
          },
          {
            title: 'Boolean Notes',
            artist: 'Artist',
            genre: 'ORIGINAL',
            charts: [
              {
                difficulty: 'MASTER',
                levelDisplay: '13',
                totalNotes: true,
              },
            ],
          },
          {
            title: 'Array Notes',
            artist: 'Artist',
            genre: 'ORIGINAL',
            charts: [
              {
                difficulty: 'MASTER',
                levelDisplay: '13',
                totalNotes: [500],
              },
            ],
          },
        ],
      },
      'game-uuid-1'
    );

    expect(res.valid).toHaveLength(0);
    expect(res.errors).toHaveLength(3);
    for (const err of res.errors) {
      expect(err.message).toMatch(/totalNotes/i);
    }
  });

  it('rejects NUL bytes in imported song and chart string fields', () => {
    const res = parseArcadeSongsJson(
      {
        songs: [
          {
            title: 'Null\u0000Title',
            artist: 'Artist',
            genre: 'ORIGINAL',
            charts: [{ difficulty: 'MASTER', levelDisplay: '13' }],
          },
          {
            title: 'Clean Title',
            artist: 'Artist',
            genre: 'ORIGINAL',
            charts: [
              {
                difficulty: 'MASTER',
                levelDisplay: '13',
                noteDesigner: 'Chart\u0000Maker',
              },
            ],
          },
        ],
      },
      'game-uuid-1'
    );

    expect(res.valid).toHaveLength(0);
    expect(res.errors).toHaveLength(2);
  });

  it('rejects songs whose raw charts array exceeds the pre-loop cap', () => {
    const tooManyCharts = Array.from({ length: MAX_RAW_CHARTS_PER_SONG + 1 }, () => ({
      chartType: 'DX',
      difficulty: 'MASTER',
      levelDisplay: '13',
    }));

    const res = parseArcadeSongsJson(
      {
        songs: [
          {
            title: 'Oversized Charts Song',
            artist: 'Artist',
            genre: 'ORIGINAL',
            charts: tooManyCharts,
          },
        ],
      },
      'game-uuid-1'
    );

    expect(res.valid).toHaveLength(0);
    expect(res.errors).toHaveLength(1);
    expect(res.errors[0].message).toMatch(/raw chart entries/i);
  });
});

describe('parseSongSearchParams', () => {
  it('parses valid filters, swaps inverted level bounds, honors MAX_LEVEL_FILTER=50, and rejects out-of-range numbers', () => {
    expect(MAX_LEVEL_FILTER).toBe(50);

    const ok = parseSongSearchParams(
      new URLSearchParams({
        game: 'maimai-dx',
        q: 'PANDORA',
        genre: 'ORIGINAL',
        difficulty: 'master',
        minLevel: '14.5',
        maxLevel: '12',
        version: 'PRiSM',
        sort: 'level_desc',
        page: '2',
        limit: '50',
      })
    );

    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.data).toEqual({
        game: 'maimai-dx',
        q: 'PANDORA',
        genre: 'ORIGINAL',
        difficulty: 'MASTER',
        minLevel: 12,
        maxLevel: 14.5,
        version: 'PRiSM',
        sort: 'level_desc',
        page: 2,
        limit: 50,
      });
    }

    const highValid = parseSongSearchParams(new URLSearchParams({ maxLevel: '50' }));
    expect(highValid.ok).toBe(true);

    const badLevel = parseSongSearchParams(new URLSearchParams({ minLevel: '51' }));
    expect(badLevel.ok).toBe(false);

    const badPage = parseSongSearchParams(new URLSearchParams({ page: '0' }));
    expect(badPage.ok).toBe(false);
  });
});
