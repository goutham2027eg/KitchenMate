/**
 * Kitchen Mate — Browser Popup Notifications Only
 * Uses the native browser Notification API (window.Notification) for expiry reminders.
 * Zero server email, Gmail, SMTP, Web Push, VAPID, or notification database required.
 */
(function () {
  const ENABLED_KEY = 'km_browser_popup_enabled';
  const SEEN_PREFIX = 'km_bpopup_seen_';
  const POLL_INTERVAL_MS = 5 * 60 * 1000;
  let pollTimer = null;

  function isSupported() {
    return typeof window !== 'undefined' && 'Notification' in window;
  }

  function getPermission() {
    if (!isSupported()) return 'unsupported';
    return Notification.permission;
  }

  function isEnabled() {
    if (!isSupported()) return false;
    const saved = localStorage.getItem(ENABLED_KEY);
    if (saved === 'false') return false;
    return Notification.permission === 'granted';
  }

  function todayKey() {
    try {
      return new Intl.DateTimeFormat('en-CA', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(new Date());
    } catch {
      return new Date().toISOString().slice(0, 10);
    }
  }

  function wasSeenToday(dedupeKey) {
    if (!dedupeKey) return false;
    try {
      return localStorage.getItem(SEEN_PREFIX + dedupeKey) === todayKey();
    } catch {
      return false;
    }
  }

  function markSeenToday(dedupeKey) {
    if (!dedupeKey) return;
    try {
      localStorage.setItem(SEEN_PREFIX + dedupeKey, todayKey());
    } catch {}
  }

  function showPopup(title, options = {}) {
    const safeTitle = String(title || 'Kitchen Mate');
    const body = String(options.body || '');
    const url = typeof options.url === 'string' && options.url.startsWith('/') ? options.url : '/kitchen';

    if (!isSupported() || Notification.permission !== 'granted') {
      if (options.fallbackToast !== false) {
        window.showToast?.(body ? `${safeTitle}: ${body}` : safeTitle, options.toastType || 'warning');
      }
      return false;
    }

    if (options.dedupeKey && !options.force && wasSeenToday(options.dedupeKey)) {
      return false;
    }

    try {
      const popup = new Notification(safeTitle, {
        body,
        icon: '/static/img/favicon.svg',
        tag: options.tag || options.dedupeKey || 'kitchen-mate-popup',
        renotify: Boolean(options.force),
      });
      popup.onclick = () => {
        try {
          window.focus();
          if (window.location.pathname !== url) {
            window.location.href = url;
          }
          popup.close();
        } catch {}
      };
      if (options.dedupeKey && !options.force) {
        markSeenToday(options.dedupeKey);
      }
      return true;
    } catch {
      if (options.fallbackToast !== false) {
        window.showToast?.(body ? `${safeTitle}: ${body}` : safeTitle, options.toastType || 'warning');
      }
      return false;
    }
  }

  function notifyFromAlert(alert) {
    if (!alert || !isEnabled()) return false;
    const itemName = alert.item_name || 'Kitchen Item';
    const status = alert.status || '';
    const daysLeft = typeof alert.days_left === 'number' ? alert.days_left : null;
    let title = 'Kitchen Mate Expiry Alert';
    if (status === 'expired' || (daysLeft !== null && daysLeft < 0)) {
      title = `Expired: ${itemName}`;
    } else if (status === 'today' || daysLeft === 0) {
      title = `Expires Today: ${itemName}`;
    } else {
      title = `Expiring Soon: ${itemName}`;
    }
    const dedupeKey = `${alert.item_id || itemName}_${status || daysLeft}`;
    return showPopup(title, {
      body: alert.message || `${itemName} needs attention.`,
      url: alert.action_url || '/use-first',
      dedupeKey,
      fallbackToast: false,
      toastType: alert.type || 'warning',
    });
  }

  async function requestPermission() {
    if (!isSupported()) {
      window.showToast?.('This browser does not support popup notifications.', 'warning');
      renderSettingsCard();
      return 'unsupported';
    }
    try {
      const result = await Notification.requestPermission();
      if (result === 'granted') {
        localStorage.setItem(ENABLED_KEY, 'true');
        showPopup('Browser Popups Enabled', {
          body: 'Kitchen Mate will pop up alerts when pantry items expire.',
          url: '/kitchen',
          force: true,
          fallbackToast: false,
        });
        window.showToast?.('Browser popup alerts enabled.', 'success');
        void checkExpiryAlerts();
      } else if (result === 'denied') {
        localStorage.setItem(ENABLED_KEY, 'false');
        window.showToast?.('Browser popup permission blocked. Allow it in site settings.', 'warning');
      }
      renderSettingsCard();
      return result;
    } catch {
      renderSettingsCard();
      return Notification.permission;
    }
  }

  function disable() {
    try {
      localStorage.setItem(ENABLED_KEY, 'false');
    } catch {}
    window.showToast?.('Browser popup alerts paused.', 'info');
    renderSettingsCard();
  }

  function sendTest() {
    if (!isSupported()) {
      window.showToast?.('Browser popups are not supported on this device/browser.', 'warning');
      return false;
    }
    if (Notification.permission !== 'granted') {
      void requestPermission();
      return false;
    }
    return showPopup('Kitchen Mate Test Popup', {
      body: 'Browser popup alerts are working properly.',
      url: '/settings',
      force: true,
      fallbackToast: true,
      toastType: 'success',
    });
  }

  async function checkExpiryAlerts() {
    if (!isEnabled()) return;
    try {
      const res = await fetch('/api/expiry/alerts');
      if (!res.ok) return;
      const data = await res.json();
      const alerts = Array.isArray(data) ? data : data.alerts || [];
      for (const alert of alerts.slice(0, 3)) {
        notifyFromAlert(alert);
      }
    } catch {}
  }

  function renderSettingsCard() {
    const statusEl = document.getElementById('kmBrowserPopupStatus');
    const enableBtn = document.getElementById('kmBrowserPopupEnableBtn');
    const disableBtn = document.getElementById('kmBrowserPopupDisableBtn');
    const testBtn = document.getElementById('kmBrowserPopupTestBtn');
    if (!statusEl) return;

    const perm = getPermission();
    const enabled = isEnabled();

    if (perm === 'unsupported') {
      statusEl.textContent = 'Your browser does not support native popup notifications.';
      enableBtn?.classList.add('hidden');
      disableBtn?.classList.add('hidden');
      testBtn?.classList.add('hidden');
    } else if (perm === 'denied') {
      statusEl.textContent = 'Blocked in browser settings. Enable Notifications for this site in your browser address bar.';
      enableBtn?.classList.add('hidden');
      disableBtn?.classList.add('hidden');
      testBtn?.classList.add('hidden');
    } else if (enabled) {
      statusEl.textContent = 'Enabled — expiry alerts will show as browser popups while Kitchen Mate is open.';
      enableBtn?.classList.add('hidden');
      disableBtn?.classList.remove('hidden');
      testBtn?.classList.remove('hidden');
    } else {
      statusEl.textContent = 'Off — tap Enable Popups to receive browser popup alerts for expiring items.';
      enableBtn?.classList.remove('hidden');
      disableBtn?.classList.add('hidden');
      testBtn?.classList.add('hidden');
    }
  }

  function start() {
    if (pollTimer) clearInterval(pollTimer);
    renderSettingsCard();
    if (isEnabled()) {
      setTimeout(() => void checkExpiryAlerts(), 1500);
    }
    pollTimer = setInterval(() => {
      if (!document.hidden && isEnabled()) {
        void checkExpiryAlerts();
      }
    }, POLL_INTERVAL_MS);
  }

  window.kmBrowserPopup = {
    isSupported,
    getPermission,
    isEnabled,
    notify: showPopup,
    notifyFromAlert,
    requestPermission,
    disable,
    test: sendTest,
    checkExpiryAlerts,
    renderSettingsCard,
  };

  document.addEventListener('km:pageloaded', renderSettingsCard);
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
})();
