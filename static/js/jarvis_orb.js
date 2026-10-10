/**
 * JARVIS Floating Orb Controller
 * Persistent Voice Assistant & Full App Orchestrator
 */

class JarvisOrbController {
    constructor() {
        this.state = 'idle'; // idle | listening | thinking | doing | done | error
        this.isOpen = false;
        this.recognition = null;
        this.isListening = false;
        this.currentUtterance = null;
        this.persona = localStorage.getItem('jarvis_persona') || 'ravi';
        this.mode = 'full-control'; // default
        this.longPressTimer = null;

        this.initElements();
        this.initSpeechRecognition();
        this.loadPreferences();
        this.bindEvents();

        // Expose debugging / scripting API
        window.jarvisOrb = this;
        window.jarvis = {
            say: (text) => this.speak(text),
            do: (tool, args) => this.executeAction(tool, args),
            navigate: (path) => window.jarvisActions?.navigate(path),
            setState: (st) => this.setState(st),
            showAlert: (msg, label, url) => this.showContextAlert(msg, label, url),
            controller: this
        };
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

    initElements() {
        this.container = document.getElementById('jarvis-orb-container');
        this.orbBtn = document.getElementById('jarvis-orb-btn');
        this.panel = document.getElementById('jarvis-panel');
        this.statusText = document.getElementById('jarvis-status-text');
        this.transcriptText = document.getElementById('jarvis-transcript-text');
        this.contextMenu = document.getElementById('jarvis-context-menu');
        this.micToggleBtn = document.getElementById('jarvis-mic-toggle');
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

    initSpeechRecognition() {
        const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
        if (!SpeechRec) {
            console.warn('Speech Recognition not supported in this browser.');
            return;
        }

        this.recognition = new SpeechRec();
        this.recognition.continuous = true;
        this.recognition.interimResults = true;
        this.recognition.lang = 'en-IN'; // Works very well for Indian English + Tanglish

        this.recognition.onstart = () => {
            this.isListening = true;
            this.setState('listening');
            this.updateStatus('Listening... (Pesunga)');
        };

        this.recognition.onresult = (event) => {
            let interimTranscript = '';
            let finalTranscript = '';

            for (let i = event.resultIndex; i < event.results.length; ++i) {
                if (event.results[i].isFinal) {
                    finalTranscript += event.results[i][0].transcript;
                } else {
                    interimTranscript += event.results[i][0].transcript;
                }
            }

            const currentSpeech = finalTranscript || interimTranscript;
            if (this.transcriptText && currentSpeech) {
                this.transcriptText.innerText = currentSpeech;
            }

            if (finalTranscript.trim().length > 0) {
                this.handleUserVoiceInput(finalTranscript.trim());
            }
        };

        this.recognition.onerror = (event) => {
            console.warn('Speech error:', event.error);
            if (event.error !== 'no-speech') {
                this.setState('error');
                setTimeout(() => this.setState('idle'), 2000);
            }
        };

        this.recognition.onend = () => {
            this.isListening = false;
            if (this.state === 'listening') {
                this.setState('idle');
                this.updateStatus('Tap to speak with JARVIS');
            }
        };
    }

    bindEvents() {
        if (!this.orbBtn) return;

        // Click on orb toggles voice panel or speech
        this.orbBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            this.togglePanel();
        });

        // Long press / right click for context menu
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

        // Close menus when clicking outside
        document.addEventListener('click', (e) => {
            if (!this.container.contains(e.target)) {
                this.closePanel();
                this.closeContextMenu();
            }
        });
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

        // Notify 3D Companion Directly and Broadcast
        if (window.jarvisCompanion3D) {
            window.jarvisCompanion3D.setState(newState);
        }
        window.dispatchEvent(new CustomEvent('jarvis-state-change', { detail: { state: newState } }));

        if (newState === 'error') {
            window.motionPriorityManager?.request(window.motionPriorityManager.PRIORITIES.P0_CRITICAL, 600);
        } else if (newState === 'listening' || newState === 'doing' || newState === 'speaking') {
            window.motionPriorityManager?.request(window.motionPriorityManager.PRIORITIES.P1_USER_ACTION, 800);
        }

        if (newState === 'done') {
            setTimeout(() => {
                if (this.state === 'done') this.setState('idle');
            }, 1800);
        }
    }

    updateStatus(text) {
        if (this.statusText) this.statusText.innerText = text;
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
        if (!this.isListening) {
            this.startListening();
        }
    }

    closePanel() {
        this.isOpen = false;
        if (this.panel) this.panel.classList.remove('open');
    }

    toggleContextMenu() {
        if (this.contextMenu) {
            this.contextMenu.classList.toggle('open');
        }
    }

    closeContextMenu() {
        if (this.contextMenu) {
            this.contextMenu.classList.remove('open');
        }
    }

    toggleListening() {
        if (this.isListening) {
            this.stopListening();
        } else {
            this.startListening();
        }
    }

    startListening() {
        if (!this.recognition) return;
        // Stop any ongoing speech
        if ('speechSynthesis' in window) {
            window.speechSynthesis.cancel();
        }
        try {
            this.recognition.start();
        } catch (e) {
            // Already started
        }
    }

    stopListening() {
        if (!this.recognition) return;
        try {
            this.recognition.stop();
        } catch (e) {}
        this.setState('idle');
        this.updateStatus('Paused');
    }

    async handleUserVoiceInput(query) {
        console.log('🎤 JARVIS heard:', query);
        this.stopListening();
        this.setState('thinking');
        this.updateStatus('Thinking...');
        if (this.transcriptText) this.transcriptText.innerText = query;

        try {
            const res = await fetch('/api/voice/interact', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    query: query,
                    current_page: window.location.pathname
                })
            });
            const data = await res.json();

            if (data.status === 'success' || data.response) {
                const reply = data.response || 'Action completed';
                if (this.transcriptText) this.transcriptText.innerText = reply;
                this.updateStatus(data.intent === 'RECIPE_INSTRUCTIONS' ? 'Recipe Ready 🍳' : (data.tools_called?.length ? 'Action Executed ✨' : 'Answer Ready ✨'));
                
                if (data.tools_called && data.tools_called.length > 0) {
                    this.setState('doing');
                } else {
                    this.setState('speaking');
                }

                // If tool was executed and returned UI event, dispatch it
                if (data.ui_event) {
                    window.dispatchEvent(new CustomEvent('jarvis-action-event', { detail: data.ui_event }));
                }

                // Speak reply aloud
                await this.speak(reply);
                this.setState('done');
            } else {
                this.setState('error');
                this.updateStatus(data.error || 'Could not execute');
                await this.speak(data.error || "Sorry, I couldn't complete that.");
                setTimeout(() => this.setState('idle'), 2000);
            }
        } catch (err) {
            console.error('JARVIS interact error:', err);
            this.setState('error');
            this.updateStatus('Connection failed');
            setTimeout(() => this.setState('idle'), 2000);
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
        const message = humanMessages[toolName] || 'Executing kitchen action...';
        this.updateStatus(message);
        this.setState('doing');

        try {
            const res = await fetch('/api/jarvis/action', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ tool_name: toolName, args: args })
            });
            const data = await res.json();
            if (data.ui_event) {
                window.dispatchEvent(new CustomEvent('jarvis-action-event', { detail: data.ui_event }));
            }
            this.setState('done');
            return data;
        } catch (err) {
            this.setState('error');
            return { success: false, error: err.message };
        }
    }

    async speak(text) {
        if (!text) return;

        // Try server-side TTS first (Cartesia / Google Cloud / Cache)
        try {
            const res = await fetch('/api/voice/preview', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    text: text,
                    preset: this.persona === 'maya' ? 'maya_young' : 'ravi_young'
                })
            });

            if (res.ok) {
                const blob = await res.blob();
                if (blob.size > 200) {
                    const audioUrl = URL.createObjectURL(blob);
                    const audio = new Audio(audioUrl);
                    this.currentAudio = audio;
                    return new Promise((resolve) => {
                        audio.onended = () => {
                            this.currentAudio = null;
                            resolve();
                        };
                        audio.onerror = () => {
                            this.currentAudio = null;
                            this.fallbackSpeechSynthesis(text).then(resolve);
                        };
                        audio.play().catch(() => {
                            this.fallbackSpeechSynthesis(text).then(resolve);
                        });
                    });
                }
            }
        } catch (e) {}

        // Fallback
        return this.fallbackSpeechSynthesis(text);
    }

    fallbackSpeechSynthesis(text) {
        return new Promise((resolve) => {
            if (!('speechSynthesis' in window) || !text) {
                resolve();
                return;
            }

            window.speechSynthesis.cancel();
            window.speechSynthesis.resume();

            const utterance = new SpeechSynthesisUtterance(text);
            this.currentUtterance = utterance;

            utterance.rate = 1.05;
            utterance.pitch = this.persona === 'maya' ? 1.15 : 0.95;

            const voices = window.speechSynthesis.getVoices();
            const preferredVoice = voices.find(v => v.lang.includes('IN') || v.name.includes('India') || v.lang.includes('en-GB'));
            if (preferredVoice) {
                utterance.voice = preferredVoice;
            }

            utterance.onend = () => {
                this.currentUtterance = null;
                resolve();
            };

            utterance.onerror = () => {
                this.currentUtterance = null;
                resolve();
            };

            window.speechSynthesis.speak(utterance);
        });
    }

    setQuietMode(minutes = 30) {
        this.executeAction('set_quiet_mode', { minutes });
        this.closeContextMenu();
    }
}

// Auto-instantiate
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => new JarvisOrbController());
} else {
    new JarvisOrbController();
}
