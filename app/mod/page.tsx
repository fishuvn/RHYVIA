import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getCurrentUserWithProfile } from '@/lib/supabase/server';
import { getModConsoleData } from '@/lib/data/moderation';
import { ModConsoleClient } from '@/components/mod/ModConsoleClient';

export const metadata: Metadata = {
  title: 'Moderation Console',
};

export const dynamic = 'force-dynamic';

export default async function ModPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string }>;
}) {
  const { user, profile } = await getCurrentUserWithProfile();
  if (!user || !profile) {
    redirect('/auth/login?next=%2Fmod');
  }
  if (profile.is_banned) {
    redirect('/map?notice=suspended');
  }
  if (profile.role !== 'moderator' && profile.role !== 'admin') {
    redirect('/map');
  }

  const params = await searchParams;
  const bundle = await getModConsoleData(profile.role);

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:px-8 space-y-6">
      <div>
        <h1 className="text-3xl font-extrabold tracking-tight text-ink">Moderation Console</h1>
        <p className="mt-1 text-sm text-ink-secondary">
          Review venue change requests, resolve cabinet problem reports, moderate forum flags, and
          manage the RHYVIA song &amp; game catalog.
        </p>
      </div>

      <ModConsoleClient
        bundle={bundle}
        currentUserId={profile.id}
        currentUserRole={profile.role}
        initialTab={params.tab}
      />
    </div>
  );
}
