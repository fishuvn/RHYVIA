'use server';

import { redirect } from 'next/navigation';
import { headers } from 'next/headers';
import { z } from 'zod';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { sanitizeNextPath } from '@/lib/auth/safe-next';
import { fail, ok, type ActionResult } from '@/lib/errors';
import { DEFAULT_SITE_URL, getPublicEnv } from '@/lib/env';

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
    .regex(/^[a-zA-Z0-9_-]+$/, 'Use letters, numbers, underscores, and hyphens only.'),
});

const SAFE_HOST_RE = /^[a-zA-Z0-9.-]+(?::\d{1,5})?$/;

async function resolveOrigin(): Promise<string> {
  const { siteUrl } = getPublicEnv();
  const configuredSiteUrl =
    process.env.NEXT_PUBLIC_SITE_URL && process.env.NEXT_PUBLIC_SITE_URL.trim().length > 0;

  // Prefer explicitly configured canonical NEXT_PUBLIC_SITE_URL to prevent host-header poisoning
  if (configuredSiteUrl || process.env.NODE_ENV === 'production') {
    try {
      const parsed = new URL(siteUrl);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return parsed.origin;
      }
    } catch {
      // Fall through to default below
    }
    return DEFAULT_SITE_URL;
  }

  // Local dev fallback only, with strict protocol and host validation
  const headerList = await headers();
  const rawHost = headerList.get('host')?.trim() ?? '';
  const rawProto = headerList.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
  const proto = rawProto === 'https' ? 'https' : 'http';

  if (rawHost && SAFE_HOST_RE.test(rawHost) && !rawHost.includes('..')) {
    return `${proto}://${rawHost}`;
  }

  return siteUrl;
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
    return fail('UNAUTHENTICATED', 'Invalid email or password.');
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
  redirect('/');
}
