export interface GameSampleChart {
  type: string;
  difficulty: string;
  level: string;
  internalLevelValue?: number;
}

export interface GameSampleSong {
  songId: string;
  title: string;
  artist: string;
  category: string;
  bpm: string;
  version: string;
  releaseDate: string;
  sheets: GameSampleChart[];
}

export interface GameSongPreset {
  slug: string;
  chartTypes: readonly string[];
  difficulties: readonly string[];
  levelScale: string;
  usesConstant: boolean;
  genrePlaceholder: string;
  versionPlaceholder: string;
  defaultChart: {
    chartType: string;
    difficulty: string;
    levelDisplay: string;
    levelValue: string;
  };
  sampleSong: GameSampleSong;
}

const DEFAULT_PRESET: GameSongPreset = {
  slug: 'default',
  chartTypes: ['STD'],
  difficulties: ['EASY', 'NORMAL', 'HARD', 'EXPERT', 'MASTER'],
  levelScale: '1–15',
  usesConstant: true,
  genrePlaceholder: 'ORIGINAL, ANIME, VARIETY...',
  versionPlaceholder: 'Current Arcade Version',
  defaultChart: {
    chartType: 'STD',
    difficulty: 'MASTER',
    levelDisplay: '13',
    levelValue: '13.0',
  },
  sampleSong: {
    songId: 'sample-001',
    title: 'Sample Track',
    artist: 'Sample Artist',
    category: 'ORIGINAL',
    bpm: '180',
    version: '1.0',
    releaseDate: '2025-01-01',
    sheets: [
      { type: 'std', difficulty: 'EXPERT', level: '11', internalLevelValue: 11.0 },
      { type: 'std', difficulty: 'MASTER', level: '13', internalLevelValue: 13.0 },
    ],
  },
};

export const GAME_SONG_PRESETS: Record<string, GameSongPreset> = {
  'maimai-dx': {
    slug: 'maimai-dx',
    chartTypes: ['DX', 'STD'],
    difficulties: ['BASIC', 'ADVANCED', 'EXPERT', 'MASTER', 'RE:MASTER'],
    levelScale: '1–15 (with +)',
    usesConstant: true,
    genrePlaceholder: 'POPS & ANIME, niconico & VOCALOID, maimai, GAME & VARIETY...',
    versionPlaceholder: 'PRiSM, BUDDiES, FESTiVAL, UNiVERSE...',
    defaultChart: {
      chartType: 'DX',
      difficulty: 'MASTER',
      levelDisplay: '13+',
      levelValue: '13.7',
    },
    sampleSong: {
      songId: 'maimai-altale',
      title: 'Altale',
      artist: 'Sakuzyo',
      category: 'GAME & VARIETY',
      bpm: '90',
      version: 'maimai DX',
      releaseDate: '2019-07-11',
      sheets: [
        { type: 'dx', difficulty: 'EXPERT', level: '12', internalLevelValue: 12.2 },
        { type: 'dx', difficulty: 'MASTER', level: '13+', internalLevelValue: 13.7 },
      ],
    },
  },

  chunithm: {
    slug: 'chunithm',
    chartTypes: ['STD', 'WE'],
    difficulties: ['BASIC', 'ADVANCED', 'EXPERT', 'MASTER', 'ULTIMA'],
    levelScale: '1–15+',
    usesConstant: true,
    genrePlaceholder: 'ORIGINAL, POPS & ANIME, niconico, VARIETY, ゲキマイ...',
    versionPlaceholder: 'VERSE, LUMINOUS, SUN, NEW...',
    defaultChart: {
      chartType: 'STD',
      difficulty: 'MASTER',
      levelDisplay: '14+',
      levelValue: '14.8',
    },
    sampleSong: {
      songId: 'chuni-end-time',
      title: 'End Time',
      artist: 'Cres',
      category: 'VARIETY',
      bpm: '180',
      version: 'CHUNITHM AIR',
      releaseDate: '2016-08-25',
      sheets: [
        { type: 'std', difficulty: 'EXPERT', level: '13', internalLevelValue: 13.1 },
        { type: 'std', difficulty: 'MASTER', level: '14+', internalLevelValue: 14.8 },
      ],
    },
  },

  ongeki: {
    slug: 'ongeki',
    chartTypes: ['STD'],
    difficulties: ['BASIC', 'ADVANCED', 'EXPERT', 'MASTER', 'LUNATIC'],
    levelScale: '1–15+',
    usesConstant: true,
    genrePlaceholder: 'オンゲキ, POPS & ANIME, niconico, 東方Project, VARIETY...',
    versionPlaceholder: 'bright MEMORY, bright, R.E.D., SUMMER...',
    defaultChart: {
      chartType: 'STD',
      difficulty: 'MASTER',
      levelDisplay: '14+',
      levelValue: '14.9',
    },
    sampleSong: {
      songId: 'ongeki-titania',
      title: 'Titania',
      artist: 'xi',
      category: 'オンゲキ',
      bpm: '190',
      version: 'O.N.G.E.K.I. PLUS',
      releaseDate: '2019-02-07',
      sheets: [
        { type: 'std', difficulty: 'EXPERT', level: '13', internalLevelValue: 13.0 },
        { type: 'std', difficulty: 'MASTER', level: '14+', internalLevelValue: 14.9 },
      ],
    },
  },

  'sound-voltex': {
    slug: 'sound-voltex',
    chartTypes: ['STD'],
    difficulties: ['NOV', 'ADV', 'EXH', 'MXM', 'INF', 'GRV', 'HVN', 'VVD', 'XCD', 'ULT'],
    levelScale: '1–20',
    usesConstant: false,
    genrePlaceholder: 'SDVX ORIGINAL, BEMANI, 東方アレンジ, FLOOR, VOCALOID...',
    versionPlaceholder: 'EXCEED GEAR, VIVID WAVE, HEAVENLY HAVEN...',
    defaultChart: {
      chartType: 'STD',
      difficulty: 'MXM',
      levelDisplay: '18',
      levelValue: '18',
    },
    sampleSong: {
      songId: 'sdvx-lachryma',
      title: "Lachryma《Re:Queen'M》",
      artist: 'かねこちはる',
      category: 'SDVX ORIGINAL',
      bpm: '236',
      version: 'III GRAVITY WARS',
      releaseDate: '2016-01-21',
      sheets: [
        { type: 'std', difficulty: 'EXH', level: '18', internalLevelValue: 18 },
        { type: 'std', difficulty: 'GRV', level: '20', internalLevelValue: 20 },
      ],
    },
  },

  ddr: {
    slug: 'ddr',
    chartTypes: ['SP', 'DP'],
    difficulties: ['BEGINNER', 'BASIC', 'DIFFICULT', 'EXPERT', 'CHALLENGE'],
    levelScale: '1–20',
    usesConstant: false,
    genrePlaceholder: 'DDR ORIGINAL, BEMANI, LICENSE, 東方アレンジ...',
    versionPlaceholder: 'WORLD, A3, A20 PLUS, A...',
    defaultChart: {
      chartType: 'SP',
      difficulty: 'EXPERT',
      levelDisplay: '15',
      levelValue: '15',
    },
    sampleSong: {
      songId: 'ddr-max300',
      title: 'MAX 300',
      artist: 'Ω',
      category: 'DDR ORIGINAL',
      bpm: '300',
      version: 'DDRMAX',
      releaseDate: '2001-10-19',
      sheets: [
        { type: 'SP', difficulty: 'EXPERT', level: '15', internalLevelValue: 15 },
        { type: 'DP', difficulty: 'EXPERT', level: '15', internalLevelValue: 15 },
      ],
    },
  },

  'beatmania-iidx': {
    slug: 'beatmania-iidx',
    chartTypes: ['SP', 'DP'],
    difficulties: ['BEGINNER', 'NORMAL', 'HYPER', 'ANOTHER', 'LEGGENDARIA'],
    levelScale: '☆1–☆12',
    usesConstant: false,
    genrePlaceholder: "HARD RENAISSANCE, ART CORE, DRUM'N'BASS, TRANCE...",
    versionPlaceholder: '32 Pinky Crush, 31 EPOLIS, 30 RESIDENT...',
    defaultChart: {
      chartType: 'SP',
      difficulty: 'ANOTHER',
      levelDisplay: '12',
      levelValue: '12',
    },
    sampleSong: {
      songId: 'iidx-meiou',
      title: '冥',
      artist: 'Amuro vs Killer',
      category: 'HUMAN SEQUENCER',
      bpm: '66-200',
      version: '12 HAPPY SKY',
      releaseDate: '2005-07-13',
      sheets: [
        { type: 'SP', difficulty: 'HYPER', level: '10', internalLevelValue: 10 },
        { type: 'SP', difficulty: 'ANOTHER', level: '12', internalLevelValue: 12 },
      ],
    },
  },

  'taiko-no-tatsujin': {
    slug: 'taiko-no-tatsujin',
    chartTypes: ['STD', 'URA'],
    difficulties: ['KANTAN', 'FUTSUU', 'MUZUKASHII', 'ONI', 'URA'],
    levelScale: '★1–★10',
    usesConstant: false,
    genrePlaceholder: 'ナムコオリジナル, ポップス, アニメ, ボーカロイド, ゲームミュージック...',
    versionPlaceholder: 'Nijiiro, Green, Blue, Yellow...',
    defaultChart: {
      chartType: 'STD',
      difficulty: 'ONI',
      levelDisplay: '8',
      levelValue: '8',
    },
    sampleSong: {
      songId: 'taiko-saitama2000',
      title: 'さいたま2000',
      artist: 'LindaAI-CUE',
      category: 'ナムコオリジナル',
      bpm: '200',
      version: '太鼓の達人5',
      releaseDate: '2003-10-06',
      sheets: [
        { type: 'std', difficulty: 'MUZUKASHII', level: '6', internalLevelValue: 6 },
        { type: 'std', difficulty: 'ONI', level: '7', internalLevelValue: 7 },
      ],
    },
  },

  'pump-it-up': {
    slug: 'pump-it-up',
    chartTypes: ['SINGLE', 'DOUBLE', 'CO-OP'],
    difficulties: ['S16', 'S20', 'D18', 'D22', 'CO-OP'],
    levelScale: '1–28',
    usesConstant: false,
    genrePlaceholder: 'ORIGINAL, K-POP, WORLD MUSIC, XROSS...',
    versionPlaceholder: 'Phoenix, XX, Prime 2, Fiesta 2...',
    defaultChart: {
      chartType: 'SINGLE',
      difficulty: 'S16',
      levelDisplay: '16',
      levelValue: '16',
    },
    sampleSong: {
      songId: 'piu-beethoven-virus',
      title: 'Beethoven Virus',
      artist: 'BanYa',
      category: 'ORIGINAL',
      bpm: '162',
      version: 'The Perfect Collection',
      releaseDate: '2000-12-01',
      sheets: [
        { type: 'SINGLE', difficulty: 'S16', level: '16', internalLevelValue: 16 },
        { type: 'DOUBLE', difficulty: 'D18', level: '18', internalLevelValue: 18 },
      ],
    },
  },

  wacca: {
    slug: 'wacca',
    chartTypes: ['STD'],
    difficulties: ['NORMAL', 'HARD', 'EXPERT', 'INFERNO'],
    levelScale: '1–15 (with +)',
    usesConstant: true,
    genrePlaceholder: 'オリジナル, アニメ/POP, ボカロ, 東方アレンジ, TANO*C...',
    versionPlaceholder: 'Reverse, Lily R, Lily, S...',
    defaultChart: {
      chartType: 'STD',
      difficulty: 'EXPERT',
      levelDisplay: '13',
      levelValue: '13.4',
    },
    sampleSong: {
      songId: 'wacca-knight-rider',
      title: 'Knight Rider',
      artist: 'USAO',
      category: 'TANO*C',
      bpm: '170',
      version: 'WACCA',
      releaseDate: '2019-07-18',
      sheets: [
        { type: 'std', difficulty: 'EXPERT', level: '13', internalLevelValue: 13.4 },
        { type: 'std', difficulty: 'INFERNO', level: '14', internalLevelValue: 14.3 },
      ],
    },
  },

  jubeat: {
    slug: 'jubeat',
    chartTypes: ['STD', 'HARD'],
    difficulties: ['BASIC', 'ADVANCED', 'EXTREME'],
    levelScale: '1–10.9',
    usesConstant: true,
    genrePlaceholder: 'ORIGINAL, BEMANI, LICENSE, VARIETY...',
    versionPlaceholder: 'beyond the Ave., Ave., festo, clan...',
    defaultChart: {
      chartType: 'STD',
      difficulty: 'EXTREME',
      levelDisplay: '10.6',
      levelValue: '10.6',
    },
    sampleSong: {
      songId: 'jubeat-evans',
      title: 'Evans',
      artist: 'DJ YOSHITAKA',
      category: 'ORIGINAL',
      bpm: '185',
      version: 'jubeat',
      releaseDate: '2008-07-24',
      sheets: [
        { type: 'std', difficulty: 'ADVANCED', level: '8', internalLevelValue: 8.5 },
        { type: 'std', difficulty: 'EXTREME', level: '10.6', internalLevelValue: 10.6 },
      ],
    },
  },

  'popn-music': {
    slug: 'popn-music',
    chartTypes: ['STD'],
    difficulties: ['EASY', 'NORMAL', 'HYPER', 'EX'],
    levelScale: '1–50',
    usesConstant: false,
    genrePlaceholder: 'ORIGINAL, BEMANI, TV・アニメ, VARIETY...',
    versionPlaceholder: 'Jam&Fizz, UniLab, 解明リドルズ, peace...',
    defaultChart: {
      chartType: 'STD',
      difficulty: 'EX',
      levelDisplay: '48',
      levelValue: '48',
    },
    sampleSong: {
      songId: 'popn-ongaku',
      title: '音楽',
      artist: '弁士カンタビレオ',
      category: 'サイレント',
      bpm: '210-360',
      version: '17 THE MOVIE',
      releaseDate: '2009-03-04',
      sheets: [
        { type: 'std', difficulty: 'HYPER', level: '43', internalLevelValue: 43 },
        { type: 'std', difficulty: 'EX', level: '50', internalLevelValue: 50 },
      ],
    },
  },

  gitadora: {
    slug: 'gitadora',
    chartTypes: ['GUITAR', 'BASS', 'DRUM'],
    difficulties: ['BASIC', 'ADVANCED', 'EXTREME', 'MASTER'],
    levelScale: '1.00–9.99',
    usesConstant: true,
    genrePlaceholder: 'GITADORA ORIGINAL, BEMANI, LICENSE, CLASSIC...',
    versionPlaceholder: 'GALAXY WAVE, FUZZ-UP, HIGH-VOLTAGE...',
    defaultChart: {
      chartType: 'GUITAR',
      difficulty: 'EXTREME',
      levelDisplay: '8.85',
      levelValue: '8.9',
    },
    sampleSong: {
      songId: 'gitadora-concertino',
      title: 'Concertino in Blue',
      artist: '佐々木博史',
      category: 'GITADORA ORIGINAL',
      bpm: '155',
      version: 'GF7th / DM6th',
      releaseDate: '2002-02-28',
      sheets: [
        { type: 'GUITAR', difficulty: 'EXTREME', level: '8.85', internalLevelValue: 8.9 },
        { type: 'DRUM', difficulty: 'EXTREME', level: '9.10', internalLevelValue: 9.1 },
      ],
    },
  },

  'groove-coaster': {
    slug: 'groove-coaster',
    chartTypes: ['STD'],
    difficulties: ['SIMPLE', 'NORMAL', 'HARD', 'EXTRA'],
    levelScale: '1–15',
    usesConstant: false,
    genrePlaceholder: 'ORIGINAL, 東方アレンジ, ボカロ, アニメ・ポップス, ゲーム...',
    versionPlaceholder: '4MAX DIAMOND GALAXY, 4EX INFINITY HIGHWAY, 4 STARLIGHT ROAD...',
    defaultChart: {
      chartType: 'STD',
      difficulty: 'EXTRA',
      levelDisplay: '15',
      levelValue: '15',
    },
    sampleSong: {
      songId: 'gc-got-more-raves',
      title: 'Got more raves？',
      artist: 'E.G.G.',
      category: 'ORIGINAL',
      bpm: '266',
      version: 'GROOVE COASTER EX',
      releaseDate: '2014-05-26',
      sheets: [
        { type: 'std', difficulty: 'HARD', level: '12', internalLevelValue: 12 },
        { type: 'std', difficulty: 'EXTRA', level: '15', internalLevelValue: 15 },
      ],
    },
  },

  'dancerush-stardom': {
    slug: 'dancerush-stardom',
    chartTypes: ['STD'],
    difficulties: ['SIMPLE', 'NORMAL'],
    levelScale: '1–10',
    usesConstant: false,
    genrePlaceholder: 'ORIGINAL, EDM, POP, BEMANI...',
    versionPlaceholder: 'DANCERUSH STARDOM',
    defaultChart: {
      chartType: 'STD',
      difficulty: 'NORMAL',
      levelDisplay: '10',
      levelValue: '10',
    },
    sampleSong: {
      songId: 'drs-crazy-shuffle',
      title: 'CRAZY SHUFFLE',
      artist: 'Yooh',
      category: 'ORIGINAL',
      bpm: '128',
      version: 'DANCERUSH STARDOM',
      releaseDate: '2018-03-23',
      sheets: [
        { type: 'std', difficulty: 'SIMPLE', level: '6', internalLevelValue: 6 },
        { type: 'std', difficulty: 'NORMAL', level: '10', internalLevelValue: 10 },
      ],
    },
  },
};

export function getGameSongPreset(gameSlug: string | null | undefined): GameSongPreset {
  if (!gameSlug) return DEFAULT_PRESET;
  return GAME_SONG_PRESETS[gameSlug.trim().toLowerCase()] ?? DEFAULT_PRESET;
}

export function formatSampleImportJson(preset: GameSongPreset, pretty = true): string {
  return JSON.stringify({ songs: [preset.sampleSong] }, null, pretty ? 2 : 0);
}
