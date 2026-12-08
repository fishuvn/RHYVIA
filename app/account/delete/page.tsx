import type { Metadata } from 'next';
import Link from 'next/link';
import { buttonLinkClasses } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { SupportContactBlock } from '@/components/legal/SupportContactBlock';

export const metadata: Metadata = {
  title: 'Account Deletion & Data Retention — RHYVIA',
  description:
    'How to permanently delete your RHYVIA account, export your personal data, and understand what is deleted vs. anonymized.',
};

export default async function AccountDeleteInfoPage({
  searchParams,
}: {
  searchParams?: Promise<{ deleted?: string }>;
} = {}) {
  const params = searchParams ? await searchParams : undefined;
  const isAccountDeleted = params?.deleted === '1';

  return (
    <main className="mx-auto max-w-3xl px-4 py-10 sm:px-6 lg:px-8">
      <div className="mb-6">
        <p className="font-mono text-xs uppercase tracking-[0.14em] text-ink-muted">
          RHYVIA · Account Lifecycle &amp; Privacy
        </p>
        <h1 className="mt-2 font-display text-3xl font-semibold tracking-tight text-ink">
          Delete Your RHYVIA Account
        </h1>
        <p className="mt-3 text-sm leading-relaxed text-ink-secondary">
          You can export your personal data or permanently delete your RHYVIA account directly
          inside the RHYVIA Web application (and companion mobile apps when released) without
          contacting support.
        </p>
      </div>

      {isAccountDeleted ? (
        <div
          role="status"
          className="mb-6 rounded-xl border border-working/30 bg-working-bg px-4 py-3.5 text-sm text-working"
        >
          Your RHYVIA account has been permanently deleted and your local session has been cleared.
          Cloudflare R2 media cleanup has been queued asynchronously as described below.
        </div>
      ) : null}

      <div className="space-y-6">
        <Card className="p-6">
          <h2 className="font-display text-lg font-semibold text-ink">
            How to Delete Your Account
          </h2>
          <ol className="mt-3 list-decimal space-y-2 pl-5 text-sm leading-relaxed text-ink-secondary">
            <li>Sign in to RHYVIA on Web (or mobile apps when released).</li>
            <li>
              Open <strong>Profile &rarr; Security</strong>.
            </li>
            <li>
              (Optional) Select <strong>Export My Data</strong> to download a structured JSON copy
              of your account records before deleting (bounded per table for reliability; any
              truncated tables are flagged in the export).
            </li>
            <li>
              Select <strong>Delete Account</strong>, review the summary, and type{' '}
              <code className="rounded bg-subtle px-1.5 py-0.5 font-mono text-xs text-ink">
                DELETE
              </code>{' '}
              to confirm permanent removal.
            </li>
          </ol>
          <div className="mt-5 flex flex-wrap gap-3">
            <Link
              href="/profile?tab=security"
              className={buttonLinkClasses('primary', 'md')}
            >
              Open Profile Security
            </Link>
            <Link
              href="/auth/login?next=%2Fprofile%3Ftab%3Dsecurity"
              className={buttonLinkClasses('secondary', 'md')}
            >
              Sign In
            </Link>
          </div>
        </Card>

        <Card className="p-6">
          <h2 className="font-display text-lg font-semibold text-ink">
            What Is Deleted Immediately
          </h2>
          <ul className="mt-3 list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-ink-secondary">
            <li>Your authentication credentials, email address, and linked OAuth identities.</li>
            <li>Your profile record (username, display name, avatar URL, bio, home country).</li>
            <li>All registered mobile push notification tokens and notification preferences.</li>
            <li>Your notification inbox, forum votes, and cabinet working confirmations.</li>
            <li>
              Database references to your uploaded profile avatars, venue photos, pending
              venue-proposal photo drafts, and private problem-report attachments, plus any legacy
              Supabase Storage files under your account folder.
            </li>
          </ul>
        </Card>

        <Card className="p-6">
          <h2 className="font-display text-lg font-semibold text-ink">
            What Is Queued for Asynchronous Removal &amp; Cache Expiration
          </h2>
          <ul className="mt-3 list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-ink-secondary">
            <li>
              <strong>Cloudflare R2 media objects:</strong> Underlying R2 objects for your avatars,
              venue photos, and private problem-report images are marked for deletion and queued in
              the durable <code className="font-mono text-xs">media_deletion_outbox</code> for
              asynchronous background removal (automated production outbox-drain scheduling is
              pending production launch provisioning).
            </li>
            <li>
              <strong>Public CDN &amp; browser caches:</strong> Public avatars and venue photos are
              served with long-lived immutable cache headers (
              <code className="font-mono text-xs">max-age=31536000, immutable</code>). Previously
              cached copies at CDN edges or in user browsers are <strong>not</strong> instantly
              purged when the origin object is deleted and persist until cache expiration or
              eviction.
            </li>
          </ul>
        </Card>

        <Card className="p-6">
          <h2 className="font-display text-lg font-semibold text-ink">
            What Is Anonymized &amp; Retained for Community Integrity
          </h2>
          <ul className="mt-3 list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-ink-secondary">
            <li>
              Public community contributions (forum threads, forum replies, arcade revision history,
              venue proposals, problem reports, and moderation/flag audit records) have your user
              identifier detached (<code className="font-mono text-xs">NULL</code>) and are
              attributed to <strong>Deleted User</strong> so community discussions and venue edit
              trails remain coherent.
            </li>
            <li>
              <strong>Sole-Admin Exception:</strong> If your account is the sole remaining active
              administrator, assign another active admin before deleting your account.
            </li>
            <li>
              <strong>Irreversibility:</strong> Account deletion is permanent and cannot be undone
              once completed.
            </li>
          </ul>
        </Card>

        <Card className="p-6">
          <h2 className="font-display text-lg font-semibold text-ink">
            Related Policies &amp; Support
          </h2>
          <div className="mt-3">
            <SupportContactBlock />
          </div>
          <div className="mt-4 flex flex-wrap gap-4 text-sm">
            <Link href="/privacy" className="font-medium text-cobalt underline underline-offset-2">
              Privacy Policy
            </Link>
            <Link href="/terms" className="font-medium text-cobalt underline underline-offset-2">
              Terms of Service
            </Link>
          </div>
        </Card>
      </div>
    </main>
  );
}
