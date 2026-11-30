import type { HTMLAttributes } from 'react';
import { cn } from '@/lib/utils';

export type BadgeVariant =
  | 'neutral'
  | 'working'
  | 'minor'
  | 'broken'
  | 'verified'
  | 'cobalt'
  | 'vermilion'
  | 'diff_basic'
  | 'diff_advanced'
  | 'diff_expert'
  | 'diff_master'
  | 'diff_remaster';

const BADGE_CLASSES: Record<BadgeVariant, string> = {
  neutral: 'bg-subtle text-ink-secondary border-line',
  working: 'bg-working-bg text-working border-working/25',
  minor: 'bg-minor-bg text-minor border-minor/25',
  broken: 'bg-broken-bg text-broken border-broken/25',
  verified: 'bg-working-bg text-working border-working/30',
  cobalt: 'bg-cobalt-soft text-cobalt border-cobalt/25',
  vermilion: 'bg-vermilion-soft text-vermilion-ink border-vermilion/25',
  diff_basic: 'bg-diff-basic-bg text-diff-basic-ink border-diff-basic-ink/25',
  diff_advanced: 'bg-diff-advanced-bg text-diff-advanced-ink border-diff-advanced-ink/25',
  diff_expert: 'bg-diff-expert-bg text-diff-expert-ink border-diff-expert-ink/25',
  diff_master: 'bg-diff-master-bg text-diff-master-ink border-diff-master-ink/25',
  diff_remaster: 'bg-diff-remaster-bg text-diff-remaster-ink border-diff-remaster-ink/25',
};

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  variant?: BadgeVariant;
}

export function Badge({ className, variant = 'neutral', ...props }: BadgeProps) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-medium leading-4 whitespace-nowrap',
        BADGE_CLASSES[variant],
        className
      )}
      {...props}
    />
  );
}

export function difficultyToBadgeVariant(difficulty: string): BadgeVariant {
  const norm = difficulty.trim().toUpperCase();
  if (norm.includes('RE:MASTER') || norm.includes('REMASTER') || norm.includes('ULTIMA') || norm.includes('LUNATIC') || norm.includes('CHALLENGE')) {
    return 'diff_remaster';
  }
  if (norm.includes('MASTER') || norm.includes('MXM') || norm.includes('ANOTHER') || norm.includes('ONI') || norm.includes('EXTREME')) {
    return 'diff_master';
  }
  if (norm.includes('EXPERT') || norm.includes('EXH') || norm.includes('HYPER') || norm.includes('HARD') || norm.includes('RED')) {
    return 'diff_expert';
  }
  if (norm.includes('ADVANCED') || norm.includes('ADV') || norm.includes('NORMAL') || norm.includes('MEDIUM') || norm.includes('DIFFICULT')) {
    return 'diff_advanced';
  }
  if (norm.includes('BASIC') || norm.includes('BEGINNER') || norm.includes('NOV') || norm.includes('EASY')) {
    return 'diff_basic';
  }
  return 'neutral';
}
