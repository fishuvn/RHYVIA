/**
 * Shared-environment runtime safety guards (Gate E2.3 — R-03).
 *
 * RHYVIA intentionally operates both staging (https://rhyvia-staging.vercel.app)
 * and production (https://rhyvia.app) web deployments against one shared
 * Supabase project (`dfngybicrsbgbdwcefin`).
 *
 * IMPORTANT: Application-level flags do NOT provide database isolation.
 * All 24 public tables, auth.users, rate_limit_buckets, and Supabase Edge
 * Functions remain physically shared. These guards reduce blast radius by:
 *   1. Blocking staging runtimes from running internal outbox-drain workers by default.
 *   2. Preventing staging runtimes from binding R2 writes/deletes to protected
 *      production buckets (`rhyvia`, `rhyvia-media-private`).
 */

export type RhyviaAppEnvironment = 'production' | 'staging' | 'development' | 'test';

export const DEFAULT_PROTECTED_PRODUCTION_BUCKETS: readonly string[] = [
  'rhyvia',
  'rhyvia-media-private',
];

export type RuntimeGuardResult =
  | { ok: true; appEnv: RhyviaAppEnvironment }
  | {
      ok: false;
      status: 403 | 503;
      code: 'STAGING_WORKER_DISABLED' | 'PRODUCTION_BUCKET_COLLISION';
      error: string;
    };

function clean(value: string | undefined): string {
  return value?.trim() ?? '';
}

function parseOriginHostname(rawUrl: string): string | null {
  if (!rawUrl) return null;
  try {
    return new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return null;
  }
}

export function resolveAppEnvironment(
  env: Record<string, string | undefined> = process.env
): RhyviaAppEnvironment {
  const explicit = (clean(env.RHYVIA_APP_ENV) || clean(env.NEXT_PUBLIC_APP_ENV)).toLowerCase();
  if (explicit === 'production' || explicit === 'staging' || explicit === 'development' || explicit === 'test') {
    return explicit;
  }

  const siteHost = parseOriginHostname(clean(env.NEXT_PUBLIC_SITE_URL));
  if (siteHost === 'rhyvia-staging.vercel.app' || siteHost === 'staging.rhyvia.app') {
    return 'staging';
  }
  if (siteHost === 'rhyvia.app' || siteHost === 'www.rhyvia.app') {
    return 'production';
  }

  const vercelEnv = clean(env.VERCEL_ENV).toLowerCase();
  if (vercelEnv === 'preview') return 'staging';
  if (vercelEnv === 'production') return 'production';

  if (clean(env.NODE_ENV).toLowerCase() === 'test') return 'test';
  return 'development';
}

export function getProtectedProductionBuckets(
  env: Record<string, string | undefined> = process.env
): ReadonlySet<string> {
  const buckets = new Set<string>(DEFAULT_PROTECTED_PRODUCTION_BUCKETS);
  const extra = clean(env.RHYVIA_MEDIA_PRODUCTION_BUCKETS);
  if (extra) {
    for (const part of extra.split(',')) {
      const normalized = part.trim().toLowerCase();
      if (normalized) buckets.add(normalized);
    }
  }
  return buckets;
}

/**
 * Prevents a staging runtime from binding media uploads/deletions to protected
 * production R2 buckets when sharing one Supabase database.
 */
export function assertBucketsSafeForRuntime(
  configuredBuckets: readonly string[],
  env: Record<string, string | undefined> = process.env
): RuntimeGuardResult {
  const appEnv = resolveAppEnvironment(env);
  if (appEnv !== 'staging') {
    return { ok: true, appEnv };
  }

  if (clean(env.RHYVIA_STAGING_ALLOW_SHARED_BUCKETS).toLowerCase() === 'true') {
    return { ok: true, appEnv };
  }

  const protectedProd = getProtectedProductionBuckets(env);
  const colliding = configuredBuckets.filter((b) => protectedProd.has(b.trim().toLowerCase()));
  if (colliding.length > 0) {
    return {
      ok: false,
      status: 503,
      code: 'PRODUCTION_BUCKET_COLLISION',
      error: `Refusing staging media operation targeting protected production bucket(s): ${colliding.join(', ')}. Configure dedicated staging R2 buckets.`,
    };
  }

  return { ok: true, appEnv };
}

/**
 * Fails closed for internal media outbox-drain worker execution in staging.
 * Because media_deletion_outbox lives in the shared Supabase database, staging
 * must NOT drain outbox jobs unless explicitly opted in AND bound strictly to
 * non-production buckets.
 */
export function verifyOutboxWorkerEnvironment(
  env: Record<string, string | undefined> = process.env
): RuntimeGuardResult {
  const appEnv = resolveAppEnvironment(env);
  if (appEnv !== 'staging') {
    return { ok: true, appEnv };
  }

  if (clean(env.RHYVIA_MEDIA_WORKER_ALLOW_STAGING).toLowerCase() !== 'true') {
    return {
      ok: false,
      status: 403,
      code: 'STAGING_WORKER_DISABLED',
      error:
        'Outbox drain worker is disabled on staging deployments sharing the production Supabase database. Run outbox-drain from production or explicitly set RHYVIA_MEDIA_WORKER_ALLOW_STAGING=true with isolated staging buckets.',
    };
  }

  const configuredBuckets = [
    clean(env.CLOUDFLARE_R2_BUCKET),
    clean(env.CLOUDFLARE_R2_PRIVATE_BUCKET),
  ].filter(Boolean);

  return assertBucketsSafeForRuntime(configuredBuckets, env);
}
