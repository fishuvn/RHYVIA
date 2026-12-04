'use client';

import { useActionState, useState, useTransition } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/Button';
import { FieldLabel, Input } from '@/components/ui/Input';
import { DiscordLogo, GoogleLogo } from '@/components/ui/ProviderLogos';
import { TurnstileWidget } from '@/components/security/TurnstileWidget';
import {
  signInWithEmailAction,
  signUpWithEmailAction,
  startOAuthSignInAction,
} from '@/actions/auth';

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
        <TurnstileWidget action="login" resetNonce={state && !state.ok ? 1 : 0} />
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
        <TurnstileWidget action="register" resetNonce={state ? 1 : 0} />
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
