'use client';

import { useState, useTransition } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  CheckCircle2,
  Flag,
  Gamepad2,
  MapPin,
  Music2,
  Upload,
  Users,
  XCircle,
} from 'lucide-react';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { formatAuthorAttribution } from '@/lib/auth/deleted-user';
import { Card } from '@/components/ui/Card';
import { FieldLabel, Input, Select, Textarea } from '@/components/ui/Input';
import {
  approveChangeRequestAction,
  bulkImportSongsAction,
  rejectChangeRequestAction,
  resolveContentFlagAction,
  setUserBanAction,
  updateProblemReportModAction,
  updateUserRoleAction,
  upsertGameAction,
  upsertSongAction,
} from '@/actions/moderation';
import { computeVenueFieldDiffs } from '@/lib/mod/diff';
import { isSafeMediaHttpsUrl } from '@/lib/media/validation';
import { formatSampleImportJson, getGameSongPreset } from '@/lib/songs/game-presets';
import { parseArcadeSongsJson, type SongImportResult } from '@/lib/songs/importer';
import type { ModConsoleBundle } from '@/lib/data/moderation';
import type { CabinetCondition } from '@/lib/types/database';
import type { UserRole } from '@/lib/auth/route-policy';
import { cn, formatRelativeTime } from '@/lib/utils';

type ModTab = 'requests' | 'reports' | 'flags' | 'songs' | 'games' | 'users';

export interface ModConsoleClientProps {
  bundle: ModConsoleBundle;
  currentUserId: string;
  currentUserRole: UserRole;
  initialTab?: string;
}

export function ModConsoleClient({
  bundle,
  currentUserId,
  currentUserRole,
  initialTab,
}: ModConsoleClientProps) {
  const isAdmin = currentUserRole === 'admin';
  const validTabs: ModTab[] = isAdmin
    ? ['requests', 'reports', 'flags', 'songs', 'games', 'users']
    : ['requests', 'reports', 'flags', 'songs'];
  const startTab: ModTab = validTabs.includes(initialTab as ModTab)
    ? (initialTab as ModTab)
    : 'requests';

  const [activeTab, setActiveTab] = useState<ModTab>(startTab);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [staleConflictReqId, setStaleConflictReqId] = useState<string | null>(null);
  const [verifyFlags, setVerifyFlags] = useState<Record<string, boolean>>({});
  const [reviewNotes, setReviewNotes] = useState<Record<string, string>>({});
  const [hideForumOnBan, setHideForumOnBan] = useState<Record<string, boolean>>({});
  const [isPending, startTransition] = useTransition();

  // Song quick-add & bulk import state
  const initialSongPreset = getGameSongPreset(bundle.games[0]?.slug);
  const [songGameId, setSongGameId] = useState(bundle.games[0]?.id ?? '');
  const [songTitle, setSongTitle] = useState('');
  const [songArtist, setSongArtist] = useState('');
  const [songGenre, setSongGenre] = useState('');
  const [songBpm, setSongBpm] = useState('');
  const [songVersion, setSongVersion] = useState('');
  const [songReleaseDate, setSongReleaseDate] = useState('');
  const [songYoutube, setSongYoutube] = useState('');
  const [chartType, setChartType] = useState(initialSongPreset.defaultChart.chartType);
  const [chartDifficulty, setChartDifficulty] = useState(initialSongPreset.defaultChart.difficulty);
  const [chartLevelDisplay, setChartLevelDisplay] = useState(
    initialSongPreset.defaultChart.levelDisplay
  );
  const [chartLevelValue, setChartLevelValue] = useState(initialSongPreset.defaultChart.levelValue);

  const [importGameId, setImportGameId] = useState(bundle.games[0]?.id ?? '');
  const [importJsonText, setImportJsonText] = useState('');
  const [importPreview, setImportPreview] = useState<SongImportResult | null>(null);
  const [importRunErrors, setImportRunErrors] = useState<Array<{ index: number; message: string }>>([]);

  const selectedSongGame = bundle.games.find((g) => g.id === songGameId) ?? bundle.games[0] ?? null;
  const songPreset = getGameSongPreset(selectedSongGame?.slug);
  const selectedImportGame =
    bundle.games.find((g) => g.id === importGameId) ?? bundle.games[0] ?? null;
  const importPreset = getGameSongPreset(selectedImportGame?.slug);

  const handleSongGameChange = (nextGameId: string) => {
    setSongGameId(nextGameId);
    const nextGame = bundle.games.find((g) => g.id === nextGameId);
    const nextPreset = getGameSongPreset(nextGame?.slug);
    setChartType(nextPreset.defaultChart.chartType);
    setChartDifficulty(nextPreset.defaultChart.difficulty);
    setChartLevelDisplay(nextPreset.defaultChart.levelDisplay);
    setChartLevelValue(nextPreset.defaultChart.levelValue);
  };

  const handleFillSingleSongExample = () => {
    const sample = songPreset.sampleSong;
    const primarySheet = sample.sheets[sample.sheets.length - 1] ?? sample.sheets[0];
    setSongTitle(sample.title);
    setSongArtist(sample.artist);
    setSongGenre(sample.category);
    setSongBpm(sample.bpm);
    setSongVersion(sample.version);
    setSongReleaseDate(sample.releaseDate);
    if (primarySheet) {
      setChartType(primarySheet.type.toUpperCase());
      setChartDifficulty(primarySheet.difficulty.toUpperCase());
      setChartLevelDisplay(primarySheet.level);
      setChartLevelValue(
        primarySheet.internalLevelValue !== undefined
          ? String(primarySheet.internalLevelValue)
          : ''
      );
    }
  };

  // Admin game upsert state
  const [gameSlug, setGameSlug] = useState('');
  const [gameName, setGameName] = useState('');
  const [gameShortName, setGameShortName] = useState('');
  const [gamePublisher, setGamePublisher] = useState('');

  const handleApprove = (requestId: string, forceApply = false) => {
    setFeedback(null);
    setStaleConflictReqId(null);
    startTransition(async () => {
      const res = await approveChangeRequestAction({
        requestId,
        reviewNote: reviewNotes[requestId] ?? '',
        markVerified: Boolean(verifyFlags[requestId]),
        forceApply,
      });
      if (res.ok) {
        setFeedback({ type: 'ok', text: 'Change request approved and revision logged.' });
      } else {
        if (res.code === 'CONFLICT') {
          setStaleConflictReqId(requestId);
        }
        setFeedback({ type: 'err', text: res.message });
      }
    });
  };

  const handleReject = (requestId: string) => {
    const note = (reviewNotes[requestId] ?? '').trim();
    if (note.length < 3) {
      setFeedback({ type: 'err', text: 'Enter a review note of at least 3 characters explaining the rejection first.' });
      return;
    }
    setFeedback(null);
    startTransition(async () => {
      const res = await rejectChangeRequestAction({ requestId, reviewNote: note });
      setFeedback(
        res.ok
          ? { type: 'ok', text: 'Change request rejected.' }
          : { type: 'err', text: res.message }
      );
    });
  };

  const handlePreviewImport = () => {
    setFeedback(null);
    if (!importGameId) {
      setFeedback({ type: 'err', text: 'Select a target rhythm game first.' });
      return;
    }
    try {
      const parsed = JSON.parse(importJsonText);
      const result = parseArcadeSongsJson(parsed, importGameId);
      setImportPreview(result);
    } catch {
      setImportPreview(null);
      setFeedback({ type: 'err', text: 'Invalid JSON syntax. Check commas and quotes.' });
    }
  };

  const handleRunImport = () => {
    setFeedback(null);
    setImportRunErrors([]);
    startTransition(async () => {
      const res = await bulkImportSongsAction({
        gameId: importGameId,
        rawJsonText: importJsonText,
      });
      if (res.ok) {
        setFeedback({
          type: res.data.errorCount > 0 ? 'err' : 'ok',
          text: `Imported ${res.data.importedCount} songs (${res.data.duplicateCount} duplicates deduplicated, ${res.data.errorCount} row errors).`,
        });
        setImportRunErrors(res.data.sampleErrors);
        if (res.data.errorCount === 0) {
          setImportJsonText('');
          setImportPreview(null);
        }
      } else {
        setFeedback({ type: 'err', text: res.message });
      }
    });
  };

  const handleAddSingleSong = (event: React.FormEvent) => {
    event.preventDefault();
    setFeedback(null);
    startTransition(async () => {
      const res = await upsertSongAction({
        gameId: songGameId,
        title: songTitle.trim(),
        artist: songArtist.trim(),
        genre: songGenre.trim(),
        bpmText: songBpm.trim() || null,
        versionAdded: songVersion.trim() || null,
        releaseDate: songReleaseDate.trim() || null,
        youtubeUrl: songYoutube.trim() || null,
        charts: [
          {
            chartType: chartType.trim() || songPreset.defaultChart.chartType,
            difficulty: chartDifficulty.trim() || songPreset.defaultChart.difficulty,
            levelDisplay: chartLevelDisplay.trim() || songPreset.defaultChart.levelDisplay,
            levelValue: chartLevelValue.trim() ? Number(chartLevelValue) : null,
          },
        ],
      });
      if (res.ok) {
        setSongTitle('');
        setSongArtist('');
        setSongYoutube('');
        setFeedback({ type: 'ok', text: 'Song added to catalog.' });
      } else {
        setFeedback({ type: 'err', text: res.message });
      }
    });
  };

  const handleUpsertGame = (event: React.FormEvent) => {
    event.preventDefault();
    setFeedback(null);
    startTransition(async () => {
      const res = await upsertGameAction({
        slug: gameSlug.trim().toLowerCase(),
        name: gameName.trim(),
        shortName: gameShortName.trim(),
        publisher: gamePublisher.trim(),
        isActive: true,
        sortOrder: bundle.games.length + 1,
      });
      if (res.ok) {
        setGameSlug('');
        setGameName('');
        setGameShortName('');
        setGamePublisher('');
        setFeedback({ type: 'ok', text: 'Rhythm game saved to catalog.' });
      } else {
        setFeedback({ type: 'err', text: res.message });
      }
    });
  };

  const tabMeta: Array<{ key: ModTab; label: string; count?: number; icon: typeof MapPin }> = [
    { key: 'requests', label: 'Venue Requests', count: bundle.changeRequests.length, icon: MapPin },
    { key: 'reports', label: 'Problem Reports', count: bundle.problemReports.length, icon: AlertTriangle },
    { key: 'flags', label: 'Forum Flags', count: bundle.flags.length, icon: Flag },
    { key: 'songs', label: 'Song Database', count: bundle.songs.length, icon: Music2 },
    ...(isAdmin
      ? [
          { key: 'games' as ModTab, label: 'Game Catalog', count: bundle.games.length, icon: Gamepad2 },
          { key: 'users' as ModTab, label: 'Users & Roles', count: bundle.users.length, icon: Users },
        ]
      : []),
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

      <div role="tablist" aria-label="Moderation sections" className="flex flex-wrap gap-1.5 border-b border-line pb-3">
        {tabMeta.map((tab) => {
          const Icon = tab.icon;
          return (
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
              <Icon className="h-4 w-4" aria-hidden="true" />
              <span>{tab.label}</span>
              {tab.count !== undefined ? (
                <span
                  className={cn(
                    'rounded-full px-1.5 font-mono text-xs tabular-nums',
                    activeTab === tab.key
                      ? 'bg-ink-inverse/20 text-ink-inverse'
                      : 'bg-subtle text-ink-secondary'
                  )}
                >
                  {tab.count}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>

      {/* TAB 1: VENUE CHANGE REQUESTS */}
      {activeTab === 'requests' ? (
        bundle.changeRequests.length === 0 ? (
          <Card className="p-8 text-center text-sm text-ink-secondary">
            Queue clear — no pending venue submissions or edits.
          </Card>
        ) : (
          <div className="space-y-4">
            {bundle.changeRequests.map((req) => {
              const payload = (req.payload ?? {}) as Record<string, unknown>;
              const proposedPhotos = Array.isArray(payload.photos)
                ? payload.photos
                    .map((raw) => {
                      if (!raw || typeof raw !== 'object') return null;
                      const item = raw as Record<string, unknown>;
                      const url =
                        typeof item.media_url === 'string'
                          ? item.media_url
                          : typeof item.mediaUrl === 'string'
                            ? item.mediaUrl
                            : '';
                      if (!isSafeMediaHttpsUrl(url)) return null;
                      const type =
                        typeof item.photo_type === 'string'
                          ? item.photo_type
                          : typeof item.photoType === 'string'
                            ? item.photoType
                            : 'cabinet';
                      const caption = typeof item.caption === 'string' ? item.caption : null;
                      return { url, type, caption };
                    })
                    .filter((item): item is { url: string; type: string; caption: string | null } => item !== null)
                : [];
              const diffs =
                req.request_type === 'update_venue' && req.venue
                  ? computeVenueFieldDiffs(req.venue as unknown as Record<string, unknown>, payload)
                  : [];

              return (
                <Card key={req.id} className="p-5 space-y-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant="cobalt">{req.request_type.replace('_', ' ')}</Badge>
                        <span className="font-display text-base font-bold text-ink">
                          {req.venue ? req.venue.name : String(payload.name ?? 'New Arcade')}
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-ink-muted">
                        Submitted by {formatAuthorAttribution(req.submitter_username)} &middot;{' '}
                        {formatRelativeTime(req.created_at)}
                      </p>
                      <p className="mt-1.5 text-sm text-ink-secondary">
                        <strong>Reason:</strong> {req.reason}
                      </p>
                    </div>
                    {req.venue ? (
                      <Link
                        href={`/venues/${req.venue.slug}`}
                        className="text-xs font-semibold text-cobalt hover:underline"
                      >
                        Inspect Venue
                      </Link>
                    ) : null}
                  </div>

                  {diffs.length > 0 ? (
                    <div className="overflow-x-auto rounded-lg border border-line">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-subtle text-ink-secondary">
                          <tr>
                            <th className="px-3 py-2">Field</th>
                            <th className="px-3 py-2">Before</th>
                            <th className="px-3 py-2">Proposed</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-line font-mono">
                          {diffs.map((d) => (
                            <tr key={d.field}>
                              <td className="px-3 py-2 font-semibold text-ink">{d.field}</td>
                              <td className="px-3 py-2 text-broken">{String(d.before ?? '—')}</td>
                              <td className="px-3 py-2 text-working">{String(d.after ?? '—')}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <pre className="max-h-56 overflow-auto rounded-lg border border-line bg-ground p-3 font-mono text-xs text-ink-secondary">
                      {JSON.stringify(payload, null, 2)}
                    </pre>
                  )}

                  {proposedPhotos.length > 0 ? (
                    <div className="space-y-2">
                      <p className="text-xs font-semibold uppercase tracking-wide text-ink-secondary">
                        Proposed Venue Photos ({proposedPhotos.length})
                      </p>
                      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                        {proposedPhotos.map((photo, idx) => (
                          <a
                            key={`${photo.url}-${idx}`}
                            href={photo.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="group overflow-hidden rounded-lg border border-line bg-ground"
                          >
                            <div className="aspect-[16/10] bg-subtle overflow-hidden">
                              {/* eslint-disable-next-line @next/next/no-img-element */}
                              <img
                                src={photo.url}
                                alt={photo.caption || `Proposed venue photo ${idx + 1}`}
                                loading="lazy"
                                referrerPolicy="no-referrer"
                                className="h-full w-full object-cover transition-transform group-hover:scale-105"
                              />
                            </div>
                            <div className="px-2 py-1.5 space-y-0.5">
                              <span className="inline-block text-[10px] font-semibold uppercase tracking-wide text-ink-muted">
                                {photo.type}
                              </span>
                              {photo.caption ? (
                                <p className="truncate text-xs text-ink-secondary">{photo.caption}</p>
                              ) : null}
                            </div>
                          </a>
                        ))}
                      </div>
                    </div>
                  ) : null}

                  <div className="flex flex-wrap items-center gap-3 pt-1">
                    <Input
                      aria-label="Moderator review note"
                      value={reviewNotes[req.id] ?? ''}
                      onChange={(e) =>
                        setReviewNotes((prev) => ({ ...prev, [req.id]: e.target.value }))
                      }
                      placeholder="Review note (required for rejection)"
                      className="max-w-md"
                    />
                    <label className="inline-flex items-center gap-2 text-xs font-medium text-ink">
                      <input
                        type="checkbox"
                        checked={Boolean(verifyFlags[req.id])}
                        onChange={(e) =>
                          setVerifyFlags((prev) => ({ ...prev, [req.id]: e.target.checked }))
                        }
                      />
                      Mark venue verified
                    </label>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      size="sm"
                      disabled={isPending}
                      onClick={() => handleApprove(req.id, false)}
                    >
                      <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                      Approve
                    </Button>
                    {staleConflictReqId === req.id ? (
                      <Button
                        size="sm"
                        variant="cobalt"
                        disabled={isPending}
                        onClick={() => handleApprove(req.id, true)}
                      >
                        Force Apply Over Newer Revision
                      </Button>
                    ) : null}
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={isPending}
                      onClick={() => handleReject(req.id)}
                    >
                      <XCircle className="h-4 w-4 text-broken" aria-hidden="true" />
                      Reject
                    </Button>
                  </div>
                </Card>
              );
            })}
          </div>
        )
      ) : null}

      {/* TAB 2: PROBLEM REPORTS */}
      {activeTab === 'reports' ? (
        bundle.problemReports.length === 0 ? (
          <Card className="p-8 text-center text-sm text-ink-secondary">
            No open problem reports.
          </Card>
        ) : (
          <div className="space-y-4">
            {bundle.problemReports.map((rep) => (
              <Card key={rep.id} className="p-5 space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-display font-bold text-ink">{rep.title}</span>
                      <Badge variant={rep.severity === 'high' ? 'broken' : 'minor'}>
                        {rep.severity}
                      </Badge>
                      <Badge variant="neutral">{rep.category.replace('_', ' ')}</Badge>
                      {rep.cabinet_label ? (
                        <Badge variant="cobalt">{rep.cabinet_label}</Badge>
                      ) : null}
                    </div>
                    <p className="mt-1 text-xs text-ink-muted">
                      {rep.venue_slug && rep.venue_name ? (
                        <Link
                          href={`/venues/${rep.venue_slug}`}
                          className="font-medium text-cobalt hover:underline"
                        >
                          {rep.venue_name}
                        </Link>
                      ) : (
                        'Unknown venue'
                      )}{' '}
                      &middot; Reported by {formatAuthorAttribution(rep.reporter_username)} &middot;{' '}
                      {formatRelativeTime(rep.created_at)}
                    </p>
                  </div>
                </div>
                <p className="text-sm text-ink-secondary">{rep.description}</p>
                {rep.media_url && isSafeMediaHttpsUrl(rep.media_url) ? (
                  rep.media_type === 'video' ? (
                    <video
                      controls
                      preload="metadata"
                      src={rep.media_url}
                      className="max-h-72 w-full rounded-lg border border-line bg-subtle"
                    />
                  ) : (
                    <a
                      href={rep.media_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-block max-w-full overflow-hidden rounded-lg border border-line bg-subtle"
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={rep.media_url}
                        alt={rep.title}
                        loading="lazy"
                        referrerPolicy="no-referrer"
                        className="max-h-72 w-auto object-contain"
                      />
                    </a>
                  )
                ) : null}
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {rep.cabinet_id ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={isPending}
                      onClick={() =>
                        startTransition(async () => {
                          const res = await updateProblemReportModAction({
                            reportId: rep.id,
                            status: 'acknowledged',
                            cabinetId: rep.cabinet_id,
                            cabinetCondition: (rep.severity === 'high'
                              ? 'out_of_order'
                              : 'minor_issue') as CabinetCondition,
                            cabinetConditionNote: rep.title,
                          });
                          setFeedback(
                            res.ok
                              ? { type: 'ok', text: 'Report acknowledged and cabinet condition updated.' }
                              : { type: 'err', text: res.message }
                          );
                        })
                      }
                    >
                      Acknowledge &amp; Flag Cabinet
                    </Button>
                  ) : null}
                  <Button
                    size="sm"
                    disabled={isPending}
                    onClick={() =>
                      startTransition(async () => {
                        const res = await updateProblemReportModAction({
                          reportId: rep.id,
                          status: 'resolved',
                          resolutionNote: 'Resolved by moderator.',
                          cabinetId: rep.cabinet_id,
                          autoRestoreCabinetIfClear: Boolean(rep.cabinet_id),
                        });
                        setFeedback(
                          res.ok
                            ? { type: 'ok', text: 'Report resolved.' }
                            : { type: 'err', text: res.message }
                        );
                      })
                    }
                  >
                    Mark Resolved
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={isPending}
                    onClick={() =>
                      startTransition(async () => {
                        const res = await updateProblemReportModAction({
                          reportId: rep.id,
                          status: 'dismissed',
                          resolutionNote: 'Dismissed by moderator.',
                        });
                        setFeedback(
                          res.ok
                            ? { type: 'ok', text: 'Report dismissed.' }
                            : { type: 'err', text: res.message }
                        );
                      })
                    }
                  >
                    Dismiss
                  </Button>
                </div>
              </Card>
            ))}
          </div>
        )
      ) : null}

      {/* TAB 3: FORUM FLAGS */}
      {activeTab === 'flags' ? (
        bundle.flags.length === 0 ? (
          <Card className="p-8 text-center text-sm text-ink-secondary">
            No open content flags.
          </Card>
        ) : (
          <div className="space-y-3">
            {bundle.flags.map((flag) => (
              <Card key={flag.id} className="p-5 flex flex-wrap items-center justify-between gap-4">
                <div>
                  <div className="flex items-center gap-2">
                    <Badge variant="broken">{flag.target_type}</Badge>
                    <span className="font-mono text-xs text-ink-muted">{flag.target_id}</span>
                  </div>
                  <p className="mt-1.5 text-sm text-ink">{flag.reason}</p>
                  <p className="mt-1 text-xs text-ink-muted">
                    Flagged by {formatAuthorAttribution(flag.reporter_username)} &middot;{' '}
                    {formatRelativeTime(flag.created_at)}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    size="sm"
                    variant="danger"
                    disabled={isPending}
                    onClick={() =>
                      startTransition(async () => {
                        const res = await resolveContentFlagAction({
                          flagId: flag.id,
                          status: 'resolved',
                          hideTarget: true,
                        });
                        setFeedback(
                          res.ok
                            ? { type: 'ok', text: 'Content hidden and flag resolved.' }
                            : { type: 'err', text: res.message }
                        );
                      })
                    }
                  >
                    Hide Target &amp; Resolve
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={isPending}
                    onClick={() =>
                      startTransition(async () => {
                        const res = await resolveContentFlagAction({
                          flagId: flag.id,
                          status: 'dismissed',
                          hideTarget: false,
                        });
                        setFeedback(
                          res.ok
                            ? { type: 'ok', text: 'Flag dismissed.' }
                            : { type: 'err', text: res.message }
                        );
                      })
                    }
                  >
                    Dismiss
                  </Button>
                </div>
              </Card>
            ))}
          </div>
        )
      ) : null}

      {/* TAB 4: SONG DATABASE & BULK JSON IMPORT */}
      {activeTab === 'songs' ? (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <Card className="p-6 space-y-4 lg:col-span-7">
            <div className="flex items-center gap-2">
              <Upload className="h-4 w-4 text-cobalt" aria-hidden="true" />
              <h2 className="text-lg font-bold text-ink">Bulk JSON Import (arcade-songs compatible)</h2>
            </div>
            <p className="text-xs text-ink-secondary">
              Paste JSON matching <code className="font-mono">arcade-songs.zetaraku.dev</code>{' '}
              (<code className="font-mono">{'{ "songs": [{ "songId", "title", "artist", "category", "releaseDate", "sheets": [...] }] }'}</code>)
              or RHYVIA native format. Run Dry-Run Preview before importing.
            </p>
            <div>
              <FieldLabel htmlFor="imp-game">Target Rhythm Game</FieldLabel>
              <Select
                id="imp-game"
                value={importGameId}
                onChange={(e) => {
                  setImportGameId(e.target.value);
                  setImportPreview(null);
                  setImportRunErrors([]);
                }}
              >
                {bundle.games.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </Select>
              <p className="mt-1.5 text-[11px] text-ink-muted font-mono">
                Types: {importPreset.chartTypes.join(', ')} &middot; Difficulties:{' '}
                {importPreset.difficulties.join(' / ')} &middot; Scale: {importPreset.levelScale}
              </p>
            </div>
            <div>
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <FieldLabel htmlFor="imp-json" className="mb-0">
                  Songs JSON Payload
                </FieldLabel>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setImportJsonText(formatSampleImportJson(importPreset, true));
                    setImportPreview(null);
                    setImportRunErrors([]);
                  }}
                >
                  Load {selectedImportGame?.short_name ?? 'Game'} Example
                </Button>
              </div>
              <Textarea
                id="imp-json"
                value={importJsonText}
                onChange={(e) => setImportJsonText(e.target.value)}
                className="min-h-48 font-mono text-xs"
                placeholder={formatSampleImportJson(importPreset, false)}
              />
            </div>

            {importPreview ? (
              <div className="rounded-lg border border-line bg-ground p-3.5 text-xs space-y-1.5">
                <p className="font-semibold text-ink">
                  Dry-Run Result: {importPreview.valid.length} valid songs &middot;{' '}
                  {importPreview.duplicateCount} duplicates merged &middot;{' '}
                  {importPreview.errors.length} row errors
                </p>
                {importPreview.errors.slice(0, 5).map((err, i) => (
                  <p key={i} className="text-broken font-mono">
                    Row #{err.index}: {err.message}
                  </p>
                ))}
              </div>
            ) : null}

            {importRunErrors.length > 0 ? (
              <div role="alert" className="rounded-lg border border-broken/30 bg-broken-bg p-3.5 text-xs space-y-1">
                <p className="font-semibold text-broken">Import errors (showing up to 15):</p>
                {importRunErrors.map((err, i) => (
                  <p key={i} className="text-broken font-mono">
                    Row #{err.index}: {err.message}
                  </p>
                ))}
              </div>
            ) : null}

            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" onClick={handlePreviewImport} disabled={!importJsonText.trim()}>
                Dry-Run Preview
              </Button>
              <Button
                onClick={handleRunImport}
                disabled={isPending || !importJsonText.trim() || !importGameId}
              >
                {isPending ? 'Importing...' : 'Import Valid Songs'}
              </Button>
            </div>
          </Card>

          <Card className="p-6 space-y-4 lg:col-span-5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-lg font-bold text-ink">Add Single Song</h2>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={handleFillSingleSongExample}
              >
                Fill {selectedSongGame?.short_name ?? 'Game'} Example
              </Button>
            </div>
            <form onSubmit={handleAddSingleSong} className="space-y-3">
              <div>
                <FieldLabel htmlFor="s-game">Game</FieldLabel>
                <Select
                  id="s-game"
                  value={songGameId}
                  onChange={(e) => handleSongGameChange(e.target.value)}
                >
                  {bundle.games.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </Select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <FieldLabel htmlFor="s-title">Title</FieldLabel>
                  <Input
                    id="s-title"
                    value={songTitle}
                    onChange={(e) => setSongTitle(e.target.value)}
                    placeholder={songPreset.sampleSong.title}
                    required
                  />
                </div>
                <div>
                  <FieldLabel htmlFor="s-artist">Artist</FieldLabel>
                  <Input
                    id="s-artist"
                    value={songArtist}
                    onChange={(e) => setSongArtist(e.target.value)}
                    placeholder={songPreset.sampleSong.artist}
                    required
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <FieldLabel htmlFor="s-genre">Genre</FieldLabel>
                  <Input
                    id="s-genre"
                    value={songGenre}
                    onChange={(e) => setSongGenre(e.target.value)}
                    placeholder={songPreset.genrePlaceholder}
                    required
                  />
                </div>
                <div>
                  <FieldLabel htmlFor="s-date">Date Added</FieldLabel>
                  <Input
                    id="s-date"
                    type="date"
                    value={songReleaseDate}
                    onChange={(e) => setSongReleaseDate(e.target.value)}
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <FieldLabel htmlFor="s-ver">Version</FieldLabel>
                  <Input
                    id="s-ver"
                    value={songVersion}
                    onChange={(e) => setSongVersion(e.target.value)}
                    placeholder={songPreset.versionPlaceholder}
                  />
                </div>
                <div>
                  <FieldLabel htmlFor="s-bpm">BPM</FieldLabel>
                  <Input
                    id="s-bpm"
                    value={songBpm}
                    onChange={(e) => setSongBpm(e.target.value)}
                    placeholder={songPreset.sampleSong.bpm}
                  />
                </div>
              </div>
              <div>
                <div className="grid grid-cols-4 gap-2">
                  <div>
                    <FieldLabel htmlFor="c-type">Type</FieldLabel>
                    <Input
                      id="c-type"
                      list="song-chart-types"
                      value={chartType}
                      placeholder={songPreset.defaultChart.chartType}
                      onChange={(e) => setChartType(e.target.value)}
                    />
                    <datalist id="song-chart-types">
                      {songPreset.chartTypes.map((t) => (
                        <option key={t} value={t} />
                      ))}
                    </datalist>
                  </div>
                  <div>
                    <FieldLabel htmlFor="c-diff">Difficulty</FieldLabel>
                    <Input
                      id="c-diff"
                      list="song-chart-difficulties"
                      value={chartDifficulty}
                      placeholder={songPreset.defaultChart.difficulty}
                      onChange={(e) => setChartDifficulty(e.target.value)}
                    />
                    <datalist id="song-chart-difficulties">
                      {songPreset.difficulties.map((d) => (
                        <option key={d} value={d} />
                      ))}
                    </datalist>
                  </div>
                  <div>
                    <FieldLabel htmlFor="c-lvl">Level</FieldLabel>
                    <Input
                      id="c-lvl"
                      value={chartLevelDisplay}
                      placeholder={songPreset.defaultChart.levelDisplay}
                      onChange={(e) => setChartLevelDisplay(e.target.value)}
                    />
                  </div>
                  <div>
                    <FieldLabel htmlFor="c-val">
                      {songPreset.usesConstant ? 'Const' : 'Num'}
                    </FieldLabel>
                    <Input
                      id="c-val"
                      type="number"
                      step={songPreset.usesConstant ? '0.1' : '1'}
                      value={chartLevelValue}
                      placeholder={songPreset.defaultChart.levelValue}
                      onChange={(e) => setChartLevelValue(e.target.value)}
                    />
                  </div>
                </div>
                <p className="mt-1.5 text-[11px] text-ink-muted font-mono">
                  Scale: {songPreset.levelScale} &middot; Types: {songPreset.chartTypes.join(', ')}
                </p>
              </div>
              <div>
                <FieldLabel htmlFor="s-yt">Curated YouTube URL (optional)</FieldLabel>
                <Input
                  id="s-yt"
                  type="url"
                  value={songYoutube}
                  onChange={(e) => setSongYoutube(e.target.value)}
                  placeholder="https://www.youtube.com/watch?v=..."
                />
              </div>
              <Button type="submit" disabled={isPending || !songGameId} className="w-full">
                Add Song
              </Button>
            </form>
          </Card>
        </div>
      ) : null}

      {/* TAB 5: GAME CATALOG (ADMIN) */}
      {activeTab === 'games' && isAdmin ? (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <Card className="p-6 lg:col-span-5">
            <h2 className="text-lg font-bold text-ink mb-4">Add / Update Rhythm Game</h2>
            <form onSubmit={handleUpsertGame} className="space-y-3">
              <div>
                <FieldLabel htmlFor="g-slug">Slug</FieldLabel>
                <Input
                  id="g-slug"
                  value={gameSlug}
                  onChange={(e) => setGameSlug(e.target.value)}
                  placeholder="nostalgia"
                  required
                />
              </div>
              <div>
                <FieldLabel htmlFor="g-name">Full Name</FieldLabel>
                <Input
                  id="g-name"
                  value={gameName}
                  onChange={(e) => setGameName(e.target.value)}
                  placeholder="NOSTALGIA"
                  required
                />
              </div>
              <div>
                <FieldLabel htmlFor="g-short">Short Name</FieldLabel>
                <Input
                  id="g-short"
                  value={gameShortName}
                  onChange={(e) => setGameShortName(e.target.value)}
                  placeholder="Nostalgia"
                  required
                />
              </div>
              <div>
                <FieldLabel htmlFor="g-pub">Publisher</FieldLabel>
                <Input
                  id="g-pub"
                  value={gamePublisher}
                  onChange={(e) => setGamePublisher(e.target.value)}
                  placeholder="KONAMI"
                  required
                />
              </div>
              <Button type="submit" disabled={isPending} className="w-full">
                Save Game
              </Button>
            </form>
          </Card>

          <Card className="p-6 lg:col-span-7">
            <h2 className="text-lg font-bold text-ink mb-4">Active Rhythm Games</h2>
            <ul className="divide-y divide-line text-sm">
              {bundle.games.map((g) => (
                <li key={g.id} className="flex items-center justify-between py-2.5">
                  <div>
                    <span className="font-semibold text-ink">{g.name}</span>
                    <span className="ml-2 font-mono text-xs text-ink-muted">/{g.slug}</span>
                  </div>
                  <Badge variant="neutral">{g.publisher}</Badge>
                </li>
              ))}
            </ul>
          </Card>
        </div>
      ) : null}

      {/* TAB 6: USERS & ROLES (ADMIN) */}
      {activeTab === 'users' && isAdmin ? (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-line bg-subtle text-xs font-semibold uppercase tracking-wide text-ink-secondary">
                <tr>
                  <th className="px-4 py-3">User</th>
                  <th className="px-4 py-3">Role</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Admin Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {bundle.users.map((u) => {
                  const isSelf = u.id === currentUserId;
                  return (
                    <tr key={u.id} className="bg-surface">
                      <td className="px-4 py-3">
                        <p className="font-semibold text-ink">
                          {u.display_name || u.username}
                          {isSelf ? ' (you)' : ''}
                        </p>
                        <p className="text-xs text-ink-muted">@{u.username}</p>
                      </td>
                      <td className="px-4 py-3">
                        <Select
                          aria-label={`Role for ${u.username}`}
                          value={u.role}
                          disabled={isSelf || isPending}
                          className="h-8 max-w-36 text-xs"
                          onChange={(e) =>
                            startTransition(async () => {
                              const res = await updateUserRoleAction({
                                targetUserId: u.id,
                                role: e.target.value as UserRole,
                              });
                              setFeedback(
                                res.ok
                                  ? { type: 'ok', text: `Updated @${u.username} role.` }
                                  : { type: 'err', text: res.message }
                              );
                            })
                          }
                        >
                          <option value="user">user</option>
                          <option value="moderator">moderator</option>
                          <option value="admin">admin</option>
                        </Select>
                      </td>
                      <td className="px-4 py-3">
                        <Badge variant={u.is_banned ? 'broken' : 'working'}>
                          {u.is_banned ? 'Suspended' : 'Active'}
                        </Badge>
                      </td>
                      <td className="px-4 py-3 text-right">
                        {isSelf ? (
                          <span className="text-xs text-ink-muted">Self-protected</span>
                        ) : (
                          <div className="inline-flex flex-wrap items-center justify-end gap-2">
                            {!u.is_banned ? (
                              <label className="inline-flex items-center gap-1.5 text-xs text-ink-secondary">
                                <input
                                  type="checkbox"
                                  checked={Boolean(hideForumOnBan[u.id])}
                                  onChange={(e) =>
                                    setHideForumOnBan((prev) => ({
                                      ...prev,
                                      [u.id]: e.target.checked,
                                    }))
                                  }
                                />
                                Hide forum posts
                              </label>
                            ) : null}
                            <Button
                              size="sm"
                              variant={u.is_banned ? 'secondary' : 'danger'}
                              disabled={isPending}
                              onClick={() =>
                                startTransition(async () => {
                                  const res = await setUserBanAction({
                                    targetUserId: u.id,
                                    isBanned: !u.is_banned,
                                    hideForumContent: Boolean(hideForumOnBan[u.id]),
                                  });
                                  setFeedback(
                                    res.ok
                                      ? {
                                          type: 'ok',
                                          text: u.is_banned
                                            ? `Restored @${u.username}.`
                                            : `Suspended @${u.username}.`,
                                        }
                                      : { type: 'err', text: res.message }
                                  );
                                })
                              }
                            >
                              {u.is_banned ? 'Unban' : 'Suspend'}
                            </Button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      ) : null}
    </div>
  );
}
