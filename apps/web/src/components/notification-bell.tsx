'use client';

import { Bell, CheckCheck, Settings } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
/**
 * The bell in the header (COMM-3, PRT-16), for staff and partners: the unread count, the newest
 * notifications, mark read, and a link to the person's notification choices. Checks for new ones
 * every minute while the tab is visible.
 */
import { type PageTranslate, useT } from '@/components/i18n';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { registerServiceWorker } from '@/lib/push-client';
import { cn } from '@/lib/utils';

interface Item {
  id: string;
  title: string;
  body: string | null;
  url: string | null;
  read: boolean;
  createdAt: string;
}

const POLL_MS = 60_000;

export function timeAgo(tr: PageTranslate, iso: string, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 60) return tr('just now');
  const m = Math.round(s / 60);
  if (m < 60) return tr('{n} min ago', { n: m });
  const h = Math.round(m / 60);
  if (h < 24) return tr('{n} h ago', { n: h });
  const d = Math.round(h / 24);
  if (d < 7) return tr('{n} d ago', { n: d });
  return new Date(iso).toLocaleDateString(tr.dates, { day: 'numeric', month: 'short' });
}

export function NotificationBell({ settingsHref }: { settingsHref: string }) {
  const tr = useT();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<Item[]>([]);
  const [unread, setUnread] = useState(0);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/notifications?limit=15', { cache: 'no-store' });
      if (!res.ok) return;
      const data = (await res.json()) as { items: Item[]; unread: number };
      setItems(data.items);
      setUnread(data.unread);
      setLoaded(true);
    } catch {
      /* offline: try again next time */
    }
  }, []);

  useEffect(() => {
    load();
    // The service worker shows pushes and makes the app installable (BEY-16)
    registerServiceWorker();
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') load();
    }, POLL_MS);
    const onVisible = () => document.visibilityState === 'visible' && load();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [load]);

  useEffect(() => {
    if (open) load();
  }, [open, load]);

  async function markRead(body: { ids?: string[]; all?: true }) {
    const res = await fetch('/api/notifications/read', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }).catch(() => null);
    if (!res?.ok) return;
    setItems((list) => list.map((n) => (body.all || body.ids?.includes(n.id) ? { ...n, read: true } : n)));
    setUnread((u) => (body.all ? 0 : Math.max(0, u - (body.ids?.length ?? 0))));
  }

  function openItem(n: Item) {
    if (!n.read) markRead({ ids: [n.id] });
    setOpen(false);
    if (n.url) router.push(n.url);
  }

  const label = unread ? tr('Notifications, {unread} unread', { unread }) : tr('Notifications');
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="relative"
          aria-label={label}
          data-testid="notification-bell"
        >
          <Bell className="h-4 w-4" />
          {unread > 0 && (
            <span
              className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold leading-none text-primary-foreground"
              aria-hidden
            >
              {unread > 99 ? '99+' : unread}
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[min(22rem,calc(100vw-1.5rem))] p-0">
        <div className="flex items-center justify-between border-b px-3 py-2">
          <p className="text-sm font-semibold">{tr('Notifications')}</p>
          <div className="flex items-center gap-1">
            {unread > 0 && (
              <Button
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs"
                onClick={() => markRead({ all: true })}
              >
                <CheckCheck className="mr-1 h-3.5 w-3.5" /> {tr('Mark all read')}
              </Button>
            )}
            <Button variant="ghost" size="icon" className="h-7 w-7" asChild>
              <Link
                href={settingsHref}
                aria-label={tr('Notification settings')}
                onClick={() => setOpen(false)}
              >
                <Settings className="h-3.5 w-3.5" />
              </Link>
            </Button>
          </div>
        </div>
        <ul className="max-h-[min(24rem,70vh)] overflow-y-auto" aria-label={tr('Notifications list')}>
          {loaded && items.length === 0 && (
            <li className="px-3 py-8 text-center text-sm text-muted-foreground">
              {tr('Nothing new. You’re all caught up.')}
            </li>
          )}
          {!loaded && (
            <li className="px-3 py-8 text-center text-sm text-muted-foreground">{tr('Loading…')}</li>
          )}
          {items.map((n) => (
            <li key={n.id} className="border-b last:border-b-0">
              <button
                type="button"
                onClick={() => openItem(n)}
                className={cn(
                  'flex w-full gap-2 px-3 py-2.5 text-left hover:bg-muted/60 focus-visible:bg-muted/60 focus-visible:outline-hidden',
                  !n.read && 'bg-primary/5',
                )}
              >
                <span
                  className={cn(
                    'mt-1.5 h-2 w-2 shrink-0 rounded-full',
                    n.read ? 'bg-transparent' : 'bg-primary',
                  )}
                  aria-hidden
                />
                <span className="min-w-0 flex-1">
                  <span className={cn('block text-sm break-words', !n.read && 'font-medium')}>
                    {tr(n.title)}
                    {!n.read && <span className="sr-only"> {tr('(unread)')}</span>}
                  </span>
                  {n.body && (
                    <span className="mt-0.5 block text-xs text-muted-foreground break-words line-clamp-2">
                      {n.body}
                    </span>
                  )}
                  <span className="mt-0.5 block text-xs text-muted-foreground">
                    {timeAgo(tr, n.createdAt)}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
