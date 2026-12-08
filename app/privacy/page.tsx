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
          This pre-release draft notice describes how the RHYVIA Web application (and future mobile
          clients when released) currently handles your data based on the actual codebase
          implementation. RHYVIA is currently operated as an individual pre-release project
          (attribution per <code className="font-mono text-xs">NOTICE</code>: Pham Minh Duc /{' '}
          <code className="font-mono text-xs">fishuvn</code>). Formal legal-controller
          identification, correspondence address, governing jurisdiction, and statutory privacy
          disclosures remain pending legal review prior to general production launch.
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
                optional linked OAuth provider identifiers (Discord and Google when enabled) used to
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
                associated uploaded photos (images only in v1), and review notes used to keep arcade
                and cabinet availability accurate.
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
                When you explicitly request nearby arcades, your browser requests one-shot
                foreground geolocation and sends coordinates transiently to{' '}
                <code className="font-mono text-xs">/api/venues/nearby</code> (which responds with{' '}
                <code className="font-mono text-xs">private, no-store</code> cache headers so
                coordinates are not stored in shared CDN caches). Coordinates are never stored in
                the RHYVIA database, and background location is never requested, though standard
                hosting HTTP request telemetry may transiently process request metadata.
              </dd>
            </div>
            <div>
              <dt className="font-semibold text-ink">Essential Cookies, Browser Storage &amp; Network Security Telemetry</dt>
              <dd>
                The Web application uses strictly necessary Supabase Auth session cookies to keep
                you signed in and browser <code className="font-mono text-xs">localStorage</code>{' '}
                (<code className="font-mono text-xs">rhyvia-theme</code>) to remember your daylight
                or night theme preference. For abuse prevention and rate limiting, server routes
                hold client IP addresses transiently in ephemeral memory windows, forward the client
                IP (<code className="font-mono text-xs">remoteip</code>) to Cloudflare Turnstile
                Siteverify on protected forms when Turnstile is enabled, and load map tiles directly
                from OpenFreeMap in your browser.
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
              <strong>Public by design:</strong> Minimal public profile projections (
              <code className="font-mono text-xs">username</code>,{' '}
              <code className="font-mono text-xs">display_name</code>, and{' '}
              <code className="font-mono text-xs">avatar_url</code> via{' '}
              <code className="font-mono text-xs">get_public_profiles</code>, omitting account
              roles, suspension flags, bio, home country, and account-creation dates), published
              arcade listings and non-PII revision summaries, cabinet working counts, and visible
              forum threads and replies. Public HTTP venue/report endpoints and public
              problem-report/revision RPCs omit internal reporter, uploader, moderator, and
              media-object identifiers, and <code className="font-mono text-xs">media_objects</code>{' '}
              metadata is restricted to owners and authorized moderators/administrators.
            </li>
            <li>
              <strong>Private to you (and authorized non-banned moderators/administrators where needed):</strong>{' '}
              Email address, authentication credentials, account role and suspension status,
              notification inbox and preferences, registered device push tokens, pending venue
              change requests, private problem-report attachments (<code className="font-mono text-xs">report_media</code>),
              and abuse reports (<code className="font-mono text-xs">content_flags</code>).
            </li>
            <li>
              <strong>Moderation visibility:</strong> Abuse reports on Web forum threads and replies
              are private and never automatically hide content. Moderation permissions are enforced
              server-side for authorized moderator and administrator accounts; during initial
              release, assigning forum pin, lock, and hide responsibilities exclusively to
              administrators is an operational role-assignment policy (documented under M7.5 Option
              A) rather than a separate server-side admin-only lock.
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
              omitted from account data exports, and purged automatically on mobile sign-out, Web{' '}
              <strong>Sign out all devices</strong>, permanent account deletion, or account
              suspension.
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
              <strong>Self-service data export:</strong> Signed-in users can download a structured
              JSON export of account-owned records from <strong>Profile &rarr; Security</strong> (via{' '}
              <code className="font-mono text-xs">GET /functions/v1/account-export</code>, with raw
              push tokens redacted). Exports include profile, linked identity providers (provider
              and timestamp only), venue proposals, revisions, photos, media metadata, forum
              activity, confirmations, flags, notifications, preferences, and redacted device
              records, bounded to up to 5,000 rows per table for reliability (any truncated tables
              are explicitly listed in <code className="font-mono text-xs">truncatedTables</code>).
            </li>
            <li>
              <strong>Immediate deletion vs. asynchronous object removal &amp; cache expiration:</strong>{' '}
              Permanent deletion via <strong>Profile &rarr; Security</strong> (documented at{' '}
              <Link href="/account/delete" className="font-medium text-cobalt underline underline-offset-2">
                /account/delete
              </Link>
              ) immediately removes your authentication account, profile, push tokens, notification
              inbox, preferences, forum votes, cabinet confirmations, pending venue-proposal photo
              references, and legacy Supabase Storage files, and detaches your Cloudflare R2 media
              references while queueing R2 object deletion asynchronously in the durable{' '}
              <code className="font-mono text-xs">media_deletion_outbox</code>. Public avatars and
              venue photos are served with long-lived immutable cache headers (
              <code className="font-mono text-xs">max-age=31536000, immutable</code>), so previously
              cached CDN or browser copies are <strong>not</strong> instantly purged when an object
              is deleted.{' '}
              <em>
                [Pending Production Operations Setup: automated scheduled outbox-drain cron and
                CDN/edge cache-invalidation behavior require final production verification before
                launch.]
              </em>
            </li>
            <li>
              <strong>Media privacy &amp; metadata handling (image-only v1):</strong> Problem-report
              video uploads are disabled for v1. JPEG, PNG, and WebP images uploaded through the M8
              media pipeline are validated server-side and stripped of EXIF/GPS metadata (retaining
              only a minimal synthesized orientation tag for rotated JPEGs so photos display
              upright). AVIF images containing detected EXIF or XMP metadata are rejected rather
              than stripped. Legacy Supabase Storage buckets retained only for pre-M8 backward
              compatibility do not perform server-side EXIF stripping. In the intended production
              media architecture (staged for verification, not yet live in production), public venue
              photos and avatars are stored in a public Cloudflare R2 bucket, while problem-report
              attachments are isolated in a separate private Cloudflare R2 bucket with public access
              disabled and accessed only via short-lived server-authorized signed URLs.
            </li>
            <li>
              <strong>Anonymized community history:</strong> Public forum posts, threads, venue
              revisions, proposals, problem reports, and flag records have your user identifier
              detached (<code className="font-mono text-xs">NULL</code>) and display as{' '}
              <strong>Deleted User</strong> so shared community history stays coherent.
            </li>
            <li>
              <strong>Retention &amp; backups [Placeholder — Pending Owner &amp; Legal Review]:</strong>{' '}
              Active data is retained while your account exists or until deleted. Exact automated
              database backup retention windows, off-provider backup purge intervals, and statutory
              retention periods are <strong>not yet finalized</strong> and must be confirmed by the
              operator and legal counsel once production infrastructure is provisioned.
            </li>
          </ul>
        </Card>

        <Card className="p-6">
          <h2 className="font-display text-lg font-semibold text-ink">
            5. Third-Party Infrastructure &amp; Subprocessors (Current &amp; Intended Production)
          </h2>
          <p className="mt-2 text-xs text-ink-muted">
            Status note: Production infrastructure has not yet been provisioned. The list below
            identifies currently integrated platform providers and intended production subprocessors
            requiring final contract and legal verification before general launch.
          </p>
          <ul className="mt-3 list-disc space-y-2 pl-5 text-sm leading-relaxed text-ink-secondary">
            <li>
              <strong>Supabase:</strong> Provides PostgreSQL/PostGIS database storage,
              authentication, legacy object storage, and Edge Functions.
            </li>
            <li>
              <strong>Vercel:</strong> Hosts and serves the RHYVIA web application and API routes.
            </li>
            <li>
              <strong>Cloudflare (Intended Production Media &amp; Edge Security):</strong> Intended
              to provide Cloudflare R2 object storage (separate public and private media buckets),
              DNS/edge security, and Cloudflare Turnstile anti-abuse verification on selected
              authentication and abuse-sensitive web forms.{' '}
              <em>
                [Status: Staging R2 buckets exist; production DNS, production R2 buckets, and live
                Turnstile widgets are not yet provisioned.]
              </em>
            </li>
            <li>
              <strong>Discord &amp; Google (Optional OAuth Sign-In):</strong> If you choose to sign
              in or link an external identity via Discord or Google OAuth (when enabled), those
              providers authenticate your sign-in and share basic account identifiers with Supabase
              Auth.
            </li>
            <li>
              <strong>Transactional Email Provider [Placeholder — Pending Selection]:</strong>{' '}
              Production custom SMTP provider for account confirmation and password-recovery emails
              has not yet been selected or provisioned.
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
            <li>
              <strong>Firebase Cloud Messaging (Google) &amp; Apple Push Notification service (Planned):</strong>{' '}
              Push delivery remains in dry-run status and is not enabled for production users until
              separately provisioned and disclosed.
            </li>
          </ul>
        </Card>

        <Card className="p-6">
          <h2 className="font-display text-lg font-semibold text-ink">
            6. Unresolved Pre-Release Owner &amp; Legal Placeholders
          </h2>
          <ul className="mt-3 list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-ink-secondary">
            <li>
              <strong>[Placeholder — Legal Controller]:</strong> Operating legal entity name,
              physical service/mailing address, and governing jurisdiction.
            </li>
            <li>
              <strong>[Placeholder — Statutory Rights &amp; DPO Contact]:</strong> Final GDPR, UK
              GDPR, CCPA/CPRA, and regional privacy-rights disclosures reviewed by legal counsel.
            </li>
            <li>
              <strong>[Placeholder — Retention &amp; Backup Purge Schedule]:</strong> Verified
              production database backup rotation, off-provider backup deletion window, and R2
              outbox drain SLA.
            </li>
            <li>
              <strong>[Placeholder — Support, Privacy &amp; DMCA Contacts]:</strong> Live
              operational support email/URL, copyright/DMCA designated agent, and security
              disclosure contact (<code className="font-mono text-xs">SECURITY.md</code>).
            </li>
          </ul>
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
