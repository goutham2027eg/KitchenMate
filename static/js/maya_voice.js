/**
 * Kitchen Mate Maya — Unified Master Voice Controller & State Machine
 * Authoritative Speech Recognition, TTS Synthesis, Local Intent Router & Hands-Free Loop.
 * 
 * Target: Windows 10/11, 4 GB RAM, Free ($0), Offline-First.
 * Authoritative States:
 *   - IDLE
 *   - WAKE_WORD_DETECTION
 *   - LISTENING
 *   - PROCESSING
 *   - SPEAKING
 *   - PAUSED
 *   - ERROR
 */

class MayaVoiceEngine {
  constructor() {
    // 0. Default Audio & Speech Settings
    this.defaultSettings = {
      rate: 0.95,
      pitch: 1.05,
      volume: 1.0
    };

    // 1. Authoritative State Machine Definition
    this.STATES = {
      IDLE: 'IDLE',
      WAKE_WORD_DETECTION: 'WAKE_WORD_DETECTION',
      LISTENING: 'LISTENING',
      THINKING: 'THINKING',
      PROCESSING: 'THINKING', // alias for backward compatibility
      ACTING: 'ACTING',
      SPEAKING: 'SPEAKING',
      INTERRUPTING: 'INTERRUPTING',
      PAUSED: 'PAUSED',
      ERROR: 'ERROR'
    };
    this.state = this.STATES.IDLE;
    this.activeTurnId = 0;
    this.activeAbortController = null;

    // 2. Microphone & Audio Concurrency Ownership
    this.recognition = null;
    this.isMicActive = false;
    this.isStartingRecognition = false;
    this.isStoppingRecognition = false;
    this.isContinuous = false;
    this.isPaused = false;
    this.silenceTimer = null;
    this.restartDebounceTimer = null;
    this.lastProcessedText = '';
    this.lastProcessedTime = 0;
    this.turnCount = 0;

    // 3. Browser Speech Synthesis Engine
    this.synthesis = ('speechSynthesis' in window) ? window.speechSynthesis : null;
    this.voices = [];
    this.selectedVoice = null;
    this.currentUtterance = null;
    this.currentAudio = null;
    this.speechRequestId = 0;
    this.userSettings = {
      rate: parseFloat(localStorage.getItem('maya_voice_rate')) || 0.95,
      pitch: parseFloat(localStorage.getItem('maya_voice_pitch')) || 1.05,
      lang: localStorage.getItem('maya_speech_lang') || 'en-IN',
      wakeWordEnabled: localStorage.getItem('maya_wakeword_enabled') !== 'false'
    };

    // 4. Pending Confirmation Tracking for Consequential Actions
    this.pendingConfirmation = null; // { action: string, tool: string, args: object, description: string }

    // Initialize core subsystems
    this.initVoiceDiscovery();
    this.initDOM();
    this.initSpeechRecognition();
    this.bindWindowEvents();
  }

  // =========================================================
  // Voice Discovery & Speech Synthesis Helpers
  // =========================================================

  initVoiceDiscovery() {
    if (!this.synthesis) return;
    const updateVoices = () => {
      try {
        this.voices = this.synthesis.getVoices() || [];
        this.selectedVoice = this.getVoiceForText('');
        this.populateSettingsVoices();
      } catch (e) {
        console.warn('[MayaVoice] Voice update failed:', e);
      }
    };
    updateVoices();
    if (this.synthesis.onvoiceschanged !== undefined) {
      this.synthesis.onvoiceschanged = updateVoices;
    }
  }

  isFemaleVoice(voice) {
    if (!voice || !voice.name) return false;
    const name = voice.name.toLowerCase();
    if (/\b(?:male|david|george|mark|ravi|prabhat|daniel|alex|fred)\b/.test(name)) return false;
    return /\b(?:female|zira|veena|samantha|karen|victoria|heera|neerja|swara|aditi|anjali|priya|woman|girl)\b/.test(name);
  }

  rankVoice(v, isTamil) {
    if (!v || !v.name) return -100;
    const name = v.name.toLowerCase();
    const lang = (v.lang || '').toLowerCase();
    let score = 0;

    // Highest bonus for Natural / Online neural voices on Windows Edge
    if (name.includes('natural') || name.includes('online')) score += 60;

    if (isTamil) {
      if (lang.startsWith('ta')) score += 100;
      if (name.includes('swara') || name.includes('pallavi')) score += 40;
    } else {
      // Indian English
      if (lang.includes('en-in') || lang.includes('en_in')) score += 45;
      else if (lang.startsWith('en')) score += 20;

      // Female voice preference for Maya
      if (this.isFemaleVoice(v)) score += 35;
      if (name.includes('heera')) score += 30;
      if (name.includes('neerja')) score += 30;
      if (name.includes('jenny')) score += 25;
      if (name.includes('zira')) score += 20;
      if (name.includes('veena')) score += 20;
    }
    return score;
  }

  getVoiceForText(text = '') {
    if (!this.voices || this.voices.length === 0) {
      this.voices = (this.synthesis ? this.synthesis.getVoices() : []) || [];
    }
    if (!this.voices.length) return null;

    // Check if user explicitly chose a voice in settings
    const storedVoiceURI = localStorage.getItem('maya_preferred_voice_uri');
    if (storedVoiceURI) {
      const preferred = this.voices.find(v => v.voiceURI === storedVoiceURI);
      if (preferred) return preferred;
    }

    const isTamil = /[\u0B80-\u0BFF]/.test(text) || (this.userSettings.lang || '').startsWith('ta');
    const sorted = [...this.voices].sort((a, b) => this.rankVoice(b, isTamil) - this.rankVoice(a, isTamil));
    return sorted[0] || this.voices[0];
  }

  populateSettingsVoices() {
    const badge = document.getElementById('detectedVoiceBadge');
    const nameEl = document.getElementById('detectedVoiceName');
    const selectEl = document.getElementById('speechVoiceSelect');
    const active = this.selectedVoice || this.getVoiceForText('');

    if (active) {
      if (badge) badge.textContent = active.lang || 'en-IN';
      if (nameEl) nameEl.textContent = active.name || 'System Voice';
    }

    if (selectEl && this.voices.length > 0) {
      selectEl.innerHTML = '';
      const isTamil = (this.userSettings.lang || '').startsWith('ta');
      const sorted = [...this.voices].sort((a, b) => this.rankVoice(b, isTamil) - this.rankVoice(a, isTamil));

      sorted.forEach(v => {
        const opt = document.createElement('option');
        opt.value = v.voiceURI;
        const isNatural = v.name.toLowerCase().includes('natural');
        const isFemale = this.isFemaleVoice(v);
        opt.textContent = `${v.name} (${v.lang})${isNatural ? ' ✨ Natural' : ''}${isFemale ? ' 👩' : ''}`;
        if (active && v.voiceURI === active.voiceURI) {
          opt.selected = true;
        }
        selectEl.appendChild(opt);
      });

      if (!selectEl._boundMaya) {
        selectEl._boundMaya = true;
        selectEl.addEventListener('change', (e) => {
          const chosenURI = e.target.value;
          localStorage.setItem('maya_preferred_voice_uri', chosenURI);
          this.selectedVoice = this.voices.find(v => v.voiceURI === chosenURI) || null;
          if (nameEl && this.selectedVoice) nameEl.textContent = this.selectedVoice.name;
          window.showToast?.(`Voice updated to: ${this.selectedVoice?.name}`, 'success');
        });
      }
    }
  }

  // =========================================================
  // State Machine Management
  // =========================================================

  setState(newState, detail = {}) {
    const previousState = this.state;
    if (!this.STATES[newState]) {
      console.warn(`[MayaVoice] Invalid state: ${newState}`);
      return;
    }
    this.state = newState;

    const message = detail.message || this.getDefaultStateMessage(newState);
    console.debug(`[MayaVoice State] ${previousState} -> ${newState}: ${message}`);

    // Update Visual Controls Across All Kitchen Mate Components
    this.syncUI(newState, message, detail);

    // Dispatch global CustomEvents for external components (3D scene, orb, charts)
    window.dispatchEvent(new CustomEvent('maya:state-change', {
      detail: {
        state: newState.toLowerCase(),
        rawState: newState,
        previousState: previousState,
        message: message,
        isContinuous: this.isContinuous,
        ...detail
      }
    }));

    window.dispatchEvent(new CustomEvent('jarvis-state-change', {
      detail: {
        state: this.mapToOrbState(newState),
        rawState: newState
      }
    }));
  }

  getDefaultStateMessage(st) {
    switch (st) {
      case this.STATES.IDLE:
        return this.isContinuous ? 'Ready for next command' : "Ready. Tap 'Start Hands-Free' or Push to Talk";
      case this.STATES.WAKE_WORD_DETECTION:
        return "Listening for 'Hey Maya'...";
      case this.STATES.LISTENING:
        return this.userSettings.lang.startsWith('ta') ? 'Listening... தமிழில் பேசுங்கள்' : 'Listening... Speak now';
      case this.STATES.THINKING:
      case this.STATES.PROCESSING:
        return 'Thinking & processing action...';
      case this.STATES.ACTING:
        return 'Executing kitchen action...';
      case this.STATES.SPEAKING:
        return 'Maya is speaking (tap or say Stop to interrupt)...';
      case this.STATES.INTERRUPTING:
        return 'Interrupted. Resuming hands-free...';
      case this.STATES.PAUSED:
        return 'Listening paused. Tap Resume to continue.';
      case this.STATES.ERROR:
        return 'Error occurred. Tap mic to retry.';
      default:
        return 'Ready';
    }
  }

  mapToOrbState(st) {
    switch (st) {
      case this.STATES.WAKE_WORD_DETECTION: return 'wakeword';
      case this.STATES.LISTENING: return 'listening';
      case this.STATES.THINKING:
      case this.STATES.PROCESSING: return 'thinking';
      case this.STATES.ACTING: return 'doing';
      case this.STATES.SPEAKING: return 'speaking';
      case this.STATES.INTERRUPTING: return 'thinking';
      case this.STATES.PAUSED: return 'idle';
      case this.STATES.ERROR: return 'error';
      default: return 'idle';
    }
  }

  // =========================================================
  // UI Synchronization Across App Elements
  // =========================================================

  initDOM() {
    // Cache common DOM hooks if present on active page
    this.dom = {
      orbBtn: document.getElementById('jarvis-orb-btn'),
      panel: document.getElementById('jarvis-panel'),
      statusBadge: document.getElementById('jarvis-status-badge'),
      stateText: document.getElementById('jarvis-state-text'),
      statusMsg: document.getElementById('jarvis-status-msg'),
      transcriptText: document.getElementById('jarvis-transcript-text'),
      textInput: document.getElementById('jarvis-text-input'),
      textForm: document.getElementById('jarvis-text-form'),
      hubBtn: document.getElementById('hubConvToggleBtn'),
      hubIcon: document.getElementById('hubConvIcon'),
      hubLabel: document.getElementById('hubConvLabel'),
      hubPauseBtn: document.getElementById('hubConvPauseBtn'),
      hubPauseIcon: document.getElementById('hubPauseIcon'),
      hubPauseLabel: document.getElementById('hubPauseLabel'),
      hubStopBtn: document.getElementById('hubConvStopBtn'),
      hubBadge: document.getElementById('hubStateBadge'),
      hubStateText: document.getElementById('hubStateText'),
      hubLiveStatus: document.getElementById('hubLiveStatusText'),
      mainMicBtn: document.getElementById('mainMicBtn'),
      inlineMicBtn: document.getElementById('inlineMicBtn'),
      micToggleBtn: document.getElementById('jarvis-mic-toggle'),
      micStateLabel: document.getElementById('micStateLabel'),
      micWaveform: document.getElementById('micWaveform'),
      liveTranscript: document.getElementById('liveTranscript'),
      charAvatar: document.getElementById('assistantCharacterAvatar'),
      wakeWordToggle: document.getElementById('jarvis-wakeword-toggle')
    };

    // Bind text fallback form if present
    if (this.dom.textForm && !this.dom.textForm._boundMaya) {
      this.dom.textForm._boundMaya = true;
      this.dom.textForm.addEventListener('submit', (e) => {
        e.preventDefault();
        const text = this.dom.textInput?.value?.trim();
        if (text) {
          this.dom.textInput.value = '';
          this.processInput(text);
        }
      });
    }

    // Bind wake word toggle
    if (this.dom.wakeWordToggle && !this.dom.wakeWordToggle._boundMaya) {
      this.dom.wakeWordToggle._boundMaya = true;
      this.dom.wakeWordToggle.checked = Boolean(this.userSettings.wakeWordEnabled);
      this.dom.wakeWordToggle.addEventListener('change', (e) => {
        this.setWakeWordEnabled(Boolean(e.target.checked));
      });
    }

    document.querySelectorAll('.maya-wakeword-toggle, [data-maya-wakeword]').forEach(cb => {
      if (!cb._boundMaya) {
        cb._boundMaya = true;
        cb.checked = Boolean(this.userSettings.wakeWordEnabled);
        cb.addEventListener('change', (e) => {
          this.setWakeWordEnabled(Boolean(e.target.checked));
        });
      }
    });

    // Bind Assistant Page Hub buttons if present
    if (this.dom.hubBtn && !this.dom.hubBtn._boundMaya) {
      this.dom.hubBtn._boundMaya = true;
      this.dom.hubBtn.addEventListener('click', (e) => {
        e.preventDefault();
        this.toggleContinuous();
      });
    }

    if (this.dom.hubPauseBtn && !this.dom.hubPauseBtn._boundMaya) {
      this.dom.hubPauseBtn._boundMaya = true;
      this.dom.hubPauseBtn.addEventListener('click', (e) => {
        e.preventDefault();
        this.togglePause();
      });
    }

    if (this.dom.hubStopBtn && !this.dom.hubStopBtn._boundMaya) {
      this.dom.hubStopBtn._boundMaya = true;
      this.dom.hubStopBtn.addEventListener('click', (e) => {
        e.preventDefault();
        this.interrupt();
      });
    }

    document.querySelectorAll('.maya-stop-btn').forEach(btn => {
      if (!btn._boundMaya) {
        btn._boundMaya = true;
        btn.addEventListener('click', (e) => {
          e.preventDefault();
          this.interrupt();
        });
      }
    });

    // Bind push-to-talk mic button
    if (this.dom.mainMicBtn && !this.dom.mainMicBtn._boundMaya) {
      this.dom.mainMicBtn._boundMaya = true;
      this.dom.mainMicBtn.addEventListener('click', (e) => {
        e.preventDefault();
        this.handleMicButtonClick();
      });
    }

    if (this.dom.inlineMicBtn && !this.dom.inlineMicBtn._boundMaya) {
      this.dom.inlineMicBtn._boundMaya = true;
      this.dom.inlineMicBtn.addEventListener('click', (e) => {
        e.preventDefault();
        this.handleMicButtonClick();
      });
    }

    if (this.dom.micToggleBtn && !this.dom.micToggleBtn._boundMaya) {
      this.dom.micToggleBtn._boundMaya = true;
      this.dom.micToggleBtn.addEventListener('click', (e) => {
        e.preventDefault();
        this.handleMicButtonClick();
      });
    }

    document.querySelectorAll('.maya-mic-btn, [data-maya-mic]').forEach(btn => {
      if (!btn._boundMaya) {
        btn._boundMaya = true;
        btn.addEventListener('click', (e) => {
          e.preventDefault();
          this.handleMicButtonClick();
        });
      }
    });
  }

  syncUI(st, message, detail) {
    const orbState = this.mapToOrbState(st);

    // 1. Orb Button & 3D Entity
    if (this.dom.orbBtn) {
      this.dom.orbBtn.className = `jarvis-orb-btn jarvis-3d-companion state-${orbState}`;
    }

    // 2. Panel State Badge & Label
    if (this.dom.statusBadge) {
      this.dom.statusBadge.className = `jarvis-live-state-badge state-${st.toLowerCase()}`;
    }
    if (this.dom.stateText) {
      this.dom.stateText.innerText = st;
    }
    if (this.dom.statusMsg) {
      this.dom.statusMsg.innerText = message;
    }

    // 3. Assistant Hub Badge & Text
    if (this.dom.hubBadge) {
      this.dom.hubBadge.className = `jarvis-live-state-badge state-${st.toLowerCase()}`;
    }
    if (this.dom.hubStateText) {
      this.dom.hubStateText.innerText = st;
    }
    if (this.dom.hubLiveStatus) {
      this.dom.hubLiveStatus.innerText = message;
    }

    // 4. Main Mic Button & Labels
    if (this.dom.mainMicBtn) {
      this.dom.mainMicBtn.classList.remove('state-idle', 'state-listening', 'state-thinking', 'state-speaking', 'state-paused', 'state-error');
      this.dom.mainMicBtn.classList.add(`state-${orbState}`);
    }
    if (this.dom.micToggleBtn) {
      if (st === this.STATES.LISTENING && !this.isContinuous) {
        this.dom.micToggleBtn.className = 'px-2.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white font-semibold flex items-center gap-1.5 shadow-sm transition-all text-xs animate-pulse';
        this.dom.micToggleBtn.innerHTML = '<span class="w-2 h-2 rounded-full bg-white animate-ping"></span> <span>Listening... Tap to stop</span>';
      } else {
        this.dom.micToggleBtn.className = 'px-2.5 py-1.5 rounded-lg bg-[var(--km-surface-2)] hover:bg-[var(--km-surface)] text-[var(--km-text)] font-semibold flex items-center gap-1.5 shadow-sm transition-all text-xs border border-[var(--km-border)]';
        this.dom.micToggleBtn.innerHTML = '<svg class="w-3.5 h-3.5 text-emerald-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/></svg> <span>Push to Talk</span>';
      }
    }
    if (this.dom.charAvatar) {
      this.dom.charAvatar.classList.remove('character-idle', 'character-listening', 'character-thinking', 'character-speaking');
      this.dom.charAvatar.classList.add(`character-${orbState}`);
    }
    if (this.dom.micStateLabel) {
      this.dom.micStateLabel.innerText = message;
    }
    if (this.dom.micWaveform) {
      if (st === this.STATES.LISTENING) {
        this.dom.micWaveform.classList.remove('hidden');
      } else {
        this.dom.micWaveform.classList.add('hidden');
      }
    }

    // 5. Continuous Hands-Free Buttons
    this.updateContinuousButtons();
  }

  updateDialogueCards(userQuery, assistantReply) {
    const formattedHtml = `
      <div class="space-y-1">
        ${userQuery ? `<div class="text-[11px] text-[var(--km-text-muted)] font-medium">You: "${this.cleanText(userQuery)}"</div>` : ''}
        ${assistantReply ? `<div class="text-[12px] text-emerald-400 font-semibold">Maya: "${this.cleanText(assistantReply)}"</div>` : ''}
      </div>
    `;

    if (this.dom.transcriptText) {
      if (userQuery && assistantReply) {
        this.dom.transcriptText.innerHTML = formattedHtml;
      } else if (assistantReply) {
        this.dom.transcriptText.innerHTML = `<div class="text-[12px] text-emerald-400 font-semibold">Maya: "${this.cleanText(assistantReply)}"</div>`;
      } else if (userQuery) {
        this.dom.transcriptText.innerHTML = `<div class="text-[11px] text-[var(--km-text-muted)] font-medium">You: "${this.cleanText(userQuery)}"</div>`;
      }
    }

    if (this.dom.liveTranscript) {
      if (userQuery && assistantReply) {
        this.dom.liveTranscript.innerHTML = formattedHtml;
      } else if (assistantReply) {
        this.dom.liveTranscript.innerHTML = `<div class="text-[12px] text-emerald-400 font-semibold truncate">Maya: "${this.cleanText(assistantReply)}"</div>`;
      } else if (userQuery) {
        this.dom.liveTranscript.innerHTML = `<div class="text-[11px] text-[var(--km-text-muted)] font-medium truncate">You: "${this.cleanText(userQuery)}"</div>`;
      }
    }
  }

  updateContinuousButtons() {
    if (this.dom.hubBtn) {
      if (this.isContinuous) {
        this.dom.hubBtn.className = 'px-5 py-2.5 rounded-2xl font-bold text-xs shadow-md flex items-center gap-2 transition-all transform hover:scale-[1.02] active:scale-95 bg-rose-600 hover:bg-rose-500 text-white animate-pulse';
        if (this.dom.hubIcon) this.dom.hubIcon.innerHTML = '<svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="currentColor"><rect x="4" y="4" width="16" height="16" rx="2"/></svg>';
        if (this.dom.hubLabel) this.dom.hubLabel.innerText = 'End Conversation';
        if (this.dom.hubPauseBtn) this.dom.hubPauseBtn.classList.remove('hidden');
      } else {
        this.dom.hubBtn.className = 'px-5 py-2.5 rounded-2xl font-bold text-xs shadow-md flex items-center gap-2 transition-all transform hover:scale-[1.02] active:scale-95 bg-gradient-to-r from-emerald-600 to-emerald-500 hover:from-emerald-500 hover:to-emerald-400 text-white';
        if (this.dom.hubIcon) this.dom.hubIcon.innerHTML = '<svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/></svg>';
        if (this.dom.hubLabel) this.dom.hubLabel.innerText = 'Start Hands-Free Conversation';
        if (this.dom.hubPauseBtn) this.dom.hubPauseBtn.classList.add('hidden');
      }
    }

    if (this.dom.hubPauseBtn) {
      if (this.isPaused) {
        if (this.dom.hubPauseIcon) this.dom.hubPauseIcon.innerText = '>';
        if (this.dom.hubPauseLabel) this.dom.hubPauseLabel.innerText = 'Resume';
      } else {
        if (this.dom.hubPauseIcon) this.dom.hubPauseIcon.innerText = '||';
        if (this.dom.hubPauseLabel) this.dom.hubPauseLabel.innerText = 'Pause';
      }
    }
  }

  updateTranscript(text) {
    if (this.dom.transcriptText) this.dom.transcriptText.innerText = text;
    if (this.dom.liveTranscript) {
      this.dom.liveTranscript.innerText = text;
      this.dom.liveTranscript.classList.remove('hidden');
    }
  }

  // =========================================================
  // Speech Recognition (Single Microphone Owner)
  // =========================================================

  initSpeechRecognition() {
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRec) {
      console.warn('[MayaVoice] Web Speech Recognition not available in this browser. Running text & local command mode.');
      if (!window.isSecureContext && window.location.hostname !== 'localhost' && window.location.hostname !== '127.0.0.1') {
        window.showToast?.('Microphone requires a secure origin. Please open http://localhost:5000 in your browser.', 'warning');
      }
      return;
    }

    try {
      this.recognition = new SpeechRec();
      this.recognition.continuous = true;
      this.recognition.interimResults = true;
      this.recognition.maxAlternatives = 1;
      this.recognition.lang = this.userSettings.lang;

      this.recognition.onstart = () => {
        clearTimeout(this._startWatchdog);
        this.isMicActive = true;
        this.isStartingRecognition = false;
        if (this.state !== this.STATES.SPEAKING && this.state !== this.STATES.THINKING && !this.isPaused) {
          if (!this.isContinuous && this.userSettings.wakeWordEnabled) {
            this.setState(this.STATES.WAKE_WORD_DETECTION, { message: "Listening for 'Hey Maya'..." });
          } else {
            this.setState(this.STATES.LISTENING);
          }
        }
      };

      this.recognition.onspeechstart = () => {
        // Instant Barge-In: immediately interrupt active speech playback when user begins speaking
        if (this.state === this.STATES.SPEAKING) {
          console.debug('[MayaVoice] Barge-in triggered by onspeechstart.');
          this.interrupt();
        }
      };

      this.recognition.onresult = (event) => {
        let interimText = '';
        let finalText = '';

        for (let i = event.resultIndex; i < event.results.length; ++i) {
          const item = event.results[i];
          if (item.isFinal) {
            finalText += item[0].transcript;
          } else {
            interimText += item[0].transcript;
          }
        }

        const candidate = (finalText || interimText).trim();

        // 1. Voice Barge-In Interruption Detection while SPEAKING or THINKING:
        if (this.state === this.STATES.SPEAKING || this.state === this.STATES.THINKING) {
          const stopCandidate = candidate.toLowerCase();
          // Check for explicit stop / quiet / silence / end hands-free phrases
          if (/(?:\b(?:maya\s+)?(?:stop(?:\s+talking|\s+speaking|\s+listening)?|be\s+quiet|silence|shut\s+up|pause|cancel|pesadha|pesatha|enough)\b)/i.test(stopCandidate)) {
            if (/(?:stop\s+listening|exit\s+hands-?free|end\s+conversation|kelkatha)/i.test(stopCandidate)) {
              this.endContinuous();
            } else {
              this.interrupt();
            }
            return;
          }
          // Echo Protection: Ignore non-stop speech to prevent Maya from echoing herself
          return;
        }

        // 2. User-Controlled Wake-Word Spotting ("Hey Maya"):
        if (this.state === this.STATES.WAKE_WORD_DETECTION || (!this.isContinuous && this.userSettings.wakeWordEnabled)) {
          const wakeMatch = candidate.match(/^(?:(?:hey|hi|hello|ok|okay)?\s*maya[\s,:\-]*)+(.*)$/i);
          if (wakeMatch) {
            const remainder = (wakeMatch[1] || '').trim();
            this.handleWakeWordActivation(remainder);
            return;
          } else {
            // While in wake-word detection mode, ignore unaddressed background speech
            if (candidate && candidate.length > 2) {
              this.updateTranscript(`Listening for 'Hey Maya'... (${candidate})`);
            }
          }
          return;
        }

        if (candidate) {
          this.updateTranscript(`"${candidate}"`);
        }

        // Fast End-of-speech heuristic (Sub-100ms instant turn response)
        if (finalText.trim().length > 0) {
          clearTimeout(this.silenceTimer);
          this.silenceTimer = setTimeout(() => {
            this.processInput(finalText.trim());
          }, 80);
        } else if (interimText.trim().length >= 3) {
          clearTimeout(this.silenceTimer);
          this.silenceTimer = setTimeout(() => {
            if (this.state === this.STATES.LISTENING && interimText.trim().length >= 3) {
              this.processInput(interimText.trim());
            }
          }, 350);
        }
      };

      this.recognition.onerror = (event) => {
        clearTimeout(this._startWatchdog);
        this.isStartingRecognition = false;
        console.warn('[MayaVoice] Recognition error:', event.error);
        if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
          this.isContinuous = false;
          this.isMicActive = false;
          // In standby wake-word mode, do not spam popup error; wait for user gesture to unlock
          if (!this.isContinuous && this.userSettings.wakeWordEnabled) {
            console.debug('[MayaVoice] Standby wake word waiting for user gesture / mic permission.');
            this.attachFirstGestureStandby();
            return;
          }
          let msg = 'Microphone access denied. Please allow microphone permissions in your browser.';
          if (!window.isSecureContext && window.location.hostname !== 'localhost' && window.location.hostname !== '127.0.0.1') {
            msg = 'Speech recognition requires a secure origin. Please access the app via http://localhost:5000.';
          }
          this.setState(this.STATES.ERROR, { message: msg });
          window.showToast?.(msg, 'warning');
        } else if (event.error === 'network') {
          this.setState(this.STATES.ERROR, { message: 'Speech network unavailable. You can type commands below.' });
        } else if (event.error === 'no-speech') {
          // Normal during ambient silence; will auto-restart if continuous or standby
        } else {
          if (!this.isContinuous && !this.userSettings.wakeWordEnabled) {
            this.setState(this.STATES.IDLE);
          }
        }
      };

      this.recognition.onend = () => {
        clearTimeout(this._startWatchdog);
        this.isMicActive = false;
        this.isStartingRecognition = false;

        // Auto-restart loop if continuous mode is enabled and not speaking/thinking/paused
        if (this.isContinuous && !this.isPaused && this.state !== this.STATES.SPEAKING && this.state !== this.STATES.THINKING) {
          clearTimeout(this.restartDebounceTimer);
          this.restartDebounceTimer = setTimeout(() => {
            if (this.isContinuous && !this.isPaused && this.state !== this.STATES.SPEAKING && this.state !== this.STATES.THINKING) {
              this.startListening();
            }
          }, 120);
        } else if (!this.isContinuous && this.userSettings.wakeWordEnabled && !this.isPaused && this.state !== this.STATES.SPEAKING && this.state !== this.STATES.THINKING) {
          // Ambient Standby Wake Word Loop: keep microphone listening for "Hey Maya"
          clearTimeout(this.restartDebounceTimer);
          this.restartDebounceTimer = setTimeout(() => {
            if (!this.isContinuous && this.userSettings.wakeWordEnabled && !this.isPaused && this.state !== this.STATES.SPEAKING && this.state !== this.STATES.THINKING) {
              this.startListening();
            }
          }, 150);
        } else if (!this.isContinuous && this.state !== this.STATES.SPEAKING && this.state !== this.STATES.THINKING) {
          this.setState(this.STATES.IDLE);
        }
      };
    } catch (e) {
      console.warn('[MayaVoice] Error initializing recognizer:', e);
    }
  }

  startListening() {
    if (!this.recognition) {
      const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (SpeechRec) {
        this.initSpeechRecognition();
      }
    }
    if (!this.recognition) {
      this.isContinuous = false;
      let msg = 'Speech recognition not available. Please type commands below.';
      if (!window.isSecureContext && window.location.hostname !== 'localhost' && window.location.hostname !== '127.0.0.1') {
        msg = 'Speech recognition requires a secure context. Please open http://localhost:5000.';
      }
      this.setState(this.STATES.ERROR, { message: msg });
      this.updateTranscript(msg);
      return;
    }
    if (this.isMicActive || this.isStartingRecognition) return;
    if (this.state === this.STATES.SPEAKING) {
      this.stopSpeaking();
    }

    this.isStartingRecognition = true;
    clearTimeout(this._startWatchdog);
    this._startWatchdog = setTimeout(() => {
      if (this.isStartingRecognition) {
        console.warn('[MayaVoice] Start recognition watchdog triggered. Resetting starting lock.');
        this.isStartingRecognition = false;
      }
    }, 2500);

    try {
      this.recognition.start();
    } catch (e) {
      clearTimeout(this._startWatchdog);
      this.isStartingRecognition = false;
      if (e.name === 'InvalidStateError') {
        this.isMicActive = true;
        if (!this.isContinuous && this.userSettings.wakeWordEnabled) {
          this.setState(this.STATES.WAKE_WORD_DETECTION, { message: "Listening for 'Hey Maya'..." });
        } else {
          this.setState(this.STATES.LISTENING);
        }
      } else {
        console.warn('[MayaVoice] Recognition start error:', e);
      }
    }
  }

  stopListening() {
    clearTimeout(this._startWatchdog);
    clearTimeout(this.silenceTimer);
    clearTimeout(this.restartDebounceTimer);
    if (!this.recognition) return;

    try {
      this.recognition.stop();
    } catch (e) {}
    this.isMicActive = false;
  }

  handleMicButtonClick() {
    // If speaking or thinking, interrupt immediately (barge-in)
    if (this.state === this.STATES.SPEAKING || this.state === this.STATES.THINKING) {
      this.interrupt();
      return;
    }

    if (this.isContinuous) {
      this.togglePause();
      return;
    }

    if (this.state === this.STATES.LISTENING) {
      this.stopListening();
      this.setState(this.STATES.IDLE);
    } else {
      this.startListening();
    }
  }

  // =========================================================
  // Hands-Free Continuous Mode & Wake-Word Controls
  // =========================================================

  startContinuous() {
    this.isContinuous = true;
    this.isPaused = false;
    sessionStorage.setItem('maya_continuous_active', 'true');
    const msg = 'Hands-free mode active. Speak anytime!';
    this.updateTranscript(msg);
    this.setState(this.STATES.LISTENING);
    this.startListening();
    this.updateContinuousButtons();
    if (window.jarvisOrb) {
      window.jarvisOrb.openPanel();
      window.jarvisOrb.updateVisualControls();
    }
    window.showToast?.(msg, 'success');
  }

  handleWakeWordActivation(remainder = '') {
    console.debug('[MayaVoice] Wake word "Hey Maya" detected! Activating hands-free voice assistant.');
    this.playWakeChime();

    // 1. Turn ON continuous hands-free voice assistant
    this.isContinuous = true;
    this.isPaused = false;
    sessionStorage.setItem('maya_continuous_active', 'true');
    this.updateContinuousButtons();

    // 2. Open Maya 3D companion panel so user visually sees assistant has turned on
    if (window.jarvisOrb) {
      window.jarvisOrb.openPanel();
      window.jarvisOrb.updateVisualControls();
    }

    // 3. User feedback toast
    window.showToast?.('Maya voice assistant turned on!', 'success');

    // 4. Handle remainder query or greeting
    const cleanRemainder = (remainder || '').trim();
    if (cleanRemainder.length >= 2) {
      this.updateTranscript(`"Hey Maya, ${cleanRemainder}"`);
      this.setState(this.STATES.THINKING, { message: 'Thinking & processing action...' });
      clearTimeout(this.silenceTimer);
      this.silenceTimer = setTimeout(() => {
        this.processInput(cleanRemainder);
      }, 80);
    } else {
      this.updateTranscript('"Hey Maya"');
      this.setState(this.STATES.LISTENING, { message: 'Listening... Speak anytime' });
      this.speak("Hello! I'm here and listening. What would you like to do in your kitchen?");
    }
  }

  initWakeWordStandby() {
    if (!this.userSettings.wakeWordEnabled || this.isContinuous || this.isPaused) return;
    if (this.state === this.STATES.SPEAKING || this.state === this.STATES.THINKING) return;
    this.setState(this.STATES.WAKE_WORD_DETECTION, { message: "Listening for 'Hey Maya'..." });
    this.startListening();
  }

  attachFirstGestureStandby() {
    if (this._gestureListenerAttached) return;
    this._gestureListenerAttached = true;
    const onGesture = () => {
      ['pointerdown', 'click', 'keydown', 'touchstart'].forEach(evt => {
        document.removeEventListener(evt, onGesture, true);
      });
      this._gestureListenerAttached = false;
      if (this.userSettings.wakeWordEnabled && !this.isContinuous && !this.isMicActive && !this.isStartingRecognition) {
        this.initWakeWordStandby();
      }
    };
    ['pointerdown', 'click', 'keydown', 'touchstart'].forEach(evt => {
      document.addEventListener(evt, onGesture, { once: true, capture: true });
    });
  }

  setWakeWordEnabled(enabled) {
    this.userSettings.wakeWordEnabled = Boolean(enabled);
    localStorage.setItem('maya_wakeword_enabled', this.userSettings.wakeWordEnabled ? 'true' : 'false');
    if (this.dom.wakeWordToggle) {
      this.dom.wakeWordToggle.checked = this.userSettings.wakeWordEnabled;
    }
    if (window.jarvisOrb && window.jarvisOrb.wakeWordToggle) {
      window.jarvisOrb.wakeWordToggle.checked = this.userSettings.wakeWordEnabled;
    }
    if (this.isContinuous && !this.isPaused && this.state !== this.STATES.SPEAKING && this.state !== this.STATES.THINKING) {
      const targetState = this.userSettings.wakeWordEnabled ? this.STATES.WAKE_WORD_DETECTION : this.STATES.LISTENING;
      this.setState(targetState);
    } else if (!this.isContinuous && !this.isPaused && this.state !== this.STATES.SPEAKING && this.state !== this.STATES.THINKING) {
      if (this.userSettings.wakeWordEnabled) {
        this.initWakeWordStandby();
      } else {
        this.stopListening();
        this.setState(this.STATES.IDLE);
      }
    }
    window.showToast?.(
      this.userSettings.wakeWordEnabled ? 'Wake word "Hey Maya" active!' : 'Direct hands-free mode active.',
      'info'
    );
  }

  playWakeChime() {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(520, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(680, ctx.currentTime + 0.12);
      gain.gain.setValueAtTime(0.08, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.14);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.15);
      setTimeout(() => ctx.close(), 250);
    } catch (e) {
      // AudioContext policy restriction
    }
  }

  endContinuous() {
    this.isContinuous = false;
    this.isPaused = false;
    sessionStorage.removeItem('maya_continuous_active');
    this.stopSpeaking();
    this.updateContinuousButtons();
    if (window.jarvisOrb) {
      window.jarvisOrb.updateVisualControls();
    }
    if (this.userSettings.wakeWordEnabled) {
      this.setState(this.STATES.WAKE_WORD_DETECTION, { message: "Listening for 'Hey Maya'..." });
      this.updateTranscript('Standby: Say "Hey Maya" to turn on voice assistant.');
      this.startListening();
    } else {
      this.stopListening();
      this.setState(this.STATES.IDLE);
      this.updateTranscript('Hands-free conversation ended.');
    }
    window.showToast?.('Hands-free mode ended. Standby active.', 'info');
  }

  toggleContinuous() {
    if (this.isContinuous) {
      this.endContinuous();
    } else {
      this.startContinuous();
    }
  }

  pauseListening() {
    this.isPaused = true;
    this.stopListening();
    this.setState(this.STATES.PAUSED);
  }

  resumeListening() {
    this.isPaused = false;
    const targetState = this.userSettings.wakeWordEnabled ? this.STATES.WAKE_WORD_DETECTION : this.STATES.LISTENING;
    this.setState(targetState);
    this.startListening();
  }

  togglePause() {
    if (this.isPaused) {
      this.resumeListening();
    } else {
      this.pauseListening();
    }
  }

  // =========================================================
  // Phase 3 — Deterministic Local Intent Engine
  // =========================================================

  /**
   * Evaluates text locally first (English & Tanglish).
   * Executes confirmed actions via authorized endpoints and speaks results.
   */
  async processInput(rawText) {
    if (!rawText || rawText.trim().length < 2) return;
    const text = rawText.trim();
    const cleanLower = text.toLowerCase()
      .replace(/^(?:hey\s+|hi\s+|hello\s+|ok\s+|okay\s+)?(?:maya|ravi|jarvis)[\s,:\-]*/i, '')
      .trim();

    // 0. Self-Echo Suppression Guard: If Maya is speaking and input is not an interruption, drop it
    const isStopPhrase = /(?:\b(?:stop(?:\s+talking|\s+speaking|\s+listening)?|be\s+quiet|silence|shut\s+up|pause|cancel|pesadha|pesatha|enough)\b)/i.test(cleanLower);
    if (this.state === this.STATES.SPEAKING || (window.jarvisOrb && window.jarvisOrb.isSpeaking)) {
      if (isStopPhrase) {
        this.interrupt();
      } else {
        console.debug('[MayaVoice] Self-echo suppressed while speaking:', text);
      }
      return;
    }

    const now = Date.now();

    // Prevent duplicate firing within 1.5 seconds
    if (text.toLowerCase() === this.lastProcessedText.toLowerCase() && (now - this.lastProcessedTime) < 1500) {
      return;
    }
    this.lastProcessedText = text;
    this.lastProcessedTime = now;

    // Concurrency ownership: increment turn token and create turn AbortController
    const turnId = ++this.turnCount;
    this.activeTurnId = turnId;

    if (this.activeAbortController) {
      try { this.activeAbortController.abort(); } catch(e) {}
    }
    this.activeAbortController = new AbortController();

    if (!this.isContinuous) {
      this.stopListening();
    }
    this.setState(this.STATES.THINKING);
    this.updateTranscript(`"${text}"`);

    // 1. Pending Confirmation Handling (for destructive actions)
    if (this.pendingConfirmation) {
      const isYes = /^(?:yes|confirm|sure|do it|okay|ok|aama|podu|delete)$/i.test(cleanLower);
      const isNo = /^(?:no|cancel|stop|don't|vendam|nevermind|abort)$/i.test(cleanLower);

      if (isYes) {
        const item = this.pendingConfirmation;
        this.pendingConfirmation = null;
        await this.executeAuthorizedAction(item.tool, { ...item.args, confirm: true }, `Confirmed ${item.description}`);
        return;
      } else if (isNo) {
        this.pendingConfirmation = null;
        await this.speak("Action cancelled. Your kitchen data is unchanged.");
        this.resumeOrIdle();
        return;
      }
    }

    // 2. Local Voice Interruption & Hands-Free Exit Controls
    if (/^(?:stop\s+listening|exit\s+hands-?free(?:\s+mode)?|end\s+conversation|kelkatha)$/i.test(cleanLower)) {
      this.endContinuous();
      return;
    }

    if (/^(?:stop\s+speaking|stop|be\s+quiet|shut\s+up|silence|enough|pesadha|pesatha)$/i.test(cleanLower)) {
      this.interrupt();
      return;
    }

    if (/^(?:pause\s+listening|pause|kekuratha\s+niruthu)$/i.test(cleanLower)) {
      this.pauseListening();
      await this.speak("Listening paused.");
      return;
    }

    if (/^(?:resume\s+listening|resume|marupadiyum\s+kelu)$/i.test(cleanLower)) {
      this.resumeListening();
      await this.speak("Listening resumed.");
      return;
    }

    // 2b. Instant Conversational Turns (< 5ms local response)
    if (/^(?:hello|hi|hey|hey\s+there|vanakkam|namaste|good\s+morning|good\s+afternoon|good\s+evening)$/i.test(cleanLower)) {
      await this.speak("Hello! I am ready. What would you like to check or cook today?");
      this.resumeOrIdle();
      return;
    }

    if (/^(?:who\s+are\s+you|what\s+is\s+your\s+name|what\s+can\s+you\s+do|help|what\s+are\s+your\s+features)$/i.test(cleanLower)) {
      await this.speak("I am Maya, your kitchen assistant. You can ask what is in your pantry, what expires soon, find recipes, or add items to your cart.");
      this.resumeOrIdle();
      return;
    }

    if (/^(?:what\s+time\s+is\s+it|what\s+is\s+the\s+time|current\s+time)$/i.test(cleanLower)) {
      const timeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      await this.speak(`The current time is ${timeStr}.`);
      this.resumeOrIdle();
      return;
    }

    // 3. Navigation Commands (English & Tanglish)
    if (/^(?:open|go\s+to|show|view|check)?\s*(?:the\s+|my\s+|en\s+)?(?:main\s+)?(?:inventory|pantry|kitchen|stock)$/i.test(cleanLower) ||
        /(?:open|show|go\s+to|view|check)\s+(?:main\s+)?inventory/i.test(cleanLower) ||
        /^(?:main\s+)?inventory$/i.test(cleanLower) ||
        /^(?:en\s+)?(?:inventory|pantry|kitchen)\s*(?:-ku\s+po|open\s+pannu|thora|kaattu)$/i.test(cleanLower)) {
      await this.speak("Opening your pantry.");
      window.location.href = '/kitchen';
      return;
    }

    if (/^(?:open|go\s+to|show)?\s*(?:the\s+|my\s+|en\s+)?(?:cart|shopping\s+cart|shopping\s+list|shopping)$/i.test(cleanLower) ||
        /^(?:cart|shopping)\s*(?:-ku\s+po|open\s+pannu|kaattu)$/i.test(cleanLower)) {
      await this.speak("Opening your shopping cart.");
      window.location.href = '/cart';
      return;
    }

    if (/^(?:open|go\s+to|show)?\s*(?:the\s+|my\s+)?(?:recipes|cookbook)$/i.test(cleanLower) ||
        /^(?:recipes|samayal)\s*(?:-ku\s+po|open\s+pannu|kaattu)$/i.test(cleanLower)) {
      await this.speak("Opening recipes.");
      window.location.href = '/recipes';
      return;
    }

    if (/^(?:open|go\s+to|show)?\s*(?:the\s+|my\s+)?(?:meal\s+planner|meal\s+plan)$/i.test(cleanLower)) {
      await this.speak("Opening meal planner.");
      window.location.href = '/meal-planner';
      return;
    }

    if (/^(?:open|go\s+to|show)?\s*(?:the\s+|my\s+)?(?:insights|analytics)$/i.test(cleanLower)) {
      await this.speak("Opening insights.");
      window.location.href = '/insights';
      return;
    }

    if (/^(?:open|go\s+to|show)?\s*(?:the\s+|my\s+)?(?:food\s+rescue|rescue|donate\s+food)$/i.test(cleanLower)) {
      await this.speak("Opening Food Rescue.");
      window.location.href = '/food-rescue';
      return;
    }

    if (/^(?:open|go\s+to|show)?\s*(?:the\s+|my\s+)?(?:settings|preferences)$/i.test(cleanLower)) {
      await this.speak("Opening settings.");
      window.location.href = '/settings';
      return;
    }

    if (/^(?:open|go\s+to|show)?\s*(?:the\s+|my\s+|en\s+)?(?:dashboard|home|assistant)$/i.test(cleanLower) ||
        /^(?:dashboard|home)\s*(?:-ku\s+po|open\s+pannu)$/i.test(cleanLower)) {
      await this.speak("Opening dashboard.");
      window.location.href = '/';
      return;
    }

    if (/^(?:go\s+back|back|previous\s+screen|pinnaadi\s+po|back\s+po)$/i.test(cleanLower)) {
      await this.speak("Going back.");
      window.history.back();
      return;
    }

    if (/^(?:show\s+items\s+expiring\s+today|what\s+expires\s+today|expiring\s+today)$/i.test(cleanLower) ||
        /^(?:inniku|innaiku|indru)\s+expire\s+aagura\s+items(?:\s+kaattu)?$/i.test(cleanLower)) {
      await this.handleExpiringItemsLocal();
      return;
    }

    if (/^(?:find\s+recipes\s+using\s+(?:my\s+)?(?:available\s+)?ingredients|suggest\s+recipes|what\s+can\s+i\s+cook)$/i.test(cleanLower) ||
        /^(?:irukura|irukkura)\s+ingredients\s+vechu\s+recipe\s+(?:sollu|kaattu)$/i.test(cleanLower) ||
        /^(?:innaiku\s+enna\s+samaikkalaam|enna\s+samaikkalaam)$/i.test(cleanLower)) {
      await this.handleRecipeDiscoveryLocal();
      return;
    }

    const shopMatch = cleanLower.match(/^(?:add\s+)?(.+?)\s+to\s+(?:my\s+)?(?:shopping(?:\s+list)?|cart)$/i) ||
                      cleanLower.match(/^(.+?)\s+(?:shopping(?:\s+list)?-la|cart-la)\s+(?:podu|serthu)$/i);
    if (shopMatch) {
      const itemName = shopMatch[1].trim();
      await this.executeAuthorizedAction('add_to_replenishment_cart', { name: itemName, quantity: 1, unit: 'pcs' }, `Added ${itemName} to your shopping list.`);
      return;
    }

    const invMatch = cleanLower.match(/^(?:add|put|insert)\s+(?:to\s+(?:my\s+)?(?:inventory|pantry|kitchen|stock)\s+)?(.+?)(?:\s+(?:to|in|into)\s+(?:my\s+)?(?:inventory|pantry|kitchen|stock))?$/i) ||
                     cleanLower.match(/^(?:inventory|pantry|kitchen)(?:-la)?\s+add\s+(.+)$/i) ||
                     cleanLower.match(/^(.+?)\s+(?:inventory-la|pantry-la|kitchen-la)\s+(?:podu|serthu|add\s+pannu)$/i);
    if (invMatch && !/^(?:shopping|cart|recipe|timer)/i.test(cleanLower) && !/(?:cart|shopping)/i.test(cleanLower)) {
      let rawItem = (invMatch[1] || '').trim();
      rawItem = rawItem.replace(/\b(?:to|in|into)\s+(?:my\s+)?(?:inventory|pantry|kitchen|stock)\b/gi, '').trim();
      rawItem = rawItem.replace(/\b(?:inventory|pantry|kitchen)(?:-la)?\b/gi, '').trim();
      if (rawItem && rawItem.length > 1) {
        const qMatch = rawItem.match(/^(\d+(?:\.\d+)?)\s*(kg|g|l|ml|pcs|packets?)?\s*(?:of\s+)?(.+)$/i);
        const itemName = qMatch ? qMatch[3].trim() : rawItem;
        const qty = qMatch ? parseFloat(qMatch[1]) : 1;
        const unit = qMatch && qMatch[2] ? qMatch[2].toLowerCase() : (/\b(?:milk|oil|juice|water|paal)\b/i.test(itemName) ? 'L' : 'pcs');
        await this.executeAuthorizedAction('add_inventory_item', { name: itemName, quantity: qty, unit: unit }, `Added ${qty} ${unit} of ${itemName} to your kitchen pantry.`);
        return;
      }
    }

    // 4. Server Intent & Local LLM Engine Dispatch (/api/voice/interact)
    await this.callServerInteract(text);
  }

  async handleExpiringItemsLocal() {
    try {
      const res = await fetch('/api/use-first');
      if (res.ok) {
        const data = await res.json();
        const urgent = data.urgent ? [...(data.urgent || []), ...(data.expired || [])] : (Array.isArray(data) ? data : []);
        if (urgent.length > 0) {
          const names = urgent.slice(0, 3).map(i => i.name).join(', ');
          const reply = `You have ${urgent.length} urgent items expiring: ${names}. Opening Use First page.`;
          await this.speak(reply);
          window.location.href = '/use-first';
          return;
        }
      }
    } catch (e) {}

    await this.speak("All items in your pantry are fresh and safe!");
    this.resumeOrIdle();
  }

  async handleRecipeDiscoveryLocal() {
    await this.speak("Checking your ingredients and opening recipes.");
    window.location.href = '/recipes';
  }

  async executeAuthorizedAction(toolName, args, successMessage) {
    const turnId = this.activeTurnId;
    const requestId = 'req_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6);
    this.setState(this.STATES.ACTING, { message: `Executing ${toolName.replace(/_/g, ' ')}...` });
    try {
      const csrfToken = window.csrfToken || document.querySelector('meta[name="csrf-token"]')?.getAttribute('content') || '';
      const payloadArgs = { ...args, request_id: requestId, idempotency_key: requestId };
      const res = await fetch('/api/jarvis/action', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRFToken': csrfToken
        },
        body: JSON.stringify({ tool_name: toolName, args: payloadArgs, request_id: requestId, idempotency_key: requestId }),
        signal: this.activeAbortController?.signal
      });

      if (turnId !== this.activeTurnId) return;

      const data = await res.json();
      if (data.requires_confirmation) {
        this.pendingConfirmation = { tool: toolName, args: payloadArgs, description: args.name || 'item' };
        await this.speak(data.message || `Are you sure you want to delete this? Please say yes to confirm.`);
        this.resumeOrIdle();
        return;
      }

      if (data.success !== false) {
        const msg = data.message || successMessage || "Action completed successfully.";
        this.updateTranscript(msg);
        if (data.ui_event) {
          window.dispatchEvent(new CustomEvent('jarvis-action-event', { detail: data.ui_event }));
        }
        await this.speak(msg);
      } else {
        await this.speak(data.error || data.message || "Could not complete action.");
      }
    } catch (e) {
      if (e.name === 'AbortError') return;
      await this.speak("Connection error. Could not complete action.");
    } finally {
      if (turnId === this.activeTurnId) {
        this.resumeOrIdle();
      }
    }
  }

  async callServerInteract(query) {
    const turnId = this.activeTurnId;
    const turnStartTime = performance.now();
    const requestId = 'req_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6);
    try {
      const csrfToken = window.csrfToken || document.querySelector('meta[name="csrf-token"]')?.getAttribute('content') || '';
      const res = await fetch('/api/voice/interact', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRFToken': csrfToken
        },
        body: JSON.stringify({ query: query, current_page: window.location.pathname, request_id: requestId }),
        signal: this.activeAbortController?.signal
      });

      if (turnId !== this.activeTurnId) {
        console.debug('[MayaVoice] Turn invalidated during request. Discarding output.');
        return;
      }

      if (res.ok) {
        const data = await res.json();
        const latencyMs = Math.round(performance.now() - turnStartTime);
        this.broadcastLatency(latencyMs);

        const reply = data.response || data.reply || "Done";
        this.updateTranscript(reply);

        if (data.ui_event) {
          window.dispatchEvent(new CustomEvent('jarvis-action-event', { detail: data.ui_event }));
        }

        // Render Live Actions Timeline & Confirmation Cards
        if (data.live_actions && window.jarvisActions) {
          window.jarvisActions.renderLiveActions(data.live_actions, data.confirmation);
        }

        // Update Spoken Query Card & Spoken Assistant Response Card
        this.updateDialogueCards(query, reply);

        if (turnId === this.activeTurnId) {
          await this.speak(reply);
        }
      } else {
        if (turnId === this.activeTurnId) {
          await this.speak("Sorry, I had trouble processing that command.");
        }
      }
    } catch (e) {
      if (e.name === 'AbortError') {
        console.debug('[MayaVoice] Request aborted cleanly by user interruption.');
        return;
      }
      if (turnId === this.activeTurnId) {
        await this.speak("I am having trouble connecting right now.");
      }
    } finally {
      if (turnId === this.activeTurnId && this.state !== this.STATES.SPEAKING) {
        this.resumeOrIdle();
      }
    }
  }

  broadcastLatency(latencyMs) {
    const latEl = document.getElementById('mayaTelemetryLatency');
    if (latEl) {
      latEl.textContent = `Latency: ${(latencyMs / 1000).toFixed(2)}s`;
    }
    window.dispatchEvent(new CustomEvent('maya:latency', { detail: { latencyMs: latencyMs } }));
  }

  resumeOrIdle() {
    if (this.isContinuous && !this.isPaused) {
      setTimeout(() => {
        if (this.isContinuous && !this.isPaused && this.state !== this.STATES.SPEAKING) {
          const nextState = this.userSettings.wakeWordEnabled ? this.STATES.WAKE_WORD_DETECTION : this.STATES.LISTENING;
          this.setState(nextState);
          if (!this.isMicActive) {
            this.startListening();
          }
        }
      }, 60);
    } else if (this.isPaused) {
      this.setState(this.STATES.PAUSED);
    } else {
      if (this.userSettings.wakeWordEnabled) {
        this.setState(this.STATES.WAKE_WORD_DETECTION, { message: "Listening for 'Hey Maya'..." });
        if (!this.isMicActive) {
          this.startListening();
        }
      } else {
        this.setState(this.STATES.IDLE);
      }
    }
  }

  cleanText(text) {
    if (!text || typeof text !== 'string') return '';
    return text
      .replace(/<[^>]*>/g, ' ')
      .replace(/https?:\/\/\S+/gi, '')
      .replace(/#{1,6}\s+/g, '')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/\*([^*]+)\*/g, '$1')
      .replace(/_([^_]+)_/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/^[•\-\*]\s+/gm, '')
      .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/gu, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  cleanTextForSpeech(text) {
    if (!text || typeof text !== 'string') return '';
    const cleaned = this.cleanText(text);
    if (cleaned.length <= 135) return cleaned;

    // Natural spoken summary for lengthy recipes or multi-point records
    const sentences = cleaned.match(/[^.!?]+[.!?]+/g);
    if (sentences && sentences.length > 0) {
      let summary = '';
      for (const s of sentences) {
        if ((summary + s).length <= 135) {
          summary += s + ' ';
        } else {
          break;
        }
      }
      if (summary.trim().length > 20) {
        return summary.trim();
      }
    }
    return cleaned.slice(0, 110).replace(/\s+\S*$/, '') + '. Full details displayed on your screen.';
  }

  speak(text, options = {}) {
    return new Promise((resolve) => {
      const spokenText = options.fullSpeech ? this.cleanText(text) : this.cleanTextForSpeech(text);
      if (!spokenText) {
        resolve({ success: true, reason: 'empty_text' });
        return;
      }

      // Concurrency guard: stop existing speech before new turn
      this.cancelSpeech();
      const requestId = ++this.speechRequestId;

      if (!this.synthesis) {
        // Fallback to on-screen text if synthesis unavailable
        this.updateTranscript(spokenText);
        resolve({ success: false, reason: 'unsupported' });
        return;
      }

      try {
        if (this.synthesis.paused) this.synthesis.resume();
      } catch (e) {}

      const utterance = new SpeechSynthesisUtterance(spokenText);
      this.currentUtterance = utterance;

      const targetVoice = options.voice || this.getVoiceForText(spokenText);
      if (targetVoice) {
        utterance.voice = targetVoice;
        utterance.lang = targetVoice.lang || 'en-IN';
      }

      utterance.rate = typeof options.rate === 'number' ? options.rate : this.userSettings.rate;
      utterance.pitch = typeof options.pitch === 'number' ? options.pitch : this.userSettings.pitch;
      utterance.volume = 1.0;

      let finished = false;
      const words = spokenText.split(/\s+/).length;
      // Pre-calculated safety ceiling: ~2.5 words/sec + 1.5s margin, capped at 12s
      const fallbackDur = Math.max(2000, Math.min(12000, (words / 2.5) * 1000 + 1500));
      let safetyTimer = null;

      const finish = () => {
        if (finished) return;
        finished = true;
        clearTimeout(safetyTimer);
        this.currentUtterance = null;
        window._mayaActiveUtterance = null;
        if (this.state === this.STATES.SPEAKING) {
          if (this.isContinuous && !this.isPaused) {
            this.setState(this.STATES.LISTENING, { message: 'Listening... Speak anytime' });
            if (!this.isMicActive) {
              this.startListening();
            }
          } else if (this.isPaused) {
            this.setState(this.STATES.PAUSED);
          } else {
            this.setState(this.STATES.IDLE);
          }
        }
        window.dispatchEvent(new CustomEvent('maya:speech-end'));
        resolve({ success: true, provider: 'browser' });
      };

      // Transition state immediately so UI does not stall in THINKING while audio buffers
      this.setState(this.STATES.SPEAKING, { message: `Maya is speaking: "${spokenText.slice(0, 45)}..."` });

      // Immediate watchdog safety timer (prevents hanging if Chromium stalls onstart)
      safetyTimer = setTimeout(finish, fallbackDur);

      // Prevent Chromium GC bug by pinning utterance to window
      window._mayaActiveUtterance = utterance;

      utterance.onstart = () => {
        window.dispatchEvent(new CustomEvent('maya:speech-start', { detail: { text: spokenText, provider: 'browser' } }));
      };

      utterance.onend = finish;
      utterance.onerror = (e) => {
        clearTimeout(safetyTimer);
        finish();
      };

      try {
        this.synthesis.speak(utterance);
      } catch (err) {
        finish();
      }
    });
  }

  cancelSpeech() {
    this.speechRequestId++;
    if (this.synthesis) {
      try {
        this.synthesis.cancel();
        if (this.synthesis.paused) this.synthesis.resume();
      } catch (e) {}
    }
    this.currentUtterance = null;
    window._mayaActiveUtterance = null;
    if (this.currentAudio) {
      try {
        this.currentAudio.pause();
        this.currentAudio.src = '';
      } catch (e) {}
      this.currentAudio = null;
    }
  }

  interrupt() {
    console.debug('[MayaVoice] Barge-in interruption triggered.');
    this.activeTurnId++; // Invalidate current turn so pending responses are discarded
    if (this.activeAbortController) {
      try { this.activeAbortController.abort(); } catch(e) {}
      this.activeAbortController = null;
    }
    this.cancelSpeech();
    this.setState(this.STATES.INTERRUPTING, { message: 'Maya stopped / interrupted' });
    window.dispatchEvent(new CustomEvent('maya:interrupted'));

    setTimeout(() => {
      if (this.isContinuous && !this.isPaused) {
        this.setState(this.STATES.LISTENING, { message: 'Listening... Speak anytime' });
        this.startListening();
      } else if (this.isPaused) {
        this.setState(this.STATES.PAUSED);
      } else {
        this.setState(this.STATES.IDLE);
      }
    }, 200);
  }

  // Alias for backward compatibility
  cancel() {
    this.cancelSpeech();
  }

  stopSpeaking() {
    this.interrupt();
  }

  // =========================================================
  // Resource Cleanup on Page Navigation
  // =========================================================

  cleanup() {
    this.cancelSpeech();
    this.stopListening();
    this.recognition = null;
  }

  bindWindowEvents() {
    window.addEventListener('beforeunload', () => this.cleanup());
    window.addEventListener('pagehide', () => this.cleanup());

    // Restore continuous session if previously active, otherwise start standby wake word if enabled
    if (sessionStorage.getItem('maya_continuous_active') === 'true') {
      setTimeout(() => this.startContinuous(), 500);
    } else if (this.userSettings.wakeWordEnabled) {
      setTimeout(() => {
        this.initWakeWordStandby();
        this.attachFirstGestureStandby();
      }, 600);
    }

    // Background listening support when browser window is minimized
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        if (this.isContinuous && !this.isPaused) {
          console.debug('[MayaVoice] Window minimized. Maintaining background hands-free listening.');
        }
      } else if (document.visibilityState === 'visible') {
        if (this.isContinuous && !this.isPaused && !this.isMicActive && this.state !== this.STATES.SPEAKING && this.state !== this.STATES.THINKING) {
          this.startListening();
        } else if (!this.isContinuous && this.userSettings.wakeWordEnabled && !this.isMicActive && !this.isPaused) {
          this.initWakeWordStandby();
        }
      }
    });
  }
}

class MayaVoiceController extends MayaVoiceEngine {}

// =========================================================
// Impressive JARVIS HUD Audio Waveform Canvas Visualizer
// =========================================================
class MayaWaveformVisualizer {
  constructor(canvasId = 'mayaWaveformCanvas') {
    this.canvasId = canvasId;
    this.canvas = null;
    this.ctx = null;
    this.animationId = null;
    this.state = 'idle';
    this.phase = 0;
    this.init();
  }

  init() {
    this.canvas = document.getElementById(this.canvasId);
    if (!this.canvas) return;
    this.ctx = this.canvas.getContext('2d');
    this.resize();
    window.addEventListener('resize', () => this.resize());
    window.addEventListener('maya:state-change', (e) => {
      this.state = (e.detail?.rawState || e.detail?.state || 'IDLE').toLowerCase();
    });
    this.start();
  }

  resize() {
    if (!this.canvas) return;
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      this.canvas.width = rect.width * (window.devicePixelRatio || 1);
      this.canvas.height = rect.height * (window.devicePixelRatio || 1);
    }
  }

  start() {
    if (this.animationId) return;
    const render = () => {
      this.draw();
      this.animationId = requestAnimationFrame(render);
    };
    render();
  }

  draw() {
    const canvasIds = ['mayaWaveformCanvas'];
    canvasIds.forEach(id => {
      const c = document.getElementById(id);
      if (c) this.drawOnCanvas(c);
    });
  }

  drawOnCanvas(canvas) {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    if (canvas.width === 0 || canvas.height === 0 || canvas._lastWidth !== canvas.offsetWidth) {
      canvas.width = canvas.offsetWidth * (window.devicePixelRatio || 1);
      canvas.height = canvas.offsetHeight * (window.devicePixelRatio || 1);
      canvas._lastWidth = canvas.offsetWidth;
    }

    const w = canvas.width;
    const h = canvas.height;
    if (w === 0 || h === 0) return;
    ctx.clearRect(0, 0, w, h);

    this.phase += (this.state === 'speaking' ? 0.08 : (this.state === 'listening' ? 0.05 : 0.02));

    const midY = h / 2;
    const numBars = 36;
    const barWidth = (w / numBars) * 0.55;
    const spacing = w / numBars;

    let strokeColor = 'rgba(245, 158, 11, 0.88)'; // amber for speaking
    if (this.state === 'listening') strokeColor = 'rgba(16, 185, 129, 0.9)'; // emerald for listening
    else if (this.state === 'thinking' || this.state === 'processing') strokeColor = 'rgba(6, 182, 212, 0.9)'; // cyan for thinking
    else if (this.state === 'interrupting') strokeColor = 'rgba(239, 68, 68, 0.95)'; // red for interrupting
    else strokeColor = 'rgba(120, 113, 108, 0.35)'; // subtle stone for idle

    ctx.fillStyle = strokeColor;
    ctx.shadowBlur = (this.state === 'speaking' || this.state === 'listening' || this.state === 'thinking') ? 8 : 0;
    ctx.shadowColor = strokeColor;

    for (let i = 0; i < numBars; i++) {
      const x = i * spacing + (spacing - barWidth) / 2;
      let amp = 0.08;
      if (this.state === 'speaking') {
        amp = Math.sin(this.phase + i * 0.32) * Math.cos(this.phase * 0.7 + i * 0.2);
        amp = Math.abs(amp) * 0.75 + 0.15;
      } else if (this.state === 'listening') {
        amp = Math.sin(this.phase + i * 0.42) * 0.5 + 0.3;
      } else if (this.state === 'thinking' || this.state === 'processing') {
        amp = (Math.sin(this.phase * 2.2 + i * 0.5) + 1) * 0.22 + 0.1;
      } else {
        amp = 0.06 + Math.sin(this.phase + i * 0.2) * 0.03;
      }

      const barHeight = Math.max(3, h * 0.82 * amp);
      const y = midY - barHeight / 2;
      ctx.beginPath();
      if (ctx.roundRect) {
        ctx.roundRect(x, y, barWidth, barHeight, 3);
      } else {
        ctx.rect(x, y, barWidth, barHeight);
      }
      ctx.fill();
    }
  }
}

// Instantiate Global Authoritative Singleton
window.mayaVoice = new MayaVoiceEngine();
window.mayaVoiceController = window.mayaVoice;
window.mayaVoiceEngine = window.mayaVoice;

// Initialize audio waveform visualizer only if canvas element exists in DOM
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => {
    if (document.getElementById('mayaWaveformCanvas')) {
      window.mayaVisualizer = new MayaWaveformVisualizer('mayaWaveformCanvas');
    }
  });
} else {
  if (document.getElementById('mayaWaveformCanvas')) {
    window.mayaVisualizer = new MayaWaveformVisualizer('mayaWaveformCanvas');
  }
}

