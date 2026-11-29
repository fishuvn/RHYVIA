import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import { format, formatDistanceToNow, isValid, parseISO } from 'date-fns';

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

export function formatRelativeTime(isoDate: string | null | undefined): string {
  if (!isoDate) return 'Never';
  const parsed = parseISO(isoDate);
  if (!isValid(parsed)) return isoDate;
  return formatDistanceToNow(parsed, { addSuffix: true });
}

export function formatCalendarDate(isoDate: string | null | undefined): string {
  if (!isoDate) return 'Unknown date';
  const parsed = parseISO(isoDate);
  if (!isValid(parsed)) return isoDate;
  return format(parsed, 'yyyy-MM-dd');
}

const REGION_DISPLAY =
  typeof Intl !== 'undefined' && typeof Intl.DisplayNames === 'function'
    ? new Intl.DisplayNames(['en'], { type: 'region' })
    : null;

export function countryCodeToName(code: string | null | undefined): string {
  if (!code) return 'Unknown';
  const upper = code.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(upper)) return upper;
  try {
    return REGION_DISPLAY?.of(upper) ?? upper;
  } catch {
    return upper;
  }
}
