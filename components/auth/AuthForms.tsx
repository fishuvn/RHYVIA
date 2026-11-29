'use client';

import { useActionState, useState, useTransition } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/Button';
import { FieldLabel, Input } from '@/components/ui/Input';
import {
  signInWithEmailAction,
  signUpWithEmailAction,
  startOAuthSignInAction,
} from '@/actions/auth';

function DiscordLogo() {
  return (
    <svg
      viewBox="0 0 24 24"
      className="h-4.5 w-4.5 shrink-0"
      fill="#5865F2"
      aria-hidden="true"
    >
      <path d="M20.317 4.37a19.791 19.791 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028 14.09 14.09 0 0 0 1.226-1.994.076.076 0 0 0-.041-.106 13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.03ZM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418Zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418Z" />
    </svg>
  );
}

function GoogleLogo() {
  return (
    <svg
      viewBox="0 0 24 24"
      className="h-4.5 w-4.5 shrink-0"
      aria-hidden="true"
    >
      <path
        fill="#4285F4"
        d="M23.745 12.27c0-.79-.07-1.54-.19-2.27h-11.3v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82Z"
      />
      <path
        fill="#34A853"
        d="M12.255 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96h-3.98v3.09C3.515 21.3 7.565 24 12.255 24Z"
      />
      <path
        fill="#FBBC05"
        d="M5.525 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62h-3.98a11.86 11.86 0 0 0 0 10.76l3.98-3.09Z"
      />
      <path
        fill="#EA4335"
        d="M12.255 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C18.205 1.19 15.495 0 12.255 0c-4.69 0-8.74 2.7-10.71 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96Z"
      />
    </svg>
  );
}

function OAuthButtons({ nextPath }: { nextPath?: string }) {
  const [pending, startTransition] = useTransition();
  const [oauthError, setOauthError] = useState<string | null>(null);

  const handleOAuth = (provider: 'discord' | 'google') => {
    setOauthError(null);
    startTransition(async () => {
      const res = await startOAuthSignInAction(provider, nextPath);
      if (res && !res.ok) {
        setOauthError(res.message);
      }
    });
  };

  return (
    <div className="space-y-2.5">
      <div className="flex flex-col gap-2.5">
        <Button
          variant="secondary"
          disabled={pending}
          onClick={() => handleOAuth('discord')}
          className="w-full gap-2.5"
        >
          <DiscordLogo />
          <span>Continue with Discord</span>
        </Button>
        <Button
          variant="secondary"
          disabled={pending}
          onClick={() => handleOAuth('google')}
          className="w-full gap-2.5"
        >
          <GoogleLogo />
          <span>Continue with Google</span>
        </Button>
      </div>
      {oauthError ? (
        <div role="alert" className="rounded-lg border border-broken/30 bg-broken-bg px-3.5 py-2 text-xs text-broken">
          {oauthError}
        </div>
      ) : null}
    </div>
  );
}

export function LoginForm({ nextPath, initialError }: { nextPath?: string; initialError?: string }) {
  const [state, formAction, isPending] = useActionState(signInWithEmailAction, null);

  return (
    <div className="space-y-6">
      <OAuthButtons nextPath={nextPath} />

      <div className="relative flex items-center py-1">
        <div className="grow border-t border-line" />
        <span className="mx-3 text-xs font-medium text-ink-muted">or sign in with email</span>
        <div className="grow border-t border-line" />
      </div>

      {initialError ? (
        <div role="alert" className="rounded-lg border border-broken/30 bg-broken-bg px-3.5 py-2.5 text-sm text-broken">
          OAuth sign-in did not complete. Try again or use email and password.
        </div>
      ) : null}

      {state && !state.ok ? (
        <div role="alert" className="rounded-lg border border-broken/30 bg-broken-bg px-3.5 py-2.5 text-sm text-broken">
          {state.message}
        </div>
      ) : null}

      <form action={formAction} className="space-y-4">
        {nextPath ? <input type="hidden" name="next" value={nextPath} /> : null}
        <div>
          <FieldLabel htmlFor="login-email">Email</FieldLabel>
          <Input
            id="login-email"
            name="email"
            type="email"
            autoComplete="email"
            required
            placeholder="player@example.com"
          />
        </div>
        <div>
          <FieldLabel htmlFor="login-password">Password</FieldLabel>
          <Input
            id="login-password"
            name="password"
            type="password"
            autoComplete="current-password"
            required
            minLength={8}
          />
        </div>
        <Button type="submit" disabled={isPending} className="w-full" size="lg">
          {isPending ? 'Signing in...' : 'Sign In'}
        </Button>
      </form>

      <p className="text-center text-sm text-ink-secondary">
        New to RHYVIA?{' '}
        <Link
          href={nextPath ? `/auth/register?next=${encodeURIComponent(nextPath)}` : '/auth/register'}
          className="font-semibold text-cobalt hover:underline"
        >
          Create an account
        </Link>
      </p>
    </div>
  );
}

export function RegisterForm({ nextPath }: { nextPath?: string }) {
  const [state, formAction, isPending] = useActionState(signUpWithEmailAction, null);

  return (
    <div className="space-y-6">
      <OAuthButtons nextPath={nextPath} />

      <div className="relative flex items-center py-1">
        <div className="grow border-t border-line" />
        <span className="mx-3 text-xs font-medium text-ink-muted">or register with email</span>
        <div className="grow border-t border-line" />
      </div>

      {state && !state.ok ? (
        <div role="alert" className="rounded-lg border border-broken/30 bg-broken-bg px-3.5 py-2.5 text-sm text-broken">
          {state.message}
        </div>
      ) : null}

      {state && state.ok ? (
        <div role="status" className="rounded-lg border border-working/30 bg-working-bg px-3.5 py-2.5 text-sm text-working">
          {state.data.message}
        </div>
      ) : null}

      <form action={formAction} className="space-y-4">
        {nextPath ? <input type="hidden" name="next" value={nextPath} /> : null}
        <div>
          <FieldLabel htmlFor="reg-username">Username</FieldLabel>
          <Input
            id="reg-username"
            name="username"
            type="text"
            autoComplete="username"
            required
            minLength={3}
            maxLength={32}
            pattern="^[a-zA-Z0-9_-]+$"
            placeholder="rhythm_traveler"
          />
          {state && !state.ok && state.fieldErrors?.username ? (
            <p className="mt-1 text-xs text-broken">{state.fieldErrors.username[0]}</p>
          ) : null}
        </div>
        <div>
          <FieldLabel htmlFor="reg-email">Email</FieldLabel>
          <Input
            id="reg-email"
            name="email"
            type="email"
            autoComplete="email"
            required
            placeholder="player@example.com"
          />
        </div>
        <div>
          <FieldLabel htmlFor="reg-password">Password</FieldLabel>
          <Input
            id="reg-password"
            name="password"
            type="password"
            autoComplete="new-password"
            required
            minLength={8}
            placeholder="At least 8 characters"
          />
        </div>
        <Button type="submit" disabled={isPending} className="w-full" size="lg">
          {isPending ? 'Creating account...' : 'Create Account'}
        </Button>
      </form>

      <p className="text-center text-sm text-ink-secondary">
        Already have an account?{' '}
        <Link
          href={nextPath ? `/auth/login?next=${encodeURIComponent(nextPath)}` : '/auth/login'}
          className="font-semibold text-cobalt hover:underline"
        >
          Sign in
        </Link>
      </p>
    </div>
  );
}
