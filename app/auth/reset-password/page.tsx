import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { Card } from '@/components/ui/Card';
import { ResetPasswordForm } from '@/components/auth/ResetPasswordForm';
import { buildRecoveryCallbackUrl, classifyRecoveryError } from '@/lib/auth/recovery';
import { isSupabaseConfigured } from '@/lib/env';
import { createServerSupabaseClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Reset Password — RHYVIA',
  description: 'Complete your RHYVIA password reset securely.',
};

interface ResetPasswordSearchParams {
  code?: string | string[];
  sb_flow_id?: string | string[];
  error?: string | string[];
  error_code?: string | string[];
  error_description?: string | string[];
}

function firstSearchParam(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default async function ResetPasswordPage({
  searchParams,
}: {
  searchParams?: Promise<ResetPasswordSearchParams>;
}) {
  const configured = isSupabaseConfigured();
  const params = searchParams ? await searchParams : {};
  const linkError = classifyRecoveryError({
    error: firstSearchParam(params.error),
    errorCode: firstSearchParam(params.error_code),
    errorDescription: firstSearchParam(params.error_description),
  });

  // Route any direct PKCE recovery callback code through /auth/callback so the code is
  // exchanged exactly once in a Route Handler where session cookies can be persisted.
  const code = firstSearchParam(params.code)?.trim();
  if (configured && !linkError && code) {
    redirect(
      buildRecoveryCallbackUrl({
        code,
        flowId: firstSearchParam(params.sb_flow_id)?.trim() || null,
      })
    );
  }

  let hasSession = false;
  if (configured && !linkError) {
    const supabase = await createServerSupabaseClient();
    if (supabase) {
      try {
        const {
          data: { user },
          error,
        } = await supabase.auth.getUser();
        hasSession = !error && Boolean(user);
      } catch {
        hasSession = false;
      }
    }
  }

  const initialLinkError = linkError ?? (configured && !hasSession ? 'missing' : null);

  return (
    <main className="mx-auto flex min-h-[70dvh] max-w-md flex-col justify-center px-4 py-12 sm:px-6">
      <div className="mb-6">
        <h1 className="font-display text-3xl font-extrabold tracking-tight text-ink">
          Set a New Password
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-ink-secondary">
          Open this page from your RHYVIA password-reset email link, then choose a new password of
          at least 8 characters.
        </p>
      </div>

      <Card className="p-6">
        <ResetPasswordForm
          configured={configured}
          hasSession={hasSession}
          initialLinkError={initialLinkError}
        />

        <p className="mt-6 text-center text-sm text-ink-secondary">
          Remembered your password?{' '}
          <Link href="/auth/login" className="font-semibold text-cobalt hover:underline">
            Back to Sign In
          </Link>
        </p>
      </Card>
    </main>
  );
}
