import type { Metadata } from 'next';
import Link from 'next/link';
import { Card } from '@/components/ui/Card';
import { SupportContactBlock } from '@/components/legal/SupportContactBlock';

export const metadata: Metadata = {
  title: 'Account Deletion & Data Retention — RHYVIA',
  description:
    'How to permanently delete your RHYVIA account, export your personal data, and understand what is deleted vs. anonymized.',
};

export default function AccountDeleteInfoPage() {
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
          You can export your personal data or permanently delete your RHYVIA account at any time
          directly inside the RHYVIA Android, Apple, or Web apps without contacting support.
        </p>
      </div>

      <div className="space-y-6">
        <Card className="p-6">
          <h2 className="font-display text-lg font-semibold text-ink">
            How to Delete Your Account
          </h2>
          <ol className="mt-3 list-decimal space-y-2 pl-5 text-sm leading-relaxed text-ink-secondary">
            <li>Sign in to RHYVIA on Android, iPhone/iPad, or Web.</li>
            <li>
              Open <strong>Profile &rarr; Security</strong>.
            </li>
            <li>
              (Optional) Select <strong>Export My Data</strong> to download a JSON copy of your
              account records before deleting.
            </li>
            <li>
              Select <strong>Delete Account</strong>, review the summary, and type{' '}
              <code className="rounded bg-surface-subtle px-1.5 py-0.5 font-mono text-xs text-ink">
                DELETE
              </code>{' '}
              to confirm permanent removal.
            </li>
          </ol>
          <div className="mt-5 flex flex-wrap gap-3">
            <Link
              href="/profile?tab=security"
              className="inline-flex items-center justify-center rounded-lg bg-accent px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-accent-hover"
            >
              Open Profile Security
            </Link>
            <Link
              href="/auth/login?next=/profile?tab=security"
              className="inline-flex items-center justify-center rounded-lg border border-border px-4 py-2 text-sm font-medium text-ink transition-colors hover:bg-surface-subtle"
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
              Your uploaded profile avatars, venue photos, and private problem-report attachments
              (legacy Supabase Storage folders removed directly; Cloudflare R2 media objects
              detached and queued in the durable media deletion outbox — automated production
              outbox-drain scheduling is pending production launch provisioning).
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
