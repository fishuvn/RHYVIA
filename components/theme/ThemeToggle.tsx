'use client';

import { Monitor, Moon, Sun } from 'lucide-react';
import { useTheme } from '@/components/theme/ThemeProvider';
import type { ThemePreference } from '@/lib/theme';
import { cn } from '@/lib/utils';

const CYCLE_ORDER: ThemePreference[] = ['system', 'light', 'dark'];

const META: Record<
  ThemePreference,
  { label: string; nextLabel: string; icon: typeof Sun }
> = {
  system: { label: 'System', nextLabel: 'Light', icon: Monitor },
  light: { label: 'Light', nextLabel: 'Night', icon: Sun },
  dark: { label: 'Night', nextLabel: 'System', icon: Moon },
};

export function ThemeToggle({ className }: { className?: string }) {
  const { preference, setPreference } = useTheme();
  const current = META[preference];
  const Icon = current.icon;

  const handleCycle = () => {
    const idx = CYCLE_ORDER.indexOf(preference);
    const next = CYCLE_ORDER[(idx + 1) % CYCLE_ORDER.length];
    setPreference(next);
  };

  return (
    <button
      type="button"
      onClick={handleCycle}
      aria-label={`Theme: ${current.label}. Switch to ${current.nextLabel}`}
      title={`Theme: ${current.label} (tap for ${current.nextLabel})`}
      className={cn(
        'inline-flex h-9 w-9 items-center justify-center rounded-lg border border-line bg-surface text-ink-secondary transition-[transform,background-color,border-color,color] duration-150 ease-[var(--ease-out-quart)] hover:border-line-strong hover:bg-subtle hover:text-ink active:scale-[0.96] cursor-pointer',
        className
      )}
    >
      <Icon className="h-4 w-4" aria-hidden="true" />
    </button>
  );
}
