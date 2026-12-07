'use client';

import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { usePathname } from 'next/navigation';

export type RouteTransitionMode = 'forward' | 'backward' | 'up' | 'neutral' | 'reduced';

export const POPSTATE_STALE_TIMEOUT_MS = 5000;

export const ROUTE_ANIMATION_NAMES = new Set([
  'rhyvia-route-in-forward',
  'rhyvia-route-in-backward',
  'rhyvia-route-in-up',
  'rhyvia-route-in-neutral',
  'rhyvia-backdrop-in',
]);

const PRIMARY_NAV_INDEX: Readonly<Record<string, number>> = {
  '/': 0,
  '/map': 1,
  '/songs': 2,
  '/forum': 3,
  '/venues/new': 4,
  '/mod': 5,
  '/profile': 6,
};

const ROUTE_TRANSITION_CLASSES = [
  'rhyvia-route-enter-forward',
  'rhyvia-route-enter-backward',
  'rhyvia-route-enter-up',
  'rhyvia-route-enter-neutral',
  'rhyvia-route-enter-reduced',
] as const;

const TRANSITION_FALLBACK_TIMEOUT_MS = 260;

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

export function normalizePathname(raw: string | null | undefined): string {
  if (!raw) return '/';
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '/') return '/';
  const normalized = trimmed.replace(/\/+$/, '');
  return normalized.length > 0 ? normalized : '/';
}

export function resolveRouteTransitionMode(
  prevPathname: string,
  nextPathname: string,
  options: { isPopState: boolean; reducedMotion: boolean }
): RouteTransitionMode | null {
  const prev = normalizePathname(prevPathname);
  const next = normalizePathname(nextPathname);

  if (prev === next) return null;
  if (options.reducedMotion) return 'reduced';
  if (options.isPopState) return 'neutral';

  const prevIdx = PRIMARY_NAV_INDEX[prev];
  const nextIdx = PRIMARY_NAV_INDEX[next];

  if (prevIdx !== undefined && nextIdx !== undefined) {
    return nextIdx > prevIdx ? 'forward' : 'backward';
  }

  return 'up';
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function RouteTransition({ children }: Readonly<{ children: React.ReactNode }>) {
  const pathname = usePathname();
  const normalizedPathname = normalizePathname(pathname);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const previousPathnameRef = useRef<string>(normalizedPathname);
  const pendingPopStateTargetRef = useRef<string | null>(null);
  const pendingPopStateTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fallbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearActiveTransition = useCallback(() => {
    if (fallbackTimerRef.current !== null) {
      clearTimeout(fallbackTimerRef.current);
      fallbackTimerRef.current = null;
    }
    const el = containerRef.current;
    if (!el) return;
    el.classList.remove(...ROUTE_TRANSITION_CLASSES);
    el.setAttribute('data-route-transition', 'idle');
  }, []);

  useEffect(() => {
    const handlePopState = () => {
      if (pendingPopStateTimerRef.current !== null) {
        clearTimeout(pendingPopStateTimerRef.current);
        pendingPopStateTimerRef.current = null;
      }

      const nextPath = normalizePathname(window.location.pathname);
      if (nextPath === previousPathnameRef.current) {
        pendingPopStateTargetRef.current = null;
        return;
      }

      pendingPopStateTargetRef.current = nextPath;
      pendingPopStateTimerRef.current = setTimeout(() => {
        if (pendingPopStateTargetRef.current === nextPath) {
          pendingPopStateTargetRef.current = null;
        }
        pendingPopStateTimerRef.current = null;
      }, POPSTATE_STALE_TIMEOUT_MS);
    };

    window.addEventListener('popstate', handlePopState);
    return () => {
      window.removeEventListener('popstate', handlePopState);
      if (pendingPopStateTimerRef.current !== null) {
        clearTimeout(pendingPopStateTimerRef.current);
        pendingPopStateTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    return () => {
      if (fallbackTimerRef.current !== null) {
        clearTimeout(fallbackTimerRef.current);
        fallbackTimerRef.current = null;
      }
    };
  }, []);

  useIsomorphicLayoutEffect(() => {
    const prev = previousPathnameRef.current;
    if (normalizedPathname === prev) {
      return;
    }

    const isPopState = pendingPopStateTargetRef.current === normalizedPathname;
    pendingPopStateTargetRef.current = null;
    if (pendingPopStateTimerRef.current !== null) {
      clearTimeout(pendingPopStateTimerRef.current);
      pendingPopStateTimerRef.current = null;
    }

    previousPathnameRef.current = normalizedPathname;

    const mode = resolveRouteTransitionMode(prev, normalizedPathname, {
      isPopState,
      reducedMotion: prefersReducedMotion(),
    });

    const el = containerRef.current;
    if (!el || !mode) return;

    if (fallbackTimerRef.current !== null) {
      clearTimeout(fallbackTimerRef.current);
      fallbackTimerRef.current = null;
    }

    el.classList.remove(...ROUTE_TRANSITION_CLASSES);
    // Restart animation deterministically across rapid consecutive navigations.
    void el.offsetWidth;
    el.classList.add(`rhyvia-route-enter-${mode}`);
    el.setAttribute('data-route-transition', mode);

    fallbackTimerRef.current = setTimeout(() => {
      clearActiveTransition();
    }, TRANSITION_FALLBACK_TIMEOUT_MS);
  }, [normalizedPathname, clearActiveTransition]);

  const handleAnimationEnd = (event: React.AnimationEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    if (!ROUTE_ANIMATION_NAMES.has(event.animationName)) return;
    clearActiveTransition();
  };

  return (
    <div
      ref={containerRef}
      data-route-transition="idle"
      onAnimationEnd={handleAnimationEnd}
    >
      {children}
    </div>
  );
}
