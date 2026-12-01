import type { Metadata } from 'next';
import Link from 'next/link';
import { Card } from '@/components/ui/Card';
import { ResetPasswordForm } from '@/components/auth/ResetPasswordForm';
import { isSupabaseConfigured } from '@/lib/env';

export const metadata: Metadata = {
  title: 'Reset Password — RHYVIA',
  description: 'Complete your RHYVIA password reset securely.',
};

export default function ResetPasswordPage() {
  const configured = isSupabaseConfigured();

  return (
    <main className="mx-auto flex min-h-[70vh] max-w-md flex-col justify-center px-4 py-12">
      <Card className="p-6 sm:p-8">
        <p className="font-mono text-xs uppercase tracking-[0.14em] text-ink-muted">
          RHYVIA · Account Recovery
        </p>
        <h1 className="mt-2 font-display text-2xl font-semibold tracking-tight text-ink">
          Set a New Password
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-ink-secondary">
          Open this page directly from your RHYVIA password-reset email link, then choose a new
          password of at least 8 characters.
        </p>

        <div className="mt-6">
          <ResetPasswordForm configured={configured} />
        </div>

        <p className="mt-6 text-center text-xs text-ink-muted">
          Remembered your password?{' '}
          <Link href="/auth/login" className="font-medium text-accent hover:underline">
            Back to Sign In
          </Link>
        </p>
      </Card>
    </main>
  );
}
