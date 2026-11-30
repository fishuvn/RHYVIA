'use client';

import { useActionState, useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  AlertTriangle,
  CheckCircle2,
  FileText,
  KeyRound,
  Link2,
  LogOut,
  Mail,
  MapPin,
  MessageSquare,
  Shield,
  User,
} from 'lucide-react';
import { Badge } from '@/components/ui/Badge';
import { Button, buttonLinkClasses } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { FieldLabel, Input } from '@/components/ui/Input';
import { DiscordLogo, GoogleLogo } from '@/components/ui/ProviderLogos';
import { ProfileEditor } from '@/components/profile/ProfileEditor';
import { signOutAction } from '@/actions/auth';
import {
  linkOAuthIdentityAction,
  signOutAllSessionsAction,
  unlinkIdentityAction,
  updatePasswordAction,
} from '@/actions/profile';
import type { ProfileSummary } from '@/lib/supabase/server';
import { cn, countryCodeToName, formatCalendarDate, formatRelativeTime } from '@/lib/utils';

export type ProfileTab = 'info' | 'security' | 'linked' | 'content';

export interface LinkedIdentityView {
  id: string;
  provider: string;
  label: string | null;
  createdAt: string | null;
}

export interface ProfileChangeRequestItem {
  id: string;
  request_type: string;
  status: string;
  reason: string;
  review_note: string | null;
  created_at: string;
}

export interface ProfileReportItem {
  id: string;
  title: string;
  category: string;
  severity: string;
  status: string;
  created_at: string;
  venue_slug: string | null;
  venue_name: string | null;
}

export interface ProfileThreadItem {
  id: string;
  title: string;
  reply_count: number;
  last_activity_at: string;
}

export interface ProfileReplyItem {
  id: string;
  thread_id: string;
  thread_title: string | null;
  body: string;
  created_at: string;
}

export interface ProfileWorkspaceProps {
  profile: ProfileSummary;
  email: string | null;
  emailConfirmedAt: string | null;
  lastSignInAt: string | null;
  identities: LinkedIdentityView[];
  changeRequests: ProfileChangeRequestItem[];
  reports: ProfileReportItem[];
  threads: ProfileThreadItem[];
  replies: ProfileReplyItem[];
  initialTab?: string;
}

const VALID_TABS: ProfileTab[] = ['info', 'security', 'linked', 'content'];

export function ProfileWorkspace({
  profile,
  email,
  emailConfirmedAt,
  lastSignInAt,
  identities,
  changeRequests,
  reports,
  threads,
  replies,
  initialTab,
}: ProfileWorkspaceProps) {
  const router = useRouter();
  const startTab: ProfileTab = VALID_TABS.includes(initialTab as ProfileTab)
    ? (initialTab as ProfileTab)
    : 'info';

  const [activeTab, setActiveTab] = useState<ProfileTab>(startTab);
  const [passwordState, passwordAction, passwordPending] = useActionState(
    updatePasswordAction,
    null
  );
  const [linkFeedback, setLinkFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(
    null
  );
  const [isLinkPending, startLinkTransition] = useTransition();

  const totalPublished =
    changeRequests.length + reports.length + threads.length + replies.length;

  const emailIdentity = identities.find((i) => i.provider === 'email') ?? null;
  const discordIdentity = identities.find((i) => i.provider === 'discord') ?? null;
  const googleIdentity = identities.find((i) => i.provider === 'google') ?? null;
  const canUnlink = identities.length >= 2;

  const handleLinkProvider = (provider: 'discord' | 'google') => {
    setLinkFeedback(null);
    startLinkTransition(async () => {
      const res = await linkOAuthIdentityAction(provider);
      if (res && !res.ok) {
        setLinkFeedback({ type: 'err', text: res.message });
      }
    });
  };

  const handleUnlink = (identityId: string, providerLabel: string) => {
    setLinkFeedback(null);
    startLinkTransition(async () => {
      const res = await unlinkIdentityAction(identityId);
      if (res.ok) {
        setLinkFeedback({ type: 'ok', text: `Disconnected ${providerLabel}.` });
        router.refresh();
      } else {
        setLinkFeedback({ type: 'err', text: res.message });
      }
    });
  };

  const tabs: Array<{ key: ProfileTab; label: string; icon: typeof User; count?: number }> = [
    { key: 'info', label: 'Info', icon: User },
    { key: 'security', label: 'Security', icon: Shield },
    { key: 'linked', label: 'Linked Services', icon: Link2, count: identities.length },
    { key: 'content', label: 'Content Published', icon: FileText, count: totalPublished },
  ];

  return (
    <div className="space-y-6">
      {/* Tab bar */}
      <div
        role="tablist"
        aria-label="Profile sections"
        className="flex flex-wrap gap-1.5 border-b border-line pb-3"
      >
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setActiveTab(tab.key)}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-sm font-medium transition-colors cursor-pointer',
                active
                  ? 'bg-ink text-ink-inverse'
                  : 'text-ink-secondary hover:bg-subtle hover:text-ink'
              )}
            >
              <Icon className="h-4 w-4" aria-hidden="true" />
              <span>{tab.label}</span>
              {tab.count !== undefined ? (
                <span
                  className={cn(
                    'rounded-full px-1.5 font-mono text-xs tabular-nums',
                    active
                      ? 'bg-ink-inverse/20 text-ink-inverse'
                      : 'bg-subtle text-ink-secondary'
                  )}
                >
                  {tab.count}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>

      {/* TAB 1: INFO */}
      {activeTab === 'info' ? (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <Card className="p-6 lg:col-span-8">
            <h2 className="text-lg font-bold text-ink mb-4">Public Profile Information</h2>
            <ProfileEditor profile={profile} />
          </Card>

          <Card className="p-6 lg:col-span-4 space-y-4 h-fit">
            <h2 className="text-base font-bold text-ink">Account Overview</h2>
            <dl className="space-y-3 text-sm">
              <div>
                <dt className="text-xs text-ink-muted">Email</dt>
                <dd className="font-medium text-ink break-all">{email ?? 'Not set'}</dd>
              </div>
              <div>
                <dt className="text-xs text-ink-muted">Home Country</dt>
                <dd className="font-medium text-ink">
                  {profile.home_country ? countryCodeToName(profile.home_country) : 'Not set'}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-ink-muted">Member Since</dt>
                <dd className="font-mono text-xs text-ink tabular-nums">
                  {formatCalendarDate(profile.created_at)}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-ink-muted">Account Role</dt>
                <dd className="mt-1 flex items-center gap-1.5">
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
                </dd>
              </div>
            </dl>
          </Card>
        </div>
      ) : null}

      {/* TAB 2: SECURITY */}
      {activeTab === 'security' ? (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <Card className="p-6 lg:col-span-7 space-y-4">
            <div className="flex items-center gap-2">
              <KeyRound className="h-4 w-4 text-cobalt" aria-hidden="true" />
              <h2 className="text-lg font-bold text-ink">
                {emailIdentity ? 'Change Password' : 'Set a Password'}
              </h2>
            </div>
            <p className="text-xs text-ink-secondary">
              Use at least 8 characters. Setting a password lets you sign in with email in addition
              to any linked OAuth providers.
            </p>

            {passwordState && !passwordState.ok ? (
              <div
                role="alert"
                className="rounded-lg border border-broken/30 bg-broken-bg px-3.5 py-2.5 text-sm text-broken"
              >
                {passwordState.message}
              </div>
            ) : null}

            {passwordState && passwordState.ok ? (
              <div
                role="status"
                className="rounded-lg border border-working/30 bg-working-bg px-3.5 py-2.5 text-sm text-working"
              >
                Password updated successfully.
              </div>
            ) : null}

            <form action={passwordAction} className="space-y-4">
              <div>
                <FieldLabel htmlFor="sec-new-password">New Password</FieldLabel>
                <Input
                  id="sec-new-password"
                  name="newPassword"
                  type="password"
                  autoComplete="new-password"
                  required
                  minLength={8}
                  maxLength={128}
                  placeholder="At least 8 characters"
                />
              </div>
              <div>
                <FieldLabel htmlFor="sec-confirm-password">Confirm New Password</FieldLabel>
                <Input
                  id="sec-confirm-password"
                  name="confirmPassword"
                  type="password"
                  autoComplete="new-password"
                  required
                  minLength={8}
                  maxLength={128}
                />
              </div>
              <Button type="submit" disabled={passwordPending}>
                {passwordPending ? 'Updating...' : 'Update Password'}
              </Button>
            </form>
          </Card>

          <Card className="p-6 lg:col-span-5 space-y-5 h-fit">
            <div>
              <h2 className="text-base font-bold text-ink">Login &amp; Sessions</h2>
              <dl className="mt-3 space-y-2.5 text-sm">
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-xs text-ink-muted">Email Verification</dt>
                  <dd>
                    {emailConfirmedAt ? (
                      <Badge variant="working">
                        <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                        Verified
                      </Badge>
                    ) : (
                      <Badge variant="minor">Pending</Badge>
                    )}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-xs text-ink-muted">Last Sign-in</dt>
                  <dd className="text-xs text-ink-secondary">
                    {formatRelativeTime(lastSignInAt)}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-xs text-ink-muted">Active Sign-in Methods</dt>
                  <dd className="font-mono text-xs text-ink tabular-nums">{identities.length}</dd>
                </div>
              </dl>
            </div>

            <div className="border-t border-line pt-4 space-y-2.5">
              <p className="text-xs text-ink-secondary">
                Sign out everywhere if you used RHYVIA on a shared arcade or public computer.
              </p>
              <div className="flex flex-col gap-2">
                <form action={signOutAction}>
                  <Button type="submit" variant="secondary" className="w-full justify-center">
                    <LogOut className="h-4 w-4" aria-hidden="true" />
                    Sign out this device
                  </Button>
                </form>
                <form action={signOutAllSessionsAction}>
                  <Button type="submit" variant="danger" className="w-full justify-center">
                    <LogOut className="h-4 w-4" aria-hidden="true" />
                    Sign out all devices
                  </Button>
                </form>
              </div>
            </div>
          </Card>
        </div>
      ) : null}

      {/* TAB 3: LINKED SERVICES */}
      {activeTab === 'linked' ? (
        <div className="space-y-4">
          {linkFeedback ? (
            <div
              role={linkFeedback.type === 'err' ? 'alert' : 'status'}
              className={cn(
                'rounded-lg border px-4 py-3 text-sm',
                linkFeedback.type === 'ok'
                  ? 'border-working/30 bg-working-bg text-working'
                  : 'border-broken/30 bg-broken-bg text-broken'
              )}
            >
              {linkFeedback.text}
            </div>
          ) : null}

          <Card className="divide-y divide-line">
            {/* Email / Password row */}
            <div className="flex flex-wrap items-center justify-between gap-4 p-5">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-line bg-subtle text-ink">
                  <Mail className="h-4.5 w-4.5" aria-hidden="true" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <p className="font-semibold text-ink">Email &amp; Password</p>
                    <Badge variant={emailIdentity ? 'working' : 'neutral'}>
                      {emailIdentity ? 'Connected' : 'Not set'}
                    </Badge>
                  </div>
                  <p className="text-xs text-ink-secondary">
                    {email ?? 'No email linked'}
                  </p>
                </div>
              </div>
              <Button size="sm" variant="secondary" onClick={() => setActiveTab('security')}>
                {emailIdentity ? 'Change Password' : 'Set Password'}
              </Button>
            </div>

            {/* Discord row */}
            <div className="flex flex-wrap items-center justify-between gap-4 p-5">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-line bg-subtle">
                  <DiscordLogo className="h-5 w-5" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <p className="font-semibold text-ink">Discord</p>
                    <Badge variant={discordIdentity ? 'working' : 'neutral'}>
                      {discordIdentity ? 'Connected' : 'Not connected'}
                    </Badge>
                  </div>
                  <p className="text-xs text-ink-secondary">
                    {discordIdentity
                      ? discordIdentity.label || 'Linked Discord account'
                      : 'Sign in quickly with your Discord account.'}
                  </p>
                </div>
              </div>
              {discordIdentity ? (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={!canUnlink || isLinkPending}
                  title={
                    canUnlink
                      ? 'Disconnect Discord'
                      : 'Keep at least one sign-in method connected'
                  }
                  onClick={() => handleUnlink(discordIdentity.id, 'Discord')}
                >
                  Disconnect
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={isLinkPending}
                  onClick={() => handleLinkProvider('discord')}
                >
                  Connect Discord
                </Button>
              )}
            </div>

            {/* Google row */}
            <div className="flex flex-wrap items-center justify-between gap-4 p-5">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-line bg-subtle">
                  <GoogleLogo className="h-5 w-5" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <p className="font-semibold text-ink">Google</p>
                    <Badge variant={googleIdentity ? 'working' : 'neutral'}>
                      {googleIdentity ? 'Connected' : 'Not connected'}
                    </Badge>
                  </div>
                  <p className="text-xs text-ink-secondary">
                    {googleIdentity
                      ? googleIdentity.label || 'Linked Google account'
                      : 'Sign in quickly with your Google account.'}
                  </p>
                </div>
              </div>
              {googleIdentity ? (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={!canUnlink || isLinkPending}
                  title={
                    canUnlink
                      ? 'Disconnect Google'
                      : 'Keep at least one sign-in method connected'
                  }
                  onClick={() => handleUnlink(googleIdentity.id, 'Google')}
                >
                  Disconnect
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={isLinkPending}
                  onClick={() => handleLinkProvider('google')}
                >
                  Connect Google
                </Button>
              )}
            </div>
          </Card>

          {!canUnlink ? (
            <p className="text-xs text-ink-muted">
              At least one sign-in method must stay connected. Link another provider or set a
              password before disconnecting your current login method.
            </p>
          ) : null}
        </div>
      ) : null}

      {/* TAB 4: CONTENT PUBLISHED */}
      {activeTab === 'content' ? (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <Card className="p-5">
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-line">
              <h2 className="flex items-center gap-2 text-base font-bold text-ink">
                <MapPin className="h-4 w-4 text-cobalt" aria-hidden="true" />
                Venue Submissions &amp; Edits
              </h2>
              <Link href="/venues/new" className="text-xs font-semibold text-cobalt hover:underline">
                Add Arcade
              </Link>
            </div>
            {changeRequests.length === 0 ? (
              <p className="py-6 text-sm text-ink-muted">
                No venue additions or edits submitted yet.
              </p>
            ) : (
              <ul className="divide-y divide-line text-sm">
                {changeRequests.map((req) => (
                  <li key={req.id} className="py-3 last:pb-0">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-ink capitalize">
                        {req.request_type.replace('_', ' ')}
                      </span>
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
                    {req.review_note ? (
                      <p className="mt-1 text-xs text-ink-muted">
                        Mod note: {req.review_note}
                      </p>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card className="p-5">
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-line">
              <h2 className="flex items-center gap-2 text-base font-bold text-ink">
                <AlertTriangle className="h-4 w-4 text-vermilion" aria-hidden="true" />
                Problem Reports
              </h2>
              <Link href="/map" className="text-xs font-semibold text-cobalt hover:underline">
                Browse Map
              </Link>
            </div>
            {reports.length === 0 ? (
              <p className="py-6 text-sm text-ink-muted">
                No cabinet or venue problem reports yet.
              </p>
            ) : (
              <ul className="divide-y divide-line text-sm">
                {reports.map((rep) => (
                  <li key={rep.id} className="py-3 last:pb-0">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-ink truncate">{rep.title}</span>
                      <Badge variant={rep.status === 'resolved' ? 'working' : 'minor'}>
                        {rep.status}
                      </Badge>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-ink-muted">
                      {rep.venue_slug && rep.venue_name ? (
                        <Link
                          href={`/venues/${rep.venue_slug}`}
                          className="text-cobalt hover:underline"
                        >
                          {rep.venue_name}
                        </Link>
                      ) : null}
                      <span>{rep.category.replace('_', ' ')}</span>
                      <span>&middot;</span>
                      <span>{formatRelativeTime(rep.created_at)}</span>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card className="p-5">
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-line">
              <h2 className="flex items-center gap-2 text-base font-bold text-ink">
                <MessageSquare className="h-4 w-4 text-cobalt" aria-hidden="true" />
                Forum Threads
              </h2>
              <Link href="/forum" className={buttonLinkClasses('ghost', 'sm')}>
                Open Forum
              </Link>
            </div>
            {threads.length === 0 ? (
              <p className="py-6 text-sm text-ink-muted">No forum discussions started yet.</p>
            ) : (
              <ul className="divide-y divide-line text-sm">
                {threads.map((thread) => (
                  <li key={thread.id} className="py-3 last:pb-0">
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

          <Card className="p-5">
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-line">
              <h2 className="flex items-center gap-2 text-base font-bold text-ink">
                <MessageSquare className="h-4 w-4 text-working" aria-hidden="true" />
                Forum Replies
              </h2>
            </div>
            {replies.length === 0 ? (
              <p className="py-6 text-sm text-ink-muted">No forum replies posted yet.</p>
            ) : (
              <ul className="divide-y divide-line text-sm">
                {replies.map((reply) => (
                  <li key={reply.id} className="py-3 last:pb-0">
                    <Link
                      href={`/forum/${reply.thread_id}`}
                      className="font-medium text-ink hover:text-cobalt transition-colors line-clamp-1"
                    >
                      {reply.thread_title ?? 'View thread'}
                    </Link>
                    <p className="mt-1 text-xs text-ink-secondary line-clamp-2">{reply.body}</p>
                    <p className="mt-1 text-xs text-ink-muted">
                      {formatRelativeTime(reply.created_at)}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      ) : null}
    </div>
  );
}
