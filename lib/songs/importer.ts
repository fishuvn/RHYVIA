import { z } from 'zod';
import { parseLevelValue, sanitizeCuratedYoutubeUrl } from '@/lib/songs/youtube';

export const MAX_SONGS_PER_IMPORT = 5000;
export const MAX_CHARTS_PER_SONG = 30;
export const MAX_RAW_CHARTS_PER_SONG = MAX_CHARTS_PER_SONG * 2;

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const SCHEME_PREFIX_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const UNSIGNED_INT_RE = /^\d+$/;

export interface NormalizedChartImport {
  chartType: string;
  difficulty: string;
  levelDisplay: string;
  levelValue: number | null;
  noteDesigner: string | null;
  totalNotes: number | null;
  youtubeUrl: string | null;
}

export interface NormalizedSongImport {
  gameId: string;
  externalId: string | null;
  title: string;
  artist: string;
  genre: string;
  bpmText: string | null;
  versionAdded: string | null;
  releaseDate: string | null;
  jacketUrl: string | null;
  youtubeUrl: string | null;
  charts: NormalizedChartImport[];
}

export interface SongImportError {
  index: number;
  message: string;
}

export interface SongImportResult {
  valid: NormalizedSongImport[];
  errors: SongImportError[];
  duplicateCount: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasNulByte(value: string): boolean {
  return value.includes('\u0000');
}

const noNulString = (max: number, minMessage?: string) => {
  let schema = z.string().trim();
  if (minMessage) {
    schema = schema.min(1, minMessage);
  }
  return schema.max(max).refine((val) => !hasNulByte(val), {
    message: 'Field must not contain NUL bytes.',
  });
};

function isRealCalendarDate(value: string): boolean {
  const match = value.match(ISO_DATE_RE);
  if (!match) {
    return false;
  }
  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  const day = Number.parseInt(match[3], 10);
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

function isSafeHttpsUrl(raw: string): boolean {
  if (raw.length > 500 || /\s/.test(raw) || hasNulByte(raw)) {
    return false;
  }
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:') {
      return false;
    }
    if (parsed.username || parsed.password) {
      return false;
    }
    return /^https:\/\/[^\s/@]+(?:\/[^\s]*)?$/i.test(raw);
  } catch {
    return false;
  }
}

function coerceOptionalText(value: unknown): string | null | undefined {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value === 'string') {
    if (hasNulByte(value)) {
      return undefined;
    }
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return undefined;
}

function parseExplicitLevelValue(
  raw: unknown
): { ok: true; value: number | null } | { ok: false; message: string } {
  if (raw === undefined || raw === null || raw === '') {
    return { ok: true, value: null };
  }
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw < 0 || raw > 99.9) {
      return { ok: false, message: 'Chart levelValue must be between 0 and 99.9.' };
    }
    return { ok: true, value: Math.round(raw * 10) / 10 };
  }
  if (typeof raw === 'string') {
    if (hasNulByte(raw)) {
      return { ok: false, message: 'Chart levelValue must not contain NUL bytes.' };
    }
    const trimmed = raw.trim();
    if (!trimmed) {
      return { ok: true, value: null };
    }
    const parsed = parseLevelValue(trimmed);
    if (parsed === null) {
      return { ok: false, message: `Invalid chart levelValue "${trimmed}".` };
    }
    return { ok: true, value: parsed };
  }
  return { ok: false, message: 'Chart levelValue must be a number or level string.' };
}

function parseOptionalTotalNotes(
  raw: Record<string, unknown>
): { ok: true; value: number | null } | { ok: false; message: string } {
  let candidate: unknown = raw.totalNotes ?? raw.total_notes;
  if (candidate === undefined && isRecord(raw.noteCounts)) {
    candidate = raw.noteCounts.total;
  }
  if (candidate === undefined || candidate === null) {
    return { ok: true, value: null };
  }
  if (typeof candidate === 'number') {
    if (!Number.isInteger(candidate) || candidate < 0 || candidate > 100000) {
      return { ok: false, message: 'Chart totalNotes must be an integer between 0 and 100000.' };
    }
    return { ok: true, value: candidate };
  }
  if (typeof candidate === 'string') {
    if (hasNulByte(candidate)) {
      return { ok: false, message: 'Chart totalNotes must not contain NUL bytes.' };
    }
    const trimmed = candidate.trim();
    if (!trimmed) {
      return { ok: true, value: null };
    }
    if (!UNSIGNED_INT_RE.test(trimmed)) {
      return { ok: false, message: 'Chart totalNotes must be an integer between 0 and 100000.' };
    }
    const num = Number.parseInt(trimmed, 10);
    if (!Number.isSafeInteger(num) || num > 100000) {
      return { ok: false, message: 'Chart totalNotes must be an integer between 0 and 100000.' };
    }
    return { ok: true, value: num };
  }
  return { ok: false, message: 'Chart totalNotes must be an integer between 0 and 100000.' };
}

const normalizedChartSchema = z.object({
  chartType: noNulString(24, 'Chart type is required.'),
  difficulty: noNulString(32, 'Chart difficulty is required.'),
  levelDisplay: noNulString(16, 'Chart level is required.'),
  levelValue: z.number().finite().min(0).max(99.9).nullable(),
  noteDesigner: noNulString(120).nullable(),
  totalNotes: z.number().int().min(0).max(100000).nullable(),
  youtubeUrl: noNulString(500).nullable(),
});

const normalizedSongSchema = z.object({
  gameId: noNulString(120, 'gameId is required.'),
  externalId: noNulString(120, 'externalId cannot be empty.').nullable(),
  title: noNulString(250, 'Song title is required.'),
  artist: noNulString(250, 'Song artist is required.'),
  genre: noNulString(100, 'Song genre/category is required.'),
  bpmText: noNulString(40).nullable(),
  versionAdded: noNulString(100).nullable(),
  releaseDate: z
    .string()
    .trim()
    .refine((val) => !hasNulByte(val), { message: 'Release date must not contain NUL bytes.' })
    .refine((val) => ISO_DATE_RE.test(val), { message: 'Release date must use YYYY-MM-DD format.' })
    .refine(isRealCalendarDate, {
      message: 'Release date must be a real calendar date.',
    })
    .nullable(),
  jacketUrl: noNulString(500).nullable(),
  youtubeUrl: noNulString(500).nullable(),
  charts: z
    .array(normalizedChartSchema)
    .min(1, 'At least one chart is required.')
    .max(MAX_CHARTS_PER_SONG, `At most ${MAX_CHARTS_PER_SONG} charts per song are allowed.`),
});

function formatZodIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const path = issue.path.length > 0 ? `${issue.path.join('.')}: ` : '';
      return `${path}${issue.message}`;
    })
    .join('; ');
}

function resolveJacketUrl(
  raw: Record<string, unknown>
): { ok: true; value: string | null } | { ok: false; message: string } {
  const explicit = raw.jacketUrl ?? raw.jacket_url ?? raw.imageUrl ?? raw.image_url;
  if (explicit !== undefined && explicit !== null && explicit !== '') {
    if (typeof explicit !== 'string' || hasNulByte(explicit)) {
      return { ok: false, message: 'jacketUrl must be an https:// URL string.' };
    }
    const trimmed = explicit.trim();
    if (!trimmed) {
      return { ok: true, value: null };
    }
    if (!isSafeHttpsUrl(trimmed)) {
      return { ok: false, message: 'jacketUrl must be a safe https:// URL without credentials.' };
    }
    return { ok: true, value: trimmed };
  }

  // arcade-songs.zetaraku.dev / DPData often provides bare filenames in `imageName`
  const imageName = raw.imageName ?? raw.image_name;
  if (typeof imageName === 'string') {
    if (hasNulByte(imageName)) {
      return { ok: false, message: 'imageName must not contain NUL bytes.' };
    }
    const trimmed = imageName.trim();
    if (!trimmed) {
      return { ok: true, value: null };
    }
    if (SCHEME_PREFIX_RE.test(trimmed) || trimmed.startsWith('//')) {
      if (!isSafeHttpsUrl(trimmed)) {
        return { ok: false, message: 'imageName URL must be a safe https:// URL.' };
      }
      return { ok: true, value: trimmed };
    }
    // Relative asset filename (e.g. "pandora.png") has no host; omit rather than failing import
    return { ok: true, value: null };
  }

  return { ok: true, value: null };
}

function resolveYoutubeUrl(
  rawValue: unknown,
  fieldName: string
): { ok: true; value: string | null } | { ok: false; message: string } {
  if (rawValue === undefined || rawValue === null || rawValue === '') {
    return { ok: true, value: null };
  }
  if (typeof rawValue !== 'string' || hasNulByte(rawValue)) {
    return { ok: false, message: `${fieldName} must be a valid https:// YouTube URL.` };
  }
  const trimmed = rawValue.trim();
  if (!trimmed) {
    return { ok: true, value: null };
  }
  const canonical = sanitizeCuratedYoutubeUrl(trimmed);
  if (!canonical) {
    return {
      ok: false,
      message: `${fieldName} must be a valid https://www.youtube.com or https://youtu.be video URL.`,
    };
  }
  return { ok: true, value: canonical };
}

function normalizeChart(
  rawChart: unknown,
  chartIndex: number
): { ok: true; value: NormalizedChartImport } | { ok: false; message: string } {
  if (!isRecord(rawChart)) {
    return { ok: false, message: `Chart #${chartIndex + 1} must be an object.` };
  }

  const rawType = coerceOptionalText(rawChart.chartType ?? rawChart.chart_type ?? rawChart.type);
  if (rawType === undefined) {
    return { ok: false, message: `Chart #${chartIndex + 1} has an invalid chartType.` };
  }
  const chartType = (rawType ?? 'STD').toUpperCase();

  const rawDifficulty = coerceOptionalText(rawChart.difficulty);
  if (rawDifficulty === undefined) {
    return { ok: false, message: `Chart #${chartIndex + 1} has an invalid difficulty.` };
  }
  if (!rawDifficulty) {
    return { ok: false, message: `Chart #${chartIndex + 1} is missing difficulty.` };
  }
  const difficulty = rawDifficulty.toUpperCase();

  const rawLevelDisplay = coerceOptionalText(
    rawChart.levelDisplay ?? rawChart.level_display ?? rawChart.level
  );
  if (rawLevelDisplay === undefined) {
    return { ok: false, message: `Chart #${chartIndex + 1} has an invalid level.` };
  }
  if (!rawLevelDisplay) {
    return { ok: false, message: `Chart #${chartIndex + 1} is missing level.` };
  }

  const explicitLevel = parseExplicitLevelValue(
    rawChart.levelValue ??
      rawChart.level_value ??
      rawChart.internalLevelValue ??
      rawChart.internalLevel
  );
  if (!explicitLevel.ok) {
    return { ok: false, message: `Chart #${chartIndex + 1}: ${explicitLevel.message}` };
  }
  const levelValue = explicitLevel.value ?? parseLevelValue(rawLevelDisplay);

  const rawNoteDesigner = coerceOptionalText(rawChart.noteDesigner ?? rawChart.note_designer);
  if (rawNoteDesigner === undefined) {
    return { ok: false, message: `Chart #${chartIndex + 1} has an invalid noteDesigner.` };
  }

  const totalNotesRes = parseOptionalTotalNotes(rawChart);
  if (!totalNotesRes.ok) {
    return { ok: false, message: `Chart #${chartIndex + 1}: ${totalNotesRes.message}` };
  }

  const youtubeRes = resolveYoutubeUrl(
    rawChart.youtubeUrl ?? rawChart.youtube_url,
    `charts[${chartIndex}].youtubeUrl`
  );
  if (!youtubeRes.ok) {
    return { ok: false, message: youtubeRes.message };
  }

  const parsed = normalizedChartSchema.safeParse({
    chartType,
    difficulty,
    levelDisplay: rawLevelDisplay,
    levelValue,
    noteDesigner: rawNoteDesigner,
    totalNotes: totalNotesRes.value,
    youtubeUrl: youtubeRes.value,
  });

  if (!parsed.success) {
    return {
      ok: false,
      message: `Chart #${chartIndex + 1}: ${formatZodIssues(parsed.error)}`,
    };
  }

  return { ok: true, value: parsed.data };
}

/**
 * Parses and normalizes bulk rhythm-game song JSON into validated RHYVIA song imports.
 * Supports both:
 *  - `arcade-songs.zetaraku.dev` / DPData format (`{ songs: [{ songId, category, sheets, ... }] }`)
 *  - RHYVIA native format (`{ songs: [...] }` or top-level array `[{ externalId, genre, charts, ... }]`)
 */
export function parseArcadeSongsJson(rawJson: unknown, gameId: string): SongImportResult {
  const cleanGameId = typeof gameId === 'string' ? gameId.trim() : '';
  if (!cleanGameId || hasNulByte(cleanGameId)) {
    return {
      valid: [],
      errors: [{ index: -1, message: 'A valid target gameId is required.' }],
      duplicateCount: 0,
    };
  }

  let rawSongs: unknown[];
  if (Array.isArray(rawJson)) {
    rawSongs = rawJson;
  } else if (isRecord(rawJson) && Array.isArray(rawJson.songs)) {
    rawSongs = rawJson.songs;
  } else {
    return {
      valid: [],
      errors: [
        {
          index: -1,
          message: 'Expected a JSON array of songs or an object containing a "songs" array.',
        },
      ],
      duplicateCount: 0,
    };
  }

  if (rawSongs.length > MAX_SONGS_PER_IMPORT) {
    return {
      valid: [],
      errors: [
        {
          index: -1,
          message: `Import exceeds hard cap of ${MAX_SONGS_PER_IMPORT.toLocaleString('en-US')} songs per batch (received ${rawSongs.length.toLocaleString('en-US')}). Split the payload into smaller batches.`,
        },
      ],
      duplicateCount: 0,
    };
  }

  const valid: NormalizedSongImport[] = [];
  const errors: SongImportError[] = [];
  const songKeyToValidIndex = new Map<string, number>();
  let duplicateCount = 0;

  for (let i = 0; i < rawSongs.length; i++) {
    const raw = rawSongs[i];
    if (!isRecord(raw)) {
      errors.push({ index: i, message: 'Song entry must be a JSON object.' });
      continue;
    }

    const externalId = coerceOptionalText(
      raw.externalId ?? raw.external_id ?? raw.songId ?? raw.id
    );
    if (externalId === undefined) {
      errors.push({ index: i, message: 'externalId/songId must be a valid string or number.' });
      continue;
    }

    if (typeof raw.title === 'string' && hasNulByte(raw.title)) {
      errors.push({ index: i, message: 'title: Field must not contain NUL bytes.' });
      continue;
    }
    if (typeof raw.artist === 'string' && hasNulByte(raw.artist)) {
      errors.push({ index: i, message: 'artist: Field must not contain NUL bytes.' });
      continue;
    }

    const title = typeof raw.title === 'string' ? raw.title.trim() : '';
    const artist = typeof raw.artist === 'string' ? raw.artist.trim() : '';

    const rawGenre = coerceOptionalText(raw.genre ?? raw.category);
    if (rawGenre === undefined) {
      errors.push({ index: i, message: 'genre/category must be a valid string without NUL bytes.' });
      continue;
    }
    const genre = rawGenre ?? '';

    const bpmText = coerceOptionalText(raw.bpmText ?? raw.bpm_text ?? raw.bpm);
    if (bpmText === undefined) {
      errors.push({ index: i, message: 'bpm/bpmText must be a valid string or finite number.' });
      continue;
    }

    const versionAdded = coerceOptionalText(
      raw.versionAdded ?? raw.version_added ?? raw.version
    );
    if (versionAdded === undefined) {
      errors.push({ index: i, message: 'version/versionAdded must be a valid string.' });
      continue;
    }

    const rawReleaseDate = raw.releaseDate ?? raw.release_date;
    let releaseDate: string | null = null;
    if (rawReleaseDate !== undefined && rawReleaseDate !== null && rawReleaseDate !== '') {
      if (typeof rawReleaseDate !== 'string' || hasNulByte(rawReleaseDate)) {
        errors.push({ index: i, message: 'releaseDate must be a YYYY-MM-DD string.' });
        continue;
      }
      releaseDate = rawReleaseDate.trim() || null;
    }

    const jacketRes = resolveJacketUrl(raw);
    if (!jacketRes.ok) {
      errors.push({ index: i, message: jacketRes.message });
      continue;
    }

    const youtubeRes = resolveYoutubeUrl(raw.youtubeUrl ?? raw.youtube_url, 'youtubeUrl');
    if (!youtubeRes.ok) {
      errors.push({ index: i, message: youtubeRes.message });
      continue;
    }

    const rawCharts = raw.charts ?? raw.sheets;
    if (!Array.isArray(rawCharts) || rawCharts.length === 0) {
      errors.push({ index: i, message: 'Song must include a non-empty "charts" or "sheets" array.' });
      continue;
    }

    if (rawCharts.length > MAX_RAW_CHARTS_PER_SONG) {
      errors.push({
        index: i,
        message: `Song exceeds maximum of ${MAX_RAW_CHARTS_PER_SONG} raw chart entries per song (received ${rawCharts.length}).`,
      });
      continue;
    }

    // Normalize and deduplicate charts by (chartType, difficulty) — last-write-wins
    const dedupedCharts: NormalizedChartImport[] = [];
    const chartKeyToIdx = new Map<string, number>();
    let chartError: string | null = null;

    for (let c = 0; c < rawCharts.length; c++) {
      const normalized = normalizeChart(rawCharts[c], c);
      if (!normalized.ok) {
        chartError = normalized.message;
        break;
      }
      const key = `${normalized.value.chartType}\u0000${normalized.value.difficulty}`;
      const existingChartIdx = chartKeyToIdx.get(key);
      if (existingChartIdx !== undefined) {
        dedupedCharts[existingChartIdx] = normalized.value;
      } else {
        chartKeyToIdx.set(key, dedupedCharts.length);
        dedupedCharts.push(normalized.value);
      }
    }

    if (chartError) {
      errors.push({ index: i, message: chartError });
      continue;
    }

    const parsedSong = normalizedSongSchema.safeParse({
      gameId: cleanGameId,
      externalId,
      title,
      artist,
      genre,
      bpmText,
      versionAdded,
      releaseDate,
      jacketUrl: jacketRes.value,
      youtubeUrl: youtubeRes.value,
      charts: dedupedCharts,
    });

    if (!parsedSong.success) {
      errors.push({ index: i, message: formatZodIssues(parsedSong.error) });
      continue;
    }

    const song = parsedSong.data;
    const songKey =
      song.externalId !== null
        ? `ext:${song.externalId}`
        : `ta:${song.title.toLowerCase()}\u0000${song.artist.toLowerCase()}`;

    const existingSongIdx = songKeyToValidIndex.get(songKey);
    if (existingSongIdx !== undefined) {
      duplicateCount += 1;
      valid[existingSongIdx] = song;
    } else {
      songKeyToValidIndex.set(songKey, valid.length);
      valid.push(song);
    }
  }

  return { valid, errors, duplicateCount };
}
