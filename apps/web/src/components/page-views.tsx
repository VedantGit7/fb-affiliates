'use client';

/**
 * Reports each page to our own server when website analytics is on (API-5). The server decides
 * whether the page counts and what may be sent on; nothing is stored in the browser.
 */
import { countsAsPage } from '@fb/shared/analytics-tags';
import { usePathname } from 'next/navigation';
import { useEffect, useRef } from 'react';

export function PageViews() {
  const path = usePathname();
  const last = useRef<string | null>(null);
  useEffect(() => {
    if (last.current === path) return;
    const first = last.current === null;
    last.current = path;
    if (!countsAsPage(path)) return;
    fetch('/api/page-view', {
      method: 'POST',
      keepalive: true,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        path,
        // Campaign values count on the page the visitor arrived at
        query: first ? window.location.search.slice(0, 2000) : undefined,
        referrer: first ? document.referrer.slice(0, 2000) : undefined,
        title: document.title.slice(0, 300),
      }),
    }).catch(() => {});
  }, [path]);
  return null;
}
