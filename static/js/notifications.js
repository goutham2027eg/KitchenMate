/**
 * Kitchen Mate — Browser Popup Notifications Only
 * Works on BOTH Android Chrome (via ServiceWorkerRegistration.showNotification)
 * and Desktop browsers (via SW or native Notification constructor fallback).
 * Zero server email, Gmail, SMTP, Web Push, VAPID, or notification database required.
 */
(function () {
  const ENABLED_KEY = 'km_browser_popup_enabled';
  const SEEN_PREFIX = 'km_bpopup_seen_';
  const POLL_INTERVAL_MS = 5 * 60 * 1000;
  const ICON_URL = '/static/img/icon-192.png';
  let pollTimer = null;
  let swRegPromise = null;
  let lastPopupInfo = '';

  function isSupported() {
    return typeof window !== 'undefined' && typeof window.Notification === 'function';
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

  function ensureServiceWorker() {
    if (swRegPromise) return swRegPromise;
    if (!('serviceWorker' in navigator)) {
      swRegPromise = Promise.resolve(null);
      return swRegPromise;
    }
    swRegPromise = navigator.serviceWorker
      .register('/sw.js', { scope: '/' })
      .then((reg) => {
        if (reg.active) return reg;
        return Promise.race([
          navigator.serviceWorker.ready.catch(() => reg),
          new Promise((resolve) => setTimeout(() => resolve(reg), 2500)),
        ]);
      })
      .catch((err) => {
        console.warn('[BrowserPopup] SW register skipped:', err?.message || err);
        return null;
      });
    return swRegPromise;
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

  function setStatusHint(text) {
    lastPopupInfo = text || '';
    const el = document.getElementById('kmBrowserPopupHint');
    if (el) {
      el.textContent = lastPopupInfo;
      el.classList.toggle('hidden', !lastPopupInfo);
    }
  }

  async function showPopup(title, options = {}) {
    const safeTitle = String(title || 'Kitchen Mate');
    const body = String(options.body || '');
    const url = typeof options.url === 'string' && options.url.startsWith('/') ? options.url : '/kitchen';
    const force = Boolean(options.force);
    const tag = String(options.tag || (force ? `km-popup-${Date.now()}` : options.dedupeKey || 'km-expiry'));

    if (!isSupported()) {
      setStatusHint('This browser does not support native popup notifications.');
      if (options.fallbackToast !== false) {
        window.showToast?.(body ? `${safeTitle}: ${body}` : safeTitle, options.toastType || 'warning');
      }
      return { ok: false, reason: 'unsupported' };
    }

    if (Notification.permission !== 'granted') {
      setStatusHint(`Permission is "${Notification.permission}". Tap Enable Popups and allow notifications.`);
      if (options.fallbackToast !== false) {
        window.showToast?.('Allow browser notifications first.', 'warning');
      }
      return { ok: false, reason: Notification.permission };
    }

    if (options.dedupeKey && !force && wasSeenToday(options.dedupeKey)) {
      return { ok: false, reason: 'deduped' };
    }

    const notifOptions = {
      body,
      icon: ICON_URL,
      badge: ICON_URL,
      tag,
      data: { url },
    };

    // 1. Prefer ServiceWorkerRegistration.showNotification (mandatory on Android Chrome!)
    try {
      const reg = await ensureServiceWorker();
      if (reg && typeof reg.showNotification === 'function') {
        await reg.showNotification(safeTitle, notifOptions);
        if (options.dedupeKey && !force) markSeenToday(options.dedupeKey);
        return { ok: true, via: 'service_worker' };
      }
    } catch (swErr) {
      console.warn('[BrowserPopup] SW showNotification failed, trying window.Notification:', swErr?.message || swErr);
    }

    // 2. Fallback to window.Notification constructor (desktop browsers)
    try {
      const popup = new Notification(safeTitle, {
        body,
        icon: ICON_URL,
        tag,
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
      if (options.dedupeKey && !force) markSeenToday(options.dedupeKey);
      return { ok: true, via: 'window' };
    } catch (winErr) {
      const msg = `${winErr?.name || 'Error'}: ${winErr?.message || winErr}`;
      console.error('[BrowserPopup] Failed to show notification:', msg);
      setStatusHint(`Popup failed (${msg}). Try reloading the page or check browser notification settings.`);
      if (options.fallbackToast !== false) {
        window.showToast?.(`Browser popup blocked: ${msg}`, 'error');
      }
      return { ok: false, reason: msg };
    }
  }

  async function notifyFromAlert(alert, force = false) {
    if (!alert || !isEnabled()) return { ok: false, reason: 'disabled' };
    const itemName = alert.item_name || 'Kitchen Item';
    const status = alert.status || '';
    const daysLeft = typeof alert.days_left === 'number' ? alert.days_left : null;
    let title = `Expiring Soon: ${itemName}`;
    if (status === 'expired' || (daysLeft !== null && daysLeft < 0)) {
      title = `Expired: ${itemName}`;
    } else if (status === 'today' || daysLeft === 0) {
      title = `Expires Today: ${itemName}`;
    }
    const dedupeKey = `${alert.item_id || itemName}_${status || daysLeft}`;
    return showPopup(title, {
      body: alert.message || `${itemName} needs attention.`,
      url: alert.action_url || '/use-first',
      dedupeKey,
      force,
      tag: force ? `km-exp-${Date.now()}` : `km-exp-${dedupeKey}`,
      fallbackToast: false,
      toastType: alert.type || 'warning',
    });
  }

  async function checkExpiryAlerts(force = false) {
    if (!isEnabled()) return { ok: false, count: 0 };
    try {
      const res = await fetch('/api/expiry/alerts');
      if (!res.ok) return { ok: false, count: 0 };
      const data = await res.json();
      const alerts = Array.isArray(data) ? data : data.alerts || [];
      if (alerts.length === 0) {
        if (force) {
          setStatusHint('No expired or expiring items right now.');
          window.showToast?.('No expiring items found right now.', 'info');
        }
        return { ok: true, count: 0 };
      }

      if (alerts.length === 1) {
        const out = await notifyFromAlert(alerts[0], force);
        if (force && out.ok) {
          setStatusHint(`Expiry popup sent via ${out.via === 'service_worker' ? 'Browser Service Worker' : 'Browser Notification'}.`);
        }
        return { ok: out.ok, count: out.ok ? 1 : 0 };
      }

      // Group multiple expiring items into a single crisp popup so mobile/desktop never drops them
      const summaryLines = alerts.slice(0, 3).map((a) => {
        if (a.status === 'expired' || a.days_left < 0) return `${a.item_name} (expired)`;
        if (a.status === 'today' || a.days_left === 0) return `${a.item_name} (today)`;
        return `${a.item_name} (${a.days_left}d)`;
      });
      const extra = alerts.length > 3 ? ` +${alerts.length - 3} more` : '';
      const dedupeKey = `summary_${alerts.map((a) => `${a.item_id}_${a.status}`).sort().join('|')}`;
      const out = await showPopup(`${alerts.length} Pantry Expiry Alerts`, {
        body: summaryLines.join(', ') + extra,
        url: '/use-first',
        dedupeKey,
        force,
        tag: force ? `km-summary-${Date.now()}` : 'km-expiry-summary',
        fallbackToast: force,
        toastType: 'warning',
      });
      if (force) {
        if (out.ok) {
          setStatusHint(`Expiry popup sent (${alerts.length} items) via ${out.via === 'service_worker' ? 'Service Worker' : 'Window Notification'}.`);
          window.showToast?.(`Expiry popup sent (${alerts.length} items).`, 'success');
        }
      }
      return { ok: out.ok, count: out.ok ? alerts.length : 0 };
    } catch (err) {
      if (force) {
        setStatusHint(`Could not check expiry alerts: ${err?.message || err}`);
      }
      return { ok: false, count: 0 };
    }
  }

  async function requestPermission() {
    if (!isSupported()) {
      window.showToast?.('This browser does not support popup notifications.', 'warning');
      renderSettingsCard();
      return 'unsupported';
    }
    try {
      void ensureServiceWorker();
      const result = await Notification.requestPermission();
      if (result === 'granted') {
        localStorage.setItem(ENABLED_KEY, 'true');
        const out = await showPopup('Browser Popups Enabled', {
          body: 'Kitchen Mate will show popup alerts when pantry items expire.',
          url: '/kitchen',
          force: true,
          tag: `km-enabled-${Date.now()}`,
          fallbackToast: true,
        });
        if (out.ok) {
          setStatusHint(`Enabled via ${out.via === 'service_worker' ? 'Service Worker (mobile + desktop)' : 'Browser Notification'}. If you do not see a banner, check OS Do Not Disturb / browser notification settings.`);
        }
        window.showToast?.('Browser popup alerts enabled.', 'success');
      } else if (result === 'denied') {
        localStorage.setItem(ENABLED_KEY, 'false');
        setStatusHint('Permission blocked. Open browser Site Settings -> Notifications -> Allow.');
        window.showToast?.('Browser popup permission blocked. Allow it in site settings.', 'warning');
      }
      renderSettingsCard();
      return result;
    } catch (err) {
      setStatusHint(`Permission request failed: ${err?.message || err}`);
      renderSettingsCard();
      return Notification.permission;
    }
  }

  function disable() {
    try {
      localStorage.setItem(ENABLED_KEY, 'false');
    } catch {}
    setStatusHint('');
    window.showToast?.('Browser popup alerts paused.', 'info');
    renderSettingsCard();
  }

  async function sendTest() {
    if (!isSupported()) {
      setStatusHint('Browser popups are not supported on this device/browser.');
      window.showToast?.('Browser popups are not supported on this device/browser.', 'warning');
      return false;
    }
    if (Notification.permission !== 'granted') {
      await requestPermission();
      return false;
    }
    const out = await showPopup('Kitchen Mate Test Popup', {
      body: 'Browser popup alerts are working properly on this device.',
      url: '/settings',
      force: true,
      tag: `km-test-${Date.now()}`,
      fallbackToast: true,
      toastType: 'success',
    });
    if (out.ok) {
      const viaLabel = out.via === 'service_worker' ? 'Service Worker' : 'Browser Notification';
      setStatusHint(`Test popup sent via ${viaLabel} at ${new Date().toLocaleTimeString()}. If no banner appeared, check Windows/Android notification settings or Do Not Disturb.`);
      window.showToast?.(`Test popup sent (${viaLabel}).`, 'success');
    }
    return out.ok;
  }

  function renderSettingsCard() {
    const statusEl = document.getElementById('kmBrowserPopupStatus');
    const hintEl = document.getElementById('kmBrowserPopupHint');
    const enableBtn = document.getElementById('kmBrowserPopupEnableBtn');
    const disableBtn = document.getElementById('kmBrowserPopupDisableBtn');
    const testBtn = document.getElementById('kmBrowserPopupTestBtn');
    const checkBtn = document.getElementById('kmBrowserPopupCheckBtn');
    if (!statusEl) return;

    const perm = getPermission();
    const enabled = isEnabled();

    if (perm === 'unsupported') {
      statusEl.textContent = 'Your browser does not support native popup notifications.';
      enableBtn?.classList.add('hidden');
      disableBtn?.classList.add('hidden');
      testBtn?.classList.add('hidden');
      checkBtn?.classList.add('hidden');
    } else if (perm === 'denied') {
      statusEl.textContent = 'Blocked in browser settings. Enable Notifications for this site in your browser address bar.';
      enableBtn?.classList.add('hidden');
      disableBtn?.classList.add('hidden');
      testBtn?.classList.add('hidden');
      checkBtn?.classList.add('hidden');
    } else if (enabled) {
      statusEl.textContent = 'Enabled — expiry alerts will show as browser popups while Kitchen Mate is open.';
      enableBtn?.classList.add('hidden');
      disableBtn?.classList.remove('hidden');
      testBtn?.classList.remove('hidden');
      checkBtn?.classList.remove('hidden');
    } else {
      statusEl.textContent = 'Off — tap Enable Popups to receive browser popup alerts for expiring items.';
      enableBtn?.classList.remove('hidden');
      disableBtn?.classList.add('hidden');
      testBtn?.classList.add('hidden');
      checkBtn?.classList.add('hidden');
    }

    if (hintEl && lastPopupInfo) {
      hintEl.textContent = lastPopupInfo;
      hintEl.classList.remove('hidden');
    }
  }

  function start() {
    if (pollTimer) clearInterval(pollTimer);
    if (isSupported()) {
      void ensureServiceWorker();
    }
    renderSettingsCard();
    if (isEnabled()) {
      setTimeout(() => void checkExpiryAlerts(false), 1800);
    }
    pollTimer = setInterval(() => {
      if (!document.hidden && isEnabled()) {
        void checkExpiryAlerts(false);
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
