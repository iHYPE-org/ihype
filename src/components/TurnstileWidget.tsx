'use client';

import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef } from 'react';

declare global {
  interface Window {
    turnstile?: {
      render: (container: HTMLElement, params: Record<string, unknown>) => string;
      reset: (widgetId: string) => void;
      remove: (widgetId: string) => void;
    };
  }
}

export type TurnstileWidgetHandle = {
  /** Fetches a fresh token — call after a failed submit, since Turnstile tokens are single-use. */
  reset: () => void;
};

export const TurnstileWidget = forwardRef<TurnstileWidgetHandle, {
  onToken: (token: string) => void;
  onExpire?: () => void;
}>(function TurnstileWidget({ onToken, onExpire }, ref) {
  const containerRef = useRef<HTMLDivElement>(null);
  const generationRef = useRef(0);
  const widgetIdRef = useRef<string | null>(null);
  const onTokenRef = useRef(onToken);
  const onExpireRef = useRef(onExpire);
  const siteKey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;

  useImperativeHandle(ref, () => ({
    reset: () => {
      if (widgetIdRef.current && window.turnstile) {
        window.turnstile.reset(widgetIdRef.current);
      }
    },
  }), []);

  useEffect(() => { onTokenRef.current = onToken; }, [onToken]);
  useEffect(() => { onExpireRef.current = onExpire; }, [onExpire]);

  const renderWidget = useCallback(() => {
    if (!containerRef.current || !window.turnstile || !siteKey || widgetIdRef.current) return;
    const generation = ++generationRef.current;
    widgetIdRef.current = window.turnstile.render(containerRef.current, {
      sitekey: siteKey,
      callback: (token: string) => {
        if (generationRef.current === generation) onTokenRef.current(token);
      },
      'expired-callback': () => {
        if (generationRef.current === generation) onExpireRef.current?.();
      },
    });
  }, [siteKey]);

  useEffect(() => {
    if (!siteKey) return;

    if (window.turnstile) {
      renderWidget();
      return;
    }

    const existing = document.getElementById('cf-turnstile-script');
    if (!existing) {
      const script = document.createElement('script');
      script.id = 'cf-turnstile-script';
      script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      script.async = true;
      script.defer = true;
      script.onload = renderWidget;
      document.head.appendChild(script);
    } else {
      const interval = setInterval(() => {
        if (window.turnstile) {
          clearInterval(interval);
          renderWidget();
        }
      }, 100);
      return () => clearInterval(interval);
    }
  }, [siteKey, renderWidget]);

  useEffect(() => {
    return () => {
      generationRef.current++;
      if (widgetIdRef.current && window.turnstile) {
        window.turnstile.remove(widgetIdRef.current);
        widgetIdRef.current = null;
      }
    };
  }, []);

  if (!siteKey) return null;

  return <div ref={containerRef} style={{ margin: '8px 0' }} />;
});
