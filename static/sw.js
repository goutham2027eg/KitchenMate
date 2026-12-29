/* Kitchen Mate — Service Worker
 * Supports BOTH:
 *   1. Foreground Browser Popup Notifications (`ServiceWorkerRegistration.showNotification()`)
 *      required on Android Chrome (where `new Notification()` throws Illegal Constructor).
 *   2. Closed-Tab VAPID Web Push Notifications (`push` event + HMAC-signed delivery stage ACK).
 */

const DEFAULT_ICON = '/static/img/icon-192.png';
const DEFAULT_URL = '/use-first';

function sanitizeRelativeUrl(raw) {
  if (typeof raw !== 'string') return DEFAULT_URL;
  const trimmed = raw.trim();
  if (
    trimmed.startsWith('/') &&
    !trimmed.startsWith('//') &&
    !trimmed.includes('\\') &&
    !trimmed.includes('\0')
  ) {
    return trimmed;
  }
  return DEFAULT_URL;
}

function parsePushPayload(event) {
  const fallback = {
    title: 'Kitchen Mate Expiry Reminder',
    body: 'Check your kitchen items nearing expiry.',
    icon: DEFAULT_ICON,
    badge: DEFAULT_ICON,
    tag: 'km-push-default',
    requireInteraction: false,
    data: { url: DEFAULT_URL },
  };

  if (!event || !event.data) {
    return fallback;
  }

  let parsed = null;
  try {
    parsed = event.data.json();
  } catch {
    try {
      const rawText = String(event.data.text() || '').trim();
      if (rawText) {
        return {
          ...fallback,
          body: rawText.slice(0, 240),
        };
      }
    } catch {}
    return fallback;
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return fallback;
  }

  const rawData =
    parsed.data && typeof parsed.data === 'object' && !Array.isArray(parsed.data)
      ? parsed.data
      : {};

  return {
    title:
      typeof parsed.title === 'string' && parsed.title.trim()
        ? parsed.title.trim().slice(0, 120)
        : fallback.title,
    body:
      typeof parsed.body === 'string' && parsed.body.trim()
        ? parsed.body.trim().slice(0, 280)
        : fallback.body,
    icon: typeof parsed.icon === 'string' && parsed.icon.startsWith('/') ? parsed.icon : DEFAULT_ICON,
    badge:
      typeof parsed.badge === 'string' && parsed.badge.startsWith('/') ? parsed.badge : DEFAULT_ICON,
    tag:
      typeof parsed.tag === 'string' && parsed.tag.trim()
        ? parsed.tag.trim().slice(0, 80)
        : `km-push-${Date.now()}`,
    requireInteraction: Boolean(parsed.requireInteraction),
    data: {
      ...rawData,
      url: sanitizeRelativeUrl(rawData.url || parsed.url || DEFAULT_URL),
    },
  };
}

function sendStageAck(data, stage, errorMsg) {
  if (!data || !data.job_id || !data.subscription_id || !data.ack_token) {
    return Promise.resolve();
  }
  return fetch('/api/push/ack', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      job_id: data.job_id,
      subscription_id: data.subscription_id,
      ack_token: data.ack_token,
      stage,
      ...(errorMsg ? { error: String(errorMsg).slice(0, 200) } : {}),
    }),
  }).catch(() => undefined);
}

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  const payload = parsePushPayload(event);
  const notifOptions = {
    body: payload.body,
    icon: payload.icon,
    badge: payload.badge,
    tag: payload.tag,
    requireInteraction: payload.requireInteraction,
    data: payload.data,
    actions: [
      { action: 'view', title: 'Open Kitchen' },
      { action: 'dismiss', title: 'Dismiss' },
    ],
  };

  event.waitUntil(
    Promise.resolve()
      .then(() => sendStageAck(payload.data, 'browser_received'))
      .then(() => self.registration.showNotification(payload.title, notifOptions))
      .then(() => sendStageAck(payload.data, 'notification_displayed'))
      .catch((err) => {
        // Fallback without actions if browser rejects action buttons
        return self.registration
          .showNotification(payload.title, {
            body: payload.body,
            icon: payload.icon,
            badge: payload.badge,
            tag: payload.tag,
            data: payload.data,
          })
          .then(() => sendStageAck(payload.data, 'notification_displayed'))
          .catch(() => sendStageAck(payload.data, 'browser_received', err?.message || 'showNotification failed'));
      })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  if (event.action === 'dismiss') {
    return;
  }

  const relUrl = sanitizeRelativeUrl(
    event.notification.data && event.notification.data.url
      ? event.notification.data.url
      : '/kitchen'
  );
  const targetUrl = new URL(relUrl, self.location.origin).href;

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if (client.url && client.url.startsWith(self.location.origin) && 'focus' in client) {
          client.focus();
          if ('navigate' in client) {
            return client.navigate(targetUrl).catch(() => client);
          }
          return client;
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    })
  );
});
