import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { createServerSupabaseClient, getCurrentUserWithProfile } from '@/lib/supabase/server';
import { Badge } from '@/components/ui/Badge';
import {
  ProfileWorkspace,
  type LinkedIdentityView,
  type ProfileChangeRequestItem,
  type ProfileReplyItem,
  type ProfileReportItem,
  type ProfileThreadItem,
} from '@/components/profile/ProfileWorkspace';
import { formatRelativeTime } from '@/lib/utils';

export const metadata: Metadata = {
  title: 'Profile',
};

export const dynamic = 'force-dynamic';

export default async function ProfilePage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string }>;
}) {
  const { user, profile } = await getCurrentUserWithProfile();
  if (!user || !profile) {
    redirect('/auth/login?next=%2Fprofile');
  }

  const sp = await searchParams;
  const supabase = await createServerSupabaseClient();

  const [changeReqsRes, reportsRes, threadsRes, repliesRes] = supabase
    ? await Promise.all([
        supabase
          .from('venue_change_requests')
          .select('id, request_type, status, reason, review_note, created_at')
          .eq('submitted_by', profile.id)
          .order('created_at', { ascending: false })
          .limit(20),
        supabase
          .from('problem_reports')
          .select('id, title, category, severity, status, created_at, venues(slug, name)')
          .eq('reporter_id', profile.id)
          .order('created_at', { ascending: false })
          .limit(20),
        supabase
          .from('forum_threads')
          .select('id, title, reply_count, last_activity_at')
          .eq('author_id', profile.id)
          .order('created_at', { ascending: false })
          .limit(20),
        supabase
          .from('forum_posts')
          .select('id, thread_id, body, created_at, forum_threads(title)')
          .eq('author_id', profile.id)
          .eq('is_hidden', false)
          .order('created_at', { ascending: false })
          .limit(20),
      ])
    : [{ data: [] }, { data: [] }, { data: [] }, { data: [] }];

  const changeRequests: ProfileChangeRequestItem[] = (changeReqsRes.data ?? []).map((req) => ({
    id: req.id,
    request_type: req.request_type,
    status: req.status,
    reason: req.reason,
    review_note: req.review_note ?? null,
    created_at: req.created_at,
  }));

  const reports: ProfileReportItem[] = (reportsRes.data ?? []).map((rep) => {
    const venueInfo = Array.isArray(rep.venues) ? rep.venues[0] : rep.venues;
    return {
      id: rep.id,
      title: rep.title,
      category: rep.category,
      severity: rep.severity,
      status: rep.status,
      created_at: rep.created_at,
      venue_slug: venueInfo?.slug ?? null,
      venue_name: venueInfo?.name ?? null,
    };
  });

  const threads: ProfileThreadItem[] = (threadsRes.data ?? []).map((t) => ({
    id: t.id,
    title: t.title,
    reply_count: t.reply_count,
    last_activity_at: t.last_activity_at,
  }));

  const replies: ProfileReplyItem[] = (repliesRes.data ?? []).map((r) => {
    const threadInfo = Array.isArray(r.forum_threads) ? r.forum_threads[0] : r.forum_threads;
    return {
      id: r.id,
      thread_id: r.thread_id,
      thread_title: threadInfo?.title ?? null,
      body: r.body,
      created_at: r.created_at,
    };
  });

  const identities: LinkedIdentityView[] = (user.identities ?? []).map((ident) => {
    const data = (ident.identity_data ?? {}) as Record<string, unknown>;
    const label =
      (typeof data.email === 'string' && data.email) ||
      (typeof data.preferred_username === 'string' && data.preferred_username) ||
      (typeof data.full_name === 'string' && data.full_name) ||
      (typeof data.name === 'string' && data.name) ||
      null;
    return {
      id: ident.identity_id ?? ident.id,
      provider: ident.provider,
      label,
      createdAt: ident.created_at ?? null,
    };
  });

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
          <Badge
            variant={
              profile.role === 'admin'
                ? 'vermilion'
                : profile.role === 'moderator'
                  ? 'cobalt'
                  : 'neutral'
            }
          >
            {profile.role}
          </Badge>
          {profile.is_banned ? <Badge variant="broken">Suspended</Badge> : null}
        </div>
      </div>

      <ProfileWorkspace
        profile={profile}
        email={user.email ?? null}
        emailConfirmedAt={user.email_confirmed_at ?? null}
        lastSignInAt={user.last_sign_in_at ?? null}
        identities={identities}
        changeRequests={changeRequests}
        reports={reports}
        threads={threads}
        replies={replies}
        initialTab={sp.tab}
      />
    </div>
  );
}
