import Link from 'next/link';
import { Wrench } from 'lucide-react';
import { Card } from '@/components/ui/Card';
import { DEFAULT_MAINTENANCE_MESSAGE } from '@/lib/maintenance/status';

export interface MaintenanceNoticeProps {
  message: string | null;
}

export function MaintenanceNotice({ message }: MaintenanceNoticeProps) {
  return (
    <div className="mx-auto max-w-2xl px-4 py-14 sm:px-6 lg:px-8">
      <Card className="p-6 sm:p-8">
        <section aria-labelledby="maintenance-heading" className="space-y-5">
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h1
                id="maintenance-heading"
                className="font-display text-2xl font-semibold tracking-tight text-ink sm:text-3xl"
              >
                RHYVIA is currently under maintenance
              </h1>
              <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-minor/30 bg-minor-bg px-3 py-1 text-xs font-semibold text-minor">
                <Wrench className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>Maintenance Mode</span>
              </span>
            </div>
            <p className="text-sm leading-relaxed text-ink-secondary">
              {DEFAULT_MAINTENANCE_MESSAGE}
            </p>
          </div>

          {message ? (
            <div
              role="status"
              className="rounded-lg border border-line bg-subtle px-4 py-3 text-sm leading-relaxed text-ink whitespace-pre-line"
            >
              {message}
            </div>
          ) : null}

          <div className="border-t border-line pt-4">
            <h2 id="maintenance-links-heading" className="text-sm font-semibold text-ink">
              Available during maintenance
            </h2>
            <nav
              aria-labelledby="maintenance-links-heading"
              className="mt-2.5 flex flex-wrap gap-x-5 gap-y-1 text-sm"
            >
              <Link
                href="/privacy"
                className="py-1 font-medium text-cobalt underline underline-offset-2 transition-colors hover:text-cobalt-hover"
              >
                Privacy Policy
              </Link>
              <Link
                href="/terms"
                className="py-1 font-medium text-cobalt underline underline-offset-2 transition-colors hover:text-cobalt-hover"
              >
                Terms of Service
              </Link>
              <Link
                href="/account/delete"
                className="py-1 font-medium text-cobalt underline underline-offset-2 transition-colors hover:text-cobalt-hover"
              >
                Account Deletion
              </Link>
              <Link
                href="/auth/login"
                className="py-1 font-medium text-cobalt underline underline-offset-2 transition-colors hover:text-cobalt-hover"
              >
                Sign In
              </Link>
            </nav>
          </div>
        </section>
      </Card>
    </div>
  );
}
