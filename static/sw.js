/* Kitchen Mate Web Push Service Worker */

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  let payload = {
    title: 'Kitchen Mate',
    body: 'You have a new kitchen notification.',
    url: '/notifications',
    tag: 'kitchen-mate-notification',
    notificationId: null,
    category: 'inventory',
    priority: 'normal',
  };

  if (event.data) {
    try {
      const parsed = event.data.json();
      if (parsed && typeof parsed === 'object') {
        payload = { ...payload, ...parsed };
      }
    } catch {
      try {
        payload.body = event.data.text() || payload.body;
      } catch {}
    }
  }

  const safeUrl =
    typeof payload.url === 'string' && payload.url.startsWith('/') ? payload.url : '/notifications';

  const options = {
    body: String(payload.body || ''),
    icon: '/favicon.ico',
    badge: '/favicon.ico',
    tag: String(payload.tag || payload.notificationId || 'km-notif'),
    renotify: payload.priority === 'critical',
    requireInteraction: payload.priority === 'critical',
    data: {
      url: safeUrl,
      notificationId: payload.notificationId || null,
    },
  };

  event.waitUntil(self.registration.showNotification(String(payload.title || 'Kitchen Mate'), options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const relUrl = typeof data.url === 'string' && data.url.startsWith('/') ? data.url : '/notifications';
  const targetUrl = new URL(relUrl, self.location.origin).href;

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      for (const client of windowClients) {
        if (client.url.startsWith(self.location.origin) && 'focus' in client) {
          client.focus();
          client.postMessage({
            type: 'KM_NOTIFICATION_CLICK',
            url: relUrl,
            notificationId: data.notificationId || null,
          });
          if ('navigate' in client) {
            return client.navigate(targetUrl).catch(() => {});
          }
          return;
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
    })
  );
});
