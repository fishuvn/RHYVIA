import type { Metadata } from 'next';
import Link from 'next/link';
import { Card } from '@/components/ui/Card';
import { SupportContactBlock } from '@/components/legal/SupportContactBlock';

export const metadata: Metadata = {
  title: 'Terms of Service — RHYVIA',
  description:
    'Community guidelines, acceptable use, user-generated content rules, moderation, and service limitations for RHYVIA.',
};

export default function TermsOfServicePage() {
  return (
    <main className="mx-auto max-w-3xl px-4 py-10 sm:px-6 lg:px-8">
      <div className="mb-6">
        <p className="font-mono text-xs uppercase tracking-[0.14em] text-ink-muted">
          RHYVIA · Terms &amp; Community Rules (Pre-Release Draft)
        </p>
        <h1 className="mt-2 font-display text-3xl font-semibold tracking-tight text-ink">
          Terms of Service
        </h1>
        <p className="mt-3 text-sm leading-relaxed text-ink-secondary">
          These pre-release terms outline the rules for using the RHYVIA Web, Android, and Apple
          applications. Legal entity identification, governing law, jurisdiction, and formal
          dispute-resolution clauses remain pending legal review prior to general production
          launch.
        </p>
      </div>

      <div className="space-y-6">
        <Card className="p-6">
          <h2 className="font-display text-lg font-semibold text-ink">
            1. Account Responsibilities &amp; Acceptable Use
          </h2>
          <ul className="mt-3 list-disc space-y-2 pl-5 text-sm leading-relaxed text-ink-secondary">
            <li>
              You are responsible for safeguarding your login credentials and all activity
              performed under your account.
            </li>
            <li>
              Do not attempt to bypass authentication, row-level security, rate limits, moderation
              restrictions, or API boundaries.
            </li>
            <li>
              Do not use automated scraping, flooding, or denial-of-service behavior against RHYVIA
              endpoints or connected map and geocoding services.
            </li>
          </ul>
        </Card>

        <Card className="p-6">
          <h2 className="font-display text-lg font-semibold text-ink">
            2. Community Behavior &amp; Prohibited Abuse
          </h2>
          <ul className="mt-3 list-disc space-y-2 pl-5 text-sm leading-relaxed text-ink-secondary">
            <li>
              Treat fellow rhythm-game players, venue staff, and contributors respectfully.
              Harassment, hate speech, threats, doxxing, impersonation, spam, and unlawful content
              are prohibited.
            </li>
            <li>
              Do not submit intentionally false arcade closures, fabricated cabinet problem reports,
              or malicious links and scripts.
            </li>
          </ul>
        </Card>

        <Card className="p-6">
          <h2 className="font-display text-lg font-semibold text-ink">
            3. User-Generated Content &amp; Abuse Reporting
          </h2>
          <ul className="mt-3 list-disc space-y-2 pl-5 text-sm leading-relaxed text-ink-secondary">
            <li>
              You are solely responsible for the accuracy and lawfulness of venue edits, cabinet
              confirmations, problem reports, uploaded photos (images only in v1), and forum posts
              you submit.
            </li>
            <li>
              Signed-in users may report abusive forum threads and replies in the Web application.
              Abuse reports are kept private for review and do not automatically hide reported
              content.
            </li>
          </ul>
        </Card>

        <Card className="p-6">
          <h2 className="font-display text-lg font-semibold text-ink">
            4. Moderation &amp; Enforcement
          </h2>
          <ul className="mt-3 list-disc space-y-2 pl-5 text-sm leading-relaxed text-ink-secondary">
            <li>
              Authorized reviewers may approve or reject venue proposals, update problem report
              statuses, dismiss or action abuse flags, hide or lock forum content, and suspend
              accounts that violate these rules.
            </li>
            <li>
              Moderation permissions are enforced server-side for authorized moderator and
              administrator accounts. During initial release, standalone forum pin, lock, and hide
              role assignments are operationally restricted to administrators (documented under M7.5
              Option A; database and action guards permit both authorized moderators and
              administrators).
            </li>
          </ul>
        </Card>

        <Card className="p-6">
          <h2 className="font-display text-lg font-semibold text-ink">
            5. Intellectual Property Ownership &amp; Permissions
          </h2>
          <ul className="mt-3 list-disc space-y-2 pl-5 text-sm leading-relaxed text-ink-secondary">
            <li>
              You retain ownership of original text, photos, and media you contribute. By
              submitting public contributions to RHYVIA, you grant a non-exclusive, worldwide,
              royalty-free permission to host, display, and preserve those contributions as part of
              the community arcade directory and forum (including anonymized retention after
              account deletion).
            </li>
            <li>
              RHYVIA&apos;s own source code is published under open-source licenses (AGPL-3.0-only
              for backend/web and Apache-2.0 for native Android and Apple clients), excluding
              RHYVIA trademarks and brand assets.
            </li>
          </ul>
        </Card>

        <Card className="p-6">
          <h2 className="font-display text-lg font-semibold text-ink">
            6. Third-Party Trademarks, Music, Charts, Artwork &amp; Media
          </h2>
          <ul className="mt-3 list-disc space-y-2 pl-5 text-sm leading-relaxed text-ink-secondary">
            <li>
              All rhythm-game titles, arcade hardware names, song titles, artist credits, chart
              data, logos, and trademarks referenced on RHYVIA belong exclusively to their
              respective owners. RHYVIA is an independent community project and is not affiliated
              with, sponsored by, or endorsed by any game publisher or arcade operator.
            </li>
            <li>
              Do not upload copyrighted audio, video, jacket artwork, or proprietary game assets
              that you do not have permission to share.
            </li>
          </ul>
        </Card>

        <Card className="p-6">
          <h2 className="font-display text-lg font-semibold text-ink">
            7. Account Suspension &amp; Deletion
          </h2>
          <ul className="mt-3 list-disc space-y-2 pl-5 text-sm leading-relaxed text-ink-secondary">
            <li>
              Suspended accounts lose write and moderation privileges immediately and have active
              push notification tokens removed.
            </li>
            <li>
              You may permanently delete your account at any time using the instructions at{' '}
              <Link href="/account/delete" className="font-medium text-cobalt underline underline-offset-2">
                /account/delete
              </Link>{' '}
              or in-app Profile settings. Deletion is irreversible once confirmed.
            </li>
          </ul>
        </Card>

        <Card className="p-6">
          <h2 className="font-display text-lg font-semibold text-ink">
            8. Service Availability &amp; Limitations
          </h2>
          <p className="mt-3 text-sm leading-relaxed text-ink-secondary">
            RHYVIA is provided on a community-maintained, &ldquo;as is&rdquo; and &ldquo;as
            available&rdquo; basis without warranties of continuous uptime, uninterrupted delivery,
            or real-time accuracy of crowdsourced arcade hours, pricing, or cabinet condition.
            Always verify venue access directly with the arcade operator before traveling.
          </p>
        </Card>

        <Card className="p-6">
          <h2 className="font-display text-lg font-semibold text-ink">
            9. Contact, Support &amp; Pending Legal Review
          </h2>
          <p className="mt-3 text-sm leading-relaxed text-ink-secondary">
            Notice: Legal operator identity, registered address, governing law, and formal
            dispute-resolution procedures have not yet been finalized and require formal legal
            review before general production release.
          </p>
          <div className="mt-3">
            <SupportContactBlock />
          </div>
          <div className="mt-4 flex flex-wrap gap-4 text-sm">
            <Link href="/privacy" className="font-medium text-cobalt underline underline-offset-2">
              Privacy Policy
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
