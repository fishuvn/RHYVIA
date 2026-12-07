import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { fail, ok } from '@/lib/errors';

const mockRequestPasswordResetAction = vi.fn();
const mockSignInWithEmailAction = vi.fn();
const mockSignUpWithEmailAction = vi.fn();
const mockStartOAuthSignInAction = vi.fn();
const mockCreateBrowserSupabaseClient = vi.fn();
const mockRouterRefresh = vi.fn();

vi.mock('@/actions/auth', () => ({
  requestPasswordResetAction: (...args: unknown[]) => mockRequestPasswordResetAction(...args),
  signInWithEmailAction: (...args: unknown[]) => mockSignInWithEmailAction(...args),
  signUpWithEmailAction: (...args: unknown[]) => mockSignUpWithEmailAction(...args),
  startOAuthSignInAction: (...args: unknown[]) => mockStartOAuthSignInAction(...args),
}));

vi.mock('@/lib/supabase/client', () => ({
  createBrowserSupabaseClient: () => mockCreateBrowserSupabaseClient(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    refresh: mockRouterRefresh,
    push: vi.fn(),
    replace: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    prefetch: vi.fn(),
  }),
}));

import { LoginForm } from '@/components/auth/AuthForms';
import { ResetPasswordForm } from '@/components/auth/ResetPasswordForm';

describe('LoginForm — Forgot password entry point', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('toggles from sign-in to forgot-password, preserves typed email, and submits to requestPasswordResetAction', async () => {
    mockRequestPasswordResetAction.mockResolvedValue(
      ok({
        message: 'If an account exists for that email, a password reset link has been sent.',
      })
    );

    render(<LoginForm />);

    const loginEmail = screen.getByLabelText('Email');
    fireEvent.change(loginEmail, { target: { value: 'player@example.com' } });

    fireEvent.click(screen.getByRole('button', { name: /forgot password\?/i }));

    expect(screen.getByRole('heading', { name: /reset your password/i })).toBeInTheDocument();
    const forgotEmail = screen.getByLabelText('Email') as HTMLInputElement;
    expect(forgotEmail.value).toBe('player@example.com');

    fireEvent.click(screen.getByRole('button', { name: /send reset link/i }));

    await waitFor(() => {
      expect(mockRequestPasswordResetAction).toHaveBeenCalledTimes(1);
    });

    const submittedFormData = mockRequestPasswordResetAction.mock.calls[0]?.[1] as FormData;
    expect(submittedFormData.get('email')).toBe('player@example.com');

    expect(await screen.findByRole('status')).toHaveTextContent(
      /If an account exists for that email, a password reset link has been sent\./i
    );

    fireEvent.click(screen.getByRole('button', { name: /back to sign in/i }));
    expect(screen.getByRole('button', { name: /^sign in$/i })).toBeInTheDocument();
  });

  it('shows validation and provider error states on forgot-password submission', async () => {
    mockRequestPasswordResetAction.mockResolvedValueOnce(
      fail('VALIDATION_ERROR', 'Enter a valid email address.', {
        email: ['Enter a valid email address.'],
      })
    );

    render(<LoginForm initialMode="forgot" />);

    const forgotEmail = screen.getByLabelText('Email');
    fireEvent.change(forgotEmail, { target: { value: 'invalid-email' } });
    fireEvent.click(screen.getByRole('button', { name: /send reset link/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Enter a valid email address.');
    expect(forgotEmail).toHaveAttribute('aria-invalid', 'true');

    mockRequestPasswordResetAction.mockResolvedValueOnce(
      fail(
        'INTERNAL_ERROR',
        'Unable to process your password reset request right now. Please try again later.'
      )
    );
    fireEvent.change(forgotEmail, { target: { value: 'player@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: /send reset link/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      /Unable to process your password reset request right now/i
    );
  });
});

describe('ResetPasswordForm — Validation, update, link errors & session teardown', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders unconfigured notice when Supabase is not configured', () => {
    render(<ResetPasswordForm configured={false} hasSession={false} />);
    expect(screen.getByText(/Supabase authentication is not configured/i)).toBeInTheDocument();
  });

  it('renders clear expired, invalid, and missing link states with CTA to request a new link', () => {
    const { rerender } = render(
      <ResetPasswordForm configured={true} hasSession={false} initialLinkError="expired" />
    );
    expect(screen.getByRole('alert')).toHaveTextContent(/link has expired/i);
    expect(screen.getByRole('link', { name: /request a new reset link/i })).toHaveAttribute(
      'href',
      '/auth/login?mode=forgot'
    );

    rerender(<ResetPasswordForm configured={true} hasSession={false} initialLinkError="invalid" />);
    expect(screen.getByRole('alert')).toHaveTextContent(/invalid, has already been used/i);

    rerender(<ResetPasswordForm configured={true} hasSession={false} initialLinkError="missing" />);
    expect(screen.getByRole('alert')).toHaveTextContent(/Open this page from your password-reset email/i);

    // Fail-closed default when hasSession is omitted
    rerender(<ResetPasswordForm configured={true} />);
    expect(screen.getByRole('alert')).toHaveTextContent(/Open this page from your password-reset email/i);
  });

  it('validates password length and confirmation match before calling updateUser', async () => {
    const updateUser = vi.fn();
    mockCreateBrowserSupabaseClient.mockReturnValue({ auth: { updateUser, signOut: vi.fn() } });

    render(<ResetPasswordForm configured={true} hasSession={true} />);

    fireEvent.change(screen.getByLabelText('New password'), { target: { value: 'short' } });
    fireEvent.change(screen.getByLabelText('Confirm new password'), { target: { value: 'short' } });
    fireEvent.click(screen.getByRole('button', { name: /set new password/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Password must be between 8 and 128 characters.'
    );
    expect(screen.getByLabelText('New password')).toHaveAttribute(
      'aria-describedby',
      'reset-password-error'
    );
    expect(updateUser).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('New password'), { target: { value: 'ValidPass123!' } });
    fireEvent.change(screen.getByLabelText('Confirm new password'), {
      target: { value: 'Different123!' },
    });
    fireEvent.click(screen.getByRole('button', { name: /set new password/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Passwords do not match.');
    expect(updateUser).not.toHaveBeenCalled();
  });

  it('updates password, signs out active sessions globally, refreshes router, and links to /auth/login', async () => {
    const updateUser = vi.fn().mockResolvedValue({ data: { user: { id: 'u1' } }, error: null });
    const signOut = vi.fn().mockResolvedValue({ error: null });
    mockCreateBrowserSupabaseClient.mockReturnValue({ auth: { updateUser, signOut } });

    render(<ResetPasswordForm configured={true} hasSession={true} />);

    fireEvent.change(screen.getByLabelText('New password'), {
      target: { value: 'NewStrongPass123!' },
    });
    fireEvent.change(screen.getByLabelText('Confirm new password'), {
      target: { value: 'NewStrongPass123!' },
    });
    fireEvent.click(screen.getByRole('button', { name: /set new password/i }));

    expect(await screen.findByRole('status')).toHaveTextContent(
      /password has been updated and active sessions have been signed out/i
    );
    expect(updateUser).toHaveBeenCalledTimes(1);
    expect(updateUser).toHaveBeenCalledWith({ password: 'NewStrongPass123!' });
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(signOut).toHaveBeenCalledWith({ scope: 'global' });
    expect(mockRouterRefresh).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('link', { name: /continue to sign in/i })).toHaveAttribute(
      'href',
      '/auth/login'
    );
  });

  it('falls back to local sign-out when global sign-out fails after a successful password update', async () => {
    const updateUser = vi.fn().mockResolvedValue({ data: { user: { id: 'u1' } }, error: null });
    const signOut = vi
      .fn()
      .mockResolvedValueOnce({ error: { message: 'network offline' } })
      .mockResolvedValueOnce({ error: null });
    mockCreateBrowserSupabaseClient.mockReturnValue({ auth: { updateUser, signOut } });

    render(<ResetPasswordForm configured={true} hasSession={true} />);

    fireEvent.change(screen.getByLabelText('New password'), {
      target: { value: 'NewStrongPass123!' },
    });
    fireEvent.change(screen.getByLabelText('Confirm new password'), {
      target: { value: 'NewStrongPass123!' },
    });
    fireEvent.click(screen.getByRole('button', { name: /set new password/i }));

    expect(await screen.findByRole('status')).toHaveTextContent(
      /Your password has been updated\. Sign in with your new password\./i
    );
    expect(signOut).toHaveBeenNthCalledWith(1, { scope: 'global' });
    expect(signOut).toHaveBeenNthCalledWith(2, { scope: 'local' });
    expect(mockRouterRefresh).toHaveBeenCalledTimes(1);
  });

  it('handles provider errors during password update cleanly without calling signOut', async () => {
    const updateUser = vi.fn().mockResolvedValue({
      data: { user: null },
      error: { code: 'same_password', message: 'New password should be different from the old password.' },
    });
    const signOut = vi.fn();
    mockCreateBrowserSupabaseClient.mockReturnValue({ auth: { updateUser, signOut } });

    render(<ResetPasswordForm configured={true} hasSession={true} />);

    fireEvent.change(screen.getByLabelText('New password'), {
      target: { value: 'ExistingPass123!' },
    });
    fireEvent.change(screen.getByLabelText('Confirm new password'), {
      target: { value: 'ExistingPass123!' },
    });
    fireEvent.click(screen.getByRole('button', { name: /set new password/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      /different from your previous password/i
    );
    expect(signOut).not.toHaveBeenCalled();

    updateUser.mockResolvedValueOnce({
      data: { user: null },
      error: { message: 'Auth session missing!' },
    });
    fireEvent.click(screen.getByRole('button', { name: /set new password/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/recovery link may have expired/i);
    expect(screen.getByRole('link', { name: /request a new reset link/i })).toHaveAttribute(
      'href',
      '/auth/login?mode=forgot'
    );
  });
});

describe('Auth recovery Tailwind v4 light/dark token correctness', () => {
  const ROOT = process.cwd();

  it('uses only defined RHYVIA theme tokens in auth pages and components (zero undefined accent/border tokens)', () => {
    const css = fs.readFileSync(path.join(ROOT, 'app/globals.css'), 'utf8');
    // Confirm both light (:root) and dark (:root[data-theme="dark"] & prefers-color-scheme: dark)
    // define the CSS variables backing our design tokens.
    for (const cssVar of [
      '--bg-surface',
      '--bg-subtle',
      '--border-default',
      '--border-strong',
      '--ink-primary',
      '--ink-secondary',
      '--accent-primary',
      '--accent-primary-hover',
      '--accent-map',
      '--status-working',
      '--status-working-bg',
      '--status-broken',
      '--status-broken-bg',
    ]) {
      const matches = css.match(new RegExp(`${cssVar}:`, 'g')) ?? [];
      expect(matches.length, `${cssVar} should be defined for light, explicit dark, and OS dark`).toBeGreaterThanOrEqual(3);
    }

    const authFiles = [
      'app/auth/login/page.tsx',
      'app/auth/register/page.tsx',
      'app/auth/reset-password/page.tsx',
      'components/auth/AuthForms.tsx',
      'components/auth/ResetPasswordForm.tsx',
    ];

    const forbiddenTokenPattern =
      /\b(?:bg-accent|hover:bg-accent-hover|text-accent|border-accent|focus:border-accent|border-border|bg-surface-subtle)\b/;

    for (const relPath of authFiles) {
      const source = fs.readFileSync(path.join(ROOT, relPath), 'utf8');
      expect(source, `${relPath} must not contain undefined Tailwind v4 tokens`).not.toMatch(
        forbiddenTokenPattern
      );
    }
  });

  it('renders ResetPasswordForm states with valid semantic tokens in both light and dark themes', async () => {
    const updateUser = vi.fn().mockResolvedValue({ data: { user: { id: 'u1' } }, error: null });
    const signOut = vi.fn().mockResolvedValue({ error: null });
    mockCreateBrowserSupabaseClient.mockReturnValue({ auth: { updateUser, signOut } });

    for (const theme of ['light', 'dark'] as const) {
      document.documentElement.dataset.theme = theme;
      const { container, unmount } = render(
        <ResetPasswordForm configured={true} hasSession={true} />
      );

      const newPasswordInput = screen.getByLabelText('New password');
      expect(newPasswordInput.className).toContain('border-line-strong');
      expect(newPasswordInput.className).toContain('bg-surface');
      expect(newPasswordInput.className).toContain('text-ink');
      expect(newPasswordInput.className).toContain('focus:border-cobalt');

      fireEvent.change(newPasswordInput, { target: { value: 'ThemeSafePass123!' } });
      fireEvent.change(screen.getByLabelText('Confirm new password'), {
        target: { value: 'ThemeSafePass123!' },
      });
      fireEvent.click(screen.getByRole('button', { name: /set new password/i }));

      const statusBanner = await screen.findByRole('status');
      expect(statusBanner.className).toContain('bg-working-bg');
      expect(statusBanner.className).toContain('text-working');

      const cta = screen.getByRole('link', { name: /continue to sign in/i });
      expect(cta.className).toContain('bg-vermilion');
      expect(cta.className).toContain('text-white');
      expect(container.innerHTML).not.toMatch(/bg-accent|border-border|bg-surface-subtle|text-accent/);

      unmount();
    }

    delete document.documentElement.dataset.theme;
  });
});
