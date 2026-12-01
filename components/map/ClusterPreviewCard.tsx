'use client';

import { useEffect } from 'react';
import {
  AlertTriangle,
  Building2,
  ChevronRight,
  HelpCircle,
  Layers,
  X,
  ZoomIn,
} from 'lucide-react';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import type { MapVenueItem } from '@/lib/data/venues';
import {
  computeEffectiveCabinetCount,
  formatCabinetBadge,
  type ClusterFilterOptions,
  type GroupClusterMarker,
} from '@/lib/venues/cluster-engine';
import { formatDistanceCompact } from '@/lib/venues/map-discovery';
import { cn } from '@/lib/utils';

export interface ClusterPreviewCardProps {
  cluster: GroupClusterMarker;
  memberVenues: MapVenueItem[];
  filter: ClusterFilterOptions;
  activeGameNames: string[];
  hasUserLocation: boolean;
  truncated: boolean;
  totalInBounds: number | null;
  onSelectVenue: (venue: MapVenueItem) => void;
  onZoomIntoCluster: (cluster: GroupClusterMarker) => void;
  onClose: () => void;
}

export function ClusterPreviewCard({
  cluster,
  memberVenues,
  filter,
  activeGameNames,
  hasUserLocation,
  truncated,
  totalInBounds,
  onSelectVenue,
  onZoomIntoCluster,
  onClose,
}: ClusterPreviewCardProps) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const sortedMembers = [...memberVenues].sort((a, b) => {
    const ea = computeEffectiveCabinetCount(a, filter).effectiveCount ?? -1;
    const eb = computeEffectiveCabinetCount(b, filter).effectiveCount ?? -1;
    if (ea !== eb) return eb - ea;
    return a.name.localeCompare(b.name);
  });

  const allUnknown =
    cluster.totalCabinets === 0 && cluster.unknownInventoryVenueCount === cluster.venueCount;

  return (
    <div
      role="region"
      aria-label={`Cluster preview: ${cluster.summaryLabel}`}
      className="rhyvia-panel-enter w-full max-w-[380px] overflow-hidden rounded-xl border border-line-strong bg-surface shadow-lg"
    >
      {/* Header */}
      <div className="flex items-start gap-3 border-b border-line p-3.5">
        <div
          aria-label={`Cluster cabinet total: ${cluster.badgeLabel}`}
          className="flex h-11 min-w-11 shrink-0 flex-col items-center justify-center rounded-lg border border-ink/20 bg-ink px-2 font-mono tabular-nums text-surface"
        >
          <span className="text-base font-bold leading-none">{cluster.badgeLabel}</span>
          <span className="mt-0.5 text-[9px] font-medium uppercase tracking-wide opacity-80">
            {allUnknown ? 'unk' : 'cabs'}
          </span>
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-2">
            <h2 className="font-display text-base font-bold leading-snug text-ink">
              {allUnknown
                ? 'Unconfirmed inventory cluster'
                : `${cluster.totalCabinets} ${cluster.totalCabinets === 1 ? 'cabinet' : 'cabinets'}`}
            </h2>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close cluster preview"
              className="shrink-0 rounded-md p-1 text-ink-muted hover:bg-subtle hover:text-ink cursor-pointer"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>

          <p className="mt-0.5 text-xs font-medium text-ink-secondary">
            <span className="font-mono tabular-nums text-ink">{cluster.venueCount}</span>{' '}
            {cluster.venueCount === 1 ? 'venue' : 'venues'}
            {cluster.unknownInventoryVenueCount > 0 ? (
              <>
                {' · '}
                <span className="font-mono tabular-nums text-minor">
                  {cluster.unknownInventoryVenueCount} unconfirmed
                </span>
              </>
            ) : null}
          </p>

          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            {cluster.isColocated ? (
              <Badge variant="cobalt">
                <Building2 className="h-3 w-3" aria-hidden="true" />
                Co-located venues
              </Badge>
            ) : (
              <Badge variant="neutral">
                <Layers className="h-3 w-3" aria-hidden="true" />
                Cabinet cluster
              </Badge>
            )}

            {activeGameNames.length > 0 ? (
              <Badge variant="vermilion">
                {filter.workingOnly ? 'Working · ' : ''}
                {activeGameNames.join(', ')}
              </Badge>
            ) : null}

            {cluster.unknownInventoryVenueCount > 0 ? (
              <Badge variant="minor">
                <HelpCircle className="h-3 w-3" aria-hidden="true" />
                {cluster.unknownInventoryVenueCount} unknown
              </Badge>
            ) : null}
          </div>
        </div>
      </div>

      {/* Truncation notice — never present partial bounds totals as exhaustive */}
      {truncated ? (
        <div
          role="status"
          className="flex items-start gap-2 border-b border-minor/25 bg-minor-bg px-3.5 py-2 text-xs text-minor"
        >
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>
            More venues exist in this area
            {totalInBounds !== null ? ` (${totalInBounds} total)` : ''}. Zoom in to load all
            venues and exact cluster totals.
          </span>
        </div>
      ) : null}

      {/* Member venues picker */}
      <div className="max-h-[38dvh] overflow-y-auto overscroll-contain divide-y divide-line">
        <ul aria-label="Venues in this cluster" className="divide-y divide-line">
          {sortedMembers.map((venue) => {
            const evalRes = computeEffectiveCabinetCount(venue, filter);
            const badge = formatCabinetBadge(evalRes.effectiveCount, evalRes.inventoryStatus);

            return (
              <li key={venue.id}>
                <button
                  type="button"
                  onClick={() => onSelectVenue(venue)}
                  className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left transition-colors hover:bg-ground cursor-pointer"
                >
                  <span
                    aria-label={`Cabinet count ${badge}`}
                    className={cn(
                      'inline-flex h-7 min-w-8 shrink-0 items-center justify-center rounded-md border px-1.5 font-mono text-xs font-bold tabular-nums',
                      evalRes.inventoryStatus === 'unknown'
                        ? 'border-minor/35 bg-minor-bg text-minor'
                        : evalRes.inventoryStatus === 'zero_confirmed'
                          ? 'border-working/35 bg-ground text-ink'
                          : 'border-vermilion/25 bg-vermilion-soft text-vermilion-ink'
                    )}
                  >
                    {badge}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold text-ink">
                      {venue.name}
                    </span>
                    <span className="block truncate text-[11px] text-ink-secondary">
                      {venue.city}
                      {evalRes.inventoryStatus === 'unknown'
                        ? ' · Inventory unconfirmed'
                        : evalRes.inventoryStatus === 'zero_confirmed'
                          ? ' · 0 confirmed cabinets'
                          : ''}
                      {hasUserLocation &&
                      typeof venue.distance_km === 'number' &&
                      Number.isFinite(venue.distance_km)
                        ? ` · ${formatDistanceCompact(venue.distance_km)}`
                        : ''}
                    </span>
                  </span>
                  <ChevronRight className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden="true" />
                </button>
              </li>
            );
          })}
        </ul>
      </div>

      {/* Footer action */}
      <div className="flex items-center justify-between gap-2 border-t border-line bg-ground/60 px-3.5 py-2.5">
        {cluster.isColocated ? (
          <p className="text-[11px] text-ink-secondary">
            These venues share the same building or coordinates. Pick one above to inspect cabinets.
          </p>
        ) : (
          <Button
            variant="cobalt"
            size="sm"
            onClick={() => onZoomIntoCluster(cluster)}
            className="w-full justify-center"
          >
            <ZoomIn className="h-3.5 w-3.5" aria-hidden="true" />
            Zoom into cluster
          </Button>
        )}
      </div>
    </div>
  );
}
