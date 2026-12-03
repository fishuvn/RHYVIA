'use client';

import Script from 'next/script';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { TurnstileAction } from '@/lib/security/turnstile';

type TurnstileWidgetId = string;

interface TurnstileApi {
  render: (
    container: HTMLElement,
    options: {
      sitekey: string;
      action: string;
      theme?: 'auto' | 'light' | 'dark';
      callback: (token: string) => void;
      'expired-callback'?: () => void;
      'error-callback'?: () => void;
    }
  ) => TurnstileWidgetId;
  reset: (widgetId: TurnstileWidgetId) => void;
  remove?: (widgetId: TurnstileWidgetId) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

export interface TurnstileWidgetProps {
  action: TurnstileAction;
  siteKey?: string;
  fieldName?: string;
  resetNonce?: number;
  onTokenChange?: (token: string) => void;
}

/**
 * Reusable Cloudflare Turnstile widget using explicit rendering.
 * Never trusts client-side completion as authorization — always pairs with
 * server-side `verifyTurnstileToken()` on the receiving action/endpoint.
 */
export function TurnstileWidget({
  action,
  siteKey,
  fieldName = 'cf-turnstile-response',
  resetNonce = 0,
  onTokenChange,
}: TurnstileWidgetProps) {
  const resolvedSiteKey = (siteKey ?? process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? '').trim();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const widgetIdRef = useRef<TurnstileWidgetId | null>(null);
  const [tokenState, setTokenState] = useState<{ nonce: number; value: string }>({
    nonce: resetNonce,
    value: '',
  });
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const token = tokenState.nonce === resetNonce ? tokenState.value : '';

  const updateToken = useCallback(
    (nextToken: string) => {
      setTokenState({ nonce: resetNonce, value: nextToken });
      onTokenChange?.(nextToken);
    },
    [onTokenChange, resetNonce]
  );

  const renderWidget = useCallback(() => {
    if (!resolvedSiteKey || !containerRef.current || !window.turnstile) return;
    if (widgetIdRef.current !== null) return;

    widgetIdRef.current = window.turnstile.render(containerRef.current, {
      sitekey: resolvedSiteKey,
      action,
      theme: 'auto',
      callback: (nextToken: string) => {
        setStatusMessage(null);
        updateToken(nextToken);
      },
      'expired-callback': () => {
        setStatusMessage('Security check expired. Please complete it again.');
        updateToken('');
      },
      'error-callback': () => {
        setStatusMessage('Security check could not load. Please retry.');
        updateToken('');
      },
    });
  }, [action, resolvedSiteKey, updateToken]);

  useEffect(() => {
    renderWidget();
    return () => {
      if (widgetIdRef.current !== null && window.turnstile?.remove) {
        window.turnstile.remove(widgetIdRef.current);
      }
      widgetIdRef.current = null;
    };
  }, [renderWidget]);

  useEffect(() => {
    if (resetNonce === 0) return;
    if (widgetIdRef.current !== null && window.turnstile) {
      window.turnstile.reset(widgetIdRef.current);
    }
    onTokenChange?.('');
  }, [resetNonce, onTokenChange]);

  if (!resolvedSiteKey) {
    return null;
  }

  return (
    <div className="space-y-1.5">
      <Script
        src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit"
        strategy="afterInteractive"
        onReady={renderWidget}
      />
      <input type="hidden" name={fieldName} value={token} />
      <div ref={containerRef} data-testid={`turnstile-widget-${action}`} />
      {statusMessage ? (
        <p role="status" className="text-xs text-ink-muted">
          {statusMessage}
        </p>
      ) : null}
    </div>
  );
}
