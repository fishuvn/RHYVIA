export type StagingOperation = 'migrate' | 'rollback-m3' | 'rollback-m0' | 'reapply';

export interface StagingGuardInput {
  projectRef: string | null | undefined;
  origin?: string | null;
  operation: StagingOperation;
  prodProjectRef?: string | null;
  blockedProjectRefs?: readonly string[];
  dryRun?: boolean;
  confirmRef?: string | null;
}

export interface StagingExecutionPlan {
  projectRef: string;
  origin: 'https://rhyvia-staging.vercel.app';
  operation: StagingOperation;
  dryRun: boolean;
  sqlFiles: readonly string[];
  requiresInteractiveConfirmation: boolean;
}

export type StagingGuardResult =
  | { ok: true; plan: StagingExecutionPlan }
  | { ok: false; code: StagingGuardErrorCode; error: string };

export type StagingGuardErrorCode =
  | 'MISSING_PROJECT_REF'
  | 'INVALID_PROJECT_REF'
  | 'PRODUCTION_REF_BLOCKED'
  | 'UNCLASSIFIED_REF_BLOCKED'
  | 'FORBIDDEN_ORIGIN'
  | 'INVALID_OPERATION'
  | 'CONFIRMATION_MISMATCH';

export const ALLOWED_STAGING_ORIGIN = 'https://rhyvia-staging.vercel.app' as const;

/**
 * Project refs observed in local developer configs whose cloud environment
 * (staging vs production) has not been independently verified. Staging scripts
 * must refuse them fail-closed until explicitly reclassified.
 */
export const DEFAULT_UNCLASSIFIED_BLOCKED_REFS: ReadonlySet<string> = new Set([
  'dfngybicrsbgbdwcefin',
]);

const SUPABASE_PROJECT_REF_PATTERN = /^[a-z]{20}$/;

const OPERATION_SQL_FILES: Record<StagingOperation, readonly string[]> = {
  migrate: [
    'supabase/migrations/202611290001_extensions_and_core.sql',
    'supabase/migrations/202611290002_forum_and_songs.sql',
    'supabase/migrations/202611290003_rls_and_rpcs.sql',
    'supabase/migrations/202611300001_media_attachments.sql',
    'supabase/migrations/202612010001_mobile_readiness.sql',
    'supabase/migrations/202612010002_notifications_v1.sql',
    'supabase/migrations/202612020001_m3_venue_discovery.sql',
    'supabase/migrations/202612020002_harden_rpc_execute_grants.sql',
    'supabase/migrations/202612020003_m8_media_infrastructure.sql',
    'supabase/migrations/202612030001_gate_e1_security_hardening.sql',
    'supabase/migrations/202612040001_gate_e2_shield_privacy_rls.sql',
    'supabase/migrations/202612040002_gate_e2_3_outbox_bucket_scoping.sql',
    'supabase/migrations/202612040003_gate_e_media_deletion_auth_hardening.sql',
    'supabase/migrations/202612050001_gate_e_a3_public_privacy_hardening.sql',
    'supabase/migrations/202612080001_gate_e_atomic_admin_delete_reservation.sql',
    'supabase/seed.sql',
  ],
  'rollback-m3': ['supabase/rollbacks/20261202_m3_venue_discovery_down.sql'],
  'rollback-m0': ['supabase/rollbacks/20261201_mobile_readiness_down.sql'],
  reapply: [
    'supabase/migrations/202612010001_mobile_readiness.sql',
    'supabase/migrations/202612010002_notifications_v1.sql',
    'supabase/migrations/202612020001_m3_venue_discovery.sql',
    'supabase/migrations/202612020002_harden_rpc_execute_grants.sql',
    'supabase/migrations/202612020003_m8_media_infrastructure.sql',
    'supabase/migrations/202612030001_gate_e1_security_hardening.sql',
    'supabase/migrations/202612040001_gate_e2_shield_privacy_rls.sql',
    'supabase/migrations/202612040002_gate_e2_3_outbox_bucket_scoping.sql',
    'supabase/migrations/202612040003_gate_e_media_deletion_auth_hardening.sql',
    'supabase/migrations/202612050001_gate_e_a3_public_privacy_hardening.sql',
    'supabase/migrations/202612080001_gate_e_atomic_admin_delete_reservation.sql',
  ],
};

function normalizeOrigin(raw: string | null | undefined): string {
  const trimmed = (raw ?? ALLOWED_STAGING_ORIGIN).trim();
  return trimmed.replace(/\/+$/, '');
}

export function validateStagingTarget(input: StagingGuardInput): StagingGuardResult {
  if (!(input.operation in OPERATION_SQL_FILES)) {
    return {
      ok: false,
      code: 'INVALID_OPERATION',
      error: `Unsupported staging operation "${String(input.operation)}". Use migrate, rollback-m3, rollback-m0, or reapply.`,
    };
  }

  const origin = normalizeOrigin(input.origin);
  if (origin !== ALLOWED_STAGING_ORIGIN) {
    return {
      ok: false,
      code: 'FORBIDDEN_ORIGIN',
      error: `Refusing non-staging origin "${origin}". Staging scripts strictly require "${ALLOWED_STAGING_ORIGIN}" and reject production origins.`,
    };
  }

  const rawRef = input.projectRef?.trim() ?? '';
  if (rawRef.length === 0) {
    return {
      ok: false,
      code: 'MISSING_PROJECT_REF',
      error:
        'Explicit staging Supabase project ref is required (--project-ref <ref> or RHYVIA_STAGING_PROJECT_REF). Never rely on .env.local for remote operations.',
    };
  }

  if (
    rawRef.includes('REPLACE_WITH_') ||
    rawRef.includes('example') ||
    !SUPABASE_PROJECT_REF_PATTERN.test(rawRef)
  ) {
    return {
      ok: false,
      code: 'INVALID_PROJECT_REF',
      error: `Invalid staging project ref "${rawRef}". Expected a 20-character lowercase Supabase project reference (not a placeholder or URL).`,
    };
  }

  const blockedSet = new Set<string>();
  const normalizedProd = input.prodProjectRef?.trim().toLowerCase();
  if (normalizedProd) {
    blockedSet.add(normalizedProd);
  }
  for (const ref of input.blockedProjectRefs ?? []) {
    const cleaned = ref.trim().toLowerCase();
    if (cleaned.length > 0) blockedSet.add(cleaned);
  }

  if (blockedSet.has(rawRef)) {
    return {
      ok: false,
      code: 'PRODUCTION_REF_BLOCKED',
      error: `Refusing blocked/production project ref "${rawRef}". Staging scripts must never target production.`,
    };
  }

  if (DEFAULT_UNCLASSIFIED_BLOCKED_REFS.has(rawRef)) {
    return {
      ok: false,
      code: 'UNCLASSIFIED_REF_BLOCKED',
      error: `Refusing unclassified project ref "${rawRef}". Independently confirm its cloud environment and provision a dedicated rhyvia-staging ref first.`,
    };
  }

  const dryRun = input.dryRun ?? true;
  if (!dryRun && input.confirmRef !== undefined && input.confirmRef !== null) {
    if (input.confirmRef.trim() !== rawRef) {
      return {
        ok: false,
        code: 'CONFIRMATION_MISMATCH',
        error: `Confirmation ref "${input.confirmRef}" does not match target staging project ref "${rawRef}". Aborting before any remote write.`,
      };
    }
  }

  return {
    ok: true,
    plan: {
      projectRef: rawRef,
      origin: ALLOWED_STAGING_ORIGIN,
      operation: input.operation,
      dryRun,
      sqlFiles: OPERATION_SQL_FILES[input.operation],
      requiresInteractiveConfirmation: !dryRun && !input.confirmRef,
    },
  };
}
