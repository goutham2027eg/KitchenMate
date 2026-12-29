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
    // 0. Default Audio & Speech Settings (Maya 5.0: warm young adult Indian female)
    this.defaultSettings = {
      rate: 0.98,
      pitch: 1.04,
      volume: 1.0
    };

    // 1. Authoritative State Machine Definition
    this.STATES = {
      IDLE: 'IDLE',
      WAKE_WORD_DETECTION: 'WAKE_WORD_DETECTION',
      LISTENING: 'LISTENING',
      THINKING: 'THINKING',
      PROCESSING: 'THINKING', // alias for backward compatibility
      REASONING: 'REASONING',
      SPEAKING: 'SPEAKING',
      LIVE: 'LIVE',
      INTERRUPTING: 'INTERRUPTING',
      PAUSED: 'PAUSED',
      ERROR: 'ERROR'
    };
    this.state = this.STATES.IDLE;
    this.activeTurnId = 0;
    this.activeAbortController = null;
    this.deepMode = localStorage.getItem('maya_deep_mode') === 'true';
    this.autoVoiceEnabled = localStorage.getItem('maya_auto_voice') === 'true';
    this.continuousMode = localStorage.getItem('maya_continuous_mode') === 'true';
    this.wakeWordEnabled = localStorage.getItem('maya_wake_word_enabled') === 'true';
    this.autoDetectLanguage = localStorage.getItem('maya_auto_detect_lang') !== 'false';
    this.displayLanguage = localStorage.getItem('maya_display_lang') || 'auto';
    this.spokenLanguage = localStorage.getItem('maya_spoken_lang') || 'auto';
    this.voicePreset = localStorage.getItem('maya_voice_preset') || 'maya_young';
    this.voiceProvider = localStorage.getItem('maya_voice_provider') || 'auto';
    this.voicePersonality = localStorage.getItem('maya_voice_personality') || 'warm_natural';
    this.voicePitchLabel = localStorage.getItem('maya_voice_pitch_label') || 'mid';
    this.ttsMode = localStorage.getItem('maya_tts_mode') || 'auto'; // 'auto' | 'fast' | 'neural'
    this.neuralAudioCache = new Map();
    this.providerStatus = null;
    this.activeStreamingProvider = null;
    this.currentObjectUrl = null;
    this.sentenceQueueToken = 0;
    this.awaitingWakeCommand = false;
    this.wakeCommandTimer = null;
    this.micPermissionState = 'prompt';
    this.lastTelemetry = { nluMs: 0, ttsMs: 0, totalMs: 0, provider: 'browser', detectedLang: 'en', emotion: 'warm' };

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

    // 2b. Live Duplex WebSocket, Fast Command WS & Neural Audio Telemetry
    this.isLiveDuplex = false;
    this.liveWs = null;
    this.fastWs = null;
    this.fastWsSeq = 0;
    this.pendingWsRequests = new Map();
    this.neuralTtsAvailable = null;
    this.fallbackCancelled = false;
    this.liveSupported = false;
    this.conversationMessages = [];
    this.interimUserText = '';
    this.lastSpokenText = '';
    this.lastSpokenAt = 0;
    this.liveMicStream = null;
    this.liveAudioCtx = null;
    this.liveProcessor = null;
    this.liveSource = null;
    this.ttsAudioCtx = null;
    this.ttsCurrentSource = null;
    this.ttsAbortController = null;
    this.nextPlayTime = 0;
    this.activeAudioNodes = new Set();
    this.rmsAnimationId = null;
    this.isFallbackRecording = false;
    this.fallbackRecorder = null;
    this.fallbackMicStream = null;
    this.firstGestureArmed = false;

    // 3. Browser Speech Synthesis Engine
    this.synthesis = ('speechSynthesis' in window) ? window.speechSynthesis : null;
    this.voices = [];
    this.selectedVoice = null;
    this.currentUtterance = null;
    this.currentAudio = null;
    this.speechRequestId = 0;
    this.userSettings = {
      rate: parseFloat(localStorage.getItem('maya_voice_rate')) || 0.98,
      pitch: parseFloat(localStorage.getItem('maya_voice_pitch')) || 1.04,
      lang: localStorage.getItem('maya_speech_lang') || 'en-IN'
    };

    // 4. Pending Confirmation Tracking for Consequential Actions
    this.pendingConfirmation = null; // { action: string, tool: string, args: object, description: string }

    // Initialize core subsystems
    this.initVoiceDiscovery();
    this.initDOM();
    this.initSpeechRecognition();
    this.armMobileAudioUnlock();
    this.bindWindowEvents();
    this.syncSettingsAndProviders();
  }

  armMobileAudioUnlock() {
    if (this.firstGestureArmed) return;
    this.firstGestureArmed = true;
    const unlock = () => {
      try {
        this.ensureTtsAudioContext();
      } catch {}
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('touchstart', unlock);
    };
    window.addEventListener('pointerdown', unlock, { once: true, passive: true });
    window.addEventListener('touchstart', unlock, { once: true, passive: true });
  }

  // =========================================================
  // Maya 5.0 Server Settings & Provider Sync
  // =========================================================

  async syncSettingsAndProviders() {
    try {
      const [pRes, sRes] = await Promise.allSettled([
        fetch('/api/voice/providers'),
        fetch('/api/voice/settings'),
      ]);
      if (pRes.status === 'fulfilled' && pRes.value.ok) {
        const pData = await pRes.value.json();
        this.providerStatus = pData;
        const activeCloud = (pData.providers || []).find((p) => p.id !== 'browser' && p.configured && !p.cooling_down && p.reachable !== false);
        this.neuralTtsAvailable = Boolean(activeCloud);
        this.activeStreamingProvider = (pData.providers || []).find((p) => p.supports_streaming && p.configured && !p.cooling_down && p.reachable !== false)?.id || null;
      }
      if (sRes.status === 'fulfilled' && sRes.value.ok) {
        const sData = await sRes.value.json();
        const vs = sData.settings || {};
        if (vs.voice_preset) this.voicePreset = vs.voice_preset;
        if (vs.voice_provider) this.voiceProvider = vs.voice_provider;
        if (vs.voice_personality) this.voicePersonality = vs.voice_personality;
        if (vs.voice_speed) {
          this.userSettings.rate = Math.max(0.8, Math.min(1.25, Number(vs.voice_speed) || 0.98));
        }
        if (vs.voice_pitch) {
          this.voicePitchLabel = vs.voice_pitch;
          this.userSettings.pitch = vs.voice_pitch === 'high' ? 1.12 : vs.voice_pitch === 'low' ? 0.94 : 1.04;
        }
        if (vs.display_language) this.displayLanguage = vs.display_language;
        if (vs.spoken_language) this.spokenLanguage = vs.spoken_language;
        if (typeof vs.auto_detect_language === 'boolean') this.autoDetectLanguage = vs.auto_detect_language;
        if (typeof vs.continuous_mode === 'boolean') this.continuousMode = vs.continuous_mode;
        if (typeof vs.wake_word_enabled === 'boolean') this.wakeWordEnabled = vs.wake_word_enabled;
        this.applyRecognitionLocale();
      }
      window.dispatchEvent(new CustomEvent('maya:providers-loaded', { detail: { providerStatus: this.providerStatus, neuralTtsAvailable: this.neuralTtsAvailable } }));
    } catch {}
  }

  applyRecognitionLocale() {
    if (!this.recognition) return;
    const targetLocale = this.spokenLanguage === 'ta' || (this.spokenLanguage === 'auto' && this.userSettings.lang === 'ta-IN') ? 'ta-IN' : 'en-IN';
    const prevLocale = this.recognition.lang;
    this.userSettings.lang = targetLocale;
    try {
      this.recognition.lang = targetLocale;
    } catch {}
    // Chrome ignores recognition.lang changes on an active session until stopped & restarted
    if (prevLocale && prevLocale !== targetLocale && this.isMicActive && !this.isLiveDuplex) {
      try {
        this.recognition.stop();
      } catch {}
      this.isMicActive = false;
      clearTimeout(this.restartDebounceTimer);
      this.restartDebounceTimer = setTimeout(() => {
        if (this.isContinuous || this.state === this.STATES.LISTENING || this.state === this.STATES.WAKE_WORD_DETECTION) {
          this.startListening();
        }
      }, 160);
    }
  }

  setLanguageMode(mode, target = 'both') {
    const raw = String(mode || 'auto').toLowerCase();
    const norm =
      raw === 'ta' || raw === 'ta-in' || raw === 'tamil' ? 'ta' :
      raw === 'tanglish' || raw === 'thanglish' ? 'tanglish' :
      raw === 'en' || raw === 'en-in' || raw === 'english' ? 'en' : 'auto';
    if (target === 'display' || target === 'both') {
      this.displayLanguage = norm;
      localStorage.setItem('maya_display_lang', norm);
    }
    if (target === 'spoken' || target === 'both') {
      this.spokenLanguage = norm;
      localStorage.setItem('maya_spoken_lang', norm);
      const speechLocale = norm === 'ta' ? 'ta-IN' : 'en-IN';
      this.userSettings.lang = speechLocale;
      localStorage.setItem('maya_speech_lang', speechLocale);
      this.applyRecognitionLocale();
    }
    this.populateSettingsVoices();
  }

  setRate(rate) {
    const val = Math.max(0.8, Math.min(1.25, parseFloat(rate) || 0.98));
    this.userSettings.rate = val;
    localStorage.setItem('maya_voice_rate', String(val));
  }

  setPitch(pitch) {
    if (typeof pitch === 'string' && (pitch === 'low' || pitch === 'mid' || pitch === 'high')) {
      this.voicePitchLabel = pitch;
      localStorage.setItem('maya_voice_pitch_label', pitch);
      const num = pitch === 'high' ? 1.12 : pitch === 'low' ? 0.94 : 1.04;
      this.userSettings.pitch = num;
      localStorage.setItem('maya_voice_pitch', String(num));
      return;
    }
    const val = Math.max(0.88, Math.min(1.18, parseFloat(pitch) || 1.04));
    this.userSettings.pitch = val;
    this.voicePitchLabel = val < 0.99 ? 'low' : val > 1.09 ? 'high' : 'mid';
    localStorage.setItem('maya_voice_pitch', String(val));
    localStorage.setItem('maya_voice_pitch_label', this.voicePitchLabel);
  }

  getSelectedVoiceInfo() {
    const activeCloud = this.providerStatus?.providers?.find((p) => p.id !== 'browser' && p.configured && !p.cooling_down);
    const hasTamilVoice = this.voices.some((v) => (v.lang || '').toLowerCase().startsWith('ta') && !this.isMaleVoice(v));
    if (!this.synthesis) {
      return {
        supported: false,
        voiceName: activeCloud ? activeCloud.label : 'Unsupported',
        lang: this.userSettings.lang || 'en-IN',
        isFemale: true,
        isNaturalOrNeural: Boolean(activeCloud),
        tamilVoiceAvailable: Boolean(activeCloud?.supports_tamil),
        activeProvider: this.voiceProvider === 'browser' || this.voicePreset === 'maya_local' ? 'browser' : (activeCloud?.id || 'browser'),
      };
    }
    const v = this.selectedVoice || this.getVoiceForText(this.spokenLanguage === 'ta' ? 'வணக்கம்' : '');
    const name = v?.name || 'System Default';
    const lower = name.toLowerCase();
    return {
      supported: true,
      voiceName: name,
      lang: v?.lang || this.userSettings?.lang || 'en-IN',
      isFemale: this.isFemaleVoice(v) || !this.isMaleVoice(v),
      isNaturalOrNeural: Boolean(activeCloud) || lower.includes('natural') || lower.includes('neural') || lower.includes('online'),
      tamilVoiceAvailable: hasTamilVoice || Boolean(activeCloud?.supports_tamil),
      activeProvider: this.voiceProvider === 'browser' || this.voicePreset === 'maya_local' ? 'browser' : (activeCloud?.id || 'browser'),
    };
  }

  // =========================================================
  // Voice Discovery & Consistent Female Indian Voice Ranking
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

  isMaleVoice(voice) {
    if (!voice || !voice.name) return false;
    const name = voice.name.toLowerCase();
    return /\b(?:male|david|george|mark|ravi|prabhat|valluvar|daniel|alex|fred|thomas|richard|james|guy|ryan|eric|christopher)\b/.test(name);
  }

  isFemaleVoice(voice) {
    if (!voice || !voice.name) return false;
    const name = voice.name.toLowerCase();
    if (this.isMaleVoice(voice)) return false;
    return /\b(?:female|neerja|heera|pallavi|swara|veena|aditi|ananya|priya|kavya|shruti|lekha|samantha|karen|victoria|jenny|aria|sonia|hazel|zira|woman|girl)\b/.test(name);
  }

  isMalePersonaSelected() {
    return this.voicePreset === 'ravi_young' || this.voicePreset === 'arjun_pro' || (window.currentUser?.buddy_gender === 'boy' && !this.voicePreset.startsWith('maya') && !this.voicePreset.startsWith('ananya'));
  }

  rankVoice(v, isTamil) {
    if (!v || !v.name) return -200;
    const name = v.name.toLowerCase();
    const lang = (v.lang || '').toLowerCase();
    const wantMale = this.isMalePersonaSelected();
    let score = 0;

    // Strongest bonus for Natural / Online Neural voices (e.g. Edge Neerja / Pallavi)
    if (name.includes('natural') || name.includes('online')) score += 70;
    if (name.includes('google')) score += 18;

    if (isTamil) {
      if (lang.startsWith('ta')) score += 110;
      else if (lang.includes('en-in') || lang.includes('en_in')) score += 25;
      if (wantMale) {
        if (name.includes('valluvar')) score += 40;
      } else {
        if (name.includes('pallavi')) score += 55;
        if (name.includes('swara')) score += 35;
        if (this.isFemaleVoice(v)) score += 40;
        if (this.isMaleVoice(v)) score -= 90;
      }
      return score;
    }

    // Indian English / Thanglish
    if (lang.includes('en-in') || lang.includes('en_in')) score += 55;
    else if (lang.includes('en-gb') || lang.includes('en_gb')) score += 26;
    else if (lang.startsWith('en')) score += 20;

    if (wantMale) {
      if (name.includes('prabhat')) score += 45;
      if (this.isMaleVoice(v)) score += 35;
      if (this.isFemaleVoice(v)) score -= 40;
    } else {
      if (this.isFemaleVoice(v)) score += 45;
      if (this.isMaleVoice(v)) score -= 120;
      if (name.includes('neerja')) score += 55;
      if (name.includes('heera')) score += 42;
      if (name.includes('veena')) score += 36;
      if (name.includes('aditi')) score += 34;
      if (name.includes('swara')) score += 28;
      if (name.includes('jenny') || name.includes('aria')) score += 25;
      if (name.includes('hazel')) score += 22;
      if (name.includes('zira')) score += 18;
      if (name.includes('samantha')) score += 20;
    }
    return score;
  }

  getVoiceForText(text = '', langHint = '') {
    if (!this.voices || this.voices.length === 0) {
      this.voices = (this.synthesis ? this.synthesis.getVoices() : []) || [];
    }
    if (!this.voices.length) return null;

    const isTamil =
      /[\u0B80-\u0BFF]/.test(text) ||
      String(langHint || '').toLowerCase().startsWith('ta') ||
      (this.spokenLanguage === 'ta');

    // Separate user voice URI preferences per language so switching modes stays consistent
    const langStoredKey = isTamil ? 'maya_preferred_voice_uri_ta' : 'maya_preferred_voice_uri_en';
    const storedVoiceURI = localStorage.getItem(langStoredKey) || (!isTamil ? localStorage.getItem('maya_preferred_voice_uri') : null);
    if (storedVoiceURI) {
      const preferred = this.voices.find((v) => v.voiceURI === storedVoiceURI);
      if (preferred) return preferred;
    }

    const sorted = [...this.voices].sort((a, b) => this.rankVoice(b, isTamil) - this.rankVoice(a, isTamil));
    return sorted[0] || this.voices[0];
  }

  populateSettingsVoices() {
    const badge = document.getElementById('detectedVoiceBadge');
    const nameEl = document.getElementById('detectedVoiceName');
    const selectEl = document.getElementById('speechVoiceSelect');
    const isTamil = this.spokenLanguage === 'ta' || (this.userSettings.lang || '').startsWith('ta');
    const active = this.selectedVoice || this.getVoiceForText(isTamil ? 'வணக்கம்' : '');

    if (active) {
      if (badge) badge.textContent = active.lang || 'en-IN';
      if (nameEl) nameEl.textContent = `${active.name || 'System Voice'} (${active.lang || 'en-IN'})`;
    }

    if (selectEl && this.voices.length > 0) {
      selectEl.innerHTML = '';
      const sorted = [...this.voices].sort((a, b) => this.rankVoice(b, isTamil) - this.rankVoice(a, isTamil));

      sorted.forEach(v => {
        const opt = document.createElement('option');
        opt.value = v.voiceURI;
        const isNatural = v.name.toLowerCase().includes('natural') || v.name.toLowerCase().includes('online');
        const isFemale = this.isFemaleVoice(v);
        opt.textContent = `${v.name} (${v.lang})${isNatural ? ' [Neural]' : ''}${isFemale ? ' [Female]' : ''}`;
        if (active && v.voiceURI === active.voiceURI) {
          opt.selected = true;
        }
        selectEl.appendChild(opt);
      });

      if (!selectEl._boundMaya) {
        selectEl._boundMaya = true;
        selectEl.addEventListener('change', (e) => {
          const chosenURI = e.target.value;
          const isTa = this.spokenLanguage === 'ta' || (this.userSettings.lang || '').startsWith('ta');
          localStorage.setItem(isTa ? 'maya_preferred_voice_uri_ta' : 'maya_preferred_voice_uri_en', chosenURI);
          if (!isTa) localStorage.setItem('maya_preferred_voice_uri', chosenURI);
          this.selectedVoice = this.voices.find(v => v.voiceURI === chosenURI) || null;
          if (nameEl && this.selectedVoice) nameEl.textContent = `${this.selectedVoice.name} (${this.selectedVoice.lang})`;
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

    // Dispatch global CustomEvents for external components (orb, charts)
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
        return this.isContinuous ? 'Ready for next command' : "Ready. Tap mic or say 'Maya'";
      case this.STATES.WAKE_WORD_DETECTION:
        return "Listening for 'Maya'...";
      case this.STATES.LISTENING:
        return this.userSettings.lang.startsWith('ta') ? 'Listening... தமிழில் பேசுங்கள்' : 'Listening... Speak now';
      case this.STATES.LIVE:
        return 'Live Duplex connected. Speak or share camera anytime.';
      case this.STATES.REASONING:
        return 'Deep Reasoning & Web Grounding...';
      case this.STATES.THINKING:
      case this.STATES.PROCESSING:
        return 'Thinking & processing action...';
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
      case this.STATES.LIVE: return 'live';
      case this.STATES.REASONING: return 'reasoning';
      case this.STATES.LISTENING: return 'listening';
      case this.STATES.THINKING:
      case this.STATES.PROCESSING: return 'thinking';
      case this.STATES.SPEAKING: return 'speaking';
      case this.STATES.INTERRUPTING: return 'thinking';
      case this.STATES.PAUSED: return 'idle';
      case this.STATES.ERROR: return 'error';
      default: return 'idle';
    }
  }

  broadcastAudioLevel(level) {
    const safe = Math.max(0, Math.min(1, Number(level) || 0));
    window.dispatchEvent(new CustomEvent('maya:audio-level', { detail: { level: safe } }));
  }

  toggleDeepMode() {
    this.deepMode = !this.deepMode;
    localStorage.setItem('maya_deep_mode', this.deepMode ? 'true' : 'false');
    window.showToast?.(
      this.deepMode
        ? '🧠 Deep Reasoning Mode ON (High thinking + Live Web Grounding)'
        : '⚡ Fast Hybrid Mode ON (Ultra-low latency)',
      'info'
    );
    window.dispatchEvent(new CustomEvent('maya:state-change', {
      detail: {
        state: this.state.toLowerCase(),
        rawState: this.state,
        deepMode: this.deepMode,
      }
    }));
  }

  navigateSmoothly(url) {
    if (!url) return;
    if (window.kmSmoothRouter && typeof window.kmSmoothRouter.navigate === 'function') {
      window.kmSmoothRouter.navigate(url, true);
    } else {
      window.location.href = url;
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
      micStateLabel: document.getElementById('micStateLabel'),
      micWaveform: document.getElementById('micWaveform'),
      liveTranscript: document.getElementById('liveTranscript'),
      charAvatar: document.getElementById('assistantCharacterAvatar')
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
  }

  syncUI(st, message, detail) {
    const orbState = this.mapToOrbState(st);

    // 1. Orb Button
    if (this.dom.orbBtn) {
      this.dom.orbBtn.className = `jarvis-orb-btn jarvis-orb-companion state-${orbState}`;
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
      this.dom.mainMicBtn.classList.remove('state-idle', 'state-listening', 'state-thinking', 'state-reasoning', 'state-live', 'state-speaking', 'state-paused', 'state-error');
      this.dom.mainMicBtn.classList.add(`state-${orbState}`);
    }
    if (this.dom.charAvatar) {
      this.dom.charAvatar.classList.remove('character-idle', 'character-listening', 'character-thinking', 'character-reasoning', 'character-live', 'character-speaking');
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
    if (this.dom.transcriptText) {
      if (userQuery) {
        this.dom.transcriptText.textContent = userQuery;
      } else if (assistantReply) {
        const clean = this.cleanText(assistantReply);
        this.dom.transcriptText.textContent = clean.slice(0, 140);
      }
    }
  }

  updateContinuousButtons() {
    if (this.dom.hubBtn) {
      if (this.isContinuous) {
        this.dom.hubBtn.className = 'px-6 py-3.5 rounded-2xl font-bold text-sm shadow-xl flex items-center gap-2.5 transition-all transform hover:scale-105 active:scale-95 bg-rose-600 hover:bg-rose-500 text-white animate-pulse';
        if (this.dom.hubIcon) this.dom.hubIcon.innerText = '🛑';
        if (this.dom.hubLabel) this.dom.hubLabel.innerText = 'End Conversation';
        if (this.dom.hubPauseBtn) this.dom.hubPauseBtn.classList.remove('hidden');
      } else {
        this.dom.hubBtn.className = 'px-6 py-3.5 rounded-2xl font-bold text-sm shadow-xl flex items-center gap-2.5 transition-all transform hover:scale-105 active:scale-95 bg-gradient-to-r from-emerald-600 to-emerald-500 hover:from-emerald-500 hover:to-emerald-400 text-white';
        if (this.dom.hubIcon) this.dom.hubIcon.innerText = '🎙️';
        if (this.dom.hubLabel) this.dom.hubLabel.innerText = 'Start Hands-Free Conversation';
        if (this.dom.hubPauseBtn) this.dom.hubPauseBtn.classList.add('hidden');
      }
    }

    if (this.dom.hubPauseBtn) {
      if (this.isPaused) {
        if (this.dom.hubPauseIcon) this.dom.hubPauseIcon.innerText = '▶️';
        if (this.dom.hubPauseLabel) this.dom.hubPauseLabel.innerText = 'Resume';
      } else {
        if (this.dom.hubPauseIcon) this.dom.hubPauseIcon.innerText = '⏸️';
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
      return;
    }

    try {
      this.recognition = new SpeechRec();
      this.recognition.continuous = true;
      this.recognition.interimResults = true;
      this.recognition.maxAlternatives = 1;
      this.recognition.lang = this.userSettings.lang;

      this.recognition.onstart = () => {
        this.isMicActive = true;
        this.isStartingRecognition = false;
        if (this.state !== this.STATES.SPEAKING && this.state !== this.STATES.THINKING && !this.isPaused) {
          this.setState(this.wakeWordEnabled && !this.isContinuous && !this.awaitingWakeCommand
            ? this.STATES.WAKE_WORD_DETECTION : this.STATES.LISTENING);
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
        if (!candidate) return;

        // 0. Passive Wake-Word Gate (only when continuous mode is off and wake-word mode is active)
        if (this.state === this.STATES.WAKE_WORD_DETECTION && this.wakeWordEnabled && !this.awaitingWakeCommand) {
          const wakeMatch = candidate.match(/^(?:(?:hey|hi|hello|ok|okay|ஏய்|ஹே|ஹாய்|ஹலோ)\s+)?(?:maya|ravi|jarvis|மாயா|ரவி)(?:[\s,:\-!.]+(.*))?$/i);
          if (!wakeMatch || !finalText.trim()) {
            return;
          }
          const trailing = (wakeMatch[1] || '').trim();
          this.setState(this.STATES.LISTENING, { message: 'Listening... Speak your command' });
          if (trailing.length >= 2 && finalText.trim().length > 0) {
            this.awaitingWakeCommand = false;
            this.processInput(trailing);
            return;
          }
          if (finalText.trim().length > 0) {
            this.awaitingWakeCommand = true;
            clearTimeout(this.wakeCommandTimer);
            this.wakeCommandTimer = setTimeout(() => {
              this.awaitingWakeCommand = false;
              if (!this.isContinuous && this.wakeWordEnabled && this.state === this.STATES.LISTENING) {
                this.setState(this.STATES.WAKE_WORD_DETECTION);
              }
            }, 10000);
            // Speaking here cancels the wake timeout and interrupts the command window.
            this.updateTranscript(this.spokenLanguage === 'ta' ? 'சொல்லுங்க!' : this.spokenLanguage === 'tanglish' ? 'Sollunga!' : 'Yes, listening!');
          }
          return;
        }

        // 1. Real-Time Barge-In & Smart Self-Echo Filter while SPEAKING or THINKING:
        if (this.state === this.STATES.SPEAKING || this.state === this.STATES.THINKING || this.state === this.STATES.REASONING) {
          const stopCandidate = candidate.toLowerCase();
          if (/(?:(?:^|\s)(?:maya\s+)?(?:stop(?:\s+talking|\s+speaking|\s+listening)?|be\s+quiet|silence|shut\s+up|pause|wait|hold\s+on|cancel|pesadha|pesatha|podhum|pothum|niruthu|niruthunga|enough)(?:\s|$|[!?.])|நிறுத்து|நிறுத்துங்க|போதும்|பேசாதே|பேசாத|வேண்டாம்|இடைநிறுத்து)/i.test(stopCandidate)) {
            if (/(?:stop\s+listening|exit\s+hands-?free|end\s+conversation|kelkatha)/i.test(stopCandidate)) {
              this.endContinuous();
            } else {
              this.interrupt();
            }
            return;
          }
          // Ignore speaker echo matching Maya's current speech; otherwise allow conversational barge-in
          if (this.isSelfEcho(candidate)) {
            return;
          }
          const wordCount = candidate.split(/\s+/).filter(Boolean).length;
          if (this.state === this.STATES.SPEAKING && (finalText.trim().length > 0 || wordCount >= 3)) {
            this.cancelSpeech();
            if (finalText.trim().length > 0) {
              clearTimeout(this.silenceTimer);
              this.processInput(finalText.trim());
            } else {
              clearTimeout(this.silenceTimer);
              this.silenceTimer = setTimeout(() => {
                if (candidate.trim().length >= 3 && !/\btimers?\b/i.test(candidate)) this.processInput(candidate.trim());
              }, 260);
            }
          }
          return;
        }

        this.updateTranscript(`"${candidate}"`);
        if (interimText.trim()) {
          this.emitConversationInterim(interimText.trim());
        }

        // Instant End-of-speech execution (0ms on final transcript, forgiving pause detection on interim)
        if (finalText.trim().length > 0) {
          clearTimeout(this.silenceTimer);
          clearTimeout(this.wakeCommandTimer);
          this.awaitingWakeCommand = false;
          this.emitConversationInterim('');
          this.processInput(finalText.trim());
        } else if (interimText.trim().length >= 3) {
          clearTimeout(this.silenceTimer);
          const trimmedInterim = interimText.trim();
          // Wait for full phrase on timers or dangling verb fragments (e.g. "open", "ஓபன்")
          if (/\btimers?\b/i.test(trimmedInterim)) return;
          if (/^(?:open|go(?:\s+to)?|show|navigate(?:\s+to)?|add|remove|delete|find|check|set|turn(?:\s+on|\s+off)?|switch(?:\s+to)?|ஓபன்|திற|காட்டு|போ)$/i.test(trimmedInterim)) {
            return;
          }
          const words = trimmedInterim.split(/\s+/).length;
          const waitMs = words >= 3 ? 950 : 1400;
          this.silenceTimer = setTimeout(() => {
            if ((this.state === this.STATES.LISTENING || this.isContinuous) && trimmedInterim.length >= 3) {
              clearTimeout(this.wakeCommandTimer);
              this.awaitingWakeCommand = false;
              this.emitConversationInterim('');
              this.processInput(trimmedInterim);
            }
          }, waitMs);
        }
      };

      this.recognition.onerror = (event) => {
        console.warn('[MayaVoice] Recognition error:', event.error);
        if (['not-allowed', 'service-not-allowed', 'audio-capture'].includes(event.error)) {
          this.isContinuous = false;
          sessionStorage.removeItem('maya_continuous_active');
          const nonHttpsHint = !window.isSecureContext
            ? 'Voice microphone is blocked on non-HTTPS mobile links. Type commands in the box below — Maya AI works normally.'
            : (event.error === 'audio-capture'
                ? 'No microphone available. Connect a microphone or type your command.'
                : 'Microphone blocked. Allow microphone access in your browser or use text chat.');
          this.setState(this.STATES.ERROR, { message: nonHttpsHint });
          window.showToast?.(nonHttpsHint, 'warning');
        } else if (event.error === 'network') {
          this.stopListening();
          this.recordAndTranscribeFallback();
        } else if (event.error === 'no-speech') {
          // Normal during ambient silence; will auto-restart immediately if continuous
        } else {
          if (!this.isContinuous) {
            this.setState(this.STATES.IDLE);
          }
        }
      };

      this.recognition.onend = () => {
        this.isMicActive = false;
        this.isStartingRecognition = false;

        if (this.isFallbackRecording || this.state === this.STATES.ERROR) return;
        if (this.isContinuous && !this.isPaused && !this.isLiveDuplex) {
          clearTimeout(this.restartDebounceTimer);
          this.restartDebounceTimer = setTimeout(() => {
            if (this.isContinuous && !this.isPaused && !this.isLiveDuplex) {
              this.startListening();
            }
          }, 50);
        } else if (!this.isContinuous && this.state !== this.STATES.SPEAKING && this.state !== this.STATES.THINKING && this.state !== this.STATES.REASONING) {
          this.setState(this.STATES.IDLE);
        }
      };
    } catch (e) {
      console.warn('[MayaVoice] Error initializing recognizer:', e);
    }
  }

  startListening() {
    if (this.isLiveDuplex) return;
    if (!this.recognition) {
      this.recordAndTranscribeFallback();
      return;
    }
    if (this.isMicActive || this.isStartingRecognition || this.isFallbackRecording || this.state === this.STATES.SPEAKING) return;

    this.isStartingRecognition = true;
    try {
      this.recognition.start();
    } catch (e) {
      this.isStartingRecognition = false;
    }
  }

  stopListening() {
    clearTimeout(this.wakeCommandTimer);
    this.awaitingWakeCommand = false;
    clearTimeout(this.silenceTimer);
    clearTimeout(this.restartDebounceTimer);
    if (this.isFallbackRecording && this.fallbackRecorder && this.fallbackRecorder.state !== 'inactive') {
      this.fallbackCancelled = true;
      try { this.fallbackRecorder.stop(); } catch (e) {}
    }
    if (!this.recognition) return;

    try {
      this.recognition.stop();
    } catch (e) {}
    this.isMicActive = false;
  }

  handleMicButtonClick() {
    if (this.isLiveDuplex) {
      this.stopLiveDuplex();
      return;
    }

    // If speaking or thinking, interrupt immediately (barge-in)
    if (this.state === this.STATES.SPEAKING || this.state === this.STATES.THINKING || this.state === this.STATES.REASONING) {
      this.interrupt();
      return;
    }

    if (this.isFallbackRecording) {
      this.stopListening();
      return;
    }

    if (this.isContinuous) {
      this.togglePause();
      return;
    }

    if (this.state === this.STATES.LISTENING || this.state === this.STATES.WAKE_WORD_DETECTION) {
      this.stopListening();
      this.setState(this.STATES.IDLE);
    } else if (this.continuousMode) {
      this.startContinuous();
    } else {
      this.startListening();
    }
  }

  async recordAndTranscribeFallback() {
    if (this.isFallbackRecording || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      const msg = !window.isSecureContext
        ? 'Voice mic requires HTTPS on mobile browsers. Type your command below instead.'
        : 'Speech recognition unavailable. Use text box or upload audio.';
      this.setState(this.STATES.IDLE, { message: msg });
      window.showToast?.(msg, 'warning');
      return;
    }

    let vadCtx = null;
    let vadRaf = null;
    try {
      this.isFallbackRecording = true;
      this.fallbackCancelled = false;
      this.setState(this.STATES.LISTENING, { message: 'Studio Mic listening (auto-sends when done)...' });
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      this.fallbackMicStream = stream;
      const recorder = new MediaRecorder(stream);
      this.fallbackRecorder = recorder;
      const chunks = [];

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunks.push(ev.data);
      };

      const maxStopTimer = setTimeout(() => {
        if (recorder.state !== 'inactive') {
          try { recorder.stop(); } catch (e) {}
        }
      }, 5000);

      // Voice Activity Detection (VAD) stops cleanly ~550ms after speech finishes instead of waiting full timeout
      try {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (AC) {
          vadCtx = new AC();
          const src = vadCtx.createMediaStreamSource(stream);
          const analyser = vadCtx.createAnalyser();
          analyser.fftSize = 256;
          src.connect(analyser);
          const buf = new Uint8Array(analyser.frequencyBinCount);
          const startedAt = performance.now();
          let heardSpeech = false;
          let silenceSince = 0;

          const checkVad = () => {
            if (!this.isFallbackRecording || recorder.state === 'inactive') {
              this.broadcastAudioLevel(0);
              return;
            }
            analyser.getByteTimeDomainData(buf);
            let sum = 0;
            for (let i = 0; i < buf.length; i++) {
              const v = (buf[i] - 128) / 128;
              sum += v * v;
            }
            const rms = Math.sqrt(sum / buf.length);
            this.broadcastAudioLevel(Math.min(1, rms * 4.0));
            const now = performance.now();
            if (rms > 0.04) {
              heardSpeech = true;
              silenceSince = 0;
            } else if (heardSpeech && (now - startedAt) > 650) {
              if (!silenceSince) silenceSince = now;
              else if ((now - silenceSince) > 550) {
                try { recorder.stop(); } catch (e) {}
                return;
              }
            }
            vadRaf = requestAnimationFrame(checkVad);
          };
          checkVad();
        }
      } catch (e) {}

      recorder.onstop = async () => {
        clearTimeout(maxStopTimer);
        if (vadRaf) cancelAnimationFrame(vadRaf);
        if (vadCtx) { try { vadCtx.close(); } catch (e) {} }
        this.broadcastAudioLevel(0);
        this.isFallbackRecording = false;
        stream.getTracks().forEach((t) => t.stop());
        this.fallbackMicStream = null;
        this.fallbackRecorder = null;

        if (this.fallbackCancelled || !chunks.length) {
          this.fallbackCancelled = false;
          if (!this.isContinuous && !this.isPaused) {
            this.setState(this.STATES.IDLE);
          }
          return;
        }
        const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
        const fd = new FormData();
        fd.append('audio', blob, 'voice.webm');
        this.setState(this.STATES.THINKING, { message: 'Transcribing speech...' });
        try {
          const res = await fetch(`/api/voice/transcribe?lang=${encodeURIComponent(this.userSettings.lang || 'en-IN')}`, {
            method: 'POST',
            headers: { 'X-CSRFToken': window.csrfToken || '' },
            body: fd,
          });
          const data = await res.json();
          if (data.text && data.text.trim().length > 1) {
            await this.processInput(data.text.trim());
          } else {
            this.setState(this.STATES.IDLE, { message: 'Did not catch that. Please try again.' });
          }
        } catch (err) {
          this.setState(this.STATES.ERROR, { message: 'Transcription failed. Please type your command.' });
        }
      };

      recorder.start();
    } catch (e) {
      this.isFallbackRecording = false;
      this.setState(this.STATES.ERROR, { message: 'Microphone access denied.' });
    }
  }

  // =========================================================
  // Hands-Free Continuous Mode Controls
  // =========================================================

  startContinuous(options = {}) {
    this.isContinuous = true;
    this.isPaused = false;
    sessionStorage.setItem('maya_continuous_active', 'true');
    sessionStorage.removeItem('maya_manual_stop');
    this.updateTranscript('Hands-free voice control active across all pages!');
    this.startListening();
    if (!options.silent) {
      window.showToast?.('🎙️ Maya Full Voice Control Active!', 'success');
    }
  }

  endContinuous() {
    this.isContinuous = false;
    this.isPaused = false;
    sessionStorage.removeItem('maya_continuous_active');
    sessionStorage.setItem('maya_manual_stop', '1');
    this.stopSpeaking();
    this.stopListening();
    this.setState(this.STATES.IDLE);
    this.updateTranscript('Hands-free conversation ended.');
    window.showToast?.('Hands-free mode ended.', 'info');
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
    this.setState(this.STATES.LISTENING);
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

  isSelfEcho(candidate) {
    if (!this.lastSpokenText) return false;
    if ((Date.now() - this.lastSpokenAt) > 12000 && this.state !== this.STATES.SPEAKING) return false;
    const candTokens = String(candidate || '').toLowerCase().replace(/[^a-z0-9\u0B80-\u0BFF\s]/g, ' ').split(/\s+/).filter(Boolean);
    const spokenSet = new Set(String(this.lastSpokenText || '').toLowerCase().replace(/[^a-z0-9\u0B80-\u0BFF\s]/g, ' ').split(/\s+/).filter(Boolean));
    if (!candTokens.length || !spokenSet.size) return false;
    let hits = 0;
    for (const t of candTokens) {
      if (spokenSet.has(t)) hits++;
    }
    return (hits / candTokens.length) >= 0.55;
  }

  emitConversationInterim(text) {
    this.interimUserText = text || '';
    window.dispatchEvent(new CustomEvent('maya:conversation-interim', { detail: { text: this.interimUserText } }));
  }

  appendConversationTurn(role, text) {
    const clean = String(text || '').trim();
    if (!clean) return;
    this.conversationMessages.push({ role, text: clean, at: Date.now() });
    if (this.conversationMessages.length > 24) {
      this.conversationMessages.splice(0, this.conversationMessages.length - 24);
    }
    window.dispatchEvent(new CustomEvent('maya:conversation-update', {
      detail: { messages: this.conversationMessages, latest: { role, text: clean } }
    }));
  }

  /**
   * Evaluates text locally first (English & Tanglish).
   * Executes confirmed actions via authorized endpoints and speaks results.
   */
  async processInput(rawText) {
    if (!rawText || rawText.trim().length < 2) return;
    const text = rawText.trim();
    const now = Date.now();

    // Prevent duplicate firing within 1.8 seconds (normalized across case, punctuation & wake word)
    const normalizedDedup = text
      .toLowerCase()
      .replace(/^(?:hey\s+|hi\s+|ok\s+|okay\s+|ஏய்\s+)?(?:maya|ravi|jarvis|மாயா)[\s,:\-!]*/i, '')
      .replace(/[^\p{L}\p{N}\s]/gu, '')
      .replace(/\s+/g, ' ')
      .trim();
    const isInstantControl = /^(?:stop|pause|resume|yes|no|next|previous|நிறுத்து|போதும்)$/i.test(normalizedDedup);
    if (!isInstantControl && normalizedDedup && normalizedDedup === this.lastProcessedText && (now - this.lastProcessedTime) < 1800) {
      return;
    }
    this.lastProcessedText = normalizedDedup || text.toLowerCase();
    this.lastProcessedTime = now;

    // Concurrency ownership: increment turn token and create turn AbortController
    const turnId = ++this.turnCount;
    this.activeTurnId = turnId;

    if (this.activeAbortController) {
      try { this.activeAbortController.abort(); } catch(e) {}
    }
    this.activeAbortController = new AbortController();

    // Keep continuous mic open in hands-free mode for zero-delay barge-in; stop only for single-shot PTT
    if (!this.isContinuous) {
      this.stopListening();
    }
    this.setState(this.deepMode ? this.STATES.REASONING : this.STATES.THINKING);
    this.updateTranscript(`"${text}"`);
    this.appendConversationTurn('user', text);

    // Clean text and test local intent patterns
    const cleanLower = text.toLowerCase()
      .replace(/^(?:hey\s+|hi\s+|hello\s+|ok\s+|okay\s+)?(?:maya|ravi|jarvis)[\s,:\-]*/i, '')
      .trim();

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

    // 2. Local Voice Interruption & Mode Controls (English, Tanglish & Tamil)
    if (/^(?:stop\s+listening|exit\s+hands-?free(?:\s+mode)?|end\s+conversation|kelkatha)[.!?]*$/i.test(cleanLower)) {
      this.endContinuous();
      return;
    }

    if (/^(?:stop(?:\s+speaking|\s+talking)?|be\s+quiet|shut\s+up|silence|enough|hold\s+on|cancel|pesadha|pesatha|podhum|niruthu|நிறுத்து|நிறுத்துங்க|போதும்|பேசாதே|பேசாத|வேண்டாம்)[.!?]*$/i.test(cleanLower)) {
      this.interrupt();
      return;
    }

    if (/^(?:pause\s+listening|pause|kekuratha\s+niruthu|இடைநிறுத்து)[.!?]*$/i.test(cleanLower)) {
      this.pauseListening();
      void this.speak(/[\u0B80-\u0BFF]/.test(cleanLower) ? "கவனிப்பதை நிறுத்திவிட்டேன்." : "Listening paused.");
      return;
    }

    if (/^(?:resume\s+listening|resume|marupadiyum\s+kelu|தொடங்கு|தொடரு|மீண்டும்\s+கேள்)[.!?]*$/i.test(cleanLower)) {
      this.resumeListening();
      void this.speak(/[\u0B80-\u0BFF]/.test(cleanLower) ? "மீண்டும் கவனிக்கிறேன்." : "Listening resumed.");
      return;
    }

    // 3. Instant 0ms Full-App Voice Control (Navigate FIRST, speak concurrently without blocking!)
    const stripped = cleanLower.replace(/[.!?]+$/g, '').trim();
    const local = window.mayaKitchen?.command(stripped);
    if (local) {
      await this.speak(local);
      if (turnId === this.activeTurnId) this.resumeOrIdle();
      return;
    }
    const ROUTE_ALIASES = [
      [/^(?:open|go\s+to|show|view)?\s*(?:the\s+|my\s+|en\s+)?(?:inventory|pantry|kitchen|stock)$|^(?:en\s+)?(?:inventory|pantry|kitchen)\s*(?:-?ku\s+po|open\s+pannu|thora|kaattu)$/i, '/kitchen', 'Opening your pantry.'],
      [/^(?:open|go\s+to|show|view)?\s*(?:the\s+|my\s+)?(?:use[\s-]?first|expiring(?:\s+items)?)$/i, '/use-first', 'Opening Use First.'],
      [/^(?:open|go\s+to|show|view)?\s*(?:the\s+|my\s+)?(?:food[\s-]?rescue|rescue)$/i, '/food-rescue', 'Opening Food Rescue.'],
      [/^(?:open|go\s+to|show|view)?\s*(?:the\s+|my\s+)?(?:recipes?|cooking)$/i, '/recipes', 'Opening recipes.'],
      [/^(?:open|go\s+to|show|view)?\s*(?:the\s+|my\s+)?(?:cart|shopping(?:\s+list)?)$/i, '/cart', 'Opening Smart Cart.'],
      [/^(?:open|go\s+to|show|view)?\s*(?:the\s+|my\s+)?(?:meal[\s-]?plan(?:ner)?|meals)$/i, '/meal-planner', 'Opening Meal Planner.'],
      [/^(?:open|go\s+to|show|view)?\s*(?:the\s+|my\s+)?(?:price[\s-]?intelligence|prices?)$/i, '/price-intelligence', 'Opening Price Intelligence.'],
      [/^(?:open|go\s+to|show|view)?\s*(?:the\s+|my\s+)?(?:insights?|analytics|waste\s+stats)$/i, '/insights', 'Opening Kitchen Insights.'],
      [/^(?:open|go\s+to|show|view)?\s*(?:the\s+|my\s+)?(?:notifications?|alerts?)$/i, '/settings', 'Opening alert settings.'],
      [/^(?:open|go\s+to|show|view)?\s*(?:the\s+|my\s+)?settings$/i, '/settings', 'Opening settings.'],
      [/^(?:open|go\s+to|show|view)?\s*(?:the\s+|my\s+)?(?:assistant|voice\s+hub|maya\s+hub)$/i, '/assistant', 'Opening Maya Hub.'],
      [/^(?:open|go\s+to|show|view)?\s*(?:the\s+|my\s+|en\s+)?(?:dashboard|home)$|^(?:dashboard|home)\s*(?:-?ku\s+po|open\s+pannu)$/i, '/', 'Opening dashboard.'],
    ];

    for (const [rx, targetUrl, spoken] of ROUTE_ALIASES) {
      if (rx.test(stripped)) {
        this.navigateSmoothly(targetUrl);
        this.updateTranscript(spoken);
        void this.speak(spoken);
        if (turnId === this.activeTurnId) this.resumeOrIdle();
        return;
      }
    }

    if (/^(?:go\s+back|back|previous\s+screen|pinnaadi\s+po|back\s+po)$/i.test(stripped)) {
      window.history.back();
      void this.speak("Going back.");
      if (turnId === this.activeTurnId) this.resumeOrIdle();
      return;
    }

    // Instant scroll / search / modal / theme / notifications voice UI control
    if (/^scroll\s+(down|up|to\s+top|top|to\s+bottom|bottom)$/i.test(stripped)) {
      const m = stripped.match(/^scroll\s+(down|up|to\s+top|top|to\s+bottom|bottom)$/i);
      const dir = m ? m[1].toLowerCase() : 'down';
      const scroller = document.getElementById('kmMainContent') || window;
      const delta = dir === 'up' ? -480 : dir === 'down' ? 480 : (dir.includes('top') ? -99999 : 99999);
      if (scroller === window) window.scrollBy({ top: delta, behavior: 'smooth' });
      else scroller.scrollBy({ top: delta, behavior: 'smooth' });
      void this.speak(`Scrolling ${dir.replace('to ', '')}.`);
      if (turnId === this.activeTurnId) this.resumeOrIdle();
      return;
    }

    const searchMatch = stripped.match(/^(?:open\s+search|search(?:\s+for)?\s+(.+))$/i);
    if (searchMatch && !/recipe|web|google/i.test(stripped)) {
      if (window.kmCommandPalette) {
        window.kmCommandPalette.open();
        const inp = document.getElementById('kmCmdInput');
        if (inp && searchMatch[1]) {
          inp.value = searchMatch[1].trim();
          inp.dispatchEvent(new Event('input', { bubbles: true }));
        }
      }
      void this.speak(searchMatch[1] ? `Searching for ${searchMatch[1]}.` : 'Search open.');
      if (turnId === this.activeTurnId) this.resumeOrIdle();
      return;
    }

    if (/^(?:mark\s+all\s+(?:notifications\s+)?read|clear\s+notifications)$/i.test(stripped)) {
      void this.speak('Only browser popup alerts are enabled.');
      if (turnId === this.activeTurnId) this.resumeOrIdle();
      return;
    }

    if (/^(?:close(?:\s+modal|\s+panel)?|dismiss)$/i.test(stripped)) {
      window.jarvisActions?.closeModal?.();
      window.jarvisOrb?.closePanel?.();
      if (turnId === this.activeTurnId) this.resumeOrIdle();
      return;
    }

    if (/^(?:start\s+live|live\s+(?:mode|duplex)(?:\s+on)?)$/i.test(stripped)) {
      this.startLiveDuplex();
      return;
    }

    if (/^(?:stop\s+live|live\s+(?:mode|duplex)\s+off)$/i.test(stripped)) {
      this.stopLiveDuplex();
      return;
    }

    if (/^(?:deep\s+(?:mode|reasoning)\s+(on|off))$/i.test(stripped)) {
      const wantOn = /on$/i.test(stripped);
      if (this.deepMode !== wantOn) this.toggleDeepMode();
      void this.speak(`Deep reasoning ${wantOn ? 'enabled' : 'disabled'}.`);
      if (turnId === this.activeTurnId) this.resumeOrIdle();
      return;
    }

    if (/^(?:open\s+(?:food\s+)?scanner|scan\s+(?:product|item|food))$/i.test(stripped)) {
      if (window.location.pathname !== '/kitchen') this.navigateSmoothly('/kitchen');
      setTimeout(() => document.getElementById('openScannerBtn')?.click?.(), 80);
      void this.speak('Opening smart scanner.');
      if (turnId === this.activeTurnId) this.resumeOrIdle();
      return;
    }

    if (/^(?:show\s+items\s+expiring\s+today|what\s+expires\s+today|expiring\s+today)$/i.test(stripped) ||
        /^(?:inniku|innaiku|indru)\s+expire\s+aagura\s+items(?:\s+kaattu)?$/i.test(stripped)) {
      await this.handleExpiringItemsLocal();
      return;
    }

    if (/^(?:find\s+recipes\s+using\s+(?:my\s+)?(?:available\s+)?ingredients|suggest\s+recipes|what\s+can\s+i\s+cook)$/i.test(stripped) ||
        /^(?:irukura|irukkura)\s+ingredients\s+vechu\s+recipe\s+(?:sollu|kaattu)$/i.test(stripped) ||
        /^(?:innaiku\s+enna\s+samaikkalaam|enna\s+samaikkalaam)$/i.test(stripped)) {
      await this.handleRecipeDiscoveryLocal();
      return;
    }

    const shopMatch = stripped.match(/^(?:add\s+)?(.+?)\s+to\s+(?:my\s+)?(?:shopping(?:\s+list)?|cart)$/i) ||
                      stripped.match(/^(.+?)\s+(?:shopping(?:\s+list)?-la|cart-la)\s+(?:podu|serthu)$/i);
    if (shopMatch) {
      const itemName = shopMatch[1].trim();
      await this.executeAuthorizedAction('add_to_replenishment_cart', { name: itemName, quantity: 1, unit: 'pcs' }, `Added ${itemName} to your shopping list.`);
      return;
    }

    // 4. Fast WebSocket / Server Super-Engine Dispatch
    await this.callServerInteract(text);
  }

  async handleExpiringItemsLocal() {
    this.navigateSmoothly('/use-first');
    try {
      const res = await fetch('/api/use-first');
      if (res.ok) {
        const data = await res.json();
        const urgent = data.urgent ? [...(data.urgent || []), ...(data.expired || [])] : (Array.isArray(data) ? data : []);
        if (urgent.length > 0) {
          const names = urgent.slice(0, 3).map(i => i.name).join(', ');
          const reply = `You have ${urgent.length} urgent items expiring: ${names}.`;
          this.updateTranscript(reply);
          void this.speak(reply);
          this.resumeOrIdle();
          return;
        }
      }
    } catch (e) {}

    void this.speak("All items in your pantry are fresh and safe!");
    this.resumeOrIdle();
  }

  async handleRecipeDiscoveryLocal() {
    this.navigateSmoothly('/recipes');
    void this.speak("Opening recipes matched to your ingredients.");
    this.resumeOrIdle();
  }

  async executeAuthorizedAction(toolName, args, successMessage) {
    const turnId = this.activeTurnId;
    try {
      const csrfToken = window.csrfToken || document.querySelector('meta[name="csrf-token"]')?.getAttribute('content') || '';
      const res = await fetch('/api/jarvis/action', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRFToken': csrfToken
        },
        body: JSON.stringify({ tool_name: toolName, args: args }),
        signal: this.activeAbortController?.signal
      });

      if (turnId !== this.activeTurnId) return;

      const data = await res.json();
      if (data.requires_confirmation) {
        this.pendingConfirmation = { tool: toolName, args: args, description: args.name || 'item' };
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

  ensureFastWs() {
    if (window.kmVoiceWsSupported === false) {
      return null;
    }
    if (this.fastWs && (this.fastWs.readyState === WebSocket.OPEN || this.fastWs.readyState === WebSocket.CONNECTING)) {
      return this.fastWs;
    }
    try {
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${proto}//${window.location.host}/ws/voice`);
      ws.onmessage = (ev) => {
        let msg = null;
        try { msg = JSON.parse(ev.data); } catch { return; }
        if (msg?.type === 'connection_ready') {
          this.liveSupported = Boolean(msg.live_supported);
          return;
        }
        if (msg?.type === 'assistant_reply' && msg.request_id && this.pendingWsRequests.has(msg.request_id)) {
          const entry = this.pendingWsRequests.get(msg.request_id);
          this.pendingWsRequests.delete(msg.request_id);
          clearTimeout(entry.timer);
          entry.resolve(msg);
        }
      };
      ws.onclose = () => {
        if (this.fastWs === ws) this.fastWs = null;
        for (const [id, entry] of this.pendingWsRequests.entries()) {
          clearTimeout(entry.timer);
          entry.resolve(null);
          this.pendingWsRequests.delete(id);
        }
      };
      ws.onerror = () => {
        if (this.fastWs === ws) this.fastWs = null;
        for (const [id, entry] of this.pendingWsRequests.entries()) {
          clearTimeout(entry.timer);
          entry.resolve(null);
          this.pendingWsRequests.delete(id);
        }
      };
      this.fastWs = ws;
      return ws;
    } catch {
      return null;
    }
  }

  sendViaFastWs(query, currentPage, deep) {
    const ws = this.ensureFastWs();
    if (!ws || ws.readyState !== WebSocket.OPEN) return Promise.resolve(null);
    const reqId = ++this.fastWsSeq;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pendingWsRequests.delete(reqId);
        resolve(null);
      }, 3000);
      this.pendingWsRequests.set(reqId, { resolve, timer });
      try {
        ws.send(JSON.stringify({
          type: 'text',
          request_id: reqId,
          text: query,
          page: currentPage,
          deep: Boolean(deep),
        }));
      } catch {
        clearTimeout(timer);
        this.pendingWsRequests.delete(reqId);
        resolve(null);
      }
    });
  }

  async callServerInteract(query) {
    const turnId = this.activeTurnId;
    const turnStartTime = performance.now();
    try {
      let data = await this.sendViaFastWs(query, window.location.pathname, this.deepMode);

      if (!data) {
        const csrfToken = window.csrfToken || document.querySelector('meta[name="csrf-token"]')?.getAttribute('content') || '';
        const res = await fetch('/api/voice/interact', {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            'X-CSRFToken': csrfToken
          },
          body: JSON.stringify({
            query: query,
            current_page: window.location.pathname,
            deep: this.deepMode,
            display_language: this.displayLanguage,
            spoken_language: this.spokenLanguage,
          }),
          signal: this.activeAbortController?.signal
        });
        if (!res.ok) {
          if (turnId === this.activeTurnId) {
            await this.speak("Sorry, I had trouble processing that command.");
          }
          return;
        }
        data = await res.json();
      }

      if (turnId !== this.activeTurnId) {
        console.debug('[MayaVoice] Turn invalidated during request. Discarding output.');
        return;
      }

      const nluMs = Math.round(performance.now() - turnStartTime);
      this.broadcastLatency(nluMs);

      const displayReply = data.display_text || data.response || data.reply || "Done";
      const spokenReply = data.tts_text || data.spoken_text || data.response || data.reply || "Done";
      const ttsLang = data.tts_lang || (this.spokenLanguage === 'ta' ? 'ta-IN' : 'en-IN');
      const emotion = data.emotion || 'warm';

      this.lastTelemetry = {
        ...this.lastTelemetry,
        nluMs: data.latency_ms ?? nluMs,
        detectedLang: data.detected_language || this.spokenLanguage || 'en',
        emotion,
      };
      this.updateTranscript(displayReply);
      this.appendConversationTurn('assistant', displayReply);

      // Dispatch UI actions IMMEDIATELY without waiting for TTS audio to finish
      if (Array.isArray(data.ui_actions) && data.ui_actions.length && window.jarvisActions) {
        window.jarvisActions.handleAction(data.ui_actions);
      } else if (data.ui_event) {
        window.dispatchEvent(new CustomEvent('jarvis-action-event', { detail: data.ui_event }));
      }

      if (data.rich_card || (Array.isArray(data.sources) && data.sources.length) || data.live_actions) {
        window.dispatchEvent(new CustomEvent('maya:rich-result', { detail: data }));
      }

      if (data.live_actions && window.jarvisActions) {
        window.jarvisActions.renderLiveActions(data.live_actions, data.confirmation);
      }

      this.updateDialogueCards(query, displayReply);

      if (turnId === this.activeTurnId) {
        const ttsStart = performance.now();
        const spRes = await this.speak(spokenReply, {
          alreadyAppended: true,
          lang: ttsLang,
          emotion,
          displayText: displayReply,
        });
        const ttsMs = Math.round(performance.now() - ttsStart);
        this.lastTelemetry = {
          ...this.lastTelemetry,
          ttsMs,
          totalMs: Math.round(performance.now() - turnStartTime),
          provider: spRes?.provider || 'browser',
        };
        window.dispatchEvent(new CustomEvent('maya:telemetry', { detail: this.lastTelemetry }));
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
      if (turnId === this.activeTurnId && this.state !== this.STATES.SPEAKING && !this.isLiveDuplex) {
        this.resumeOrIdle();
      }
    }
  }

  broadcastLatency(latencyMs) {
    const latEl = document.getElementById('mayaTelemetryLatency');
    if (latEl) {
      latEl.textContent = `Latency: ${latencyMs < 1000 ? latencyMs + 'ms' : (latencyMs / 1000).toFixed(2) + 's'}`;
    }
    window.dispatchEvent(new CustomEvent('maya:latency', { detail: { latencyMs: latencyMs } }));
  }

  resumeOrIdle() {
    if (this._suppressMicResume) {
      this.setState(this.STATES.IDLE);
      return;
    }
    if (this.isLiveDuplex) {
      this.setState(this.STATES.LIVE);
      return;
    }
    if (this.isContinuous && !this.isPaused) {
      this.setState(this.STATES.LISTENING);
      if (!this.isMicActive) {
        this.startListening();
      }
    } else if (this.isPaused) {
      this.setState(this.STATES.PAUSED);
    } else {
      this.setState(this.STATES.IDLE);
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

  formatSpeechProsody(text) {
    if (!text) return '';
    return String(text)
      .replace(/₹\s*(\d+(?:\.\d+)?)/g, '$1 rupees')
      .replace(/\b(\d+(?:\.\d+)?)\s*kgs?\b/gi, '$1 kilograms')
      .replace(/\b(\d+(?:\.\d+)?)\s*(?:gms?|g)\b/gi, '$1 grams')
      .replace(/\b(\d+(?:\.\d+)?)\s*(?:ltrs?|litres?|l)\b/gi, '$1 litres')
      .replace(/\b(\d+(?:\.\d+)?)\s*pcs?\b/gi, '$1 pieces')
      .replace(/<=\s*(\d+)/g, '$1 or fewer')
      .replace(/\s*[—;]\s*/g, ', ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  cleanTextForSpeech(text) {
    if (!text || typeof text !== 'string') return '';
    const cleaned = this.formatSpeechProsody(this.cleanText(text));
    if (cleaned.length <= 240) return cleaned;

    // Natural spoken summary for lengthy recipes or multi-point records
    const sentences = cleaned.match(/[^.!?]+[.!?]+/g);
    if (sentences && sentences.length > 0) {
      let summary = '';
      for (const s of sentences) {
        if ((summary + s).length <= 240) {
          summary += s + ' ';
        } else {
          break;
        }
      }
      if (summary.trim().length > 25) {
        return summary.trim();
      }
    }
    return cleaned.slice(0, 200).replace(/\s+\S*$/, '') + '. Full details are on your screen.';
  }

  ensureTtsAudioContext() {
    if (!this.ttsAudioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) this.ttsAudioCtx = new AC();
    }
    if (this.ttsAudioCtx && this.ttsAudioCtx.state === 'suspended') {
      this.ttsAudioCtx.resume().catch(() => {});
    }
    return this.ttsAudioCtx;
  }

  startAnalyserRmsLoop(analyser, activeCheck) {
    if (this.rmsAnimationId) cancelAnimationFrame(this.rmsAnimationId);
    const data = new Uint8Array(analyser.frequencyBinCount);
    const tick = () => {
      if (!activeCheck()) {
        this.broadcastAudioLevel(0);
        this.rmsAnimationId = null;
        return;
      }
      analyser.getByteTimeDomainData(data);
      let sum = 0;
      for (let i = 0; i < data.length; i++) {
        const v = (data[i] - 128) / 128;
        sum += v * v;
      }
      const rms = Math.min(1, Math.sqrt(sum / data.length) * 3.2);
      this.broadcastAudioLevel(rms);
      this.rmsAnimationId = requestAnimationFrame(tick);
    };
    tick();
  }

  async speak(text, options = {}) {
    const spokenText = options.fullSpeech ? this.cleanText(text) : this.cleanTextForSpeech(text);
    if (!spokenText) {
      return { success: true, reason: 'empty_text' };
    }

    if (!options.alreadyAppended) {
      this.appendConversationTurn('assistant', text);
    }
    this.lastSpokenText = spokenText;
    this.lastSpokenAt = Date.now();

    // Concurrency guard: stop existing speech before new turn
    this.cancelSpeech();
    const requestId = ++this.speechRequestId;
    const cacheKey = `${options.preset || 'default'}:${spokenText}`;

    const playDecodedBuffer = (audioBuffer, providerLabel) => new Promise((resolve) => {
      if (requestId !== this.speechRequestId) {
        resolve({ success: false, reason: 'cancelled' });
        return;
      }
      const ctx = this.ensureTtsAudioContext();
      if (!ctx) {
        resolve(false);
        return;
      }
      let done = false;
      const src = ctx.createBufferSource();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      src.buffer = audioBuffer;
      src.connect(analyser);
      analyser.connect(ctx.destination);
      this.ttsCurrentSource = src;

      const finishNeural = () => {
        if (done) return;
        done = true;
        this.ttsCurrentSource = null;
        this.broadcastAudioLevel(0);
        if (requestId !== this.speechRequestId) {
          resolve({ success: false, reason: 'cancelled' });
          return;
        }
        if (this.state === this.STATES.SPEAKING) {
          this.resumeOrIdle();
        }
        window.dispatchEvent(new CustomEvent('maya:speech-end'));
        resolve({ success: true, provider: providerLabel });
      };

      src.onended = finishNeural;
      this.setState(this.STATES.SPEAKING, { message: `Maya: "${spokenText.slice(0, 48)}..."` });
      window.dispatchEvent(new CustomEvent('maya:speech-start', { detail: { text: spokenText, provider: providerLabel } }));
      this.startAnalyserRmsLoop(analyser, () => !done && this.ttsCurrentSource === src && requestId === this.speechRequestId);
      src.start(0);
    });

    // 0. Zero-latency hit on memory cache
    if (this.neuralAudioCache.has(cacheKey)) {
      const cachedEntry = this.neuralAudioCache.get(cacheKey);
      const cachedBuf = cachedEntry && cachedEntry.buffer ? cachedEntry.buffer : cachedEntry;
      const cachedLabel = cachedEntry && cachedEntry.provider ? `${cachedEntry.provider}-cache` : 'omnivoice-cache';
      const played = await playDecodedBuffer(cachedBuf, cachedLabel);
      if (played && played.success) return played;
      if (requestId !== this.speechRequestId) return { success: false, reason: 'cancelled' };
    }

    // 1. Hit server neural TTS when configured OR explicitly selected as OmniVoice (unless user chose local browser voice)
    const effectiveProvider = options.provider || this.voiceProvider;
    const forceBrowser =
      Boolean(options.browserOnly) ||
      this.voicePreset === 'maya_local' ||
      effectiveProvider === 'browser';

    const explicitOmniVoice = effectiveProvider === 'omnivoice';
    const useNeuralNetworkFetch =
      !forceBrowser &&
      (explicitOmniVoice || options.forceNeural || this.neuralTtsAvailable === true) &&
      (explicitOmniVoice || this.ttsMode !== 'fast');

    if (useNeuralNetworkFetch) {
      try {
        this.ttsAbortController = new AbortController();
        const activeConfigured = this.providerStatus?.providers?.find((p) => p.id !== 'browser' && p.configured && !p.cooling_down && p.reachable !== false);
        const usingOmniVoice =
          explicitOmniVoice ||
          (effectiveProvider === 'auto' && activeConfigured?.id === 'omnivoice');
        const timeoutMs = usingOmniVoice ? 25000 : (this.neuralTtsAvailable === true ? 5200 : 1400);
        const raceTimer = setTimeout(() => {
          try { this.ttsAbortController?.abort(); } catch (e) {}
        }, timeoutMs);

        const endpoint =
          (this.activeStreamingProvider || spokenText.length > 140)
            ? '/api/voice/synthesize/stream'
            : '/api/voice/synthesize';

        const res = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-CSRFToken': window.csrfToken || '',
          },
          body: JSON.stringify({
            text: spokenText,
            preset: options.preset || this.voicePreset,
            provider: effectiveProvider,
            speed: typeof options.rate === 'number' ? options.rate : this.userSettings.rate,
            pitch: this.voicePitchLabel || 'mid',
            emotion: options.emotion || 'warm',
            display_language: this.displayLanguage,
            spoken_language: this.spokenLanguage,
            full_speech: Boolean(options.fullSpeech),
          }),
          signal: this.ttsAbortController.signal,
        });
        clearTimeout(raceTimer);

        if (requestId !== this.speechRequestId) {
          return { success: false, reason: 'aborted' };
        }

        const ct = (res.headers.get('content-type') || '').toLowerCase();
        const headerProvider = res.headers.get('x-tts-provider') || 'omnivoice';
        if (res.ok && ct.startsWith('audio/')) {
          this.neuralTtsAvailable = true;
          const arrayBuf = await res.arrayBuffer();
          if (requestId !== this.speechRequestId) {
            return { success: false, reason: 'aborted' };
          }
          const ctx = this.ensureTtsAudioContext();
          if (ctx) {
            const decoded = await ctx.decodeAudioData(arrayBuf.slice(0));
            if (requestId !== this.speechRequestId) {
              return { success: false, reason: 'aborted' };
            }
            if (this.neuralAudioCache.size > 40) {
              this.neuralAudioCache.delete(this.neuralAudioCache.keys().next().value);
            }
            this.neuralAudioCache.set(cacheKey, { buffer: decoded, provider: headerProvider });
            return await playDecodedBuffer(decoded, headerProvider);
          }
        } else if (res.ok && ct.includes('json')) {
          const fallbackMeta = await res.json().catch(() => null);
          if (fallbackMeta?.reason === 'provider_unavailable' && !explicitOmniVoice) {
            this.neuralTtsAvailable = false;
          }
          if (fallbackMeta?.tts_text) {
            options.ttsNormalizedText = fallbackMeta.tts_text;
            options.lang = fallbackMeta.tts_lang || options.lang;
          }
        }
      } catch (err) {
        if (requestId !== this.speechRequestId) {
          return { success: false, reason: 'aborted' };
        }
        // Gracefully fall straight through to instant browser SpeechSynthesis
      }
    }

    // 2. Clean Sentence-Chunked Browser SpeechSynthesis Fallback (natural pacing, no 15s cutoffs)
    const browserSpokenText = options.ttsNormalizedText || spokenText;
    const chunks =
      browserSpokenText.length > 180
        ? (browserSpokenText.match(/[^.!?।]+[.!?।]*/g) || [browserSpokenText]).map((c) => c.trim()).filter(Boolean)
        : [browserSpokenText];

    const emotion = options.emotion || 'warm';
    const baseRate = typeof options.rate === 'number' ? options.rate : this.userSettings.rate;
    const basePitch = typeof options.pitch === 'number' ? options.pitch : this.userSettings.pitch;
    const rateOffset = emotion === 'cheerful' ? 0.03 : emotion === 'calm' ? -0.04 : emotion === 'alert' ? 0.04 : emotion === 'apologetic' ? -0.03 : 0;
    const pitchOffset = emotion === 'cheerful' ? 0.02 : emotion === 'calm' ? -0.02 : emotion === 'apologetic' ? -0.02 : 0;
    const effectiveRate = Math.max(0.8, Math.min(1.25, baseRate + rateOffset));
    const effectivePitch = Math.max(0.88, Math.min(1.16, basePitch + pitchOffset));

    return new Promise((resolve) => {
      if (requestId !== this.speechRequestId) {
        resolve({ success: false, reason: 'aborted' });
        return;
      }
      if (!this.synthesis) {
        this.updateTranscript(options.displayText || spokenText);
        resolve({ success: false, reason: 'unsupported' });
        return;
      }

      try {
        if (this.synthesis.paused) this.synthesis.resume();
      } catch (e) {}

      let chunkIdx = 0;
      let finished = false;
      let safetyTimer = null;
      let pulseTimer = null;

      const finishAll = (reason = 'completed') => {
        if (finished) return;
        finished = true;
        clearTimeout(safetyTimer);
        clearInterval(pulseTimer);
        this.currentUtterance = null;
        this.broadcastAudioLevel(0);
        if (requestId !== this.speechRequestId) {
          resolve({ success: false, reason: 'cancelled' });
          return;
        }
        if (this.state === this.STATES.SPEAKING) {
          if (this.isContinuous && !this.isPaused) {
            this.setState(this.STATES.LISTENING, { message: 'Listening... Speak anytime' });
            this.startListening();
          } else if (this.isPaused) {
            this.setState(this.STATES.PAUSED);
          } else if (this.wakeWordEnabled && !this.isContinuous) {
            this.setState(this.STATES.WAKE_WORD_DETECTION);
          } else {
            this.setState(this.STATES.IDLE);
          }
        }
        window.dispatchEvent(new CustomEvent('maya:speech-end'));
        resolve({ success: reason === 'completed', provider: 'browser' });
      };

      const speakNextChunk = () => {
        if (requestId !== this.speechRequestId) {
          finishAll('cancelled');
          return;
        }
        if (chunkIdx >= chunks.length) {
          finishAll('completed');
          return;
        }
        const part = chunks[chunkIdx++];
        const utterance = new SpeechSynthesisUtterance(part);
        this.currentUtterance = utterance;

        const targetVoice = options.voice || this.getVoiceForText(part, options.lang || '');
        if (targetVoice) {
          utterance.voice = targetVoice;
          utterance.lang = options.lang || targetVoice.lang || 'en-IN';
        } else if (options.lang) {
          utterance.lang = options.lang;
        }
        utterance.rate = effectiveRate;
        utterance.pitch = effectivePitch;
        utterance.volume = 1.0;

        let started = false;
        let preStartTimer = null;

        utterance.onstart = () => {
          started = true;
          clearTimeout(preStartTimer);
          if (chunkIdx === 1) {
            this.setState(this.STATES.SPEAKING, { message: `Maya: "${(options.displayText || spokenText).slice(0, 48)}..."` });
            window.dispatchEvent(new CustomEvent('maya:speech-start', { detail: { text: part, provider: 'browser', emotion } }));
            let step = 0;
            pulseTimer = setInterval(() => {
              step += 0.35;
              this.broadcastAudioLevel(0.28 + Math.abs(Math.sin(step)) * 0.45);
            }, 60);
          }
          clearTimeout(safetyTimer);
          const words = part.split(/\s+/).length;
          safetyTimer = setTimeout(() => {
            if (chunkIdx < chunks.length) speakNextChunk();
            else finishAll('completed');
          }, Math.max(2500, Math.min(20000, (words / 1.9) * 1000 + 2000)));
        };

        utterance.onend = () => {
          clearTimeout(preStartTimer);
          clearTimeout(safetyTimer);
          if (chunkIdx < chunks.length && requestId === this.speechRequestId) {
            setTimeout(speakNextChunk, 65);
          } else {
            finishAll('completed');
          }
        };
        utterance.onerror = () => {
          clearTimeout(preStartTimer);
          clearTimeout(safetyTimer);
          finishAll('error');
        };

        try {
          this.synthesis.speak(utterance);
          // Mobile browsers (iOS Safari / Android) sometimes drop async speechSynthesis.speak() without firing onstart/onerror
          preStartTimer = setTimeout(() => {
            if (!started && !finished && requestId === this.speechRequestId) {
              try { this.synthesis.cancel(); } catch {}
              finishAll('completed');
            }
          }, 1600);
        } catch (err) {
          clearTimeout(preStartTimer);
          finishAll('error');
        }
      };

      speakNextChunk();
    });
  }

  clearLivePlaybackQueue() {
    this.nextPlayTime = 0;
    this.activeAudioNodes.forEach((node) => {
      try { node.stop(); } catch (e) {}
    });
    this.activeAudioNodes.clear();
    this.broadcastAudioLevel(0);
  }

  scheduleLivePcmAudio(base64Pcm, sampleRate = 24000) {
    try {
      const ctx = this.ensureTtsAudioContext();
      if (!ctx) return;

      const bin = atob(base64Pcm);
      const len = bin.length;
      const bytes = new Uint8Array(len);
      for (let i = 0; i < len; i++) bytes[i] = bin.charCodeAt(i);

      const int16 = new Int16Array(bytes.buffer);
      const float32 = new Float32Array(int16.length);
      let peak = 0;
      for (let i = 0; i < int16.length; i++) {
        const s = int16[i] / 32768;
        float32[i] = s;
        const abs = Math.abs(s);
        if (abs > peak) peak = abs;
      }
      this.broadcastAudioLevel(Math.min(1, peak * 1.4));

      const buffer = ctx.createBuffer(1, float32.length, sampleRate);
      buffer.copyToChannel(float32, 0);

      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.connect(ctx.destination);

      const now = ctx.currentTime;
      if (this.nextPlayTime < now) this.nextPlayTime = now + 0.02;
      src.start(this.nextPlayTime);
      this.nextPlayTime += buffer.duration;

      this.activeAudioNodes.add(src);
      src.onended = () => {
        this.activeAudioNodes.delete(src);
        if (this.activeAudioNodes.size === 0) {
          this.broadcastAudioLevel(0);
        }
      };
    } catch (e) {}
  }

  async startLiveDuplex() {
    if (this.isLiveDuplex) return;
    if (window.kmVoiceWsSupported === false) {
      window.showToast?.('Live Duplex streaming unavailable on serverless host — using Hands-Free Voice.', 'info');
      this.startContinuous();
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      window.showToast?.('Live microphone requires a modern browser over HTTPS or localhost.', 'warning');
      return;
    }

    this.stopListening();
    this.cancelSpeech();

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${window.location.host}/ws/voice`);
    this.liveWs = ws;
    this.isLiveDuplex = true;
    this.setState(this.STATES.LIVE, { message: 'Connecting Live Duplex voice...' });

    ws.onopen = () => {
      ws.send(JSON.stringify({ type: 'start_live', deep: this.deepMode }));
    };

    ws.onmessage = async (event) => {
      let msg = {};
      try { msg = JSON.parse(event.data); } catch { return; }

      if (msg.type === 'live_unavailable') {
        window.showToast?.('Live Duplex needs a Gemini key — switching to Hands-Free Hybrid Voice!', 'info');
        this.stopLiveDuplex();
        this.startContinuous();
        return;
      }

      if (msg.type === 'live_ready') {
        this.setState(this.STATES.LIVE, { message: 'Live Duplex active — speak anytime!' });
        await this.startLiveMicCapture();
        return;
      }

      if (msg.type === 'audio' && msg.data) {
        this.scheduleLivePcmAudio(msg.data, 24000);
        return;
      }

      if (msg.type === 'interrupted') {
        this.clearLivePlaybackQueue();
        return;
      }

      if (msg.type === 'input_transcript' && msg.text) {
        this.updateDialogueCards(msg.text, null);
        return;
      }

      if (msg.type === 'output_transcript' && msg.text) {
        this.updateDialogueCards(null, msg.text);
        return;
      }

      if (msg.type === 'ui_event' && msg.ui_event) {
        if (window.jarvisActions) window.jarvisActions.handleAction(msg.ui_event);
        else window.dispatchEvent(new CustomEvent('jarvis-action-event', { detail: msg.ui_event }));
        return;
      }

      if (msg.type === 'tool_result' && msg.result) {
        if (msg.result.rich_card) {
          window.dispatchEvent(new CustomEvent('maya:rich-result', { detail: msg.result }));
        }
        return;
      }

      if (msg.type === 'live_error' && msg.error) {
        window.showToast?.(`Live error: ${msg.error}`, 'warning');
      }

      if (msg.type === 'live_closed' && this.isLiveDuplex) {
        this.stopLiveDuplex();
      }
    };

    ws.onerror = () => {
      if (this.isLiveDuplex) {
        this.stopLiveDuplex();
      }
    };
  }

  async startLiveMicCapture() {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        }
      });
      this.liveMicStream = stream;

      const AC = window.AudioContext || window.webkitAudioContext;
      const audioCtx = new AC({ sampleRate: 16000 });
      this.liveAudioCtx = audioCtx;
      const source = audioCtx.createMediaStreamSource(stream);
      this.liveSource = source;

      const processor = audioCtx.createScriptProcessor(2048, 1, 1);
      this.liveProcessor = processor;

      processor.onaudioprocess = (ev) => {
        if (!this.isLiveDuplex || !this.liveWs || this.liveWs.readyState !== WebSocket.OPEN) return;
        const input = ev.inputBuffer.getChannelData(0);
        const targetRate = 16000;
        const ratio = audioCtx.sampleRate / targetRate;
        const outLen = Math.floor(input.length / ratio);
        const int16 = new Int16Array(outLen);
        let peak = 0;

        for (let i = 0; i < outLen; i++) {
          const s = Math.max(-1, Math.min(1, input[Math.floor(i * ratio)] || 0));
          int16[i] = s < 0 ? s * 0x8000 : s * 0x7FFF;
          const abs = Math.abs(s);
          if (abs > peak) peak = abs;
        }

        if (this.activeAudioNodes.size === 0) {
          this.broadcastAudioLevel(Math.min(1, peak * 1.8));
        }

        const bytes = new Uint8Array(int16.buffer);
        let bin = '';
        for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
        this.liveWs.send(JSON.stringify({
          type: 'audio',
          data: btoa(bin),
          mimeType: 'audio/pcm;rate=16000',
        }));
      };

      source.connect(processor);
      processor.connect(audioCtx.destination);
    } catch (err) {
      window.showToast?.('Could not access microphone for Live Duplex.', 'warning');
      this.stopLiveDuplex();
    }
  }

  stopLiveDuplex() {
    this.isLiveDuplex = false;
    this.clearLivePlaybackQueue();
    if (this.liveProcessor) {
      try { this.liveProcessor.disconnect(); } catch (e) {}
      this.liveProcessor = null;
    }
    if (this.liveSource) {
      try { this.liveSource.disconnect(); } catch (e) {}
      this.liveSource = null;
    }
    if (this.liveAudioCtx) {
      try { this.liveAudioCtx.close(); } catch (e) {}
      this.liveAudioCtx = null;
    }
    if (this.liveMicStream) {
      this.liveMicStream.getTracks().forEach((t) => t.stop());
      this.liveMicStream = null;
    }
    if (this.liveWs) {
      try {
        if (this.liveWs.readyState === WebSocket.OPEN) {
          this.liveWs.send(JSON.stringify({ type: 'stop_live' }));
        }
        this.liveWs.close();
      } catch (e) {}
      this.liveWs = null;
    }
    if (this.state === this.STATES.LIVE) {
      this.setState(this.STATES.IDLE);
    }
  }

  toggleLiveDuplex() {
    if (this.isLiveDuplex) this.stopLiveDuplex();
    else this.startLiveDuplex();
  }

  async analyzeImageFile(file) {
    if (!file) return;
    try {
      this.setState(this.STATES.REASONING, { message: 'Analyzing kitchen photo with Maya Vision...' });
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });

      const base64 = await new Promise((resolve) => {
        const img = new Image();
        img.onload = () => {
          const maxDim = 1024;
          const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(img.width * scale));
          canvas.height = Math.max(1, Math.round(img.height * scale));
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          const jpeg = canvas.toDataURL('image/jpeg', 0.85);
          resolve(jpeg.replace(/^data:[^;]+;base64,/, ''));
        };
        img.onerror = () => resolve(String(dataUrl).replace(/^data:[^;]+;base64,/, ''));
        img.src = String(dataUrl);
      });

      if (this.isLiveDuplex && this.liveWs && this.liveWs.readyState === WebSocket.OPEN) {
        this.liveWs.send(JSON.stringify({ type: 'video', data: base64, mimeType: 'image/jpeg' }));
        this.liveWs.send(JSON.stringify({ type: 'text', text: 'What did I just show you in my kitchen camera?' }));
        window.showToast?.('📸 Sent photo to active Live Maya stream!', 'success');
        this.setState(this.STATES.LIVE);
        return;
      }

      const res = await fetch('/api/voice/vision', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          image_base64: base64,
          mime_type: 'image/jpeg',
          prompt: 'Identify these kitchen ingredients, groceries, or dish and tell me freshness & recipe options.',
        }),
      });
      const data = await res.json();
      const reply = data.response || data.error || 'Finished analyzing image.';
      this.updateTranscript(reply);
      window.dispatchEvent(new CustomEvent('maya:rich-result', { detail: data }));
      await this.speak(reply);
    } catch (e) {
      this.setState(this.STATES.IDLE);
      window.showToast?.('Could not analyze photo.', 'warning');
    }
  }

  cancelSpeech() {
    this.speechRequestId++;
    if (this.ttsAbortController) {
      try { this.ttsAbortController.abort(); } catch (e) {}
      this.ttsAbortController = null;
    }
    if (this.ttsCurrentSource) {
      try { this.ttsCurrentSource.stop(); } catch (e) {}
      this.ttsCurrentSource = null;
    }
    this.clearLivePlaybackQueue();
    if (this.synthesis) {
      try {
        this.synthesis.cancel();
      } catch (e) {}
    }
    this.currentUtterance = null;
    if (this.currentAudio) {
      try {
        this.currentAudio.pause();
        this.currentAudio.src = '';
      } catch (e) {}
      this.currentAudio = null;
    }
    if (this.currentObjectUrl) {
      try { URL.revokeObjectURL(this.currentObjectUrl); } catch (e) {}
      this.currentObjectUrl = null;
    }
    clearTimeout(this.wakeCommandTimer);
    this.broadcastAudioLevel(0);
  }

  interrupt() {
    console.debug('[MayaVoice] Barge-in interruption triggered.');
    clearTimeout(this.silenceTimer);
    this.fallbackCancelled = true;
    this.activeTurnId++; // Invalidate current turn so pending responses are discarded
    if (this.pendingWsRequests) {
      for (const [id, entry] of this.pendingWsRequests.entries()) {
        clearTimeout(entry.timer);
        entry.resolve(null);
        this.pendingWsRequests.delete(id);
      }
    }
    if (this.fastWs && this.fastWs.readyState === WebSocket.OPEN) {
      try { this.fastWs.send(JSON.stringify({ type: 'interrupt' })); } catch (e) {}
    }
    if (this.liveWs && this.liveWs.readyState === WebSocket.OPEN) {
      try { this.liveWs.send(JSON.stringify({ type: 'interrupt' })); } catch (e) {}
    }
    if (this.activeAbortController) {
      try { this.activeAbortController.abort(); } catch(e) {}
      this.activeAbortController = null;
    }
    this.cancelSpeech();
    this.lastSpokenText = '';
    this.emitConversationInterim('');
    window.dispatchEvent(new CustomEvent('maya:interrupted'));

    if (this.isLiveDuplex) {
      this.setState(this.STATES.LIVE, { message: 'Live Duplex active — speak anytime!' });
    } else if (this.isContinuous && !this.isPaused) {
      this.setState(this.STATES.LISTENING, { message: 'Listening... Speak anytime' });
      if (!this.isMicActive) this.startListening();
    } else if (this.isPaused) {
      this.setState(this.STATES.PAUSED);
    } else {
      this.setState(this.STATES.IDLE);
    }
  }

  // Alias for backward compatibility
  cancel() {
    this.cancelSpeech();
  }

  stopSpeaking() {
    this.interrupt();
  }

  // =========================================================
  // Resource Cleanup & SPA Route Lifecycle
  // =========================================================

  cleanup() {
    clearTimeout(this.silenceTimer);
    clearTimeout(this.restartDebounceTimer);
    if (this.pendingWsRequests) {
      for (const [id, entry] of this.pendingWsRequests.entries()) {
        clearTimeout(entry.timer);
        entry.resolve(null);
        this.pendingWsRequests.delete(id);
      }
    }
    this.stopLiveDuplex();
    if (this.fastWs) {
      try { this.fastWs.close(); } catch (e) {}
      this.fastWs = null;
    }
    this.cancelSpeech();
    this.stopListening();
    this.recognition = null;
  }

  async enableAutoVoiceOnEntry() {
    // Manual-start by default: never auto-start mic on page load or random page clicks
    if (!this.autoVoiceEnabled || sessionStorage.getItem('maya_manual_stop') === '1') {
      return;
    }
    if (sessionStorage.getItem('maya_continuous_active') === 'true') {
      this.startContinuous({ silent: true });
    }
  }

  bindWindowEvents() {
    window.addEventListener('beforeunload', () => this.cleanup());
    window.addEventListener('pagehide', () => this.cleanup());

    // Keep persistent fast WS connection warm
    this.ensureFastWs();

    // Global shortcut: Ctrl+Shift+M or Alt+M toggles voice immediately from anywhere
    window.addEventListener('keydown', (e) => {
      if ((e.altKey && e.key.toLowerCase() === 'm') || (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'm')) {
        e.preventDefault();
        if (!this.isContinuous) this.startContinuous();
        else this.handleMicButtonClick();
      }
    });

    // Keep voice & Live Duplex persistent across SPA transitions while re-binding page DOM controls
    window.addEventListener('km:pageloaded', () => {
      this.initDOM();
      this.populateSettingsVoices();
      this.syncUI(this.state, this.getDefaultStateMessage(this.state), {});
      if (this.isLiveDuplex && this.liveWs && this.liveWs.readyState === WebSocket.OPEN) {
        this.liveWs.send(JSON.stringify({ type: 'context_update', page: window.location.pathname }));
      }
    });

    // Voice stays idle until user clicks the orb or a mic/conversation button
  }

  // =========================================================
  // Foreground-Only Non-Overlapping Notification Announcements
  // =========================================================

  enqueueNotificationAnnouncement(payload) {
    if (!payload || !payload.notification_id) return false;
    if (!this._notificationSpeechQueue) this._notificationSpeechQueue = [];
    if (!this._announcedNotificationIds) this._announcedNotificationIds = new Set();

    const nId = String(payload.notification_id);
    if (this._announcedNotificationIds.has(nId)) return false;

    if (payload.maya_enabled === false || payload.maya_muted === true) {
      this._reportAnnouncementStatus(nId, 'skipped_muted', payload.preferred_language);
      return false;
    }
    if (document.visibilityState !== 'visible') {
      this._reportAnnouncementStatus(nId, 'skipped_inactive', payload.preferred_language);
      return false;
    }

    const langPref =
      payload.preferred_language === 'ta' ||
      payload.preferred_language === 'tanglish' ||
      payload.preferred_language === 'en'
        ? payload.preferred_language
        : this.spokenLanguage === 'ta' || this.spokenLanguage === 'tanglish'
        ? this.spokenLanguage
        : 'en';
    const text =
      (payload.texts && payload.texts[langPref]) || payload.text || payload.title || '';
    if (!text.trim()) return false;

    this._announcedNotificationIds.add(nId);
    this._notificationSpeechQueue.push({
      notificationId: nId,
      language: langPref,
      text: text.trim(),
    });
    void this.drainNotificationQueue();
    return true;
  }

  async drainNotificationQueue() {
    if (this._isSpeakingNotification) return;
    if (!this._notificationSpeechQueue || this._notificationSpeechQueue.length === 0) return;

    // Wait cleanly if Maya is actively speaking or listening to the user
    if (
      this.state === this.STATES.SPEAKING ||
      this.state === this.STATES.LISTENING ||
      this.state === this.STATES.PROCESSING
    ) {
      setTimeout(() => void this.drainNotificationQueue(), 1200);
      return;
    }

    this._isSpeakingNotification = true;
    while (this._notificationSpeechQueue.length > 0) {
      const item = this._notificationSpeechQueue.shift();
      if (!item) continue;
      if (document.visibilityState !== 'visible') {
        this._reportAnnouncementStatus(item.notificationId, 'skipped_inactive', item.language);
        continue;
      }
      try {
        this._suppressMicResume = true;
        const out = await this.speak(item.text, {
          alreadyAppended: true,
          notificationOnly: true,
          lang: item.language === 'ta' ? 'ta-IN' : 'en-IN',
        });
        if (out && out.success !== false) {
          this._reportAnnouncementStatus(item.notificationId, 'announced', item.language);
        } else {
          this._reportAnnouncementStatus(item.notificationId, 'failed', item.language);
        }
      } catch {
        this._reportAnnouncementStatus(item.notificationId, 'failed', item.language);
      } finally {
        this._suppressMicResume = false;
      }
    }
    this._isSpeakingNotification = false;
  }

  _reportAnnouncementStatus() {}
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

