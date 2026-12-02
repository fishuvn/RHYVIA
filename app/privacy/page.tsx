import type { Metadata } from 'next';
import Link from 'next/link';
import { Card } from '@/components/ui/Card';
import { SupportContactBlock } from '@/components/legal/SupportContactBlock';

export const metadata: Metadata = {
  title: 'Privacy Policy — RHYVIA',
  description:
    'How RHYVIA handles account, profile, community, venue, moderation, location, and notification data across Web, Android, and Apple apps.',
};

export default function PrivacyPolicyPage() {
  return (
    <main className="mx-auto max-w-3xl px-4 py-10 sm:px-6 lg:px-8">
      <div className="mb-6">
        <p className="font-mono text-xs uppercase tracking-[0.14em] text-ink-muted">
          RHYVIA · Privacy &amp; Data Handling (Pre-Release Draft)
        </p>
        <h1 className="mt-2 font-display text-3xl font-semibold tracking-tight text-ink">
          Privacy Policy
        </h1>
        <p className="mt-3 text-sm leading-relaxed text-ink-secondary">
          This notice describes how the RHYVIA Web, Android, and Apple applications handle your
          data based on the current platform implementation. Formal legal-entity details and
          jurisdiction-specific statutory disclosures remain pending legal review prior to general
          production launch.
        </p>
      </div>

      <div className="space-y-6">
        <Card className="p-6">
          <h2 className="font-display text-lg font-semibold text-ink">
            1. Data Categories &amp; Purpose
          </h2>
          <dl className="mt-3 space-y-3 text-sm leading-relaxed text-ink-secondary">
            <div>
              <dt className="font-semibold text-ink">Account &amp; Authentication Data</dt>
              <dd>
                Email address, authentication credentials (hashed and managed by Supabase Auth), and
                optional linked OAuth provider identifiers (such as Discord when enabled) used to
                authenticate your session and protect your account.
              </dd>
            </div>
            <div>
              <dt className="font-semibold text-ink">Profile Data</dt>
              <dd>
                Username, optional display name, bio, avatar URL, home country code, and
                server-managed account status (<code className="font-mono text-xs">role</code> and{' '}
                <code className="font-mono text-xs">is_banned</code>) used to identify community
                contributions and enforce access controls.
              </dd>
            </div>
            <div>
              <dt className="font-semibold text-ink">Venue Contributions &amp; Problem Reports</dt>
              <dd>
                Submitted venue proposals, cabinet working confirmations, problem reports,
                associated uploaded photos or videos, and review notes used to keep arcade and
                cabinet availability accurate.
              </dd>
            </div>
            <div>
              <dt className="font-semibold text-ink">Community Forum Content</dt>
              <dd>
                Forum threads, replies, votes, and idempotency request identifiers used to operate
                community discussions and prevent duplicate submissions.
              </dd>
            </div>
            <div>
              <dt className="font-semibold text-ink">Moderation &amp; Safety Records</dt>
              <dd>
                Abuse reports (<code className="font-mono text-xs">content_flags</code>),
                moderation resolution notes, and server-enforced rate-limit counters used to
                protect users from spam and abuse.
              </dd>
            </div>
            <div>
              <dt className="font-semibold text-ink">Notifications &amp; Device Push Tokens</dt>
              <dd>
                In-app notification inbox entries, notification category preferences, and — only if
                you grant OS notification permission — a platform push token, app version, and
                salted/hashed device identifier used to deliver notifications to your device.
              </dd>
            </div>
            <div>
              <dt className="font-semibold text-ink">Transient Location Queries</dt>
              <dd>
                When you explicitly request nearby arcades, your coordinates are sent transiently to
                compute nearby results and are never stored in the RHYVIA database. Background
                location is never requested.
              </dd>
            </div>
          </dl>
        </Card>

        <Card className="p-6">
          <h2 className="font-display text-lg font-semibold text-ink">
            2. Public vs. Private Information &amp; Moderation Visibility
          </h2>
          <ul className="mt-3 list-disc space-y-2 pl-5 text-sm leading-relaxed text-ink-secondary">
            <li>
              <strong>Public by design:</strong> Profile handles/display names, published arcade
              listings and revision history, cabinet working counts, and visible forum threads and
              replies. Public venue APIs omit internal reporter, uploader, and verifier IDs.
            </li>
            <li>
              <strong>Private to you (and authorized administrators where needed):</strong> Email
              address, authentication credentials, notification inbox and preferences, registered
              device push tokens, pending venue change requests, and abuse reports (
              <code className="font-mono text-xs">content_flags</code>).
            </li>
            <li>
              <strong>Moderation visibility:</strong> Abuse reports are private and never
              automatically hide content. During initial release, moderation privileges for forum
              pin, lock, and hide actions are restricted to administrators (documented under M7.5
              Option A).
            </li>
          </ul>
        </Card>

        <Card className="p-6">
          <h2 className="font-display text-lg font-semibold text-ink">
            3. Push-Token Handling &amp; Diagnostics Posture
          </h2>
          <ul className="mt-3 list-disc space-y-2 pl-5 text-sm leading-relaxed text-ink-secondary">
            <li>
              Push notification tokens are stored strictly server-side with row-level security,
              omitted from account data exports, and purged automatically when you sign out, delete
              your account, or if an account is suspended.
            </li>
            <li>
              Live push provider delivery (FCM/APNs) is currently in dry-run / pre-release status
              and is not active for production users until separately enabled.
            </li>
            <li>
              <strong>Zero third-party ad, tracking, or crash-reporting SDKs:</strong> RHYVIA does
              not embed advertising identifiers (IDFA/AAID), behavioral analytics trackers, or
              third-party crash-reporting SDKs.
            </li>
          </ul>
        </Card>

        <Card className="p-6">
          <h2 className="font-display text-lg font-semibold text-ink">
            4. Data Export, Retention &amp; Permanent Account Deletion
          </h2>
          <ul className="mt-3 list-disc space-y-2 pl-5 text-sm leading-relaxed text-ink-secondary">
            <li>
              <strong>Self-service data export:</strong> Signed-in users can request a structured
              JSON export of account-owned records via{' '}
              <code className="font-mono text-xs">GET /functions/v1/account-export</code> (raw push
              tokens redacted).
            </li>
            <li>
              <strong>Immediate deletion on request:</strong> Permanent deletion via{' '}
              <Link href="/account/delete" className="font-medium text-cobalt underline underline-offset-2">
                /account/delete
              </Link>{' '}
              or in-app Profile settings removes your authentication account, profile, push tokens,
              notification inbox, preferences, forum votes, cabinet confirmations, and media stored
              under your user folder (<code className="font-mono text-xs">venue-media</code> and{' '}
              <code className="font-mono text-xs">report-media</code>).
            </li>
            <li>
              <strong>Anonymized community history:</strong> Public forum posts, threads, venue
              revisions, proposals, problem reports, and flag records have your user identifier
              detached (<code className="font-mono text-xs">NULL</code>) and display as{' '}
              <strong>Deleted User</strong> so shared community history stays coherent.
            </li>
            <li>
              <strong>Retention &amp; backups:</strong> Active data is retained while your account
              exists or until deleted. Exact automated infrastructure backup-rotation windows and
              statutory retention periods are pending final production operations review.
            </li>
          </ul>
        </Card>

        <Card className="p-6">
          <h2 className="font-display text-lg font-semibold text-ink">
            5. Third-Party Infrastructure &amp; Services
          </h2>
          <ul className="mt-3 list-disc space-y-2 pl-5 text-sm leading-relaxed text-ink-secondary">
            <li>
              <strong>Supabase:</strong> Provides PostgreSQL/PostGIS database storage,
              authentication, object storage for uploaded media, and Edge Functions.
            </li>
            <li>
              <strong>Vercel:</strong> Hosts and serves the RHYVIA web application and API routes.
            </li>
            <li>
              <strong>OpenFreeMap &amp; OpenStreetMap:</strong> Serves vector map tiles rendered on
              Web and native MapLibre screens (map data &copy; OpenStreetMap contributors, ODbL
              1.0).
            </li>
            <li>
              <strong>Photon (Komoot):</strong> Processes optional city/location search text sent
              via <code className="font-mono text-xs">/api/geocode</code> without transmitting user
              account credentials.
            </li>
          </ul>
        </Card>

        <Card className="p-6">
          <h2 className="font-display text-lg font-semibold text-ink">
            6. Unresolved Pre-Release Legal Review Items
          </h2>
          <p className="mt-3 text-sm leading-relaxed text-ink-secondary">
            Before general public launch, the following items must be finalized and verified by the
            project operator and legal counsel: legal data-controller entity name and physical
            address, jurisdiction-specific statutory rights notices (such as GDPR/CCPA applicability
            and data-protection contact), final database backup purge intervals, and dedicated
            operational support email configuration.
          </p>
        </Card>

        <Card className="p-6">
          <h2 className="font-display text-lg font-semibold text-ink">
            7. Contact &amp; Support
          </h2>
          <div className="mt-3">
            <SupportContactBlock />
          </div>
          <div className="mt-4 flex flex-wrap gap-4 text-sm">
            <Link href="/terms" className="font-medium text-cobalt underline underline-offset-2">
              Terms of Service
            </Link>
            <Link href="/account/delete" className="font-medium text-cobalt underline underline-offset-2">
              Account Deletion Instructions
            </Link>
          </div>
        </Card>
      </div>
    </main>
  );
}
