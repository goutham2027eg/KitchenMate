/**
 * Kitchen Mate — Closed-Tab Web Push Settings & Subscription Client
 * Coexists cleanly with foreground Browser Popup Alerts (window.kmBrowserPopup).
 * Never requests notification permission automatically on page load.
 */
(function () {
  let cachedStatus = null;

  function esc(v) {
    return window.escapeHtml
      ? window.escapeHtml(v)
      : String(v ?? '')
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;');
  }

  function getCsrfHeaders() {
    const token =
      window.csrfToken ||
      document.querySelector('meta[name="csrf-token"]')?.getAttribute('content') ||
      '';
    return {
      'Content-Type': 'application/json',
      ...(token ? { 'X-CSRFToken': token } : {}),
    };
  }

  function urlBase64ToUint8Array(base64String) {
    const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    const rawData = atob(base64);
    const outputArray = new Uint8Array(rawData.length);
    for (let i = 0; i < rawData.length; ++i) {
      outputArray[i] = rawData.charCodeAt(i);
    }
    return outputArray;
  }

  function isPushSupported() {
    return (
      typeof window !== 'undefined' &&
      typeof window.Notification === 'function' &&
      'serviceWorker' in navigator &&
      'PushManager' in window
    );
  }

  function setHint(text) {
    const el = document.getElementById('kmWebPushHint');
    if (!el) return;
    el.textContent = text || '';
    el.classList.toggle('hidden', !text);
  }

  function formatStageBadge(stage) {
    const map = {
      job_created: 'bg-slate-500/15 text-[var(--km-text-muted)] border-[var(--border)]',
      provider_accepted: 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30',
      browser_received: 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/30',
      notification_displayed: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
      retrying: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30',
      failed: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30',
      expired_subscription: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30',
      deferred_quiet_hours: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30',
      skipped_limit: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30',
      skipped_disabled: 'bg-slate-500/10 text-[var(--km-text-muted)] border-[var(--border)]',
      cancelled: 'bg-slate-500/10 text-[var(--km-text-muted)] border-[var(--border)]',
    };
    const cls = map[stage] || map.job_created;
    const label = String(stage || '').replace(/_/g, ' ');
    return `<span class="px-1.5 py-0.5 rounded-md border text-[10px] font-bold uppercase ${cls}">${esc(label)}</span>`;
  }

  function renderStatus(status) {
    const statusEl = document.getElementById('kmWebPushStatus');
    const permBadge = document.getElementById('kmWebPushPermBadge');
    const vapidBadge = document.getElementById('kmWebPushVapidBadge');
    const enableBtn = document.getElementById('kmWebPushEnableBtn');
    const disableBtn = document.getElementById('kmWebPushDisableBtn');
    const testBtn = document.getElementById('kmWebPushTestBtn');
    const devicesEl = document.getElementById('kmWebPushDevices');
    const attemptsEl = document.getElementById('kmWebPushAttempts');
    if (!statusEl) return;

    const supported = isPushSupported();
    const perm = supported ? Notification.permission : 'unsupported';
    const configured = Boolean(status?.configured);
    const activeCount = Number(status?.active_device_count || 0);

    if (permBadge) {
      const labelMap = {
        granted: 'Permission: Granted',
        denied: 'Permission: Denied',
        default: 'Permission: Not Asked',
        unsupported: 'Unsupported',
      };
      permBadge.textContent = labelMap[perm] || perm;
      permBadge.className =
        perm === 'granted'
          ? 'px-2 py-0.5 rounded-full text-[10px] font-bold border bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
          : perm === 'denied' || perm === 'unsupported'
          ? 'px-2 py-0.5 rounded-full text-[10px] font-bold border bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30'
          : 'px-2 py-0.5 rounded-full text-[10px] font-bold border bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30';
    }

    if (vapidBadge) {
      vapidBadge.textContent = configured ? 'VAPID: Ready' : 'VAPID: Not Configured';
      vapidBadge.className = configured
        ? 'px-2 py-0.5 rounded-full text-[10px] font-bold border bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
        : 'px-2 py-0.5 rounded-full text-[10px] font-bold border bg-slate-500/15 text-[var(--km-text-muted)] border-[var(--border)]';
    }

    if (!supported) {
      statusEl.textContent =
        'This browser does not support Web Push notifications. Use foreground Browser Popup Alerts or install Kitchen Mate on Chrome / Edge / Android PWA.';
      enableBtn?.classList.add('hidden');
      disableBtn?.classList.add('hidden');
      testBtn?.classList.add('hidden');
    } else if (perm === 'denied') {
      statusEl.textContent =
        'Notifications are blocked in browser settings. Open Site Settings in your browser address bar, allow Notifications, then return here.';
      enableBtn?.classList.add('hidden');
      disableBtn?.classList.add('hidden');
      testBtn?.classList.add('hidden');
    } else if (!configured) {
      statusEl.textContent =
        'Closed-tab Web Push requires server VAPID keys (VAPID_PUBLIC_KEY & VAPID_PRIVATE_KEY). Foreground Browser Popup Alerts remain active while Kitchen Mate is open.';
      enableBtn?.classList.add('hidden');
      disableBtn?.classList.add('hidden');
      testBtn?.classList.add('hidden');
    } else if (activeCount > 0 && status?.push_enabled) {
      statusEl.textContent = `Enabled on ${activeCount} connected device(s). Scheduled reminders can arrive even when the tab is closed (via ${status.schedulerMode === 'vercel_schedule' ? 'Vercel Schedules' : 'background worker'}).`;
      enableBtn?.classList.add('hidden');
      disableBtn?.classList.remove('hidden');
      testBtn?.classList.remove('hidden');
    } else {
      statusEl.textContent =
        'Ready to enable — click Enable Closed-Tab Push to subscribe this device for background expiry reminders.';
      enableBtn?.classList.remove('hidden');
      disableBtn?.classList.add('hidden');
      testBtn?.classList.add('hidden');
    }

    if (devicesEl) {
      const subs = Array.isArray(status?.subscriptions) ? status.subscriptions : [];
      if (!subs.length) {
        devicesEl.innerHTML =
          '<div class="text-[11px] text-[var(--km-text-muted)]">No devices subscribed yet.</div>';
      } else {
        devicesEl.innerHTML = subs
          .map(
            (s) => `<div class="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-[var(--km-surface-2)] border border-[var(--border)] text-xs">
              <div class="min-w-0">
                <div class="font-semibold text-[var(--km-text)] truncate">${esc(s.device_label)}</div>
                <div class="text-[10.5px] text-[var(--km-text-muted)] truncate">${esc(s.provider_host)} · ${esc(s.endpoint_preview)}${s.last_success_at ? ` · Last ok ${esc(new Date(s.last_success_at).toLocaleDateString())}` : ''}</div>
              </div>
              <button type="button" onclick="window.kmWebPush.removeDevice('${esc(s.id)}')" class="px-2 py-1 rounded-lg border border-rose-500/30 text-rose-600 dark:text-rose-300 text-[10px] font-semibold shrink-0">Remove</button>
            </div>`
          )
          .join('');
      }
    }

    if (attemptsEl) {
      const attempts = Array.isArray(status?.recent_attempts) ? status.recent_attempts : [];
      if (!attempts.length) {
        attemptsEl.innerHTML =
          '<div class="text-[11px] text-[var(--km-text-muted)]">No Web Push delivery attempts logged yet.</div>';
      } else {
        attemptsEl.innerHTML = attempts
          .slice(0, 8)
          .map(
            (a) => `<div class="flex items-center justify-between gap-2 py-1 border-b border-[var(--km-border-light)] last:border-b-0 text-[10.5px]">
              <span class="text-[var(--km-text-muted)] truncate">${esc(new Date(a.created_at).toLocaleString())}${a.http_status ? ` · HTTP ${esc(a.http_status)}` : ''}</span>
              ${formatStageBadge(a.stage)}
            </div>`
          )
          .join('');
      }
    }

    const cats = status?.preferences?.categories || {};
    document.querySelectorAll('.km-push-cat-cb').forEach((cb) => {
      const key = cb.getAttribute('data-cat');
      if (key && cats[key] !== undefined) cb.checked = Boolean(cats[key]);
    });
    const prefTime = document.getElementById('kmPushDefaultTime');
    if (prefTime && status?.preferences?.default_reminder_time) {
      prefTime.value = status.preferences.default_reminder_time;
    }
  }

  async function refreshStatus() {
    if (!document.getElementById('kmWebPushStatus')) return null;
    try {
      const res = await fetch('/api/push/status');
      if (!res.ok) return null;
      cachedStatus = await res.json();
      renderStatus(cachedStatus);
      return cachedStatus;
    } catch {
      renderStatus(null);
      return null;
    }
  }

  async function enablePush() {
    if (!isPushSupported()) {
      setHint('Web Push is not supported on this browser.');
      return false;
    }
    const status = cachedStatus || (await refreshStatus());
    if (!status?.configured || !status?.vapidPublicKey) {
      setHint('Server VAPID keys are not configured yet. Ask your administrator to set VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY.');
      window.showToast?.('VAPID keys are not configured on the server yet.', 'warning');
      return false;
    }

    try {
      // Permission is requested ONLY here inside explicit user click handler
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') {
        setHint(
          perm === 'denied'
            ? 'Notification permission was denied. Allow Notifications in browser Site Settings to enable closed-tab push.'
            : 'Notification permission was dismissed.'
        );
        await refreshStatus();
        return false;
      }

      const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
      await navigator.serviceWorker.ready;
      let sub = await reg.pushManager.getSubscription();
      if (!sub) {
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(status.vapidPublicKey),
        });
      }

      const saveRes = await fetch('/api/push/subscribe', {
        method: 'POST',
        headers: getCsrfHeaders(),
        body: JSON.stringify({
          subscription: sub.toJSON(),
          permission_state: Notification.permission,
        }),
      });
      const saveData = await saveRes.json().catch(() => ({}));
      if (!saveRes.ok) {
        setHint(saveData.error || 'Could not register push subscription.');
        window.showToast?.(saveData.error || 'Could not enable Web Push.', 'error');
        return false;
      }

      setHint('Device subscribed for closed-tab Web Push notifications.');
      window.showToast?.('Closed-tab Web Push enabled on this device.', 'success');
      await refreshStatus();
      return true;
    } catch (err) {
      setHint(`Could not subscribe: ${err?.message || err}`);
      window.showToast?.(`Web Push error: ${err?.message || err}`, 'error');
      return false;
    }
  }

  async function disablePush() {
    try {
      let endpoint = undefined;
      if ('serviceWorker' in navigator) {
        const reg = await navigator.serviceWorker.getRegistration('/');
        const sub = await reg?.pushManager?.getSubscription();
        if (sub) {
          endpoint = sub.endpoint;
          await sub.unsubscribe().catch(() => {});
        }
      }
      await fetch('/api/push/unsubscribe', {
        method: 'POST',
        headers: getCsrfHeaders(),
        body: JSON.stringify(endpoint ? { endpoint } : {}),
      });
      setHint('Closed-tab Web Push disabled for this device.');
      window.showToast?.('Web Push disabled.', 'info');
      await refreshStatus();
    } catch (err) {
      setHint(`Could not disable push: ${err?.message || err}`);
    }
  }

  async function removeDevice(subId) {
    const res = await fetch(`/api/push/subscriptions/${encodeURIComponent(subId)}`, {
      method: 'DELETE',
      headers: getCsrfHeaders(),
    });
    if (res.ok) {
      window.showToast?.('Device removed.', 'info');
      await refreshStatus();
    }
  }

  async function sendTestPush() {
    setHint('Sending test push to browser push service...');
    try {
      const res = await fetch('/api/push/test', {
        method: 'POST',
        headers: getCsrfHeaders(),
        body: '{}',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setHint(data.error || 'Test push could not be sent.');
        window.showToast?.(data.error || 'Test push failed.', 'error');
        await refreshStatus();
        return false;
      }
      setHint(
        'Push provider accepted the test notification (HTTP 2xx). Refresh attempt log below to confirm browser_received and notification_displayed stages.'
      );
      window.showToast?.('Test push accepted by push service.', 'success');
      setTimeout(() => void refreshStatus(), 1500);
      return true;
    } catch (err) {
      setHint(`Test push request failed: ${err?.message || err}`);
      return false;
    }
  }

  async function savePreferences() {
    const categories = {};
    document.querySelectorAll('.km-push-cat-cb').forEach((cb) => {
      const key = cb.getAttribute('data-cat');
      if (key) categories[key] = Boolean(cb.checked);
    });
    const defaultReminderTime = document.getElementById('kmPushDefaultTime')?.value || '09:00';
    const res = await fetch('/api/push/preferences', {
      method: 'PUT',
      headers: getCsrfHeaders(),
      body: JSON.stringify({
        categories,
        default_reminder_time: defaultReminderTime,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok) {
      window.showToast?.('Web Push category & timing preferences saved.', 'success');
      await refreshStatus();
    } else {
      window.showToast?.(data.error || 'Could not save Web Push preferences.', 'error');
    }
  }

  window.kmWebPush = {
    isPushSupported,
    refreshStatus,
    enablePush,
    disablePush,
    removeDevice,
    sendTestPush,
    savePreferences,
  };

  document.addEventListener('km:pageloaded', () => void refreshStatus());
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => void refreshStatus());
  } else {
    void refreshStatus();
  }
})();
