export interface YoutubeSearchParams {
  gameName: string;
  title: string;
  difficulty?: string | null;
  chartType?: string | null;
}

const ALLOWED_YOUTUBE_HOSTS = new Set([
  'www.youtube.com',
  'youtube.com',
  'm.youtube.com',
  'youtu.be',
]);

const YOUTUBE_VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const POSITIVE_INT_RE = /^\d+$/;
const MAX_TIMESTAMP_SECONDS = 86400 * 7;

/**
 * Builds a deterministic, properly URL-encoded YouTube gameplay search URL
 * that preserves Unicode, CJK, and symbol-heavy rhythm game song titles.
 */
export function buildYoutubeGameplaySearchUrl(params: YoutubeSearchParams): string {
  const parts = [
    params.gameName,
    params.title,
    params.difficulty ?? '',
    params.chartType ?? '',
    'gameplay',
  ]
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  const url = new URL('https://www.youtube.com/results');
  url.searchParams.set('search_query', parts.join(' '));
  return url.toString();
}

/**
 * Strictly validates and canonicalizes a curated YouTube URL.
 * Accepts only HTTPS links (default port, no credentials) pointing to canonical
 * YouTube video paths (`youtube.com/watch?v=...`, `/shorts/...`, `/live/...`,
 * `/embed/...`, or `youtu.be/...`), and normalizes them to:
 *   `https://www.youtube.com/watch?v=<videoId>` (plus validated integer `&t=<sec>` if present).
 * Rejects `javascript:`, `data:`, `http:`, custom ports, credentials, and non-YouTube hosts.
 */
export function sanitizeCuratedYoutubeUrl(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') {
    return null;
  }

  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:') {
    return null;
  }

  if (parsed.port !== '') {
    return null;
  }

  if (parsed.username || parsed.password) {
    return null;
  }

  const hostname = parsed.hostname.toLowerCase();
  if (!ALLOWED_YOUTUBE_HOSTS.has(hostname)) {
    return null;
  }

  let videoId: string | null = null;

  if (hostname === 'youtu.be') {
    const id = parsed.pathname.slice(1);
    if (YOUTUBE_VIDEO_ID_RE.test(id)) {
      videoId = id;
    }
  } else if (parsed.pathname === '/watch') {
    const v = parsed.searchParams.get('v');
    if (v && YOUTUBE_VIDEO_ID_RE.test(v)) {
      videoId = v;
    }
  } else {
    const pathMatch = parsed.pathname.match(/^\/(?:shorts|live|embed)\/([A-Za-z0-9_-]{11})\/?$/);
    if (pathMatch) {
      videoId = pathMatch[1];
    }
  }

  if (!videoId) {
    return null;
  }

  const canonical = new URL('https://www.youtube.com/watch');
  canonical.searchParams.set('v', videoId);

  const rawTimestamp = parsed.searchParams.get('t');
  if (rawTimestamp !== null && POSITIVE_INT_RE.test(rawTimestamp)) {
    const seconds = Number.parseInt(rawTimestamp, 10);
    if (Number.isSafeInteger(seconds) && seconds >= 0 && seconds <= MAX_TIMESTAMP_SECONDS) {
      canonical.searchParams.set('t', String(seconds));
    }
  }

  return canonical.toString();
}

/**
 * Parses a rhythm-game chart level display string into a numeric sort/filter value.
 * Examples: `"13+"` -> `13.7`, `"14"` -> `14.0`, `"14.9"` -> `14.9`, `"?"` -> `null`.
 */
export function parseLevelValue(levelDisplay: string): number | null {
  if (typeof levelDisplay !== 'string') {
    return null;
  }

  const trimmed = levelDisplay.trim();
  if (!trimmed) {
    return null;
  }

  // Exact decimal constant (e.g., "13.7", "14.9")
  const decimalMatch = trimmed.match(/^(\d{1,2}\.\d)$/);
  if (decimalMatch) {
    const parsed = Number.parseFloat(decimalMatch[1]);
    return parsed >= 0 && parsed <= 99.9 ? parsed : null;
  }

  // Plus-tier display string (e.g., "13+" -> 13.7)
  const plusMatch = trimmed.match(/^(\d{1,2})\+$/);
  if (plusMatch) {
    const base = Number.parseInt(plusMatch[1], 10);
    const val = Number((base + 0.7).toFixed(1));
    return val >= 0 && val <= 99.9 ? val : null;
  }

  // Integer display string (e.g., "14" -> 14.0)
  const intMatch = trimmed.match(/^(\d{1,2})$/);
  if (intMatch) {
    const parsed = Number.parseInt(intMatch[1], 10);
    return parsed >= 0 && parsed <= 99.9 ? parsed : null;
  }

  return null;
}
