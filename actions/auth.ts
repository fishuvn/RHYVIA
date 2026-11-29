'use server';

import { redirect } from 'next/navigation';
import { headers } from 'next/headers';
import { z } from 'zod';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { sanitizeNextPath } from '@/lib/auth/safe-next';
import { fail, ok, type ActionResult } from '@/lib/errors';
import { getPublicEnv } from '@/lib/env';

const emailAuthSchema = z.object({
  email: z.string().trim().email('Enter a valid email address.'),
  password: z.string().min(8, 'Password must be at least 8 characters.').max(128),
  next: z.string().optional(),
});

const registerSchema = emailAuthSchema.extend({
  username: z
    .string()
    .trim()
    .min(3, 'Username must be at least 3 characters.')
    .max(32, 'Username must be at most 32 characters.')
    .regex(/^[a-zA-Z0-9_]+$/, 'Use letters, numbers, and underscores only.'),
});

async function resolveOrigin(): Promise<string> {
  const headerList = await headers();
  const host = headerList.get('x-forwarded-host') ?? headerList.get('host');
  const proto = headerList.get('x-forwarded-proto') ?? 'http';
  if (host) {
    return `${proto}://${host}`;
  }
  return getPublicEnv().siteUrl;
}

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

  const supabase = await createServerSupabaseClient();
  if (!supabase) {
    return fail('UNCONFIGURED', 'Supabase authentication is not configured in this environment.');
  }

  const { error } = await supabase.auth.signInWithPassword({
    email: parsed.data.email,
    password: parsed.data.password,
  });

  if (error) {
    return fail('UNAUTHENTICATED', error.message);
  }

  const redirectTo = sanitizeNextPath(parsed.data.next, '/map');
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

  const supabase = await createServerSupabaseClient();
  if (!supabase) {
    return fail('UNCONFIGURED', 'Supabase authentication is not configured in this environment.');
  }

  const origin = await resolveOrigin();
  const nextPath = sanitizeNextPath(parsed.data.next, '/map');

  const { data, error } = await supabase.auth.signUp({
    email: parsed.data.email,
    password: parsed.data.password,
    options: {
      emailRedirectTo: `${origin}/auth/callback?next=${encodeURIComponent(nextPath)}`,
      data: {
        username: parsed.data.username,
        display_name: parsed.data.username,
      },
    },
  });

  if (error) {
    return fail('VALIDATION_ERROR', error.message);
  }

  if (data.session) {
    redirect(nextPath);
  }

  return ok({
    message: 'Account created. Check your email inbox to confirm your address before signing in.',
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

  const origin = await resolveOrigin();
  const safeNext = sanitizeNextPath(next, '/map');

  const { data, error } = await supabase.auth.signInWithOAuth({
    provider,
    options: {
      redirectTo: `${origin}/auth/callback?next=${encodeURIComponent(safeNext)}`,
    },
  });

  if (error || !data.url) {
    return fail('INTERNAL_ERROR', error?.message ?? 'Could not start OAuth sign-in.');
  }

  redirect(data.url);
}

export async function signOutAction(): Promise<void> {
  const supabase = await createServerSupabaseClient();
  if (supabase) {
    await supabase.auth.signOut();
  }
  redirect('/');
}
