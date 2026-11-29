import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { createServerSupabaseClient, getCurrentUserWithProfile } from '@/lib/supabase/server';
import { NewVenueForm } from '@/components/venues/NewVenueForm';

export const metadata: Metadata = {
  title: 'Add an Arcade',
};

export const dynamic = 'force-dynamic';

export default async function NewVenuePage() {
  const { user, profile } = await getCurrentUserWithProfile();
  if (!user || !profile) {
    redirect('/auth/login?next=%2Fvenues%2Fnew');
  }
  if (profile.is_banned) {
    redirect('/map?notice=suspended');
  }

  const supabase = await createServerSupabaseClient();
  const { data: games } = supabase
    ? await supabase
        .from('games')
        .select('id, name')
        .eq('is_active', true)
        .order('sort_order', { ascending: true })
    : { data: [] };

  return (
    <div className="mx-auto max-w-4xl px-4 py-10 sm:px-6 lg:px-8 space-y-6">
      <div>
        <h1 className="text-3xl font-extrabold tracking-tight text-ink">Add an Arcade</h1>
        <p className="mt-1.5 text-sm text-ink-secondary">
          Pin a rhythm-game arcade anywhere in the world. Submissions are reviewed by moderators
          before publishing so coordinates and cabinets stay accurate.
        </p>
      </div>

      <NewVenueForm games={games ?? []} />
    </div>
  );
}
