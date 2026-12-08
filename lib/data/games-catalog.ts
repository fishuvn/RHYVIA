export interface CanonicalGameItem {
  slug: string;
  name: string;
  short_name: string;
  publisher: string;
}

/**
 * Fallback display catalog matching supabase/seed.sql (14 canonical rhythm games)
 * so game filter chips and navigation stay usable before Supabase is configured.
 */
export const CANONICAL_RHYTHM_GAMES: readonly CanonicalGameItem[] = [
  { slug: 'maimai-dx', name: 'maimai DX', short_name: 'maimai DX', publisher: 'SEGA' },
  { slug: 'chunithm', name: 'CHUNITHM', short_name: 'CHUNITHM', publisher: 'SEGA' },
  { slug: 'ongeki', name: 'O.N.G.E.K.I.', short_name: 'O.N.G.E.K.I.', publisher: 'SEGA' },
  { slug: 'sound-voltex', name: 'SOUND VOLTEX', short_name: 'SDVX', publisher: 'KONAMI' },
  { slug: 'ddr', name: 'DanceDanceRevolution', short_name: 'DDR', publisher: 'KONAMI' },
  { slug: 'beatmania-iidx', name: 'beatmania IIDX', short_name: 'IIDX', publisher: 'KONAMI' },
  { slug: 'taiko-no-tatsujin', name: 'Taiko no Tatsujin', short_name: 'Taiko', publisher: 'Bandai Namco' },
  { slug: 'pump-it-up', name: 'Pump It Up', short_name: 'PIU', publisher: 'Andamiro' },
  { slug: 'wacca', name: 'WACCA', short_name: 'WACCA', publisher: 'Marvelous' },
  { slug: 'jubeat', name: 'jubeat', short_name: 'jubeat', publisher: 'KONAMI' },
  { slug: 'popn-music', name: "pop'n music", short_name: "pop'n", publisher: 'KONAMI' },
  { slug: 'gitadora', name: 'GITADORA', short_name: 'GITADORA', publisher: 'KONAMI' },
  { slug: 'groove-coaster', name: 'GROOVE COASTER', short_name: 'Groove Coaster', publisher: 'TAITO' },
  { slug: 'dancerush-stardom', name: 'DANCERUSH STARDOM', short_name: 'DANCERUSH', publisher: 'KONAMI' },
] as const;

export const CANONICAL_GAME_SLUGS: ReadonlySet<string> = new Set(
  CANONICAL_RHYTHM_GAMES.map((game) => game.slug)
);
