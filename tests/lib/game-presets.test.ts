import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  formatSampleImportJson,
  GAME_SONG_PRESETS,
  getGameSongPreset,
} from '@/lib/songs/game-presets';
import { parseArcadeSongsJson } from '@/lib/songs/importer';

const SEED_SQL_PATH = path.resolve(process.cwd(), 'supabase/seed.sql');

function extractSeededGameSlugs(): string[] {
  const sql = fs.readFileSync(SEED_SQL_PATH, 'utf8');
  const gamesBlock = sql.split('INSERT INTO public.forum_categories')[0] ?? sql;
  const matches = [...gamesBlock.matchAll(/\(\s*'([a-z0-9-]+)'\s*,/g)];
  return matches.map((m) => m[1]);
}

describe('Per-game song import & add-song presets', () => {
  it('covers all 14 canonical rhythm games seeded in supabase/seed.sql', () => {
    const seededSlugs = extractSeededGameSlugs();
    expect(seededSlugs).toHaveLength(14);
    for (const slug of seededSlugs) {
      expect(GAME_SONG_PRESETS[slug], `Missing song preset for ${slug}`).toBeDefined();
      expect(getGameSongPreset(slug).slug).toBe(slug);
    }
  });

  it('produces valid, zero-error arcade-songs JSON payloads accepted by parseArcadeSongsJson for every game', () => {
    const seededSlugs = extractSeededGameSlugs();
    for (const slug of seededSlugs) {
      const preset = getGameSongPreset(slug);
      const rawJson = formatSampleImportJson(preset, true);
      const parsed = JSON.parse(rawJson);
      const result = parseArcadeSongsJson(parsed, `game-${slug}`);

      expect(result.errors, `Preset for ${slug} failed importer validation`).toEqual([]);
      expect(result.duplicateCount).toBe(0);
      expect(result.valid).toHaveLength(1);
      expect(result.valid[0].charts.length).toBe(preset.sampleSong.sheets.length);
      expect(result.valid[0].charts.length).toBeGreaterThanOrEqual(2);
      expect(preset.chartTypes.length).toBeGreaterThanOrEqual(1);
      expect(preset.difficulties.length).toBeGreaterThanOrEqual(2);
    }
  });

  it('falls back cleanly for custom/unknown game slugs', () => {
    const fallback = getGameSongPreset('custom-indie-rhythm');
    expect(fallback.slug).toBe('default');
    const result = parseArcadeSongsJson(JSON.parse(formatSampleImportJson(fallback)), 'game-custom');
    expect(result.errors).toEqual([]);
    expect(result.valid).toHaveLength(1);
  });
});
