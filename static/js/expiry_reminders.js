/**
 * Kitchen Mate — Exact-Time Expiry Reminder UI & Popup Delivery Ack Client
 * Browser-Popup-Only (uses window.kmBrowserPopup -> ServiceWorkerRegistration.showNotification).
 */
(function () {
  const DUE_POLL_MS = 30_000;
  let duePollTimer = null;
  let draftReminders = [];
  let activeEditProductId = null;
  let activeOverviewScope = 'upcoming';

  const PRESET_LABELS = {
    '7d': '7 days before',
    '3d': '3 days before',
    '1d': '1 day before',
    '0d': 'On expiry day',
    custom: 'Custom date & time',
  };

  const REPEAT_LABELS = {
    once: 'Once',
    daily_until_expiry: 'Daily until expiry',
    daily: 'Daily',
  };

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

  function formatStatusBadge(status) {
    const map = {
      scheduled: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
      processing: 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30',
      retrying: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30',
      completed: 'bg-slate-500/15 text-[var(--km-text-muted)] border-[var(--border)]',
      sent: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
      failed: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30',
      cancelled: 'bg-slate-500/10 text-[var(--km-text-muted)] border-[var(--border)]',
    };
    const cls = map[status] || map.scheduled;
    return `<span class="px-1.5 py-0.5 rounded-md border text-[10px] font-bold uppercase ${cls}">${esc(status)}</span>`;
  }

  // ------------------------------------------------------------------
  // 1. Due Reminder Polling + SSE Delivery + Ack
  // ------------------------------------------------------------------
  async function deliverClaimedReminder(item) {
    const rem = item?.reminder || item;
    if (!rem?.id) return;

    const title = rem.expiry_date
      ? `Reminder: ${rem.product_name} (Exp ${rem.expiry_date})`
      : `Reminder: ${rem.product_name}`;
    const body =
      rem.notes ||
      `Scheduled browser popup for ${rem.product_name} (${rem.local_date} ${rem.local_time} ${rem.timezone}).`;

    let outcome = { ok: false, reason: 'browser_popup_unavailable' };
    try {
      if (window.kmBrowserPopup?.notify) {
        outcome = await window.kmBrowserPopup.notify(title, {
          body,
          url: '/use-first',
          tag: `km-rem-${rem.id}-${rem.local_date}-${rem.local_time}`,
          force: true,
          fallbackToast: true,
          toastType: 'warning',
        });
      }
    } catch (err) {
      outcome = { ok: false, reason: err?.message || String(err) };
    }

    try {
      await fetch(`/api/reminders/${encodeURIComponent(rem.id)}/ack`, {
        method: 'POST',
        headers: getCsrfHeaders(),
        body: JSON.stringify(
          outcome?.ok
            ? { status: 'delivered' }
            : { status: 'failed', error: outcome?.reason || 'Popup blocked or unsupported' }
        ),
      });
    } catch {}
  }

  async function checkDueReminders() {
    if (document.hidden) return;
    try {
      const res = await fetch('/api/reminders/due');
      if (!res.ok) return;
      const data = await res.json();
      const due = Array.isArray(data?.due) ? data.due : [];
      for (const item of due) {
        await deliverClaimedReminder(item);
      }
    } catch {}
  }

  function handleSseDue(payload) {
    if (payload?.reminder) {
      void deliverClaimedReminder(payload);
    }
  }

  // ------------------------------------------------------------------
  // 2. Add Food Modal — Draft Reminders
  // ------------------------------------------------------------------
  function toggleAddDraftPreset(preset) {
    const idx = draftReminders.findIndex((r) => r.preset_type === preset);
    const timeVal = document.getElementById('quickAddRemTime')?.value || '09:00';
    const repeatVal = document.getElementById('quickAddRemRepeat')?.value || 'once';
    if (idx >= 0) {
      draftReminders.splice(idx, 1);
    } else {
      draftReminders.push({
        preset_type: preset,
        local_time: timeVal,
        repeat_frequency: repeatVal,
      });
    }
    renderAddDraftList();
  }

  function addCustomDraftReminder() {
    const dateEl = document.getElementById('quickAddRemDate');
    const timeEl = document.getElementById('quickAddRemTime');
    const repeatEl = document.getElementById('quickAddRemRepeat');
    const localDate = dateEl?.value || '';
    const localTime = timeEl?.value || '09:00';
    const repeatFreq = repeatEl?.value || 'once';
    if (!localDate) {
      window.showToast?.('Pick a reminder date first.', 'warning');
      return;
    }
    draftReminders.push({
      preset_type: 'custom',
      local_date: localDate,
      local_time: localTime,
      repeat_frequency: repeatFreq,
    });
    if (dateEl) dateEl.value = '';
    renderAddDraftList();
  }

  function removeDraftReminder(index) {
    draftReminders.splice(index, 1);
    renderAddDraftList();
  }

  function resetDraftReminders() {
    draftReminders = [];
    const toggle = document.getElementById('quickAddRemEnabled');
    if (toggle) toggle.checked = true;
    renderAddDraftList();
  }

  function renderAddDraftList() {
    const listEl = document.getElementById('quickAddRemList');
    document.querySelectorAll('.km-add-preset-btn').forEach((btn) => {
      const p = btn.getAttribute('data-preset');
      const active = draftReminders.some((r) => r.preset_type === p);
      btn.className = active
        ? 'km-add-preset-btn px-2.5 py-1.5 rounded-lg text-[11px] font-bold border border-[var(--km-primary)] bg-[var(--km-primary)] text-white transition-colors'
        : 'km-add-preset-btn px-2.5 py-1.5 rounded-lg text-[11px] font-semibold border border-[var(--km-border)] bg-[var(--km-surface-2)] text-[var(--km-text-muted)] hover:text-[var(--km-text)] transition-colors';
    });
    if (!listEl) return;
    if (draftReminders.length === 0) {
      listEl.innerHTML =
        '<div class="text-[11px] text-[var(--km-text-muted)]">No reminders queued yet. Tap a preset or pick an exact date &amp; time.</div>';
      return;
    }
    listEl.innerHTML = draftReminders
      .map((r, i) => {
        const label =
          r.preset_type === 'custom'
            ? `${esc(r.local_date)} at ${esc(r.local_time)}`
            : `${esc(PRESET_LABELS[r.preset_type] || r.preset_type)} at ${esc(r.local_time)}`;
        return `<div class="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[var(--km-surface-2)] border border-[var(--km-border)] text-[11px]">
          <span class="truncate text-[var(--km-text)] font-medium">${label} · ${esc(REPEAT_LABELS[r.repeat_frequency] || r.repeat_frequency)}</span>
          <button type="button" onclick="window.kmReminders.removeDraft(${i})" class="text-rose-500 font-bold px-1" aria-label="Remove reminder">&times;</button>
        </div>`;
      })
      .join('');
  }

  async function saveDraftRemindersForProduct(productId, productName, expiryDate) {
    const enabledToggle = document.getElementById('quickAddRemEnabled');
    if (enabledToggle && !enabledToggle.checked) return;
    if (!draftReminders.length || !productId) return;

    const payload = draftReminders.map((r) => ({
      preset_type: r.preset_type,
      local_date: r.preset_type === 'custom' ? r.local_date : undefined,
      local_time: r.local_time || '09:00',
      repeat_frequency: r.repeat_frequency || 'once',
      product_name: productName,
      expiry_date: expiryDate || null,
      enabled: true,
    }));

    try {
      const res = await fetch('/api/reminders', {
        method: 'POST',
        headers: getCsrfHeaders(),
        body: JSON.stringify({ product_id: productId, reminders: payload }),
      });
      if (res.ok) {
        const data = await res.json();
        if (data.count > 0) {
          window.showToast?.(`Scheduled ${data.count} expiry reminder(s) for ${productName}.`, 'success');
        }
      }
    } catch {}
    resetDraftReminders();
  }

  // ------------------------------------------------------------------
  // 3. Edit Food Modal — Live Per-Product Reminders & History
  // ------------------------------------------------------------------
  async function loadEditProductReminders(productId) {
    activeEditProductId = Number(productId);
    const listEl = document.getElementById('editRemList');
    const nextEl = document.getElementById('editRemNext');
    const histEl = document.getElementById('editRemHistory');
    if (!listEl) return;

    listEl.innerHTML = '<div class="text-[11px] text-[var(--km-text-muted)]">Loading reminders...</div>';
    try {
      const [remRes, delRes] = await Promise.all([
        fetch(`/api/reminders?product_id=${encodeURIComponent(String(productId))}`),
        fetch(`/api/reminders/deliveries?product_id=${encodeURIComponent(String(productId))}&limit=10`),
      ]);
      const remData = remRes.ok ? await remRes.json() : { reminders: [] };
      const delData = delRes.ok ? await delRes.json() : { deliveries: [] };
      const reminders = remData.reminders || [];
      const deliveries = delData.deliveries || [];

      const nextRem = reminders.find((r) => r.enabled && ['scheduled', 'retrying'].includes(r.status));
      if (nextEl) {
        nextEl.textContent = nextRem
          ? `Next: ${nextRem.local_date} at ${nextRem.local_time} (${nextRem.timezone})`
          : 'Next: None scheduled';
      }

      if (reminders.length === 0) {
        listEl.innerHTML = '<div class="text-[11px] text-[var(--km-text-muted)]">No reminders configured for this product yet.</div>';
      } else {
        listEl.innerHTML = reminders
          .map(
            (r) => `<div class="p-2 rounded-xl bg-[var(--km-surface-2)] border border-[var(--km-border)] space-y-1.5 text-[11px]">
              <div class="flex items-center justify-between gap-2">
                <div class="min-w-0">
                  <span class="font-semibold text-[var(--km-text)]">${esc(r.local_date)} ${esc(r.local_time)}</span>
                  <span class="text-[var(--km-text-muted)]"> · ${esc(PRESET_LABELS[r.preset_type] || r.preset_type)}</span>
                </div>
                ${formatStatusBadge(r.status)}
              </div>
              <div class="flex flex-wrap items-center gap-1.5">
                <input type="time" value="${esc(r.local_time)}" onchange="window.kmReminders.updateTime('${esc(r.id)}', this.value)" class="px-2 py-1 rounded-lg bg-[var(--km-surface)] border border-[var(--km-border)] text-[11px] font-mono text-[var(--km-text)]">
                <span class="text-[10px] text-[var(--km-text-muted)]">${esc(REPEAT_LABELS[r.repeat_frequency] || r.repeat_frequency)}</span>
                <button type="button" onclick="window.kmReminders.toggleOne('${esc(r.id)}', ${!r.enabled})" class="ml-auto px-2 py-1 rounded-lg border border-[var(--km-border)] text-[10px] font-semibold text-[var(--km-text)]">${r.enabled ? 'Pause' : 'Resume'}</button>
                <button type="button" onclick="window.kmReminders.deleteOne('${esc(r.id)}')" class="px-2 py-1 rounded-lg border border-rose-500/30 text-rose-600 dark:text-rose-300 text-[10px] font-semibold">Delete</button>
              </div>
            </div>`
          )
          .join('');
      }

      if (histEl) {
        if (deliveries.length === 0) {
          histEl.innerHTML = '<div class="text-[11px] text-[var(--km-text-muted)]">No delivery attempts recorded yet.</div>';
        } else {
          histEl.innerHTML = deliveries
            .slice(0, 6)
            .map(
              (d) => `<div class="flex items-center justify-between gap-2 text-[10.5px] py-1 border-b border-[var(--km-border-light)] last:border-b-0">
                <span class="text-[var(--km-text-muted)] truncate">${esc(new Date(d.attempted_at).toLocaleString())}</span>
                <span class="font-semibold text-[var(--km-text)] uppercase">${esc(d.status)}</span>
              </div>`
            )
            .join('');
        }
      }
    } catch {
      listEl.innerHTML = '<div class="text-[11px] text-rose-500">Could not load reminders.</div>';
    }
  }

  async function addEditReminder(presetType) {
    if (!activeEditProductId) return;
    const expiryDate = document.getElementById('editFoodExpiry')?.value || null;
    const localDate = document.getElementById('editRemNewDate')?.value || '';
    const localTime = document.getElementById('editRemNewTime')?.value || '09:00';
    const repeatFreq = document.getElementById('editRemNewRepeat')?.value || 'once';

    if (presetType === 'custom' && !localDate) {
      window.showToast?.('Pick a reminder date first.', 'warning');
      return;
    }
    if (presetType !== 'custom' && !expiryDate) {
      window.showToast?.('Set an expiry date on the product to use presets.', 'warning');
      return;
    }

    const res = await fetch('/api/reminders', {
      method: 'POST',
      headers: getCsrfHeaders(),
      body: JSON.stringify({
        product_id: activeEditProductId,
        expiry_date: expiryDate,
        preset_type: presetType,
        local_date: presetType === 'custom' ? localDate : undefined,
        local_time: localTime,
        repeat_frequency: repeatFreq,
        enabled: true,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      window.showToast?.(data.error || 'Could not add reminder.', 'error');
      return;
    }
    if (presetType === 'custom' && document.getElementById('editRemNewDate')) {
      document.getElementById('editRemNewDate').value = '';
    }
    window.showToast?.('Reminder added.', 'success');
    void loadEditProductReminders(activeEditProductId);
  }

  async function updateTime(id, localTime) {
    const res = await fetch(`/api/reminders/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: getCsrfHeaders(),
      body: JSON.stringify({ local_time: localTime, enabled: true }),
    });
    if (res.ok) {
      window.showToast?.('Reminder time updated.', 'success');
      if (activeEditProductId) void loadEditProductReminders(activeEditProductId);
      void loadOverview(activeOverviewScope);
    }
  }

  async function toggleOne(id, enabled) {
    const res = await fetch(`/api/reminders/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: getCsrfHeaders(),
      body: JSON.stringify({ enabled }),
    });
    if (res.ok) {
      if (activeEditProductId) void loadEditProductReminders(activeEditProductId);
      void loadOverview(activeOverviewScope);
    }
  }

  async function toggleAllForEditProduct(enabled) {
    if (!activeEditProductId) return;
    await fetch(`/api/products/${encodeURIComponent(String(activeEditProductId))}/reminders/toggle`, {
      method: 'POST',
      headers: getCsrfHeaders(),
      body: JSON.stringify({ enabled }),
    });
    void loadEditProductReminders(activeEditProductId);
  }

  async function deleteOne(id) {
    const res = await fetch(`/api/reminders/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: getCsrfHeaders(),
    });
    if (res.ok) {
      window.showToast?.('Reminder deleted.', 'info');
      if (activeEditProductId) void loadEditProductReminders(activeEditProductId);
      void loadOverview(activeOverviewScope);
    }
  }

  // ------------------------------------------------------------------
  // 4. Settings Page — Preferences & Overview Tabs
  // ------------------------------------------------------------------
  async function loadSettings() {
    const form = document.getElementById('kmRemPrefsForm');
    if (!form) return;
    try {
      const res = await fetch('/api/reminders/preferences');
      if (!res.ok) return;
      const p = await res.json();
      const setVal = (id, v) => {
        const el = document.getElementById(id);
        if (el) el.value = v;
      };
      const setChk = (id, v) => {
        const el = document.getElementById(id);
        if (el) el.checked = Boolean(v);
      };
      setVal('remPrefDefaultTime', p.default_time || '09:00');
      setVal('remPrefTimezone', p.timezone || 'Asia/Kolkata');
      setVal('remPrefDailyLimit', String(p.daily_limit || 20));
      setChk('remPrefSound', p.sound_enabled);
      setChk('remPrefQuietEnabled', p.quiet_hours_enabled);
      setVal('remPrefQuietStart', p.quiet_hours_start || '22:00');
      setVal('remPrefQuietEnd', p.quiet_hours_end || '07:00');
      const presets = Array.isArray(p.default_presets) ? p.default_presets : [];
      document.querySelectorAll('.km-rem-pref-preset').forEach((cb) => {
        cb.checked = presets.includes(cb.value);
      });
    } catch {}
    void loadOverview(activeOverviewScope);
  }

  async function saveSettings(e) {
    if (e?.preventDefault) e.preventDefault();
    const defaultPresets = Array.from(document.querySelectorAll('.km-rem-pref-preset:checked')).map((cb) => cb.value);
    const payload = {
      default_time: document.getElementById('remPrefDefaultTime')?.value || '09:00',
      timezone: document.getElementById('remPrefTimezone')?.value?.trim() || 'Asia/Kolkata',
      daily_limit: Number(document.getElementById('remPrefDailyLimit')?.value || 20),
      sound_enabled: Boolean(document.getElementById('remPrefSound')?.checked),
      quiet_hours_enabled: Boolean(document.getElementById('remPrefQuietEnabled')?.checked),
      quiet_hours_start: document.getElementById('remPrefQuietStart')?.value || '22:00',
      quiet_hours_end: document.getElementById('remPrefQuietEnd')?.value || '07:00',
      default_presets: defaultPresets,
    };
    const res = await fetch('/api/reminders/preferences', {
      method: 'PUT',
      headers: getCsrfHeaders(),
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok) {
      window.showToast?.('Reminder preferences saved.', 'success');
    } else {
      window.showToast?.(data.error || 'Could not save preferences.', 'error');
    }
  }

  function detectTimezone() {
    try {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const el = document.getElementById('remPrefTimezone');
      if (tz && el) el.value = tz;
    } catch {}
  }

  async function loadOverview(scope = 'upcoming') {
    activeOverviewScope = scope;
    const container = document.getElementById('kmRemOverviewList');
    if (!container) return;
    document.querySelectorAll('.km-rem-scope-btn').forEach((btn) => {
      const s = btn.getAttribute('data-scope');
      btn.className =
        s === scope
          ? 'km-rem-scope-btn px-2.5 py-1.5 rounded-lg text-xs font-bold bg-[var(--km-primary)] text-white'
          : 'km-rem-scope-btn px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-[var(--km-surface-2)] text-[var(--km-text-muted)] border border-[var(--km-border)]';
    });
    try {
      const res = await fetch(`/api/reminders?scope=${encodeURIComponent(scope)}`);
      const data = res.ok ? await res.json() : { reminders: [] };
      const list = data.reminders || [];
      if (!list.length) {
        container.innerHTML = `<div class="text-xs text-[var(--km-text-muted)] py-3">No ${esc(scope)} reminders.</div>`;
        return;
      }
      container.innerHTML = list
        .map(
          (r) => `<div class="flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl bg-[var(--km-surface-2)] border border-[var(--km-border)] text-xs">
            <div class="min-w-0">
              <div class="font-bold text-[var(--km-text)] truncate">${esc(r.product_name)}</div>
              <div class="text-[11px] text-[var(--km-text-muted)]">${esc(r.local_date)} at ${esc(r.local_time)} (${esc(r.timezone)}) · ${esc(REPEAT_LABELS[r.repeat_frequency] || r.repeat_frequency)}</div>
              ${r.last_error ? `<div class="text-[10.5px] text-rose-500 mt-0.5">${esc(r.last_error)}</div>` : ''}
            </div>
            <div class="flex items-center gap-1.5 shrink-0">
              ${formatStatusBadge(r.status)}
              <button type="button" onclick="window.kmReminders.deleteOne('${esc(r.id)}')" class="px-2 py-1 rounded-lg border border-rose-500/30 text-rose-600 dark:text-rose-300 text-[10px] font-semibold">Delete</button>
            </div>
          </div>`
        )
        .join('');
    } catch {
      container.innerHTML = '<div class="text-xs text-rose-500 py-3">Could not load reminders.</div>';
    }
  }

  function start() {
    if (duePollTimer) clearInterval(duePollTimer);
    renderAddDraftList();
    void loadSettings();
    setTimeout(() => void checkDueReminders(), 2200);
    duePollTimer = setInterval(() => void checkDueReminders(), DUE_POLL_MS);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) void checkDueReminders();
    });
  }

  window.kmReminders = {
    toggleAddDraftPreset,
    addCustomDraftReminder,
    removeDraft: removeDraftReminder,
    resetDraftReminders,
    saveDraftRemindersForProduct,
    loadEditProductReminders,
    addEditReminder,
    updateTime,
    toggleOne,
    toggleAllForEditProduct,
    deleteOne,
    loadSettings,
    saveSettings,
    detectTimezone,
    loadOverview,
    checkDueReminders,
    handleSseDue,
  };

  document.addEventListener('km:pageloaded', () => {
    renderAddDraftList();
    void loadSettings();
  });
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
})();
