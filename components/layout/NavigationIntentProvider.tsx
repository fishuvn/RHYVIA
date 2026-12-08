'use client';

import {
  Suspense,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';

export const NAV_PROGRESS_DELAY_MS = 100;
export const NAV_SAFETY_TIMEOUT_MS = 8000;
export const POPSTATE_REFRESH_STALE_TIMEOUT_MS = 2000;

export interface NavigationIntentContextValue {
  pendingPathname: string | null;
  isPending: boolean;
  showProgressBar: boolean;
  beginNavigation: (href: string) => void;
  clearNavigation: () => void;
  finishNavigation: () => void;
}

interface PendingNavigationState {
  originPathname: string;
  targetPathname: string;
  showProgressBar: boolean;
}

const IDLE_NAVIGATION_INTENT: NavigationIntentContextValue = {
  pendingPathname: null,
  isPending: false,
  showProgressBar: false,
  beginNavigation: () => {},
  clearNavigation: () => {},
  finishNavigation: () => {},
};

const NavigationIntentContext =
  createContext<NavigationIntentContextValue>(IDLE_NAVIGATION_INTENT);

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

export function normalizePathname(raw: string | null | undefined): string {
  if (!raw) return '/';
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '/') return '/';
  const withoutQueryOrHash = trimmed.split(/[?#]/, 1)[0] ?? '';
  if (!withoutQueryOrHash || withoutQueryOrHash === '/') return '/';
  const normalized = withoutQueryOrHash.replace(/\/+$/, '');
  return normalized.length > 0 ? normalized : '/';
}

function extractInternalPathname(href: string): string | null {
  const trimmed = href.trim();
  if (!trimmed || !trimmed.startsWith('/') || trimmed.startsWith('//')) {
    return null;
  }
  return normalizePathname(trimmed);
}

function SearchParamsNavigationObserver({
  onLocationChange,
}: {
  onLocationChange: () => void;
}) {
  const searchParams = useSearchParams();
  const searchKey = searchParams?.toString() ?? '';
  const prevSearchKeyRef = useRef<string>(searchKey);

  useIsomorphicLayoutEffect(() => {
    if (prevSearchKeyRef.current !== searchKey) {
      prevSearchKeyRef.current = searchKey;
      onLocationChange();
    }
  }, [searchKey, onLocationChange]);

  return null;
}

export function NavigationIntentProvider({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  const pathname = usePathname();
  const router = useRouter();
  const currentPathname = normalizePathname(pathname);

  const [pendingState, setPendingState] = useState<PendingNavigationState | null>(null);
  const currentPathnameRef = useRef<string>(currentPathname);
  const currentSearchRef = useRef<string>(
    typeof window !== 'undefined' ? window.location.search : ''
  );
  const progressVisibleRef = useRef<boolean>(false);
  const progressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const safetyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const popStateRefreshTargetRef = useRef<string | null>(null);
  const popStateRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  if (pendingState !== null && pendingState.originPathname !== currentPathname) {
    setPendingState(null);
  }

  const clearPopStateRefreshTimer = useCallback(() => {
    if (popStateRefreshTimerRef.current !== null) {
      clearTimeout(popStateRefreshTimerRef.current);
      popStateRefreshTimerRef.current = null;
    }
  }, []);

  const clearTimers = useCallback(() => {
    progressVisibleRef.current = false;
    if (progressTimerRef.current !== null) {
      clearTimeout(progressTimerRef.current);
      progressTimerRef.current = null;
    }
    if (safetyTimerRef.current !== null) {
      clearTimeout(safetyTimerRef.current);
      safetyTimerRef.current = null;
    }
  }, []);

  const clearNavigation = useCallback(() => {
    clearTimers();
    setPendingState(null);
  }, [clearTimers]);

  useIsomorphicLayoutEffect(() => {
    currentPathnameRef.current = currentPathname;
    if (typeof window !== 'undefined') {
      currentSearchRef.current = window.location.search;
    }
    clearTimers();
  }, [currentPathname, clearTimers]);

  useEffect(() => {
    if (
      popStateRefreshTargetRef.current !== null &&
      popStateRefreshTargetRef.current === currentPathname
    ) {
      popStateRefreshTargetRef.current = null;
      clearPopStateRefreshTimer();
      // Next.js App Router SPA Back/Forward (popstate) restores client history
      // entries without bypassing the router cache even when staleTimes.dynamic=0.
      // Revalidate against the server immediately on popstate commit so revoked
      // roles, hidden moderator content, and signed-out sessions cannot persist.
      router.refresh();
    }
  }, [currentPathname, clearPopStateRefreshTimer, router]);

  useEffect(() => {
    return () => {
      clearTimers();
      clearPopStateRefreshTimer();
      popStateRefreshTargetRef.current = null;
    };
  }, [clearTimers, clearPopStateRefreshTimer]);

  useEffect(() => {
    const handlePopState = () => {
      clearNavigation();
      clearPopStateRefreshTimer();
      const destinationPath = normalizePathname(window.location.pathname);

      if (destinationPath === currentPathnameRef.current) {
        const destinationSearch = window.location.search;
        if (destinationSearch === currentSearchRef.current) {
          // Pure hash-only popstate (e.g., #main-content skip link) does not change route/query data.
          popStateRefreshTargetRef.current = null;
          return;
        }
        currentSearchRef.current = destinationSearch;
        // Same-pathname query Back/Forward (e.g., /mod?tab=songs -> /mod).
        // Refresh on the next tick after Next.js applies the history entry.
        popStateRefreshTargetRef.current = null;
        popStateRefreshTimerRef.current = setTimeout(() => {
          popStateRefreshTimerRef.current = null;
          router.refresh();
        }, 0);
        return;
      }

      popStateRefreshTargetRef.current = destinationPath;
      popStateRefreshTimerRef.current = setTimeout(() => {
        popStateRefreshTimerRef.current = null;
        popStateRefreshTargetRef.current = null;
      }, POPSTATE_REFRESH_STALE_TIMEOUT_MS);
    };

    const handlePageShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      clearNavigation();
      clearPopStateRefreshTimer();
      popStateRefreshTargetRef.current = null;
      router.refresh();
    };

    window.addEventListener('popstate', handlePopState);
    window.addEventListener('pageshow', handlePageShow);

    return () => {
      window.removeEventListener('popstate', handlePopState);
      window.removeEventListener('pageshow', handlePageShow);
    };
  }, [clearNavigation, clearPopStateRefreshTimer, router]);

  const beginNavigation = useCallback(
    (href: string) => {
      const targetPathname = extractInternalPathname(href);
      if (!targetPathname) return;

      if (targetPathname === currentPathname) {
        clearNavigation();
        return;
      }

      if (safetyTimerRef.current !== null) {
        clearTimeout(safetyTimerRef.current);
        safetyTimerRef.current = null;
      }

      setPendingState((prev) => ({
        originPathname: currentPathname,
        targetPathname,
        showProgressBar:
          prev !== null && prev.originPathname === currentPathname ? prev.showProgressBar : false,
      }));

      if (!progressVisibleRef.current && progressTimerRef.current === null) {
        progressTimerRef.current = setTimeout(() => {
          progressTimerRef.current = null;
          progressVisibleRef.current = true;
          setPendingState((prev) =>
            prev !== null && prev.originPathname === currentPathnameRef.current
              ? { ...prev, showProgressBar: true }
              : prev
          );
        }, NAV_PROGRESS_DELAY_MS);
      }

      safetyTimerRef.current = setTimeout(() => {
        clearNavigation();
      }, NAV_SAFETY_TIMEOUT_MS);
    },
    [currentPathname, clearNavigation]
  );

  const activePending =
    pendingState !== null && pendingState.originPathname === currentPathname ? pendingState : null;

  const value = useMemo<NavigationIntentContextValue>(
    () => ({
      pendingPathname: activePending?.targetPathname ?? null,
      isPending: activePending !== null,
      showProgressBar: activePending?.showProgressBar ?? false,
      beginNavigation,
      clearNavigation,
      finishNavigation: clearNavigation,
    }),
    [activePending, beginNavigation, clearNavigation]
  );

  const handleSearchParamsChange = useCallback(() => {
    if (typeof window !== 'undefined') {
      currentSearchRef.current = window.location.search;
    }
    clearNavigation();
  }, [clearNavigation]);

  return (
    <NavigationIntentContext.Provider value={value}>
      <Suspense fallback={null}>
        <SearchParamsNavigationObserver onLocationChange={handleSearchParamsChange} />
      </Suspense>
      {children}
    </NavigationIntentContext.Provider>
  );
}

export function useNavigationIntent(): NavigationIntentContextValue {
  return useContext(NavigationIntentContext);
}
