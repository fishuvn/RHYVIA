'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  BadgeCheck,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  ExternalLink,
  HelpCircle,
  Loader2,
  MapPin,
  ShieldCheck,
  X,
} from 'lucide-react';
import { Badge } from '@/components/ui/Badge';
import { Button, buttonLinkClasses } from '@/components/ui/Button';
import type { MapVenueItem } from '@/lib/data/venues';
import type { PublicVenueDetailResponse } from '@/lib/types/database';
import {
  computeEffectiveCabinetCount,
  formatCabinetBadge,
  type ClusterFilterOptions,
} from '@/lib/venues/cluster-engine';
import {
  describeInventoryStatus,
  formatDistanceCompact,
  formatFreshnessTimestamp,
} from '@/lib/venues/map-discovery';
import { cn, countryCodeToName } from '@/lib/utils';

export interface VenuePreviewCardProps {
  venue: MapVenueItem;
  filter: ClusterFilterOptions;
  activeGameNames: string[];
  hasUserLocation: boolean;
  isStale?: boolean;
  onClose: () => void;
}

type DetailState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'rate_limited'; retryAfterSec: number | null; message: string }
  | { status: 'error'; message: string }
  | { status: 'loaded'; data: PublicVenueDetailResponse };

export function VenuePreviewCard({
  venue,
  filter,
  activeGameNames,
  hasUserLocation,
  isStale = false,
  onClose,
}: VenuePreviewCardProps) {
  const [expanded, setExpanded] = useState(false);
  const [detailState, setDetailState] = useState<DetailState>({ status: 'idle' });
  const [reloadNonce, setReloadNonce] = useState(0);

  // Close on Escape key for keyboard accessibility
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  // Fetch public PII-free cabinet details from M3.2 GET /api/venues/[slug] on expand
  useEffect(() => {
    if (!expanded) return;

    const controller = new AbortController();

    async function fetchDetail() {
      setDetailState({ status: 'loading' });
      try {
        const res = await fetch(`/api/venues/${encodeURIComponent(venue.slug)}`, {
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;

        if (res.status === 429) {
          const retryRaw = res.headers.get('Retry-After');
          const retryAfterSec = retryRaw && Number.isFinite(Number(retryRaw)) ? Number(retryRaw) : null;
          setDetailState({
            status: 'rate_limited',
            retryAfterSec,
            message: retryAfterSec
              ? `Too many requests. Retry in ${retryAfterSec}s.`
              : 'Too many requests. Please wait a moment and try again.',
          });
          return;
        }

        const body = (await res.json()) as PublicVenueDetailResponse & { error?: string };
        if (controller.signal.aborted) return;

        if (!res.ok) {
          setDetailState({
            status: 'error',
            message: body.error ?? 'Could not load public cabinet breakdown.',
          });
          return;
        }

        setDetailState({ status: 'loaded', data: body });
      } catch (err) {
        if (controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
          return;
        }
        setDetailState({
          status: 'error',
          message: 'Network error while loading cabinet details.',
        });
      }
    }

    void fetchDetail();
    return () => controller.abort();
  }, [expanded, venue.slug, reloadNonce]);

  const evaluated = computeEffectiveCabinetCount(venue, filter);
  const badgeLabel = formatCabinetBadge(evaluated.effectiveCount, evaluated.inventoryStatus);
  const statusDesc = describeInventoryStatus(evaluated.inventoryStatus, evaluated.effectiveCount);
  const verifiedLabel = formatFreshnessTimestamp(venue.verified_at);
  const inventoryConfirmedLabel = formatFreshnessTimestamp(venue.last_inventory_confirmed_at);
  const selectedSlugSet = new Set((filter.gameSlugs ?? []).map((s) => s.toLowerCase()));

  const showDistance =
    hasUserLocation && typeof venue.distance_km === 'number' && Number.isFinite(venue.distance_km);

  return (
    <div
      role="region"
      aria-label={`Venue preview: ${venue.name}`}
      className="rhyvia-panel-enter w-full max-w-[380px] overflow-hidden rounded-xl border border-line-strong bg-surface shadow-lg"
    >
      {/* Header */}
      <div className="flex items-start gap-3 border-b border-line p-3.5">
        <div
          aria-label={`Cabinet count: ${badgeLabel}`}
          className={cn(
            'flex h-11 min-w-11 shrink-0 flex-col items-center justify-center rounded-lg border px-2 font-mono tabular-nums',
            evaluated.inventoryStatus === 'unknown'
              ? 'border-minor/35 bg-minor-bg text-minor'
              : evaluated.inventoryStatus === 'zero_confirmed'
                ? 'border-working/35 bg-ground text-ink'
                : 'border-vermilion/30 bg-vermilion text-white'
          )}
        >
          <span className="text-base font-bold leading-none">{badgeLabel}</span>
          <span className="mt-0.5 text-[9px] font-medium uppercase tracking-wide opacity-90">
            {evaluated.inventoryStatus === 'unknown' ? 'unk' : 'cabs'}
          </span>
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-2">
            <h2 className="font-display text-base font-bold leading-snug text-ink">
              {venue.name}
            </h2>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close venue preview"
              className="shrink-0 rounded-md p-1 text-ink-muted hover:bg-subtle hover:text-ink cursor-pointer"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
          <p className="mt-0.5 text-xs text-ink-secondary">
            {venue.city}
            {venue.region ? `, ${venue.region}` : ''} · {countryCodeToName(venue.country_code)}
          </p>
          {venue.address ? (
            <p className="mt-0.5 flex items-start gap-1 text-xs text-ink-muted">
              <MapPin className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
              <span className="line-clamp-2">{venue.address}</span>
            </p>
          ) : null}
        </div>
      </div>

      {/* Body */}
      <div className="max-h-[45dvh] space-y-3 overflow-y-auto overscroll-contain p-3.5">
        {isStale ? (
          <p className="flex items-center gap-1.5 rounded-md border border-minor/30 bg-minor-bg px-2.5 py-1.5 text-[11px] font-medium text-minor">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            Showing cached venue summary while refresh is unavailable.
          </p>
        ) : null}

        {/* Status & distance badges (always text + icon, never color-only) */}
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant={statusDesc.badgeVariant}>
            {evaluated.inventoryStatus === 'unknown' ? (
              <HelpCircle className="h-3 w-3" aria-hidden="true" />
            ) : (
              <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
            )}
            {statusDesc.label}
          </Badge>

          {venue.is_verified ? (
            <Badge variant="verified">
              <BadgeCheck className="h-3 w-3" aria-hidden="true" />
              Verified
            </Badge>
          ) : null}

          {venue.status !== 'active' ? (
            <Badge variant={venue.status === 'permanently_closed' ? 'broken' : 'minor'}>
              <AlertTriangle className="h-3 w-3" aria-hidden="true" />
              {venue.status === 'permanently_closed' ? 'Permanently closed' : 'Temporarily closed'}
            </Badge>
          ) : null}

          {showDistance ? (
            <Badge variant="cobalt" className="font-mono tabular-nums">
              {formatDistanceCompact(venue.distance_km!)} away
            </Badge>
          ) : null}

          {venue.open_reports_count > 0 ? (
            <Badge variant="minor">
              <AlertTriangle className="h-3 w-3" aria-hidden="true" />
              <span className="font-mono tabular-nums">{venue.open_reports_count}</span> open{' '}
              {venue.open_reports_count === 1 ? 'report' : 'reports'}
            </Badge>
          ) : null}
        </div>

        {/* Active game filter note */}
        {activeGameNames.length > 0 ? (
          <p className="text-[11px] font-medium text-ink-secondary">
            Showing {filter.workingOnly ? 'working ' : ''}cabinets for{' '}
            <span className="text-ink">{activeGameNames.join(', ')}</span>
          </p>
        ) : null}

        {/* Game-by-game cabinet breakdown */}
        {venue.games.length > 0 ? (
          <div className="space-y-1.5">
            <h3 className="text-[11px] font-semibold uppercase tracking-wide text-ink-muted">
              Cabinet breakdown
            </h3>
            <ul className="space-y-1">
              {venue.games.map((g) => {
                const isFilteredMatch = selectedSlugSet.has(g.slug.toLowerCase());
                return (
                  <li
                    key={g.slug}
                    className={cn(
                      'flex items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-xs',
                      isFilteredMatch
                        ? 'border-vermilion/40 bg-vermilion-soft/50 text-ink'
                        : 'border-line bg-ground text-ink'
                    )}
                  >
                    <span className="truncate font-medium">{g.name}</span>
                    <span className="shrink-0 font-mono text-[11px] tabular-nums text-ink-secondary">
                      {g.working_count}/{g.cabinet_count} working
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
        ) : null}

        {/* Distinct freshness timestamps — never conflate moderator verification & community confirmation */}
        <dl className="grid grid-cols-1 gap-1.5 rounded-lg border border-line bg-ground/70 px-2.5 py-2 text-[11px]">
          <div className="flex items-center justify-between gap-2">
            <dt className="inline-flex items-center gap-1.5 text-ink-secondary">
              <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-working" aria-hidden="true" />
              Moderator verified
            </dt>
            <dd className="font-mono tabular-nums text-ink">
              {verifiedLabel && venue.verified_at ? (
                <time dateTime={venue.verified_at}>{verifiedLabel}</time>
              ) : (
                <span className="text-ink-muted">Not yet verified</span>
              )}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-2">
            <dt className="inline-flex items-center gap-1.5 text-ink-secondary">
              <Clock className="h-3.5 w-3.5 shrink-0 text-cobalt" aria-hidden="true" />
              Inventory confirmed
            </dt>
            <dd className="font-mono tabular-nums text-ink">
              {inventoryConfirmedLabel && venue.last_inventory_confirmed_at ? (
                <time dateTime={venue.last_inventory_confirmed_at}>{inventoryConfirmedLabel}</time>
              ) : (
                <span className="text-ink-muted">No confirmations yet</span>
              )}
            </dd>
          </div>
        </dl>

        {/* Expandable live public cabinet details powered by GET /api/venues/[slug] */}
        <div className="border-t border-line pt-2.5">
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded((prev) => !prev)}
            className="flex w-full items-center justify-between rounded-md px-1 py-1 text-xs font-semibold text-cobalt hover:bg-subtle/70 cursor-pointer"
          >
            <span>Quick cabinet &amp; hours details</span>
            {expanded ? (
              <ChevronUp className="h-4 w-4" aria-hidden="true" />
            ) : (
              <ChevronDown className="h-4 w-4" aria-hidden="true" />
            )}
          </button>

          {expanded ? (
            <div className="mt-2 space-y-2">
              {detailState.status === 'loading' ? (
                <p className="flex items-center gap-1.5 text-xs text-ink-secondary">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  Loading public venue details...
                </p>
              ) : null}

              {detailState.status === 'rate_limited' || detailState.status === 'error' ? (
                <div
                  role="alert"
                  className="flex items-center justify-between gap-2 rounded-md border border-broken/25 bg-broken-bg px-2.5 py-2 text-xs text-broken"
                >
                  <span>{detailState.message}</span>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => setReloadNonce((n) => n + 1)}
                  >
                    Retry
                  </Button>
                </div>
              ) : null}

              {detailState.status === 'loaded' ? (
                <div className="space-y-2 text-xs">
                  {detailState.data.venue.hours_text ? (
                    <p className="text-ink-secondary">
                      <span className="font-semibold text-ink">Hours:</span>{' '}
                      {detailState.data.venue.hours_text}
                    </p>
                  ) : null}

                  {detailState.data.cabinets.length > 0 ? (
                    <ul className="space-y-1.5">
                      {detailState.data.cabinets.slice(0, 6).map((cab) => (
                        <li
                          key={cab.id}
                          className="rounded-md border border-line bg-ground px-2.5 py-1.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-medium text-ink truncate">
                              {cab.label}
                              {cab.version_edition ? ` · ${cab.version_edition}` : ''}
                            </span>
                            <Badge variant={cab.is_working ? 'working' : 'minor'}>
                              {cab.is_working ? 'Working' : 'Check status'}
                            </Badge>
                          </div>
                          <p className="mt-0.5 text-[11px] text-ink-muted">
                            {cab.game?.short_name ?? 'Cabinet'} · Payment: {cab.payment_type}
                            {cab.price_amount !== null && cab.price_currency
                              ? ` (${cab.price_amount} ${cab.price_currency})`
                              : ''}
                          </p>
                        </li>
                      ))}
                      {detailState.data.cabinets.length > 6 ? (
                        <li className="text-[11px] text-ink-muted">
                          +{detailState.data.cabinets.length - 6} more cabinets on full venue page
                        </li>
                      ) : null}
                    </ul>
                  ) : (
                    <p className="text-ink-muted">No individual cabinet records listed yet.</p>
                  )}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>

      {/* Footer CTA */}
      <div className="flex items-center justify-between gap-2 border-t border-line bg-ground/60 px-3.5 py-2.5">
        <Link
          href={`/venues/${encodeURIComponent(venue.slug)}`}
          className={cn(buttonLinkClasses('primary', 'sm'), 'w-full justify-center')}
        >
          Open full venue page
          <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
        </Link>
      </div>
    </div>
  );
}
