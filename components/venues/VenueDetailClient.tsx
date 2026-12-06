'use client';

import { useRef, useState, useTransition } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  ExternalLink,
  History,
  MessageSquare,
  Paperclip,
  Plus,
  Trash2,
  Upload,
  Wrench,
  X,
} from 'lucide-react';
import { Badge } from '@/components/ui/Badge';
import { Button, buttonLinkClasses } from '@/components/ui/Button';
import { formatAuthorAttribution } from '@/lib/auth/deleted-user';
import { Card } from '@/components/ui/Card';
import { FieldLabel, Input, Select, Textarea } from '@/components/ui/Input';
import { Modal } from '@/components/ui/Modal';
import { TurnstileWidget } from '@/components/security/TurnstileWidget';
import { PinPicker } from '@/components/map/PinPicker';
import { VenuePhotoGallery } from '@/components/venues/VenuePhotoGallery';
import {
  confirmCabinetWorkingAction,
  resolveOwnProblemReportAction,
  submitProblemReportAction,
} from '@/actions/reports';
import {
  submitCabinetChangeRequestAction,
  submitVenueUpdateRequestAction,
} from '@/actions/venue-changes';
import {
  deleteMediaWithM8Lifecycle,
  uploadMediaWithM8Lifecycle,
} from '@/lib/media/client';
import { buildCabinetDiffPayload, type DraftCabinetInput } from '@/lib/venues/cabinet-diff';
import type { VenueDetailBundle } from '@/lib/data/venue-detail';
import type { CabinetCondition, PaymentType } from '@/lib/types/database';
import { cn, formatRelativeTime } from '@/lib/utils';

type TabKey = 'cabinets' | 'reports' | 'updates' | 'forum';

export interface VenueDetailClientProps {
  bundle: VenueDetailBundle;
  currentUserId: string | null;
  canWrite: boolean;
  canModerate: boolean;
}

function conditionMeta(condition: CabinetCondition) {
  switch (condition) {
    case 'working':
      return { label: 'Working', variant: 'working' as const };
    case 'minor_issue':
      return { label: 'Minor issue', variant: 'minor' as const };
    case 'out_of_order':
      return { label: 'Out of order', variant: 'broken' as const };
    default:
      return { label: 'Unknown', variant: 'neutral' as const };
  }
}

export function VenueDetailClient({
  bundle,
  currentUserId,
  canWrite,
  canModerate,
}: VenueDetailClientProps) {
  const { venue, cabinets, photos, reports, revisions, latestRevisionId, threads, allGames } = bundle;
  const [activeTab, setActiveTab] = useState<TabKey>('cabinets');
  const [reportModalOpen, setReportModalOpen] = useState(false);
  const [reportCabinetId, setReportCabinetId] = useState<string>('');
  const [reportCategory, setReportCategory] = useState('hardware_issue');
  const [reportSeverity, setReportSeverity] = useState('medium');
  const [reportTitle, setReportTitle] = useState('');
  const [reportDescription, setReportDescription] = useState('');
  const [reportMediaId, setReportMediaId] = useState<string | null>(null);
  const [reportMediaUploading, setReportMediaUploading] = useState(false);
  const [reportTurnstileToken, setReportTurnstileToken] = useState('');
  const [reportTurnstileReset, setReportTurnstileReset] = useState(0);
  const [reportError, setReportError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [isPending, startTransition] = useTransition();

  // Venue metadata edit state
  const [editName, setEditName] = useState(venue.name);
  const [editAddress, setEditAddress] = useState(venue.address);
  const [editCity, setEditCity] = useState(venue.city);
  const [editRegion, setEditRegion] = useState(venue.region ?? '');
  const [editCountry, setEditCountry] = useState(venue.country_code);
  const [editLat, setEditLat] = useState(venue.lat);
  const [editLng, setEditLng] = useState(venue.lng);
  const [editHours, setEditHours] = useState(venue.hours_text ?? '');
  const [editWebsite, setEditWebsite] = useState(venue.website_url ?? '');
  const [editNotes, setEditNotes] = useState(venue.notes ?? '');
  const [editStatus, setEditStatus] = useState(venue.status);
  const [editReason, setEditReason] = useState('');

  // Cabinet lineup edit state
  const [draftCabinets, setDraftCabinets] = useState<DraftCabinetInput[]>(() =>
    cabinets.map((c) => ({
      id: c.id,
      gameId: c.game_id,
      label: c.label,
      versionEdition: c.version_edition ?? '',
      paymentType: c.payment_type,
      priceAmount: c.price_amount,
      priceCurrency: c.price_currency ?? '',
    }))
  );
  const [cabinetReason, setCabinetReason] = useState('');

  const openReports = reports.filter((r) => r.status === 'open' || r.status === 'acknowledged');

  const handleConfirmWorking = (cabinetId: string) => {
    setFeedback(null);
    startTransition(async () => {
      const res = await confirmCabinetWorkingAction(cabinetId, venue.slug);
      setFeedback(
        res.ok
          ? { type: 'ok', text: 'Confirmed cabinet working. Timestamp updated.' }
          : { type: 'err', text: res.message }
      );
    });
  };

  const reportSessionRef = useRef(0);

  const handleReportMediaChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const session = reportSessionRef.current;
    setReportError(null);
    setReportMediaUploading(true);
    try {
      const res = await uploadMediaWithM8Lifecycle({
        file,
        purpose: 'report_media',
        entityId: venue.id,
      });
      if (session !== reportSessionRef.current) {
        // Modal was closed/reset while upload was in flight — discard the orphaned media immediately.
        if (res.ok) {
          discardReportMedia(res.media.mediaId);
        }
        return;
      }
      if (res.ok) {
        setReportMediaId(res.media.mediaId);
      } else {
        setReportError(res.message);
      }
    } finally {
      if (session === reportSessionRef.current) {
        setReportMediaUploading(false);
      }
      event.target.value = '';
    }
  };

  const discardReportMedia = (mediaId: string | null) => {
    if (!mediaId) return;
    void deleteMediaWithM8Lifecycle(mediaId);
  };

  const resetReportForm = (options?: { discardMedia?: boolean }) => {
    reportSessionRef.current += 1;
    if (options?.discardMedia !== false && reportMediaId) {
      discardReportMedia(reportMediaId);
    }
    setReportTitle('');
    setReportDescription('');
    setReportCabinetId('');
    setReportMediaId(null);
    setReportMediaUploading(false);
    setReportTurnstileToken('');
    setReportTurnstileReset((n) => n + 1);
    setReportError(null);
  };

  const handleSubmitReport = (event: React.FormEvent) => {
    event.preventDefault();
    if (reportMediaUploading) return;
    setFeedback(null);
    setReportError(null);
    startTransition(async () => {
      const res = await submitProblemReportAction({
        venueId: venue.id,
        venueSlug: venue.slug,
        cabinetId: reportCabinetId || null,
        category: reportCategory,
        severity: reportSeverity,
        title: reportTitle,
        description: reportDescription,
        mediaId: reportMediaId,
        turnstileToken: reportTurnstileToken || null,
      });
      if (res.ok) {
        setReportModalOpen(false);
        resetReportForm({ discardMedia: false });
        setActiveTab('reports');
        setFeedback({ type: 'ok', text: 'Problem report published immediately.' });
      } else {
        setReportTurnstileReset((n) => n + 1);
        setReportError(res.message);
      }
    });
  };

  const handleResolveOwnReport = (reportId: string) => {
    const note = window.prompt('Resolution note (e.g., Fixed by staff today):');
    if (!note) return;
    setFeedback(null);
    startTransition(async () => {
      const res = await resolveOwnProblemReportAction(reportId, venue.slug, note);
      setFeedback(
        res.ok
          ? { type: 'ok', text: 'Marked your report as resolved.' }
          : { type: 'err', text: res.message }
      );
    });
  };

  const handleSubmitVenueUpdate = (event: React.FormEvent) => {
    event.preventDefault();
    setFeedback(null);

    const payload: Record<string, unknown> = {};
    if (editName.trim() !== venue.name) payload.name = editName.trim();
    if (editAddress.trim() !== venue.address) payload.address = editAddress.trim();
    if (editCity.trim() !== venue.city) payload.city = editCity.trim();
    if ((editRegion.trim() || null) !== (venue.region ?? null)) payload.region = editRegion.trim() || null;
    if (editCountry.trim().toUpperCase() !== venue.country_code) {
      payload.countryCode = editCountry.trim().toUpperCase();
    }
    if (Math.abs(editLat - venue.lat) > 0.000001 || Math.abs(editLng - venue.lng) > 0.000001) {
      payload.lat = editLat;
      payload.lng = editLng;
    }
    if ((editHours.trim() || null) !== (venue.hours_text ?? null)) payload.hoursText = editHours.trim() || null;
    if ((editWebsite.trim() || null) !== (venue.website_url ?? null)) payload.websiteUrl = editWebsite.trim() || null;
    if ((editNotes.trim() || null) !== (venue.notes ?? null)) payload.notes = editNotes.trim() || null;
    if (editStatus !== venue.status) payload.status = editStatus;

    if (Object.keys(payload).length === 0) {
      setFeedback({ type: 'err', text: 'Change at least one field before submitting an update.' });
      return;
    }

    startTransition(async () => {
      const res = await submitVenueUpdateRequestAction(
        {
          venueId: venue.id,
          baseRevisionId: latestRevisionId,
          reason: editReason,
          payload,
        },
        venue.slug
      );
      if (res.ok) {
        setEditReason('');
        setFeedback({
          type: 'ok',
          text: 'Venue update submitted for moderator review. Track status in your Profile.',
        });
      } else {
        setFeedback({ type: 'err', text: res.message });
      }
    });
  };

  const handleSubmitCabinetChanges = (event: React.FormEvent) => {
    event.preventDefault();
    setFeedback(null);

    const existing = cabinets.map((c) => ({
      id: c.id,
      gameId: c.game_id,
      label: c.label,
      versionEdition: c.version_edition,
      paymentType: c.payment_type,
      priceAmount: c.price_amount,
      priceCurrency: c.price_currency,
    }));

    const diff = buildCabinetDiffPayload(existing, draftCabinets);
    if (diff.add.length === 0 && diff.update.length === 0 && diff.remove.length === 0) {
      setFeedback({ type: 'err', text: 'No cabinet changes detected.' });
      return;
    }

    const schemaPayload = {
      add: diff.add.map((a) => ({
        gameId: a.game_id,
        label: a.label,
        versionEdition: a.version_edition ?? null,
        paymentType: a.payment_type,
        priceAmount: a.price_amount ?? null,
        priceCurrency: a.price_currency ?? null,
      })),
      update: diff.update.map((u) => ({
        cabinetId: u.cabinet_id,
        ...(u.game_id !== undefined ? { gameId: u.game_id } : {}),
        ...(u.label !== undefined ? { label: u.label } : {}),
        ...(u.version_edition !== undefined ? { versionEdition: u.version_edition } : {}),
        ...(u.payment_type !== undefined ? { paymentType: u.payment_type } : {}),
        ...(u.price_amount !== undefined ? { priceAmount: u.price_amount } : {}),
        ...(u.price_currency !== undefined ? { priceCurrency: u.price_currency } : {}),
      })),
      remove: diff.remove,
    };

    startTransition(async () => {
      const res = await submitCabinetChangeRequestAction(
        {
          venueId: venue.id,
          baseRevisionId: latestRevisionId,
          reason: cabinetReason,
          payload: schemaPayload,
        },
        venue.slug
      );
      if (res.ok) {
        setCabinetReason('');
        setFeedback({
          type: 'ok',
          text: 'Cabinet lineup update submitted for moderator review.',
        });
      } else {
        setFeedback({ type: 'err', text: res.message });
      }
    });
  };

  const tabs: Array<{ key: TabKey; label: string; count?: number }> = [
    { key: 'cabinets', label: 'Cabinets', count: cabinets.length },
    { key: 'reports', label: 'Problem Reports', count: openReports.length },
    { key: 'updates', label: 'Suggest Update & History', count: revisions.length },
    { key: 'forum', label: 'Venue Forum', count: threads.length },
  ];

  return (
    <div className="space-y-6">
      {feedback ? (
        <div
          role={feedback.type === 'err' ? 'alert' : 'status'}
          className={cn(
            'rounded-lg border px-4 py-3 text-sm',
            feedback.type === 'ok'
              ? 'border-working/30 bg-working-bg text-working'
              : 'border-broken/30 bg-broken-bg text-broken'
          )}
        >
          {feedback.text}
        </div>
      ) : null}

      <VenuePhotoGallery
        venueId={venue.id}
        venueSlug={venue.slug}
        venueName={venue.name}
        photos={photos}
        cabinets={cabinets}
        currentUserId={currentUserId}
        canWrite={canWrite}
        canModerate={canModerate}
      />

      {/* Top quick actions + tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-3">
        <div role="tablist" aria-label="Venue sections" className="flex flex-wrap gap-1.5">
          {tabs.map((tab) => (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={activeTab === tab.key}
              onClick={() => setActiveTab(tab.key)}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-sm font-medium transition-colors cursor-pointer',
                activeTab === tab.key
                  ? 'bg-ink text-ink-inverse'
                  : 'text-ink-secondary hover:bg-subtle hover:text-ink'
              )}
            >
              <span>{tab.label}</span>
              {tab.count !== undefined ? (
                <span
                  className={cn(
                    'rounded-full px-1.5 py-0.2 font-mono text-xs tabular-nums',
                    activeTab === tab.key
                      ? 'bg-ink-inverse/20 text-ink-inverse'
                      : 'bg-subtle text-ink-secondary'
                  )}
                >
                  {tab.count}
                </span>
              ) : null}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap gap-2">
          {canWrite ? (
            <Button
              variant="primary"
              size="sm"
              onClick={() => {
                setReportCabinetId('');
                setReportModalOpen(true);
              }}
            >
              <AlertTriangle className="h-4 w-4" aria-hidden="true" />
              Report Problem
            </Button>
          ) : (
            <Link
              href={`/auth/login?next=${encodeURIComponent(`/venues/${venue.slug}`)}`}
              className={buttonLinkClasses('secondary', 'sm')}
            >
              Sign in to report or edit
            </Link>
          )}
        </div>
      </div>

      {/* TAB 1: CABINETS */}
      {activeTab === 'cabinets' ? (
        cabinets.length === 0 ? (
          <Card className="p-8 text-center">
            <p className="text-sm text-ink-secondary">
              No cabinets listed for this venue yet.
            </p>
            {canWrite ? (
              <Button
                variant="secondary"
                size="sm"
                className="mt-4"
                onClick={() => setActiveTab('updates')}
              >
                Propose Cabinet Lineup
              </Button>
            ) : null}
          </Card>
        ) : (
          <Card className="overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-line bg-subtle text-xs font-semibold uppercase tracking-wide text-ink-secondary">
                  <tr>
                    <th className="px-4 py-3">Game &amp; Unit</th>
                    <th className="px-4 py-3">Payment &amp; Cost</th>
                    <th className="px-4 py-3">Condition</th>
                    <th className="px-4 py-3">Last Confirmed</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {cabinets.map((cab) => {
                    const meta = conditionMeta(cab.condition);
                    return (
                      <tr key={cab.id} className="bg-surface">
                        <td className="px-4 py-3.5 align-top">
                          <p className="font-semibold text-ink">
                            {cab.game?.name ?? 'Unknown Game'} &middot; {cab.label}
                          </p>
                          {cab.version_edition ? (
                            <p className="text-xs text-ink-secondary">{cab.version_edition}</p>
                          ) : null}
                          {cab.condition_note ? (
                            <p className="mt-1 text-xs text-minor">{cab.condition_note}</p>
                          ) : null}
                        </td>
                        <td className="px-4 py-3.5 align-top font-mono text-xs tabular-nums text-ink-secondary">
                          <span className="capitalize">{cab.payment_type}</span>
                          {cab.price_amount !== null ? (
                            <span className="block font-semibold text-ink">
                              {cab.price_amount} {cab.price_currency ?? ''}
                            </span>
                          ) : null}
                        </td>
                        <td className="px-4 py-3.5 align-top">
                          <div className="flex flex-wrap gap-1.5">
                            <Badge variant={meta.variant}>{meta.label}</Badge>
                            {cab.open_reports_count > 0 ? (
                              <Badge variant={cab.has_high_severity_report ? 'broken' : 'minor'}>
                                {cab.open_reports_count} open{' '}
                                {cab.open_reports_count === 1 ? 'report' : 'reports'}
                              </Badge>
                            ) : null}
                          </div>
                        </td>
                        <td className="px-4 py-3.5 align-top text-xs text-ink-muted">
                          <span className="inline-flex items-center gap-1">
                            <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                            {formatRelativeTime(cab.last_confirmed_at)}
                          </span>
                        </td>
                        <td className="px-4 py-3.5 align-top text-right">
                          {canWrite ? (
                            <div className="inline-flex items-center gap-1.5">
                              <Button
                                size="sm"
                                variant="secondary"
                                disabled={isPending}
                                onClick={() => handleConfirmWorking(cab.id)}
                              >
                                <CheckCircle2 className="h-3.5 w-3.5 text-working" aria-hidden="true" />
                                Confirm working
                              </Button>
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => {
                                  setReportCabinetId(cab.id);
                                  setReportModalOpen(true);
                                }}
                              >
                                <Wrench className="h-3.5 w-3.5" aria-hidden="true" />
                                Report
                              </Button>
                            </div>
                          ) : (
                            <span className="text-xs text-ink-muted">Sign in to confirm</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Card>
        )
      ) : null}

      {/* TAB 2: PROBLEM REPORTS */}
      {activeTab === 'reports' ? (
        <div className="space-y-4">
          {reports.length === 0 ? (
            <Card className="p-8 text-center">
              <p className="text-sm text-ink-secondary">
                No problem reports filed for this arcade.
              </p>
            </Card>
          ) : (
            reports.map((rep) => (
              <Card key={rep.id} className="p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="font-display text-base font-bold text-ink">{rep.title}</h3>
                      <Badge
                        variant={
                          rep.severity === 'high'
                            ? 'broken'
                            : rep.severity === 'medium'
                              ? 'minor'
                              : 'neutral'
                        }
                      >
                        {rep.severity}
                      </Badge>
                      <Badge
                        variant={
                          rep.status === 'resolved'
                            ? 'working'
                            : rep.status === 'acknowledged'
                              ? 'cobalt'
                              : 'minor'
                        }
                      >
                        {rep.status}
                      </Badge>
                      {rep.cabinet_label ? (
                        <Badge variant="neutral">{rep.cabinet_label}</Badge>
                      ) : (
                        <Badge variant="neutral">Venue-wide</Badge>
                      )}
                    </div>
                    <p className="mt-1 text-xs text-ink-muted">
                      {rep.category.replace('_', ' ')} &middot; Community report &middot;{' '}
                      {formatRelativeTime(rep.created_at)}
                    </p>
                  </div>

                  {canWrite && rep.is_own_report && rep.status === 'open' ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={isPending}
                      onClick={() => handleResolveOwnReport(rep.id)}
                    >
                      Mark Resolved
                    </Button>
                  ) : null}
                </div>
                <p className="mt-3 text-sm leading-relaxed text-ink-secondary whitespace-pre-wrap">
                  {rep.description}
                </p>
                {rep.private_media_id ? (
                  <p className="mt-3 text-xs text-ink-muted">
                    <a
                      href={`/api/v1/media/${encodeURIComponent(rep.private_media_id)}/url`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-medium text-cobalt underline underline-offset-2"
                    >
                      View private attachment (authorized)
                    </a>
                  </p>
                ) : rep.has_media ? (
                  <p className="mt-3 text-xs text-ink-muted">
                    Private attachment stored for reporter &amp; moderation review.
                  </p>
                ) : null}
                {rep.resolution_note ? (
                  <p className="mt-3 rounded-lg border border-working/25 bg-working-bg px-3 py-2 text-xs text-working">
                    <strong>Resolution:</strong> {rep.resolution_note}
                  </p>
                ) : null}
              </Card>
            ))
          )}
        </div>
      ) : null}

      {/* TAB 3: SUGGEST UPDATE & REVISION HISTORY */}
      {activeTab === 'updates' ? (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="lg:col-span-7 space-y-6">
            {!canWrite ? (
              <Card className="p-6">
                <p className="text-sm text-ink-secondary">
                  Sign in with an active account to propose venue metadata updates or cabinet lineup
                  changes. All edits are verified by moderators with full change history.
                </p>
              </Card>
            ) : (
              <>
                <Card className="p-6">
                  <h2 className="text-lg font-bold text-ink mb-1">Suggest Venue Details Update</h2>
                  <p className="text-xs text-ink-secondary mb-4">
                    Changes are reviewed by moderators before going live. Moving the pin resets the
                    verified badge until re-confirmed.
                  </p>
                  <form onSubmit={handleSubmitVenueUpdate} className="space-y-4">
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                      <div>
                        <FieldLabel htmlFor="edit-name">Arcade Name</FieldLabel>
                        <Input
                          id="edit-name"
                          value={editName}
                          onChange={(e) => setEditName(e.target.value)}
                          required
                        />
                      </div>
                      <div>
                        <FieldLabel htmlFor="edit-status">Venue Status</FieldLabel>
                        <Select
                          id="edit-status"
                          value={editStatus}
                          onChange={(e) => setEditStatus(e.target.value as typeof editStatus)}
                        >
                          <option value="active">Active</option>
                          <option value="temporarily_closed">Temporarily closed</option>
                          <option value="permanently_closed">Permanently closed</option>
                        </Select>
                      </div>
                    </div>

                    <div>
                      <FieldLabel htmlFor="edit-address">Address</FieldLabel>
                      <Input
                        id="edit-address"
                        value={editAddress}
                        onChange={(e) => setEditAddress(e.target.value)}
                        required
                      />
                    </div>

                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                      <div>
                        <FieldLabel htmlFor="edit-city">City</FieldLabel>
                        <Input
                          id="edit-city"
                          value={editCity}
                          onChange={(e) => setEditCity(e.target.value)}
                          required
                        />
                      </div>
                      <div>
                        <FieldLabel htmlFor="edit-region">State / Region</FieldLabel>
                        <Input
                          id="edit-region"
                          value={editRegion}
                          onChange={(e) => setEditRegion(e.target.value)}
                        />
                      </div>
                      <div>
                        <FieldLabel htmlFor="edit-country">Country (ISO-2)</FieldLabel>
                        <Input
                          id="edit-country"
                          value={editCountry}
                          onChange={(e) => setEditCountry(e.target.value.toUpperCase())}
                          maxLength={2}
                          className="uppercase font-mono"
                          required
                        />
                      </div>
                    </div>

                    <PinPicker
                      lat={editLat}
                      lng={editLng}
                      onChange={({ lat, lng }) => {
                        setEditLat(lat);
                        setEditLng(lng);
                      }}
                      heightClassName="h-56"
                    />

                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                      <div>
                        <FieldLabel htmlFor="edit-hours">Opening Hours</FieldLabel>
                        <Input
                          id="edit-hours"
                          value={editHours}
                          onChange={(e) => setEditHours(e.target.value)}
                          placeholder="Daily 10:00–22:00"
                        />
                      </div>
                      <div>
                        <FieldLabel htmlFor="edit-web">Website URL</FieldLabel>
                        <Input
                          id="edit-web"
                          type="url"
                          value={editWebsite}
                          onChange={(e) => setEditWebsite(e.target.value)}
                          placeholder="https://..."
                        />
                      </div>
                    </div>

                    <div>
                      <FieldLabel htmlFor="edit-notes">Venue Notes</FieldLabel>
                      <Textarea
                        id="edit-notes"
                        value={editNotes}
                        onChange={(e) => setEditNotes(e.target.value)}
                        placeholder="Floor/entrance directions, card top-up counter, gloves policy..."
                      />
                    </div>

                    <div>
                      <FieldLabel htmlFor="edit-reason">Reason for Update</FieldLabel>
                      <Input
                        id="edit-reason"
                        value={editReason}
                        onChange={(e) => setEditReason(e.target.value)}
                        required
                        minLength={3}
                        placeholder="e.g., Visited today, mall hours changed to 22:00"
                      />
                    </div>

                    <Button type="submit" disabled={isPending}>
                      Submit Venue Update for Review
                    </Button>
                  </form>
                </Card>

                <Card className="p-6">
                  <div className="flex items-center justify-between gap-2 mb-4">
                    <div>
                      <h2 className="text-lg font-bold text-ink">Suggest Cabinet Lineup Change</h2>
                      <p className="text-xs text-ink-secondary">
                        Add, edit, or remove cabinets without losing existing report history.
                      </p>
                    </div>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() =>
                        setDraftCabinets((prev) => [
                          ...prev,
                          {
                            gameId: allGames[0]?.id ?? '',
                            label: `Cab #${prev.length + 1}`,
                            versionEdition: '',
                            paymentType: 'card',
                            priceAmount: null,
                            priceCurrency: '',
                          },
                        ])
                      }
                    >
                      <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                      Add Cabinet
                    </Button>
                  </div>

                  <form onSubmit={handleSubmitCabinetChanges} className="space-y-4">
                    <div className="space-y-3">
                      {draftCabinets.map((cab, idx) => (
                        <div
                          key={cab.id ?? `new-${idx}`}
                          className="grid grid-cols-1 gap-2.5 rounded-lg border border-line bg-ground p-3 sm:grid-cols-12"
                        >
                          <div className="sm:col-span-4">
                            <Select
                              aria-label="Rhythm game"
                              value={cab.gameId}
                              onChange={(e) =>
                                setDraftCabinets((prev) =>
                                  prev.map((item, i) =>
                                    i === idx ? { ...item, gameId: e.target.value } : item
                                  )
                                )
                              }
                            >
                              {allGames.map((g) => (
                                <option key={g.id} value={g.id}>
                                  {g.name}
                                </option>
                              ))}
                            </Select>
                          </div>
                          <div className="sm:col-span-3">
                            <Input
                              aria-label="Cabinet label"
                              value={cab.label}
                              placeholder="Cab #1"
                              onChange={(e) =>
                                setDraftCabinets((prev) =>
                                  prev.map((item, i) =>
                                    i === idx ? { ...item, label: e.target.value } : item
                                  )
                                )
                              }
                            />
                          </div>
                          <div className="sm:col-span-2">
                            <Select
                              aria-label="Payment type"
                              value={cab.paymentType}
                              onChange={(e) =>
                                setDraftCabinets((prev) =>
                                  prev.map((item, i) =>
                                    i === idx
                                      ? {
                                          ...item,
                                          paymentType: e.target.value as PaymentType,
                                        }
                                      : item
                                  )
                                )
                              }
                            >
                              <option value="card">Card</option>
                              <option value="coins">Coins</option>
                              <option value="cashless">Cashless</option>
                              <option value="both">Both</option>
                            </Select>
                          </div>
                          <div className="sm:col-span-2">
                            <Input
                              aria-label="Price amount"
                              type="number"
                              step="0.01"
                              min="0"
                              placeholder="Cost"
                              value={cab.priceAmount ?? ''}
                              onChange={(e) =>
                                setDraftCabinets((prev) =>
                                  prev.map((item, i) =>
                                    i === idx
                                      ? {
                                          ...item,
                                          priceAmount:
                                            e.target.value === '' ? null : Number(e.target.value),
                                        }
                                      : item
                                  )
                                )
                              }
                            />
                          </div>
                          <div className="sm:col-span-1 flex items-center justify-end">
                            <button
                              type="button"
                              aria-label={`Remove ${cab.label}`}
                              onClick={() =>
                                setDraftCabinets((prev) => prev.filter((_, i) => i !== idx))
                              }
                              className="rounded-lg p-2 text-ink-muted hover:bg-broken-bg hover:text-broken cursor-pointer"
                            >
                              <Trash2 className="h-4 w-4" aria-hidden="true" />
                            </button>
                          </div>
                          <div className="sm:col-span-6">
                            <Input
                              aria-label="Version or edition"
                              value={cab.versionEdition ?? ''}
                              placeholder="Edition (e.g. PRiSM, VERSE)"
                              onChange={(e) =>
                                setDraftCabinets((prev) =>
                                  prev.map((item, i) =>
                                    i === idx ? { ...item, versionEdition: e.target.value } : item
                                  )
                                )
                              }
                            />
                          </div>
                          <div className="sm:col-span-6">
                            <Input
                              aria-label="Currency or credit unit"
                              value={cab.priceCurrency ?? ''}
                              placeholder="Currency / unit (JPY, VND, USD, tokens)"
                              onChange={(e) =>
                                setDraftCabinets((prev) =>
                                  prev.map((item, i) =>
                                    i === idx ? { ...item, priceCurrency: e.target.value } : item
                                  )
                                )
                              }
                            />
                          </div>
                        </div>
                      ))}
                    </div>

                    <div>
                      <FieldLabel htmlFor="cab-reason">Reason for Cabinet Change</FieldLabel>
                      <Input
                        id="cab-reason"
                        value={cabinetReason}
                        onChange={(e) => setCabinetReason(e.target.value)}
                        required
                        minLength={3}
                        placeholder="e.g., Added a second CHUNITHM cab on floor 2"
                      />
                    </div>

                    <Button type="submit" disabled={isPending}>
                      Submit Cabinet Update for Review
                    </Button>
                  </form>
                </Card>
              </>
            )}
          </div>

          <div className="lg:col-span-5">
            <Card className="p-6">
              <h2 className="flex items-center gap-2 text-lg font-bold text-ink mb-4">
                <History className="h-4 w-4 text-cobalt" aria-hidden="true" />
                Revision History
              </h2>
              {revisions.length === 0 ? (
                <p className="text-sm text-ink-muted">No recorded revisions yet.</p>
              ) : (
                <ol className="space-y-4">
                  {revisions.map((rev) => (
                    <li key={rev.id} className="border-b border-line pb-3.5 last:border-b-0 last:pb-0">
                      <div className="flex items-center justify-between gap-2">
                        <Badge variant={rev.action === 'reverted' ? 'minor' : 'neutral'}>
                          {rev.action.replace('_', ' ')}
                        </Badge>
                        <span className="text-xs text-ink-muted">
                          {formatRelativeTime(rev.created_at)}
                        </span>
                      </div>
                      <p className="mt-1.5 text-sm text-ink">{rev.summary}</p>
                      <p className="mt-1 text-xs text-ink-muted">
                        {rev.submitted_by_username ? `Proposed by @${rev.submitted_by_username}` : ''}
                        {rev.approved_by_username
                          ? ` ${rev.submitted_by_username ? '· ' : ''}Approved by @${rev.approved_by_username}`
                          : ''}
                      </p>
                    </li>
                  ))}
                </ol>
              )}
            </Card>
          </div>
        </div>
      ) : null}

      {/* TAB 4: VENUE FORUM */}
      {activeTab === 'forum' ? (
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-3">
            <p className="text-sm text-ink-secondary">
              Community discussions linked to {venue.name}.
            </p>
            <Link
              href={`/forum?venue=${encodeURIComponent(venue.id)}&compose=1`}
              className={buttonLinkClasses('primary', 'sm')}
            >
              <MessageSquare className="h-4 w-4" aria-hidden="true" />
              New Venue Thread
            </Link>
          </div>

          {threads.length === 0 ? (
            <Card className="p-8 text-center">
              <p className="text-sm text-ink-secondary">
                No forum threads linked to this arcade yet.
              </p>
            </Card>
          ) : (
            <Card className="divide-y divide-line">
              {threads.map((thread) => (
                <Link
                  key={thread.id}
                  href={`/forum/${thread.id}`}
                  className="flex flex-wrap items-center justify-between gap-3 p-4 hover:bg-subtle/60 transition-colors"
                >
                  <div>
                    <p className="font-semibold text-ink">{thread.title}</p>
                    <p className="mt-1 text-xs text-ink-muted">
                      {formatAuthorAttribution(thread.author_username)}
                      {thread.category_name ? ` · ${thread.category_name}` : ''} &middot;{' '}
                      {formatRelativeTime(thread.last_activity_at)}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    {thread.is_pinned ? <Badge variant="cobalt">Pinned</Badge> : null}
                    {thread.is_locked ? <Badge variant="minor">Locked</Badge> : null}
                    <span className="font-mono text-xs tabular-nums text-ink-secondary">
                      {thread.reply_count} replies
                    </span>
                    <ExternalLink className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
                  </div>
                </Link>
              ))}
            </Card>
          )}
        </div>
      ) : null}

      {/* INSTANT PROBLEM REPORT MODAL */}
      <Modal
        open={reportModalOpen}
        onClose={() => {
          if (isPending) return;
          resetReportForm();
          setReportModalOpen(false);
        }}
        title="Report a Problem"
        description="Reports publish immediately so other players know before making a trip."
      >
        <form onSubmit={handleSubmitReport} className="space-y-4">
          {reportError ? (
            <div role="alert" className="rounded-lg border border-broken/30 bg-broken-bg px-3.5 py-2.5 text-sm text-broken">
              {reportError}
            </div>
          ) : null}
          <div>
            <FieldLabel htmlFor="rep-cab">Affected Cabinet (optional)</FieldLabel>
            <Select
              id="rep-cab"
              value={reportCabinetId}
              onChange={(e) => setReportCabinetId(e.target.value)}
            >
              <option value="">Venue-wide issue</option>
              {cabinets.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.game?.name ?? 'Game'} — {c.label}
                </option>
              ))}
            </Select>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <FieldLabel htmlFor="rep-cat">Category</FieldLabel>
              <Select
                id="rep-cat"
                value={reportCategory}
                onChange={(e) => setReportCategory(e.target.value)}
              >
                <option value="hardware_issue">Hardware issue (buttons / screen)</option>
                <option value="network_offline">Network / server offline</option>
                <option value="payment_issue">Coin / card reader issue</option>
                <option value="venue_closed">Venue closed</option>
                <option value="wrong_location">Wrong map pin / address</option>
                <option value="other">Other</option>
              </Select>
            </div>
            <div>
              <FieldLabel htmlFor="rep-sev">Severity</FieldLabel>
              <Select
                id="rep-sev"
                value={reportSeverity}
                onChange={(e) => setReportSeverity(e.target.value)}
              >
                <option value="low">Low (playable)</option>
                <option value="medium">Medium (degraded)</option>
                <option value="high">High (unplayable / closed)</option>
              </Select>
            </div>
          </div>

          <div>
            <FieldLabel htmlFor="rep-title">Short Summary</FieldLabel>
            <Input
              id="rep-title"
              value={reportTitle}
              onChange={(e) => setReportTitle(e.target.value)}
              required
              minLength={3}
              maxLength={140}
              placeholder="e.g., P1 button 4 sticking on Cab #2"
            />
          </div>

          <div>
            <FieldLabel htmlFor="rep-desc">Details</FieldLabel>
            <Textarea
              id="rep-desc"
              value={reportDescription}
              onChange={(e) => setReportDescription(e.target.value)}
              required
              minLength={5}
              maxLength={2000}
              placeholder="Describe what happened, which player side is affected, and whether staff were notified."
            />
          </div>

          <div>
            <FieldLabel htmlFor="rep-media">Private Photo Evidence (optional)</FieldLabel>
            {reportMediaId ? (
              <div className="rounded-lg border border-line bg-ground p-3 space-y-2">
                <div className="flex items-center justify-between gap-2 text-xs text-ink-secondary">
                  <span className="inline-flex items-center gap-1.5">
                    <Paperclip className="h-3.5 w-3.5" aria-hidden="true" />
                    Private photo attached (metadata checked, visible only to you and moderators)
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={isPending}
                    onClick={() => {
                      discardReportMedia(reportMediaId);
                      setReportMediaId(null);
                    }}
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                    Remove
                  </Button>
                </div>
              </div>
            ) : (
              <label
                htmlFor="rep-media"
                className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-dashed border-line-strong bg-ground px-3.5 py-3 text-xs text-ink-secondary hover:bg-subtle transition-colors"
              >
                <span className="inline-flex items-center gap-2">
                  <Upload className="h-4 w-4 text-ink-muted shrink-0" aria-hidden="true" />
                  <span>
                    {reportMediaUploading
                      ? 'Uploading private photo...'
                      : 'Attach private photo (JPEG/PNG/WebP/AVIF <= 8 MB)'}
                  </span>
                </span>
                <input
                  id="rep-media"
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/avif"
                  disabled={reportMediaUploading || isPending}
                  onChange={handleReportMediaChange}
                  className="sr-only"
                />
              </label>
            )}
          </div>

          <TurnstileWidget
            action="problem_report"
            resetNonce={reportTurnstileReset}
            onTokenChange={setReportTurnstileToken}
          />

          <div className="flex justify-end gap-2 pt-2">
            <Button
              variant="secondary"
              disabled={isPending}
              onClick={() => {
                resetReportForm();
                setReportModalOpen(false);
              }}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={isPending || reportMediaUploading}>
              {isPending ? 'Submitting...' : 'Publish Report'}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
