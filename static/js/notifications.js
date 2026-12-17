/**
 * Kitchen Mate — Multi-Channel Notification Center, Bell Dropdown & Push Client
 */
(function () {
  const CATEGORY_LABELS = {
    expiry: 'Expiry',
    use_first: 'Use First',
    food_rescue: 'Food Rescue',
    shopping: 'Shopping',
    recipes: 'Recipes',
    maya: 'Smart Kitchen',
    inventory: 'Inventory',
    security: 'Security',
  };

  const CATEGORY_TONES = {
    expiry: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30',
    use_first: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30',
    food_rescue: 'bg-teal-500/15 text-teal-700 dark:text-teal-300 border-teal-500/30',
    shopping: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
    recipes: 'bg-teal-500/15 text-teal-700 dark:text-teal-300 border-teal-500/30',
    maya: 'bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 border-cyan-500/30',
    inventory: 'bg-slate-500/15 text-slate-700 dark:text-slate-300 border-slate-500/30',
    security: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30',
  };

  function esc(v) {
    return window.escapeHtml ? window.escapeHtml(v) : String(v ?? '');
  }

  function formatRelativeTime(isoStr) {
    if (!isoStr) return '';
    const d = new Date(isoStr);
    if (Number.isNaN(d.getTime())) return '';
    const diffSec = Math.max(0, Math.floor((Date.now() - d.getTime()) / 1000));
    if (diffSec < 60) return 'Just now';
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
    if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }

  function urlBase64ToUint8Array(base64String) {
    const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    const rawData = window.atob(base64);
    const outputArray = new Uint8Array(rawData.length);
    for (let i = 0; i < rawData.length; ++i) {
      outputArray[i] = rawData.charCodeAt(i);
    }
    return outputArray;
  }

  function navigateTo(url) {
    if (!url || typeof url !== 'string') return;
    if (window.kmSmoothRouter && url.startsWith('/')) {
      window.kmSmoothRouter.navigate(url, true);
    } else {
      window.location.href = url;
    }
  }

  const kmNotifications = {
    unreadCount: 0,
    dropdownOpen: false,
    historyFilter: { category: 'all', unreadOnly: false },
    prefsCache: null,

    init() {
      this.bindBellControls();
      this.refreshUnreadCount();
      this.listenServiceWorkerMessages();
      this.initPage();
    },

    initPage() {
      if (document.getElementById('kmNotificationsPage')) {
        this.loadHistoryPage();
      }
      if (document.getElementById('kmNotificationSettingsPage')) {
        this.loadSettingsPage();
      }
    },

    listenServiceWorkerMessages() {
      if (!('serviceWorker' in navigator)) return;
      navigator.serviceWorker.addEventListener('message', (event) => {
        const msg = event.data;
        if (msg && msg.type === 'KM_NOTIFICATION_CLICK') {
          if (msg.notificationId) {
            this.markAsRead(msg.notificationId, true);
          }
          if (msg.url) navigateTo(msg.url);
        }
      });
    },

    bindBellControls() {
      const desktopBtn = document.getElementById('kmNotifBellBtn');
      const mobileBtn = document.getElementById('kmNotifMobileBellBtn');
      const dropdown = document.getElementById('kmNotifDropdown');

      if (desktopBtn && !desktopBtn.dataset.bound) {
        desktopBtn.dataset.bound = '1';
        desktopBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          this.toggleDropdown(desktopBtn);
        });
      }
      if (mobileBtn && !mobileBtn.dataset.bound) {
        mobileBtn.dataset.bound = '1';
        mobileBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          this.toggleDropdown(mobileBtn);
        });
      }
      if (dropdown && !dropdown.dataset.bound) {
        dropdown.dataset.bound = '1';
        dropdown.addEventListener('click', (e) => e.stopPropagation());
      }

      if (!window.__kmNotifDocListeners) {
        window.__kmNotifDocListeners = true;
        document.addEventListener('click', () => this.closeDropdown());
        document.addEventListener('keydown', (e) => {
          if (e.key === 'Escape') this.closeDropdown();
        });
      }
    },

    setUnreadCount(count) {
      const num = Math.max(0, parseInt(count, 10) || 0);
      this.unreadCount = num;
      const badgeIds = ['kmNotifBadge', 'kmNotifMobileBadge', 'navNotifBadge'];
      badgeIds.forEach((id) => {
        const el = document.getElementById(id);
        if (!el) return;
        if (num > 0) {
          el.textContent = num > 99 ? '99+' : String(num);
          el.classList.remove('hidden');
        } else {
          el.textContent = '0';
          el.classList.add('hidden');
        }
      });
    },

    async refreshUnreadCount() {
      try {
        const res = await fetch('/api/notifications/unread-count', {
          headers: { Accept: 'application/json' },
        });
        if (res.ok) {
          const data = await res.json();
          this.setUnreadCount(data.unread_count || 0);
        }
      } catch {}
    },

    toggleDropdown(anchorEl) {
      const dropdown = document.getElementById('kmNotifDropdown');
      if (!dropdown) return;
      if (this.dropdownOpen) {
        this.closeDropdown();
      } else {
        this.openDropdown(anchorEl);
      }
    },

    openDropdown(anchorEl) {
      const dropdown = document.getElementById('kmNotifDropdown');
      if (!dropdown) return;
      this.dropdownOpen = true;
      dropdown.classList.remove('hidden');
      const bellBtns = [
        document.getElementById('kmNotifBellBtn'),
        document.getElementById('kmNotifMobileBellBtn'),
      ];
      bellBtns.forEach((b) => b && b.setAttribute('aria-expanded', 'true'));
      if (anchorEl && window.innerWidth < 768) {
        dropdown.style.right = '0.75rem';
        dropdown.style.left = '0.75rem';
      } else {
        dropdown.style.right = '';
        dropdown.style.left = '';
      }
      this.loadDropdownFeed();
    },

    closeDropdown() {
      const dropdown = document.getElementById('kmNotifDropdown');
      if (!dropdown || !this.dropdownOpen) return;
      this.dropdownOpen = false;
      dropdown.classList.add('hidden');
      const bellBtns = [
        document.getElementById('kmNotifBellBtn'),
        document.getElementById('kmNotifMobileBellBtn'),
      ];
      bellBtns.forEach((b) => b && b.setAttribute('aria-expanded', 'false'));
    },

    async loadDropdownFeed() {
      const list = document.getElementById('kmNotifDropdownList');
      if (!list) return;
      list.innerHTML = `
        <div class="p-3 space-y-2.5">
          <div class="h-12 rounded-xl bg-[var(--km-surface-2)] animate-pulse"></div>
          <div class="h-12 rounded-xl bg-[var(--km-surface-2)] animate-pulse"></div>
          <div class="h-12 rounded-xl bg-[var(--km-surface-2)] animate-pulse"></div>
        </div>
      `;

      try {
        const res = await fetch('/api/notifications?limit=12');
        if (!res.ok) throw new Error('Failed to load');
        const data = await res.json();
        this.setUnreadCount(data.unread_count || 0);
        const items = data.notifications || [];
        if (items.length === 0) {
          list.innerHTML = `
            <div class="px-4 py-8 text-center space-y-1.5">
              <div class="text-sm font-semibold text-[var(--km-text)]">You're all caught up</div>
              <p class="text-xs text-[var(--km-text-muted)]">Expiry reminders, Food Rescue matches, Smart Cart restocks, and security alerts appear here.</p>
            </div>
          `;
          return;
        }
        list.innerHTML = items.map((n) => this.renderDropdownItem(n)).join('');
      } catch {
        list.innerHTML = `<div class="p-4 text-xs text-rose-500 text-center">Unable to load notifications right now.</div>`;
      }
    },

    renderDropdownItem(n) {
      const tone = CATEGORY_TONES[n.category] || CATEGORY_TONES.inventory;
      const catLabel = CATEGORY_LABELS[n.category] || n.category;
      const unreadDot = n.is_read
        ? ''
        : '<span class="w-2 h-2 rounded-full bg-[var(--km-primary)] shrink-0 mt-1.5" aria-label="Unread"></span>';
      return `
        <div class="group flex items-start gap-2.5 px-3.5 py-2.5 border-b border-[var(--border)] last:border-b-0 hover:bg-[var(--km-surface-2)]/70 transition-colors ${n.is_read ? 'opacity-80' : 'bg-[var(--km-surface-2)]/30'}">
          ${unreadDot}
          <button type="button" onclick="window.kmNotifications.openNotification('${esc(n.id)}', '${esc(n.action_url || '/notifications')}')" class="flex-1 min-w-0 text-left space-y-1">
            <div class="flex items-center justify-between gap-2">
              <span class="inline-flex px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider border ${tone}">${esc(catLabel)}</span>
              <span class="text-[10px] font-mono text-[var(--km-text-muted)] shrink-0">${esc(formatRelativeTime(n.created_at))}</span>
            </div>
            <div class="text-xs font-bold text-[var(--km-text)] leading-snug">${esc(n.title)}</div>
            <div class="text-[11px] text-[var(--km-text-muted)] line-clamp-2 leading-relaxed">${esc(n.message)}</div>
          </button>
          <button type="button" onclick="window.kmNotifications.deleteNotification('${esc(n.id)}')" class="p-1 rounded text-[var(--km-text-muted)] hover:text-rose-500 opacity-60 group-hover:opacity-100 transition-opacity" title="Dismiss notification" aria-label="Delete notification">
            <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
          </button>
        </div>
      `;
    },

    async openNotification(id, targetUrl) {
      await this.markAsRead(id, true);
      this.closeDropdown();
      navigateTo(targetUrl || '/notifications');
    },

    async markAsRead(id, silent = false) {
      try {
        const res = await fetch(`/api/notifications/${encodeURIComponent(id)}/read`, {
          method: 'POST',
        });
        if (res.ok) {
          const data = await res.json();
          this.setUnreadCount(data.unread_count ?? Math.max(0, this.unreadCount - 1));
          if (!silent) {
            if (this.dropdownOpen) this.loadDropdownFeed();
            if (document.getElementById('kmNotificationsPage')) this.loadHistoryPage();
          }
        }
      } catch {}
    },

    async markAllRead(category = null) {
      try {
        const res = await fetch('/api/notifications/read-all', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(category && category !== 'all' ? { category } : {}),
        });
        if (res.ok) {
          const data = await res.json();
          this.setUnreadCount(data.unread_count || 0);
          if (this.dropdownOpen) this.loadDropdownFeed();
          if (document.getElementById('kmNotificationsPage')) this.loadHistoryPage();
          window.showToast?.('All notifications marked as read.', 'success');
        }
      } catch {}
    },

    async deleteNotification(id) {
      try {
        const res = await fetch(`/api/notifications/${encodeURIComponent(id)}`, {
          method: 'DELETE',
        });
        if (res.ok) {
          const data = await res.json();
          this.setUnreadCount(data.unread_count ?? 0);
          if (this.dropdownOpen) this.loadDropdownFeed();
          if (document.getElementById('kmNotificationsPage')) this.loadHistoryPage();
        }
      } catch {}
    },

    handleRealtimeNotification(data) {
      if (data && typeof data.unread_count === 'number') {
        this.setUnreadCount(data.unread_count);
      } else {
        this.refreshUnreadCount();
      }
      if (this.dropdownOpen) this.loadDropdownFeed();
      if (document.getElementById('kmNotificationsPage')) this.loadHistoryPage();
    },

    // ─── Notification History Page (/notifications) ──────────────────────────
    setHistoryFilter(key, value) {
      this.historyFilter[key] = value;
      this.loadHistoryPage();
    },

    async loadHistoryPage() {
      const container = document.getElementById('kmNotifHistoryGroups');
      if (!container) return;

      // Update filter button active states
      document.querySelectorAll('[data-notif-cat]').forEach((btn) => {
        const active = btn.getAttribute('data-notif-cat') === this.historyFilter.category;
        btn.className = active
          ? 'px-3 py-1.5 rounded-lg text-xs font-semibold bg-[var(--km-primary)] text-white transition-colors whitespace-nowrap'
          : 'px-3 py-1.5 rounded-lg text-xs font-semibold bg-[var(--km-surface-2)] text-[var(--km-text-muted)] hover:text-[var(--km-text)] border border-[var(--border)] transition-colors whitespace-nowrap';
      });
      const unreadBtn = document.getElementById('kmNotifUnreadToggle');
      if (unreadBtn) {
        unreadBtn.className = this.historyFilter.unreadOnly
          ? 'px-3 py-1.5 rounded-lg text-xs font-semibold bg-amber-500/20 text-amber-700 dark:text-amber-300 border border-amber-500/40 transition-colors whitespace-nowrap'
          : 'px-3 py-1.5 rounded-lg text-xs font-semibold bg-[var(--km-surface-2)] text-[var(--km-text-muted)] border border-[var(--border)] transition-colors whitespace-nowrap';
      }

      container.innerHTML = `
        <div class="space-y-3">
          <div class="h-20 rounded-xl bg-[var(--km-surface)] border border-[var(--border)] animate-pulse"></div>
          <div class="h-20 rounded-xl bg-[var(--km-surface)] border border-[var(--border)] animate-pulse"></div>
          <div class="h-20 rounded-xl bg-[var(--km-surface)] border border-[var(--border)] animate-pulse"></div>
        </div>
      `;

      try {
        const qs = new URLSearchParams({ limit: '80' });
        if (this.historyFilter.category && this.historyFilter.category !== 'all') {
          qs.set('category', this.historyFilter.category);
        }
        if (this.historyFilter.unreadOnly) {
          qs.set('unread_only', '1');
        }
        const res = await fetch(`/api/notifications?${qs.toString()}`);
        if (!res.ok) throw new Error('Failed to load');
        const data = await res.json();
        this.setUnreadCount(data.unread_count || 0);

        const summaryEl = document.getElementById('kmNotifHistorySummary');
        if (summaryEl) {
          summaryEl.textContent = `${data.unread_count || 0} unread · ${data.total || 0} total`;
        }

        const groups = data.groups || { today: [], yesterday: [], earlier: [] };
        const sections = [
          { title: 'Today', items: groups.today || [] },
          { title: 'Yesterday', items: groups.yesterday || [] },
          { title: 'Earlier', items: groups.earlier || [] },
        ].filter((s) => s.items.length > 0);

        if (sections.length === 0) {
          container.innerHTML = `
            <div class="lak-panel p-10 text-center space-y-3">
              <div class="w-12 h-12 rounded-2xl mx-auto bg-[var(--km-surface-2)] border border-[var(--border)] flex items-center justify-center text-[var(--km-primary)]">
                <svg class="w-6 h-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>
              </div>
              <h3 class="font-display font-bold text-base text-[var(--km-text)]">No notifications match this filter</h3>
              <p class="text-xs text-[var(--km-text-muted)] max-w-md mx-auto">
                Expiry warnings, Use First priorities, Food Rescue recipes, Smart Cart alerts, and security updates will appear here automatically.
              </p>
            </div>
          `;
          return;
        }

        container.innerHTML = sections
          .map(
            (sec) => `
          <section class="space-y-2.5">
            <h2 class="text-xs font-bold uppercase tracking-wider text-[var(--km-text-muted)] px-1">${esc(sec.title)} (${sec.items.length})</h2>
            <div class="space-y-2">
              ${sec.items.map((n) => this.renderHistoryCard(n)).join('')}
            </div>
          </section>
        `
          )
          .join('');
      } catch {
        container.innerHTML = `<div class="lak-panel p-6 text-center text-xs text-rose-500">Could not load notification history.</div>`;
      }
    },

    renderHistoryCard(n) {
      const tone = CATEGORY_TONES[n.category] || CATEGORY_TONES.inventory;
      const catLabel = CATEGORY_LABELS[n.category] || n.category;
      const priorityTone =
        n.priority === 'critical'
          ? 'text-rose-600 dark:text-rose-400 font-bold'
          : n.priority === 'high'
          ? 'text-amber-600 dark:text-amber-400 font-semibold'
          : 'text-[var(--km-text-muted)]';

      return `
        <article class="lak-panel p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition-colors ${n.is_read ? 'opacity-85' : 'border-l-4 border-l-[var(--km-primary)]'}">
          <button type="button" onclick="window.kmNotifications.openNotification('${esc(n.id)}', '${esc(n.action_url || '/kitchen')}')" class="flex-1 text-left space-y-1.5 min-w-0">
            <div class="flex flex-wrap items-center gap-2">
              <span class="px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider border ${tone}">${esc(catLabel)}</span>
              <span class="text-[10px] uppercase tracking-wider ${priorityTone}">${esc(n.priority)}</span>
              <span class="text-[11px] font-mono text-[var(--km-text-muted)]">${esc(formatRelativeTime(n.created_at))}</span>
              ${!n.is_read ? '<span class="px-1.5 py-0.5 rounded bg-[var(--km-primary)]/15 text-[var(--km-primary)] text-[10px] font-bold">New</span>' : ''}
            </div>
            <h3 class="text-sm font-bold text-[var(--km-text)]">${esc(n.title)}</h3>
            <p class="text-xs text-[var(--km-text-muted)] leading-relaxed">${esc(n.message)}</p>
          </button>
          <div class="flex items-center gap-2 shrink-0 self-end sm:self-center">
            ${
              n.action_url
                ? `<button type="button" onclick="window.kmNotifications.openNotification('${esc(n.id)}', '${esc(n.action_url)}')" class="px-3 py-1.5 rounded-lg bg-[var(--km-surface-2)] hover:bg-[var(--km-surface-3)] border border-[var(--border)] text-xs font-semibold text-[var(--km-text)] whitespace-nowrap">${esc(n.action_label || 'Open')}</button>`
                : ''
            }
            ${
              !n.is_read
                ? `<button type="button" onclick="window.kmNotifications.markAsRead('${esc(n.id)}')" class="px-2.5 py-1.5 rounded-lg bg-[var(--km-primary)]/10 hover:bg-[var(--km-primary)]/20 text-[var(--km-primary)] text-xs font-semibold whitespace-nowrap">Mark Read</button>`
                : ''
            }
            <button type="button" onclick="window.kmNotifications.deleteNotification('${esc(n.id)}')" class="p-1.5 rounded-lg bg-[var(--km-surface-2)] hover:bg-rose-500/15 text-[var(--km-text-muted)] hover:text-rose-500 border border-[var(--border)]" title="Delete notification" aria-label="Delete notification">
              <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
            </button>
          </div>
        </article>
      `;
    },

    // ─── Notification Settings Page (/notifications/settings) ────────────────
    async loadSettingsPage() {
      try {
        const res = await fetch('/api/notifications/preferences');
        if (!res.ok) throw new Error('Failed to fetch preferences');
        const data = await res.json();
        this.prefsCache = data.preferences;
        this.renderSettingsForm(data);
        this.refreshPushUiState(data.providers?.push, data.subscriptions || []);
        this.loadQueueStatus();
      } catch {
        window.showToast?.('Failed to load notification settings.', 'error');
      }
    },

    renderSettingsForm(data) {
      const prefs = data.preferences;
      const emailProv = data.providers?.email || {};

      const setChecked = (id, val) => {
        const el = document.getElementById(id);
        if (el) el.checked = Boolean(val);
      };
      const setVal = (id, val) => {
        const el = document.getElementById(id);
        if (el && val !== undefined && val !== null) el.value = String(val);
      };

      setChecked('prefInAppEnabled', prefs.in_app_enabled);
      setChecked('prefPushEnabled', prefs.push_enabled);
      setChecked('prefEmailEnabled', prefs.email_enabled && !prefs.email_unsubscribed);
      setVal('prefEmailInput', prefs.email || '');
      setVal('prefFrequencyMode', prefs.frequency_mode);
      setVal('prefDigestHour', String(prefs.daily_digest_hour ?? 8));
      setVal('prefTimezone', prefs.preferred_timezone || 'UTC');
      setChecked('prefQuietEnabled', prefs.quiet_hours_enabled);
      setVal('prefQuietStart', prefs.quiet_hours_start || '22:00');
      setVal('prefQuietEnd', prefs.quiet_hours_end || '07:00');

      const emailBadge = document.getElementById('prefEmailStatusBadge');
      if (emailBadge) {
        if (!prefs.email) {
          emailBadge.textContent = 'No Email Set';
          emailBadge.className = 'px-2 py-0.5 rounded text-[11px] font-bold bg-slate-500/15 text-[var(--km-text-muted)]';
        } else if (prefs.email_unsubscribed) {
          emailBadge.textContent = 'Unsubscribed';
          emailBadge.className = 'px-2 py-0.5 rounded text-[11px] font-bold bg-amber-500/15 text-amber-600 dark:text-amber-300';
        } else if (prefs.email_verified) {
          emailBadge.textContent = 'Verified Email';
          emailBadge.className = 'px-2 py-0.5 rounded text-[11px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300';
        } else {
          emailBadge.textContent = 'Unverified Email';
          emailBadge.className = 'px-2 py-0.5 rounded text-[11px] font-bold bg-amber-500/15 text-amber-700 dark:text-amber-300';
        }
      }

      const emailProvNote = document.getElementById('prefEmailProviderNotice');
      if (emailProvNote) {
        if (emailProv.configured) {
          emailProvNote.textContent = `Transactional email delivery active via ${emailProv.provider.toUpperCase()}.`;
          emailProvNote.className = 'text-xs text-emerald-700 dark:text-emerald-300';
        } else {
          emailProvNote.textContent = emailProv.reason || 'Email provider not configured on server yet (set EMAIL_PROVIDER=mailpit and SMTP_HOST=127.0.0.1).';
          emailProvNote.className = 'text-xs text-amber-700 dark:text-amber-300';
        }
      }

      const matrix = document.getElementById('prefCategoryMatrix');
      if (matrix && prefs.categories) {
        matrix.innerHTML = Object.keys(CATEGORY_LABELS)
          .map((cat) => {
            const c = prefs.categories[cat] || { in_app: true, push: true, email: true };
            const isSecurity = cat === 'security';
            return `
              <tr class="border-t border-[var(--border)]">
                <td class="py-3 pr-3">
                  <div class="text-xs font-bold text-[var(--km-text)]">${esc(CATEGORY_LABELS[cat])}</div>
                  ${isSecurity ? '<div class="text-[10px] text-rose-500 font-semibold">Mandatory security policy</div>' : ''}
                </td>
                <td class="py-3 px-2 text-center">
                  <input type="checkbox" data-cat="${esc(cat)}" data-chan="in_app" class="w-4 h-4 accent-[var(--km-primary)]" ${c.in_app ? 'checked' : ''} ${isSecurity ? 'disabled' : ''}>
                </td>
                <td class="py-3 px-2 text-center">
                  <input type="checkbox" data-cat="${esc(cat)}" data-chan="push" class="w-4 h-4 accent-[var(--km-primary)]" ${c.push ? 'checked' : ''}>
                </td>
                <td class="py-3 pl-2 text-center">
                  <input type="checkbox" data-cat="${esc(cat)}" data-chan="email" class="w-4 h-4 accent-[var(--km-primary)]" ${c.email ? 'checked' : ''} ${isSecurity ? 'disabled' : ''}>
                </td>
              </tr>
            `;
          })
          .join('');
      }
    },

    async saveSettings() {
      const categories = {};
      document.querySelectorAll('#prefCategoryMatrix input[data-cat]').forEach((cb) => {
        const cat = cb.getAttribute('data-cat');
        const chan = cb.getAttribute('data-chan');
        if (!categories[cat]) categories[cat] = {};
        categories[cat][chan] = cb.checked;
      });

      const payload = {
        in_app_enabled: Boolean(document.getElementById('prefInAppEnabled')?.checked),
        push_enabled: Boolean(document.getElementById('prefPushEnabled')?.checked),
        email_enabled: Boolean(document.getElementById('prefEmailEnabled')?.checked),
        email: document.getElementById('prefEmailInput')?.value?.trim() || null,
        frequency_mode: document.getElementById('prefFrequencyMode')?.value || 'immediate',
        daily_digest_hour: Number(document.getElementById('prefDigestHour')?.value || 8),
        preferred_timezone: document.getElementById('prefTimezone')?.value?.trim() || 'UTC',
        quiet_hours_enabled: Boolean(document.getElementById('prefQuietEnabled')?.checked),
        quiet_hours_start: document.getElementById('prefQuietStart')?.value || '22:00',
        quiet_hours_end: document.getElementById('prefQuietEnd')?.value || '07:00',
        categories,
      };

      try {
        const res = await fetch('/api/notifications/preferences', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Could not save preferences');
        window.showToast?.('Notification preferences saved.', 'success');
        this.loadSettingsPage();
      } catch (err) {
        window.showToast?.(err.message || 'Save failed', 'error');
      }
    },

    useBrowserTimezone() {
      try {
        const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
        const input = document.getElementById('prefTimezone');
        if (input && tz) {
          input.value = tz;
          window.showToast?.(`Detected timezone: ${tz}`, 'info');
        }
      } catch {}
    },

    refreshPushUiState(pushProvider, subscriptions) {
      const statusEl = document.getElementById('pushSupportStatusText');
      const enableBtn = document.getElementById('enablePushBtn');
      const devicesList = document.getElementById('pushDevicesList');

      const supported =
        'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

      if (statusEl) {
        if (!supported) {
          statusEl.textContent =
            'Browser Push is not supported in this browser/context. In-App and Email notifications remain active.';
          statusEl.className = 'text-xs text-amber-700 dark:text-amber-300';
          if (enableBtn) enableBtn.disabled = true;
        } else if (Notification.permission === 'denied') {
          statusEl.textContent =
            'Browser notification permission was blocked. Please allow notifications in your browser site settings and reload.';
          statusEl.className = 'text-xs text-rose-600 dark:text-rose-300';
        } else if (!pushProvider?.configured) {
          statusEl.textContent =
            pushProvider?.reason ||
            'Server VAPID keys are not configured yet (set VAPID_PUBLIC_KEY & VAPID_PRIVATE_KEY).';
          statusEl.className = 'text-xs text-amber-700 dark:text-amber-300';
        } else if (Notification.permission === 'granted') {
          statusEl.textContent = `Browser Push enabled (${subscriptions.length} active device${subscriptions.length === 1 ? '' : 's'}).`;
          statusEl.className = 'text-xs text-emerald-700 dark:text-emerald-300';
        } else {
          statusEl.textContent =
            'Click "Enable Notifications" below to grant permission and register this browser.';
          statusEl.className = 'text-xs text-[var(--km-text-muted)]';
        }
      }

      if (devicesList) {
        if (!subscriptions || subscriptions.length === 0) {
          devicesList.innerHTML =
            '<div class="p-3 rounded-xl bg-[var(--km-surface-2)] border border-[var(--border)] text-xs text-[var(--km-text-muted)]">No browser push devices registered yet.</div>';
        } else {
          devicesList.innerHTML = subscriptions
            .map(
              (s) => `
            <div class="flex items-center justify-between gap-3 p-3 rounded-xl bg-[var(--km-surface-2)] border border-[var(--border)]">
              <div class="min-w-0">
                <div class="text-xs font-bold text-[var(--km-text)] truncate">${esc(s.device_label || 'Browser Device')}</div>
                <div class="text-[11px] font-mono text-[var(--km-text-muted)] truncate">${esc(s.endpoint_preview)}</div>
              </div>
              <button type="button" onclick="window.kmNotifications.removePushDevice('${esc(s.id)}')" class="px-2.5 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-600 dark:text-rose-300 text-xs font-semibold shrink-0">
                Disable
              </button>
            </div>
          `
            )
            .join('');
        }
      }
    },

    async enableBrowserPush() {
      if (!('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window)) {
        window.showToast?.('Push notifications are not supported in this browser.', 'warning');
        return;
      }

      try {
        // Permission MUST be requested only after explicit user interaction
        const permission = await Notification.requestPermission();
        if (permission !== 'granted') {
          window.showToast?.(
            permission === 'denied'
              ? 'Browser notification permission denied. Using In-App/Email fallback.'
              : 'Notification permission dismissed.',
            'warning'
          );
          this.loadSettingsPage();
          return;
        }

        const keyRes = await fetch('/api/notifications/push/vapid-key');
        const keyData = await keyRes.json();
        if (!keyData.configured || !keyData.publicKey) {
          window.showToast?.(
            keyData.reason || 'Server VAPID keys are not configured yet.',
            'warning'
          );
          return;
        }

        const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
        await navigator.serviceWorker.ready;

        let sub = await reg.pushManager.getSubscription();
        if (!sub) {
          sub = await reg.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: urlBase64ToUint8Array(keyData.publicKey),
          });
        }

        const deviceLabel = `${navigator.platform || 'Web'} · ${
          /Mobile|Android|iPhone/i.test(navigator.userAgent) ? 'Mobile' : 'Desktop'
        }`;

        const saveRes = await fetch('/api/notifications/push/subscribe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            subscription: sub.toJSON(),
            device_label: deviceLabel,
          }),
        });
        const saveData = await saveRes.json();
        if (!saveRes.ok) throw new Error(saveData.error || 'Failed to save push subscription');

        window.showToast?.('Browser push notifications enabled for this device!', 'success');
        this.loadSettingsPage();
      } catch (err) {
        window.showToast?.(err.message || 'Could not enable push notifications.', 'error');
      }
    },

    async removePushDevice(id) {
      try {
        const res = await fetch('/api/notifications/push/subscribe', {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id }),
        });
        if (res.ok) {
          if ('serviceWorker' in navigator) {
            const reg = await navigator.serviceWorker.getRegistration('/');
            const sub = await reg?.pushManager?.getSubscription();
            if (sub) {
              await sub.unsubscribe().catch(() => {});
            }
          }
          window.showToast?.('Push device removed.', 'info');
          this.loadSettingsPage();
        }
      } catch {}
    },

    async sendTestNotification(channel = 'all') {
      const outEl = document.getElementById('notifTestResultBox');
      if (outEl) {
        outEl.classList.remove('hidden');
        outEl.textContent = `Running ${channel} delivery test...`;
      }
      try {
        const res = await fetch('/api/notifications/test', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ channel }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Test failed');

        const summary = (data.delivery_results || [])
          .map((r) => `${r.provider}: ${r.status}${r.errorMessage ? ` (${r.errorMessage})` : ''}`)
          .join(' · ');
        if (outEl) {
          outEl.textContent = summary || 'Notification queued/dispatched.';
        }
        window.showToast?.(
          data.success ? 'Test notification processed.' : 'Test notification suppressed.',
          'info'
        );
        this.refreshUnreadCount();
        this.loadQueueStatus();
      } catch (err) {
        if (outEl) outEl.textContent = err.message || 'Test error';
        window.showToast?.(err.message || 'Test notification error', 'error');
      }
    },

    async loadQueueStatus() {
      const box = document.getElementById('notifRecentDeliveries');
      if (!box) return;
      try {
        const res = await fetch('/api/notifications/queue/status');
        if (!res.ok) return;
        const data = await res.json();
        const rows = data.recent_deliveries || [];
        if (rows.length === 0) {
          box.innerHTML = '<div class="text-xs text-[var(--km-text-muted)]">No delivery attempts recorded yet.</div>';
          return;
        }
        box.innerHTML = rows
          .slice(0, 8)
          .map(
            (d) => `
          <div class="flex items-center justify-between gap-2 py-2 border-b border-[var(--border)] last:border-b-0 text-xs">
            <div class="min-w-0">
              <span class="font-bold uppercase text-[10px] px-1.5 py-0.5 rounded bg-[var(--km-surface-2)]">${esc(d.channel)}</span>
              <span class="ml-1.5 text-[var(--km-text)] font-medium">${esc(d.status)}</span>
              ${d.error_message ? `<span class="ml-1.5 text-[var(--km-text-muted)] truncate">— ${esc(d.error_message)}</span>` : ''}
            </div>
            <span class="text-[11px] font-mono text-[var(--km-text-muted)] shrink-0">${esc(formatRelativeTime(d.created_at))}</span>
          </div>
        `
          )
          .join('');
      } catch {}
    },
  };

  window.kmNotifications = kmNotifications;
  document.addEventListener('DOMContentLoaded', () => kmNotifications.init());
  document.addEventListener('km:pageloaded', () => kmNotifications.initPage());
})();
