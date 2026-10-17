/**
 * Kitchen Mate Maya / Ravi - Floating Orb & 3D Companion Controller
 * Synchronized with the authoritative window.mayaVoice state machine.
 */

class JarvisOrbController {
    constructor() {
        this.isOpen = false;
        this.selectedLang = localStorage.getItem('maya_speech_lang') || 'en-IN';
        this.persona = localStorage.getItem('jarvis_persona') || 'maya';
        this.mode = 'full-control';
        this.longPressTimer = null;
        this.sessionStartTime = null;
        this.sessionTranscripts = [];

        this.initElements();
        this.loadPreferences();
        this.bindEvents();
        this.bindVoiceEvents();

        // Expose debugging and scriptable API
        window.jarvisOrb = this;
        window.jarvis = {
            say: (text) => this.speak(text),
            do: (tool, args) => this.executeAction(tool, args),
            navigate: (path) => window.jarvisActions?.navigate(path),
            setState: (st) => this.setState(st),
            showAlert: (msg, label, url) => this.showContextAlert(msg, label, url),
            startConversation: () => this.startConversation(),
            endConversation: () => this.endConversation(),
            controller: this
        };
    }

    // Proxy properties to window.mayaVoice for single source of truth
    get conversationState() {
        if (!window.mayaVoice) return 'idle';
        if (!window.mayaVoice.isContinuous && window.mayaVoice.state === window.mayaVoice.STATES.WAKE_WORD_DETECTION) {
            return 'idle';
        }
        const st = window.mayaVoice.state ? window.mayaVoice.state.toLowerCase() : 'idle';
        if (st === 'thinking' || st === 'acting') return 'processing';
        return st;
    }

    set conversationState(val) {
        if (!window.mayaVoice) return;
        if (val === 'listening') window.mayaVoice.state = window.mayaVoice.STATES.LISTENING;
        else if (val === 'processing' || val === 'thinking') window.mayaVoice.state = window.mayaVoice.STATES.THINKING;
        else if (val === 'speaking') window.mayaVoice.state = window.mayaVoice.STATES.SPEAKING;
        else if (val === 'paused') window.mayaVoice.state = window.mayaVoice.STATES.PAUSED;
        else if (val === 'idle') window.mayaVoice.state = window.mayaVoice.STATES.IDLE;
    }

    get isContinuous() {
        return window.mayaVoice ? window.mayaVoice.isContinuous : false;
    }

    set isContinuous(val) {
        this._conversationStateOverride = null;
        if (window.mayaVoice) {
            window.mayaVoice.isContinuous = Boolean(val);
        }
    }

    get isPaused() {
        return window.mayaVoice ? window.mayaVoice.isPaused : false;
    }

    set isPaused(val) {
        if (window.mayaVoice) {
            window.mayaVoice.isPaused = Boolean(val);
        }
    }

    get isSpeaking() {
        if (typeof this._isSpeakingOverride === 'boolean') return this._isSpeakingOverride;
        return window.mayaVoice ? (window.mayaVoice.state === 'SPEAKING') : false;
    }

    set isSpeaking(val) {
        this._isSpeakingOverride = val;
        if (val && window.mayaVoice) {
            window.mayaVoice.state = window.mayaVoice.STATES.SPEAKING;
        } else if (val === false && window.mayaVoice && window.mayaVoice.state === window.mayaVoice.STATES.SPEAKING) {
            window.mayaVoice.state = window.mayaVoice.STATES.LISTENING;
        }
    }

    get isProcessing() {
        return window.mayaVoice ? (window.mayaVoice.state === 'PROCESSING') : false;
    }

    get isListening() {
        return window.mayaVoice ? (window.mayaVoice.state === 'LISTENING') : false;
    }

    get turnCount() {
        return window.mayaVoice ? window.mayaVoice.turnCount : 0;
    }

    set turnCount(val) {
        if (window.mayaVoice) window.mayaVoice.turnCount = val;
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

        // Continuous Conversation Controls
        this.convToggleBtn = document.getElementById('jarvis-conv-toggle');
        this.convIcon = document.getElementById('jarvis-conv-icon');
        this.convLabel = document.getElementById('jarvis-conv-label');
        this.activeToolsContainer = document.getElementById('jarvis-active-conv-tools');
        this.pauseBtn = document.getElementById('jarvis-conv-pause');
        this.pauseIcon = document.getElementById('jarvis-pause-icon');
        this.pauseLabel = document.getElementById('jarvis-pause-label');

        if (this.langSelect && !this.langSelect._boundOrb) {
            this.langSelect._boundOrb = true;
            this.langSelect.value = this.selectedLang;
            this.langSelect.addEventListener('change', (e) => this.setLanguage(e.target.value));
        }

        if (this.convToggleBtn && !this.convToggleBtn._boundOrb) {
            this.convToggleBtn._boundOrb = true;
            this.convToggleBtn.addEventListener('click', (e) => {
                e.preventDefault();
                this.toggleConversation();
            });
        }

        if (this.pauseBtn && !this.pauseBtn._boundOrb) {
            this.pauseBtn._boundOrb = true;
            this.pauseBtn.addEventListener('click', (e) => {
                e.preventDefault();
                this.togglePause();
            });
        }

        this.wakeWordToggle = document.getElementById('jarvis-wakeword-toggle');
        if (this.wakeWordToggle && !this.wakeWordToggle._boundOrb) {
            this.wakeWordToggle._boundOrb = true;
            this.wakeWordToggle.checked = localStorage.getItem('maya_wakeword_enabled') !== 'false';
            this.wakeWordToggle.addEventListener('change', (e) => {
                const enabled = Boolean(e.target.checked);
                localStorage.setItem('maya_wakeword_enabled', enabled ? 'true' : 'false');
                if (window.mayaVoice) {
                    window.mayaVoice.setWakeWordEnabled(enabled);
                }
            });
        }
    }

    loadPreferences() {
        fetch('/api/jarvis/preferences')
            .then(res => res.json())
            .then(data => {
                if (data.preferences) {
                    this.mode = data.preferences.jarvis_mode || 'full-control';
                    if (this.mode === 'off' && this.container) {
                        this.container.style.display = 'none';
                    }
                }
            })
            .catch(() => {});
    }

    bindVoiceEvents() {
        // Synchronize 3D orb and panel state whenever mayaVoice updates
        window.addEventListener('maya:state-change', (e) => {
            const st = e.detail?.rawState || (e.detail?.state ? e.detail.state.toUpperCase() : 'IDLE');
            const orbState = (st === 'PROCESSING' || st === 'THINKING' || st === 'INTERRUPTING') ? 'thinking' : ((st === 'PAUSED' || st === 'IDLE') ? 'idle' : (st === 'WAKE_WORD_DETECTION' ? 'wakeword' : st.toLowerCase()));
            this.setState(orbState);

            if (this.statusBadge) {
                this.statusBadge.className = `jarvis-live-state-badge state-${st.toLowerCase()}`;
            }
            if (this.stateText) {
                this.stateText.innerText = (st === 'WAKE_WORD_DETECTION') ? 'Wake Word' : (st === 'IDLE' ? 'Ready' : st);
            }
            if (this.statusMsg && e.detail?.message) {
                this.statusMsg.innerText = e.detail.message;
            }
            this.updateVisualControls();
        });
    }

    bindEvents() {
        if (!this.orbBtn) return;

        this.orbBtn.addEventListener('click', (e) => {
            e.stopPropagation();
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
            if (this.container && !this.container.contains(e.target)) {
                this.closePanel();
                this.closeContextMenu();
            }
        });
    }

    // =========================================================
    // Continuous Conversation Control API
    // =========================================================

    startConversation() {
        this.openPanel();
        window.jarvisCompanion3D?.ensureMicrophoneCapture?.();
        if (window.mayaVoice) {
            window.mayaVoice.startContinuous();
        }
        this.updateVisualControls();
    }

    endConversation() {
        if (window.mayaVoice) {
            window.mayaVoice.endContinuous();
        }
        this.updateVisualControls();
    }

    toggleConversation() {
        const now = Date.now();
        if (this._lastToggleTime && (now - this._lastToggleTime) < 350) {
            return;
        }
        this._lastToggleTime = now;

        if (this.isContinuous) {
            this.endConversation();
        } else {
            this.startConversation();
        }
    }

    pauseConversation() {
        if (window.mayaVoice) {
            window.mayaVoice.pauseListening();
        }
        this.updateVisualControls();
    }

    resumeConversation() {
        if (window.mayaVoice) {
            window.mayaVoice.resumeListening();
        }
        this.updateVisualControls();
    }

    togglePause() {
        const now = Date.now();
        if (this._lastPauseTime && (now - this._lastPauseTime) < 350) {
            return;
        }
        this._lastPauseTime = now;

        if (window.mayaVoice) {
            window.mayaVoice.togglePause();
        }
        this.updateVisualControls();
    }

    setLanguage(lang) {
        const validLang = (lang === 'ta-IN' || lang === 'ta') ? 'ta-IN' : 'en-IN';
        this.selectedLang = validLang;
        localStorage.setItem('maya_speech_lang', validLang);
        if (window.mayaVoice) {
            window.mayaVoice.userSettings.lang = validLang;
            if (window.mayaVoice.recognition) {
                window.mayaVoice.recognition.lang = validLang;
            }
        }
        if (this.langSelect) this.langSelect.value = validLang;
    }

    startListening() {
        window.jarvisCompanion3D?.ensureMicrophoneCapture?.();
        if (window.mayaVoice) {
            window.mayaVoice.startListening();
        }
    }

    stopListening() {
        if (window.mayaVoice) {
            window.mayaVoice.stopListening();
        }
    }

    toggleListening() {
        window.jarvisCompanion3D?.ensureMicrophoneCapture?.();
        if (window.mayaVoice) {
            window.mayaVoice.handleMicButtonClick();
        }
    }

    handleUserVoiceInput(query) {
        if (this.isSpeaking) {
            const clean = (query || '').toLowerCase().trim();
            if (/(?:\b(?:stop(?:\s+talking|\s+speaking)?|be\s+quiet|silence|pause|cancel)\b)/i.test(clean)) {
                window.mayaVoice?.interrupt?.();
            }
            return;
        }
        // If not continuous and query matches wake-word "Hey Maya", trigger wake activation to turn on assistant
        if (!this.isContinuous && /^(?:(?:hey|hi|hello|ok|okay)?\s*maya[\s,:\-]*)+(.*)$/i.test(query || '')) {
            const match = (query || '').match(/^(?:(?:hey|hi|hello|ok|okay)?\s*maya[\s,:\-]*)+(.*)$/i);
            const remainder = match ? match[1] : '';
            if (window.mayaVoice) {
                return window.mayaVoice.handleWakeWordActivation(remainder);
            }
        }
        if (window.mayaVoice) {
            return window.mayaVoice.processInput(query);
        }
    }

    async executeAction(toolName, args = {}) {
        const humanMessages = {
            'list_inventory': 'Checking your pantry items...',
            'get_expiring_items': 'Inspecting freshness timeline...',
            'suggest_recipes': 'Discovering recipes with your stock...',
            'add_inventory_item': 'Adding item to your kitchen...',
            'consume_item': 'Marking item as consumed...',
            'discard_item': 'Recording spoiled item...',
            'set_timer': 'Setting cooking timer...',
            'cancel_timer': 'Canceling timer...',
            'lookup_product': 'Looking up ingredient safety...',
            'toggle_theme': 'Updating theme...'
        };

        const msg = humanMessages[toolName] || 'Executing kitchen action...';
        this.updateStatus(msg, 'processing');
        this.setState('thinking');

        try {
            const csrfToken = window.csrfToken || document.querySelector('meta[name="csrf-token"]')?.getAttribute('content') || '';
            const res = await fetch('/api/jarvis/action', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-CSRFToken': csrfToken
                },
                body: JSON.stringify({ tool_name: toolName, args: args })
            });

            const data = await res.json();
            const replyMsg = data.message || msg;

            if (this.transcriptText) {
                this.transcriptText.innerText = replyMsg;
            }
            if (data.ui_event) {
                window.dispatchEvent(new CustomEvent('jarvis-action-event', { detail: data.ui_event }));
            }
            if (window.mayaVoice && replyMsg) {
                await window.mayaVoice.speak(replyMsg);
            }
            this.setState('idle');
            return data;
        } catch (err) {
            this.setState('idle');
            return { success: false, error: err.message };
        }
    }

    speak(text) {
        if (window.mayaVoice) {
            return window.mayaVoice.speak(text);
        }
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

    setState(newState) {
        this.state = newState;
        if (this.orbBtn) {
            this.orbBtn.className = `jarvis-orb-btn jarvis-3d-companion state-${newState}`;
        }

        const iconEl = document.getElementById('jarvis-orb-icon');
        const waveEl = document.getElementById('jarvis-orb-wave');
        if (iconEl && waveEl) {
            if (newState === 'listening' || newState === 'speaking') {
                iconEl.classList.add('hidden');
                waveEl.classList.remove('hidden');
            } else {
                iconEl.classList.remove('hidden');
                waveEl.classList.add('hidden');
            }
        }

        if (window.jarvisCompanion3D) {
            window.jarvisCompanion3D.setState(newState);
        }
        this.updateVisualControls();
    }

    updateStatus(text, badgeState = null) {
        if (this.statusMsg) this.statusMsg.innerText = text;
    }

    updateVisualControls() {
        if (this.convToggleBtn) {
            if (this.isContinuous) {
                this.convToggleBtn.className = 'jarvis-btn-conv-toggle state-active';
                if (this.convIcon) this.convIcon.innerHTML = '<svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="currentColor"><rect x="4" y="4" width="16" height="16" rx="2"/></svg>';
                if (this.convLabel) this.convLabel.innerText = 'End Conversation';
                if (this.activeToolsContainer) this.activeToolsContainer.classList.remove('hidden');
            } else {
                this.convToggleBtn.className = 'jarvis-btn-conv-toggle state-start';
                if (this.convIcon) this.convIcon.innerHTML = '<svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="23"/><line x1="8" y1="23" x2="16" y2="23"/></svg>';
                if (this.convLabel) this.convLabel.innerText = 'Start Hands-Free Conversation';
                if (this.activeToolsContainer) this.activeToolsContainer.classList.add('hidden');
            }
        }

        if (this.pauseBtn) {
            if (this.isPaused) {
                if (this.pauseIcon) this.pauseIcon.innerHTML = '<svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"/></svg>';
                if (this.pauseLabel) this.pauseLabel.innerText = 'Resume';
            } else {
                if (this.pauseIcon) this.pauseIcon.innerHTML = '<svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>';
                if (this.pauseLabel) this.pauseLabel.innerText = 'Pause';
            }
        }

        if (this.micToggleBtn) {
            if (this.isListening && !this.isContinuous) {
                this.micToggleBtn.innerHTML = '<span class="w-2.5 h-2.5 rounded-full bg-rose-500 animate-ping inline-block"></span> <span>Listening... Tap to stop</span>';
                this.micToggleBtn.className = 'px-2.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white font-semibold flex items-center gap-1.5 shadow-sm transition-all text-xs animate-pulse';
            } else {
                this.micToggleBtn.innerHTML = '<svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="23"/><line x1="8" y1="23" x2="16" y2="23"/></svg> <span>Push to Talk</span>';
                this.micToggleBtn.className = 'px-2.5 py-1.5 rounded-lg bg-[var(--lak-bg-surface-elevated)] hover:bg-[var(--lak-bg-surface)] text-[var(--lak-text-primary)] border border-[var(--lak-border)] font-semibold flex items-center gap-1.5 shadow-sm transition-all text-xs';
            }
        }
    }

    togglePanel() {
        if (this.isOpen) {
            this.closePanel();
        } else {
            this.openPanel();
        }
    }

    openPanel() {
        this.isOpen = true;
        if (this.panel) this.panel.classList.add('open');
        this.closeContextMenu();
        this.updateVisualControls();
    }

    closePanel() {
        this.isOpen = false;
        if (this.panel) this.panel.classList.remove('open');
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
                    window.location.href = actionUrl;
                };
            }
            alertEl.classList.remove('hidden');
        }
    }
}

// Auto-instantiate
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => new JarvisOrbController());
} else {
    new JarvisOrbController();
}
