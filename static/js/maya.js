/**
 * Maya AI 3.0 — Multimodal Agentic Voice Assistant Controller
 * Features:
 * 1. 9 Reactive Voice States + Real-time Canvas Audio Waveform
 * 2. Proactive Kitchen Briefing & Urgent Alert Badge
 * 3. Dual-Mode Voice Input: Browser STT + Studio AI Mic (Gemini 3.5 Transcribe)
 * 4. Studio Neural Voice (Gemini 3.8 Flash Lite TTS) + Seamless Web Speech Fallback
 * 5. Hands-Free Continuous Conversation & "Hey Maya" Wake Word
 * 6. Multimodal Camera/Photo Analysis inside Maya
 * 7. Inline Rich Cards (Recipes, Health Verdicts, Pantry, Cart, Insights) & Action Badges
 * 8. Live Countdown Cooking Timers with Audio Chime + Live Page UI Sync
 */

class MayaAssistantController {
  constructor() {
    this.state = "IDLE";
    this.currentLanguage = localStorage.getItem("maya_lang") || "en";
    this.wakeWordEnabled = localStorage.getItem("maya_ww_enabled") === "true";
    this.strictWakePhrase = localStorage.getItem("maya_ww_strict") === "true";
    this.neuralVoiceEnabled = localStorage.getItem("maya_neural_voice") !== "false";
    this.handsFreeEnabled = localStorage.getItem("maya_hands_free") === "true";
    this.privacyMode = localStorage.getItem("maya_privacy_mode") === "true";
    this.speechRate = Math.min(1.5, Math.max(0.7, Number(localStorage.getItem("maya_speech_rate") || 1.02)));
    this.speechVolume = Math.min(1.0, Math.max(0.1, Number(localStorage.getItem("maya_speech_volume") || 1.0)));
    this.activeDrawer = null; // 'settings' | 'history' | 'diag' | null
    this.lastSpokenText = "";
    this.isOpen = false;
    this.briefingLoaded = false;
    this.aiCapabilities = { ai_powered: false, tts_available: false, transcribe_available: false };
    this.urgentCount = 0;

    // Pipeline synchronization & deduplication state
    this.isStartingCommandRec = false;
    this.isDispatching = false;
    this.lastDispatchedText = "";
    this.lastDispatchedAt = 0;
    this.gestureArmed = false;

    // Developer Diagnostics Telemetry (no tokens, passwords, or keys ever stored)
    this.isDeveloperMode =
      window.location.search.includes("maya_debug=1") ||
      ["localhost", "127.0.0.1", "0.0.0.0"].includes(window.location.hostname) ||
      localStorage.getItem("maya_dev_diag") === "true";
    this.diag = {
      sttStatus: "IDLE",
      currentTranscript: "",
      aiStatus: "IDLE",
      detectedLanguage: this.currentLanguage,
      detectedIntent: "none",
      selectedAction: "none",
      actionResult: "none",
      ttsStatus: "IDLE",
      lastError: "",
    };
    this.diagEvents = [];
    this._onSpeechComplete = null;
    this._ttsWatchdog = null;

    this.activeRecognition = null;
    this.currentUtterance = null;
    this.currentAudio = null;
    this.ttsAbortController = null;
    this.selectedVoice = null;
    this.animationFrameId = null;

    // Studio AI Mic (MediaRecorder) state
    this.mediaRecorder = null;
    this.recordedChunks = [];
    this.recordingStream = null;
    this.recordingStopTimer = null;
    this.isRecordingStudio = false;

    // Multimodal photo attachment state
    this.pendingImageBase64 = null;

    // Active kitchen timers
    this.timers = [];
    this.timerInterval = null;
    this.nextTimerId = 1;

    this.stateDescriptions = {
      IDLE: { en: "Tap wave, speak, or snap a photo", ta: "அலையைத் தொடவும் அல்லது பேசவும்" },
      WAKE_WORD_LISTENING: { en: "Listening for 'Hey Maya'...", ta: "'Hey Maya' என அழைக்க காத்திருக்கிறது..." },
      ACTIVATED: { en: "Listening to you...", ta: "நான் கேட்கிறேன்..." },
      USER_SPEAKING: { en: "Listening...", ta: "கேட்கிறது..." },
      PROCESSING: { en: "Thinking & running kitchen tools...", ta: "செயலாக்குகிறது..." },
      MAYA_SPEAKING: { en: "Speaking...", ta: "பதிலளிக்கிறது..." },
      INTERRUPTED: { en: "Stopped", ta: "நிறுத்தப்பட்டது" },
      ERROR: { en: "Could not complete request", ta: "பிழை ஏற்பட்டது" },
      OFFLINE: { en: "Assistant offline", ta: "ஆஃப்லைனில் உள்ளது" },
    };

    this._initDom();
    this._initVoices();
    this._bindEvents();
    this._startWaveformRenderer();
    this._loadBriefing(false);

    if (this.wakeWordEnabled) {
      setTimeout(() => {
        this._armWakeWordOnLoad();
      }, 650);
    } else if (localStorage.getItem("maya_ww_enabled") === null) {
      setTimeout(() => {
        this._maybeAutoArmGrantedMic();
      }, 800);
    }
  }

  _initDom() {
    if (document.getElementById("mayaFloatingContainer")) return;

    const container = document.createElement("div");
    container.id = "mayaFloatingContainer";
    container.className = "state-idle";
    container.innerHTML = `
      <!-- Floating Waveform Trigger Button -->
      <button class="maya-trigger-btn" id="mayaTriggerBtn" aria-label="Open Maya Voice Assistant" title="Maya AI 3.0 (Alt+M)">
        <div class="maya-btn-waveform">
          <span class="m-bar m-bar-1"></span>
          <span class="m-bar m-bar-2"></span>
          <span class="m-bar m-bar-3"></span>
          <span class="m-bar m-bar-4"></span>
          <span class="m-bar m-bar-5"></span>
        </div>
        <span class="maya-trigger-badge" id="mayaTriggerBadge" aria-hidden="true"></span>
      </button>

      <!-- Glassmorphism Assistant Window -->
      <div class="maya-window" id="mayaWindow" role="dialog" aria-label="Maya AI 3.0 Assistant">
        <!-- Header -->
        <div class="maya-header">
          <div class="maya-title-wrap">
            <span class="maya-title-name">Maya AI</span>
            <span class="maya-badge">3.0</span>
            <span class="maya-engine-pill is-local" id="mayaAiModePill" title="Active Hybrid AI Mode">Offline Ready</span>
          </div>
          <div class="maya-header-controls">
            ${this.isDeveloperMode ? `<button class="maya-icon-btn" id="mayaDiagBtn" title="Developer Diagnostics" aria-label="Maya Diagnostics" style="font-size:10px;font-weight:800;">DBG</button>` : ""}
            <button class="maya-icon-btn" id="mayaHistoryBtn" title="Command History" aria-label="Command History">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
            </button>
            <button class="maya-icon-btn" id="mayaSettingsBtn" title="Voice & Privacy Settings" aria-label="Voice Settings">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
            </button>
            <button class="maya-icon-btn" id="mayaBriefBtn" title="Kitchen Briefing" aria-label="Kitchen Briefing">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2l2.4 7.2L22 12l-7.6 2.8L12 22l-2.4-7.2L2 12l7.6-2.8z"/></svg>
            </button>
            <button class="maya-icon-btn" id="mayaClearBtn" title="Clear Conversation" aria-label="Clear Conversation">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18m-2 0v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
            </button>
            <button class="maya-icon-btn" id="mayaStopBtn" title="Stop Speaking" aria-label="Stop Speaking">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>
            </button>
            <button class="maya-icon-btn" id="mayaCloseBtn" title="Close" aria-label="Close Assistant">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
            </button>
          </div>
        </div>

        <!-- Active Cooking Timers Bar -->
        <div class="maya-active-timers" id="mayaActiveTimers"></div>

        <!-- Waveform Assistant Arena -->
        <div class="maya-waveform-section">
          <div class="maya-waveform-stage" id="mayaMainOrb" role="button" aria-label="Audio Waveform - Click to speak" title="Click to speak">
            <div class="maya-wave-ambient-glow"></div>
            <div class="maya-center-orb" aria-hidden="true">
              <span class="maya-orb-ring-outer"></span>
              <span class="maya-orb-ring-inner"></span>
              <span class="maya-orb-core"></span>
            </div>
            <canvas id="mayaWaveformCanvas" width="360" height="82"></canvas>
            <div class="maya-waveform-hint">
              <span class="mwh-pulse"></span>
              <span class="mwh-label">Live Voice</span>
            </div>
          </div>
          <div class="maya-status-text" id="mayaStatusText">Tap wave, speak, or snap a photo</div>
          <div class="maya-intent-badge" id="mayaIntentBadge">Intent: Standby</div>
          <div class="maya-voice-action-row">
            <button type="button" class="maya-tap-speak-btn" id="mayaTapSpeakBtn" title="Instant Browser Voice">
              <div class="maya-btn-mini-wave">
                <span class="mbw-bar"></span>
                <span class="mbw-bar"></span>
                <span class="mbw-bar"></span>
              </div>
              <span id="mayaTapSpeakText">Tap to Speak</span>
            </button>
            <button type="button" class="maya-studio-mic-btn" id="mayaStudioMicBtn" title="Record audio for high-accuracy multilingual AI transcription (English, Tamil, Tanglish)">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="23"/></svg>
              <span id="mayaStudioMicText">Studio Mic</span>
            </button>
          </div>
        </div>

        <!-- Contextual Quick Command Chips -->
        <div class="maya-quick-chips" id="mayaQuickChips"></div>

        <!-- Voice Diagnostics & Recovery Strip -->
        <div class="maya-diag-strip">
          <span class="maya-diag-pill">
            <span class="maya-diag-dot" id="mayaMicDot"></span>
            <span id="mayaMicStatus">Mic: Ready</span>
          </span>
          <span id="mayaVoiceProviderStatus">Speech: Auto</span>
        </div>
        <div class="maya-recovery-hint" id="mayaRecoveryHint"></div>

        <!-- Collapsible Settings & History Drawer -->
        <div class="maya-settings-panel" id="mayaSettingsPanel"></div>

        <!-- Conversation Transcript Area -->
        <div class="maya-transcript-area" id="mayaTranscriptArea">
          <div class="maya-msg maya-msg-assistant">
            Hello! I am Maya AI 3.0. Ask me to manage your pantry, check food safety, cook rescue meals, set timers, or snap a photo of any ingredient.
          </div>
        </div>

        <!-- Photo Attachment Preview Bar -->
        <div class="maya-photo-preview" id="mayaPhotoPreview">
          <div class="maya-photo-preview-left">
            <img id="mayaPhotoThumb" alt="Attached food photo" />
            <span>Photo ready — ask Maya or tap Send</span>
          </div>
          <button type="button" class="maya-timer-btn" id="mayaPhotoRemoveBtn" aria-label="Remove photo">Remove</button>
        </div>

        <!-- Interactive Input Bar with Camera / Photo Upload -->
        <form class="maya-text-form" id="mayaTextForm">
          <input type="file" id="mayaPhotoInput" accept="image/*" capture="environment" style="display:none" />
          <button type="button" class="maya-photo-btn" id="mayaPhotoBtn" title="Snap or upload food / label photo" aria-label="Attach food photo">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg>
          </button>
          <input type="text" class="maya-text-input" id="mayaTextInput" placeholder="Ask Maya anything in your kitchen..." autocomplete="off" />
          <button type="submit" class="maya-send-btn" title="Send message" aria-label="Send">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>
          </button>
        </form>

        <!-- Footer Controls -->
        <div class="maya-footer">
          <div class="maya-lang-toggle">
            <div class="maya-lang-opt ${this.currentLanguage === "en" ? "is-active" : ""}" data-lang="en">EN</div>
            <div class="maya-lang-opt ${this.currentLanguage === "ta" ? "is-active" : ""}" data-lang="ta">தமிழ்</div>
          </div>

          <div class="maya-toggles-group">
            <div class="maya-ww-wrap" id="mayaNeuralToggle" title="Use Studio Neural Voice">
              <div class="maya-switch ${this.neuralVoiceEnabled ? "is-on" : ""}" id="mayaNeuralSwitch">
                <div class="maya-switch-thumb"></div>
              </div>
              <span>HD Voice</span>
            </div>

            <div class="maya-ww-wrap" id="mayaHandsFreeToggle" title="Auto-listen after Maya replies">
              <div class="maya-switch ${this.handsFreeEnabled ? "is-on" : ""}" id="mayaHandsFreeSwitch">
                <div class="maya-switch-thumb"></div>
              </div>
              <span>Auto</span>
            </div>

            <div class="maya-ww-wrap" id="mayaWwToggle" title="Continuous 'Hey Maya' Wake Word">
              <div class="maya-switch ${this.wakeWordEnabled ? "is-on" : ""}" id="mayaWwSwitch">
                <div class="maya-switch-thumb"></div>
              </div>
              <span>Hey Maya</span>
            </div>
          </div>
        </div>
      </div>
    `;

    document.body.appendChild(container);
    this._renderQuickChips(
      this.currentLanguage === "ta"
        ? ["எது காலாவதியாகிறது?", "என்ன சமைக்கலாம்?", "கார்ட் காட்டு", "5 நிமிட டைமர்"]
        : ["What's expiring soon?", "What can I cook?", "Is Maggi safe?", "Set 5 min timer"]
    );
  }

  _initVoices() {
    if (!("speechSynthesis" in window)) return;
    const loadVoices = () => {
      const voices = window.speechSynthesis.getVoices();
      if (!voices || voices.length === 0) return;

      if (this.currentLanguage === "ta") {
        this.selectedVoice = voices.find((v) => v.lang.startsWith("ta") || v.lang.includes("Tamil")) || null;
      } else {
        this.selectedVoice =
          voices.find(
            (v) =>
              v.lang.startsWith("en") &&
              ["female", "natural", "google uk english female", "zira", "hazel", "samantha", "jenny"].some((kw) =>
                v.name.toLowerCase().includes(kw)
              )
          ) ||
          voices.find((v) => v.lang.startsWith("en")) ||
          null;
      }
    };

    loadVoices();
    if (window.speechSynthesis.onvoiceschanged !== undefined) {
      window.speechSynthesis.onvoiceschanged = loadVoices;
    }
  }

  _bindEvents() {
    const triggerBtn = document.getElementById("mayaTriggerBtn");
    const mainOrb = document.getElementById("mayaMainOrb");
    const tapSpeakBtn = document.getElementById("mayaTapSpeakBtn");
    const studioMicBtn = document.getElementById("mayaStudioMicBtn");
    const closeBtn = document.getElementById("mayaCloseBtn");
    const clearBtn = document.getElementById("mayaClearBtn");
    const stopBtn = document.getElementById("mayaStopBtn");
    const briefBtn = document.getElementById("mayaBriefBtn");
    const settingsBtn = document.getElementById("mayaSettingsBtn");
    const historyBtn = document.getElementById("mayaHistoryBtn");
    const diagBtn = document.getElementById("mayaDiagBtn");
    const wwToggle = document.getElementById("mayaWwToggle");
    const neuralToggle = document.getElementById("mayaNeuralToggle");
    const handsFreeToggle = document.getElementById("mayaHandsFreeToggle");
    const textForm = document.getElementById("mayaTextForm");
    const textInput = document.getElementById("mayaTextInput");
    const photoBtn = document.getElementById("mayaPhotoBtn");
    const photoInput = document.getElementById("mayaPhotoInput");
    const photoRemoveBtn = document.getElementById("mayaPhotoRemoveBtn");

    triggerBtn.addEventListener("click", () => this.toggleWindow());
    mainOrb.addEventListener("click", () => this.startListeningUserCommand());
    tapSpeakBtn.addEventListener("click", () => this.startListeningUserCommand());
    studioMicBtn.addEventListener("click", () => this.toggleStudioRecording());
    closeBtn.addEventListener("click", () => this.closeWindow());
    clearBtn.addEventListener("click", () => this.clearHistory());
    stopBtn.addEventListener("click", () => this.interruptSpeech());
    briefBtn.addEventListener("click", () => this._loadBriefing(true));
    if (settingsBtn) settingsBtn.addEventListener("click", () => this._toggleDrawer("settings"));
    if (historyBtn) historyBtn.addEventListener("click", () => this._toggleDrawer("history"));
    if (diagBtn) diagBtn.addEventListener("click", () => this._toggleDrawer("diag"));

    textForm.addEventListener("submit", (e) => {
      e.preventDefault();
      const val = textInput.value.trim();
      if (val || this.pendingImageBase64) {
        textInput.value = "";
        this._dispatchUserQuery(val);
      }
    });

    photoBtn.addEventListener("click", () => photoInput.click());
    photoInput.addEventListener("change", (e) => {
      const file = e.target.files?.[0];
      if (file) this._handlePhotoFile(file);
      photoInput.value = "";
    });
    photoRemoveBtn.addEventListener("click", () => this._clearPendingPhoto());

    wwToggle.addEventListener("click", () => this.enableWakeWord(!this.wakeWordEnabled));
    neuralToggle.addEventListener("click", () => {
      this.neuralVoiceEnabled = !this.neuralVoiceEnabled;
      localStorage.setItem("maya_neural_voice", this.neuralVoiceEnabled ? "true" : "false");
      document.getElementById("mayaNeuralSwitch")?.classList.toggle("is-on", this.neuralVoiceEnabled);
    });
    handsFreeToggle.addEventListener("click", () => {
      this.handsFreeEnabled = !this.handsFreeEnabled;
      localStorage.setItem("maya_hands_free", this.handsFreeEnabled ? "true" : "false");
      document.getElementById("mayaHandsFreeSwitch")?.classList.toggle("is-on", this.handsFreeEnabled);
    });

    document.querySelectorAll("#mayaFloatingContainer .maya-lang-opt").forEach((opt) => {
      opt.addEventListener("click", (e) => {
        const lang = e.currentTarget.dataset.lang;
        this.setLanguage(lang);
      });
    });

    document.addEventListener("keydown", (e) => {
      if (e.altKey && (e.key === "m" || e.key === "M")) {
        e.preventDefault();
        this.toggleWindow();
        if (this.isOpen) {
          this.startListeningUserCommand();
        }
      }
    });

    if (window.mayaWakeWord) {
      window.mayaWakeWord.onActivated((payload) => {
        const trailing = typeof payload === "string" ? "" : (payload?.trailingCommand || "");
        this.diag.currentTranscript = typeof payload === "string" ? payload : (payload?.transcript || "");
        this._logDiag("WAKE", `Triggered (${trailing ? `command="${trailing}"` : "awaiting command"})`);
        this.openWindow();
        if (trailing) {
          const tLower = trailing.toLowerCase();
          if (tLower === "stop listening" || tLower === "disable wake word") {
            this.enableWakeWord(false);
            this._appendTranscriptMessage("Voice wake-word listening stopped.", "assistant");
            return;
          }
          if (tLower === "stop" || tLower === "stop maya") {
            this.interruptSpeech(true);
            this.setState("INTERRUPTED", "Maya paused");
            setTimeout(() => {
              this.setState(this.wakeWordEnabled ? "WAKE_WORD_LISTENING" : "IDLE");
            }, 600);
            return;
          }
          window.mayaWakeWord.pause("PAUSED_COMMAND");
          this.setState("PROCESSING");
          this._dispatchUserQuery(trailing);
          return;
        }
        // Section 1 flow (Steps 5-7): Speak prompt greeting, then open command STT cleanly
        this.diag.detectedIntent = "WAKE_GREETING";
        const badge = document.getElementById("mayaIntentBadge");
        if (badge) badge.textContent = "Intent: WAKE_WORD";
        const greetEn = "Yes, I'm listening. How can I help?";
        const greetText = this.currentLanguage === "ta"
          ? "வணக்கம்! நான் கேட்கிறேன். எப்படி உதவலாம்?"
          : greetEn;
        this._appendTranscriptMessage(greetText, "assistant");
        this.setState("ACTIVATED", greetText);
        this.speakText(greetText, greetEn, false, () => {
          if (this.isOpen) {
            this.startListeningUserCommand();
          }
        });
      });

      window.mayaWakeWord.onStatusChange((st) => {
        this._updateDiagnostics(st.reason);
      });

      if (typeof window.mayaWakeWord.onDiagnostic === "function") {
        window.mayaWakeWord.onDiagnostic((ev) => {
          this._logDiag(ev.stage || "WAKE_WORD", ev.message || "");
        });
      }
    }

    if (window.mayaAudio) {
      window.mayaAudio.on("onError", (msg) => {
        this.diag.lastError = msg;
        this._logDiag("MIC_ERR", msg);
        this.setState("ERROR", msg);
        this._updateDiagnostics("mic_error", msg);
      });
      window.mayaAudio.on("onPermissionChange", (perm) => {
        this._logDiag("MIC_PERM", `Permission state -> ${perm}`);
        this._updateDiagnostics("perm_change");
      });
      window.mayaAudio.on("onDiagnostic", (ev) => {
        this._logDiag(ev.stage || "MIC", ev.message || "");
      });
    }

    window.addEventListener("beforeunload", () => {
      this._cleanupResources();
    });

    this._updateDiagnostics("init");
  }

  async _loadBriefing(announceInChat = false) {
    try {
      const res = await fetch(`/api/maya/briefing?lang=${encodeURIComponent(this.currentLanguage)}`);
      if (!res.ok) return;
      const data = await res.json();
      this.aiCapabilities = {
        ai_powered: Boolean(data.ai_powered),
        tts_available: Boolean(data.tts_available),
        transcribe_available: Boolean(data.transcribe_available),
      };
      this.urgentCount = Number(data.urgent_count || 0);
      this._updateTriggerBadge();
      this._refreshAiModeBadge(data.ai_powered ? "online_cloud" : "offline_deterministic", data.model);
      fetch(`/api/ai/health?privacy_mode=${this.privacyMode ? "1" : "0"}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((h) => {
          if (h && h.activeMode) {
            this._refreshAiModeBadge(h.activeMode, h.activeProvider);
          }
        })
        .catch(() => {});

      const studioBtn = document.getElementById("mayaStudioMicBtn");
      if (studioBtn) {
        studioBtn.style.display =
          !this.privacyMode && this.aiCapabilities.transcribe_available && typeof MediaRecorder !== "undefined"
            ? "inline-flex"
            : "none";
      }
      this._updateDiagnostics("briefing");

      const prompts = data.quick_prompts || data.starter_prompts;
      if (Array.isArray(prompts) && prompts.length > 0) {
        this._renderQuickChips(prompts);
      }

      const greetingText = data.headline || data.greeting;
      if (announceInChat && greetingText) {
        this._appendTranscriptMessage(greetingText, "assistant");
        if (this.isOpen) {
          this.speakText(greetingText, greetingText, false);
        }
      } else if (!this.briefingLoaded && greetingText) {
        this.briefingLoaded = true;
        const area = document.getElementById("mayaTranscriptArea");
        if (area && area.children.length === 1) {
          area.children[0].textContent = greetingText;
        }
      }
    } catch {
      // Non-fatal
    }
  }

  _updateTriggerBadge() {
    const badge = document.getElementById("mayaTriggerBadge");
    if (!badge) return;
    const runningTimers = this.timers.filter((t) => !t.paused && t.remaining > 0);
    if (runningTimers.length > 0) {
      const soonest = Math.min(...runningTimers.map((t) => t.remaining));
      const m = Math.floor(soonest / 60);
      const s = soonest % 60;
      badge.textContent = m > 0 ? `${m}m` : `${s}s`;
      badge.className = "maya-trigger-badge is-visible is-timer";
    } else if (this.urgentCount > 0) {
      badge.textContent = String(this.urgentCount > 9 ? "9+" : this.urgentCount);
      badge.className = "maya-trigger-badge is-visible";
    } else {
      badge.textContent = "";
      badge.className = "maya-trigger-badge";
    }
  }

  _renderQuickChips(prompts) {
    const bar = document.getElementById("mayaQuickChips");
    if (!bar) return;
    bar.innerHTML = "";
    (prompts || []).slice(0, 5).forEach((text) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "maya-chip-btn";
      btn.textContent = text;
      btn.addEventListener("click", () => {
        this._dispatchUserQuery(text);
      });
      bar.appendChild(btn);
    });
  }

  setState(newState, customStatus = null) {
    this.state = newState;
    const container = document.getElementById("mayaFloatingContainer");
    const statusText = document.getElementById("mayaStatusText");
    if (container) container.className = `state-${newState.toLowerCase()}`;
    if (statusText) {
      const descObj = this.stateDescriptions[newState] || { en: newState, ta: newState };
      statusText.textContent = customStatus || (this.currentLanguage === "ta" ? descObj.ta : descObj.en);
    }
  }

  toggleWindow() {
    if (this.isOpen) this.closeWindow();
    else this.openWindow();
  }

  openPanel() {
    this.openWindow();
  }

  openWindow() {
    this.isOpen = true;
    const win = document.getElementById("mayaWindow");
    if (win) win.classList.add("is-open");
    this._loadBriefing(false);
    this._updateDiagnostics("open");
  }

  closeWindow() {
    this.isOpen = false;
    const win = document.getElementById("mayaWindow");
    if (win) win.classList.remove("is-open");
    this.interruptSpeech();
    if (this.isRecordingStudio) this._stopStudioRecording(true);
    this.setState(this.wakeWordEnabled ? "WAKE_WORD_LISTENING" : "IDLE");
  }

  setLanguage(lang) {
    this.currentLanguage = lang;
    localStorage.setItem("maya_lang", lang);
    document.querySelectorAll("#mayaFloatingContainer .maya-lang-opt").forEach((opt) => {
      opt.classList.toggle("is-active", opt.dataset.lang === lang);
    });
    this._initVoices();
    this.setState(this.state);
    this._loadBriefing(false);
  }

  async _maybeAutoArmGrantedMic() {
    if (!window.mayaWakeWord || !navigator.permissions || !navigator.permissions.query) return;
    try {
      const status = await navigator.permissions.query({ name: "microphone" });
      if (status.state === "granted" && !this.wakeWordEnabled) {
        this.wakeWordEnabled = true;
        localStorage.setItem("maya_ww_enabled", "true");
        document.getElementById("mayaWwSwitch")?.classList.add("is-on");
        this._armWakeWordOnLoad();
      }
    } catch {}
  }

  async _armWakeWordOnLoad() {
    if (!this.wakeWordEnabled || !window.mayaWakeWord) return;
    const started = await window.mayaWakeWord.start();
    if (started) {
      this.setState("WAKE_WORD_LISTENING");
      return;
    }
    // Browser requires a user gesture after page refresh before opening microphone
    if (!this.gestureArmed) {
      this.gestureArmed = true;
      this._updateDiagnostics("needs_gesture", "Tap page or Speak button to resume 'Hey Maya' after reload.");
      const resumeOnce = async () => {
        document.removeEventListener("pointerdown", resumeOnce, true);
        document.removeEventListener("keydown", resumeOnce, true);
        this.gestureArmed = false;
        if (this.wakeWordEnabled && window.mayaWakeWord && !window.mayaWakeWord.isListening) {
          const ok = await window.mayaWakeWord.start();
          if (ok) {
            this.setState("WAKE_WORD_LISTENING");
            this._updateDiagnostics("active", "");
          }
        }
      };
      document.addEventListener("pointerdown", resumeOnce, true);
      document.addEventListener("keydown", resumeOnce, true);
    }
  }

  async enableWakeWord(enable) {
    this.wakeWordEnabled = enable;
    localStorage.setItem("maya_ww_enabled", enable ? "true" : "false");
    document.getElementById("mayaWwSwitch")?.classList.toggle("is-on", enable);

    if (enable) {
      if (window.mayaWakeWord) {
        const started = await window.mayaWakeWord.start();
        if (started) {
          this.setState("WAKE_WORD_LISTENING");
          this._updateDiagnostics("active", "");
        } else {
          this.setState("ERROR", "Microphone permission required for 'Hey Maya'");
        }
      }
    } else {
      if (window.mayaWakeWord) window.mayaWakeWord.stop();
      if (window.mayaAudio) window.mayaAudio.releaseMicrophone();
      this.setState("IDLE");
      this._updateDiagnostics("stopped", "");
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Voice Input Mode 1: Stable Browser SpeechRecognition (with Lock & Interlock)
  // ─────────────────────────────────────────────────────────────────────────

  async startListeningUserCommand() {
    if (this.isStartingCommandRec) return;
    this.isStartingCommandRec = true;

    try {
      this.interruptSpeech(true);
      if (this.isRecordingStudio) {
        this._stopStudioRecording(false);
        return;
      }

      if (window.mayaWakeWord && typeof window.mayaWakeWord.pauseAndWait === "function") {
        await window.mayaWakeWord.pauseAndWait("PAUSED_COMMAND", 340);
      } else if (window.mayaWakeWord) {
        window.mayaWakeWord.pause("PAUSED_COMMAND");
      }

      const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (!SpeechRec) {
        this.diag.sttStatus = "UNSUPPORTED";
        if (!this.privacyMode && this.aiCapabilities.transcribe_available && typeof MediaRecorder !== "undefined") {
          this.toggleStudioRecording();
          return;
        }
        const msg = "Speech recognition unavailable in this browser. Type your command below.";
        this.diag.lastError = msg;
        this._logDiag("STT", msg);
        this.setState("ERROR", msg);
        return;
      }

      try {
        if (window.mayaAudio) await window.mayaAudio.requestMicrophone();
      } catch (micErr) {
        this.diag.sttStatus = "MIC_BLOCKED";
        this.diag.lastError = micErr?.message || "Microphone access denied";
        this._logDiag("MIC", this.diag.lastError);
        this.setState("ERROR", "Microphone access denied. Please allow mic or type below.");
        return;
      }

      if (this.activeRecognition) {
        try { this.activeRecognition.abort(); } catch {}
        this.activeRecognition = null;
        await new Promise((r) => setTimeout(r, 180));
      }

      this.setState("USER_SPEAKING");
      this.diag.sttStatus = "LISTENING";
      this._logDiag("STT", `Listening (${this.currentLanguage === "ta" ? "ta-IN" : "en-US"})`);
      const tapBtn = document.getElementById("mayaTapSpeakText");
      if (tapBtn) tapBtn.textContent = "Listening...";

      const rec = new SpeechRec();
      rec.continuous = false;
      rec.interimResults = true;
      rec.maxAlternatives = 1;
      rec.lang = this.currentLanguage === "ta" ? "ta-IN" : "en-US";

      const finalChunks = [];
      const seenFinalIndices = new Set();

      rec.onresult = (e) => {
        let interim = "";
        for (let i = e.resultIndex; i < e.results.length; ++i) {
          const txt = (e.results[i][0]?.transcript || "").trim();
          if (!txt) continue;
          if (e.results[i].isFinal) {
            if (!seenFinalIndices.has(i)) {
              seenFinalIndices.add(i);
              finalChunks.push(txt);
            }
          } else {
            interim += (interim ? " " : "") + txt;
          }
        }
        const combinedFinal = finalChunks.join(" ").trim();
        const liveText = combinedFinal || interim;
        if (liveText) {
          this.diag.currentTranscript = liveText;
          const statusText = document.getElementById("mayaStatusText");
          if (statusText) statusText.textContent = `"${liveText}"`;
          this._renderLiveDiagIfOpen();
        }
      };

      rec.onerror = (e) => {
        this.diag.sttStatus = `ERROR (${e.error})`;
        if (tapBtn) tapBtn.textContent = "Tap to Speak";
        if (!this.wakeWordEnabled && window.mayaAudio) {
          window.mayaAudio.releaseMicrophone();
        }
        if (e.error !== "no-speech" && e.error !== "aborted") {
          const hint =
            e.error === "network"
              ? "Browser speech service unreachable. Type below or check connection."
              : `Speech recognition error: ${e.error}`;
          this.diag.lastError = hint;
          this._logDiag("STT_ERR", hint);
          this.setState("ERROR", hint);
          this._updateDiagnostics("stt_error", hint);
        } else {
          this.diag.sttStatus = "IDLE";
          this._logDiag("STT", `Ended (${e.error})`);
          this.setState(this.wakeWordEnabled ? "WAKE_WORD_LISTENING" : "IDLE");
        }
        if (this.wakeWordEnabled && window.mayaWakeWord) window.mayaWakeWord.resume();
      };

      rec.onend = () => {
        this.activeRecognition = null;
        this.diag.sttStatus = "IDLE";
        if (tapBtn) tapBtn.textContent = "Tap to Speak";
        if (!this.wakeWordEnabled && window.mayaAudio) {
          window.mayaAudio.releaseMicrophone();
        }
        const finalTranscript = finalChunks.join(" ").trim();
        if (finalTranscript) {
          this._logDiag("STT_FINAL", `"${finalTranscript}"`);
          this._dispatchUserQuery(finalTranscript);
        } else {
          if (this.wakeWordEnabled && window.mayaWakeWord) {
            window.mayaWakeWord.resume();
            this.setState("WAKE_WORD_LISTENING");
          } else {
            this.setState("IDLE");
          }
        }
      };

      this.activeRecognition = rec;
      try {
        rec.start();
      } catch (err) {
        this.activeRecognition = null;
        const msg = err?.message || "SpeechRecognition start blocked";
        this.diag.lastError = msg;
        this.diag.sttStatus = "START_FAILED";
        this._logDiag("STT_ERR", `${msg} — retrying once`);
        setTimeout(() => {
          try {
            const retryRec = new SpeechRec();
            retryRec.continuous = false;
            retryRec.interimResults = true;
            retryRec.lang = rec.lang;
            retryRec.onresult = rec.onresult;
            retryRec.onerror = rec.onerror;
            retryRec.onend = rec.onend;
            this.activeRecognition = retryRec;
            retryRec.start();
          } catch (retryErr) {
            this.activeRecognition = null;
            if (tapBtn) tapBtn.textContent = "Tap to Speak";
            this.setState("ERROR", "Voice input busy. Please tap again or type below.");
            if (this.wakeWordEnabled && window.mayaWakeWord) window.mayaWakeWord.resume();
          }
        }, 280);
      }
    } finally {
      this.isStartingCommandRec = false;
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Voice Input Mode 2: Studio AI Mic (MediaRecorder -> Gemini 3.5 Transcribe)
  // ─────────────────────────────────────────────────────────────────────────

  async toggleStudioRecording() {
    if (this.privacyMode) {
      this.setState("ERROR", "Studio AI Mic is disabled in Voice Privacy Mode.");
      return;
    }
    if (this.isRecordingStudio) {
      this._stopStudioRecording(false);
      return;
    }

    this.interruptSpeech();
    if (window.mayaWakeWord) window.mayaWakeWord.pause();

    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      this.setState("ERROR", "Audio recording not supported in this browser.");
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      this.recordingStream = stream;
      this.recordedChunks = [];
      const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
        ? "audio/webm;codecs=opus"
        : MediaRecorder.isTypeSupported("audio/webm")
        ? "audio/webm"
        : "audio/mp4";

      const recorder = new MediaRecorder(stream, { mimeType });
      this.mediaRecorder = recorder;
      this.isRecordingStudio = true;

      const btn = document.getElementById("mayaStudioMicBtn");
      const btnText = document.getElementById("mayaStudioMicText");
      if (btn) btn.classList.add("is-recording");
      if (btnText) btnText.textContent = "Stop & Send";
      this.setState("USER_SPEAKING", "Studio Mic recording... tap Stop when done");

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) this.recordedChunks.push(ev.data);
      };

      recorder.onstop = async () => {
        const cancelled = Boolean(recorder._mayaCancelled);
        this.isRecordingStudio = false;
        if (this.recordingStopTimer) {
          clearTimeout(this.recordingStopTimer);
          this.recordingStopTimer = null;
        }
        if (btn) btn.classList.remove("is-recording");
        if (btnText) btnText.textContent = "Studio Mic";
        if (this.recordingStream) {
          this.recordingStream.getTracks().forEach((t) => t.stop());
          this.recordingStream = null;
        }

        if (cancelled || this.recordedChunks.length === 0) {
          this.setState(this.wakeWordEnabled ? "WAKE_WORD_LISTENING" : "IDLE");
          return;
        }

        const blob = new Blob(this.recordedChunks, { type: mimeType.split(";")[0] });
        this.setState("PROCESSING", "Transcribing with Studio AI...");
        try {
          const base64 = await this._blobToBase64(blob);
          const res = await fetch("/api/maya/transcribe", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              audio: base64,
              mime_type: mimeType.split(";")[0],
              language: this.currentLanguage,
            }),
          });
          const data = await res.json();
          if (res.ok && data.text) {
            this._dispatchUserQuery(data.text);
          } else {
            this.setState("ERROR", data.error || "Could not transcribe audio.");
          }
        } catch {
          this.setState("ERROR", "Studio transcription failed. Try Tap to Speak.");
        }
      };

      recorder.start();
      // Auto-stop after 9 seconds for crisp voice commands
      this.recordingStopTimer = setTimeout(() => {
        if (this.isRecordingStudio) this._stopStudioRecording(false);
      }, 9000);
    } catch {
      this.setState("ERROR", "Microphone permission denied.");
    }
  }

  _stopStudioRecording(cancel = false) {
    if (this.mediaRecorder && this.mediaRecorder.state !== "inactive") {
      this.mediaRecorder._mayaCancelled = cancel;
      try { this.mediaRecorder.stop(); } catch {}
    }
  }

  _blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(String(reader.result || ""));
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Multimodal Photo Compression & Attachment
  // ─────────────────────────────────────────────────────────────────────────

  _handlePhotoFile(file) {
    const reader = new FileReader();
    reader.onload = (ev) => {
      const img = new Image();
      img.onload = () => {
        const maxDim = 960;
        let w = img.width;
        let h = img.height;
        if (w > maxDim || h > maxDim) {
          if (w > h) {
            h = Math.round((h * maxDim) / w);
            w = maxDim;
          } else {
            w = Math.round((w * maxDim) / h);
            h = maxDim;
          }
        }
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, w, h);
        this.pendingImageBase64 = canvas.toDataURL("image/jpeg", 0.82);

        const preview = document.getElementById("mayaPhotoPreview");
        const thumb = document.getElementById("mayaPhotoThumb");
        if (thumb) thumb.src = this.pendingImageBase64;
        if (preview) preview.classList.add("is-visible");
      };
      img.src = String(ev.target.result || "");
    };
    reader.readAsDataURL(file);
  }

  _clearPendingPhoto() {
    this.pendingImageBase64 = null;
    const preview = document.getElementById("mayaPhotoPreview");
    if (preview) preview.classList.remove("is-visible");
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Chat Dispatch & Rich Response Handling
  // ─────────────────────────────────────────────────────────────────────────

  async _dispatchUserQuery(text) {
    const cleanText = String(text || "").trim();
    const attachedImage = this.pendingImageBase64;
    if (!cleanText && !attachedImage) return;

    // Duplicate command prevention lock (prevents identical double submissions within 1.5s)
    const now = Date.now();
    if (this.isDispatching && cleanText && cleanText === this.lastDispatchedText) {
      this._logDiag("DEDUP", `Ignored duplicate in-flight command "${cleanText}"`);
      return;
    }
    if (cleanText && cleanText === this.lastDispatchedText && now - this.lastDispatchedAt < 1500 && !attachedImage) {
      this._logDiag("DEDUP", `Debounced rapid repeat "${cleanText}"`);
      return;
    }
    this.isDispatching = true;
    this.lastDispatchedText = cleanText;
    this.lastDispatchedAt = now;

    this._clearPendingPhoto();
    this.diag.currentTranscript = cleanText || "[Photo Attached]";
    this.diag.aiStatus = "PROCESSING";
    this._logDiag("AI_REQ", `"${cleanText || "photo"}"`);

    this.setState("PROCESSING");
    const tapBtn = document.getElementById("mayaTapSpeakText");
    if (tapBtn) tapBtn.textContent = "Thinking...";

    this._appendTranscriptMessage(cleanText || "Analyze this kitchen photo", "user", attachedImage);

    const csrfToken = window.csrfToken || document.querySelector('meta[name="csrf-token"]')?.content || "";

    try {
      const res = await fetch("/api/maya/chat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-CSRFToken": csrfToken,
        },
        body: JSON.stringify({
          text: cleanText,
          language: this.currentLanguage,
          page_context: window.location.pathname || "/kitchen",
          image: attachedImage,
          privacy_mode: this.privacyMode,
          source: "interactive",
          csrf_token: csrfToken,
        }),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || `HTTP ${res.status}`);
      }

      const data = await res.json();
      this.diag.aiStatus = data.engine || "DONE";
      this._handleApiResponse(data);
    } catch (err) {
      console.error("[Maya] API Error:", err);
      this.diag.aiStatus = "ERROR";
      this.diag.lastError = err?.message || "API request failed";
      this._logDiag("AI_ERR", this.diag.lastError);
      const errMsg =
        this.currentLanguage === "ta"
          ? "மன்னிக்கவும், பிழை ஏற்பட்டது. மீண்டும் முயற்சிக்கவும்."
          : "Sorry, I ran into an issue processing that request.";
      this.setState("ERROR");
      if (tapBtn) tapBtn.textContent = "Tap to Speak";
      this._appendTranscriptMessage(errMsg, "assistant");
      this.speakText(errMsg, "Sorry, an error occurred. Please try again.", false);
    } finally {
      this.isDispatching = false;
    }
  }

  _handleApiResponse(data) {
    const spoken = data.spoken_text || data.display_text || "";
    const spokenEn = data.spoken_text_en || spoken;
    const display = data.display_text || spoken;

    this.diag.detectedLanguage = data.detected_language || data.language || this.currentLanguage;
    this.diag.detectedIntent = data.detected_intent || data.engine || "UNKNOWN";
    this.diag.selectedAction = data.selected_action || (data.actions_executed && data.actions_executed[0]) || "none";
    this.diag.actionResult = data.action_result ? `${data.action_result.status}` : "ok";
    if (data.ai_mode) {
      this._refreshAiModeBadge(data.ai_mode, data.ai_provider);
    }
    const intentBadge = document.getElementById("mayaIntentBadge");
    if (intentBadge) {
      intentBadge.textContent = `Intent: ${this.diag.detectedIntent}`;
    }
    this._logDiag(
      "EXEC",
      `mode=${data.ai_mode || "auto"} lang=${this.diag.detectedLanguage} intent=${this.diag.detectedIntent} action=${this.diag.selectedAction}`
    );

    if (Array.isArray(data.actions_executed) && data.actions_executed.length > 0) {
      this._renderActionPills(data.actions_executed);
    }

    this._appendTranscriptMessage(display, "assistant");

    if (data.workflow) {
      this._renderWorkflowCard(data.workflow);
    }

    if (Array.isArray(data.grounding_sources) && data.grounding_sources.length > 0) {
      this._renderGroundingSources(data.grounding_sources);
    }

    if (data.rich_card) {
      this._renderRichCard(data.rich_card);
    }

    if (data.timer && data.timer.seconds > 0) {
      this.startTimer(data.timer.label || "Kitchen Timer", data.timer.seconds);
    }

    if (Array.isArray(data.ui_actions) && data.ui_actions.length > 0) {
      this._executeUiActions(data.ui_actions);
    }

    if (data.navigate_to) {
      this._renderNavigateButton(data.navigate_to);
      if (data.navigate_to !== window.location.pathname) {
        setTimeout(() => {
          if (window.kmSmoothRouter && typeof window.kmSmoothRouter.navigate === "function") {
            window.kmSmoothRouter.navigate(data.navigate_to, true);
          } else {
            window.location.href = data.navigate_to;
          }
        }, 1200);
      }
    }

    if (data.requires_confirmation) {
      this._renderConfirmationCard(data.pending_prompt || display);
    }

    if (Array.isArray(data.suggestions) && data.suggestions.length > 0) {
      this._renderQuickChips(data.suggestions);
    }

    if (data.refresh_ui) {
      this._syncKitchenUi();
    }

    if (data.silent_tts) {
      this.interruptSpeech(true);
      this._finishSpeaking(false);
      return;
    }

    this.lastSpokenText = spoken;
    const allowAutoListen = this.handsFreeEnabled && !data.requires_confirmation && !data.navigate_to;
    this.speakText(spoken, spokenEn, allowAutoListen);
  }

  _refreshAiModeBadge(aiMode, provider) {
    const pill = document.getElementById("mayaAiModePill");
    if (!pill) return;
    if (aiMode === "online_cloud") {
      pill.textContent = provider ? `Cloud (${provider})` : "Cloud AI";
      pill.classList.remove("is-local");
    } else if (aiMode === "local_ollama") {
      pill.textContent = "Local LLM";
      pill.classList.add("is-local");
    } else {
      pill.textContent = this.privacyMode ? "Private Local" : "Offline Rules";
      pill.classList.add("is-local");
    }
  }

  _renderWorkflowCard(wf) {
    const area = document.getElementById("mayaTranscriptArea");
    if (!area || !wf) return;
    const card = document.createElement("div");
    card.className = "maya-rich-card";

    const hdr = document.createElement("div");
    hdr.className = "maya-rc-header";
    const title = document.createElement("div");
    title.className = "maya-rc-title";
    title.textContent = `Workflow: ${String(wf.type || "").replace(/_/g, " ")}`;
    const badge = document.createElement("span");
    badge.className = "maya-rc-meta";
    badge.textContent = wf.state || "RUNNING";
    hdr.appendChild(title);
    hdr.appendChild(badge);
    card.appendChild(hdr);

    const stepsList = document.createElement("div");
    stepsList.className = "maya-rc-list";
    (wf.steps || []).forEach((s) => {
      const row = document.createElement("div");
      row.className = "maya-rc-row";
      const left = document.createElement("span");
      left.textContent = s.name;
      const right = document.createElement("span");
      right.style.color = s.status === "failed" ? "#fda4af" : "#6ee7b7";
      right.textContent = s.status.toUpperCase();
      row.appendChild(left);
      row.appendChild(right);
      stepsList.appendChild(row);
    });
    card.appendChild(stepsList);

    if (wf.state === "WAITING_FOR_CONFIRMATION" && wf.id) {
      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "maya-btn-cancel";
      cancelBtn.style.marginTop = "6px";
      cancelBtn.textContent = "Cancel Workflow";
      cancelBtn.addEventListener("click", async () => {
        const csrf = window.csrfToken || document.querySelector('meta[name="csrf-token"]')?.content || "";
        await fetch(`/api/ai/workflows/${encodeURIComponent(wf.id)}/cancel`, {
          method: "POST",
          headers: { "X-CSRFToken": csrf },
        });
        badge.textContent = "CANCELLED";
        cancelBtn.remove();
      });
      card.appendChild(cancelBtn);
    }

    area.appendChild(card);
    area.scrollTop = area.scrollHeight;
  }

  _renderGroundingSources(sources) {
    const area = document.getElementById("mayaTranscriptArea");
    if (!area || !Array.isArray(sources) || sources.length === 0) return;

    const wrap = document.createElement("div");
    wrap.className = "maya-rich-card";
    wrap.style.padding = "10px 12px";

    const label = document.createElement("div");
    label.style.fontSize = "11px";
    label.style.fontWeight = "700";
    label.style.color = "#86efac";
    label.style.marginBottom = "6px";
    label.textContent = "Verified Google Search Sources";
    wrap.appendChild(label);

    const list = document.createElement("div");
    list.style.display = "flex";
    list.style.flexWrap = "wrap";
    list.style.gap = "8px";

    sources.slice(0, 5).forEach((src) => {
      if (!src || !src.uri) return;
      const a = document.createElement("a");
      a.href = src.uri;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.textContent = `${src.title || src.uri} ↗`;
      a.style.fontSize = "11px";
      a.style.color = "#bef264";
      a.style.textDecoration = "underline";
      a.style.maxWidth = "220px";
      a.style.overflow = "hidden";
      a.style.textOverflow = "ellipsis";
      a.style.whiteSpace = "nowrap";
      list.appendChild(a);
    });

    wrap.appendChild(list);
    area.appendChild(wrap);
    area.scrollTop = area.scrollHeight;
  }

  _renderActionPills(actions) {
    const area = document.getElementById("mayaTranscriptArea");
    if (!area) return;
    const row = document.createElement("div");
    row.className = "maya-actions-row";
    actions.forEach((act) => {
      const pill = document.createElement("span");
      pill.className = "maya-action-pill";
      pill.textContent = `✓ ${act}`;
      row.appendChild(pill);
    });
    area.appendChild(row);
    area.scrollTop = area.scrollHeight;
  }

  _renderRichCard(card) {
    const area = document.getElementById("mayaTranscriptArea");
    if (!area || !card) return;

    const el = document.createElement("div");
    el.className = "maya-rich-card";

    const header = document.createElement("div");
    header.className = "maya-rc-header";
    const title = document.createElement("div");
    title.className = "maya-rc-title";

    if (card.type === "recipe") {
      title.textContent = card.title || "Kitchen Recipe";
      header.appendChild(title);
      const meta = document.createElement("span");
      meta.className = "maya-rc-meta";
      meta.textContent = `${card.cook_time || 15} min${card.match_pct ? ` • ${card.match_pct}% match` : ""}`;
      header.appendChild(meta);
      el.appendChild(header);

      if (card.description) {
        const desc = document.createElement("div");
        desc.style.color = "#cbd5e1";
        desc.textContent = card.description;
        el.appendChild(desc);
      }

      if (Array.isArray(card.ingredients) && card.ingredients.length > 0) {
        const ing = document.createElement("div");
        ing.style.color = "#6ee7b7";
        ing.textContent = `Using: ${card.ingredients.join(", ")}`;
        el.appendChild(ing);
      }
      if (Array.isArray(card.missing_items) && card.missing_items.length > 0) {
        const miss = document.createElement("div");
        miss.style.color = "#fcd34d";
        miss.textContent = `Missing: ${card.missing_items.join(", ")}`;
        el.appendChild(miss);
      }

      const timerBtn = document.createElement("button");
      timerBtn.type = "button";
      timerBtn.className = "maya-rc-link-btn";
      timerBtn.textContent = `Start ${card.cook_time || 15}m Cook Timer`;
      timerBtn.addEventListener("click", () => {
        this.startTimer(card.title || "Cooking", (card.cook_time || 15) * 60);
      });
      el.appendChild(timerBtn);
    } else if (card.type === "health") {
      title.textContent = card.product_name || "Product Health Verdict";
      header.appendChild(title);
      const meta = document.createElement("span");
      meta.className = "maya-rc-meta";
      meta.textContent = "18-Group Check";
      header.appendChild(meta);
      el.appendChild(header);

      const banner = document.createElement("div");
      banner.className = `maya-rc-banner ${
        card.user_in_avoid ? "is-danger" : card.user_in_limit ? "is-warn" : "is-safe"
      }`;
      banner.textContent = card.banner || "Safe for your active health profile";
      el.appendChild(banner);

      const nut = card.nutrition || {};
      const grid = document.createElement("div");
      grid.className = "maya-rc-grid";
      [
        ["Sugar", `${nut.sugar ?? 0}g`],
        ["Protein", `${nut.protein ?? 0}g`],
        ["Sodium", `${nut.sodium ?? 0}mg`],
      ].forEach(([lbl, val]) => {
        const stat = document.createElement("div");
        stat.className = "maya-rc-stat";
        const vEl = document.createElement("div");
        vEl.className = "maya-rc-stat-val";
        vEl.textContent = val;
        const lEl = document.createElement("div");
        lEl.className = "maya-rc-stat-lbl";
        lEl.textContent = lbl;
        stat.appendChild(vEl);
        stat.appendChild(lEl);
        grid.appendChild(stat);
      });
      el.appendChild(grid);
    } else if (card.type === "pantry" || card.type === "cart" || card.type === "help") {
      title.textContent = card.title || (card.type === "cart" ? "Smart Cart" : card.type === "help" ? "Maya Commands" : "Pantry Overview");
      header.appendChild(title);
      el.appendChild(header);

      if (card.status) {
        const st = document.createElement("div");
        st.className = `maya-rc-banner ${card.is_over_budget ? "is-danger" : "is-safe"}`;
        st.textContent = card.status;
        el.appendChild(st);
      }

      const list = document.createElement("div");
      list.className = "maya-rc-list";
      (card.items || []).forEach((it) => {
        const row = document.createElement("div");
        row.className = "maya-rc-row";
        const left = document.createElement("span");
        left.textContent = `${it.name}${it.qty ? ` (${it.qty})` : ""}`;
        const right = document.createElement("span");
        const isUrgent =
          it.urgency === "danger" ||
          it.urgency === "warning" ||
          it.status === "Expired" ||
          it.status === "Expiring Soon";
        right.style.color = it.urgency === "danger" ? "#fda4af" : isUrgent ? "#fcd34d" : "#93c5fd";
        right.style.fontWeight = "700";
        right.textContent =
          it.badge ||
          it.price ||
          (it.days_left !== undefined && it.days_left !== null ? `${it.days_left}d` : it.status || "");
        row.appendChild(left);
        row.appendChild(right);
        list.appendChild(row);
      });
      el.appendChild(list);
    } else if (card.type === "insights") {
      title.textContent = card.title || "Kitchen Intelligence";
      header.appendChild(title);
      el.appendChild(header);

      const grid = document.createElement("div");
      grid.className = "maya-rc-grid";
      [
        ["Pantry", `₹${Math.round(card.pantry_value || 0)}`],
        ["Freshness", `${Math.round(card.freshness_score || 0)}%`],
        ["Month Spend", `₹${Math.round(card.monthly_spending || 0)}`],
      ].forEach(([lbl, val]) => {
        const stat = document.createElement("div");
        stat.className = "maya-rc-stat";
        const vEl = document.createElement("div");
        vEl.className = "maya-rc-stat-val";
        vEl.textContent = val;
        const lEl = document.createElement("div");
        lEl.className = "maya-rc-stat-lbl";
        lEl.textContent = lbl;
        stat.appendChild(vEl);
        stat.appendChild(lEl);
        grid.appendChild(stat);
      });
      el.appendChild(grid);
    }

    area.appendChild(el);
    area.scrollTop = area.scrollHeight;
  }

  _renderNavigateButton(path) {
    const area = document.getElementById("mayaTranscriptArea");
    if (!area) return;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "maya-rc-link-btn";
    btn.textContent = `Open ${path} →`;
    btn.addEventListener("click", () => {
      window.location.href = path;
    });
    area.appendChild(btn);
    area.scrollTop = area.scrollHeight;
  }

  _renderConfirmationCard(prompt) {
    const area = document.getElementById("mayaTranscriptArea");
    if (!area) return;

    const card = document.createElement("div");
    card.className = "maya-confirm-card";

    const txt = document.createElement("div");
    txt.style.fontSize = "12px";
    txt.style.color = "#fde68a";
    txt.style.fontWeight = "600";
    txt.textContent = prompt;

    const actions = document.createElement("div");
    actions.className = "maya-confirm-actions";

    const yesBtn = document.createElement("button");
    yesBtn.type = "button";
    yesBtn.className = "maya-btn-confirm";
    yesBtn.textContent = "Confirm";
    yesBtn.addEventListener("click", () => {
      card.remove();
      this._sendConfirmationDecision("yes");
    });

    const noBtn = document.createElement("button");
    noBtn.type = "button";
    noBtn.className = "maya-btn-cancel";
    noBtn.textContent = "Cancel";
    noBtn.addEventListener("click", () => {
      card.remove();
      this._sendConfirmationDecision("no");
    });

    actions.appendChild(yesBtn);
    actions.appendChild(noBtn);
    card.appendChild(txt);
    card.appendChild(actions);

    area.appendChild(card);
    area.scrollTop = area.scrollHeight;
  }

  async _sendConfirmationDecision(decision) {
    this.setState("PROCESSING");
    const csrfToken = window.csrfToken || document.querySelector('meta[name="csrf-token"]')?.content || "";
    try {
      const res = await fetch("/api/maya/confirm", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-CSRFToken": csrfToken,
        },
        body: JSON.stringify({
          decision: decision,
          language: this.currentLanguage,
          privacy_mode: this.privacyMode,
          csrf_token: csrfToken,
        }),
      });
      const data = await res.json();
      this._handleApiResponse(data);
    } catch {
      this.setState("ERROR", "Confirmation failed.");
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Live Cooking Timers with Web Audio Chime
  // ─────────────────────────────────────────────────────────────────────────

  startTimer(label, seconds) {
    const id = this.nextTimerId++;
    this.timers.push({
      id,
      label: String(label || "Kitchen Timer"),
      remaining: Math.max(1, Math.round(seconds)),
      paused: false,
    });
    this._renderTimers();
    this._updateTriggerBadge();

    if (!this.timerInterval) {
      this.timerInterval = setInterval(() => this._tickTimers(), 1000);
    }
  }

  _tickTimers() {
    let changed = false;
    const finished = [];

    for (const t of this.timers) {
      if (!t.paused && t.remaining > 0) {
        t.remaining -= 1;
        changed = true;
        if (t.remaining === 0) finished.push(t);
      }
    }

    if (finished.length > 0) {
      this.timers = this.timers.filter((t) => t.remaining > 0);
      this._playTimerChime();
      finished.forEach((t) => {
        const msg =
          this.currentLanguage === "ta"
            ? `${t.label} நேரக்கடிகாரம் முடிந்துவிட்டது!`
            : `Time is up! Your ${t.label} timer is finished.`;
        this._appendTranscriptMessage(msg, "assistant");
        this.speakText(msg, `Time is up! Your ${t.label} timer is finished.`, false);
      });
    }

    if (this.timers.length === 0 && this.timerInterval) {
      clearInterval(this.timerInterval);
      this.timerInterval = null;
    }

    if (changed || finished.length > 0) {
      this._renderTimers();
      this._updateTriggerBadge();
    }
  }

  _renderTimers() {
    const bar = document.getElementById("mayaActiveTimers");
    if (!bar) return;
    bar.innerHTML = "";
    bar.classList.toggle("has-timers", this.timers.length > 0);

    this.timers.forEach((t) => {
      const row = document.createElement("div");
      row.className = "maya-timer-row";

      const lbl = document.createElement("span");
      lbl.className = "maya-timer-label";
      lbl.textContent = `⏱ ${t.label}`;

      const right = document.createElement("div");
      right.className = "maya-timer-right";

      const clock = document.createElement("span");
      clock.className = "maya-timer-clock";
      const mins = Math.floor(t.remaining / 60);
      const secs = String(t.remaining % 60).padStart(2, "0");
      clock.textContent = `${mins}:${secs}`;

      const pauseBtn = document.createElement("button");
      pauseBtn.type = "button";
      pauseBtn.className = "maya-timer-btn";
      pauseBtn.textContent = t.paused ? "Resume" : "Pause";
      pauseBtn.addEventListener("click", () => {
        t.paused = !t.paused;
        this._renderTimers();
      });

      const stopBtn = document.createElement("button");
      stopBtn.type = "button";
      stopBtn.className = "maya-timer-btn";
      stopBtn.textContent = "✕";
      stopBtn.addEventListener("click", () => {
        this.timers = this.timers.filter((x) => x.id !== t.id);
        this._renderTimers();
        this._updateTriggerBadge();
      });

      right.appendChild(clock);
      right.appendChild(pauseBtn);
      right.appendChild(stopBtn);
      row.appendChild(lbl);
      row.appendChild(right);
      bar.appendChild(row);
    });
  }

  _playTimerChime() {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      [523.25, 659.25, 783.99, 1046.5].forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.value = freq;
        const start = ctx.currentTime + idx * 0.14;
        gain.gain.setValueAtTime(0.001, start);
        gain.gain.exponentialRampToValueAtTime(0.18, start + 0.03);
        gain.gain.exponentialRampToValueAtTime(0.001, start + 0.32);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(start);
        osc.stop(start + 0.35);
      });
    } catch {
      // Non-fatal
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Live Kitchen Mate Page Sync
  // ─────────────────────────────────────────────────────────────────────────

  async _syncKitchenUi() {
    try {
      const res = await fetch("/api/cart/count");
      if (res.ok) {
        const data = await res.json();
        const badge = document.getElementById("navCartBadge");
        if (badge) {
          badge.textContent = String(data.count || 0);
          if (data.count > 0) badge.classList.remove("hidden");
          else badge.classList.add("hidden");
        }
      }
      if (typeof window.loadInventory === "function") window.loadInventory();
      if (typeof window.loadCartData === "function") window.loadCartData();
      if (typeof window.loadUseFirst === "function") window.loadUseFirst();
      if (typeof window.loadFoodRescue === "function") window.loadFoodRescue();
      if (typeof window.loadMealPlanner === "function") window.loadMealPlanner();
      if (typeof window.loadInsights === "function") window.loadInsights();
      if (typeof window.loadPriceIntelligence === "function") window.loadPriceIntelligence();
      this._loadBriefing(false);
    } catch {
      // Non-fatal
    }
  }

  _executeUiActions(actions) {
    for (const act of actions) {
      if (!act || !act.type) continue;
      const payload = act.payload || {};

      if (act.type === "go_back") {
        setTimeout(() => window.history.back(), 700);
      } else if (act.type === "scroll_down") {
        const main = document.getElementById("kmMainContent");
        window.scrollBy({ top: 420, behavior: "smooth" });
        if (main) main.scrollBy({ top: 420, behavior: "smooth" });
      } else if (act.type === "scroll_up") {
        const main = document.getElementById("kmMainContent");
        window.scrollBy({ top: -420, behavior: "smooth" });
        if (main) main.scrollBy({ top: -420, behavior: "smooth" });
      } else if (act.type === "set_theme" && payload.theme) {
        if (window.themeManager) {
          window.themeManager.applyTheme(payload.theme);
          window.themeManager.syncThemeToServer?.(payload.theme);
        } else {
          document.documentElement.setAttribute("data-theme", payload.theme);
        }
      } else if (act.type === "set_language" && payload.language) {
        this.setLanguage(payload.language);
      } else if (act.type === "filter_kitchen") {
        if (payload.category) {
          const pill = Array.from(document.querySelectorAll(".category-pill")).find(
            (b) => (b.getAttribute("data-category") || "").toLowerCase() === String(payload.category).toLowerCase()
          );
          if (pill) pill.click();
        }
        if (payload.search) {
          const inp = document.getElementById("inventorySearchInput");
          if (inp) {
            inp.value = payload.search;
            inp.dispatchEvent(new Event("input", { bubbles: true }));
          }
        }
        if (payload.sort) {
          const sel = document.getElementById("inventorySortSelect");
          if (sel) {
            sel.value = payload.sort;
            sel.dispatchEvent(new Event("change", { bubbles: true }));
          }
        }
      } else if (act.type === "open_edit_modal" && payload.id) {
        if (typeof window.openEditFoodModal === "function") {
          window.openEditFoodModal(payload.id);
        }
      } else if (act.type === "show_notifications" && Array.isArray(payload.alerts) && payload.alerts.length > 0) {
        if (typeof window.showToast === "function") {
          window.showToast(`${payload.alerts.length} kitchen alert(s): ${payload.alerts[0].item_name}`, "warning");
        }
      } else if (act.type === "close_maya") {
        setTimeout(() => this.closeWindow(), 900);
      } else if (act.type === "stop_listening") {
        this.enableWakeWord(false);
        if (this.activeRecognition) {
          try { this.activeRecognition.abort(); } catch {}
        }
      } else if (act.type === "stop_speaking" || act.type === "stop_maya") {
        this.interruptSpeech(true);
        if (act.type === "stop_maya" && this.activeRecognition) {
          try { this.activeRecognition.abort(); } catch {}
        }
      }
    }
  }

  async _toggleDrawer(mode) {
    const panel = document.getElementById("mayaSettingsPanel");
    if (!panel) return;
    if (this.activeDrawer === mode) {
      this.activeDrawer = null;
      panel.classList.remove("is-open");
      panel.innerHTML = "";
      return;
    }

    this.activeDrawer = mode;
    panel.classList.add("is-open");

    if (mode === "settings") {
      panel.innerHTML = `
        <div class="maya-settings-row">
          <span><strong>Speech Speed</strong> (<span id="mayaRateVal">${this.speechRate.toFixed(2)}x</span>)</span>
          <input type="range" id="mayaRateSlider" min="0.7" max="1.5" step="0.05" value="${this.speechRate}" />
        </div>
        <div class="maya-settings-row">
          <span><strong>Voice Volume</strong> (<span id="mayaVolVal">${Math.round(this.speechVolume * 100)}%</span>)</span>
          <input type="range" id="mayaVolSlider" min="0.1" max="1.0" step="0.05" value="${this.speechVolume}" />
        </div>
        <div class="maya-settings-row">
          <span><strong>Voice Privacy Mode</strong> (Local only, zero cloud audio)</span>
          <div class="maya-switch ${this.privacyMode ? "is-on" : ""}" id="mayaPrivacySwitch" role="switch" aria-checked="${this.privacyMode}" tabindex="0">
            <div class="maya-switch-thumb"></div>
          </div>
        </div>
        <div class="maya-settings-row">
          <span><strong>Strict Wake Word</strong> ("Hey Maya" only)</span>
          <div class="maya-switch ${this.strictWakePhrase ? "is-on" : ""}" id="mayaStrictWwSwitch" role="switch" aria-checked="${this.strictWakePhrase}" tabindex="0">
            <div class="maya-switch-thumb"></div>
          </div>
        </div>
      `;

      document.getElementById("mayaRateSlider")?.addEventListener("input", (e) => {
        this.speechRate = Number(e.target.value);
        localStorage.setItem("maya_speech_rate", String(this.speechRate));
        const lbl = document.getElementById("mayaRateVal");
        if (lbl) lbl.textContent = `${this.speechRate.toFixed(2)}x`;
      });
      document.getElementById("mayaVolSlider")?.addEventListener("input", (e) => {
        this.speechVolume = Number(e.target.value);
        localStorage.setItem("maya_speech_volume", String(this.speechVolume));
        const lbl = document.getElementById("mayaVolVal");
        if (lbl) lbl.textContent = `${Math.round(this.speechVolume * 100)}%`;
      });
      document.getElementById("mayaPrivacySwitch")?.addEventListener("click", (e) => {
        this.privacyMode = !this.privacyMode;
        localStorage.setItem("maya_privacy_mode", this.privacyMode ? "true" : "false");
        e.currentTarget.classList.toggle("is-on", this.privacyMode);
        if (this.privacyMode && this.isRecordingStudio) this._stopStudioRecording(true);
        const studioBtn = document.getElementById("mayaStudioMicBtn");
        if (studioBtn) {
          studioBtn.style.display =
            !this.privacyMode && this.aiCapabilities.transcribe_available && typeof MediaRecorder !== "undefined"
              ? "inline-flex"
              : "none";
        }
        this._updateDiagnostics("privacy_toggle");
      });
      document.getElementById("mayaStrictWwSwitch")?.addEventListener("click", (e) => {
        this.strictWakePhrase = !this.strictWakePhrase;
        e.currentTarget.classList.toggle("is-on", this.strictWakePhrase);
        if (window.mayaWakeWord) window.mayaWakeWord.setStrictMode(this.strictWakePhrase);
        this._updateDiagnostics("strict_toggle");
      });
    } else if (mode === "diag") {
      this._renderDiagPanel(panel);
    } else if (mode === "history") {
      panel.innerHTML = `<div style="color:#94a3b8">Loading command history...</div>`;
      try {
        const res = await fetch("/api/maya/history");
        const data = await res.json();
        const turns = (data.history || []).slice(-8).reverse();
        if (turns.length === 0) {
          panel.innerHTML = `<div style="color:#94a3b8">No voice commands recorded in this session yet.</div>`;
          return;
        }
        panel.innerHTML = "";
        turns.forEach((t) => {
          const item = document.createElement("div");
          item.className = "maya-history-item";
          item.title = "Click to replay command";
          const top = document.createElement("div");
          top.style.fontWeight = "700";
          top.style.color = "#e0e7ff";
          top.textContent = t.user;
          const sub = document.createElement("div");
          sub.style.fontSize = "10px";
          sub.style.color = "#94a3b8";
          sub.textContent = `${t.intent || "CMD"} -> ${String(t.maya || "").slice(0, 64)}`;
          item.appendChild(top);
          item.appendChild(sub);
          item.addEventListener("click", () => {
            this._toggleDrawer(mode);
            this._dispatchUserQuery(t.user);
          });
          panel.appendChild(item);
        });
      } catch {
        panel.innerHTML = `<div style="color:#fda4af">Could not load history right now.</div>`;
      }
    }
  }

  _logDiag(stage, message) {
    const d = new Date();
    const ts = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}.${String(d.getMilliseconds()).padStart(3, "0")}`;
    // Sanitize anything resembling bearer/API keys just in case
    const safeMsg = String(message || "").replace(/(AIza|gsk_|sk-)[A-Za-z0-9_-]{8,}/g, "[REDACTED]");
    this.diagEvents.push({ ts, stage, message: safeMsg });
    if (this.diagEvents.length > 35) this.diagEvents.shift();
    this._renderLiveDiagIfOpen();
  }

  _renderLiveDiagIfOpen() {
    if (this.activeDrawer === "diag") {
      const panel = document.getElementById("mayaSettingsPanel");
      if (panel) this._renderDiagPanel(panel);
    }
  }

  _renderDiagPanel(panel) {
    const audioSum = window.mayaAudio ? window.mayaAudio.getStatusSummary() : { state: "unknown", label: "unknown" };
    const wwState = window.mayaWakeWord ? window.mayaWakeWord.engineState : "NONE";
    const esc = (s) =>
      String(s ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");

    const rowsHtml = this.diagEvents
      .slice(-15)
      .reverse()
      .map(
        (ev) =>
          `<div class="maya-diag-event-row"><span class="maya-diag-ts">[${esc(ev.ts)}]</span><strong>${esc(ev.stage)}</strong> ${esc(ev.message)}</div>`
      )
      .join("");

    panel.innerHTML = `
      <div class="maya-diag-grid">
        <div class="maya-diag-cell"><strong>State:</strong> ${esc(this.state)}</div>
        <div class="maya-diag-cell"><strong>Lang:</strong> ${esc(this.diag.detectedLanguage || this.currentLanguage)}</div>
        <div class="maya-diag-cell"><strong>Perm:</strong> ${esc(window.mayaAudio?.permissionState || "unknown")}</div>
        <div class="maya-diag-cell"><strong>Mic:</strong> ${esc(audioSum.label)}</div>
        <div class="maya-diag-cell"><strong>Wake:</strong> ${esc(wwState)}</div>
        <div class="maya-diag-cell"><strong>STT:</strong> ${esc(this.diag.sttStatus)}</div>
        <div class="maya-diag-cell"><strong>AI:</strong> ${esc(this.diag.aiStatus)}</div>
        <div class="maya-diag-cell"><strong>TTS:</strong> ${esc(this.diag.ttsStatus)}</div>
        <div class="maya-diag-cell"><strong>Intent:</strong> ${esc(this.diag.detectedIntent)}</div>
        <div class="maya-diag-cell"><strong>Action:</strong> ${esc(this.diag.selectedAction)} (${esc(this.diag.actionResult)})</div>
      </div>
      <div class="maya-diag-cell" style="margin-top:5px;"><strong>Transcript:</strong> ${esc(this.diag.currentTranscript || "(none)")}</div>
      ${this.diag.lastError ? `<div class="maya-diag-cell" style="margin-top:4px;color:#fda4af;"><strong>Error:</strong> ${esc(this.diag.lastError)}</div>` : ""}
      <div class="maya-diag-events">${rowsHtml || '<div class="maya-diag-event-row">No events yet.</div>'}</div>
    `;
  }

  _updateDiagnostics(reason = "", customRecovery = "") {
    const micDot = document.getElementById("mayaMicDot");
    const micStatus = document.getElementById("mayaMicStatus");
    const provStatus = document.getElementById("mayaVoiceProviderStatus");
    const hintBox = document.getElementById("mayaRecoveryHint");

    const audioSummary = window.mayaAudio
      ? window.mayaAudio.getStatusSummary()
      : { state: "prompt", label: "Mic: Ready", recovery: "" };
    const speechSupported = Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);

    if (micStatus) {
      micStatus.textContent = this.wakeWordEnabled
        ? `Mic: Wake Active (${this.strictWakePhrase ? "Hey Maya" : "Maya"})`
        : `Mic: ${audioSummary.label}`;
    }

    if (micDot) {
      micDot.className = "maya-diag-dot";
      if (this.privacyMode) micDot.classList.add("is-private");
      else if (audioSummary.state === "denied" || audioSummary.state === "unsupported" || reason === "mic_error") {
        micDot.classList.add("is-error");
      } else if (this.wakeWordEnabled || audioSummary.state === "active") {
        micDot.classList.add("is-active");
      }
    }

    if (provStatus) {
      if (this.privacyMode) {
        provStatus.textContent = "Privacy: Local Only";
      } else if (!speechSupported && !this.aiCapabilities.transcribe_available) {
        provStatus.textContent = "Speech: Text Fallback (Browser Unsupported)";
      } else if (this.aiCapabilities.tts_available && this.neuralVoiceEnabled) {
        provStatus.textContent = "Voice: Studio Neural + Web Speech";
      } else {
        provStatus.textContent = "Voice: Browser Speech";
      }
    }

    if (hintBox) {
      let recovery = customRecovery || audioSummary.recovery || "";
      if (!recovery && reason === "tab_hidden" && this.wakeWordEnabled) {
        recovery = "Wake-word listening paused because this browser tab is inactive. Return to tab to resume automatically.";
      } else if (!recovery && reason === "unsupported_browser") {
        recovery = "Continuous wake-word requires Chrome, Edge, or Safari. Use text input or Tap to Speak.";
      }
      hintBox.textContent = recovery;
      hintBox.classList.toggle("is-visible", Boolean(recovery));
    }
    this._renderLiveDiagIfOpen();
  }

  _cleanupResources() {
    if (this.animationFrameId) cancelAnimationFrame(this.animationFrameId);
    if (this.timerInterval) clearInterval(this.timerInterval);
    this.interruptSpeech(true);
    if (window.mayaWakeWord) window.mayaWakeWord.stop();
    if (window.mayaAudio) window.mayaAudio.releaseMicrophone();
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Dual-Engine TTS: Studio Neural Voice (Gemini TTS) -> Web Speech Fallback
  // ─────────────────────────────────────────────────────────────────────────

  async speakText(text, englishFallbackText = null, autoContinue = false, onComplete = null) {
    if (!text) {
      this._onSpeechComplete = onComplete;
      this._finishSpeaking(autoContinue);
      return;
    }

    // Anti-echo & feedback prevention: abort STT and pause wake-word while Maya speaks
    if (this.activeRecognition) {
      try { this.activeRecognition.abort(); } catch {}
      this.activeRecognition = null;
    }
    if (window.mayaWakeWord && window.mayaWakeWord.isEnabled) {
      window.mayaWakeWord.pause("PAUSED_SPEECH");
    }

    this.interruptSpeech(true);
    this._onSpeechComplete = typeof onComplete === "function" ? onComplete : null;
    this.setState("MAYA_SPEAKING");
    this.diag.ttsStatus = "SPEAKING";
    this._logDiag("TTS", `Speaking (${this.currentLanguage})`);
    const tapBtn = document.getElementById("mayaTapSpeakText");
    if (tapBtn) tapBtn.textContent = "Speaking...";

    // 1. Try Studio Neural Voice (Gemini 3.8 Flash Lite TTS) first when enabled & NOT in Privacy Mode
    if (!this.privacyMode && this.neuralVoiceEnabled && this.aiCapabilities.tts_available) {
      try {
        this.ttsAbortController = new AbortController();
        const res = await fetch("/api/maya/tts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text, language: this.currentLanguage }),
          signal: this.ttsAbortController.signal,
        });
        if (res.ok) {
          const data = await res.json();
          if (data.audio_base64) {
            const audio = new Audio(`data:${data.mime_type || "audio/wav"};base64,${data.audio_base64}`);
            audio.volume = this.speechVolume;
            audio.playbackRate = this.speechRate;
            this.currentAudio = audio;
            audio.onended = () => {
              this.currentAudio = null;
              this._finishSpeaking(autoContinue);
            };
            audio.onerror = () => {
              this.currentAudio = null;
              this._speakBrowserFallback(text, englishFallbackText, autoContinue);
            };
            await audio.play();
            return;
          }
        }
      } catch (err) {
        if (err && err.name === "AbortError") return;
      } finally {
        this.ttsAbortController = null;
      }
    }

    // 2. Graceful Browser SpeechSynthesis Fallback
    this._speakBrowserFallback(text, englishFallbackText, autoContinue);
  }

  _speakBrowserFallback(text, englishFallbackText, autoContinue) {
    if (!("speechSynthesis" in window)) {
      this._finishSpeaking(autoContinue);
      return;
    }

    try {
      window.speechSynthesis.cancel();
      window.speechSynthesis.resume();
    } catch {}

    const voices = window.speechSynthesis.getVoices();
    let voice = null;
    let textToSpeak = text;
    let langToUse = this.currentLanguage === "ta" ? "ta-IN" : "en-US";

    if (this.currentLanguage === "ta") {
      voice = voices.find((v) => v.lang.startsWith("ta") || v.lang.includes("Tamil"));
      if (!voice) {
        voice =
          voices.find(
            (v) =>
              v.lang.startsWith("en") &&
              ["zira", "hazel", "female", "samantha"].some((kw) => v.name.toLowerCase().includes(kw))
          ) || voices.find((v) => v.lang.startsWith("en"));
        if (voice) {
          langToUse = voice.lang;
          textToSpeak = englishFallbackText || text;
        }
      }
    } else {
      voice =
        voices.find(
          (v) =>
            v.lang.startsWith("en") &&
            ["zira", "hazel", "female", "samantha", "natural"].some((kw) => v.name.toLowerCase().includes(kw))
        ) || voices.find((v) => v.lang.startsWith("en"));
      if (voice) langToUse = voice.lang;
    }

    const utterance = new SpeechSynthesisUtterance(textToSpeak);
    utterance.lang = langToUse;
    utterance.rate = this.speechRate;
    utterance.volume = this.speechVolume;
    utterance.pitch = 1.04;
    if (voice) utterance.voice = voice;

    if (this._ttsWatchdog) {
      clearTimeout(this._ttsWatchdog);
      this._ttsWatchdog = null;
    }
    let finished = false;
    const finishOnce = (cont) => {
      if (finished) return;
      finished = true;
      if (this._ttsWatchdog) {
        clearTimeout(this._ttsWatchdog);
        this._ttsWatchdog = null;
      }
      this.currentUtterance = null;
      this._finishSpeaking(cont);
    };

    utterance.onend = () => finishOnce(autoContinue);
    utterance.onerror = () => finishOnce(false);

    this.currentUtterance = utterance;
    this._ttsWatchdog = setTimeout(() => finishOnce(autoContinue), Math.max(1800, Math.min(9000, textToSpeak.length * 85)));
    try {
      window.speechSynthesis.speak(utterance);
    } catch {
      finishOnce(false);
    }
  }

  _finishSpeaking(autoContinue) {
    if (this._ttsWatchdog) {
      clearTimeout(this._ttsWatchdog);
      this._ttsWatchdog = null;
    }
    this.diag.ttsStatus = "IDLE";
    const tapBtn = document.getElementById("mayaTapSpeakText");
    if (tapBtn) tapBtn.textContent = "Tap to Speak";

    const cb = this._onSpeechComplete;
    this._onSpeechComplete = null;
    if (typeof cb === "function") {
      setTimeout(() => cb(), 320);
      this._renderLiveDiagIfOpen();
      return;
    }

    if (autoContinue && this.isOpen && this.handsFreeEnabled) {
      setTimeout(() => {
        if (this.isOpen && this.state === "MAYA_SPEAKING") {
          this.startListeningUserCommand();
        }
      }, 480);
      return;
    }

    if (this.wakeWordEnabled && window.mayaWakeWord) {
      // Wait 500ms acoustic tail buffer before resuming wake-word so speaker echo does not re-trigger Maya
      window.mayaWakeWord.resume(500);
      this.setState("WAKE_WORD_LISTENING");
    } else {
      this.setState("IDLE");
    }
    this._renderLiveDiagIfOpen();
  }

  interruptSpeech(silent = false) {
    this._onSpeechComplete = null;
    if (this._ttsWatchdog) {
      clearTimeout(this._ttsWatchdog);
      this._ttsWatchdog = null;
    }
    if (this.ttsAbortController) {
      try { this.ttsAbortController.abort(); } catch {}
      this.ttsAbortController = null;
    }
    let wasSpeaking = false;
    if (this.currentAudio) {
      try {
        this.currentAudio.pause();
        this.currentAudio.currentTime = 0;
      } catch {}
      this.currentAudio = null;
      wasSpeaking = true;
    }
    if ("speechSynthesis" in window && window.speechSynthesis.speaking) {
      window.speechSynthesis.cancel();
      this.currentUtterance = null;
      wasSpeaking = true;
    }
    if (wasSpeaking && !silent) {
      const tapBtn = document.getElementById("mayaTapSpeakText");
      if (tapBtn) tapBtn.textContent = "Tap to Speak";
      this.setState("INTERRUPTED");
      setTimeout(() => {
        this.setState(this.wakeWordEnabled ? "WAKE_WORD_LISTENING" : "IDLE");
      }, 450);
    }
  }

  async clearHistory() {
    const csrfToken = document.querySelector('meta[name="csrf-token"]')?.content || "";
    try {
      await fetch("/api/maya/clear", {
        method: "POST",
        headers: { "X-CSRFToken": csrfToken },
      });
      const area = document.getElementById("mayaTranscriptArea");
      if (area) {
        area.innerHTML = "";
        this._appendTranscriptMessage(
          this.currentLanguage === "ta"
            ? "உரையாடல் அழிக்கப்பட்டது. நான் கேட்கிறேன்."
            : "Conversation cleared. Ready for your next kitchen command.",
          "assistant"
        );
      }
    } catch {
      // Non-fatal
    }
  }

  _appendTranscriptMessage(text, role, photoDataUri = null) {
    const area = document.getElementById("mayaTranscriptArea");
    if (!area) return;

    const msg = document.createElement("div");
    msg.className = `maya-msg maya-msg-${role}`;

    if (photoDataUri) {
      const img = document.createElement("img");
      img.className = "maya-msg-photo-thumb";
      img.src = photoDataUri;
      img.alt = "Uploaded kitchen photo";
      msg.appendChild(img);
    }

    const span = document.createElement("span");
    span.textContent = text;
    msg.appendChild(span);

    area.appendChild(msg);
    area.scrollTop = area.scrollHeight;
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Real-time Canvas Audio Waveform Renderer
  // ─────────────────────────────────────────────────────────────────────────

  _startWaveformRenderer() {
    const canvas = document.getElementById("mayaWaveformCanvas");
    const stage = document.getElementById("mayaMainOrb");
    if (!canvas) return;
    const ctx = canvas.getContext("2d");

    let phase = 0;
    const particles = Array.from({ length: 14 }, (_, idx) => ({
      x: (idx / 14) * canvas.width,
      y: canvas.height * (0.2 + ((idx * 37) % 60) / 100),
      r: 1.0 + (idx % 3) * 0.45,
      vx: 0.18 + (idx % 4) * 0.08,
      hue: idx % 3 === 0 ? "56, 189, 248" : idx % 3 === 1 ? "168, 85, 247" : "52, 211, 153",
    }));

    const render = () => {
      this.animationFrameId = requestAnimationFrame(render);
      phase += 0.048;

      const width = canvas.width;
      const height = canvas.height;
      const midY = height / 2;
      ctx.clearRect(0, 0, width, height);

      // Subtle floating cyan/violet/emerald particles
      const activeSpeed = this.state === "USER_SPEAKING" || this.state === "MAYA_SPEAKING" ? 2.2 : 1.0;
      for (const p of particles) {
        p.x = (p.x + p.vx * activeSpeed) % width;
        const py = p.y + Math.sin(phase * 1.4 + p.x * 0.04) * 4;
        ctx.fillStyle = `rgba(${p.hue}, ${this.state === "IDLE" ? 0.28 : 0.55})`;
        ctx.beginPath();
        ctx.arc(p.x, py, p.r, 0, Math.PI * 2);
        ctx.fill();
      }

      let level = 0.0;
      let freqData = new Uint8Array(0);
      if (window.mayaAudio && window.mayaAudio.isMicActive) {
        level = window.mayaAudio.getAudioLevel();
        freqData = window.mayaAudio.getFrequencyData();
      }

      let baseEnergy = 0.14;
      if (this.state === "USER_SPEAKING") {
        baseEnergy = Math.max(0.38, level * 2.3);
      } else if (this.state === "MAYA_SPEAKING") {
        baseEnergy = 0.78;
      } else if (this.state === "PROCESSING") {
        baseEnergy = 0.48;
      } else if (this.state === "WAKE_WORD_LISTENING" || this.state === "ACTIVATED") {
        baseEnergy = 0.24;
      }

      if (stage) {
        if (this.state === "USER_SPEAKING") {
          const scale = 1.0 + Math.min(0.08, level * 0.14);
          stage.style.transform = `scale(${scale.toFixed(3)})`;
        } else if (this.state === "MAYA_SPEAKING") {
          const pulse = 1.0 + Math.sin(phase * 3.5) * 0.03;
          stage.style.transform = `scale(${pulse.toFixed(3)})`;
        } else {
          stage.style.transform = "scale(1)";
        }
      }

      // Mirrored Frequency Equalizer Bars
      const numBars = 40;
      const barSpacing = width / (numBars + 1);
      const barWidth = 3.5;

      for (let b = 0; b < numBars; b++) {
        const barX = (b + 1) * barSpacing;
        const distFromCenter = Math.abs(b - numBars / 2) / (numBars / 2);
        const centerBell = Math.cos(distFromCenter * (Math.PI / 2.25));

        let barHeight = 4;
        if (freqData.length > 0 && this.state === "USER_SPEAKING") {
          const fIndex = Math.floor((b / numBars) * (freqData.length * 0.45));
          const freqMag = freqData[fIndex] / 255.0;
          barHeight = 4 + freqMag * (height * 0.72) * centerBell;
        } else if (this.state === "MAYA_SPEAKING") {
          barHeight = 5 + (Math.sin(phase * 4.2 + b * 0.35) * 0.5 + 0.5) * (height * 0.55) * centerBell;
        } else if (this.state === "PROCESSING") {
          barHeight = 4 + (Math.sin(phase * 3.2 + b * 0.45) * 0.5 + 0.5) * (height * 0.38) * centerBell;
        } else {
          barHeight = 3 + (Math.sin(phase * 1.6 + b * 0.22) * 0.5 + 0.5) * 11 * centerBell;
        }

        const barGradient = ctx.createLinearGradient(barX, midY - barHeight / 2, barX, midY + barHeight / 2);
        barGradient.addColorStop(0, "rgba(56, 189, 248, 0.38)");
        barGradient.addColorStop(0.5, "rgba(168, 85, 247, 0.74)");
        barGradient.addColorStop(1, "rgba(52, 211, 153, 0.38)");

        ctx.fillStyle = barGradient;
        const rx = barX - barWidth / 2;
        const ry = midY - barHeight / 2;
        ctx.beginPath();
        if (typeof ctx.roundRect === "function") {
          ctx.roundRect(rx, ry, barWidth, barHeight, 2);
        } else {
          ctx.rect(rx, ry, barWidth, barHeight);
        }
        ctx.fill();
      }

      // Multi-Harmonic Glowing Fluid Sine Waves
      const waves = [
        { color: "rgba(56, 189, 248, 0.95)", glow: "rgba(56, 189, 248, 0.85)", lineWidth: 2.6, freq: 2.2, speed: 1.0, phaseOffset: 0 },
        { color: "rgba(168, 85, 247, 0.9)", glow: "rgba(168, 85, 247, 0.75)", lineWidth: 2.1, freq: 3.1, speed: -1.25, phaseOffset: 1.8 },
        { color: "rgba(52, 211, 153, 0.95)", glow: "rgba(52, 211, 153, 0.8)", lineWidth: 2.3, freq: 1.8, speed: 1.4, phaseOffset: 3.5 },
      ];

      waves.forEach((w) => {
        ctx.save();
        ctx.lineWidth = w.lineWidth;
        ctx.strokeStyle = w.color;
        ctx.shadowBlur = 12;
        ctx.shadowColor = w.glow;
        ctx.beginPath();

        const step = 4;
        const maxAmp = height / 2 - 7;

        for (let x = 0; x <= width; x += step) {
          const progress = x / width;
          const envelope = Math.sin(progress * Math.PI);

          let freqBoost = 1.0;
          if (freqData.length > 0 && this.state === "USER_SPEAKING") {
            const fIdx = Math.floor(progress * (freqData.length / 4));
            freqBoost = 1.0 + (freqData[fIdx] / 255.0) * 1.55;
          }

          const angle = progress * Math.PI * 2 * w.freq + phase * w.speed + w.phaseOffset;
          const y = midY + Math.sin(angle) * maxAmp * baseEnergy * envelope * freqBoost;
          if (x === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
        ctx.restore();
      });
    };

    render();
  }
}

document.addEventListener("DOMContentLoaded", () => {
  if (!window.maya) {
    window.maya = new MayaAssistantController();
  }
});
