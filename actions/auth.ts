'use server';

import { revalidatePath } from 'next/cache';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { createPublicSupabaseClient } from '@/lib/supabase/public';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { readMaintenanceState } from '@/lib/maintenance/server';
import { DEFAULT_MAINTENANCE_MESSAGE } from '@/lib/maintenance/status';
import { resolveRequestOrigin } from '@/lib/auth/origin';
import { buildPasswordRecoveryRedirectUrl } from '@/lib/auth/recovery';
import { sanitizeNextPath } from '@/lib/auth/safe-next';
import { fail, ok, type ActionResult } from '@/lib/errors';
import { extractTrustedClientIp, verifyTurnstileToken } from '@/lib/security/turnstile';

async function readPublicMaintenanceState() {
  try {
    return await readMaintenanceState(createPublicSupabaseClient());
  } catch {
    return await readMaintenanceState(null);
  }
}

async function resolveActionClientIp(): Promise<string | undefined> {
  try {
    const hdrs = await headers();
    return extractTrustedClientIp(hdrs);
  } catch {
    return undefined;
  }
}

const emailAuthSchema = z.object({
  email: z.string().trim().email('Enter a valid email address.'),
  password: z.string().min(8, 'Password must be at least 8 characters.').max(128),
  next: z.string().optional(),
});

const resetRequestSchema = z.object({
  email: z.string().trim().email('Enter a valid email address.'),
});

const registerSchema = emailAuthSchema.extend({
  username: z
    .string()
    .trim()
    .min(3, 'Username must be at least 3 characters.')
    .max(32, 'Username must be at most 32 characters.')
    .regex(/^[a-zA-Z0-9_-]+$/, 'Use letters, numbers, underscores, and hyphens only.'),
});

export async function signInWithEmailAction(
  _prev: ActionResult<{ redirectTo: string }> | null,
  formData: FormData
): Promise<ActionResult<{ redirectTo: string }>> {
  const parsed = emailAuthSchema.safeParse({
    email: formData.get('email'),
    password: formData.get('password'),
    next: formData.get('next') ?? undefined,
  });

  if (!parsed.success) {
    return fail(
      'VALIDATION_ERROR',
      'Check your email and password.',
      parsed.error.flatten().fieldErrors
    );
  }

  const turnstileToken = formData.get('cf-turnstile-response');
  const turnstileCheck = await verifyTurnstileToken({
    token: typeof turnstileToken === 'string' ? turnstileToken : null,
    expectedAction: 'login',
    clientIp: await resolveActionClientIp(),
  });
  if (!turnstileCheck.ok) {
    return fail('FORBIDDEN', turnstileCheck.message);
  }

  const supabase = await createServerSupabaseClient();
  if (!supabase) {
    return fail('UNCONFIGURED', 'Supabase authentication is not configured in this environment.');
  }

  const { error } = await supabase.auth.signInWithPassword({
    email: parsed.data.email,
    password: parsed.data.password,
  });

  if (error) {
    return fail('UNAUTHENTICATED', 'Invalid email or password.');
  }

  const redirectTo = sanitizeNextPath(parsed.data.next, '/map');
  revalidatePath('/', 'layout');
  redirect(redirectTo);
}

export async function signUpWithEmailAction(
  _prev: ActionResult<{ message: string }> | null,
  formData: FormData
): Promise<ActionResult<{ message: string }>> {
  const parsed = registerSchema.safeParse({
    email: formData.get('email'),
    password: formData.get('password'),
    username: formData.get('username'),
    next: formData.get('next') ?? undefined,
  });

  if (!parsed.success) {
    return fail(
      'VALIDATION_ERROR',
      'Fix the highlighted registration fields.',
      parsed.error.flatten().fieldErrors
    );
  }

  const turnstileToken = formData.get('cf-turnstile-response');
  const turnstileCheck = await verifyTurnstileToken({
    token: typeof turnstileToken === 'string' ? turnstileToken : null,
    expectedAction: 'register',
    clientIp: await resolveActionClientIp(),
  });
  if (!turnstileCheck.ok) {
    return fail('FORBIDDEN', turnstileCheck.message);
  }

  const supabase = await createServerSupabaseClient();
  if (!supabase) {
    return fail('UNCONFIGURED', 'Supabase authentication is not configured in this environment.');
  }

  const maintenance = await readPublicMaintenanceState();
  if (maintenance.active) {
    return fail('FORBIDDEN', maintenance.message ?? DEFAULT_MAINTENANCE_MESSAGE);
  }

  const origin = await resolveRequestOrigin();
  const nextPath = sanitizeNextPath(parsed.data.next, '/map');

  const { data, error } = await supabase.auth.signUp({
    email: parsed.data.email,
    password: parsed.data.password,
    options: {
      emailRedirectTo: `${origin}/auth/callback?next=${encodeURIComponent(nextPath)}`,
      // Match handle_new_user() metadata lookup order (preferred_username, full_name)
      data: {
        preferred_username: parsed.data.username,
        full_name: parsed.data.username,
        username: parsed.data.username,
        display_name: parsed.data.username,
      },
    },
  });

  if (error) {
    console.error('[signUpWithEmailAction] signup error:', error.message);
    return fail('VALIDATION_ERROR', 'Could not create account with those credentials.');
  }

  if (data.session) {
    revalidatePath('/', 'layout');
    redirect(nextPath);
  }

  return ok({
    message: 'Account created. Check your email inbox to confirm your address before signing in.',
  });
}

export async function requestPasswordResetAction(
  _prev: ActionResult<{ message: string }> | null,
  formData: FormData
): Promise<ActionResult<{ message: string }>> {
  const parsed = resetRequestSchema.safeParse({
    email: formData.get('email'),
  });

  if (!parsed.success) {
    return fail(
      'VALIDATION_ERROR',
      'Enter a valid email address.',
      parsed.error.flatten().fieldErrors
    );
  }

  const turnstileToken = formData.get('cf-turnstile-response');
  const turnstileCheck = await verifyTurnstileToken({
    token: typeof turnstileToken === 'string' ? turnstileToken : null,
    expectedAction: 'reset_password',
    clientIp: await resolveActionClientIp(),
  });
  if (!turnstileCheck.ok) {
    return fail('FORBIDDEN', turnstileCheck.message);
  }

  const supabase = await createServerSupabaseClient();
  if (!supabase) {
    return fail('UNCONFIGURED', 'Supabase authentication is not configured in this environment.');
  }

  const maintenance = await readPublicMaintenanceState();
  if (maintenance.active) {
    return fail('FORBIDDEN', maintenance.message ?? DEFAULT_MAINTENANCE_MESSAGE);
  }

  const origin = await resolveRequestOrigin();
  try {
    const { error } = await supabase.auth.resetPasswordForEmail(parsed.data.email, {
      redirectTo: buildPasswordRecoveryRedirectUrl(origin),
    });

    if (error) {
      console.error('[requestPasswordResetAction] reset error:', error.message);
    }
  } catch (err) {
    console.error(
      '[requestPasswordResetAction] unexpected reset error:',
      err instanceof Error ? err.message : 'unknown error'
    );
    return fail(
      'INTERNAL_ERROR',
      'Unable to process your password reset request right now. Please try again later.'
    );
  }

  // Always return a generic message to prevent account email enumeration
  return ok({
    message: 'If an account exists for that email, a password reset link has been sent.',
  });
}

export async function startOAuthSignInAction(
  provider: 'discord' | 'google',
  next?: string
): Promise<ActionResult<{ url: string }>> {
  const supabase = await createServerSupabaseClient();
  if (!supabase) {
    return fail('UNCONFIGURED', 'Supabase authentication is not configured in this environment.');
  }

  const origin = await resolveRequestOrigin();
  const safeNext = sanitizeNextPath(next, '/map');

  const { data, error } = await supabase.auth.signInWithOAuth({
    provider,
    options: {
      redirectTo: `${origin}/auth/callback?next=${encodeURIComponent(safeNext)}`,
    },
  });

  if (error || !data.url) {
    console.error('[startOAuthSignInAction] oauth error:', error?.message);
    return fail('INTERNAL_ERROR', 'Could not start OAuth sign-in. Verify provider settings.');
  }

  redirect(data.url);
}

export async function signOutAction(): Promise<void> {
  const supabase = await createServerSupabaseClient();
  if (supabase) {
    await supabase.auth.signOut();
  }
  revalidatePath('/', 'layout');
  redirect('/');
}
