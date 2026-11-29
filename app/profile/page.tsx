import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { createServerSupabaseClient, getCurrentUserWithProfile } from '@/lib/supabase/server';
import { Card } from '@/components/ui/Card';
import { Badge } from '@/components/ui/Badge';
import { ProfileEditor } from '@/components/profile/ProfileEditor';
import { formatRelativeTime } from '@/lib/utils';

export const metadata: Metadata = {
  title: 'Profile',
};

export default async function ProfilePage() {
  const { user, profile } = await getCurrentUserWithProfile();
  if (!user || !profile) {
    redirect('/auth/login?next=%2Fprofile');
  }

  const supabase = await createServerSupabaseClient();

  const [changeReqsRes, reportsRes, threadsRes] = supabase
    ? await Promise.all([
        supabase
          .from('venue_change_requests')
          .select('id, request_type, status, reason, review_note, created_at')
          .eq('submitted_by', profile.id)
          .order('created_at', { ascending: false })
          .limit(10),
        supabase
          .from('problem_reports')
          .select('id, title, category, severity, status, created_at, venues(slug, name)')
          .eq('reporter_id', profile.id)
          .order('created_at', { ascending: false })
          .limit(10),
        supabase
          .from('forum_threads')
          .select('id, title, reply_count, last_activity_at')
          .eq('author_id', profile.id)
          .order('created_at', { ascending: false })
          .limit(10),
      ])
    : [{ data: [] }, { data: [] }, { data: [] }];

  const changeRequests = changeReqsRes.data ?? [];
  const reports = reportsRes.data ?? [];
  const threads = threadsRes.data ?? [];

  return (
    <div className="mx-auto max-w-5xl px-4 py-10 sm:px-6 lg:px-8 space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-extrabold tracking-tight text-ink">
            {profile.display_name || profile.username}
          </h1>
          <p className="mt-1 text-sm text-ink-secondary">
            @{profile.username} &middot; Joined {formatRelativeTime(profile.created_at)}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Badge variant={profile.role === 'admin' ? 'vermilion' : profile.role === 'moderator' ? 'cobalt' : 'neutral'}>
            {profile.role}
          </Badge>
          {profile.is_banned ? <Badge variant="broken">Suspended</Badge> : null}
        </div>
      </div>

      <Card className="p-6">
        <h2 className="text-lg font-bold text-ink mb-4">Account Profile</h2>
        <ProfileEditor profile={profile} />
      </Card>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <Card className="p-5">
          <h2 className="text-base font-bold text-ink mb-3">Venue Submissions</h2>
          {changeRequests.length === 0 ? (
            <p className="text-sm text-ink-muted">No venue additions or edits submitted yet.</p>
          ) : (
            <ul className="space-y-3 text-sm">
              {changeRequests.map((req) => (
                <li key={req.id} className="border-b border-line pb-2.5 last:border-b-0 last:pb-0">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-ink">{req.request_type.replace('_', ' ')}</span>
                    <Badge
                      variant={
                        req.status === 'approved'
                          ? 'working'
                          : req.status === 'rejected'
                            ? 'broken'
                            : 'minor'
                      }
                    >
                      {req.status}
                    </Badge>
                  </div>
                  <p className="mt-1 text-xs text-ink-secondary line-clamp-2">{req.reason}</p>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card className="p-5">
          <h2 className="text-base font-bold text-ink mb-3">Problem Reports</h2>
          {reports.length === 0 ? (
            <p className="text-sm text-ink-muted">No cabinet or venue problem reports yet.</p>
          ) : (
            <ul className="space-y-3 text-sm">
              {reports.map((rep) => {
                const venueInfo = Array.isArray(rep.venues) ? rep.venues[0] : rep.venues;
                return (
                  <li key={rep.id} className="border-b border-line pb-2.5 last:border-b-0 last:pb-0">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-ink truncate">{rep.title}</span>
                      <Badge variant={rep.status === 'resolved' ? 'working' : 'minor'}>
                        {rep.status}
                      </Badge>
                    </div>
                    {venueInfo ? (
                      <Link
                        href={`/venues/${venueInfo.slug}`}
                        className="mt-1 block text-xs text-cobalt hover:underline"
                      >
                        {venueInfo.name}
                      </Link>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </Card>

        <Card className="p-5">
          <h2 className="text-base font-bold text-ink mb-3">Forum Threads</h2>
          {threads.length === 0 ? (
            <p className="text-sm text-ink-muted">No forum discussions started yet.</p>
          ) : (
            <ul className="space-y-3 text-sm">
              {threads.map((thread) => (
                <li key={thread.id} className="border-b border-line pb-2.5 last:border-b-0 last:pb-0">
                  <Link
                    href={`/forum/${thread.id}`}
                    className="font-medium text-ink hover:text-cobalt transition-colors line-clamp-2"
                  >
                    {thread.title}
                  </Link>
                  <p className="mt-1 text-xs text-ink-muted tabular-nums">
                    {thread.reply_count} replies &middot; {formatRelativeTime(thread.last_activity_at)}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}
