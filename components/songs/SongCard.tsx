'use client';

import { useId, useState } from 'react';
import {
  Calendar,
  ChevronDown,
  ChevronUp,
  Disc3,
  ExternalLink,
  Gauge,
  Layers,
  Play,
  Tag,
} from 'lucide-react';
import { Badge, difficultyToBadgeVariant } from '@/components/ui/Badge';
import {
  buildYoutubeGameplaySearchUrl,
  sanitizeCuratedYoutubeUrl,
} from '@/lib/songs/youtube';
import { formatCalendarDate } from '@/lib/utils';
import type { SearchSongRow } from '@/lib/types/database';

export interface SongCardProps {
  song: SearchSongRow;
  showGameBadge?: boolean;
  defaultExpanded?: boolean;
}

function getSafeJacketUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!/^https:\/\/[^\s/@]+(?:\/[^\s]*)?$/i.test(trimmed)) {
    return null;
  }
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'https:' || url.username || url.password) {
      return null;
    }
    return trimmed;
  } catch {
    return null;
  }
}

export function SongCard({
  song,
  showGameBadge = false,
  defaultExpanded = true,
}: SongCardProps) {
  const [chartsExpanded, setChartsExpanded] = useState(defaultExpanded);
  const [imageFailed, setImageFailed] = useState(false);
  const chartsPanelId = useId();

  const safeJacketUrl = !imageFailed ? getSafeJacketUrl(song.jacket_url) : null;
  const formattedReleaseDate = song.release_date
    ? formatCalendarDate(song.release_date)
    : 'Date unknown';
  const songCuratedYoutube = sanitizeCuratedYoutubeUrl(song.youtube_url);
  const songFallbackSearchUrl = buildYoutubeGameplaySearchUrl({
    gameName: song.game_name,
    title: song.title,
  });

  return (
    <article className="rounded-xl border border-line bg-surface text-ink transition-colors hover:border-line-strong">
      <div className="flex flex-col gap-4 p-4 sm:flex-row sm:items-start sm:justify-between sm:p-5">
        <div className="flex min-w-0 flex-1 items-start gap-3.5">
          <div className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-line bg-subtle text-ink-muted">
            {safeJacketUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={safeJacketUrl}
                alt={`${song.title} jacket art`}
                width={64}
                height={64}
                loading="lazy"
                referrerPolicy="no-referrer"
                onError={() => setImageFailed(true)}
                className="h-full w-full object-cover"
              />
            ) : (
              <Disc3 className="h-7 w-7" aria-hidden="true" />
            )}
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              {showGameBadge ? (
                <Badge variant="cobalt">{song.game_name}</Badge>
              ) : null}
              <Badge variant="neutral">{song.genre}</Badge>
              {song.version_added ? (
                <span className="inline-flex items-center gap-1 text-xs font-medium text-ink-secondary">
                  <Tag className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
                  {song.version_added}
                </span>
              ) : null}
            </div>

            <h3 className="mt-1.5 font-display text-lg font-bold leading-snug tracking-tight text-ink break-words">
              {song.title}
            </h3>
            <p className="mt-0.5 text-sm text-ink-secondary break-words">{song.artist}</p>

            <dl className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-ink-secondary">
              <div className="inline-flex items-center gap-1.5">
                <Calendar className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
                <dt className="sr-only">Date added</dt>
                <dd className="font-mono tabular-nums">
                  {song.release_date ? `Added ${formattedReleaseDate}` : formattedReleaseDate}
                </dd>
              </div>

              {song.bpm_text ? (
                <div className="inline-flex items-center gap-1.5">
                  <Gauge className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
                  <dt className="sr-only">BPM</dt>
                  <dd className="font-mono tabular-nums">BPM {song.bpm_text}</dd>
                </div>
              ) : null}

              <div className="inline-flex items-center gap-1.5">
                <Layers className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
                <dt className="sr-only">Chart count</dt>
                <dd className="font-mono tabular-nums">
                  {song.charts.length} {song.charts.length === 1 ? 'chart' : 'charts'}
                </dd>
              </div>
            </dl>
          </div>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2 sm:flex-col sm:items-end">
          {song.charts.length > 0 ? (
            <button
              type="button"
              onClick={() => setChartsExpanded((prev) => !prev)}
              aria-expanded={chartsExpanded}
              aria-controls={chartsPanelId}
              aria-label={
                chartsExpanded
                  ? `Hide charts for ${song.title}`
                  : `Show charts for ${song.title}`
              }
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line-strong bg-surface px-2.5 text-xs font-medium text-ink transition-colors hover:bg-subtle cursor-pointer"
            >
              <span>{chartsExpanded ? 'Hide charts' : 'Show charts'}</span>
              {chartsExpanded ? (
                <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
              )}
            </button>
          ) : (
            <div className="inline-flex flex-wrap items-center gap-2">
              {songCuratedYoutube ? (
                <a
                  href={songCuratedYoutube}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={`Watch video for ${song.title}`}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-vermilion/30 bg-vermilion-soft px-2.5 text-xs font-medium text-vermilion-ink transition-colors hover:bg-vermilion hover:text-white"
                >
                  <Play className="h-3.5 w-3.5" aria-hidden="true" />
                  Watch video
                </a>
              ) : null}
              <a
                href={songFallbackSearchUrl}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={`Search YouTube gameplay for ${song.title}`}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-cobalt/30 bg-cobalt-soft px-2.5 text-xs font-medium text-cobalt transition-colors hover:bg-cobalt hover:text-white"
              >
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                YouTube gameplay
              </a>
            </div>
          )}
        </div>
      </div>

      {song.charts.length > 0 && chartsExpanded ? (
        <div id={chartsPanelId} className="border-t border-line bg-ground/45">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[540px] border-collapse text-left text-xs">
              <caption className="sr-only">
                Charts and gameplay video links for {song.title}
              </caption>
              <thead>
                <tr className="border-b border-line bg-subtle/70 text-[11px] font-semibold uppercase tracking-wider text-ink-secondary">
                  <th scope="col" className="px-4 py-2">
                    Type
                  </th>
                  <th scope="col" className="px-3 py-2">
                    Difficulty
                  </th>
                  <th scope="col" className="px-3 py-2">
                    Level
                  </th>
                  <th scope="col" className="px-3 py-2">
                    Note Designer
                  </th>
                  <th scope="col" className="px-4 py-2 text-right">
                    Gameplay Video
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {song.charts.map((chart) => {
                  const chartCuratedUrl =
                    sanitizeCuratedYoutubeUrl(chart.youtube_url) ?? songCuratedYoutube;
                  const youtubeSearchUrl = buildYoutubeGameplaySearchUrl({
                    gameName: song.game_name,
                    title: song.title,
                    difficulty: chart.difficulty,
                    chartType: chart.chart_type,
                  });

                  return (
                    <tr
                      key={chart.id || `${chart.chart_type}-${chart.difficulty}`}
                      className="bg-surface/80 transition-colors hover:bg-subtle/40"
                    >
                      <td className="px-4 py-2.5">
                        <span className="inline-flex rounded border border-line bg-subtle px-1.5 py-0.5 font-mono text-[11px] font-medium uppercase text-ink-secondary">
                          {chart.chart_type}
                        </span>
                      </td>
                      <td className="px-3 py-2.5">
                        <Badge variant={difficultyToBadgeVariant(chart.difficulty)}>
                          {chart.difficulty}
                        </Badge>
                      </td>
                      <td className="px-3 py-2.5">
                        <span className="font-mono text-sm font-semibold tabular-nums text-ink">
                          {chart.level_display}
                        </span>
                        {chart.level_value !== null ? (
                          <span className="ml-1.5 font-mono text-xs tabular-nums text-ink-muted">
                            ({chart.level_value.toFixed(1)})
                          </span>
                        ) : null}
                      </td>
                      <td className="px-3 py-2.5 text-ink-secondary">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                          <span>{chart.note_designer || '—'}</span>
                          {chart.total_notes !== null ? (
                            <span className="font-mono text-[11px] tabular-nums text-ink-muted">
                              {chart.total_notes.toLocaleString('en-US')} notes
                            </span>
                          ) : null}
                        </div>
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        <div className="inline-flex flex-wrap items-center justify-end gap-2">
                          {chartCuratedUrl ? (
                            <a
                              href={chartCuratedUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              aria-label={`Watch video for ${song.title} ${chart.difficulty} ${chart.chart_type}`}
                              className="inline-flex h-7 items-center gap-1 rounded-md border border-vermilion/30 bg-vermilion-soft px-2 text-xs font-medium text-vermilion-ink transition-colors hover:bg-vermilion hover:text-white"
                            >
                              <Play className="h-3 w-3" aria-hidden="true" />
                              Watch video
                            </a>
                          ) : null}
                          <a
                            href={youtubeSearchUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            aria-label={`Search YouTube gameplay for ${song.title} ${chart.difficulty} ${chart.chart_type}`}
                            className="inline-flex h-7 items-center gap-1 rounded-md border border-cobalt/30 bg-cobalt-soft px-2 text-xs font-medium text-cobalt transition-colors hover:bg-cobalt hover:text-white"
                          >
                            <ExternalLink className="h-3 w-3" aria-hidden="true" />
                            YouTube gameplay
                          </a>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
    </article>
  );
}
