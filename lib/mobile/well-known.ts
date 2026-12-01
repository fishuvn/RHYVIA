export type DomainAssociationValidationMode = 'development' | 'production';

export interface ValidationIssue {
  file: 'apple-app-site-association' | 'assetlinks.json';
  code: string;
  message: string;
}

export interface ValidationResult {
  valid: boolean;
  issues: ValidationIssue[];
}

const PLACEHOLDER_RE = /REPLACE_WITH_|PLACEHOLDER|TODO|EXAMPLE|00:00:00:00:00:00/i;
const APPLE_APP_ID_PROD_RE = /^[A-Z0-9]{10}\.[a-zA-Z0-9.-]+$/;
const ANDROID_SHA256_RE = /^([A-F0-9]{2}:){31}[A-F0-9]{2}$/;
const ANDROID_PACKAGE_RE = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;

const REQUIRED_AASA_PATHS = ['/auth/callback*', '/auth/reset-password*', '/venues/*', '/songs*', '/forum/*'];

export function validateAasaDocument(
  raw: unknown,
  mode: DomainAssociationValidationMode
): ValidationResult {
  const issues: ValidationIssue[] = [];
  const file = 'apple-app-site-association' as const;

  if (!raw || typeof raw !== 'object') {
    return { valid: false, issues: [{ file, code: 'INVALID_JSON', message: 'AASA must be a JSON object.' }] };
  }

  const doc = raw as { applinks?: { details?: Array<{ appIDs?: string[]; components?: Array<{ '/'?: string }> }> } };
  const details = doc.applinks?.details;
  if (!Array.isArray(details) || details.length === 0) {
    issues.push({ file, code: 'MISSING_DETAILS', message: 'applinks.details must be a non-empty array.' });
    return { valid: false, issues };
  }

  const allAppIds: string[] = [];
  const allComponents: string[] = [];

  for (const detail of details) {
    if (!Array.isArray(detail.appIDs) || detail.appIDs.length === 0) {
      issues.push({ file, code: 'MISSING_APP_IDS', message: 'Each applinks detail entry requires appIDs.' });
    } else {
      allAppIds.push(...detail.appIDs);
    }

    if (!Array.isArray(detail.components) || detail.components.length === 0) {
      issues.push({ file, code: 'MISSING_COMPONENTS', message: 'Each applinks detail entry requires components.' });
    } else {
      for (const comp of detail.components) {
        if (typeof comp['/'] === 'string') {
          allComponents.push(comp['/']);
        }
      }
    }
  }

  for (const requiredPath of REQUIRED_AASA_PATHS) {
    if (!allComponents.includes(requiredPath)) {
      issues.push({
        file,
        code: 'MISSING_REQUIRED_PATH',
        message: `Missing required Universal Link component path: ${requiredPath}`,
      });
    }
  }

  for (const appId of allAppIds) {
    if (mode === 'production') {
      if (PLACEHOLDER_RE.test(appId)) {
        issues.push({
          file,
          code: 'PLACEHOLDER_IN_PRODUCTION',
          message: `Placeholder Apple App ID "${appId}" is forbidden in production.`,
        });
      } else if (!APPLE_APP_ID_PROD_RE.test(appId)) {
        issues.push({
          file,
          code: 'INVALID_APPLE_APP_ID',
          message: `Apple App ID "${appId}" must match <10-char TeamID>.<bundleId>.`,
        });
      }
    } else if (typeof appId !== 'string' || !appId.includes('.')) {
      issues.push({
        file,
        code: 'INVALID_APP_ID_FORMAT',
        message: `App ID "${String(appId)}" must include TeamID and bundle identifier.`,
      });
    }
  }

  return { valid: issues.length === 0, issues };
}

export function validateAssetLinksDocument(
  raw: unknown,
  mode: DomainAssociationValidationMode
): ValidationResult {
  const issues: ValidationIssue[] = [];
  const file = 'assetlinks.json' as const;

  if (!Array.isArray(raw) || raw.length === 0) {
    return {
      valid: false,
      issues: [{ file, code: 'INVALID_JSON', message: 'assetlinks.json must be a non-empty JSON array.' }],
    };
  }

  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') {
      issues.push({ file, code: 'INVALID_ENTRY', message: 'Each assetlinks entry must be an object.' });
      continue;
    }

    const statement = entry as {
      relation?: unknown;
      target?: {
        namespace?: unknown;
        package_name?: unknown;
        sha256_cert_fingerprints?: unknown;
      };
    };

    if (
      !Array.isArray(statement.relation) ||
      !statement.relation.includes('delegate_permission/common.handle_all_urls')
    ) {
      issues.push({
        file,
        code: 'MISSING_RELATION',
        message: 'assetlinks entry must include delegate_permission/common.handle_all_urls.',
      });
    }

    if (statement.target?.namespace !== 'android_app') {
      issues.push({ file, code: 'INVALID_NAMESPACE', message: 'target.namespace must be "android_app".' });
    }

    const pkg = String(statement.target?.package_name ?? '');
    if (!ANDROID_PACKAGE_RE.test(pkg)) {
      issues.push({ file, code: 'INVALID_PACKAGE_NAME', message: `Invalid Android package_name: "${pkg}".` });
    }

    const fingerprints = statement.target?.sha256_cert_fingerprints;
    if (!Array.isArray(fingerprints) || fingerprints.length === 0) {
      issues.push({
        file,
        code: 'MISSING_FINGERPRINTS',
        message: 'target.sha256_cert_fingerprints must contain at least one entry.',
      });
      continue;
    }

    for (const fp of fingerprints) {
      const value = String(fp ?? '');
      if (mode === 'production') {
        if (PLACEHOLDER_RE.test(value)) {
          issues.push({
            file,
            code: 'PLACEHOLDER_IN_PRODUCTION',
            message: `Placeholder SHA-256 fingerprint "${value}" is forbidden in production.`,
          });
        } else if (!ANDROID_SHA256_RE.test(value)) {
          issues.push({
            file,
            code: 'INVALID_SHA256_FINGERPRINT',
            message: `Invalid SHA-256 certificate fingerprint format: "${value}".`,
          });
        }
      } else if (value.trim().length === 0) {
        issues.push({ file, code: 'EMPTY_FINGERPRINT', message: 'Fingerprint entry cannot be empty.' });
      }
    }
  }

  return { valid: issues.length === 0, issues };
}
