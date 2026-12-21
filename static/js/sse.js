/**
 * Kitchen Mate v2 - Server-Sent Events (SSE) Client
 * Handles real-time multi-tab synchronization, connection status dot,
 * live notifications, and automated expiry alerts.
 */

class SSEClient {
  constructor() {
    this.eventSource = null;
    this.reconnectTimeout = null;
    this.reconnectAttempts = 0;
    this.statusDot = null;
    this.statusText = null;
    this.seenNotificationIds = new Set();
    this.init();
  }

  init() {
    this.statusDot = document.getElementById('sseStatusDot');
    this.statusText = document.getElementById('sseStatusText');

    // Automatically disconnect on unload or background tab to preserve Chrome HTTP/1.1 per-host socket pool
    window.addEventListener('beforeunload', () => this.disconnect());
    window.addEventListener('pagehide', () => this.disconnect());
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        this.disconnect();
      } else {
        this.connect();
      }
    });

    if (!document.hidden) {
      this.connect();
    }
  }

  disconnect() {
    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }
    if (this.eventSource) {
      try { this.eventSource.close(); } catch (e) {}
      this.eventSource = null;
    }
    this.updateStatus('offline');
    window.kmNotifications?.setRealtimeConnected?.(false);
  }

  updateStatus(state) {
    if (!this.statusDot) {
      this.statusDot = document.getElementById('sseStatusDot');
      this.statusText = document.getElementById('sseStatusText');
    }
    if (!this.statusDot) return;

    if (state === 'connected') {
      this.statusDot.className = 'w-2.5 h-2.5 rounded-full bg-emerald-500 animate-pulse';
      if (this.statusText) this.statusText.textContent = 'Live Sync';
    } else if (state === 'connecting') {
      this.statusDot.className = 'w-2.5 h-2.5 rounded-full bg-amber-500 animate-ping';
      if (this.statusText) this.statusText.textContent = 'Syncing...';
    } else {
      this.statusDot.className = 'w-2.5 h-2.5 rounded-full bg-rose-500';
      if (this.statusText) this.statusText.textContent = 'Offline';
    }
  }

  connect() {
    if (this.eventSource) {
      this.eventSource.close();
    }

    this.updateStatus('connecting');

    try {
      this.eventSource = new EventSource('/api/events');

      this.eventSource.addEventListener('open', () => {
        this.reconnectAttempts = 0;
        this.updateStatus('connected');
        window.kmNotifications?.setRealtimeConnected?.(true);
        if (this.reconnectTimeout) {
          clearTimeout(this.reconnectTimeout);
          this.reconnectTimeout = null;
        }
      });

      this.eventSource.addEventListener('connected', (e) => {
        this.reconnectAttempts = 0;
        this.updateStatus('connected');
        window.kmNotifications?.setRealtimeConnected?.(true);
      });

      this.eventSource.addEventListener('inventory.added', (e) => {
        const payload = JSON.parse(e.data);
        window.dispatchEvent(new CustomEvent('kitchen:inventory_updated', { detail: payload.data }));
        window.showToast?.(`Added "${payload.data.name}" to kitchen!`, 'success');
      });

      this.eventSource.addEventListener('inventory.updated', (e) => {
        const payload = JSON.parse(e.data);
        window.dispatchEvent(new CustomEvent('kitchen:inventory_updated', { detail: payload.data }));
      });

      this.eventSource.addEventListener('inventory.removed', (e) => {
        const payload = JSON.parse(e.data);
        window.dispatchEvent(new CustomEvent('kitchen:inventory_updated', { detail: payload.data }));
      });

      this.eventSource.addEventListener('expiry.alert', (e) => {
        const payload = JSON.parse(e.data);
        const data = payload.data || payload;
        window.dispatchEvent(new CustomEvent('kitchen:expiry_alert', { detail: data }));

        // Session-level suppression: only toast each specific expiry reminder once per browser session
        const alertKey = `km_seen_alert_${data.item_id || data.item_name}_${data.status || data.days_left}`;
        if (sessionStorage.getItem(alertKey)) {
          return;
        }
        sessionStorage.setItem(alertKey, 'true');

        const action = {
          label: data.action_label || 'View Use First',
          callback: () => { window.location.href = data.action_url || '/use-first'; }
        };

        window.showToast?.(data.message, data.type || 'warning', action);

        const beaconMsg = data.status === 'today'
          ? `🚨 ${data.item_name} expires today!`
          : (data.status === 'expired' ? `🚨 ${data.item_name} expired!` : `⚠️ ${data.item_name} expires soon`);
        window.jarvisOrb?.showContextAlert?.(beaconMsg, data.action_label || 'View', data.action_url || '/use-first');
        window.jarvisCompanion3D?.showContextAlert?.(beaconMsg, data.action_label || 'View', data.action_url || '/use-first');
      });

      this.eventSource.addEventListener('notification.new', (e) => {
        const payload = JSON.parse(e.data);
        const data = payload.data || payload;
        if (data?.id) {
          if (this.seenNotificationIds.has(data.id)) {
            return;
          }
          if (this.seenNotificationIds.size > 500) {
            const oldest = this.seenNotificationIds.values().next().value;
            if (oldest) this.seenNotificationIds.delete(oldest);
          }
          this.seenNotificationIds.add(data.id);
        }
        window.kmNotifications?.handleRealtimeNotification(data);
        const action = data.action_label ? {
          label: data.action_label,
          callback: () => { window.location.href = data.action_url || '/notifications'; }
        } : null;
        window.showToast?.(data.message, data.type || 'info', action);
      });

      this.eventSource.addEventListener('notification.updated', (e) => {
        try {
          const payload = JSON.parse(e.data);
          const data = payload.data || payload;
          window.kmNotifications?.handleRealtimeUpdate?.(data);
        } catch {}
      });

      this.eventSource.addEventListener('notification.unread_count', (e) => {
        try {
          const payload = JSON.parse(e.data);
          const data = payload.data || payload;
          if (typeof data.unread_count === 'number') {
            window.kmNotifications?.setUnreadCount(data.unread_count);
          }
        } catch {}
      });

      this.eventSource.addEventListener('notification.maya_announce', (e) => {
        try {
          const payload = JSON.parse(e.data);
          const data = payload.data || payload;
          window.mayaVoice?.enqueueNotificationAnnouncement?.(data);
        } catch {}
      });

      this.eventSource.addEventListener('settings.updated', (e) => {
        const payload = JSON.parse(e.data);
        window.dispatchEvent(new CustomEvent('kitchen:settings_updated', { detail: payload.data }));
      });

      this.eventSource.addEventListener('jarvis_action', (e) => {
        try {
          const payload = JSON.parse(e.data);
          window.dispatchEvent(new CustomEvent('jarvis-action-event', { detail: payload.data || payload }));
        } catch (err) {
          console.error('Error handling jarvis_action SSE:', err);
        }
      });

      this.eventSource.addEventListener('cart.item_added', (e) => {
        try {
          const payload = JSON.parse(e.data);
          const data = payload.data || payload;
          window.updateNavCartBadge?.();
          const toastMsg = data.toast || `🛒 Added replacement for ${data.item?.name || 'item'} to Smart Cart!`;
          window.showToast?.(toastMsg, 'success', {
            label: 'View Cart',
            callback: () => { window.location.href = '/cart'; }
          });
          window.dispatchEvent(new CustomEvent('cart:updated', { detail: data }));
          if (typeof window.loadInventory === 'function') window.loadInventory();
        } catch (err) {
          console.error('Error handling cart.item_added SSE:', err);
        }
      });

      this.eventSource.addEventListener('cart.item_removed', (e) => {
        try {
          window.updateNavCartBadge?.();
          window.dispatchEvent(new CustomEvent('cart:updated'));
          if (typeof window.loadInventory === 'function') window.loadInventory();
        } catch (err) {}
      });

      this.eventSource.addEventListener('cart.updated', (e) => {
        try {
          window.updateNavCartBadge?.();
          window.dispatchEvent(new CustomEvent('cart:updated'));
        } catch (err) {}
      });

      this.eventSource.addEventListener('data.reset', () => {
        window.location.reload();
      });

      this.eventSource.onerror = () => {
        this.updateStatus('error');
        window.kmNotifications?.setRealtimeConnected?.(false);
        this.eventSource.close();
        this.eventSource = null;
        if (!this.reconnectTimeout) {
          const delay = Math.min(30000, 2000 * Math.pow(2, this.reconnectAttempts));
          this.reconnectAttempts = Math.min(this.reconnectAttempts + 1, 6);
          this.reconnectTimeout = setTimeout(() => {
            this.reconnectTimeout = null;
            this.connect();
          }, delay);
        }
      };

      // Proactively fetch and display active expiry alerts on connect
      this.checkActiveExpiryAlerts();
    } catch (err) {
      this.updateStatus('error');
      window.kmNotifications?.setRealtimeConnected?.(false);
      if (!this.reconnectTimeout) {
        const delay = Math.min(30000, 2000 * Math.pow(2, this.reconnectAttempts));
        this.reconnectAttempts = Math.min(this.reconnectAttempts + 1, 6);
        this.reconnectTimeout = setTimeout(() => {
          this.reconnectTimeout = null;
          this.connect();
        }, delay);
      }
    }
  }

  async checkActiveExpiryAlerts() {
    try {
      const res = await fetch('/api/expiry/alerts');
      if (res.ok) {
        const alerts = await res.json();
        if (alerts && alerts.length > 0) {
          const topAlert = alerts[0];

          // Session-level suppression: only toast if never seen in this session
          const alertKey = `km_seen_alert_${topAlert.item_id || topAlert.item_name}_${topAlert.status || topAlert.days_left}`;
          if (!sessionStorage.getItem(alertKey)) {
            sessionStorage.setItem(alertKey, 'true');
            const action = {
              label: topAlert.action_label || 'View Use First',
              callback: () => { window.location.href = topAlert.action_url || '/use-first'; }
            };
            setTimeout(() => {
              window.showToast?.(topAlert.message, topAlert.type || 'danger', action);
              const beaconMsg = topAlert.status === 'today'
                ? `🚨 ${topAlert.item_name} expires today!`
                : (topAlert.status === 'expired' ? `🚨 ${topAlert.item_name} expired!` : `⚠️ ${topAlert.item_name} expires soon`);
              window.jarvisOrb?.showContextAlert?.(beaconMsg, topAlert.action_label || 'Cook Now', topAlert.action_url || '/food-rescue');
              window.jarvisCompanion3D?.showContextAlert?.(beaconMsg, topAlert.action_label || 'Cook Now', topAlert.action_url || '/food-rescue');
            }, 600);
          }
        }
      }
    } catch (err) {
      console.debug('Active expiry check notice:', err);
    }
  }
}

// Instantiate globally on DOM load
document.addEventListener('DOMContentLoaded', () => {
  window.sseClient = new SSEClient();
});
