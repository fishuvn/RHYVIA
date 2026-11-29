import { AlertTriangle, Wrench } from 'lucide-react';

export interface SystemBannersProps {
  supabaseConfigured: boolean;
  isBanned: boolean;
}

export function SystemBanners({ supabaseConfigured, isBanned }: SystemBannersProps) {
  if (supabaseConfigured && !isBanned) {
    return null;
  }

  return (
    <div className="space-y-0">
      {!supabaseConfigured ? (
        <div
          role="status"
          className="border-b border-minor/30 bg-minor-bg px-4 py-2.5 text-sm text-minor"
        >
          <div className="mx-auto flex max-w-7xl items-center gap-2">
            <Wrench className="h-4 w-4 shrink-0" aria-hidden="true" />
            <p>
              Supabase is not configured yet. Set{' '}
              <code className="font-mono text-xs font-semibold">NEXT_PUBLIC_SUPABASE_URL</code> and{' '}
              <code className="font-mono text-xs font-semibold">NEXT_PUBLIC_SUPABASE_ANON_KEY</code>{' '}
              in <code className="font-mono text-xs">.env.local</code> to enable live venues, auth,
              song search, and forum writes.
            </p>
          </div>
        </div>
      ) : null}

      {isBanned ? (
        <div
          role="status"
          className="border-b border-broken/30 bg-broken-bg px-4 py-2.5 text-sm text-broken"
        >
          <div className="mx-auto flex max-w-7xl items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <p>
              <strong>Account Suspended:</strong> Your account currently has read-only access and
              cannot post, submit venues, or report problems.
            </p>
          </div>
        </div>
      ) : null}
    </div>
  );
}
