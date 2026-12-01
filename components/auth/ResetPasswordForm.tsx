'use client';

import { useState, type FormEvent } from 'react';
import Link from 'next/link';
import { createBrowserSupabaseClient } from '@/lib/supabase/client';
import { Button } from '@/components/ui/Button';

export function ResetPasswordForm({ configured }: { configured: boolean }) {
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [status, setStatus] = useState<'idle' | 'submitting' | 'success' | 'error'>('idle');
  const [message, setMessage] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage(null);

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
    const { error } = await supabase.auth.updateUser({ password: newPassword });

    if (error) {
      setStatus('error');
      setMessage(
        'Could not update password. Your recovery link may have expired — request a new reset email and try again.'
      );
      return;
    }

    setStatus('success');
    setNewPassword('');
    setConfirmPassword('');
    setMessage('Your password has been updated. You can now sign in with your new password.');
  }

  if (!configured) {
    return (
      <div className="rounded-lg border border-border bg-surface-subtle p-4 text-sm text-ink-secondary">
        Supabase authentication is not configured in this local environment.
      </div>
    );
  }

  if (status === 'success') {
    return (
      <div className="space-y-4">
        <div
          role="status"
          className="rounded-lg border border-emerald-600/30 bg-emerald-500/10 p-4 text-sm text-ink"
        >
          {message}
        </div>
        <Link
          href="/auth/login"
          className="inline-flex items-center justify-center rounded-lg bg-accent px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-accent-hover"
        >
          Continue to Sign In
        </Link>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4" noValidate>
      {message ? (
        <div
          role="alert"
          className="rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-sm text-ink"
        >
          {message}
        </div>
      ) : null}

      <div>
        <label htmlFor="reset-new-password" className="block text-sm font-medium text-ink">
          New password
        </label>
        <input
          id="reset-new-password"
          name="newPassword"
          type="password"
          autoComplete="new-password"
          required
          minLength={8}
          maxLength={128}
          value={newPassword}
          onChange={(e) => setNewPassword(e.target.value)}
          className="mt-1.5 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none"
        />
      </div>

      <div>
        <label htmlFor="reset-confirm-password" className="block text-sm font-medium text-ink">
          Confirm new password
        </label>
        <input
          id="reset-confirm-password"
          name="confirmPassword"
          type="password"
          autoComplete="new-password"
          required
          minLength={8}
          maxLength={128}
          value={confirmPassword}
          onChange={(e) => setConfirmPassword(e.target.value)}
          className="mt-1.5 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none"
        />
      </div>

      <Button type="submit" disabled={status === 'submitting'} className="w-full">
        {status === 'submitting' ? 'Updating password…' : 'Set New Password'}
      </Button>
    </form>
  );
}
