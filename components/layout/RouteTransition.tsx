'use client';

import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { usePathname } from 'next/navigation';
import { normalizePathname, useNavigationIntent } from '@/components/layout/NavigationIntentProvider';

export { normalizePathname };

export type RouteTransitionMode = 'forward' | 'backward' | 'up' | 'neutral' | 'reduced';

export const POPSTATE_STALE_TIMEOUT_MS = 5000;
export const TRANSITION_FALLBACK_TIMEOUT_MS = 450;

export const ROUTE_ANIMATION_NAMES = new Set([
  'rhyvia-route-in-forward-a',
  'rhyvia-route-in-forward-b',
  'rhyvia-route-in-backward-a',
  'rhyvia-route-in-backward-b',
  'rhyvia-route-in-up-a',
  'rhyvia-route-in-up-b',
  'rhyvia-route-in-neutral-a',
  'rhyvia-route-in-neutral-b',
  'rhyvia-route-in-reduced-a',
  'rhyvia-route-in-reduced-b',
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
  'rhyvia-route-enter-forward-a',
  'rhyvia-route-enter-forward-b',
  'rhyvia-route-enter-backward-a',
  'rhyvia-route-enter-backward-b',
  'rhyvia-route-enter-up-a',
  'rhyvia-route-enter-up-b',
  'rhyvia-route-enter-neutral-a',
  'rhyvia-route-enter-neutral-b',
  'rhyvia-route-enter-reduced-a',
  'rhyvia-route-enter-reduced-b',
] as const;

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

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
  const isMapRoute = normalizedPathname === '/map';
  const { isPending } = useNavigationIntent();

  const containerRef = useRef<HTMLDivElement | null>(null);
  const previousPathnameRef = useRef<string>(normalizedPathname);
  const pendingPopStateTargetRef = useRef<string | null>(null);
  const pendingPopStateTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fallbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cycleRef = useRef<'a' | 'b'>('b');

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

    // Avoid parent transform/opacity compositing on the MapLibre WebGL route.
    if (normalizedPathname === '/map') {
      clearActiveTransition();
      return;
    }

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

    const nextCycle: 'a' | 'b' = cycleRef.current === 'a' ? 'b' : 'a';
    cycleRef.current = nextCycle;

    el.classList.remove(...ROUTE_TRANSITION_CLASSES);
    el.classList.add(`rhyvia-route-enter-${mode}-${nextCycle}`);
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
      className="rhyvia-route-shell"
      data-route-transition="idle"
      data-map-route={isMapRoute ? 'true' : undefined}
      data-nav-pending={isPending && !isMapRoute ? 'true' : undefined}
      onAnimationEnd={handleAnimationEnd}
    >
      {children}
    </div>
  );
}
