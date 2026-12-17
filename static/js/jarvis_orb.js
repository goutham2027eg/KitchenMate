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
        return window.mayaVoice.state ? window.mayaVoice.state.toLowerCase() : 'idle';
    }

    get isContinuous() {
        return window.mayaVoice ? window.mayaVoice.isContinuous : false;
    }

    get isPaused() {
        return window.mayaVoice ? window.mayaVoice.isPaused : false;
    }

    get isSpeaking() {
        return window.mayaVoice ? (window.mayaVoice.state === 'SPEAKING') : false;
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

        if (this.langSelect) {
            this.langSelect.value = this.selectedLang;
            this.langSelect.addEventListener('change', (e) => this.setLanguage(e.target.value));
        }

        if (this.convToggleBtn) {
            this.convToggleBtn.addEventListener('click', () => this.toggleConversation());
        }

        if (this.pauseBtn) {
            this.pauseBtn.addEventListener('click', () => this.togglePause());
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
            const orbState = (st === 'PROCESSING' || st === 'THINKING' || st === 'INTERRUPTING') ? 'thinking' : ((st === 'PAUSED' || st === 'IDLE') ? 'idle' : st.toLowerCase());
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
        if (window.mayaVoice) {
            window.mayaVoice.handleMicButtonClick();
        }
    }

    handleUserVoiceInput(query) {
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
        this.setState('doing');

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
            if (data.ui_event) {
                window.dispatchEvent(new CustomEvent('jarvis-action-event', { detail: data.ui_event }));
            }
            this.setState('done');
            return data;
        } catch (err) {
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
    }

    updateStatus(text, badgeState = null) {
        if (this.statusMsg) this.statusMsg.innerText = text;
    }

    updateVisualControls() {
        if (this.convToggleBtn) {
            if (this.isContinuous) {
                this.convToggleBtn.className = 'jarvis-btn-conv-toggle state-active';
                if (this.convIcon) this.convIcon.innerText = '🛑';
                if (this.convLabel) this.convLabel.innerText = 'End Conversation';
                if (this.activeToolsContainer) this.activeToolsContainer.classList.remove('hidden');
            } else {
                this.convToggleBtn.className = 'jarvis-btn-conv-toggle state-start';
                if (this.convIcon) this.convIcon.innerText = '🎙️';
                if (this.convLabel) this.convLabel.innerText = 'Start Hands-Free Conversation';
                if (this.activeToolsContainer) this.activeToolsContainer.classList.add('hidden');
            }
        }

        if (this.pauseBtn) {
            if (this.isPaused) {
                if (this.pauseIcon) this.pauseIcon.innerText = '▶️';
                if (this.pauseLabel) this.pauseLabel.innerText = 'Resume';
            } else {
                if (this.pauseIcon) this.pauseIcon.innerText = '⏸️';
                if (this.pauseLabel) this.pauseLabel.innerText = 'Pause';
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
