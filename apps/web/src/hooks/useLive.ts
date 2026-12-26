'use client';

/**
 * Keeps a dashboard up to date (SPEC BEY-2). While the page is in front it listens for "something
 * changed" and calls `refresh`; when the connection is lost it refreshes every minute until it is
 * back. A page in the background does neither, and catches up when it is shown again.
 */
import { useEffect, useRef, useState } from 'react';

export type LiveState = 'connecting' | 'live' | 'polling';

const FALLBACK_MS = 60_000;
/** Between two refreshes, at least this long and five times what the last one took */
const PAUSE_MS = 2_000;

export function useLive(url: string, refresh: () => Promise<unknown>): LiveState {
  const [state, setState] = useState<LiveState>('connecting');
  const latest = useRef(refresh);
  latest.current = refresh;

  useEffect(() => {
    let source: EventSource | null = null;
    let fallback: ReturnType<typeof setInterval> | undefined;
    let later: ReturnType<typeof setTimeout> | undefined;
    let running = false;
    let again = false;
    let notBefore = 0;
    let wasReady = false;

    const run = async () => {
      if (running) {
        again = true;
        return;
      }
      const wait = notBefore - Date.now();
      if (wait > 0) {
        later ??= setTimeout(() => {
          later = undefined;
          run();
        }, wait);
        return;
      }
      running = true;
      const t0 = Date.now();
      await latest.current().catch(() => {});
      running = false;
      notBefore = Date.now() + Math.max(PAUSE_MS, 5 * (Date.now() - t0));
      if (again) {
        again = false;
        run();
      }
    };
    const poll = () => {
      setState('polling');
      fallback ??= setInterval(() => {
        run();
        // Refused, not just interrupted: the browser does not try again on its own
        if (source?.readyState === EventSource.CLOSED) open();
      }, FALLBACK_MS);
    };
    const open = () => {
      source?.close();
      source = new EventSource(url);
      source.addEventListener('ready', () => {
        clearInterval(fallback);
        fallback = undefined;
        setState('live');
        // Back after a break: something may have changed meanwhile
        if (wasReady) run();
        wasReady = true;
      });
      source.addEventListener('change', run);
      source.onerror = poll;
    };
    const close = () => {
      source?.close();
      source = null;
      clearInterval(fallback);
      fallback = undefined;
      clearTimeout(later);
      later = undefined;
    };
    const shown = () => (document.hidden ? close() : open());
    if (!document.hidden) open();
    document.addEventListener('visibilitychange', shown);
    return () => {
      document.removeEventListener('visibilitychange', shown);
      close();
    };
  }, [url]);
  return state;
}
