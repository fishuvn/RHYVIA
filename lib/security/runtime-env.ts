/**
 * Shared-environment runtime safety guards (Gate E2.3 — R-03).
 *
 * RHYVIA intentionally operates both staging (https://rhyvia-staging.vercel.app)
 * and production (https://rhyvia.fishu.io.vn) web deployments against one shared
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
  if (!rawUrl || rawUrl.includes('@')) return null;
  try {
    const normalized = rawUrl.includes('://') ? rawUrl : `https://${rawUrl}`;
    const parsed = new URL(normalized);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    if (parsed.username || parsed.password) return null;
    return parsed.hostname.toLowerCase();
  } catch {
    return null;
  }
}

const STAGING_HOSTNAMES = new Set<string>([
  'rhyvia-staging.vercel.app',
  'staging.rhyvia.app',
]);

const PRODUCTION_HOSTNAMES = new Set<string>([
  'rhyvia.fishu.io.vn',
  'rhyvia.app',
  'www.rhyvia.app',
]);

export function resolveAppEnvironment(
  env: Record<string, string | undefined> = process.env
): RhyviaAppEnvironment {
  const rawSiteUrl = clean(env.NEXT_PUBLIC_SITE_URL);
  const rawVercelProdUrl = clean(env.VERCEL_PROJECT_PRODUCTION_URL);
  const rawVercelUrl = clean(env.VERCEL_URL);
  const siteHost = parseOriginHostname(rawSiteUrl);
  const vercelProdHost = parseOriginHostname(rawVercelProdUrl);
  const vercelHost = parseOriginHostname(rawVercelUrl);
  const hasMalformedHost =
    (rawSiteUrl.length > 0 && !siteHost) ||
    (rawVercelProdUrl.length > 0 && !vercelProdHost) ||
    (rawVercelUrl.length > 0 && !vercelHost);
  const candidateHosts = [siteHost, vercelProdHost, vercelHost].filter((h): h is string =>
    Boolean(h)
  );

  // 1. Any known staging hostname ALWAYS fails closed to 'staging', regardless of
  //    VERCEL_ENV=production or a conflicting RHYVIA_APP_ENV / NEXT_PUBLIC_APP_ENV.
  if (candidateHosts.some((host) => STAGING_HOSTNAMES.has(host))) {
    return 'staging';
  }

  const vercelEnv = clean(env.VERCEL_ENV).toLowerCase();
  const nodeEnv = clean(env.NODE_ENV).toLowerCase();
  const serverExplicit = clean(env.RHYVIA_APP_ENV).toLowerCase();
  const publicExplicit = clean(env.NEXT_PUBLIC_APP_ENV).toLowerCase();

  // 2. Trusted server-only RHYVIA_APP_ENV (fail closed on malformed or conflicting signals)
  if (serverExplicit) {
    if (
      serverExplicit !== 'production' &&
      serverExplicit !== 'staging' &&
      serverExplicit !== 'development' &&
      serverExplicit !== 'test'
    ) {
      return 'staging';
    }
    if (serverExplicit === 'production') {
      // Conflicting non-production Vercel/public/dev signal, malformed URL, or non-production host -> fail closed to 'staging'
      if (
        hasMalformedHost ||
        (vercelEnv && vercelEnv !== 'production') ||
        (publicExplicit && publicExplicit !== 'production') ||
        nodeEnv === 'development' ||
        (vercelProdHost && !PRODUCTION_HOSTNAMES.has(vercelProdHost)) ||
        (siteHost && !PRODUCTION_HOSTNAMES.has(siteHost))
      ) {
        return 'staging';
      }
      return 'production';
    }
    return serverExplicit;
  }

  // 3. Trusted Vercel deployment environment takes precedence over VERCEL_PROJECT_PRODUCTION_URL
  //    and NEXT_PUBLIC_SITE_URL (Vercel injects VERCEL_PROJECT_PRODUCTION_URL on every
  //    Preview deployment of the production project).
  if (vercelEnv) {
    if (vercelEnv === 'preview') return 'staging';
    if (vercelEnv === 'development') return 'development';
    if (vercelEnv === 'production') {
      // Fail closed if NEXT_PUBLIC_APP_ENV declares non-production, local dev, or host is malformed/unrecognized
      if (hasMalformedHost || nodeEnv === 'development') {
        return 'staging';
      }
      if (publicExplicit && publicExplicit !== 'production') {
        return 'staging';
      }
      if (vercelProdHost && !PRODUCTION_HOSTNAMES.has(vercelProdHost)) {
        return 'staging';
      }
      if (siteHost && !PRODUCTION_HOSTNAMES.has(siteHost)) {
        return 'staging';
      }
      if (
        (vercelProdHost && PRODUCTION_HOSTNAMES.has(vercelProdHost)) ||
        (siteHost && PRODUCTION_HOSTNAMES.has(siteHost))
      ) {
        return 'production';
      }
      // Ambiguous VERCEL_ENV=production without recognized production hostname -> fail closed
      return 'staging';
    }
    // Unrecognized VERCEL_ENV -> fail closed
    return 'staging';
  }

  // 4. Local development / test runtimes take precedence over NEXT_PUBLIC_SITE_URL and
  //    NEXT_PUBLIC_APP_ENV (e.g., local `vercel env pull` carrying production URLs).
  if (nodeEnv === 'development') return 'development';
  if (nodeEnv === 'test') return 'test';

  // 5. Untrusted NEXT_PUBLIC_APP_ENV can only downgrade or fail closed, never promote to 'production'
  if (publicExplicit && publicExplicit !== 'production') {
    if (
      publicExplicit === 'staging' ||
      publicExplicit === 'development' ||
      publicExplicit === 'test'
    ) {
      return publicExplicit;
    }
    return 'staging';
  }

  // 6. Non-Vercel production Node host with verified production NEXT_PUBLIC_SITE_URL
  if (
    !hasMalformedHost &&
    siteHost &&
    PRODUCTION_HOSTNAMES.has(siteHost) &&
    (!vercelProdHost || PRODUCTION_HOSTNAMES.has(vercelProdHost))
  ) {
    return 'production';
  }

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
 * Prevents any non-production runtime (`staging`, `development`, or `test`) from
 * binding media uploads/deletions to protected production R2 buckets when
 * sharing one Supabase database.
 */
export function assertBucketsSafeForRuntime(
  configuredBuckets: readonly string[],
  env: Record<string, string | undefined> = process.env
): RuntimeGuardResult {
  const appEnv = resolveAppEnvironment(env);
  if (appEnv === 'production') {
    return { ok: true, appEnv };
  }

  const protectedProd = getProtectedProductionBuckets(env);
  const colliding = configuredBuckets.filter((b) => protectedProd.has(b.trim().toLowerCase()));
  if (colliding.length > 0) {
    return {
      ok: false,
      status: 503,
      code: 'PRODUCTION_BUCKET_COLLISION',
      error: `Refusing ${appEnv} media operation targeting protected production bucket(s): ${colliding.join(', ')}. Configure dedicated non-production R2 buckets.`,
    };
  }

  return { ok: true, appEnv };
}

/**
 * Fails closed for internal media outbox-drain worker execution in any non-production
 * (`staging`, `development`, or `test`) runtime. Because media_deletion_outbox lives in
 * the shared Supabase database, non-production runtimes must NOT drain outbox jobs unless
 * explicitly opted in AND bound strictly to non-production buckets.
 */
export function verifyOutboxWorkerEnvironment(
  env: Record<string, string | undefined> = process.env
): RuntimeGuardResult {
  const appEnv = resolveAppEnvironment(env);
  if (appEnv === 'production') {
    return { ok: true, appEnv };
  }

  if (clean(env.RHYVIA_MEDIA_WORKER_ALLOW_STAGING).toLowerCase() !== 'true') {
    return {
      ok: false,
      status: 403,
      code: 'STAGING_WORKER_DISABLED',
      error:
        'Outbox drain worker is disabled on non-production deployments sharing the production Supabase database. Run outbox-drain from production or explicitly set RHYVIA_MEDIA_WORKER_ALLOW_STAGING=true with isolated non-production buckets.',
    };
  }

  const configuredBuckets = [
    clean(env.CLOUDFLARE_R2_BUCKET),
    clean(env.CLOUDFLARE_R2_PRIVATE_BUCKET),
  ].filter(Boolean);

  return assertBucketsSafeForRuntime(configuredBuckets, env);
}
