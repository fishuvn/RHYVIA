import { NextResponse } from 'next/server';
import { createPublicSupabaseClient } from '@/lib/supabase/public';
import { isSupabaseConfigured } from '@/lib/env';
import {
  MAINTENANCE_NO_STORE_CACHE_CONTROL,
  parseMaintenanceRow,
} from '@/lib/maintenance/status';
import {
  extractSafeErrorCode,
  logOpsEvent,
  REQUEST_ID_HEADER,
  resolveRequestId,
} from '@/lib/ops/observability';
import {
  hasSupabaseAuthCookie,
  parseCookieNamesFromHeader,
  PRIVATE_NO_STORE_CACHE_CONTROL,
} from '@/lib/security/cache';

export const dynamic = 'force-dynamic';

export interface MobileMetaResponse {
  apiVersion: 1;
  canonicalDomain: 'https://rhyvia.fishu.io.vn';
  configured: boolean;
  minVersion: {
    androidVersionCode: number;
    iosBuild: number;
  };
  recommendedVersion: {
    androidVersionCode: number;
    iosBuild: number;
  };
  maintenance: {
    active: boolean;
    message: string | null;
  };
  mapStyles: {
    light: string;
    dark: string;
  };
  featureFlags: {
    notificationsEnabled: boolean;
    mobileModerationEnabled: boolean;
    videoReportsEnabled: boolean;
  };
  updatedAt: string | null;
}

const DEFAULT_META: Omit<MobileMetaResponse, 'configured'> = {
  apiVersion: 1,
  canonicalDomain: 'https://rhyvia.fishu.io.vn',
  minVersion: {
    androidVersionCode: 1,
    iosBuild: 1,
  },
  recommendedVersion: {
    androidVersionCode: 1,
    iosBuild: 1,
  },
  maintenance: {
    active: false,
    message: null,
  },
  mapStyles: {
    light: 'https://tiles.openfreemap.org/styles/liberty',
    dark: 'https://tiles.openfreemap.org/styles/dark',
  },
  featureFlags: {
    notificationsEnabled: true,
    mobileModerationEnabled: true,
    videoReportsEnabled: false,
  },
  updatedAt: null,
};

interface AppConfigRow {
  min_android_version_code: number;
  recommended_android_version_code: number;
  min_ios_build: number;
  recommended_ios_build: number;
  maintenance_active: boolean;
  maintenance_message: string | null;
  map_style_light_url: string;
  map_style_dark_url: string;
  feature_flags: Record<string, unknown> | null;
  updated_at: string;
}

const CACHE_HEADERS = {
  'Cache-Control': 'public, s-maxage=60, stale-while-revalidate=300',
};

const NO_STORE_HEADERS = {
  'Cache-Control': MAINTENANCE_NO_STORE_CACHE_CONTROL,
};

function buildMetaHeaders(
  requestId: string,
  hasAuthCookie: boolean,
  allowPublicCache: boolean
): Record<string, string> {
  if (hasAuthCookie) {
    return {
      'Cache-Control': PRIVATE_NO_STORE_CACHE_CONTROL,
      Vary: 'Cookie',
      [REQUEST_ID_HEADER]: requestId,
    };
  }
  return {
    ...(allowPublicCache ? CACHE_HEADERS : NO_STORE_HEADERS),
    [REQUEST_ID_HEADER]: requestId,
  };
}

export async function GET(request?: Request): Promise<NextResponse<MobileMetaResponse>> {
  const requestId = resolveRequestId(request);
  const hasAuthCookie = hasSupabaseAuthCookie(
    parseCookieNamesFromHeader(request?.headers.get('cookie') ?? null)
  );
  const hasUnexpectedQueryParams = (() => {
    if (!request?.url) return false;
    if (request.url.includes('?')) return true;
    try {
      return new URL(request.url).search.length > 0;
    } catch {
      return true;
    }
  })();
  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { ...DEFAULT_META, configured: false },
      { status: 200, headers: buildMetaHeaders(requestId, hasAuthCookie, false) }
    );
  }

  try {
    const supabase = createPublicSupabaseClient();
    if (!supabase) {
      return NextResponse.json(
        { ...DEFAULT_META, configured: false },
        { status: 200, headers: buildMetaHeaders(requestId, hasAuthCookie, false) }
      );
    }

    const { data, error } = await supabase
      .from('app_config')
      .select(
        'min_android_version_code, recommended_android_version_code, min_ios_build, recommended_ios_build, maintenance_active, maintenance_message, map_style_light_url, map_style_dark_url, feature_flags, updated_at'
      )
      .eq('id', 1)
      .maybeSingle<AppConfigRow>();

    if (error || !data) {
      if (error) {
        logOpsEvent('warn', 'api_v1_meta_fallback', {
          requestId,
          errorCode: extractSafeErrorCode(error, 'META_QUERY_ERROR'),
        });
      }
      return NextResponse.json(
        { ...DEFAULT_META, configured: true },
        { status: 200, headers: buildMetaHeaders(requestId, hasAuthCookie, false) }
      );
    }

    const maintenance = parseMaintenanceRow(data);
    const flags = data.feature_flags ?? {};
    const payload: MobileMetaResponse = {
      apiVersion: 1,
      canonicalDomain: 'https://rhyvia.fishu.io.vn',
      configured: true,
      minVersion: {
        androidVersionCode: data.min_android_version_code,
        iosBuild: data.min_ios_build,
      },
      recommendedVersion: {
        androidVersionCode: data.recommended_android_version_code,
        iosBuild: data.recommended_ios_build,
      },
      maintenance,
      mapStyles: {
        light: data.map_style_light_url || DEFAULT_META.mapStyles.light,
        dark: data.map_style_dark_url || DEFAULT_META.mapStyles.dark,
      },
      featureFlags: {
        notificationsEnabled:
          typeof flags.notifications_enabled === 'boolean'
            ? flags.notifications_enabled
            : DEFAULT_META.featureFlags.notificationsEnabled,
        mobileModerationEnabled:
          typeof flags.mobile_moderation_enabled === 'boolean'
            ? flags.mobile_moderation_enabled
            : DEFAULT_META.featureFlags.mobileModerationEnabled,
        videoReportsEnabled:
          typeof flags.video_reports_enabled === 'boolean'
            ? flags.video_reports_enabled
            : DEFAULT_META.featureFlags.videoReportsEnabled,
      },
      updatedAt: data.updated_at ?? null,
    };

    return NextResponse.json(payload, {
      status: 200,
      headers: buildMetaHeaders(
        requestId,
        hasAuthCookie,
        !maintenance.active && !hasUnexpectedQueryParams
      ),
    });
  } catch (err) {
    logOpsEvent('warn', 'api_v1_meta_exception', {
      requestId,
      errorCode: extractSafeErrorCode(err, 'META_EXCEPTION'),
    });
    return NextResponse.json(
      { ...DEFAULT_META, configured: true },
      { status: 200, headers: buildMetaHeaders(requestId, hasAuthCookie, false) }
    );
  }
}
