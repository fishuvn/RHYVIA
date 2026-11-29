import Link from 'next/link';
import { AlertCircle, ArrowRight, MessageSquare, PlusCircle } from 'lucide-react';
import { Badge } from '@/components/ui/Badge';
import { buttonLinkClasses } from '@/components/ui/Button';
import type { HomeReportSummary, HomeThreadSummary } from '@/lib/data/home';
import { formatRelativeTime } from '@/lib/utils';

export interface LiveCommunityOverviewProps {
  venueCount: number;
  songCount: number;
  recentThreads: HomeThreadSummary[];
  recentReports: HomeReportSummary[];
}

export function LiveCommunityOverview({
  venueCount,
  songCount,
  recentThreads,
  recentReports,
}: LiveCommunityOverviewProps) {
  return (
    <section
      aria-labelledby="community-pulse-heading"
      className="border-t border-line py-14"
    >
      <div className="flex flex-wrap items-end justify-between gap-4 mb-8">
        <div>
          <h2 id="community-pulse-heading" className="text-2xl font-extrabold tracking-tight text-ink">
            Community Pulse
          </h2>
          <p className="mt-1 text-sm text-ink-secondary">
            Live directory coverage:{' '}
            <span className="font-mono font-semibold text-ink tabular-nums">{venueCount}</span>{' '}
            {venueCount === 1 ? 'arcade' : 'arcades'} &middot;{' '}
            <span className="font-mono font-semibold text-ink tabular-nums">{songCount}</span>{' '}
            {songCount === 1 ? 'song' : 'songs'} indexed.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <Link href="/venues/new" className={buttonLinkClasses('secondary', 'sm')}>
            <PlusCircle className="h-4 w-4" aria-hidden="true" />
            {venueCount === 0 ? 'Add the First Arcade' : 'Add an Arcade'}
          </Link>
          <Link href="/forum" className={buttonLinkClasses('ghost', 'sm')}>
            Open Forum
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </Link>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-8 lg:grid-cols-2">
        <div className="rounded-xl border border-line bg-surface p-6">
          <div className="flex items-center justify-between gap-2 pb-4 border-b border-line">
            <h3 className="flex items-center gap-2 text-base font-bold text-ink">
              <MessageSquare className="h-4 w-4 text-cobalt" aria-hidden="true" />
              Recent Forum Threads
            </h3>
            <Link href="/forum" className="text-xs font-semibold text-cobalt hover:underline">
              View all
            </Link>
          </div>

          {recentThreads.length === 0 ? (
            <div className="py-8 text-center">
              <p className="text-sm text-ink-secondary">
                No discussions posted yet. Share local arcade tips, travel plans, or cabinet setups.
              </p>
              <Link
                href="/forum"
                className={buttonLinkClasses('secondary', 'sm', 'mt-4')}
              >
                Start a Discussion
              </Link>
            </div>
          ) : (
            <ul className="divide-y divide-line">
              {recentThreads.map((thread) => (
                <li key={thread.id} className="py-3.5 first:pt-4 last:pb-0">
                  <Link
                    href={`/forum/${thread.id}`}
                    className="block font-medium text-ink hover:text-cobalt transition-colors"
                  >
                    {thread.title}
                  </Link>
                  <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-ink-muted">
                    {thread.category_name ? (
                      <Badge variant="neutral">{thread.category_name}</Badge>
                    ) : null}
                    {thread.venue_name ? (
                      <Badge variant="cobalt">{thread.venue_name}</Badge>
                    ) : null}
                    <span className="font-mono tabular-nums">{thread.reply_count} replies</span>
                    <span>&middot;</span>
                    <span>{formatRelativeTime(thread.last_activity_at)}</span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="rounded-xl border border-line bg-surface p-6">
          <div className="flex items-center justify-between gap-2 pb-4 border-b border-line">
            <h3 className="flex items-center gap-2 text-base font-bold text-ink">
              <AlertCircle className="h-4 w-4 text-vermilion" aria-hidden="true" />
              Active Cabinet &amp; Venue Reports
            </h3>
            <Link href="/map" className="text-xs font-semibold text-cobalt hover:underline">
              Check map
            </Link>
          </div>

          {recentReports.length === 0 ? (
            <div className="py-8 text-center">
              <p className="text-sm text-ink-secondary">
                No active problem reports right now. Spot a stuck button or offline cabinet? Report it directly on any venue page.
              </p>
              <Link
                href="/map"
                className={buttonLinkClasses('secondary', 'sm', 'mt-4')}
              >
                Browse Worldwide Map
              </Link>
            </div>
          ) : (
            <ul className="divide-y divide-line">
              {recentReports.map((report) => (
                <li key={report.id} className="py-3.5 first:pt-4 last:pb-0">
                  <div className="flex items-start justify-between gap-2">
                    <p className="font-medium text-ink">{report.title}</p>
                    <Badge variant={report.severity === 'high' ? 'broken' : 'minor'}>
                      {report.severity}
                    </Badge>
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-ink-muted">
                    {report.venue_slug && report.venue_name ? (
                      <Link
                        href={`/venues/${report.venue_slug}`}
                        className="font-medium text-cobalt hover:underline"
                      >
                        {report.venue_name}
                      </Link>
                    ) : null}
                    <span>{report.category.replace('_', ' ')}</span>
                    <span>&middot;</span>
                    <span>{formatRelativeTime(report.created_at)}</span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </section>
  );
}
