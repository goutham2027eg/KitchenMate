/**
 * Kitchen Mate — Personalized User Notification Inbox, Bell Dropdown & Push Client
 */
(function () {
  const CATEGORY_LABELS = {
    expiry: 'Expiry',
    expired: 'Expired',
    inventory: 'Inventory',
    low_stock: 'Low Stock',
    shopping: 'Shopping',
    order: 'Orders',
    security: 'Security',
    announcement: 'Announcement',
    maya: 'Maya AI',
    medicine: 'Medicine',
    use_first: 'Use First',
    food_rescue: 'Food Rescue',
    recipes: 'Recipes',
    system: 'System',
  };

  const CATEGORY_TONES = {
    expiry: 'bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-500/30',
    expired: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/35',
    inventory: 'bg-slate-500/15 text-slate-700 dark:text-slate-300 border-slate-500/30',
    low_stock: 'bg-orange-500/15 text-orange-800 dark:text-orange-300 border-orange-500/30',
    shopping: 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 border-emerald-500/30',
    order: 'bg-teal-500/15 text-teal-800 dark:text-teal-300 border-teal-500/30',
    security: 'bg-rose-600/15 text-rose-700 dark:text-rose-300 border-rose-600/35',
    announcement: 'bg-indigo-500/15 text-indigo-800 dark:text-indigo-300 border-indigo-500/30',
    maya: 'bg-cyan-500/15 text-cyan-800 dark:text-cyan-300 border-cyan-500/30',
    medicine: 'bg-sky-500/15 text-sky-800 dark:text-sky-300 border-sky-500/30',
    use_first: 'bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-500/30',
    food_rescue: 'bg-teal-500/15 text-teal-800 dark:text-teal-300 border-teal-500/30',
    recipes: 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 border-emerald-500/30',
    system: 'bg-indigo-500/15 text-indigo-800 dark:text-indigo-300 border-indigo-500/30',
  };

  const CATEGORY_ICON_PATHS = {
    expiry: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
    expired: '<path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>',
    inventory: '<path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/>',
    low_stock: '<path d="M2 20h.01"/><path d="M7 20v-4"/><path d="M12 20v-8"/><path d="M17 20V8" opacity="0.3"/><path d="M22 4v16" opacity="0.2"/>',
    shopping: '<circle cx="8" cy="21" r="1"/><circle cx="19" cy="21" r="1"/><path d="M2.05 2.05h2l2.66 12.42a2 2 0 0 0 2 1.58h9.78a2 2 0 0 0 1.95-1.57l1.65-7.43H5.12"/>',
    order: '<path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z"/><path d="M3 6h18"/><path d="M16 10a4 4 0 0 1-8 0"/>',
    security: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="M12 8v4"/><path d="M12 16h.01"/>',
    announcement: '<path d="m3 11 18-5v12L3 14v-3z"/><path d="M11.6 16.8a3 3 0 1 1-5.8-1.6"/>',
    maya: '<path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" x2="12" y1="19" y2="22"/>',
    medicine: '<path d="m10.5 20.5 10-10a4.95 4.95 0 1 0-7-7l-10 10a4.95 4.95 0 1 0 7 7Z"/><path d="m8.5 8.5 7 7"/>',
    use_first: '<path d="M12 2v4"/><path d="m16.2 7.8 2.9-2.9"/><path d="M18 12h4"/><path d="m16.2 16.2 2.9 2.9"/><path d="M12 18v4"/><path d="m4.9 19.1 2.9-2.9"/><path d="M2 12h4"/><path d="m4.9 4.9 2.9 2.9"/>',
    food_rescue: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/>',
    recipes: '<path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/>',
    system: '<circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/>',
  };

  const PRIORITY_BADGES = {
    critical: { label: 'Critical', cls: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30' },
    high: { label: 'High', cls: 'bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-500/30' },
    normal: { label: 'Normal', cls: 'bg-[var(--km-surface-2)] text-[var(--km-text-muted)] border-[var(--border)]' },
    low: { label: 'Low', cls: 'bg-[var(--km-surface-2)] text-[var(--km-text-subtle)] border-[var(--border)]' },
  };

  function esc(v) {
    return window.escapeHtml ? window.escapeHtml(v) : String(v ?? '');
  }

  function safeUrl(raw) {
    const s = String(raw || '').trim();
    if (s.startsWith('/') && !s.startsWith('//')) return s;
    return '/notifications';
  }

  function getCategoryIcon(type, sizeCls = 'w-4 h-4') {
    const svgBody = CATEGORY_ICON_PATHS[type] || CATEGORY_ICON_PATHS.inventory;
    return `<svg class="${sizeCls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${svgBody}</svg>`;
  }

  function getDisplayType(n) {
    if (n?.type && CATEGORY_LABELS[n.type]) return n.type;
    if (n?.event_type === 'expiry.expired') return 'expired';
    if (n?.event_type === 'inventory.low_stock') return 'low_stock';
    return n?.category || 'inventory';
  }

  function formatRelativeTime(isoStr) {
    if (!isoStr) return '';
    const d = new Date(isoStr);
    if (Number.isNaN(d.getTime())) return '';
    const diffSec = Math.max(0, Math.floor((Date.now() - d.getTime()) / 1000));
    if (diffSec < 60) return 'Just now';
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
    if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
    if (diffSec < 7 * 86400) return `${Math.floor(diffSec / 86400)}d ago`;
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: d.getFullYear() !== new Date().getFullYear() ? 'numeric' : undefined });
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
    const target = safeUrl(url);
    if (window.kmSmoothRouter && target.startsWith('/')) {
      window.kmSmoothRouter.navigate(target, true);
    } else {
      window.location.href = target;
    }
  }

  const kmNotifications = {
    unreadCount: 0,
    counts: { all_count: 0, unread_count: 0, read_count: 0, important_count: 0 },
    dropdownOpen: false,
    historyFilter: {
      tab: 'all',
      category: 'all',
      priority: 'all',
      search: '',
      unreadOnly: false,
    },
    pagination: {
      page: 1,
      pageSize: 15,
      total: 0,
      totalPages: 1,
      hasMore: false,
    },
    prefsCache: null,
    seenIds: new Set(),
    searchDebounceTimer: null,
    pollingTimer: null,
    realtimeConnected: false,

    init() {
      this.bindBellControls();
      this.refreshUnreadCount();
      this.listenServiceWorkerMessages();
      this.listenAuthAndVisibility();
      this.initPage();
      this.startPollingFallback();
    },

    initPage() {
      this.bindBellControls();
      if (document.getElementById('kmNotificationsPage')) {
        const searchEl = document.getElementById('kmNotifSearchInput');
        if (searchEl) searchEl.value = this.historyFilter.search || '';
        const prioEl = document.getElementById('kmNotifPriorityFilter');
        if (prioEl) prioEl.value = this.historyFilter.priority || 'all';
        this.loadHistoryPage();
        this.loadMayaHistory();
      }
      if (document.getElementById('kmNotificationSettingsPage')) {
        this.loadSettingsPage();
      }
    },

    resetState() {
      this.seenIds.clear();
      this.prefsCache = null;
      this.pagination.page = 1;
      this.setCounts({ all_count: 0, unread_count: 0, read_count: 0, important_count: 0 });
    },

    refreshAll() {
      this.refreshUnreadCount();
      if (this.dropdownOpen) this.loadDropdownFeed();
      if (document.getElementById('kmNotificationsPage')) {
        this.loadHistoryPage();
        this.loadMayaHistory();
      }
      if (document.getElementById('kmNotificationSettingsPage')) {
        this.loadSettingsPage();
      }
    },

    listenAuthAndVisibility() {
      if (window.__kmNotifLifecycleBound) return;
      window.__kmNotifLifecycleBound = true;
      window.addEventListener('km:auth-changed', (ev) => {
        if (ev?.detail?.sessionEstablished) {
          this.refreshAll();
        }
      });
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden && !this.realtimeConnected) {
          this.refreshUnreadCount();
        }
      });
    },

    setRealtimeConnected(connected) {
      this.realtimeConnected = Boolean(connected);
      const banner = document.getElementById('kmNotifSyncBanner');
      if (banner) {
        banner.classList.toggle('hidden', this.realtimeConnected);
      }
    },

    startPollingFallback() {
      if (this.pollingTimer) return;
      // Lightweight fallback ONLY when SSE is disconnected and tab is visible
      this.pollingTimer = setInterval(() => {
        if (document.hidden || this.realtimeConnected) return;
        this.refreshUnreadCount();
        if (this.dropdownOpen) this.loadDropdownFeed();
      }, 45000);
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

    ringBell() {
      ['kmNotifBellBtn', 'kmNotifMobileBellBtn'].forEach((id) => {
        const btn = document.getElementById(id);
        const svg = btn?.querySelector('svg');
        if (!svg) return;
        svg.classList.remove('km-bell-ring');
        void svg.offsetWidth;
        svg.classList.add('km-bell-ring');
        setTimeout(() => svg.classList.remove('km-bell-ring'), 700);
      });
    },

    setCounts(counts) {
      if (!counts || typeof counts !== 'object') return;
      if (typeof counts.unread_count === 'number') this.setUnreadCount(counts.unread_count);
      if (typeof counts.all_count === 'number') this.counts.all_count = counts.all_count;
      if (typeof counts.read_count === 'number') this.counts.read_count = counts.read_count;
      if (typeof counts.important_count === 'number') this.counts.important_count = counts.important_count;

      const setTxt = (id, val) => {
        const el = document.getElementById(id);
        if (el) el.textContent = String(Math.max(0, Number(val) || 0));
      };
      setTxt('kmTabCountAll', this.counts.all_count);
      setTxt('kmTabCountUnread', this.counts.unread_count);
      setTxt('kmTabCountRead', this.counts.read_count);
      setTxt('kmTabCountImportant', this.counts.important_count);
    },

    setUnreadCount(count) {
      const num = Math.max(0, parseInt(count, 10) || 0);
      const grew = num > this.unreadCount;
      this.unreadCount = num;
      this.counts.unread_count = num;
      const badgeIds = ['kmNotifBadge', 'kmNotifMobileBadge', 'navNotifBadge', 'kmNotifDropdownCount'];
      badgeIds.forEach((id) => {
        const el = document.getElementById(id);
        if (!el) return;
        if (num > 0) {
          el.textContent = num > 99 ? '99+' : String(num);
          el.classList.remove('hidden');
          if (grew) {
            el.classList.remove('badge-pop');
            void el.offsetWidth;
            el.classList.add('badge-pop');
          }
        } else {
          el.textContent = '0';
          el.classList.add('hidden');
        }
      });
      const tabUnread = document.getElementById('kmTabCountUnread');
      if (tabUnread) tabUnread.textContent = String(num);
    },

    async refreshUnreadCount() {
      try {
        const res = await fetch('/api/notifications/unread-count', {
          headers: { Accept: 'application/json' },
        });
        if (res.status === 401) {
          this.setCounts({ all_count: 0, unread_count: 0, read_count: 0, important_count: 0 });
          return;
        }
        if (res.ok) {
          const data = await res.json();
          this.setCounts({
            all_count: data.all_count,
            unread_count: data.unread_count || 0,
            read_count: data.read_count,
            important_count: data.important_count,
          });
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
          <div class="h-14 rounded-xl bg-[var(--km-surface-2)] animate-pulse"></div>
          <div class="h-14 rounded-xl bg-[var(--km-surface-2)] animate-pulse"></div>
          <div class="h-14 rounded-xl bg-[var(--km-surface-2)] animate-pulse"></div>
        </div>
      `;

      try {
        const res = await fetch('/api/notifications?limit=12', {
          headers: { Accept: 'application/json' },
        });
        if (!res.ok) throw new Error(res.status === 401 ? 'Session required' : 'Failed to load');
        const data = await res.json();
        this.setCounts(data);
        const items = data.notifications || [];
        if (items.length === 0) {
          list.innerHTML = `
            <div class="px-4 py-10 text-center space-y-2">
              <div class="w-10 h-10 rounded-xl mx-auto bg-[var(--km-surface-2)] border border-[var(--border)] flex items-center justify-center text-[var(--km-primary)]">
                ${getCategoryIcon('announcement', 'w-5 h-5')}
              </div>
              <div class="text-sm font-semibold text-[var(--km-text)]">Your inbox is empty</div>
              <p class="text-xs text-[var(--km-text-muted)]">Expiry reminders, low-stock alerts, orders, Maya AI updates, and security alerts appear here.</p>
            </div>
          `;
          return;
        }
        // Deduplicate by id just in case
        const unique = [];
        const localSeen = new Set();
        for (const item of items) {
          if (!localSeen.has(item.id)) {
            localSeen.add(item.id);
            unique.push(item);
          }
        }
        list.innerHTML = unique.map((n) => this.renderDropdownItem(n)).join('');
      } catch (err) {
        list.innerHTML = `
          <div class="p-5 text-center space-y-2">
            <div class="text-xs text-rose-500 font-medium">Unable to load notifications (${esc(err?.message || 'error')}).</div>
            <button type="button" onclick="window.kmNotifications.loadDropdownFeed()" class="px-3 py-1.5 rounded-lg bg-[var(--km-surface-2)] border border-[var(--border)] text-xs font-semibold text-[var(--km-text)] hover:bg-[var(--km-surface-3)]">Retry</button>
          </div>
        `;
      }
    },

    renderDropdownItem(n) {
      const displayType = getDisplayType(n);
      const tone = CATEGORY_TONES[displayType] || CATEGORY_TONES.inventory;
      const catLabel = CATEGORY_LABELS[displayType] || displayType;
      const targetUrl = n.metadata?.product_deleted ? '/kitchen' : (n.action_url || '/notifications');
      const unreadDot = n.is_read
        ? ''
        : '<span class="w-2 h-2 rounded-full bg-[var(--km-primary)] shrink-0 mt-1.5" aria-label="Unread"></span>';
      return `
        <div class="group flex items-start gap-2.5 px-3.5 py-2.5 border-b border-[var(--border)] last:border-b-0 hover:bg-[var(--km-surface-2)]/70 transition-colors ${n.is_read ? 'opacity-75' : 'bg-[var(--km-primary)]/[0.04]'}">
          <div class="w-8 h-8 rounded-lg border ${tone} flex items-center justify-center shrink-0 mt-0.5">
            ${getCategoryIcon(displayType, 'w-3.5 h-3.5')}
          </div>
          <button type="button" onclick="window.kmNotifications.openNotification('${esc(n.id)}', '${esc(targetUrl)}')" class="flex-1 min-w-0 text-left space-y-0.5">
            <div class="flex items-center justify-between gap-2">
              <div class="flex items-center gap-1.5 min-w-0">
                <span class="text-[10px] font-bold uppercase tracking-wider text-[var(--km-text-muted)] truncate">${esc(catLabel)}</span>
                ${unreadDot}
              </div>
              <span class="text-[10px] font-mono text-[var(--km-text-muted)] shrink-0">${esc(formatRelativeTime(n.created_at))}</span>
            </div>
            <div class="text-xs ${n.is_read ? 'font-semibold' : 'font-bold'} text-[var(--km-text)] leading-snug truncate">${esc(n.title)}</div>
            <div class="text-[11px] text-[var(--km-text-muted)] line-clamp-2 leading-relaxed">${esc(n.message)}</div>
          </button>
          <div class="flex flex-col items-center gap-1 shrink-0">
            <button type="button" onclick="window.kmNotifications.deleteNotification('${esc(n.id)}')" class="p-1 rounded text-[var(--km-text-muted)] hover:text-rose-500 opacity-60 group-hover:opacity-100 transition-opacity" title="Delete notification" aria-label="Delete notification">
              <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
            </button>
          </div>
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
          method: 'PATCH',
          headers: { Accept: 'application/json' },
        });
        if (!res.ok) {
          if (!silent) window.showToast?.('Could not mark notification as read.', 'error');
          return;
        }
        const data = await res.json();
        this.setCounts(data);
        if (!silent) {
          if (this.dropdownOpen) this.loadDropdownFeed();
          if (document.getElementById('kmNotificationsPage')) this.loadHistoryPage();
        }
      } catch {
        if (!silent) window.showToast?.('Network error updating notification.', 'error');
      }
    },

    async markAsUnread(id, silent = false) {
      try {
        const res = await fetch(`/api/notifications/${encodeURIComponent(id)}/unread`, {
          method: 'PATCH',
          headers: { Accept: 'application/json' },
        });
        if (!res.ok) {
          if (!silent) window.showToast?.('Could not mark notification as unread.', 'error');
          return;
        }
        const data = await res.json();
        this.setCounts(data);
        if (!silent) {
          if (this.dropdownOpen) this.loadDropdownFeed();
          if (document.getElementById('kmNotificationsPage')) this.loadHistoryPage();
          window.showToast?.('Marked as unread.', 'info');
        }
      } catch {
        if (!silent) window.showToast?.('Network error updating notification.', 'error');
      }
    },

    async markAllRead(category = null) {
      try {
        const res = await fetch('/api/notifications/read-all', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify(category && category !== 'all' ? { category } : {}),
        });
        if (!res.ok) {
          window.showToast?.('Could not mark notifications as read.', 'error');
          return;
        }
        const data = await res.json();
        this.setCounts(data);
        if (this.dropdownOpen) this.loadDropdownFeed();
        if (document.getElementById('kmNotificationsPage')) this.loadHistoryPage();
        window.showToast?.(
          data.updated > 0 ? `Marked ${data.updated} notification${data.updated === 1 ? '' : 's'} as read.` : 'All notifications are already read.',
          'success'
        );
      } catch {
        window.showToast?.('Network error marking notifications read.', 'error');
      }
    },

    async deleteNotification(id) {
      try {
        const res = await fetch(`/api/notifications/${encodeURIComponent(id)}`, {
          method: 'DELETE',
          headers: { Accept: 'application/json' },
        });
        if (!res.ok) {
          window.showToast?.('Could not delete notification.', 'error');
          return;
        }
        const data = await res.json();
        this.seenIds.delete(id);
        this.setCounts(data);
        if (this.dropdownOpen) this.loadDropdownFeed();
        if (document.getElementById('kmNotificationsPage')) this.loadHistoryPage();
      } catch {
        window.showToast?.('Network error deleting notification.', 'error');
      }
    },

    async clearAllRead() {
      const confirmed = window.kmConfirm
        ? await window.kmConfirm(
            'Clear Read Notifications',
            'Remove all read notifications from your inbox? Unread notifications will remain untouched.',
            'Clear Read',
            'danger'
          )
        : true;
      if (!confirmed) return;

      try {
        const res = await fetch('/api/notifications/read', {
          method: 'DELETE',
          headers: { Accept: 'application/json' },
        });
        if (!res.ok) {
          window.showToast?.('Could not clear read notifications.', 'error');
          return;
        }
        const data = await res.json();
        this.setCounts(data);
        this.pagination.page = 1;
        if (this.dropdownOpen) this.loadDropdownFeed();
        if (document.getElementById('kmNotificationsPage')) this.loadHistoryPage();
        window.showToast?.(
          data.deleted_count > 0
            ? `Cleared ${data.deleted_count} read notification${data.deleted_count === 1 ? '' : 's'}.`
            : 'No read notifications to clear.',
          'success'
        );
      } catch {
        window.showToast?.('Network error clearing read notifications.', 'error');
      }
    },

    handleRealtimeNotification(data) {
      if (data?.id) {
        if (this.seenIds.has(data.id)) return;
        if (this.seenIds.size > 500) {
          const oldest = this.seenIds.values().next().value;
          if (oldest) this.seenIds.delete(oldest);
        }
        this.seenIds.add(data.id);
      }
      if (data && typeof data.unread_count === 'number') {
        this.setCounts(data);
      } else {
        this.refreshUnreadCount();
      }
      this.ringBell();
      if (this.dropdownOpen) this.loadDropdownFeed();
      if (document.getElementById('kmNotificationsPage')) this.loadHistoryPage();
    },

    handleRealtimeUpdate(data) {
      if (data && typeof data.unread_count === 'number') {
        this.setCounts(data);
      } else {
        this.refreshUnreadCount();
      }
      if (this.dropdownOpen) this.loadDropdownFeed();
      if (document.getElementById('kmNotificationsPage')) this.loadHistoryPage();
    },

    // ─── Personalized Inbox Page (/notifications) ────────────────────────────
    setInboxTab(tab) {
      const next = ['all', 'unread', 'read', 'important'].includes(tab) ? tab : 'all';
      this.historyFilter.tab = next;
      this.historyFilter.unreadOnly = next === 'unread';
      this.pagination.page = 1;
      this.loadHistoryPage();
    },

    setHistoryFilter(key, value) {
      this.historyFilter[key] = value;
      if (key === 'unreadOnly') {
        this.historyFilter.tab = value ? 'unread' : 'all';
      }
      this.pagination.page = 1;
      this.loadHistoryPage();
    },

    onSearchInput(val) {
      clearTimeout(this.searchDebounceTimer);
      this.searchDebounceTimer = setTimeout(() => {
        this.historyFilter.search = String(val || '').trim();
        this.pagination.page = 1;
        this.loadHistoryPage();
      }, 220);
    },

    goToPage(page) {
      const next = Math.max(1, Math.min(this.pagination.totalPages || 1, Number(page) || 1));
      if (next === this.pagination.page) return;
      this.pagination.page = next;
      this.loadHistoryPage();
      document.getElementById('kmNotificationsPage')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    },

    updateFilterActiveStates() {
      document.querySelectorAll('[data-notif-tab]').forEach((btn) => {
        const active = btn.getAttribute('data-notif-tab') === this.historyFilter.tab;
        btn.setAttribute('aria-selected', active ? 'true' : 'false');
        btn.className = active
          ? 'px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-2 bg-[var(--km-primary)] text-white transition-all whitespace-nowrap'
          : 'px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-2 bg-transparent text-[var(--km-text-muted)] hover:bg-[var(--km-surface-2)] hover:text-[var(--km-text)] transition-all whitespace-nowrap';
        const pill = btn.querySelector('span:last-child');
        if (pill) {
          pill.className = active
            ? 'px-1.5 py-0.5 rounded-md text-[10px] font-mono tabular-nums bg-white/20 text-white'
            : 'px-1.5 py-0.5 rounded-md text-[10px] font-mono tabular-nums bg-[var(--km-surface-2)] text-[var(--km-text-muted)]';
        }
      });

      document.querySelectorAll('[data-notif-cat]').forEach((btn) => {
        const active = btn.getAttribute('data-notif-cat') === this.historyFilter.category;
        btn.className = active
          ? 'px-3 py-1.5 rounded-lg text-xs font-semibold bg-[var(--km-primary)] text-white transition-colors whitespace-nowrap'
          : 'px-3 py-1.5 rounded-lg text-xs font-semibold bg-[var(--km-surface-2)] text-[var(--km-text-muted)] hover:text-[var(--km-text)] border border-[var(--border)] transition-colors whitespace-nowrap';
      });
    },

    async loadHistoryPage() {
      const container = document.getElementById('kmNotifHistoryGroups');
      if (!container) return;

      this.updateFilterActiveStates();

      container.innerHTML = `
        <div class="space-y-3" aria-label="Loading notifications">
          <div class="h-24 rounded-2xl bg-[var(--km-surface)] border border-[var(--border)] animate-pulse"></div>
          <div class="h-24 rounded-2xl bg-[var(--km-surface)] border border-[var(--border)] animate-pulse"></div>
          <div class="h-24 rounded-2xl bg-[var(--km-surface)] border border-[var(--border)] animate-pulse"></div>
        </div>
      `;

      try {
        const qs = new URLSearchParams({
          tab: this.historyFilter.tab || 'all',
          page: String(this.pagination.page || 1),
          page_size: String(this.pagination.pageSize || 15),
        });
        if (this.historyFilter.category && this.historyFilter.category !== 'all') {
          qs.set('category', this.historyFilter.category);
        }
        if (this.historyFilter.priority && this.historyFilter.priority !== 'all') {
          qs.set('priority', this.historyFilter.priority);
        }
        if (this.historyFilter.search) {
          qs.set('q', this.historyFilter.search);
        }

        const res = await fetch(`/api/notifications?${qs.toString()}`, {
          headers: { Accept: 'application/json' },
        });
        if (!res.ok) {
          throw new Error(res.status === 401 ? 'Please sign in or reload to access your inbox.' : 'Failed to load notifications.');
        }
        const data = await res.json();
        this.setCounts(data);

        this.pagination.page = Number(data.page || 1);
        this.pagination.pageSize = Number(data.page_size || this.pagination.pageSize);
        this.pagination.total = Number(data.total || 0);
        this.pagination.totalPages = Math.max(1, Number(data.total_pages || 1));
        this.pagination.hasMore = Boolean(data.has_more);

        const summaryEl = document.getElementById('kmNotifHistorySummary');
        if (summaryEl) {
          summaryEl.textContent = `${data.unread_count || 0} unread · ${data.important_count || 0} important · ${data.all_count || 0} total alerts`;
        }

        const clearReadBtn = document.getElementById('kmNotifClearReadBtn');
        if (clearReadBtn) {
          clearReadBtn.disabled = (data.read_count || 0) === 0;
          clearReadBtn.classList.toggle('opacity-50', (data.read_count || 0) === 0);
        }

        const groups = data.groups || { today: [], yesterday: [], earlier: [] };
        const renderedIds = new Set();
        const dedupeList = (arr) =>
          (arr || []).filter((item) => {
            if (renderedIds.has(item.id)) return false;
            renderedIds.add(item.id);
            this.seenIds.add(item.id);
            return true;
          });

        const sections = [
          { title: 'Today', items: dedupeList(groups.today) },
          { title: 'Yesterday', items: dedupeList(groups.yesterday) },
          { title: 'Earlier', items: dedupeList(groups.earlier) },
        ].filter((s) => s.items.length > 0);

        if (sections.length === 0) {
          const emptyMsg = this.historyFilter.tab === 'unread'
            ? 'No unread notifications. You are all caught up!'
            : this.historyFilter.tab === 'read'
            ? 'No read notifications yet.'
            : this.historyFilter.tab === 'important'
            ? 'No important alerts match this view.'
            : this.historyFilter.search || this.historyFilter.category !== 'all' || this.historyFilter.priority !== 'all'
            ? 'No notifications match your current filters.'
            : 'Your personal inbox is empty. Food expiry reminders, low-stock alerts, orders, and account security events will appear here.';

          container.innerHTML = `
            <div class="lak-panel p-10 text-center space-y-3">
              <div class="w-12 h-12 rounded-2xl mx-auto bg-[var(--km-surface-2)] border border-[var(--border)] flex items-center justify-center text-[var(--km-primary)]">
                ${getCategoryIcon('announcement', 'w-6 h-6')}
              </div>
              <h3 class="font-display font-bold text-base text-[var(--km-text)]">Nothing here right now</h3>
              <p class="text-xs text-[var(--km-text-muted)] max-w-md mx-auto leading-relaxed">${esc(emptyMsg)}</p>
              ${
                this.historyFilter.category !== 'all' || this.historyFilter.priority !== 'all' || this.historyFilter.search
                  ? '<button type="button" onclick="window.kmNotifications.resetFilters()" class="lak-btn-secondary text-xs mx-auto">Reset Filters</button>'
                  : ''
              }
            </div>
          `;
          this.renderPagination();
          return;
        }

        container.innerHTML = sections
          .map(
            (sec) => `
          <section class="space-y-2.5 tab-pane-transition">
            <h2 class="text-xs font-bold uppercase tracking-wider text-[var(--km-text-muted)] px-1">${esc(sec.title)} (${sec.items.length})</h2>
            <div class="space-y-2.5">
              ${sec.items.map((n) => this.renderHistoryCard(n)).join('')}
            </div>
          </section>
        `
          )
          .join('');

        this.renderPagination();
      } catch (err) {
        container.innerHTML = `
          <div class="lak-panel p-8 text-center space-y-3">
            <div class="text-sm font-bold text-rose-600 dark:text-rose-400">Unable to load your notifications</div>
            <p class="text-xs text-[var(--km-text-muted)]">${esc(err?.message || 'Please check your connection and try again.')}</p>
            <button type="button" onclick="window.kmNotifications.loadHistoryPage()" class="lak-btn-secondary text-xs mx-auto">Try Again</button>
          </div>
        `;
        const pagEl = document.getElementById('kmNotifPagination');
        if (pagEl) pagEl.classList.add('hidden');
      }
    },

    resetFilters() {
      this.historyFilter.category = 'all';
      this.historyFilter.priority = 'all';
      this.historyFilter.search = '';
      this.pagination.page = 1;
      const searchEl = document.getElementById('kmNotifSearchInput');
      if (searchEl) searchEl.value = '';
      const prioEl = document.getElementById('kmNotifPriorityFilter');
      if (prioEl) prioEl.value = 'all';
      this.loadHistoryPage();
    },

    renderPagination() {
      const wrap = document.getElementById('kmNotifPagination');
      const summary = document.getElementById('kmNotifPageSummary');
      const indicator = document.getElementById('kmNotifPageIndicator');
      const prevBtn = document.getElementById('kmNotifPrevPage');
      const nextBtn = document.getElementById('kmNotifNextPage');
      if (!wrap) return;

      const total = this.pagination.total;
      if (total <= this.pagination.pageSize) {
        wrap.classList.add('hidden');
        return;
      }

      wrap.classList.remove('hidden');
      const start = (this.pagination.page - 1) * this.pagination.pageSize + 1;
      const end = Math.min(total, this.pagination.page * this.pagination.pageSize);
      if (summary) summary.textContent = `Showing ${start}–${end} of ${total} notifications`;
      if (indicator) indicator.textContent = `Page ${this.pagination.page} / ${this.pagination.totalPages}`;
      if (prevBtn) prevBtn.disabled = this.pagination.page <= 1;
      if (nextBtn) nextBtn.disabled = !this.pagination.hasMore;
    },

    renderHistoryCard(n) {
      const displayType = getDisplayType(n);
      const tone = CATEGORY_TONES[displayType] || CATEGORY_TONES.inventory;
      const catLabel = CATEGORY_LABELS[displayType] || displayType;
      const prio = PRIORITY_BADGES[n.priority] || PRIORITY_BADGES.normal;
      const productDeleted = Boolean(n.metadata?.product_deleted);
      const targetUrl = productDeleted ? '/kitchen' : (n.action_url || '/kitchen');
      const actionLabel = productDeleted ? 'View Kitchen' : (n.action_label || 'Open');

      return `
        <article data-notif-id="${esc(n.id)}" class="km-notif-card lak-panel p-4 flex flex-col md:flex-row md:items-center justify-between gap-3.5 ${n.is_read ? 'opacity-80 bg-[var(--km-surface)]' : 'border-l-4 border-l-[var(--km-primary)] bg-[var(--km-surface)] ring-1 ring-[var(--km-primary)]/10'}">
          <div class="flex items-start gap-3 flex-1 min-w-0">
            <div class="w-10 h-10 rounded-xl border ${tone} flex items-center justify-center shrink-0 mt-0.5" aria-hidden="true">
              ${getCategoryIcon(displayType, 'w-4 h-4')}
            </div>

            <button type="button" onclick="window.kmNotifications.openNotification('${esc(n.id)}', '${esc(targetUrl)}')" class="flex-1 text-left space-y-1.5 min-w-0">
              <div class="flex flex-wrap items-center gap-1.5">
                <span class="px-2 py-0.5 rounded-md text-[10px] font-bold uppercase tracking-wider border ${tone}">${esc(catLabel)}</span>
                <span class="px-1.5 py-0.5 rounded-md text-[10px] font-semibold uppercase tracking-wider border ${prio.cls}">${esc(prio.label)}</span>
                ${!n.is_read ? '<span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-[var(--km-primary)]/12 text-[var(--km-primary)] text-[10px] font-bold"><span class="w-1.5 h-1.5 rounded-full bg-[var(--km-primary)]"></span>Unread</span>' : ''}
                ${n.is_important ? '<span class="px-1.5 py-0.5 rounded-md bg-amber-500/15 text-amber-800 dark:text-amber-300 text-[10px] font-bold">Important</span>' : ''}
                ${productDeleted ? '<span class="px-1.5 py-0.5 rounded-md bg-slate-500/15 text-[var(--km-text-muted)] text-[10px] font-medium">Product removed</span>' : ''}
                <span class="text-[11px] font-mono text-[var(--km-text-muted)]">${esc(formatRelativeTime(n.created_at))}</span>
              </div>
              <h3 class="text-sm ${n.is_read ? 'font-semibold text-[var(--km-text)]' : 'font-bold text-[var(--km-text)]'} leading-snug">${esc(n.title)}</h3>
              <p class="text-xs text-[var(--km-text-muted)] leading-relaxed">${esc(n.message)}</p>
            </button>
          </div>

          <div class="flex flex-wrap items-center gap-1.5 shrink-0 self-end md:self-center">
            <button type="button" onclick="window.kmNotifications.openNotification('${esc(n.id)}', '${esc(targetUrl)}')" class="px-3 py-1.5 rounded-lg bg-[var(--km-surface-2)] hover:bg-[var(--km-surface-3)] border border-[var(--border)] text-xs font-semibold text-[var(--km-text)] whitespace-nowrap transition-colors">
              ${esc(actionLabel)}
            </button>
            ${
              n.is_read
                ? `<button type="button" onclick="window.kmNotifications.markAsUnread('${esc(n.id)}')" class="px-2.5 py-1.5 rounded-lg bg-[var(--km-surface-2)] hover:bg-[var(--km-surface-3)] border border-[var(--border)] text-xs font-semibold text-[var(--km-text-muted)] hover:text-[var(--km-text)] whitespace-nowrap transition-colors">Mark Unread</button>`
                : `<button type="button" onclick="window.kmNotifications.markAsRead('${esc(n.id)}')" class="px-2.5 py-1.5 rounded-lg bg-[var(--km-primary)]/12 hover:bg-[var(--km-primary)]/20 text-[var(--km-primary)] text-xs font-semibold whitespace-nowrap transition-colors">Mark Read</button>`
            }
            <button type="button" onclick="window.kmNotifications.deleteNotification('${esc(n.id)}')" class="p-1.5 rounded-lg bg-[var(--km-surface-2)] hover:bg-rose-500/15 text-[var(--km-text-muted)] hover:text-rose-500 border border-[var(--border)] transition-colors" title="Delete notification" aria-label="Delete notification">
              <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
            </button>
          </div>
        </article>
      `;
    },

    // ─── Notification Settings Page (/notifications/settings) ────────────────
    async loadSettingsPage() {
      try {
        const res = await fetch('/api/notifications/preferences', {
          headers: { Accept: 'application/json' },
        });
        if (!res.ok) throw new Error('Failed to fetch preferences');
        const data = await res.json();
        this.prefsCache = data.preferences;
        this.renderSettingsForm(data);
        this.refreshGmailApiUiState(data.providers?.gmail_api);
        this.refreshGmailSmtpUiState(data.providers?.gmail_smtp);
        this.handleGmailOAuthReturnParams();
        this.refreshPushUiState(data.providers?.push, data.subscriptions || []);
        this.loadQueueStatus();
        this.loadMayaHistory();
      } catch {
        window.showToast?.('Failed to load notification settings.', 'error');
      }
    },

    handleGmailOAuthReturnParams() {
      const params = new URLSearchParams(window.location.search);
      const outcome = params.get('gmail_oauth');
      if (!outcome) return;
      const reason = params.get('reason') || '';
      if (outcome === 'connected') {
        window.showToast?.('Gmail notifications connected using your Google account!', 'success');
      } else if (outcome === 'denied') {
        window.showToast?.(reason || 'Gmail permission declined. Your Google Sign-In remains active.', 'warning');
      } else if (outcome === 'mismatch') {
        window.showToast?.(reason || 'Please authorize the same Google account you are signed in with.', 'warning');
      } else {
        window.showToast?.(reason || 'Could not complete Gmail connection. Please try again.', 'error');
      }
      params.delete('gmail_oauth');
      params.delete('reason');
      const next = window.location.pathname + (params.toString() ? '?' + params.toString() : '');
      window.history.replaceState({}, '', next);
    },

    refreshGmailApiUiState(api) {
      const badge = document.getElementById('gmailApiStatusBadge');
      const text = document.getElementById('gmailApiStatusText');
      const emailEl = document.getElementById('gmailApiEmail');
      const hintEl = document.getElementById('gmailApiClientHint');
      const quotaText = document.getElementById('gmailApiQuotaText');
      const quotaBar = document.getElementById('gmailApiQuotaBar');
      const errBox = document.getElementById('gmailApiErrorBox');
      const setupHint = document.getElementById('gmailApiSetupHint');
      const connectBtn = document.getElementById('connectGmailApiBtn');
      const testBtn = document.getElementById('testGmailApiBtn');
      const disconnectBtn = document.getElementById('disconnectGmailApiBtn');
      const quickToggle = document.getElementById('gmailApiQuickEnableToggle');
      if (!badge || !text) return;

      const st = api?.status || 'not_configured';
      const quota = api?.quota || { sent_today: 0, daily_limit: 100 };
      const pct = Math.min(100, Math.round((Number(quota.sent_today || 0) / Math.max(1, Number(quota.daily_limit || 100))) * 100));

      if (quotaText) quotaText.textContent = `${Number(quota.sent_today || 0)} / ${Number(quota.daily_limit || 100)} today`;
      if (quotaBar) quotaBar.style.width = `${pct}%`;
      if (emailEl) emailEl.textContent = api?.gmail_email || (api?.auth_required ? 'Sign in with Google first' : 'Not connected');
      if (hintEl) {
        const reuseNote = api?.reuses_google_signin_client ? 'Reuses Google Sign-In client' : 'Custom OAuth client';
        hintEl.textContent = `${reuseNote} · Scope: gmail.send`;
      }
      if (quickToggle) {
        quickToggle.checked = Boolean(document.getElementById('prefEmailEnabled')?.checked);
      }

      if (connectBtn) connectBtn.classList.remove('hidden');
      if (testBtn) testBtn.classList.add('hidden');
      if (disconnectBtn) disconnectBtn.classList.add('hidden');
      errBox?.classList.add('hidden');
      setupHint?.classList.add('hidden');

      if (api?.auth_required) {
        badge.textContent = 'Sign In Required';
        badge.className = 'px-2 py-0.5 rounded text-[11px] font-bold bg-amber-500/15 text-amber-800 dark:text-amber-300';
        text.textContent = 'Use the existing "Sign in with Google" button in the sidebar first, then authorize Gmail send access here.';
        if (connectBtn) {
          connectBtn.textContent = 'Connect Gmail';
          connectBtn.disabled = false;
        }
        return;
      }

      if (!api?.configured) {
        badge.textContent = 'Server Setup Needed';
        badge.className = 'px-2 py-0.5 rounded text-[11px] font-bold bg-slate-500/15 text-[var(--km-text-muted)]';
        text.textContent = 'Reuses your existing Google OAuth Client ID automatically. Add the server secret below to enable one-click Gmail authorization.';
        if (connectBtn) {
          connectBtn.textContent = 'Connect Gmail';
          connectBtn.disabled = true;
          connectBtn.classList.add('opacity-60');
        }
        if (setupHint) {
          const missing = (api?.missing_env_keys || ['GOOGLE_OAUTH_CLIENT_SECRET']).join(', ');
          setupHint.textContent = `Set ${missing} in backend environment variables (server-side only). Register redirect URI in Google Cloud Console: ${api?.redirect_uri || (window.location.origin + '/api/notifications/gmail/callback')}`;
          setupHint.classList.remove('hidden');
        }
        return;
      }

      if (connectBtn) {
        connectBtn.disabled = false;
        connectBtn.classList.remove('opacity-60');
      }

      if (st === 'connected') {
        badge.textContent = 'Gmail API: Connected';
        badge.className = 'px-2 py-0.5 rounded text-[11px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300';
        const verifiedNote = api?.last_verified_at ? ` · Verified ${formatRelativeTime(api.last_verified_at)}` : '';
        text.textContent = `Sending alerts via Gmail API as ${api?.gmail_email || 'your Google account'}${verifiedNote}.`;
        if (connectBtn) connectBtn.classList.add('hidden');
        if (testBtn) testBtn.classList.remove('hidden');
        if (disconnectBtn) disconnectBtn.classList.remove('hidden');
      } else if (st === 'revoked' || st === 'expired' || st === 'error') {
        badge.textContent = st === 'revoked' ? 'Reconnect Required' : st === 'expired' ? 'Token Expired' : 'Authorization Error';
        badge.className = 'px-2 py-0.5 rounded text-[11px] font-bold bg-rose-500/15 text-rose-700 dark:text-rose-300';
        text.textContent = 'Your Gmail sending permission needs attention. Your Google Sign-In remains active.';
        if (connectBtn) connectBtn.textContent = 'Reconnect Gmail';
        if (disconnectBtn) disconnectBtn.classList.remove('hidden');
        if (errBox) {
          errBox.textContent = api?.last_error || 'Gmail authorization error. Reconnect to resume email notifications.';
          errBox.classList.remove('hidden');
        }
      } else {
        badge.textContent = 'Not Connected';
        badge.className = 'px-2 py-0.5 rounded text-[11px] font-bold bg-slate-500/15 text-[var(--km-text-muted)]';
        text.textContent = 'Authorize send-only Gmail access using your existing Google account without creating another login.';
        if (connectBtn) connectBtn.textContent = 'Connect Gmail';
      }
    },

    async connectGmailApi() {
      try {
        const res = await fetch('/api/notifications/gmail/connect?json=1', {
          headers: { Accept: 'application/json' },
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.auth_url) {
          if (data.gmail_api) this.refreshGmailApiUiState(data.gmail_api);
          window.showToast?.(data.error || 'Could not start Gmail authorization.', res.status === 401 ? 'warning' : 'error');
          return;
        }
        window.location.assign(data.auth_url);
      } catch (err) {
        window.showToast?.(err.message || 'Unable to start Gmail authorization.', 'error');
      }
    },

    async sendGmailApiTest() {
      const btn = document.getElementById('testGmailApiBtn');
      const outEl = document.getElementById('notifTestResultBox');
      if (btn) { btn.disabled = true; btn.textContent = 'Sending...'; }
      if (outEl) {
        outEl.classList.remove('hidden');
        outEl.textContent = 'Sending test email via Gmail API...';
      }
      try {
        const res = await fetch('/api/notifications/gmail/oauth/test', { method: 'POST' });
        const data = await res.json().catch(() => ({}));
        if (data.gmail_api) this.refreshGmailApiUiState(data.gmail_api);
        if (!res.ok || !data.success) {
          const msg = data.error || 'Gmail API test email failed.';
          if (outEl) outEl.textContent = `gmail_api: failed (${msg})`;
          window.showToast?.(msg, 'error');
          return;
        }
        if (outEl) outEl.textContent = `gmail_api: sent from ${data.from} to ${data.to}`;
        window.showToast?.(`Test email sent via Gmail API to ${data.to}!`, 'success');
      } catch (err) {
        window.showToast?.(err.message || 'Gmail API test error', 'error');
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = 'Send Test Email'; }
      }
    },

    async disconnectGmailApi() {
      const ok = window.kmConfirm
        ? await window.kmConfirm(
            'Disconnect Gmail Notifications',
            'Revoke Kitchen Mate’s Gmail sending permission? Your Google Sign-In account will remain signed in.',
            'Disconnect Gmail',
            'danger'
          )
        : true;
      if (!ok) return;
      try {
        const res = await fetch('/api/notifications/gmail/oauth/disconnect', { method: 'POST' });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Failed to disconnect Gmail.');
        if (data.gmail_api) this.refreshGmailApiUiState(data.gmail_api);
        if (data.preferences) {
          const modeEl = document.getElementById('prefEmailSenderMode');
          if (modeEl && data.preferences.email_sender_mode) {
            modeEl.value = String(data.preferences.email_sender_mode);
          }
          const emailToggle = document.getElementById('prefEmailEnabled');
          const quickToggle = document.getElementById('gmailApiQuickEnableToggle');
          if (emailToggle) emailToggle.checked = Boolean(data.preferences.email_enabled && !data.preferences.email_unsubscribed);
          if (quickToggle) quickToggle.checked = Boolean(data.preferences.email_enabled && !data.preferences.email_unsubscribed);
        }
        window.showToast?.('Gmail notifications disconnected. Google Sign-In remains active.', 'info');
      } catch (err) {
        window.showToast?.(err.message || 'Could not disconnect Gmail.', 'error');
      }
    },

    refreshGmailSmtpUiState(smtp) {
      const badge = document.getElementById('gmailSmtpStatusBadge');
      const text = document.getElementById('gmailSmtpStatusText');
      const senderEl = document.getElementById('gmailSmtpSenderEmail');
      const infoEl = document.getElementById('gmailSmtpEndpointInfo');
      const errBox = document.getElementById('gmailSmtpErrorBox');
      const hint = document.getElementById('gmailSmtpConfigHint');
      const mpBadge = document.getElementById('mailpitStatusBadge');
      const mpText = document.getElementById('mailpitStatusText');
      if (!badge || !text) return;

      const st = smtp?.status || 'not_configured';
      const proto = smtp?.secure ? 'SSL/TLS' : 'STARTTLS';
      if (senderEl) {
        senderEl.textContent = smtp?.sender_email || smtp?.from || 'Not set';
      }
      if (infoEl) {
        infoEl.textContent = `${smtp?.host || 'smtp.gmail.com'}:${smtp?.port || 587} · ${proto} (App Password stays server-side)`;
      }

      if (st === 'connected') {
        badge.textContent = 'Gmail SMTP: Connected';
        badge.className = 'px-2 py-0.5 rounded text-[11px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300';
        const verifiedNote = smtp?.last_verified_at ? ` · Verified ${formatRelativeTime(smtp.last_verified_at)}` : '';
        text.textContent = `Ready to send emails from ${smtp?.sender_email || smtp?.from} via ${smtp?.host}:${smtp?.port} (${proto})${verifiedNote}.`;
        errBox?.classList.add('hidden');
        hint?.classList.add('hidden');
      } else if (st === 'error') {
        badge.textContent = 'Gmail SMTP: Error';
        badge.className = 'px-2 py-0.5 rounded text-[11px] font-bold bg-rose-500/15 text-rose-700 dark:text-rose-300';
        text.textContent = 'Credentials are set, but the SMTP handshake failed. Check connection error details below.';
        if (errBox) {
          errBox.textContent = smtp?.last_error || 'Unable to verify Gmail SMTP connection. Verify EMAIL_USER and Google App Password (EMAIL_PASS).';
          errBox.classList.remove('hidden');
        }
        hint?.classList.add('hidden');
      } else {
        badge.textContent = 'Gmail SMTP: Not Configured';
        badge.className = 'px-2 py-0.5 rounded text-[11px] font-bold bg-slate-500/15 text-[var(--km-text-muted)]';
        text.textContent = 'Set EMAIL_USER and EMAIL_PASS (Google App Password) in backend .env to enable free Gmail SMTP.';
        errBox?.classList.add('hidden');
        if (hint) {
          const keys = (smtp?.missing_env_keys || ['EMAIL_USER', 'EMAIL_PASS']).join(', ');
          hint.textContent = `Missing server environment variable(s): ${keys}. Mailpit remains available for local development.`;
          hint.classList.remove('hidden');
        }
      }

      if (mpBadge && mpText) {
        const mp = smtp?.mailpit;
        if (!mp || !mp.configured) {
          mpBadge.textContent = 'Disabled';
          mpBadge.className = 'px-1.5 py-0.5 rounded text-[10px] font-bold bg-slate-500/15 text-[var(--km-text-muted)]';
          mpText.textContent = 'Mailpit not configured.';
        } else if (mp.reachable) {
          mpBadge.textContent = 'Running';
          mpBadge.className = 'px-1.5 py-0.5 rounded text-[10px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300';
          mpText.textContent = mp.detail || `Running at ${mp.host}:${mp.port}.`;
        } else {
          mpBadge.textContent = 'Offline';
          mpBadge.className = 'px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-500/15 text-amber-700 dark:text-amber-300';
          mpText.textContent = mp.detail || `Configured at ${mp.host}:${mp.port}, not reachable.`;
        }
      }
    },

    async refreshGmailSmtpStatus(verifyLive = true) {
      const btn = document.getElementById('verifyGmailSmtpBtn');
      if (btn) btn.textContent = 'Checking...';
      try {
        const res = await fetch(`/api/notifications/gmail/status${verifyLive ? '?verify=1' : ''}`, {
          headers: { Accept: 'application/json' },
        });
        const data = await res.json();
        if (data.gmail_smtp) {
          this.refreshGmailSmtpUiState(data.gmail_smtp);
          if (verifyLive) {
            window.showToast?.(
              data.gmail_smtp.status === 'connected'
                ? 'Gmail SMTP connection verified!'
                : data.gmail_smtp.status === 'error'
                ? `Gmail SMTP error: ${data.gmail_smtp.last_error || 'check credentials'}`
                : 'Gmail SMTP is not configured yet.',
              data.gmail_smtp.status === 'connected' ? 'success' : 'warning'
            );
          }
        }
      } catch (err) {
        window.showToast?.(err.message || 'Unable to verify Gmail SMTP status.', 'error');
      } finally {
        if (btn) btn.textContent = 'Verify Connection';
      }
    },

    async sendGmailSmtpTest() {
      const outEl = document.getElementById('notifTestResultBox');
      if (outEl) {
        outEl.classList.remove('hidden');
        outEl.textContent = 'Sending test email via Gmail SMTP...';
      }
      try {
        const res = await fetch('/api/notifications/gmail/test', { method: 'POST' });
        const data = await res.json();
        if (data.gmail_smtp) this.refreshGmailSmtpUiState(data.gmail_smtp);
        if (!res.ok || !data.success) {
          const msg = data.error || 'Gmail SMTP test email failed.';
          if (outEl) outEl.textContent = `gmail_smtp: failed (${msg})`;
          window.showToast?.(msg, 'error');
          return;
        }
        if (outEl) outEl.textContent = `gmail_smtp: sent from ${data.from} to ${data.to}`;
        window.showToast?.(`Test email sent via ${data.from}!`, 'success');
      } catch (err) {
        window.showToast?.(err.message || 'Gmail SMTP test error', 'error');
      }
    },

    async sendCustomRecipientOtp() {
      const email = document.getElementById('prefCustomRecipient')?.value?.trim();
      if (!email) {
        window.showToast?.('Enter a recipient email address first.', 'warning');
        return;
      }
      try {
        const res = await fetch('/api/notifications/recipient/otp/send', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Could not send OTP');
        document.getElementById('customRecipientOtpBox')?.classList.remove('hidden');
        const st = document.getElementById('customRecipientStatus');
        if (st) st.textContent = `OTP sent (${data.delivery_status}). Enter the 6-digit code to verify ${email}.`;
        window.showToast?.('Verification OTP sent.', 'success');
      } catch (err) {
        window.showToast?.(err.message || 'OTP send failed', 'error');
      }
    },

    async verifyCustomRecipientOtp() {
      const email = document.getElementById('prefCustomRecipient')?.value?.trim();
      const code = document.getElementById('customRecipientOtpInput')?.value?.trim();
      if (!email || !code) {
        window.showToast?.('Enter both email and 6-digit OTP code.', 'warning');
        return;
      }
      try {
        const res = await fetch('/api/notifications/recipient/otp/verify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, code }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Verification failed');
        document.getElementById('customRecipientOtpBox')?.classList.add('hidden');
        window.showToast?.('Custom notification recipient verified!', 'success');
        this.loadSettingsPage();
      } catch (err) {
        window.showToast?.(err.message || 'OTP verification failed', 'error');
      }
    },

    async toggleMayaMute() {
      const cb = document.getElementById('prefMayaMuted');
      const next = cb ? !cb.checked : true;
      if (cb) cb.checked = next;
      const btn = document.getElementById('toggleMayaMuteBtn');
      if (btn) btn.textContent = next ? 'Unmute Maya Alerts' : 'Mute Maya Alerts';
      try {
        const res = await fetch('/api/notifications/preferences', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ maya_muted: next }),
        });
        if (res.ok) {
          window.showToast?.(next ? 'Maya voice alerts muted.' : 'Maya voice alerts unmuted.', 'info');
        }
      } catch {}
    },

    async loadMayaHistory() {
      const box = document.getElementById('mayaAnnouncementHistory');
      if (!box) return;
      try {
        const res = await fetch('/api/notifications/maya/history?limit=15');
        if (!res.ok) throw new Error('failed');
        const data = await res.json();
        const rows = data.announcements || [];
        if (rows.length === 0) {
          box.innerHTML = '<div class="text-xs text-[var(--km-text-muted)]">No voice announcements recorded yet.</div>';
          return;
        }
        box.innerHTML = rows
          .map(
            (r) => `
          <div class="flex items-start justify-between gap-2 py-2 border-b border-[var(--border)] last:border-b-0">
            <div class="min-w-0">
              <div class="text-xs text-[var(--km-text)] font-medium">${esc(r.spoken_text)}</div>
              <div class="text-[10px] text-[var(--km-text-muted)] uppercase mt-0.5">${esc(r.language)} · ${esc(r.status)}</div>
            </div>
            <span class="text-[10px] font-mono text-[var(--km-text-muted)] shrink-0">${esc(formatRelativeTime(r.announced_at || r.created_at))}</span>
          </div>
        `
          )
          .join('');
      } catch {
        box.innerHTML = '<div class="text-xs text-rose-500">Could not load Maya announcement history.</div>';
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
      setChecked('prefGeneralEnabled', prefs.general_enabled !== false && prefs.in_app_enabled);
      setChecked('prefExpiryRemindersEnabled', prefs.expiry_reminders_enabled !== false);
      setChecked('prefLowStockAlertsEnabled', prefs.low_stock_alerts_enabled !== false);
      setChecked('prefInventoryNotificationsEnabled', prefs.inventory_notifications_enabled !== false);
      setVal('prefPostExpiryPolicy', prefs.post_expiry_policy || 'once');

      setChecked('prefPushEnabled', prefs.push_enabled);
      setChecked('prefEmailEnabled', prefs.email_enabled && !prefs.email_unsubscribed);
      setChecked('gmailApiQuickEnableToggle', prefs.email_enabled && !prefs.email_unsubscribed);
      setChecked('prefMayaEnabled', prefs.maya_enabled !== false);
      setChecked('prefMayaMuted', Boolean(prefs.maya_muted));
      setVal('prefMayaLanguage', prefs.maya_language || 'auto');
      setVal('prefEmailSenderMode', prefs.email_sender_mode || 'auto');
      setVal('prefCustomRecipient', prefs.custom_recipient_email || '');

      const muteBtn = document.getElementById('toggleMayaMuteBtn');
      if (muteBtn) muteBtn.textContent = prefs.maya_muted ? 'Unmute Maya Alerts' : 'Mute Maya Alerts';
      const customSt = document.getElementById('customRecipientStatus');
      if (customSt) {
        if (!prefs.custom_recipient_email) {
          customSt.textContent = 'Default recipient is your verified account email.';
        } else if (prefs.custom_recipient_verified) {
          customSt.textContent = `Verified custom recipient: ${prefs.custom_recipient_email}`;
        } else {
          customSt.textContent = `Pending OTP verification for ${prefs.custom_recipient_email}`;
        }
      }
      setVal('prefEmailInput', prefs.email || '');
      setVal('prefFrequencyMode', prefs.frequency_mode);
      setVal('prefDigestHour', String(prefs.daily_digest_hour ?? 8));
      setVal('prefTimezone', prefs.preferred_timezone || 'Asia/Kolkata');
      setChecked('prefQuietEnabled', prefs.quiet_hours_enabled);
      setVal('prefQuietStart', prefs.quiet_hours_start || '22:00');
      setVal('prefQuietEnd', prefs.quiet_hours_end || '07:00');

      const importantWrap = document.getElementById('prefImportantCategories');
      if (importantWrap) {
        const selectedImportant = new Set(
          Array.isArray(prefs.important_categories)
            ? prefs.important_categories
            : ['expiry', 'expired', 'low_stock', 'medicine', 'security']
        );
        importantWrap.innerHTML = Object.keys(CATEGORY_LABELS)
          .map((cat) => {
            const isSec = cat === 'security';
            const checked = isSec || selectedImportant.has(cat);
            return `
              <label class="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-[var(--km-surface-2)] border border-[var(--border)] text-xs font-semibold text-[var(--km-text)] cursor-pointer select-none">
                <input type="checkbox" data-important-cat="${esc(cat)}" class="w-3.5 h-3.5 accent-[var(--km-primary)]" ${checked ? 'checked' : ''} ${isSec ? 'disabled' : ''}>
                <span>${esc(CATEGORY_LABELS[cat])}</span>
                ${isSec ? '<span class="text-[10px] text-rose-500 font-bold">Locked</span>' : ''}
              </label>
            `;
          })
          .join('');
      }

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
            const c = prefs.categories[cat] || { in_app: true, push: true, email: true, maya: false };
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
                <td class="py-3 px-2 text-center">
                  <input type="checkbox" data-cat="${esc(cat)}" data-chan="email" class="w-4 h-4 accent-[var(--km-primary)]" ${c.email ? 'checked' : ''} ${isSecurity ? 'disabled' : ''}>
                </td>
                <td class="py-3 pl-2 text-center">
                  <input type="checkbox" data-cat="${esc(cat)}" data-chan="maya" class="w-4 h-4 accent-[var(--km-primary)]" ${c.maya ? 'checked' : ''}>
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

      // Keep top-level shorthand policy toggles synchronized with the category matrix
      const expiryEnabled = Boolean(document.getElementById('prefExpiryRemindersEnabled')?.checked);
      const lowStockEnabled = Boolean(document.getElementById('prefLowStockAlertsEnabled')?.checked);
      const inventoryEnabled = Boolean(document.getElementById('prefInventoryNotificationsEnabled')?.checked);
      if (categories.expiry) categories.expiry.in_app = expiryEnabled;
      if (categories.expired) categories.expired.in_app = expiryEnabled;
      if (categories.low_stock) categories.low_stock.in_app = lowStockEnabled;
      if (categories.inventory) categories.inventory.in_app = inventoryEnabled;

      const importantCategories = ['security'];
      document.querySelectorAll('#prefImportantCategories input[data-important-cat]').forEach((cb) => {
        const cat = cb.getAttribute('data-important-cat');
        if (cb.checked && cat && !importantCategories.includes(cat)) {
          importantCategories.push(cat);
        }
      });

      const generalEnabled = Boolean(document.getElementById('prefGeneralEnabled')?.checked);
      const inAppChecked = Boolean(document.getElementById('prefInAppEnabled')?.checked);

      const payload = {
        in_app_enabled: generalEnabled && inAppChecked,
        general_enabled: generalEnabled && inAppChecked,
        expiry_reminders_enabled: expiryEnabled,
        low_stock_alerts_enabled: lowStockEnabled,
        inventory_notifications_enabled: inventoryEnabled,
        post_expiry_policy: document.getElementById('prefPostExpiryPolicy')?.value || 'once',
        important_categories: importantCategories,
        push_enabled: Boolean(document.getElementById('prefPushEnabled')?.checked),
        email_enabled: Boolean(document.getElementById('prefEmailEnabled')?.checked),
        maya_enabled: Boolean(document.getElementById('prefMayaEnabled')?.checked),
        maya_muted: Boolean(document.getElementById('prefMayaMuted')?.checked),
        maya_language: document.getElementById('prefMayaLanguage')?.value || 'auto',
        email_sender_mode: document.getElementById('prefEmailSenderMode')?.value || 'auto',
        custom_recipient_email: document.getElementById('prefCustomRecipient')?.value?.trim() || null,
        email: document.getElementById('prefEmailInput')?.value?.trim() || null,
        frequency_mode: document.getElementById('prefFrequencyMode')?.value || 'immediate',
        daily_digest_hour: Number(document.getElementById('prefDigestHour')?.value || 8),
        preferred_timezone: document.getElementById('prefTimezone')?.value?.trim() || 'Asia/Kolkata',
        quiet_hours_enabled: Boolean(document.getElementById('prefQuietEnabled')?.checked),
        quiet_hours_start: document.getElementById('prefQuietStart')?.value || '22:00',
        quiet_hours_end: document.getElementById('prefQuietEnd')?.value || '07:00',
        categories,
      };

      try {
        const res = await fetch('/api/notifications/preferences', {
          method: 'PATCH',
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
        this.loadMayaHistory();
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
