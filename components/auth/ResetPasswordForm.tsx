'use client';

import { useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { createBrowserSupabaseClient } from '@/lib/supabase/client';
import { mapPasswordUpdateError, type RecoveryLinkError } from '@/lib/auth/recovery';
import { Button, buttonLinkClasses } from '@/components/ui/Button';
import { FieldLabel, Input } from '@/components/ui/Input';

export interface ResetPasswordFormProps {
  configured: boolean;
  hasSession?: boolean;
  initialLinkError?: RecoveryLinkError | null;
}

const LINK_ERROR_MESSAGES: Record<RecoveryLinkError, string> = {
  expired:
    'This password reset link has expired. Request a new reset link and open it in the same browser.',
  invalid:
    'This password reset link is invalid, has already been used, or was opened in a different browser. Request a new reset link and try again.',
  missing:
    'Open this page from your password-reset email link to choose a new password. If your link expired or was already used, request a new one.',
};

export function ResetPasswordForm({
  configured,
  hasSession = false,
  initialLinkError = null,
}: ResetPasswordFormProps) {
  const router = useRouter();
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [status, setStatus] = useState<'idle' | 'submitting' | 'success' | 'error'>('idle');
  const [message, setMessage] = useState<string | null>(null);
  const [requiresNewLink, setRequiresNewLink] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (status === 'submitting') {
      return;
    }

    setMessage(null);
    setRequiresNewLink(false);

    if (newPassword.length < 8 || newPassword.length > 128) {
      setStatus('error');
      setMessage('Password must be between 8 and 128 characters.');
      return;
    }

    if (newPassword !== confirmPassword) {
      setStatus('error');
      setMessage('Passwords do not match.');
      return;
    }

    const supabase = createBrowserSupabaseClient();
    if (!supabase) {
      setStatus('error');
      setMessage('Authentication is not configured in this environment.');
      return;
    }

    setStatus('submitting');

    let updateError: { code?: string | null; message?: string | null } | null = null;
    try {
      const { error } = await supabase.auth.updateUser({ password: newPassword });
      updateError = error;
    } catch {
      updateError = { message: 'network_error' };
    }

    if (updateError) {
      const mapped = mapPasswordUpdateError(updateError);
      setStatus('error');
      setMessage(mapped.message);
      setRequiresNewLink(mapped.requiresNewLink);
      return;
    }

    // Revoke active sessions (including the temporary recovery session) so the user signs in
    // cleanly with their new password. Fall back to local sign-out if global logout fails offline.
    let signedOutGlobally = false;
    try {
      const { error: signOutError } = await supabase.auth.signOut({ scope: 'global' });
      if (!signOutError) {
        signedOutGlobally = true;
      } else {
        await supabase.auth.signOut({ scope: 'local' });
      }
    } catch {
      try {
        await supabase.auth.signOut({ scope: 'local' });
      } catch {
        // Password was already updated; still show success and prompt a fresh sign-in.
      }
    }

    setStatus('success');
    setNewPassword('');
    setConfirmPassword('');
    setMessage(
      signedOutGlobally
        ? 'Your password has been updated and active sessions have been signed out. Sign in with your new password.'
        : 'Your password has been updated. Sign in with your new password.'
    );
    router.refresh();
  }

  if (!configured) {
    return (
      <div className="rounded-lg border border-line bg-subtle p-4 text-sm text-ink-secondary">
        Supabase authentication is not configured in this local environment.
      </div>
    );
  }

  if (status === 'success') {
    return (
      <div className="space-y-4">
        <div
          role="status"
          className="rounded-lg border border-working/30 bg-working-bg px-3.5 py-3 text-sm text-working"
        >
          {message}
        </div>
        <Link
          href="/auth/login"
          onClick={(event) => {
            if (typeof window !== 'undefined' && process.env.NODE_ENV !== 'test') {
              event.preventDefault();
              window.location.assign('/auth/login');
            }
          }}
          className={buttonLinkClasses('primary', 'lg', 'w-full')}
        >
          Continue to Sign In
        </Link>
      </div>
    );
  }

  const effectiveLinkError: RecoveryLinkError | null =
    initialLinkError ?? (!hasSession ? 'missing' : null);

  if (effectiveLinkError) {
    return (
      <div className="space-y-4">
        <div
          role="alert"
          className="rounded-lg border border-broken/30 bg-broken-bg px-3.5 py-3 text-sm text-broken"
        >
          {LINK_ERROR_MESSAGES[effectiveLinkError]}
        </div>
        <Link
          href="/auth/login?mode=forgot"
          className={buttonLinkClasses('primary', 'lg', 'w-full')}
        >
          Request a New Reset Link
        </Link>
      </div>
    );
  }

  const errorAlertId = message ? 'reset-password-error' : undefined;

  return (
    <form onSubmit={handleSubmit} className="space-y-4" noValidate>
      {message ? (
        <div
          id="reset-password-error"
          role="alert"
          className="space-y-2 rounded-lg border border-broken/30 bg-broken-bg px-3.5 py-2.5 text-sm text-broken"
        >
          <p>{message}</p>
          {requiresNewLink ? (
            <p>
              <Link
                href="/auth/login?mode=forgot"
                className="font-semibold text-cobalt hover:underline"
              >
                Request a new reset link
              </Link>
            </p>
          ) : null}
        </div>
      ) : null}

      <div>
        <FieldLabel htmlFor="reset-new-password">New password</FieldLabel>
        <Input
          id="reset-new-password"
          name="newPassword"
          type="password"
          autoComplete="new-password"
          required
          minLength={8}
          maxLength={128}
          placeholder="At least 8 characters"
          value={newPassword}
          onChange={(e) => setNewPassword(e.target.value)}
          disabled={status === 'submitting'}
          aria-invalid={status === 'error' && Boolean(message)}
          aria-describedby={errorAlertId}
        />
      </div>

      <div>
        <FieldLabel htmlFor="reset-confirm-password">Confirm new password</FieldLabel>
        <Input
          id="reset-confirm-password"
          name="confirmPassword"
          type="password"
          autoComplete="new-password"
          required
          minLength={8}
          maxLength={128}
          placeholder="Re-enter your new password"
          value={confirmPassword}
          onChange={(e) => setConfirmPassword(e.target.value)}
          disabled={status === 'submitting'}
          aria-invalid={status === 'error' && Boolean(message)}
          aria-describedby={errorAlertId}
        />
      </div>

      <Button type="submit" disabled={status === 'submitting'} className="w-full" size="lg">
        {status === 'submitting' ? 'Updating password...' : 'Set New Password'}
      </Button>
    </form>
  );
}
