/*
 * Funded Beyond Partners service worker (BEY-16): web push and the installed app.
 *
 * Pushes carry no data. When one arrives, this asks the app for the newest unread notification
 * (with the person's own session) and shows it, so nothing about partners or staff passes
 * through the browser's push service. A click opens the notification's page in this app.
 */
const APP_NAME = 'Funded Beyond Partners';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  event.waitUntil(
    (async () => {
      let n = null;
      try {
        const res = await fetch('/api/notifications/latest', {
          credentials: 'same-origin',
          cache: 'no-store',
        });
        if (res.ok) n = (await res.json()).notification;
      } catch {
        /* offline or signed out: show the plain notice */
      }
      await self.registration.showNotification(n ? n.title : APP_NAME, {
        body: n ? n.body || '' : 'You have a new notification.',
        icon: '/apple-icon.png',
        tag: n ? n.id : 'fb-notification',
        data: { url: n && n.url ? n.url : '/start', id: n ? n.id : null },
      });
    })(),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const url = new URL(data.url || '/start', self.location.origin);
  // Only pages of this app
  if (url.origin !== self.location.origin) return;
  event.waitUntil(
    (async () => {
      if (data.id)
        fetch('/api/notifications/read', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ ids: [data.id] }),
        }).catch(() => {});
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const w of windows) {
        if (new URL(w.url).origin === url.origin && 'focus' in w) {
          await w.focus();
          if ('navigate' in w) await w.navigate(url.href);
          return;
        }
      }
      await self.clients.openWindow(url.href);
    })(),
  );
});
