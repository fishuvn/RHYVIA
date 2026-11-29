import type { Metadata } from 'next';
import {
  defaultSongSearchParams,
  getActiveSongGames,
  getSongFacets,
  parseSongSearchParams,
  recordToURLSearchParams,
  searchSongs,
} from '@/lib/data/songs';
import { getCurrentUserWithProfile } from '@/lib/supabase/server';
import { isSupabaseConfigured } from '@/lib/env';
import { SongBrowser } from '@/components/songs/SongBrowser';

export const metadata: Metadata = {
  title: 'Song & Chart Database',
  description:
    'Search rhythm-game songs and charts across maimai DX, CHUNITHM, SOUND VOLTEX, DDR, IIDX, Taiko, and more with level filters and YouTube gameplay video links.',
};

export const dynamic = 'force-dynamic';

interface SongsPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function SongsPage({ searchParams }: SongsPageProps) {
  const resolvedSearchParams = await searchParams;
  const parsed = parseSongSearchParams(recordToURLSearchParams(resolvedSearchParams));
  const initialParams = parsed.ok ? parsed.data : defaultSongSearchParams();

  const supabaseReady = isSupabaseConfigured();

  const [games, initialResult, initialFacets, authInfo] = await Promise.all([
    getActiveSongGames(),
    searchSongs(initialParams),
    getSongFacets(initialParams.game),
    supabaseReady ? getCurrentUserWithProfile() : Promise.resolve({ user: null, profile: null }),
  ]);

  const canManageSongs = Boolean(
    authInfo.profile &&
      !authInfo.profile.is_banned &&
      (authInfo.profile.role === 'moderator' || authInfo.profile.role === 'admin')
  );

  return (
    <SongBrowser
      games={games}
      initialParams={initialParams}
      initialResult={initialResult}
      initialFacets={initialFacets}
      canManageSongs={canManageSongs}
    />
  );
}
