/**
 * Kitchen Mate Maya / Ravi - Floating Orb Companion Controller
 * Synchronized with window.mayaVoice + Live Duplex, Vision Capture & Deep Grounded Research.
 */

class JarvisOrbController {
  constructor() {
    this.isOpen = false;
    this.selectedLang = localStorage.getItem('maya_spoken_lang') || 'auto';
    this.persona = localStorage.getItem('jarvis_persona') || 'maya';
    this.mode = 'full-control';
    this.longPressTimer = null;

    this.initElements();
    this.loadPreferences();
    this.bindEvents();
    this.bindVoiceEvents();
    this.syncInitialVoiceState();

    window.jarvisOrb = this;
    window.jarvis = {
      say: (text) => this.speak(text),
      do: (tool, args) => this.executeAction(tool, args),
      navigate: (path) => window.jarvisActions?.navigate(path),
      setState: (st) => this.setState(st),
      showAlert: (msg, label, url) => this.showContextAlert(msg, label, url),
      startConversation: () => this.startConversation(),
      endConversation: () => this.endConversation(),
      toggleLiveDuplex: () => this.toggleLiveDuplex(),
      controller: this,
    };
  }

  syncInitialVoiceState() {
    if (!window.mayaVoice) return;
    const st = window.mayaVoice.state || 'IDLE';
    const orbState = typeof window.mayaVoice.mapToOrbState === 'function'
      ? window.mayaVoice.mapToOrbState(st)
      : 'idle';
    this.setState(orbState);
    if (this.stateText) this.stateText.innerText = st;
    if (this.statusBadge) this.statusBadge.className = `jarvis-live-state-badge state-${st.toLowerCase()}`;
    this.updateVisualControls();
  }

  get conversationState() {
    if (!window.mayaVoice) return 'idle';
    return window.mayaVoice.state ? window.mayaVoice.state.toLowerCase() : 'idle';
  }

  get isContinuous() {
    return window.mayaVoice ? window.mayaVoice.isContinuous : false;
  }

  get isPaused() {
    return window.mayaVoice ? window.mayaVoice.isPaused : false;
  }

  get isLiveDuplex() {
    return window.mayaVoice ? Boolean(window.mayaVoice.isLiveDuplex) : false;
  }

  get deepMode() {
    return window.mayaVoice ? Boolean(window.mayaVoice.deepMode) : false;
  }

  initElements() {
    this.container = document.getElementById('jarvis-orb-container');
    this.orbBtn = document.getElementById('jarvis-orb-btn');
    this.panel = document.getElementById('jarvis-panel');
    this.statusText = document.getElementById('jarvis-status-text');
    this.statusMsg = document.getElementById('jarvis-status-msg');
    this.statusBadge = document.getElementById('jarvis-status-badge');
    this.stateText = document.getElementById('jarvis-state-text');
    this.transcriptText = document.getElementById('jarvis-transcript-text');
    this.contextMenu = document.getElementById('jarvis-context-menu');
    this.micToggleBtn = document.getElementById('jarvis-mic-toggle');
    this.langSelect = document.getElementById('jarvis-lang-select');

    this.convToggleBtn = document.getElementById('jarvis-conv-toggle');
    this.convIcon = document.getElementById('jarvis-conv-icon');
    this.convLabel = document.getElementById('jarvis-conv-label');
    this.activeToolsContainer = document.getElementById('jarvis-active-conv-tools');
    this.pauseBtn = document.getElementById('jarvis-conv-pause');
    this.pauseIcon = document.getElementById('jarvis-pause-icon');
    this.pauseLabel = document.getElementById('jarvis-pause-label');

    this.liveToggleBtn = document.getElementById('jarvis-live-toggle');
    this.liveLabel = document.getElementById('jarvis-live-label');
    this.deepToggleBtn = document.getElementById('jarvis-deep-toggle');
    this.deepLabel = document.getElementById('jarvis-deep-label');
    this.visionFileInput = document.getElementById('jarvis-vision-file');
    this.richOutputEl = document.getElementById('jarvis-rich-output');
    this.chatFeed = document.getElementById('jarvis-chat-feed');

    if (this.langSelect) {
      const optExists = Array.from(this.langSelect.options || []).some((o) => o.value === this.selectedLang);
      this.langSelect.value = optExists ? this.selectedLang : 'auto';
      this.langSelect.addEventListener('change', (e) => this.setLanguage(e.target.value));
    }

    if (this.visionFileInput && !this.visionFileInput._boundMaya) {
      this.visionFileInput._boundMaya = true;
      this.visionFileInput.addEventListener('change', (e) => {
        const file = e.target?.files?.[0];
        if (file && window.mayaVoice?.analyzeImageFile) {
          window.mayaVoice.analyzeImageFile(file);
        }
        e.target.value = '';
      });
    }
  }

  loadPreferences() {
    fetch('/api/jarvis/preferences')
      .then((res) => res.json())
      .then((data) => {
        if (data.preferences) {
          this.mode = data.preferences.jarvis_mode || 'full_control';
          if (this.mode === 'off' && this.container) {
            this.container.style.display = 'none';
          }
        }
      })
      .catch(() => {});
  }

  bindVoiceEvents() {
    window.addEventListener('maya:state-change', (e) => {
      const st = e.detail?.rawState || (e.detail?.state ? e.detail.state.toUpperCase() : 'IDLE');
      let orbState = 'idle';
      if (st === 'LIVE') orbState = 'live';
      else if (st === 'REASONING') orbState = 'reasoning';
      else if (st === 'PROCESSING' || st === 'THINKING' || st === 'INTERRUPTING') orbState = 'thinking';
      else if (st !== 'PAUSED' && st !== 'IDLE') orbState = st.toLowerCase();

      this.setState(orbState);

      if (this.statusBadge) {
        this.statusBadge.className = `jarvis-live-state-badge state-${st.toLowerCase()}`;
      }
      if (this.stateText) {
        this.stateText.innerText = st;
      }
      if (this.statusMsg && e.detail?.message) {
        this.statusMsg.innerText = e.detail.message;
      }
      this.updateVisualControls();
    });

    window.addEventListener('maya:rich-result', (e) => {
      if (e.detail) this.renderRichResult(e.detail);
    });

    window.addEventListener('maya:conversation-update', (e) => {
      this.renderConversationFeed(e.detail?.messages || [], window.mayaVoice?.interimUserText || '');
    });

    window.addEventListener('maya:conversation-interim', (e) => {
      this.renderConversationFeed(window.mayaVoice?.conversationMessages || [], e.detail?.text || '');
    });
  }

  renderConversationFeed(messages, interimText = '') {
    if (!this.chatFeed) return;
    const recent = Array.isArray(messages) ? messages.slice(-8) : [];
    if (!recent.length && !interimText) return;

    let html = '';
    for (const m of recent) {
      const cls = m.role === 'user' ? 'jarvis-msg jarvis-msg-user' : 'jarvis-msg jarvis-msg-assistant';
      html += `<div class="${cls}">${this.escapeHtml(m.text)}</div>`;
    }
    if (interimText) {
      html += `<div class="jarvis-msg jarvis-msg-user jarvis-msg-interim">${this.escapeHtml(interimText)}...</div>`;
    }
    this.chatFeed.innerHTML = html;
    this.chatFeed.scrollTop = this.chatFeed.scrollHeight;
  }

  bindEvents() {
    document.addEventListener('keydown', event => {
      if (this.isOpen && event.key === 'Escape') this.closePanel();
    });
    if (!this.orbBtn) return;

    this.orbBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const st = this.conversationState;
      if (st === 'speaking' || st === 'thinking' || st === 'reasoning') {
        window.mayaVoice?.interrupt?.();
        return;
      }
      this.togglePanel();
    });

    this.orbBtn.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      this.toggleContextMenu();
    });

    this.orbBtn.addEventListener('touchstart', () => {
      this.longPressTimer = setTimeout(() => this.toggleContextMenu(), 700);
    });
    this.orbBtn.addEventListener('touchend', () => {
      if (this.longPressTimer) clearTimeout(this.longPressTimer);
    });

    if (this.micToggleBtn) {
      this.micToggleBtn.addEventListener('click', () => this.toggleListening());
    }

    document.addEventListener('click', (e) => {
      const launcher = e.target.closest('[data-maya-open], [data-maya-start], [data-maya-prompt]');
      if (launcher) {
        this.launcher = launcher;
        if (launcher.hasAttribute('data-maya-start')) return this.startConversation();
        this.openPanel();
        const input = document.getElementById('jarvis-text-input');
        if (input && launcher.dataset.mayaPrompt) {
          input.value = launcher.dataset.mayaPrompt;
          input.focus();
        } else {
          this.panel?.querySelector('.jarvis-close-btn')?.focus();
        }
        return;
      }
      if (this.container && !this.container.contains(e.target)) {
        this.closePanel();
        this.closeContextMenu();
      }
    });
  }

  startConversation() {
    this.openPanel();
    window.mayaVoice?.startContinuous();
    this.updateVisualControls();
  }

  endConversation() {
    window.mayaVoice?.endContinuous();
    this.updateVisualControls();
  }

  toggleConversation() {
    if (this.isContinuous) this.endConversation();
    else this.startConversation();
  }

  toggleLiveDuplex() {
    this.openPanel();
    window.mayaVoice?.toggleLiveDuplex?.();
    this.updateVisualControls();
  }

  toggleDeepMode() {
    window.mayaVoice?.toggleDeepMode?.();
    this.updateVisualControls();
  }

  triggerVisionCapture() {
    this.openPanel();
    if (this.visionFileInput) {
      this.visionFileInput.click();
    }
  }

  pauseConversation() {
    window.mayaVoice?.pauseListening();
    this.updateVisualControls();
  }

  resumeConversation() {
    window.mayaVoice?.resumeListening();
    this.updateVisualControls();
  }

  togglePause() {
    window.mayaVoice?.togglePause();
    this.updateVisualControls();
  }

  setLanguage(lang) {
    const raw = String(lang || 'auto').toLowerCase();
    const norm =
      raw === 'ta' || raw === 'ta-in' || raw === 'tamil' ? 'ta' :
      raw === 'tanglish' || raw === 'thanglish' ? 'tanglish' :
      raw === 'en' || raw === 'en-in' || raw === 'english' ? 'en' : 'auto';
    const validSpeechLocale = norm === 'ta' ? 'ta-IN' : 'en-IN';
    this.selectedLang = norm;
    localStorage.setItem('maya_speech_lang', validSpeechLocale);
    localStorage.setItem('maya_display_lang', norm);
    localStorage.setItem('maya_spoken_lang', norm);
    if (window.mayaVoice) {
      if (typeof window.mayaVoice.setLanguageMode === 'function') {
        window.mayaVoice.setLanguageMode(norm, 'both');
      } else {
        window.mayaVoice.userSettings.lang = validSpeechLocale;
        if (window.mayaVoice.recognition) {
          window.mayaVoice.recognition.lang = validSpeechLocale;
        }
      }
    }
    if (this.langSelect) {
      const optExists = Array.from(this.langSelect.options || []).some((o) => o.value === norm);
      this.langSelect.value = optExists ? norm : validSpeechLocale;
    }
    fetch('/api/voice/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        display_language: norm,
        spoken_language: norm,
        auto_detect_language: norm === 'auto',
      }),
    }).catch(() => {});
  }

  startListening() {
    window.mayaVoice?.startListening();
  }

  stopListening() {
    window.mayaVoice?.stopListening();
  }

  toggleListening() {
    window.mayaVoice?.handleMicButtonClick();
  }

  handleUserVoiceInput(query) {
    if (window.mayaVoice) {
      return window.mayaVoice.processInput(query);
    }
  }

  async executeAction(toolName, args = {}) {
    const humanMessages = {
      list_inventory: 'Checking your pantry items...',
      check_pantry_expiry: 'Inspecting freshness timeline...',
      find_recipes_by_ingredients: 'Discovering recipes with your stock...',
      suggest_recipes: 'Discovering recipes with your stock...',
      get_daily_kitchen_briefing: 'Preparing your daily kitchen briefing...',
      add_inventory_item: 'Adding item to your kitchen...',
      consume_inventory_item: 'Marking item as consumed...',
      set_recipe_timer: 'Setting cooking timer...',
      cancel_recipe_timer: 'Canceling timer...',
      lookup_product_ingredients: 'Checking ingredient safety...',
      toggle_theme: 'Updating theme...',
    };

    const resolvedTool = toolName === 'suggest_recipes' ? 'find_recipes_by_ingredients' : toolName;
    this.updateStatus(humanMessages[resolvedTool] || 'Executing kitchen action...', 'processing');
    this.setState('doing');

    try {
      const csrfToken =
        window.csrfToken || document.querySelector('meta[name="csrf-token"]')?.getAttribute('content') || '';
      const res = await fetch('/api/jarvis/action', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRFToken': csrfToken,
        },
        body: JSON.stringify({ tool_name: resolvedTool, args }),
      });

      const data = await res.json();
      if (data.ui_event) {
        window.dispatchEvent(new CustomEvent('jarvis-action-event', { detail: data.ui_event }));
      }
      if (data.message && this.transcriptText) {
        this.transcriptText.textContent = data.message;
      }
      if (data.rich_card || data.sources?.length) {
        this.renderRichResult(data);
      }
      if (data.message && window.mayaVoice) {
        window.mayaVoice.speak(data.message);
      }
      this.setState('done');
      return data;
    } catch (err) {
      this.setState('error');
      return { success: false, error: err.message };
    }
  }

  speak(text) {
    if (window.mayaVoice) return window.mayaVoice.speak(text);
    return Promise.resolve();
  }

  submitTextCommand() {
    const inputEl = document.getElementById('jarvis-text-input');
    if (!inputEl) return;
    const text = inputEl.value.trim();
    if (!text) return;
    inputEl.value = '';
    this.handleUserVoiceInput(text);
  }

  escapeHtml(str) {
    if (!str) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  safeHttpUrl(raw) {
    try {
      const u = new URL(String(raw || ''), window.location.origin);
      if (u.protocol === 'http:' || u.protocol === 'https:') return u.href;
    } catch {}
    return '';
  }

  renderRichResult(data) {
    if (!this.richOutputEl) return;
    const card = data?.rich_card;
    const sources = Array.isArray(data?.sources) ? data.sources : [];
    const actions = Array.isArray(data?.live_actions) ? data.live_actions : [];

    if (!card && !sources.length && !actions.length) {
      this.richOutputEl.classList.add('hidden');
      this.richOutputEl.innerHTML = '';
      return;
    }

    let html = '';
    if (card && Array.isArray(card.items)) {
      html += `<div class="font-bold text-[var(--km-primary)] text-[11px] uppercase tracking-wide mb-1">${this.escapeHtml(card.title || 'Kitchen Result')}</div>`;
      if (card.subtitle) {
        html += `<div class="text-[11px] text-[var(--km-text-muted)] mb-1.5">${this.escapeHtml(card.subtitle)}</div>`;
      }
      html += '<div class="space-y-1">';
      for (const item of card.items.slice(0, 6)) {
        html += `
          <div class="flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg bg-[var(--km-surface)] border border-[var(--km-border)]">
            <div class="min-w-0">
              <div class="text-[var(--km-text)] font-semibold truncate">${this.escapeHtml(item.title)}</div>
              ${item.meta ? `<div class="text-[10px] text-[var(--km-text-muted)] truncate">${this.escapeHtml(item.meta)}</div>` : ''}
            </div>
            ${item.badge ? `<span class="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[10px] font-bold flex-shrink-0">${this.escapeHtml(item.badge)}</span>` : ''}
          </div>
        `;
      }
      html += '</div>';
    }

    if (sources.length) {
      html += '<div class="pt-1.5 mt-1 border-t border-[var(--km-border)]"><div class="text-[10px] font-bold text-cyan-700 dark:text-cyan-300 uppercase mb-1">Grounded Web Sources</div><div class="flex flex-wrap gap-1">';
      for (const src of sources.slice(0, 4)) {
        const href = this.safeHttpUrl(src.uri);
        if (!href) continue;
        html += `<a href="${this.escapeHtml(href)}" target="_blank" rel="noopener noreferrer" class="px-2 py-0.5 rounded-full bg-cyan-500/10 border border-cyan-500/30 text-cyan-800 dark:text-cyan-200 text-[10px] hover:bg-cyan-500/20 truncate max-w-[140px]">${this.escapeHtml(src.title || 'Source')}</a>`;
      }
      html += '</div></div>';
    }

    if (html) {
      this.richOutputEl.innerHTML = html;
      this.richOutputEl.classList.remove('hidden');
    }
  }

  setState(newState) {
    this.state = newState;
    if (this.orbBtn) {
      this.orbBtn.className = `jarvis-orb-btn jarvis-orb-companion state-${newState}`;
    }
    if (this.panel) {
      this.panel.setAttribute('data-voice-state', newState || 'idle');
    }
    const badgeEl = document.getElementById('jarvisStateBadge');
    if (badgeEl) {
      const labels = {
        idle: 'Ready',
        hover: 'Interact',
        listening: 'Listening...',
        live: 'Live Duplex',
        thinking: 'Thinking...',
        reasoning: 'Deep Think',
        processing: 'Processing...',
        doing: 'Executing...',
        speaking: 'Speaking...',
        interrupted: 'Interrupted',
        done: 'Completed',
        error: 'Alert',
      };
      badgeEl.innerText = labels[newState] || 'Ready';
    }
  }

  updateStatus(text) {
    if (this.statusMsg) this.statusMsg.innerText = text;
  }

  updateVisualControls() {
    const svgMic = '<svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" x2="12" y1="19" y2="22"/></svg>';
    const svgStop = '<svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="12" height="12" x="6" y="6" rx="2"/></svg>';
    const svgPlay = '<svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="6 3 20 12 6 21 6 3"/></svg>';
    const svgPause = '<svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="4" height="16" x="6" y="4"/><rect width="4" height="16" x="14" y="4"/></svg>';

    if (this.convToggleBtn) {
      if (this.isContinuous) {
        this.convToggleBtn.className = 'jarvis-btn-conv-toggle state-active';
        if (this.convIcon) this.convIcon.innerHTML = svgStop;
        if (this.convLabel) this.convLabel.innerText = 'End conversation';
        if (this.activeToolsContainer) this.activeToolsContainer.classList.remove('hidden');
      } else {
        this.convToggleBtn.className = 'jarvis-btn-conv-toggle state-start';
        if (this.convIcon) this.convIcon.innerHTML = svgMic;
        if (this.convLabel) this.convLabel.innerText = 'Start talking';
        if (this.activeToolsContainer) this.activeToolsContainer.classList.add('hidden');
      }
    }

    if (this.pauseBtn) {
      if (this.isPaused) {
        if (this.pauseIcon) this.pauseIcon.innerHTML = svgPlay;
        if (this.pauseLabel) this.pauseLabel.innerText = 'Resume';
      } else {
        if (this.pauseIcon) this.pauseIcon.innerHTML = svgPause;
        if (this.pauseLabel) this.pauseLabel.innerText = 'Pause';
      }
    }

    if (this.liveToggleBtn) {
      this.liveToggleBtn.classList.toggle('is-active', this.isLiveDuplex);
      if (this.liveLabel) this.liveLabel.innerText = this.isLiveDuplex ? 'Live On' : 'Live audio';
    }

    if (this.deepToggleBtn) {
      this.deepToggleBtn.classList.toggle('is-deep', this.deepMode);
      if (this.deepLabel) this.deepLabel.innerText = this.deepMode ? 'Deep: On' : 'Deep: Off';
    }
  }

  togglePanel() {
    if (this.isOpen) this.closePanel();
    else this.openPanel();
  }

  openPanel() {
    this.isOpen = true;
    if (this.panel) this.panel.classList.add('open');
    this.closeContextMenu();
    this.updateVisualControls();
  }

  closePanel() {
    this.isOpen = false;
    if (this.panel?.contains(document.activeElement)) {
      (this.launcher || document.getElementById('jarvis-orb-btn'))?.focus();
    }
    this.launcher = null;
    this.panel?.classList.remove('open');
  }

  toggleContextMenu() {
    if (this.contextMenu) this.contextMenu.classList.toggle('open');
  }

  closeContextMenu() {
    if (this.contextMenu) this.contextMenu.classList.remove('open');
  }

  showContextAlert(message, actionLabel = 'Cook Now', actionUrl = '/food-rescue') {
    const alertEl = document.getElementById('jarvis-context-alert');
    const textEl = document.getElementById('jarvis-alert-text');
    const btnEl = document.getElementById('jarvis-alert-btn');
    if (alertEl && textEl) {
      textEl.innerText = message;
      if (btnEl) {
        btnEl.innerText = actionLabel;
        btnEl.onclick = (e) => {
          e.stopPropagation();
          if (window.kmSmoothRouter) {
            window.kmSmoothRouter.navigate(actionUrl, true);
          } else {
            window.location.href = actionUrl;
          }
        };
      }
      alertEl.classList.remove('hidden');
    }
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => new JarvisOrbController());
} else {
  new JarvisOrbController();
}
