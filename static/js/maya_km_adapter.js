/**
 * Kitchen Mate v2 — External Adapter for Transferred OLD_PROJECT Maya Voice Assistant
 * Bridges Kitchen Mate v2 DOM/PJAX/Theme/Cart events without modifying the original
 * maya_voice.js, jarvis_orb.js, jarvis_actions.js, or jarvis_3d_companion.js files.
 */
(function () {
  // 1. Provide compatibility helpers expected by settings.html without altering maya_voice.js
  function attachMayaVoiceSettingsShims() {
    const mv = window.mayaVoice;
    if (!mv) return;

    if (typeof mv.setRate !== 'function') {
      mv.setRate = function (rate) {
        const val = Math.max(0.7, Math.min(1.5, parseFloat(rate) || 0.95));
        mv.userSettings.rate = val;
        localStorage.setItem('maya_voice_rate', String(val));
      };
    }

    if (typeof mv.setPitch !== 'function') {
      mv.setPitch = function (pitch) {
        const val = Math.max(0.5, Math.min(1.8, parseFloat(pitch) || 1.05));
        mv.userSettings.pitch = val;
        localStorage.setItem('maya_voice_pitch', String(val));
      };
    }

    if (typeof mv.getSelectedVoiceInfo !== 'function') {
      mv.getSelectedVoiceInfo = function () {
        if (!mv.synthesis) {
          return { supported: false, voiceName: 'Unsupported', lang: 'en-IN', isFemale: false, isNaturalOrNeural: false };
        }
        const v = mv.selectedVoice || mv.getVoiceForText('');
        const name = v?.name || 'System Default';
        const lower = name.toLowerCase();
        return {
          supported: true,
          voiceName: name,
          lang: v?.lang || mv.userSettings?.lang || 'en-IN',
          isFemale: mv.isFemaleVoice ? mv.isFemaleVoice(v) : true,
          isNaturalOrNeural: lower.includes('natural') || lower.includes('neural') || lower.includes('online')
        };
      };
    }
  }

  // 2. Clear chat helper referenced by assistant.html
  if (typeof window.clearChatHistory !== 'function') {
    window.clearChatHistory = async function () {
      try {
        await fetch('/api/jarvis/action', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ tool_name: 'clear_chat_history', args: { confirm: true } })
        });
        const box = document.getElementById('chatMessages');
        if (box) box.innerHTML = '';
        window.showToast?.('Conversation history cleared', 'success');
      } catch (e) {
        window.showToast?.('Failed to clear chat history', 'error');
      }
    };
  }

  // 3. Bridge JARVIS UI events to Kitchen Mate v2 live page controllers
  window.addEventListener('jarvis-action-event', (e) => {
    const ev = e.detail;
    if (!ev || !ev.action) return;

    switch (ev.action) {
      case 'theme_toggled': {
        const theme = ev.theme || (document.documentElement.classList.contains('dark') ? 'dark' : 'light');
        document.documentElement.setAttribute('data-theme', theme);
        if (theme === 'dark') document.documentElement.classList.add('dark');
        else document.documentElement.classList.remove('dark');
        localStorage.setItem('theme', theme);
        break;
      }
      case 'inventory_added':
      case 'inventory_removed':
      case 'inventory_updated':
      case 'inventory_consumed':
      case 'refresh_inventory':
      case 'undo_completed': {
        window.dispatchEvent(new CustomEvent('km:inventory-updated', { detail: ev }));
        if (typeof window.loadInventory === 'function') window.loadInventory();
        if (typeof window.loadSidebarData === 'function') window.loadSidebarData();
        if (typeof window.loadUseFirst === 'function') window.loadUseFirst();
        break;
      }
      case 'cart_updated':
      case 'refresh_shopping':
      case 'pantry_awareness_warning': {
        window.updateNavCartBadge?.();
        window.dispatchEvent(new CustomEvent('cart:updated', { detail: ev }));
        if (typeof window.loadCartData === 'function') window.loadCartData();
        break;
      }
      case 'chat_cleared': {
        const box = document.getElementById('chatMessages');
        if (box) box.innerHTML = '';
        break;
      }
      case 'export_data': {
        window.jarvisActions?.triggerExport?.();
        break;
      }
      default:
        break;
    }
  });

  // 4. Sync PJAX navigation context with JARVIS backend & re-attach DOM hooks on assistant/settings pages
  document.addEventListener('km:pageloaded', () => {
    attachMayaVoiceSettingsShims();
    window.jarvisActions?.reportCurrentPage?.();
    window.mayaVoice?.populateSettingsVoices?.();
    if (window.mayaVoice?.initDOM) {
      // Re-bind page-specific DOM hooks (e.g. when navigating to /assistant) without resetting active speech
      const mv = window.mayaVoice;
      mv.dom.hubBtn = document.getElementById('hubConvToggleBtn');
      mv.dom.hubIcon = document.getElementById('hubConvIcon');
      mv.dom.hubLabel = document.getElementById('hubConvLabel');
      mv.dom.hubPauseBtn = document.getElementById('hubConvPauseBtn');
      mv.dom.hubPauseIcon = document.getElementById('hubPauseIcon');
      mv.dom.hubPauseLabel = document.getElementById('hubPauseLabel');
      mv.dom.hubStopBtn = document.getElementById('hubConvStopBtn');
      mv.dom.hubBadge = document.getElementById('hubStateBadge');
      mv.dom.hubStateText = document.getElementById('hubStateText');
      mv.dom.hubLiveStatus = document.getElementById('hubLiveStatusText');
      mv.updateContinuousButtons?.();
    }
  });

  // 5. Keep currentUser synced on settings update
  window.addEventListener('kitchen:settings_updated', (e) => {
    if (e.detail && window.currentUser) {
      Object.assign(window.currentUser, e.detail);
    }
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', attachMayaVoiceSettingsShims);
  } else {
    attachMayaVoiceSettingsShims();
  }
})();
