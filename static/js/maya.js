/**
 * Maya AI — Remodeled Obsidian Botanical Command Center
 * Multimodal Voice + Slash Commands + Multi-Step Workflows + Live Briefing + Personal Memory
 */

class MayaAssistant {
  constructor() {
    this.isOpen = false;
    this.isExpanded = localStorage.getItem("maya_expanded") === "true";
    this.activeTab = "chat";
    this.state = "INITIALIZING";
    this.currentLanguage = localStorage.getItem("maya_lang") || "en";
    this.activeIdentityKey = this._resolveIdentityKey();
    this.wakeWordEnabled = this._loadScopedWakePreference(this.activeIdentityKey);
    this.neuralVoiceEnabled = localStorage.getItem("maya_neural_voice") !== "false";
    this.handsFreeEnabled = localStorage.getItem("maya_hands_free") !== "false";
    this.privacyMode = localStorage.getItem("maya_privacy_mode") === "true";
    this.strictWakePhrase = localStorage.getItem("maya_ww_strict") !== "false";
    this.speechRate = Math.min(1.5, Math.max(0.7, parseFloat(localStorage.getItem("maya_speech_rate") || "1.02") || 1.02));
    this.speechVolume = Math.min(1.0, Math.max(0.1, parseFloat(localStorage.getItem("maya_speech_volume") || "1.0") || 1.0));

    this.activeRecognition = null;
    this.isStartingCommandRec = false;
    this.isDispatching = false;
    this._requestSeq = 0;
    this._activeRequestId = "";
    this.userTranscript = "";
    this.normalizedTranscript = "";
    this.intentResult = null;
    this.aiResponse = null;
    this.mayaResponse = "";
    this.speechOutput = "";
    this.lastDispatchedText = "";
    this.lastDispatchedAt = 0;
    this.currentUtterance = null;
    this.currentAudio = null;
    this.ttsAbortController = null;
    this._ttsAbortControllers = new Set();
    this._activeAudioBlobUrl = null;
    this._lastVoiceProfile = null;
    this._streamSpeechChain = null;
    this._streamConsumedChars = 0;
    this._streamSpeechReqSeq = 0;
    this.selectedVoice = null;
    this.animationFrameId = null;
    this.lastSpokenText = "";
    this._perf = {};
    this._pendingNavTimer = null;
    this._lastNavTarget = "";
    this._lastNavAt = 0;
    this._queuedPostNavUiActions = [];
    this.requestTimeoutMs = Math.max(
      10000,
      Math.min(120000, Number(localStorage.getItem("maya_request_timeout_ms") || window.MAYA_REQUEST_TIMEOUT_MS || 45000) || 45000)
    );
    this.debugLoggingEnabled =
      localStorage.getItem("maya_debug") === "true" ||
      (typeof window.location?.hostname === "string" &&
        ["localhost", "127.0.0.1", ""].includes(window.location.hostname));
    this._lastSpokenAt = 0;
    this._ttsCooldownUntil = 0;
    this._lastSpeakSig = "";
    this._lastSpeakAt = 0;
    this._speakGen = 0;
    this._ttsKeepAliveTimer = null;
    this._echoResumeTimer = null;
    this._lastWakeTriggerAt = 0;
    this._onSpeechComplete = null;
    this._ttsWatchdog = null;
    this._lifecycleBound = false;
    this._gestureResumeFn = null;
    this._chimeCtx = null;
    this._userDisabledWake = false;
    this._pendingSpeechOnGesture = null;
    this._gestureUnlockBound = false;

    this.diagEvents = [];
    this.diag = {
      detectedLanguage: this.currentLanguage,
      sttStatus: "IDLE",
      aiStatus: "READY",
      ttsStatus: "IDLE",
      detectedIntent: "NONE",
      selectedAction: "NONE",
      actionResult: "NONE",
      currentTranscript: "",
      lastError: "",
    };

    // Studio MediaRecorder state
    this.mediaRecorder = null;
    this.recordedChunks = [];
    this.recordingStream = null;
    this.isRecordingStudio = false;
    this.recordingStopTimer = null;

    // Gemini Live Duplex & Camera Vision state
    this.liveWs = null;
    this.isLiveActive = false;
    this.liveVideoInterval = null;
    this._liveAssistantBubble = null;
    this._liveUserBubble = null;
    this.cameraStream = null;
    this.isCameraOpen = false;
    this._resumeListenAfterNav = false;

    // Multimodal photo attachment state
    this.pendingImageBase64 = null;

    // Live data snapshots
    this.aiCapabilities = { ai_powered: false, tts_available: false, transcribe_available: false, live_available: false };
    this.briefingData = null;
    this.briefingLoaded = false;
    this.urgentCount = 0;
    this.isTriggerHovered = false;
    this.slashIndex = 0;
    this.slashFiltered = [];

    // Live cooking timers
    this.timers = [];
    this.timerInterval = null;
    this.nextTimerId = 1;
    this.gestureArmed = false;

    this.slashCommands = [
      { cmd: "/briefing", desc: "Get your complete daily kitchen briefing" },
      { cmd: "/audit", desc: "Run Smart Pantry Audit (expiry, missing dates, duplicates)" },
      { cmd: "/rescue", desc: "Launch Zero-Waste Expiry Rescue workflow" },
      { cmd: "/plan", desc: "Run Weekly Shopping Prep from your meal plan" },
      { cmd: "/plan-goal ", desc: "Execute an autonomous multi-step kitchen goal" },
      { cmd: "/routine ", desc: "Save, run, or list multi-step voice routines" },
      { cmd: "/substitute ", desc: "Find pantry & allergy-safe ingredient substitutes" },
      { cmd: "/compare ", desc: "Compare store prices across supermarkets" },
      { cmd: "/budget", desc: "Analyze grocery spending & budget baseline" },
      { cmd: "/expiry", desc: "Show items expiring soon or expired" },
      { cmd: "/cart", desc: "Inspect Smart Cart & budget summary" },
      { cmd: "/waste", desc: "Show food waste & efficiency analytics" },
      { cmd: "/web ", desc: "Live Google Search for prices, safety, or nutrition" },
      { cmd: "/remember ", desc: "Save a personal kitchen preference to memory" },
      { cmd: "/memory", desc: "List remembered kitchen preferences" },
      { cmd: "/camera", desc: "Open live camera snap for food/pantry vision" },
      { cmd: "/scan", desc: "Open Kitchen Smart Product Scanner" },
    ];

    this.stateDescriptions = {
      IDLE: { en: "Standby • Voice, text, or /commands", ta: "தயார் • குரல் அல்லது உரை கட்டளை" },
      INITIALIZING: { en: "Initializing Maya voice...", ta: "மாயா குரல் தயாராகிறது..." },
      PERMISSION_REQUIRED: { en: "Microphone permission required", ta: "மைக்ரோஃபோன் அனுமதி தேவை" },
      MIC_UNAVAILABLE: { en: "Microphone unavailable", ta: "மைக்ரோஃபோன் கிடைக்கவில்லை" },
      WAKE_WORD_LISTENING: { en: 'Wake-word standby • Say "Hey Maya"', ta: '"ஹே மாயா" கேட்கிறது' },
      ACTIVATED: { en: "Wake word detected", ta: "மாயா கேட்கிறேன்..." },
      USER_SPEAKING: { en: "Listening...", ta: "உங்கள் குரலைக் கேட்கிறேன்..." },
      PROCESSING: { en: "Processing...", ta: "செயல்படுத்துகிறேன்..." },
      MAYA_SPEAKING: { en: "Speaking...", ta: "பேசுகிறேன்..." },
      INTERRUPTED: { en: "Paused", ta: "நிறுத்தப்பட்டது" },
      ERROR: { en: "Voice error • Tap Speak or type", ta: "பிழை • மீண்டும் முயற்சிக்கவும்" },
    };

    this._injectUI();
    this._initVoices();
    this._bindEvents();
    this._bindGlobalLifecycleEvents();
    this._startWaveformRenderer();
    this._loadBriefing(false);
    this.setState("INITIALIZING");
    this._bootGlobalVoice();
  }

  _esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  _getCsrf() {
    return window.csrfToken || document.querySelector('meta[name="csrf-token"]')?.content || "";
  }

  _injectUI() {
    if (document.getElementById("mayaFloatingContainer")) return;

    const container = document.createElement("div");
    container.id = "mayaFloatingContainer";
    container.className = "state-idle";

    container.innerHTML = `
      <div id="mayaWindow" class="${this.isExpanded ? "is-expanded" : ""}" role="dialog" aria-label="Maya AI Kitchen Command Center">
        <div class="maya-header">
          <div class="maya-header-left">
            <div class="maya-brand-glyph" aria-hidden="true">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M12 3l2.6 6.4L21 12l-6.4 2.6L12 21l-2.6-6.4L3 12l6.4-2.6L12 3z"></path>
              </svg>
            </div>
            <div class="maya-brand-text">
              <div class="maya-title-row">
                <span class="maya-title">Maya AI</span>
                <span class="maya-mode-tag" id="mayaAiModePill">Ready</span>
                <span class="maya-mic-pill" id="mayaMicStatusPill" title="Microphone status">Mic Checking</span>
              </div>
              <div class="maya-subtitle" id="mayaStatusText">Initializing Maya voice...</div>
              <span class="maya-sr-only" id="mayaIntentBadge">Intent: STANDBY</span>
            </div>
          </div>

          <div class="maya-header-actions">
            <button type="button" class="maya-icon-btn" id="mayaStopBtn" title="Stop speaking" aria-label="Stop speaking">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="2"></rect></svg>
            </button>
            <button type="button" class="maya-icon-btn ${this.isExpanded ? "is-active" : ""}" id="mayaExpandBtn" title="Expand or compact workspace" aria-label="Expand workspace">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="15 3 21 3 21 9"></polyline><polyline points="9 21 3 21 3 15"></polyline>
                <line x1="21" y1="3" x2="14" y2="10"></line><line x1="3" y1="21" x2="10" y2="14"></line>
              </svg>
            </button>
            <button type="button" class="maya-icon-btn" id="mayaClearBtn" title="New conversation" aria-label="Clear conversation">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M3 6h18"></path><path d="M8 6V4h8v2"></path><path d="M19 6l-1 14H6L5 6"></path>
              </svg>
            </button>
            <button type="button" class="maya-icon-btn" id="mayaCloseBtn" title="Close Maya (Esc)" aria-label="Close Maya">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                <line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line>
              </svg>
            </button>
          </div>
        </div>

        <div class="maya-tab-bar" role="tablist" aria-label="Maya workspace tabs">
          <button type="button" class="maya-tab-btn is-active" data-tab="chat" role="tab" aria-selected="true">Chat</button>
          <button type="button" class="maya-tab-btn" data-tab="memory" role="tab" aria-selected="false">Memory</button>
        </div>

        <div class="maya-workspace">
          <!-- TAB 1: CHAT & VOICE -->
          <div class="maya-tab-panel is-active" id="mayaTabChat" data-panel="chat">
            <div class="maya-voice-stage">
              <div class="maya-center-orb" id="mayaMainOrb" title="Tap to speak to Maya">
                <span class="maya-orb-pulse" id="mayaStageOrbPulse" aria-hidden="true"></span>
                <canvas id="mayaWaveformCanvas" width="640" height="128"></canvas>
              </div>
              <div class="maya-voice-controls">
                <button type="button" class="maya-speak-btn" id="mayaTapSpeakBtn" title="Tap to speak (Alt+M)">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z"></path>
                    <path d="M19 10v2a7 7 0 0 1-14 0v-2"></path><line x1="12" y1="19" x2="12" y2="22"></line>
                  </svg>
                  <span id="mayaTapSpeakText">Speak</span>
                </button>
                <button type="button" class="maya-studio-btn" id="mayaStudioMicBtn" title="Record Studio AI Voice">
                  <span id="mayaStudioMicText">Studio</span>
                </button>
                <button type="button" class="maya-live-btn" id="mayaLiveBtn" title="Start Gemini Live duplex voice call">
                  <span class="maya-live-dot" aria-hidden="true"></span>
                  <span id="mayaLiveBtnText">Live</span>
                </button>
              </div>
            </div>

            <div class="maya-camera-overlay" id="mayaCameraOverlay" aria-hidden="true">
              <div class="maya-camera-header">
                <span>Live Kitchen Camera</span>
                <button type="button" class="maya-icon-btn" id="mayaCameraCloseBtn" aria-label="Close camera">✕</button>
              </div>
              <div class="maya-camera-stage">
                <video id="mayaCameraVideo" autoplay playsinline muted></video>
              </div>
              <div class="maya-camera-actions">
                <button type="button" class="maya-timer-btn" id="mayaCameraFileBtn">Choose File</button>
                <button type="button" class="maya-btn-confirm" id="mayaCameraCaptureBtn">Capture &amp; Ask Maya</button>
              </div>
            </div>

            <div class="maya-recovery-hint" id="mayaRecoveryHint"></div>
            <div class="maya-timers-bar" id="mayaActiveTimers"></div>

            <div id="mayaTranscriptArea" aria-live="polite">
              <div class="maya-msg maya-msg-assistant">
                <span>Ask anything about your pantry, snap a food photo, or type / for instant workflows.</span>
              </div>
            </div>

            <div class="maya-quick-chips" id="mayaQuickChips"></div>

            <div class="maya-composer-wrap">
              <div class="maya-slash-menu" id="mayaSlashMenu" role="listbox" aria-label="Slash commands"></div>

              <div class="maya-photo-preview" id="mayaPhotoPreview">
                <img id="mayaPhotoThumb" alt="Attached kitchen photo preview" />
                <span>Photo attached — ask Maya to identify, check safety, or add items</span>
                <button type="button" class="maya-photo-remove" id="mayaPhotoRemoveBtn" aria-label="Remove photo">✕</button>
              </div>

              <form id="mayaTextForm" autocomplete="off">
                <input type="file" id="mayaPhotoInput" accept="image/*" capture="environment" style="display:none" />
                <button type="button" class="maya-composer-icon" id="mayaPhotoBtn" title="Attach or snap food photo (or paste image)" aria-label="Attach photo">
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"></path>
                    <circle cx="12" cy="13" r="4"></circle>
                  </svg>
                </button>
                <button type="button" class="maya-composer-icon" id="mayaSlashTriggerBtn" title="Browse /commands" aria-label="Insert slash command">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                    <line x1="16" y1="4" x2="8" y2="20"></line>
                  </svg>
                </button>
                <input type="text" id="mayaTextInput" placeholder="Ask Maya or type / for workflows..." aria-label="Message Maya AI" />
                <button type="submit" class="maya-send-btn" title="Send" aria-label="Send message">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
                    <line x1="22" y1="2" x2="11" y2="13"></line>
                    <polygon points="22 2 15 22 11 13 2 9 22 2"></polygon>
                  </svg>
                </button>
              </form>
            </div>
          </div>

          <!-- TAB 2: PERSONAL MEMORY & VOICE CONTROLS -->
          <div class="maya-tab-panel" id="mayaTabMemory" data-panel="memory">
            <div class="maya-scroll-pane">
              <div class="maya-section-head">
                <span class="maya-section-title">Personal Kitchen Memory</span>
                <button type="button" class="maya-rc-mini-btn" id="mayaClearMemoriesBtn">Clear All</button>
              </div>
              <form class="maya-memory-form" id="mayaAddMemoryForm">
                <select class="maya-input-sm" id="mayaMemCat">
                  <option value="food_preference">Food Preference</option>
                  <option value="shopping_preference">Shopping Habit</option>
                  <option value="favorite_recipe">Favorite Recipe</option>
                  <option value="frequent_product">Frequent Brand</option>
                  <option value="budget">Budget Note</option>
                </select>
                <input type="text" class="maya-input-sm" id="mayaMemKey" placeholder="Label (e.g. milk)" required />
                <div class="maya-memory-form-full">
                  <input type="text" class="maya-input-sm" id="mayaMemVal" placeholder="Value (e.g. Prefers A2 organic toned milk)" required />
                  <button type="submit" class="maya-btn-confirm">Save</button>
                </div>
              </form>
              <div id="mayaMemoryList" class="maya-rc-list"></div>

              <div class="maya-section-head" style="margin-top:4px;">
                <span class="maya-section-title">Voice, Language & Privacy</span>
              </div>
              <div class="maya-settings-card">
                <div class="maya-settings-row">
                  <div><strong>Language</strong><small>Voice & response language</small></div>
                  <div class="maya-lang-seg">
                    <button type="button" class="maya-lang-opt ${this.currentLanguage === "en" ? "is-active" : ""}" data-lang="en">EN</button>
                    <button type="button" class="maya-lang-opt ${this.currentLanguage === "ta" ? "is-active" : ""}" data-lang="ta">தமிழ்</button>
                  </div>
                </div>
                <div class="maya-settings-row">
                  <div><strong>HD Neural Voice</strong><small>Studio speech synthesis</small></div>
                  <div class="maya-switch ${this.neuralVoiceEnabled ? "is-on" : ""}" id="mayaNeuralSwitch" role="switch" aria-checked="${this.neuralVoiceEnabled}" tabindex="0"><div class="maya-switch-thumb"></div></div>
                </div>
                <div class="maya-settings-row">
                  <div><strong>Auto Hands-Free</strong><small>Continue listening after replies</small></div>
                  <div class="maya-switch ${this.handsFreeEnabled ? "is-on" : ""}" id="mayaHandsFreeSwitch" role="switch" aria-checked="${this.handsFreeEnabled}" tabindex="0"><div class="maya-switch-thumb"></div></div>
                </div>
                <div class="maya-settings-row">
                  <div><strong>"Hey Maya" Wake Word</strong><small>Hands-free voice activation</small></div>
                  <div class="maya-switch ${this.wakeWordEnabled ? "is-on" : ""}" id="mayaWwSwitch" role="switch" aria-checked="${this.wakeWordEnabled}" tabindex="0"><div class="maya-switch-thumb"></div></div>
                </div>
                <div class="maya-settings-row">
                  <div><strong>Strict Wake Phrase</strong><small>Require exact "Hey Maya"</small></div>
                  <div class="maya-switch ${this.strictWakePhrase ? "is-on" : ""}" id="mayaStrictWwSwitch" role="switch" aria-checked="${this.strictWakePhrase}" tabindex="0"><div class="maya-switch-thumb"></div></div>
                </div>
                <div class="maya-settings-row">
                  <div><strong>Voice Privacy Mode</strong><small>Local only, zero cloud audio</small></div>
                  <div class="maya-switch ${this.privacyMode ? "is-on" : ""}" id="mayaPrivacySwitch" role="switch" aria-checked="${this.privacyMode}" tabindex="0"><div class="maya-switch-thumb"></div></div>
                </div>
                <div class="maya-settings-row">
                  <div><strong>Speech Speed</strong> <span id="mayaRateVal">${this.speechRate.toFixed(2)}x</span></div>
                  <input type="range" id="mayaRateSlider" min="0.7" max="1.5" step="0.05" value="${this.speechRate}" />
                </div>
                <div class="maya-settings-row">
                  <div><strong>Voice Volume</strong> <span id="mayaVolVal">${Math.round(this.speechVolume * 100)}%</span></div>
                  <input type="range" id="mayaVolSlider" min="0.1" max="1.0" step="0.05" value="${this.speechVolume}" />
                </div>
              </div>

              <div class="maya-section-head" style="margin-top:4px;">
                <span class="maya-section-title">Session History & Diagnostics</span>
                <div style="display:flex;gap:6px;">
                  <button type="button" class="maya-rc-mini-btn" id="mayaShowHistBtn">History</button>
                  <button type="button" class="maya-rc-mini-btn" id="mayaShowDiagBtn">Diagnostics</button>
                </div>
              </div>
              <div id="mayaAuxPanel"></div>
            </div>
          </div>
        </div>
      </div>

      <button type="button" id="mayaTriggerBtn" aria-label="Open Maya AI Assistant" title="Maya AI (Alt+M)">
        <span class="maya-dock-orb" id="mayaDockOrb" aria-hidden="true"></span>
        <canvas id="mayaTriggerWaveCanvas" width="240" height="96"></canvas>
      </button>
    `;

    document.body.appendChild(container);
    this._renderQuickChips(
      this.currentLanguage === "ta"
        ? ["தினசரி சுருக்கம்", "எது காலாவதியாகிறது?", "என்ன சமைக்கலாம்?", "கார்ட் காட்டு", "5 நிமிட டைமர்"]
        : ["Daily briefing", "What's expiring soon?", "/audit", "What can I cook?", "Set 5 min timer"]
    );
  }

  _pickBestVoice(voices, langCode) {
    if (!Array.isArray(voices) || voices.length === 0) return null;
    if (langCode === "ta") {
      const taVoices = voices.filter(
        (v) => v.lang.toLowerCase().startsWith("ta") || v.name.toLowerCase().includes("tamil")
      );
      if (taVoices.length === 0) return null;
      return taVoices
        .slice()
        .sort((a, b) => this._scoreVoice(b, true) - this._scoreVoice(a, true))[0];
    }
    const enVoices = voices.filter((v) => v.lang.toLowerCase().startsWith("en"));
    if (enVoices.length === 0) return null;
    return enVoices
      .slice()
      .sort((a, b) => this._scoreVoice(b, false) - this._scoreVoice(a, false))[0];
  }

  _scoreVoice(v, isTamil = false) {
    const n = String(v?.name || "").toLowerCase();
    const l = String(v?.lang || "").toLowerCase();
    let score = 0;
    if (n.includes("natural") || n.includes("online")) score += 120;
    if (n.includes("google uk english female")) score += 105;
    if (
      ["microsoft aria", "microsoft jenny", "microsoft ava", "microsoft emma", "microsoft libby", "microsoft sonia", "aoede"].some((kw) =>
        n.includes(kw)
      )
    ) {
      score += 95;
    }
    if (
      ["microsoft heera", "microsoft susan", "microsoft hazel", "microsoft zira", "pallavi", "samantha"].some((kw) =>
        n.includes(kw)
      )
    ) {
      score += 75;
    }
    if (n.includes("female")) score += 45;
    if (!isTamil && l === "en-in") score += 22;
    else if (!isTamil && (l === "en-gb" || l === "en-us")) score += 15;
    if (isTamil && l === "ta-in") score += 30;
    if (["george", "ravi", "david", "mark", "guy", "valluvar", "uk english male", "male"].some((kw) => n.includes(kw))) {
      score -= 80;
    }
    if (!v.localService) score += 8;
    return score;
  }

  _formatForNaturalSpeech(text, langCode = "en") {
    let out = String(text || "")
      .replace(/https?:\/\/\S+/gi, "")
      .replace(/[*_`#]+/g, " ")
      .replace(/₹\s*(\d[\d,]*)(?:\.00)?\b/g, (_, amt) => `${amt.replace(/,/g, "")} rupees`)
      .replace(/₹\s*(\d+(?:\.\d+)?)\b/g, "$1 rupees")
      .replace(/\$\s*(\d+(?:\.\d+)?)\b/g, "$1 dollars")
      .replace(/\b(\d+(?:\.\d+)?)\s*(?:kgs?)\b/gi, "$1 kilograms")
      .replace(/\b(\d+(?:\.\d+)?)\s*g\b/gi, "$1 grams")
      .replace(/\b(\d+(?:\.\d+)?)\s*(?:ltrs?|l)\b/gi, "$1 liters")
      .replace(/\b(\d+(?:\.\d+)?)\s*ml\b/gi, "$1 milliliters")
      .replace(/\b(\d+(?:\.\d+)?)\s*pcs?\b/gi, "$1 pieces")
      .replace(/[\r\n]+/g, ". ")
      .replace(/\s*[•|]+\s*/g, ", ")
      .replace(/\s+/g, " ")
      .replace(/\.\s*\./g, ".")
      .trim();
    if (langCode !== "ta") {
      out = out.replace(/\bETA\b/g, "estimated time");
    }
    return out;
  }

  _initVoices() {
    if (!("speechSynthesis" in window)) return;
    const loadVoices = () => {
      const voices = window.speechSynthesis.getVoices();
      if (!voices || voices.length === 0) return;
      this.selectedVoice = this._pickBestVoice(voices, this.currentLanguage);
    };
    loadVoices();
    if (window.speechSynthesis.onvoiceschanged !== undefined) {
      window.speechSynthesis.onvoiceschanged = loadVoices;
    }
  }

  _resolveIdentityKey() {
    try {
      const fb = window.kmFirebase?.getState?.();
      if (fb?.signedIn && fb?.user?.uid) return `user_${fb.user.uid}`;
      const sid = window.currentUser?.session_id;
      if (sid && typeof sid === "string") return sid;
    } catch {}
    return "guest_local";
  }

  _getSessionLogoutStore() {
    return typeof sessionStorage !== "undefined" ? sessionStorage : localStorage;
  }

  _loadScopedWakePreference(identityKey) {
    // Clear legacy persistent logout lock so fresh sessions always recover Hey Maya unless explicitly toggled off
    try { localStorage.removeItem("maya_ww_logged_out"); } catch {}
    if (this._getSessionLogoutStore().getItem("maya_ww_logged_out") === "true" && !String(identityKey || "").startsWith("user_")) {
      return false;
    }
    const scoped = localStorage.getItem(`maya_ww_enabled:${identityKey}`);
    if (scoped === "true") return true;
    if (scoped === "false") return false;
    const legacy = localStorage.getItem("maya_ww_enabled");
    if (legacy === "false") return false;
    return true;
  }

  _saveScopedWakePreference(enable) {
    const val = enable ? "true" : "false";
    const key = this.activeIdentityKey || this._resolveIdentityKey();
    localStorage.setItem(`maya_ww_enabled:${key}`, val);
    localStorage.setItem("maya_ww_enabled", val);
    if (enable) {
      this._userDisabledWake = false;
      try { this._getSessionLogoutStore().removeItem("maya_ww_logged_out"); } catch {}
      try { localStorage.removeItem("maya_ww_logged_out"); } catch {}
    }
  }

  _playActivationChime() {
    if (
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      return;
    }
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    try {
      if (!this._chimeCtx || this._chimeCtx.state === "closed") {
        this._chimeCtx = new AudioCtx();
      }
      if (this._chimeCtx.state === "suspended") {
        void this._chimeCtx.resume().catch(() => {});
      }
      const ctx = this._chimeCtx;
      const now = ctx.currentTime;
      const peakGain = Math.max(0.015, Math.min(0.08, 0.06 * (this.speechVolume || 1.0)));

      const playTone = (freq, startOffset, duration) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(freq, now + startOffset);
        gain.gain.setValueAtTime(0.0001, now + startOffset);
        gain.gain.exponentialRampToValueAtTime(peakGain, now + startOffset + 0.018);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + startOffset + duration);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + startOffset);
        osc.stop(now + startOffset + duration + 0.02);
      };

      playTone(587.33, 0, 0.085);
      playTone(880.0, 0.07, 0.11);
    } catch {}
  }

  _clearGestureResume() {
    if (this._gestureResumeFn) {
      document.removeEventListener("pointerdown", this._gestureResumeFn, true);
      document.removeEventListener("keydown", this._gestureResumeFn, true);
      this._gestureResumeFn = null;
    }
    this.gestureArmed = false;
  }

  _bindGlobalLifecycleEvents() {
    if (this._lifecycleBound) return;
    this._lifecycleBound = true;

    const unlockAudioOnFirstGesture = () => {
      try {
        if (this._chimeCtx && this._chimeCtx.state === "suspended") {
          void this._chimeCtx.resume().catch(() => {});
        }
      } catch {}
      const pending = this._pendingSpeechOnGesture;
      if (pending && "speechSynthesis" in window && !window.speechSynthesis.speaking) {
        this._pendingSpeechOnGesture = null;
        try {
          const utt = new SpeechSynthesisUtterance(pending.text);
          utt.lang = pending.lang;
          utt.rate = pending.rate;
          utt.pitch = pending.pitch;
          utt.volume = this.speechVolume;
          if (pending.voice) utt.voice = pending.voice;
          window.speechSynthesis.speak(utt);
        } catch {}
      }
    };
    document.addEventListener("pointerdown", unlockAudioOnFirstGesture, true);
    document.addEventListener("keydown", unlockAudioOnFirstGesture, true);

    window.addEventListener("km:auth-changed", (ev) => {
      const detail = ev?.detail || {};
      if (!detail.signedIn) {
        if (String(this.activeIdentityKey || "").startsWith("user_")) {
          this.handleAuthLogout();
        }
        return;
      }
      if (!detail.sessionEstablished || !detail.sessionId) return;
      if (detail.sessionId === this.activeIdentityKey) return;

      this._handleAuthenticatedSessionSwitch(detail.sessionId, detail.user);
    });

    document.addEventListener("km:pageloaded", () => {
      const container = document.getElementById("mayaFloatingContainer");
      if (container && !document.body.contains(container)) {
        document.body.appendChild(container);
      }
      this._updateTriggerBadge();
      this._syncKitchenUi();
      this._updateDiagnostics("page_nav");
      setTimeout(() => this._flushQueuedPostNavUiActions(), 120);

      let shouldResumeHandsFree = Boolean(this._resumeListenAfterNav);
      try {
        const until = typeof sessionStorage !== "undefined" ? Number(sessionStorage.getItem("maya_resume_listen_until") || 0) : 0;
        if (until > Date.now()) {
          shouldResumeHandsFree = true;
        }
        if (typeof sessionStorage !== "undefined") sessionStorage.removeItem("maya_resume_listen_until");
      } catch {}

      if (shouldResumeHandsFree && this.handsFreeEnabled && this.state !== "MAYA_SPEAKING") {
        this._resumeListenAfterNav = false;
        setTimeout(() => {
          if (
            this.isOpen &&
            !this.isLiveActive &&
            !this.activeRecognition &&
            !this.isStartingCommandRec &&
            !this.isDispatching &&
            this.state !== "MAYA_SPEAKING"
          ) {
            this.startListeningUserCommand();
          }
        }, 280);
      }
    });
  }

  _resetSessionTransientState() {
    this._clearGestureResume();
    if (this._echoResumeTimer) {
      clearTimeout(this._echoResumeTimer);
      this._echoResumeTimer = null;
    }
    this.interruptSpeech(true);
    if (this.activeRecognition) {
      try { this.activeRecognition.abort(); } catch {}
      this.activeRecognition = null;
    }
    this.isStartingCommandRec = false;
    this.isDispatching = false;
    this._requestSeq += 1;
    this._activeRequestId = "";
    this.userTranscript = "";
    this.normalizedTranscript = "";
    this.intentResult = null;
    this.aiResponse = null;
    this.mayaResponse = "";
    this.speechOutput = "";
    this.lastDispatchedText = "";
    this.lastDispatchedAt = 0;
    this.lastSpokenText = "";
    this.userTranscript = "";
    this.normalizedTranscript = "";
    this.intentResult = null;
    this.aiResponse = null;
    this.mayaResponse = "";
    this.speechOutput = "";
    this._requestSeq = 0;
    this._activeRequestId = "";
    this._pendingNavTimer = null;
    this._lastNavTarget = "";
    this._lastNavAt = 0;
    this.requestTimeoutMs = Math.max(
      10000,
      Math.min(120000, Number(localStorage.getItem("maya_request_timeout_ms") || window.MAYA_REQUEST_TIMEOUT_MS || 45000) || 45000)
    );
    this.debugLoggingEnabled =
      localStorage.getItem("maya_debug") === "true" ||
      (typeof window.location?.hostname === "string" &&
        ["localhost", "127.0.0.1", ""].includes(window.location.hostname));
    this._lastSpokenAt = 0;
    this._ttsCooldownUntil = 0;
    this._lastSpeakSig = "";
    this._lastSpeakAt = 0;
    this._lastWakeTriggerAt = 0;
    this.pendingImageBase64 = null;
    this.timers = [];
    this._renderTimers();
    this._updateTriggerBadge();
    const area = document.getElementById("mayaTranscriptArea");
    if (area) {
      area.innerHTML = "";
      this._appendTranscriptMessage(
        this.currentLanguage === "ta"
          ? "நான் கேட்கிறேன். சமையலறை பற்றி கேளுங்கள்."
          : "Ask anything about your pantry, snap a food photo, or type / for instant workflows.",
        "assistant"
      );
    }
  }

  async _handleAuthenticatedSessionSwitch(nextIdentityKey, user) {
    this._resetSessionTransientState();
    if (window.mayaWakeWord) window.mayaWakeWord.stop();
    if (window.mayaAudio) window.mayaAudio.releaseMicrophone();

    this.activeIdentityKey = nextIdentityKey;
    try { this._getSessionLogoutStore().removeItem("maya_ww_logged_out"); } catch {}
    try { localStorage.removeItem("maya_ww_logged_out"); } catch {}
    this.wakeWordEnabled = this._loadScopedWakePreference(nextIdentityKey);
    const sw = document.getElementById("mayaWwSwitch");
    if (sw) {
      sw.classList.toggle("is-on", this.wakeWordEnabled);
      sw.setAttribute("aria-checked", String(this.wakeWordEnabled));
    }
    this._logDiag("AUTH", `Session initialized for ${user?.email || nextIdentityKey}`);
    this.briefingLoaded = false;
    await this._loadBriefing(false);
    await this._bootGlobalVoice();
  }

  handleAuthLogout() {
    try { this._getSessionLogoutStore().setItem("maya_ww_logged_out", "true"); } catch {}
    this._resetSessionTransientState();
    this._cleanupResources();
    this.activeIdentityKey = "guest_signed_out";
    this.wakeWordEnabled = false;
    const sw = document.getElementById("mayaWwSwitch");
    if (sw) {
      sw.classList.remove("is-on");
      sw.setAttribute("aria-checked", "false");
    }
    this.diag.sttStatus = "IDLE";
    this._logDiag("AUTH", "Signed out — microphone and wake-word listeners released");
    this.setState("IDLE", "Signed out • Mic stopped");
    this._updateDiagnostics("logged_out", "");
  }

  _bindEvents() {
    const triggerBtn = document.getElementById("mayaTriggerBtn");
    const mainOrb = document.getElementById("mayaMainOrb");
    const tapSpeakBtn = document.getElementById("mayaTapSpeakBtn");
    const studioMicBtn = document.getElementById("mayaStudioMicBtn");
    const liveBtn = document.getElementById("mayaLiveBtn");
    const closeBtn = document.getElementById("mayaCloseBtn");
    const clearBtn = document.getElementById("mayaClearBtn");
    const stopBtn = document.getElementById("mayaStopBtn");
    const expandBtn = document.getElementById("mayaExpandBtn");
    const textForm = document.getElementById("mayaTextForm");
    const textInput = document.getElementById("mayaTextInput");
    const photoBtn = document.getElementById("mayaPhotoBtn");
    const photoInput = document.getElementById("mayaPhotoInput");
    const photoRemoveBtn = document.getElementById("mayaPhotoRemoveBtn");
    const slashBtn = document.getElementById("mayaSlashTriggerBtn");
    const cameraCloseBtn = document.getElementById("mayaCameraCloseBtn");
    const cameraCaptureBtn = document.getElementById("mayaCameraCaptureBtn");
    const cameraFileBtn = document.getElementById("mayaCameraFileBtn");

    triggerBtn.addEventListener("mouseenter", () => { this.isTriggerHovered = true; });
    triggerBtn.addEventListener("mouseleave", () => { this.isTriggerHovered = false; });
    triggerBtn.addEventListener("click", () => {
      const wasOpen = this.isOpen;
      this.toggleWindow();
      if (
        !wasOpen &&
        this.isOpen &&
        window.mayaAudio?.permissionState === "granted" &&
        !this.activeRecognition &&
        !this.isStartingCommandRec &&
        !this.isDispatching &&
        this.state !== "MAYA_SPEAKING"
      ) {
        setTimeout(() => {
          if (
            this.isOpen &&
            !this.activeRecognition &&
            !this.isStartingCommandRec &&
            !this.isDispatching &&
            this.state !== "MAYA_SPEAKING"
          ) {
            this.startListeningUserCommand?.();
          }
        }, 180);
      }
    });
    mainOrb.addEventListener("click", () => this.bargeInOrListen());
    tapSpeakBtn.addEventListener("click", () => this.bargeInOrListen());
    studioMicBtn.addEventListener("click", () => this.toggleStudioRecording());
    liveBtn?.addEventListener("click", () => this.toggleLiveSession());
    cameraCloseBtn?.addEventListener("click", () => this.closeCameraSnap());
    cameraCaptureBtn?.addEventListener("click", () => this.captureCameraSnap());
    cameraFileBtn?.addEventListener("click", () => {
      this.closeCameraSnap();
      photoInput.click();
    });
    closeBtn.addEventListener("click", () => this.closeWindow());
    clearBtn.addEventListener("click", () => this.clearHistory());
    stopBtn.addEventListener("click", () => {
      if (this.isLiveActive) this._stopLiveSession(false);
      this.interruptSpeech();
      this.globalStopBackend();
    });

    expandBtn.addEventListener("click", () => {
      this.isExpanded = !this.isExpanded;
      localStorage.setItem("maya_expanded", this.isExpanded ? "true" : "false");
      document.getElementById("mayaWindow")?.classList.toggle("is-expanded", this.isExpanded);
      expandBtn.classList.toggle("is-active", this.isExpanded);
    });

    // Tab switching
    document.querySelectorAll("#mayaFloatingContainer .maya-tab-btn").forEach((btn) => {
      btn.addEventListener("click", () => this.switchTab(btn.dataset.tab));
    });

    // Composer + Slash command autocomplete + Paste/Drop photo
    textForm.addEventListener("submit", (e) => {
      e.preventDefault();
      this._hideSlashMenu();
      const val = textInput.value.trim();
      if (val || this.pendingImageBase64) {
        textInput.value = "";
        this._dispatchUserQuery(val);
      }
    });

    textInput.addEventListener("input", () => {
      const val = textInput.value;
      if (val.startsWith("/")) {
        this._showSlashMenu(val);
      } else {
        this._hideSlashMenu();
      }
    });

    textInput.addEventListener("keydown", (e) => {
      const menu = document.getElementById("mayaSlashMenu");
      if (!menu || !menu.classList.contains("is-open") || this.slashFiltered.length === 0) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        this.slashIndex = (this.slashIndex + 1) % this.slashFiltered.length;
        this._renderSlashItems();
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        this.slashIndex = (this.slashIndex - 1 + this.slashFiltered.length) % this.slashFiltered.length;
        this._renderSlashItems();
      } else if (e.key === "Tab" || (e.key === "Enter" && this.slashFiltered[this.slashIndex])) {
        const chosen = this.slashFiltered[this.slashIndex];
        if (chosen && textInput.value.trim() !== chosen.cmd.trim()) {
          e.preventDefault();
          textInput.value = chosen.cmd;
          this._hideSlashMenu();
          if (!chosen.cmd.endsWith(" ")) {
            textInput.value = "";
            this._dispatchUserQuery(chosen.cmd);
          } else {
            textInput.focus();
          }
        }
      } else if (e.key === "Escape") {
        this._hideSlashMenu();
      }
    });

    textInput.addEventListener("paste", (e) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of items) {
        if (item.type && item.type.startsWith("image/")) {
          const file = item.getAsFile();
          if (file) {
            this._handlePhotoFile(file);
            break;
          }
        }
      }
    });

    const chatPane = document.getElementById("mayaTabChat");
    if (chatPane) {
      chatPane.addEventListener("dragover", (e) => e.preventDefault());
      chatPane.addEventListener("drop", (e) => {
        e.preventDefault();
        const file = e.dataTransfer?.files?.[0];
        if (file && file.type.startsWith("image/")) {
          this._handlePhotoFile(file);
        }
      });
    }

    slashBtn.addEventListener("click", () => {
      const menu = document.getElementById("mayaSlashMenu");
      if (menu && menu.classList.contains("is-open")) {
        this._hideSlashMenu();
      } else {
        textInput.value = "/";
        textInput.focus();
        this._showSlashMenu("/");
      }
    });

    photoBtn.addEventListener("click", () => photoInput.click());
    photoInput.addEventListener("change", (e) => {
      const file = e.target.files?.[0];
      if (file) this._handlePhotoFile(file);
      photoInput.value = "";
    });
    photoRemoveBtn.addEventListener("click", () => this._clearPendingPhoto());

    // Memory form & Voice settings
    document.getElementById("mayaAddMemoryForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const cat = document.getElementById("mayaMemCat")?.value || "food_preference";
      const keyEl = document.getElementById("mayaMemKey");
      const valEl = document.getElementById("mayaMemVal");
      const key = (keyEl?.value || "").trim();
      const val = (valEl?.value || "").trim();
      if (!key || !val) return;
      try {
        const res = await fetch("/api/ai/memory", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-CSRFToken": this._getCsrf() },
          body: JSON.stringify({ category: cat, key, value: val }),
        });
        if (res.ok) {
          if (keyEl) keyEl.value = "";
          if (valEl) valEl.value = "";
          this._loadMemoryTab();
          this._loadBriefing(false);
        }
      } catch {}
    });

    document.getElementById("mayaClearMemoriesBtn")?.addEventListener("click", async () => {
      try {
        await fetch("/api/ai/memory", {
          method: "DELETE",
          headers: { "X-CSRFToken": this._getCsrf() },
        });
        this._loadMemoryTab();
        this._loadBriefing(false);
      } catch {}
    });

    document.getElementById("mayaWwSwitch")?.addEventListener("click", () => this.enableWakeWord(!this.wakeWordEnabled));
    document.getElementById("mayaNeuralSwitch")?.addEventListener("click", (e) => {
      this.neuralVoiceEnabled = !this.neuralVoiceEnabled;
      localStorage.setItem("maya_neural_voice", this.neuralVoiceEnabled ? "true" : "false");
      e.currentTarget.classList.toggle("is-on", this.neuralVoiceEnabled);
      e.currentTarget.setAttribute("aria-checked", String(this.neuralVoiceEnabled));
    });
    document.getElementById("mayaHandsFreeSwitch")?.addEventListener("click", (e) => {
      this.handsFreeEnabled = !this.handsFreeEnabled;
      localStorage.setItem("maya_hands_free", this.handsFreeEnabled ? "true" : "false");
      e.currentTarget.classList.toggle("is-on", this.handsFreeEnabled);
      e.currentTarget.setAttribute("aria-checked", String(this.handsFreeEnabled));
    });
    document.getElementById("mayaStrictWwSwitch")?.addEventListener("click", (e) => {
      this.strictWakePhrase = !this.strictWakePhrase;
      localStorage.setItem("maya_ww_strict", this.strictWakePhrase ? "true" : "false");
      e.currentTarget.classList.toggle("is-on", this.strictWakePhrase);
      if (window.mayaWakeWord) window.mayaWakeWord.setStrictMode(this.strictWakePhrase);
    });
    document.getElementById("mayaPrivacySwitch")?.addEventListener("click", (e) => {
      this.privacyMode = !this.privacyMode;
      localStorage.setItem("maya_privacy_mode", this.privacyMode ? "true" : "false");
      e.currentTarget.classList.toggle("is-on", this.privacyMode);
      if (this.privacyMode && this.isRecordingStudio) this._stopStudioRecording(true);
      if (this.privacyMode && this.isLiveActive) this._stopLiveSession(true);
      this._syncStudioMicVisibility();
      this._loadBriefing(false);
    });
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

    document.querySelectorAll("#mayaFloatingContainer .maya-lang-opt").forEach((opt) => {
      opt.addEventListener("click", (e) => this.setLanguage(e.currentTarget.dataset.lang));
    });

    document.getElementById("mayaShowHistBtn")?.addEventListener("click", () => this._toggleAuxPanel("history"));
    document.getElementById("mayaShowDiagBtn")?.addEventListener("click", () => this._toggleAuxPanel("diag"));

    // Keyboard shortcuts: Alt+M toggle & listen, Esc close
    document.addEventListener("keydown", (e) => {
      if (e.altKey && (e.key === "m" || e.key === "M")) {
        e.preventDefault();
        this.toggleWindow();
        if (this.isOpen) {
          this.switchTab("chat");
          this.startListeningUserCommand();
        }
      } else if (e.key === "Escape" && this.isOpen) {
        const menu = document.getElementById("mayaSlashMenu");
        if (menu && menu.classList.contains("is-open")) {
          this._hideSlashMenu();
        } else {
          this.closeWindow();
        }
      }
    });

    window.addEventListener("offline", () => {
      this.diag.sttStatus = "OFFLINE";
      this._logDiag("NETWORK", "Network offline: cloud speech recognition unavailable; local text mode ready");
      this._updateDiagnostics("offline");
    });
    window.addEventListener("online", () => {
      this.diag.sttStatus = "IDLE";
      this._logDiag("NETWORK", "Network reconnected");
      this._updateDiagnostics("online");
    });

    // Wake word hooks
    if (window.mayaWakeWord) {
      window.mayaWakeWord.onActivated(async (payload) => {
        const now = Date.now();
        if (now - this._lastWakeTriggerAt < 1800) {
          this._logDiag("WAKE", "Suppressed duplicate wake activation inside cooldown");
          return;
        }
        this._lastWakeTriggerAt = now;

        const trailing = typeof payload === "string" ? "" : (payload?.trailingCommand || "");
        this.diag.currentTranscript = typeof payload === "string" ? payload : (payload?.transcript || "");
        this._logDiag("WAKE", `Triggered (${trailing ? `command="${trailing}"` : "awaiting command"})`);

        this.interruptSpeech(true);
        this.openWindow();
        this.switchTab("chat");
        this._playActivationChime();

        if (trailing) {
          const cleanTrailing = trailing
            .replace(/^(?:hey\s+maya|hey\s+maia|hey\s+miya|hai\s+maya|hi\s+maya|ok\s+maya|maya|maia|ஹே\s*மாயா|மாயா)\s*[,:-]?\s*/i, "")
            .trim();
          const tLower = (cleanTrailing || trailing).toLowerCase();
          if (tLower === "stop listening" || tLower === "disable wake word") {
            this.enableWakeWord(false);
            this._appendTranscriptMessage("Voice wake-word listening stopped.", "assistant");
            return;
          }
          if (tLower === "stop" || tLower === "stop maya") {
            this.interruptSpeech(true);
            this.setState("INTERRUPTED", "Maya paused");
            setTimeout(() => this.setState(this.wakeWordEnabled ? "WAKE_WORD_LISTENING" : "IDLE"), 600);
            return;
          }
          if (cleanTrailing) {
            await window.mayaWakeWord.pauseAndWait("PAUSED_COMMAND", 320);
            this.setState("PROCESSING");
            this._dispatchUserQuery(cleanTrailing);
            return;
          }
        }

        this.diag.detectedIntent = "WAKE_LISTENING";
        const badge = document.getElementById("mayaIntentBadge");
        if (badge) badge.textContent = "Intent: WAKE_WORD";
        const greetEn = "Yes, I'm listening. How can I help?";
        const greetText = this.currentLanguage === "ta"
          ? "வணக்கம்! நான் கேட்கிறேன். எப்படி உதவலாம்?"
          : greetEn;
        this._appendTranscriptMessage(greetText, "assistant");
        this.setState("ACTIVATED", this.currentLanguage === "ta" ? "மாயா கேட்கிறேன்..." : "Wake word detected — listening...");

        if (window.mayaWakeWord.isListening || window.mayaWakeWord.isAborting) {
          if (typeof window.mayaWakeWord.pauseAndWait === "function") {
            await window.mayaWakeWord.pauseAndWait("PAUSED_COMMAND", 520);
          } else {
            window.mayaWakeWord.pause("PAUSED_COMMAND");
          }
          await new Promise((r) => setTimeout(r, 60));
        }
        if (this.state === "ACTIVATED" && !this.isStartingCommandRec) {
          this.startListeningUserCommand();
        }
      });

      window.mayaWakeWord.onStatusChange((st) => {
        if (st.reason === "permission_denied" || st.engineState === "PERMISSION_DENIED") {
          // Update runtime state without permanently persisting false to localStorage so granting mic later self-recovers
          this.wakeWordEnabled = false;
          document.getElementById("mayaWwSwitch")?.classList.remove("is-on");
          this.setState("PERMISSION_REQUIRED");
        } else if (st.reason === "permission_required" || st.engineState === "PERMISSION_REQUIRED") {
          this.setState("PERMISSION_REQUIRED");
        } else if (st.reason === "mic_unavailable" || st.reason === "unsupported_browser" || st.engineState === "MIC_UNAVAILABLE" || st.engineState === "UNSUPPORTED") {
          this.setState("MIC_UNAVAILABLE");
        } else if (st.reason === "network_offline" || st.engineState === "SUSPENDED_OFFLINE") {
          this.setState("ERROR", "Network offline — browser speech recognition paused");
        } else if (st.reason === "active" && (this.state === "INITIALIZING" || this.state === "IDLE" || this.state === "PERMISSION_REQUIRED")) {
          this.setState("WAKE_WORD_LISTENING");
        }
        this._updateDiagnostics(st.reason);
      });
      if (typeof window.mayaWakeWord.onDiagnostic === "function") {
        window.mayaWakeWord.onDiagnostic((ev) => this._logDiag(ev.stage || "WAKE_WORD", ev.message || ""));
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
        this._logDiag("MIC_PERM", `Permission -> ${perm}`);
        if (
          perm === "granted" &&
          !this._userDisabledWake &&
          !this._bootingVoice &&
          this.activeIdentityKey !== "guest_signed_out" &&
          window.mayaWakeWord &&
          !window.mayaWakeWord.isListening &&
          !this.activeRecognition &&
          this.state === "PERMISSION_REQUIRED"
        ) {
          this.wakeWordEnabled = true;
          const sw = document.getElementById("mayaWwSwitch");
          if (sw) {
            sw.classList.add("is-on");
            sw.setAttribute("aria-checked", "true");
          }
          void this._armWakeWordOnLoad();
          return;
        }
        this._updateDiagnostics("perm_change");
      });
      window.mayaAudio.on("onDiagnostic", (ev) => this._logDiag(ev.stage || "MIC", ev.message || ""));
    }

    window.addEventListener("beforeunload", () => this._cleanupResources());
    this._updateDiagnostics("init");
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Workspace Navigation & Slash Commands
  // ─────────────────────────────────────────────────────────────────────────

  switchTab(tab) {
    this.activeTab = tab === "memory" ? "memory" : "chat";
    document.querySelectorAll("#mayaFloatingContainer .maya-tab-btn").forEach((btn) => {
      const isAct = btn.dataset.tab === this.activeTab;
      btn.classList.toggle("is-active", isAct);
      btn.setAttribute("aria-selected", String(isAct));
    });
    document.querySelectorAll("#mayaFloatingContainer .maya-tab-panel").forEach((panel) => {
      panel.classList.toggle("is-active", panel.dataset.panel === this.activeTab);
    });

    if (this.activeTab === "memory") this._loadMemoryTab();
  }

  _showSlashMenu(query) {
    const q = String(query || "/").toLowerCase();
    this.slashFiltered = this.slashCommands.filter(
      (c) => c.cmd.toLowerCase().startsWith(q) || c.desc.toLowerCase().includes(q.slice(1))
    );
    this.slashIndex = 0;
    const menu = document.getElementById("mayaSlashMenu");
    if (!menu) return;
    if (this.slashFiltered.length === 0) {
      menu.classList.remove("is-open");
      return;
    }
    this._renderSlashItems();
    menu.classList.add("is-open");
  }

  _renderSlashItems() {
    const menu = document.getElementById("mayaSlashMenu");
    const input = document.getElementById("mayaTextInput");
    if (!menu) return;
    menu.innerHTML = "";
    this.slashFiltered.forEach((item, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `maya-slash-item${idx === this.slashIndex ? " is-selected" : ""}`;
      const cmdSpan = document.createElement("span");
      cmdSpan.className = "maya-slash-cmd";
      cmdSpan.textContent = item.cmd.trim();
      const descSpan = document.createElement("span");
      descSpan.className = "maya-slash-desc";
      descSpan.textContent = item.desc;
      btn.appendChild(cmdSpan);
      btn.appendChild(descSpan);
      btn.addEventListener("click", () => {
        this._hideSlashMenu();
        if (item.cmd.endsWith(" ")) {
          if (input) {
            input.value = item.cmd;
            input.focus();
          }
        } else {
          if (input) input.value = "";
          this._dispatchUserQuery(item.cmd);
        }
      });
      menu.appendChild(btn);
    });
  }

  _hideSlashMenu() {
    document.getElementById("mayaSlashMenu")?.classList.remove("is-open");
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Workflow Execution Card Builder (used in Chat responses)
  // ─────────────────────────────────────────────────────────────────────────

  _buildWorkflowElement(wf, refreshTabOnChange = false) {
    const card = document.createElement("div");
    card.className = "maya-rich-card";

    const hdr = document.createElement("div");
    hdr.className = "maya-rc-header";
    const title = document.createElement("div");
    title.className = "maya-rc-title";
    title.textContent = String(wf.type || "workflow").replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
    const badge = document.createElement("span");
    badge.className = "maya-rc-meta";
    badge.textContent = wf.state || "RUNNING";
    hdr.appendChild(title);
    hdr.appendChild(badge);
    card.appendChild(hdr);

    if (wf.result_summary) {
      const sum = document.createElement("div");
      sum.style.color = "#cbd5e1";
      sum.style.fontSize = "12px";
      sum.textContent = wf.result_summary;
      card.appendChild(sum);
    }

    const stepsList = document.createElement("div");
    stepsList.className = "maya-rc-list";
    (wf.steps || []).forEach((s) => {
      const row = document.createElement("div");
      row.className = "maya-rc-row";
      const left = document.createElement("span");
      left.className = "maya-rc-row-main";
      left.textContent = s.summary ? `${s.name}: ${s.summary}` : s.name;
      left.title = left.textContent;
      const right = document.createElement("span");
      right.className = "maya-rc-meta";
      right.style.color = s.status === "failed" ? "#fda4af" : "#34d399";
      right.textContent = String(s.status || "done").toUpperCase();
      row.appendChild(left);
      row.appendChild(right);
      stepsList.appendChild(row);
    });
    card.appendChild(stepsList);

    if (wf.state === "WAITING_FOR_CONFIRMATION" && wf.id) {
      const actions = document.createElement("div");
      actions.className = "maya-confirm-actions";

      const approveBtn = document.createElement("button");
      approveBtn.type = "button";
      approveBtn.className = "maya-btn-confirm";
      approveBtn.textContent = "Approve & Apply";
      approveBtn.addEventListener("click", async () => {
        approveBtn.disabled = true;
        const res = await fetch(`/api/ai/workflows/${encodeURIComponent(wf.id)}/confirm`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-CSRFToken": this._getCsrf() },
          body: JSON.stringify({ decision: "yes" }),
        });
        if (res.ok) {
          const out = await res.json();
          badge.textContent = out.workflow?.state || "COMPLETED";
          actions.remove();
          this._syncKitchenUi();
        }
      });

      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "maya-btn-cancel";
      cancelBtn.textContent = "Cancel";
      cancelBtn.addEventListener("click", async () => {
        await fetch(`/api/ai/workflows/${encodeURIComponent(wf.id)}/cancel`, {
          method: "POST",
          headers: { "X-CSRFToken": this._getCsrf() },
        });
        badge.textContent = "CANCELLED";
        actions.remove();
      });

      actions.appendChild(approveBtn);
      actions.appendChild(cancelBtn);
      card.appendChild(actions);
    }

    return card;
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Tab 2: Personal Memory & Aux Diagnostics/History
  // ─────────────────────────────────────────────────────────────────────────

  async _loadMemoryTab() {
    const list = document.getElementById("mayaMemoryList");
    if (!list) return;
    try {
      const res = await fetch("/api/ai/memory");
      const data = await res.json();
      const memories = data.memories || [];
      list.innerHTML = "";
      if (memories.length === 0) {
        list.innerHTML = `<div class="maya-empty-note">No saved preferences yet. Add one above or tell Maya "remember I prefer low sodium".</div>`;
        return;
      }
      memories.forEach((m) => {
        const row = document.createElement("div");
        row.className = "maya-rc-row";
        const left = document.createElement("span");
        left.className = "maya-rc-row-main";
        left.textContent = `${m.mem_key}: ${m.mem_value}`;
        left.title = `${m.category} — ${m.mem_value}`;
        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "maya-rc-mini-btn";
        delBtn.textContent = "Remove";
        delBtn.addEventListener("click", async () => {
          await fetch(`/api/ai/memory/${encodeURIComponent(m.id)}`, {
            method: "DELETE",
            headers: { "X-CSRFToken": this._getCsrf() },
          });
          this._loadMemoryTab();
          this._loadBriefing(false);
        });
        row.appendChild(left);
        row.appendChild(delBtn);
        list.appendChild(row);
      });
    } catch {
      list.innerHTML = `<div class="maya-empty-note">Could not load personal memory.</div>`;
    }
  }

  async _toggleAuxPanel(mode) {
    const panel = document.getElementById("mayaAuxPanel");
    if (!panel) return;
    if (this.activeAux === mode) {
      this.activeAux = null;
      panel.innerHTML = "";
      return;
    }
    this.activeAux = mode;
    if (mode === "diag") {
      this._renderDiagPanel(panel);
    } else if (mode === "history") {
      panel.innerHTML = `<div class="maya-empty-note">Loading command history...</div>`;
      try {
        const res = await fetch("/api/maya/history");
        const data = await res.json();
        const turns = (data.history || []).slice(-10).reverse();
        panel.innerHTML = "";
        if (turns.length === 0) {
          panel.innerHTML = `<div class="maya-empty-note">No commands recorded in this session yet.</div>`;
          return;
        }
        const wrap = document.createElement("div");
        wrap.className = "maya-rc-list";
        turns.forEach((t) => {
          const item = document.createElement("div");
          item.className = "maya-history-item";
          const top = document.createElement("div");
          top.style.fontWeight = "700";
          top.style.fontSize = "12px";
          top.style.color = "#ecfdf5";
          top.textContent = t.user;
          const sub = document.createElement("div");
          sub.style.fontSize = "10.5px";
          sub.style.color = "#94a89f";
          sub.textContent = `${t.intent || "CMD"} — ${String(t.maya || "").slice(0, 72)}`;
          item.appendChild(top);
          item.appendChild(sub);
          item.addEventListener("click", () => {
            this.switchTab("chat");
            this._dispatchUserQuery(t.user);
          });
          wrap.appendChild(item);
        });
        panel.appendChild(wrap);
      } catch {
        panel.innerHTML = `<div class="maya-empty-note">Could not load history right now.</div>`;
      }
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Briefing & Window Lifecycle
  // ─────────────────────────────────────────────────────────────────────────

  async _loadBriefing(announceInChat = false) {
    try {
      const res = await fetch(`/api/maya/briefing?lang=${encodeURIComponent(this.currentLanguage)}`);
      if (!res.ok) return;
      const data = await res.json();
      this.briefingData = data;
      this.aiCapabilities = {
        ai_powered: Boolean(data.ai_powered),
        tts_available: Boolean(data.tts_available),
        transcribe_available: Boolean(data.transcribe_available),
        live_available: Boolean(data.live_available),
      };
      this.urgentCount = Number(data.urgent_count || 0);
      this._updateTriggerBadge();
      this._refreshAiModeBadge(data.ai_powered ? "online_cloud" : "offline_deterministic", data.model);

      this._syncStudioMicVisibility();

      fetch(`/api/ai/health?privacy_mode=${this.privacyMode ? "1" : "0"}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((h) => {
          if (h && h.activeMode) this._refreshAiModeBadge(h.activeMode, h.activeProvider);
        })
        .catch(() => {});

      const prompts = data.quick_prompts || data.starter_prompts;
      if (Array.isArray(prompts) && prompts.length > 0) {
        this._renderQuickChips(prompts);
      }

      const greetingText = data.headline || data.greeting;
      if (announceInChat && greetingText) {
        this.switchTab("chat");
        this._appendTranscriptMessage(greetingText, "assistant");
        if (this.isOpen) this.speakText(greetingText, greetingText, false);
      } else if (!this.briefingLoaded && greetingText) {
        this.briefingLoaded = true;
        const area = document.getElementById("mayaTranscriptArea");
        if (area && area.children.length === 1) {
          const span = area.children[0].querySelector("span");
          if (span) span.textContent = greetingText;
        }
      }
    } catch {}
  }

  _syncStudioMicVisibility() {
    const studioBtn = document.getElementById("mayaStudioMicBtn");
    if (studioBtn) {
      studioBtn.style.display =
        !this.privacyMode && this.aiCapabilities.transcribe_available && typeof MediaRecorder !== "undefined"
          ? "inline-flex"
          : "none";
    }
    const liveBtn = document.getElementById("mayaLiveBtn");
    if (liveBtn) {
      liveBtn.style.display =
        !this.privacyMode && this.aiCapabilities.live_available && typeof WebSocket !== "undefined"
          ? "inline-flex"
          : "none";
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
      btn.addEventListener("click", () => this._dispatchUserQuery(text));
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
    this._syncMicStatusPill();
  }

  _syncMicStatusPill() {
    const pill = document.getElementById("mayaMicStatusPill");
    if (!pill) return;
    const wwState = window.mayaWakeWord?.engineState || "STOPPED";
    const audioPerm = window.mayaAudio?.permissionState || "prompt";
    pill.className = "maya-mic-pill";

    if (this.state === "MIC_UNAVAILABLE" || wwState === "UNSUPPORTED" || audioPerm === "unsupported") {
      pill.textContent = "Mic Unavailable";
      pill.classList.add("is-error");
    } else if (this.state === "PERMISSION_REQUIRED" || wwState === "PERMISSION_DENIED" || audioPerm === "denied") {
      pill.textContent = audioPerm === "denied" ? "Mic Blocked" : "Allow Mic";
      pill.classList.add("is-warn");
    } else if (this.state === "USER_SPEAKING" || this.state === "ACTIVATED") {
      pill.textContent = "Mic Listening";
      pill.classList.add("is-live");
    } else if (this.state === "MAYA_SPEAKING") {
      pill.textContent = "Echo Guard";
      pill.classList.add("is-speaking");
    } else if (this.state === "WAKE_WORD_LISTENING" || wwState === "LISTENING") {
      pill.textContent = "Hey Maya Ready";
      pill.classList.add("is-standby");
    } else if (this.state === "INITIALIZING") {
      pill.textContent = "Mic Init";
    } else if (this.state === "ERROR") {
      pill.textContent = "Mic Paused";
      pill.classList.add("is-error");
    } else {
      pill.textContent = "Mic Off";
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
    if (
      !this._userDisabledWake &&
      this.activeIdentityKey !== "guest_signed_out" &&
      window.mayaWakeWord &&
      !window.mayaWakeWord.isListening &&
      !this.activeRecognition &&
      (this.state === "PERMISSION_REQUIRED" || this.gestureArmed)
    ) {
      this.wakeWordEnabled = true;
      void this._armWakeWordOnLoad();
    }
  }

  closeWindow() {
    this.isOpen = false;
    const win = document.getElementById("mayaWindow");
    if (win) win.classList.remove("is-open");
    this._hideSlashMenu();
    this.closeCameraSnap();
    if (this.isLiveActive) this._stopLiveSession(true);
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
    if (window.mayaWakeWord && typeof window.mayaWakeWord.setLanguage === "function") {
      window.mayaWakeWord.setLanguage(lang);
    }
    this._initVoices();
    this.setState(this.state);
    this._loadBriefing(false);
  }

  async _bootGlobalVoice() {
    this._bootingVoice = true;
    try {
      const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (!SpeechRec || !window.mayaWakeWord) {
        this.setState("MIC_UNAVAILABLE", "Speech recognition unavailable in this browser. Type your command below.");
        this._updateDiagnostics("unsupported_browser");
        return;
      }

      let permState = "prompt";
      if (window.mayaAudio && typeof window.mayaAudio.refreshPermissionState === "function") {
        permState = await window.mayaAudio.refreshPermissionState();
      }

      if (permState === "unsupported") {
        this.setState("MIC_UNAVAILABLE", "Microphone API requires HTTPS or localhost.");
        this._updateDiagnostics("mic_unavailable");
        return;
      }

      if (permState === "denied") {
        this.wakeWordEnabled = false;
        this.setState("PERMISSION_REQUIRED", "Microphone access blocked — allow mic in browser site settings.");
        this._updateDiagnostics("permission_denied");
        return;
      }

      if (this.wakeWordEnabled) {
        await this._armWakeWordOnLoad();
      } else {
        this.setState("IDLE");
        this._updateDiagnostics("stopped");
      }
    } finally {
      this._bootingVoice = false;
    }
  }

  async _armWakeWordOnLoad() {
    if (!this.wakeWordEnabled || !window.mayaWakeWord) return;
    this.setState("INITIALIZING");
    const started = await window.mayaWakeWord.start();
    if (started) {
      this._clearGestureResume();
      this.setState("WAKE_WORD_LISTENING");
      this._updateDiagnostics("active", "");
      return;
    }
    const wwState = window.mayaWakeWord.engineState;
    if (wwState === "UNSUPPORTED" || wwState === "MIC_UNAVAILABLE") {
      this.setState("MIC_UNAVAILABLE");
      return;
    }
    if (wwState === "PERMISSION_DENIED" || window.mayaAudio?.permissionState === "denied") {
      this.setState("PERMISSION_REQUIRED", "Microphone access blocked — allow in browser site settings.");
      return;
    }
    this.setState("PERMISSION_REQUIRED");
    if (!this.gestureArmed) {
      this.gestureArmed = true;
      this._updateDiagnostics("needs_gesture", "Allow microphone or click once anywhere to activate 'Hey Maya'.");
      this._gestureResumeFn = async () => {
        this._clearGestureResume();
        if (this.wakeWordEnabled && window.mayaWakeWord && !window.mayaWakeWord.isListening) {
          const ok = await window.mayaWakeWord.start();
          if (ok) {
            this.setState("WAKE_WORD_LISTENING");
            this._updateDiagnostics("active", "");
          }
        }
      };
      document.addEventListener("pointerdown", this._gestureResumeFn, true);
      document.addEventListener("keydown", this._gestureResumeFn, true);
    }
  }

  async enableWakeWord(enable) {
    this.wakeWordEnabled = Boolean(enable);
    this._userDisabledWake = !this.wakeWordEnabled;
    this._saveScopedWakePreference(this.wakeWordEnabled);
    const sw = document.getElementById("mayaWwSwitch");
    if (sw) {
      sw.classList.toggle("is-on", this.wakeWordEnabled);
      sw.setAttribute("aria-checked", String(this.wakeWordEnabled));
    }
    if (this.wakeWordEnabled) {
      if (window.mayaWakeWord) {
        this.setState("INITIALIZING");
        const started = await window.mayaWakeWord.start();
        if (started) {
          this._clearGestureResume();
          this.setState("WAKE_WORD_LISTENING");
          this._updateDiagnostics("active", "");
        } else {
          const wwState = window.mayaWakeWord.engineState;
          this.setState(wwState === "MIC_UNAVAILABLE" || wwState === "UNSUPPORTED" ? "MIC_UNAVAILABLE" : "PERMISSION_REQUIRED");
        }
      }
    } else {
      this._clearGestureResume();
      if (window.mayaWakeWord) window.mayaWakeWord.stop();
      if (window.mayaAudio) window.mayaAudio.releaseMicrophone();
      this.setState("IDLE");
      this._updateDiagnostics("stopped", "");
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Voice Input: SpeechRecognition + Studio AI MediaRecorder
  // ─────────────────────────────────────────────────────────────────────────

  bargeInOrListen() {
    if (this.isLiveActive) {
      window.mayaAudio?.stopPcmPlayback?.();
      this.setState("USER_SPEAKING", "Live call active — speak anytime");
      return;
    }
    const isSpeakingNow =
      this.state === "MAYA_SPEAKING" ||
      Boolean(this.currentAudio) ||
      ("speechSynthesis" in window && Boolean(window.speechSynthesis.speaking));
    if (isSpeakingNow) {
      this.interruptSpeech(true);
    }
    return this.startListeningUserCommand();
  }

  async startListeningUserCommand() {
    if (this.isStartingCommandRec) return;
    this.isStartingCommandRec = true;
    try {
      this.interruptSpeech(true);
      if (this.isRecordingStudio) {
        this._stopStudioRecording(false);
        return;
      }

      let wakeWasBusy = false;
      if (window.mayaWakeWord && (window.mayaWakeWord.isListening || window.mayaWakeWord.isAborting)) {
        wakeWasBusy = true;
        if (typeof window.mayaWakeWord.pauseAndWait === "function") {
          await window.mayaWakeWord.pauseAndWait("PAUSED_COMMAND", 520);
        } else {
          window.mayaWakeWord.pause("PAUSED_COMMAND");
        }
      } else if (window.mayaWakeWord) {
        window.mayaWakeWord.pause("PAUSED_COMMAND");
      }
      if (wakeWasBusy) {
        await new Promise((r) => setTimeout(r, 60));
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
        this.setState("MIC_UNAVAILABLE", msg);
        return;
      }

      // Avoid contending getUserMedia hardware captures during SpeechRecognition when permission is already granted
      if (window.mayaAudio) {
        const perm = typeof window.mayaAudio.refreshPermissionState === "function"
          ? await window.mayaAudio.refreshPermissionState()
          : window.mayaAudio.permissionState;
        if (perm !== "granted") {
          try {
            await window.mayaAudio.requestMicrophone();
            window.mayaAudio.releaseMicrophone();
          } catch (micErr) {
            const isNotFound = micErr && (micErr.name === "NotFoundError" || micErr.name === "DevicesNotFoundError");
            this.diag.sttStatus = isNotFound ? "MIC_UNAVAILABLE" : "MIC_BLOCKED";
            this.diag.lastError = micErr?.message || "Microphone access denied";
            this._logDiag("MIC", this.diag.lastError);
            this.setState(
              isNotFound ? "MIC_UNAVAILABLE" : "PERMISSION_REQUIRED",
              isNotFound
                ? "No microphone detected. Type your command below."
                : "Microphone access required. Allow mic permission or type below."
            );
            return;
          }
        }
      }

      if (this.activeRecognition) {
        try { this.activeRecognition.abort(); } catch {}
        this.activeRecognition = null;
        await new Promise((r) => setTimeout(r, 110));
      }

      this._perf = { recStartAt: Date.now() };
      const cmdLang =
        (window.mayaWakeWord && typeof window.mayaWakeWord._resolveWakeLanguage === "function"
          ? window.mayaWakeWord._resolveWakeLanguage(this.currentLanguage)
          : null) || (this.currentLanguage === "ta" ? "ta-IN" : "en-US");
      this.setState("USER_SPEAKING");
      this.diag.sttStatus = "LISTENING";
      this._logDiag("STT", `Listening (${cmdLang})`);
      this._devLog("recognition_started", { kind: "command", lang: cmdLang });
      const tapBtn = document.getElementById("mayaTapSpeakText");
      if (tapBtn) tapBtn.textContent = "Listening";

      let abortedRetried = false;
      const launchCommandRecognizer = () => {
        const rec = new SpeechRec();
        rec.continuous = false;
        rec.interimResults = true;
        rec.maxAlternatives = 3;
        rec.lang = cmdLang;

        const finalChunks = [];
        const seenFinalIndices = new Set();
        let latestInterim = "";
        let silenceFinalizeTimer = null;
        const clearSilenceTimer = () => {
          if (silenceFinalizeTimer) {
            clearTimeout(silenceFinalizeTimer);
            silenceFinalizeTimer = null;
          }
        };

        rec.onresult = (e) => {
          let interim = "";
          let addedFinal = false;
          for (let i = e.resultIndex; i < e.results.length; ++i) {
            const resItem = e.results[i];
            const txt = resItem.isFinal
              ? this._pickBestCommandAlternative(resItem)
              : (resItem[0]?.transcript || "").trim();
            if (!txt) continue;
            if (resItem.isFinal) {
              if (!seenFinalIndices.has(i)) {
                seenFinalIndices.add(i);
                finalChunks.push(txt);
                addedFinal = true;
              }
            } else {
              interim += (interim ? " " : "") + txt;
            }
          }
          if (interim) latestInterim = interim;
          const liveText = finalChunks.join(" ").trim() || interim;
          if (liveText) {
            this.diag.currentTranscript = liveText;
            const statusText = document.getElementById("mayaStatusText");
            if (statusText) statusText.textContent = `"${liveText}"`;
            this._renderLiveDiagIfOpen();
          }
          // Eliminate Chromium's post-utterance wait after final results while giving humans breathing room mid-phrase
          if (addedFinal && finalChunks.length > 0) {
            clearSilenceTimer();
            silenceFinalizeTimer = setTimeout(() => {
              if (this.activeRecognition === rec) {
                try { rec.stop(); } catch {}
              }
            }, 160);
          } else if (interim && interim.length >= 2) {
            clearSilenceTimer();
            silenceFinalizeTimer = setTimeout(() => {
              if (this.activeRecognition === rec) {
                try { rec.stop(); } catch {}
              }
            }, 1550);
          }
        };

        rec.onerror = (e) => {
          clearSilenceTimer();
          if (this.activeRecognition !== rec) return;
          if (e.error === "aborted" && !abortedRetried && !latestInterim && finalChunks.length === 0 && Date.now() - (this._perf?.recStartAt || 0) < 700) {
            abortedRetried = true;
            this.activeRecognition = null;
            setTimeout(() => {
              if (this.state === "USER_SPEAKING") {
                launchCommandRecognizer();
              }
            }, 220);
            return;
          }
          this.diag.sttStatus = `ERROR (${e.error})`;
          if (tapBtn) tapBtn.textContent = "Speak";
          if (!this.wakeWordEnabled && window.mayaAudio) window.mayaAudio.releaseMicrophone();
          if (e.error === "not-allowed" || e.error === "service-not-allowed") {
            this.wakeWordEnabled = false;
            this.diag.lastError = "Microphone permission required.";
            this._logDiag("STT_ERR", this.diag.lastError);
            this.setState("PERMISSION_REQUIRED", this.diag.lastError);
            this._updateDiagnostics("permission_denied", "Click Allow Microphone or check browser site settings.");
            return;
          }
          if (e.error === "audio-capture") {
            this.diag.lastError = "Microphone hardware unavailable or busy.";
            this._logDiag("STT_ERR", this.diag.lastError);
            this.setState("MIC_UNAVAILABLE", this.diag.lastError);
            this._updateDiagnostics("mic_unavailable", this.diag.lastError);
            return;
          }
          if (e.error !== "no-speech" && e.error !== "aborted") {
            if (
              e.error === "network" &&
              !this.privacyMode &&
              this.aiCapabilities.transcribe_available &&
              typeof MediaRecorder !== "undefined"
            ) {
              this._logDiag("STT_FALLBACK", "Browser speech network error -> switching to Studio AI Mic");
              this.toggleStudioRecording();
              return;
            }
            const hint = e.error === "network" ? "Browser speech unreachable. Type below." : `Speech error: ${e.error}`;
            this.diag.lastError = hint;
            this._logDiag("STT_ERR", hint);
            this.setState("ERROR", hint);
            this._updateDiagnostics("stt_error", hint);
          } else {
            this.diag.sttStatus = "IDLE";
            this.setState(
              this.wakeWordEnabled ? "WAKE_WORD_LISTENING" : "IDLE",
              this.wakeWordEnabled ? 'Didn\'t catch that • Say "Hey Maya" + command' : null
            );
          }
          if (this.wakeWordEnabled && window.mayaWakeWord) window.mayaWakeWord.resume(450);
        };

        rec.onend = () => {
          clearSilenceTimer();
          if (this.activeRecognition !== rec) return;
          this.activeRecognition = null;
          this.diag.sttStatus = "IDLE";
          if (tapBtn) tapBtn.textContent = "Speak";
          if (!this.wakeWordEnabled && window.mayaAudio) window.mayaAudio.releaseMicrophone();
          const sttMs = this._perf?.recStartAt ? Date.now() - this._perf.recStartAt : null;
          this._devLog("recognition_stopped", { kind: "command", sttMs });
          const rawFinal = finalChunks.join(" ").trim();
          const finalTranscript = rawFinal || (latestInterim.trim().length >= 3 ? latestInterim.trim() : "");
          if (finalTranscript) {
            this._devLog("final_transcript_received", { length: finalTranscript.length, isFinalChunk: Boolean(rawFinal) });
          }
          if (finalTranscript && !this._isAcousticSelfEcho(finalTranscript)) {
            this._logDiag("STT_FINAL", `"${finalTranscript}"`);
            this._dispatchUserQuery(finalTranscript);
          } else {
            if (finalTranscript) this._logDiag("ECHO_GUARD", `Ignored acoustic self-echo "${finalTranscript}"`);
            if (this.wakeWordEnabled && window.mayaWakeWord) {
              window.mayaWakeWord.resume(500);
              this.setState(
                "WAKE_WORD_LISTENING",
                finalTranscript ? null : 'Didn\'t catch that • Say "Hey Maya" + command'
              );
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
          if (tapBtn) tapBtn.textContent = "Speak";
          this.setState("ERROR", "Voice input busy. Tap again or type below.");
          if (this.wakeWordEnabled && window.mayaWakeWord) window.mayaWakeWord.resume();
        }
      };

      launchCommandRecognizer();
    } finally {
      this.isStartingCommandRec = false;
    }
  }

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
      if (btnText) btnText.textContent = "Stop";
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
        if (btnText) btnText.textContent = "Studio";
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
            headers: { "Content-Type": "application/json", "X-CSRFToken": this._getCsrf() },
            body: JSON.stringify({ audio: base64, mime_type: mimeType.split(";")[0], language: this.currentLanguage }),
          });
          const data = await res.json();
          if (res.ok && data.text) this._dispatchUserQuery(data.text);
          else this.setState("ERROR", data.error || "Could not transcribe audio.");
        } catch {
          this.setState("ERROR", "Studio transcription failed. Try Speak or text.");
        }
      };

      recorder.start();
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
  // Gemini Live Duplex Voice & Live Camera Snap
  // ─────────────────────────────────────────────────────────────────────────

  async toggleLiveSession() {
    if (this.isLiveActive) {
      this._stopLiveSession(false);
      return;
    }
    await this._startLiveSession();
  }

  async _startLiveSession() {
    if (this.privacyMode) {
      this.setState("ERROR", "Gemini Live voice call is disabled in Voice Privacy Mode.");
      return;
    }
    if (typeof WebSocket === "undefined" || !window.mayaAudio?.startPcmCapture) {
      this.setState("ERROR", "Live duplex audio requires WebSocket and Web Audio support.");
      return;
    }
    this.interruptSpeech(true);
    if (this.activeRecognition) {
      try { this.activeRecognition.abort(); } catch {}
      this.activeRecognition = null;
    }
    if (window.mayaWakeWord) window.mayaWakeWord.pause("PAUSED_LIVE");

    const liveBtn = document.getElementById("mayaLiveBtn");
    const liveBtnText = document.getElementById("mayaLiveBtnText");
    if (liveBtn) liveBtn.classList.add("is-live");
    if (liveBtnText) liveBtnText.textContent = "End Live";
    this.setState("INITIALIZING", "Connecting Gemini Live duplex voice...");

    try {
      const res = await fetch("/api/maya/live-ticket", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-CSRFToken": this._getCsrf() },
        body: JSON.stringify({
          language: this.currentLanguage,
          page_context: window.location?.pathname || "/kitchen",
          privacy_mode: this.privacyMode,
        }),
      });
      const ticketData = await res.json().catch(() => ({}));
      if (!res.ok || !ticketData.ticket) {
        throw new Error(ticketData.error || "Unable to start Gemini Live session.");
      }

      const proto = window.location?.protocol === "https:" ? "wss:" : "ws:";
      const wsUrl = `${proto}//${window.location.host}${ticketData.ws_path || "/ws/maya-live"}?ticket=${encodeURIComponent(ticketData.ticket)}`;
      const ws = new WebSocket(wsUrl);
      this.liveWs = ws;
      this.isLiveActive = true;
      this._liveAssistantBubble = null;
      this._liveUserBubble = null;

      ws.onopen = async () => {
        try {
          await window.mayaAudio.startPcmCapture((pcmBase64) => {
            if (this.liveWs === ws && ws.readyState === 1) {
              ws.send(JSON.stringify({ type: "audio", mime_type: "audio/pcm;rate=16000", data: pcmBase64 }));
            }
          });
        } catch (micErr) {
          this.setState("PERMISSION_REQUIRED", micErr?.message || "Microphone required for Live call.");
          this._stopLiveSession(true);
        }
      };

      ws.onmessage = (ev) => {
        let msg = null;
        try {
          msg = JSON.parse(String(ev.data || "{}"));
        } catch {
          return;
        }
        if (msg.type === "ready") {
          this.setState("USER_SPEAKING", "Live call active — speak anytime");
          this._logDiag("LIVE", "Gemini Live duplex connected");
        } else if (msg.type === "audio" && msg.data) {
          this.setState("MAYA_SPEAKING", "Maya Live speaking — tap orb to interrupt");
          window.mayaAudio?.enqueuePcm24k?.(msg.data, this.speechVolume);
        } else if (msg.type === "interrupted") {
          window.mayaAudio?.stopPcmPlayback?.();
          this._liveAssistantBubble = null;
          this.setState("USER_SPEAKING", "Listening...");
        } else if (msg.type === "input_transcript" && msg.text) {
          this._appendLiveTranscriptDelta("user", msg.text);
        } else if (msg.type === "output_transcript" && msg.text) {
          this._appendLiveTranscriptDelta("assistant", msg.text);
        } else if (msg.type === "turn_complete") {
          this._liveAssistantBubble = null;
          this._liveUserBubble = null;
          this.setState("USER_SPEAKING", "Live call active — speak anytime");
        } else if (msg.type === "ui_bundle") {
          if (Array.isArray(msg.actions_executed) && msg.actions_executed.length > 0) {
            this._renderActionPills(msg.actions_executed);
          }
          if (msg.rich_card) this._renderRichCard(msg.rich_card);
          if (msg.timer && msg.timer.seconds > 0) {
            this.startTimer(msg.timer.label || "Kitchen Timer", msg.timer.seconds);
          }
          if (Array.isArray(msg.ui_actions) && msg.ui_actions.length > 0) {
            this._executeUiActions(msg.ui_actions);
          }
          if (msg.navigate_to) this._executePageNavigation(msg.navigate_to);
          if (msg.refresh_ui) this._syncKitchenUi();
          if (Array.isArray(msg.suggestions) && msg.suggestions.length > 0) {
            this._renderQuickChips(msg.suggestions);
          }
        } else if (msg.type === "error") {
          this.setState("ERROR", msg.error || "Live call error.");
          this._stopLiveSession(true);
        }
      };

      ws.onerror = () => {
        if (this.liveWs === ws) {
          this.setState("ERROR", "Gemini Live connection interrupted.");
          this._stopLiveSession(true);
        }
      };

      ws.onclose = () => {
        if (this.liveWs === ws) {
          this._stopLiveSession(false);
        }
      };
    } catch (err) {
      this.isLiveActive = false;
      this.liveWs = null;
      if (liveBtn) liveBtn.classList.remove("is-live");
      if (liveBtnText) liveBtnText.textContent = "Live";
      this.setState("ERROR", err?.message || "Could not start Gemini Live voice.");
      if (this.wakeWordEnabled && window.mayaWakeWord) window.mayaWakeWord.resume(350);
    }
  }

  _appendLiveTranscriptDelta(role, chunkText) {
    const area = document.getElementById("mayaTranscriptArea");
    if (!area || !chunkText) return;
    const key = role === "user" ? "_liveUserBubble" : "_liveAssistantBubble";
    if (!this[key]) {
      const msg = document.createElement("div");
      msg.className = `maya-msg maya-msg-${role}`;
      const span = document.createElement("span");
      span.textContent = chunkText;
      msg.appendChild(span);
      area.appendChild(msg);
      this[key] = span;
    } else {
      const prev = this[key].textContent || "";
      this[key].textContent = prev ? `${prev}${/^\s/.test(chunkText) ? "" : " "}${chunkText}`.trim() : chunkText;
    }
    area.scrollTop = area.scrollHeight;
  }

  _stopLiveSession(silent = false) {
    if (this.liveVideoInterval) {
      clearInterval(this.liveVideoInterval);
      this.liveVideoInterval = null;
    }
    const ws = this.liveWs;
    this.liveWs = null;
    this.isLiveActive = false;
    this._liveAssistantBubble = null;
    this._liveUserBubble = null;
    if (ws) {
      try {
        if (ws.readyState === 1) ws.send(JSON.stringify({ type: "stop" }));
        ws.close();
      } catch {}
    }
    window.mayaAudio?.stopPcmCapture?.();
    window.mayaAudio?.stopPcmPlayback?.();
    if (!this.wakeWordEnabled) {
      window.mayaAudio?.releaseMicrophone?.();
    }
    const liveBtn = document.getElementById("mayaLiveBtn");
    const liveBtnText = document.getElementById("mayaLiveBtnText");
    if (liveBtn) liveBtn.classList.remove("is-live");
    if (liveBtnText) liveBtnText.textContent = "Live";
    if (!silent) {
      if (this.wakeWordEnabled && window.mayaWakeWord) {
        window.mayaWakeWord.resume(350);
        this.setState("WAKE_WORD_LISTENING");
      } else {
        this.setState("IDLE");
      }
    }
  }

  async openCameraSnap() {
    this.openWindow();
    this.switchTab("chat");
    const overlay = document.getElementById("mayaCameraOverlay");
    const video = document.getElementById("mayaCameraVideo");
    if (!navigator.mediaDevices?.getUserMedia || !overlay || !video) {
      document.getElementById("mayaPhotoInput")?.click();
      return;
    }
    try {
      this.closeCameraSnap();
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment" },
        audio: false,
      });
      const hasVideoTrack = typeof stream?.getVideoTracks === "function" && stream.getVideoTracks().length > 0;
      if (!hasVideoTrack) {
        if (typeof stream?.getTracks === "function") {
          stream.getTracks().forEach((t) => {
            try {
              t.stop();
            } catch {}
          });
        }
        throw new Error("No video camera track available");
      }
      this.cameraStream = stream;
      this.isCameraOpen = true;
      video.srcObject = stream;
      overlay.classList.add("is-open");
      overlay.setAttribute("aria-hidden", "false");

      if (this.isLiveActive && this.liveWs && !this.liveVideoInterval) {
        this.liveVideoInterval = setInterval(() => this._sendLiveCameraFrame(), 1100);
      }
    } catch {
      this.closeCameraSnap();
      this._updateDiagnostics("camera_unavailable", "Camera permission denied or unavailable — pick an image file instead.");
      document.getElementById("mayaPhotoInput")?.click();
    }
  }

  _sendLiveCameraFrame() {
    if (!this.isLiveActive || !this.liveWs || this.liveWs.readyState !== 1 || !this.isCameraOpen) return;
    const video = document.getElementById("mayaCameraVideo");
    if (!video || !video.videoWidth || !video.videoHeight) return;
    const w = Math.min(640, video.videoWidth);
    const h = Math.round((video.videoHeight / video.videoWidth) * w);
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    canvas.getContext("2d")?.drawImage(video, 0, 0, w, h);
    const dataUri = canvas.toDataURL("image/jpeg", 0.72);
    const rawB64 = dataUri.split(",")[1] || "";
    if (rawB64) {
      this.liveWs.send(JSON.stringify({ type: "video", mime_type: "image/jpeg", data: rawB64 }));
    }
  }

  captureCameraSnap() {
    const video = document.getElementById("mayaCameraVideo");
    if (!video || !video.videoWidth || !video.videoHeight) {
      this.closeCameraSnap();
      document.getElementById("mayaPhotoInput")?.click();
      return;
    }
    const maxDim = 960;
    let w = video.videoWidth;
    let h = video.videoHeight;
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
    canvas.getContext("2d")?.drawImage(video, 0, 0, w, h);
    this.pendingImageBase64 = canvas.toDataURL("image/jpeg", 0.84);
    const preview = document.getElementById("mayaPhotoPreview");
    const thumb = document.getElementById("mayaPhotoThumb");
    if (thumb) thumb.src = this.pendingImageBase64;
    if (preview) preview.classList.add("is-visible");

    if (this.isLiveActive && this.liveWs && this.liveWs.readyState === 1) {
      const rawB64 = this.pendingImageBase64.split(",")[1] || "";
      if (rawB64) this.liveWs.send(JSON.stringify({ type: "video", mime_type: "image/jpeg", data: rawB64 }));
    }
    this.closeCameraSnap();
    document.getElementById("mayaTextInput")?.focus();
  }

  closeCameraSnap() {
    if (this.liveVideoInterval) {
      clearInterval(this.liveVideoInterval);
      this.liveVideoInterval = null;
    }
    if (this.cameraStream) {
      try {
        this.cameraStream.getTracks().forEach((t) => t.stop());
      } catch {}
      this.cameraStream = null;
    }
    const video = document.getElementById("mayaCameraVideo");
    if (video) video.srcObject = null;
    const overlay = document.getElementById("mayaCameraOverlay");
    if (overlay) {
      overlay.classList.remove("is-open");
      overlay.setAttribute("aria-hidden", "true");
    }
    this.isCameraOpen = false;
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Multimodal Photo Compression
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
        canvas.getContext("2d").drawImage(img, 0, 0, w, h);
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
    document.getElementById("mayaPhotoPreview")?.classList.remove("is-visible");
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Chat Dispatch & Rich Interactive Cards
  // ─────────────────────────────────────────────────────────────────────────

  _devLog(stage, details = {}) {
    if (!this.debugLoggingEnabled) return;
    try {
      const sanitized = {};
      for (const [k, v] of Object.entries(details || {})) {
        if (/token|key|secret|auth|password|transcript/i.test(k) && typeof v === "string") {
          sanitized[k] = `[redacted:${v.length}chars]`;
        } else {
          sanitized[k] = v;
        }
      }
      console.debug(`[MayaVoice] ${stage}`, sanitized);
    } catch {}
  }

  _normalizeEchoText(str) {
    return String(str || "")
      .toLowerCase()
      .replace(/^(?:hey\s+maya|hey\s+maia|maya|ஹே\s*மாயா|மாயா)\s*[,:-]?\s*/i, "")
      .replace(/[^\p{L}\p{N}\s]/gu, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  _isAcousticSelfEcho(transcript) {
    const rawStr = String(transcript || "").trim();
    const clean = this._normalizeEchoText(rawStr);
    if (!clean) return true;
    const isSpeakingNow =
      this.state === "MAYA_SPEAKING" ||
      Boolean(this.currentAudio) ||
      ("speechSynthesis" in window && Boolean(window.speechSynthesis.speaking));
    if (isSpeakingNow) return true;

    // Never block an explicit wake-word-prefixed user command once TTS has finished
    if (/^(?:hey|hai|hi|ok)\s+(?:maya|maia|miya)|^ஹே\s*மாயா/i.test(rawStr)) {
      return false;
    }

    // Check tight post-TTS hardware decay tail (1400ms) so legitimate follow-up commands are not falsely rejected
    const withinImmediateTail = Date.now() - (this._lastSpokenAt || 0) < 1400;
    const prevSpoken = this._normalizeEchoText(this.lastSpokenText || this.speechOutput || "");
    if (!withinImmediateTail || !prevSpoken) return false;
    if (clean === prevSpoken) return true;
    if (clean.length >= 14 && prevSpoken.includes(clean)) return true;

    const spokenWords = new Set(prevSpoken.split(" ").filter((w) => w.length > 2));
    const heardWords = clean.split(" ").filter((w) => w.length > 2);
    if (heardWords.length >= 3 && spokenWords.size >= 3) {
      const hits = heardWords.filter((w) => spokenWords.has(w)).length;
      if (hits / heardWords.length >= 0.8) return true;
    }
    return false;
  }

  async _dispatchUserQuery(text) {
    const userTranscript = String(text || "").trim();
    const normalizedTranscript =
      userTranscript
        .replace(/^(?:hey\s+maya|hey\s+maia|hey\s+miya|hai\s+maya|hi\s+maya|ok\s+maya|maya|maia|ஹே\s*மாயா|மாயா)\s*[,:-]?\s+/i, "")
        .trim() || userTranscript;
    if (/^\/camera$/i.test(normalizedTranscript) && !this.pendingImageBase64) {
      await this.openCameraSnap();
      return;
    }
    const attachedImage = this.pendingImageBase64;
    if (!normalizedTranscript && !attachedImage) return;
    if (!attachedImage && this._isAcousticSelfEcho(userTranscript)) {
      this._logDiag("ECHO_GUARD", `Blocked probable self-echo transcript`);
      return;
    }

    const now = Date.now();
    if (this.isDispatching && normalizedTranscript && normalizedTranscript === this.lastDispatchedText) {
      this._logDiag("DEDUP", `Ignored duplicate in-flight "${normalizedTranscript}"`);
      return;
    }
    if (normalizedTranscript && normalizedTranscript === this.lastDispatchedText && now - this.lastDispatchedAt < 1500 && !attachedImage) {
      this._logDiag("DEDUP", `Debounced rapid repeat "${normalizedTranscript}"`);
      return;
    }

    const reqSeq = ++this._requestSeq;
    const clientReqId = `req_${reqSeq}_${now}`;
    this._activeRequestId = clientReqId;
    this.isDispatching = true;
    this.userTranscript = userTranscript;
    this.normalizedTranscript = normalizedTranscript;
    this.lastDispatchedText = normalizedTranscript;
    this.lastDispatchedAt = now;

    this.switchTab("chat");
    this._clearPendingPhoto();
    this.diag.currentTranscript = normalizedTranscript || "[Photo Attached]";
    this.diag.aiStatus = "PROCESSING";
    this._logDiag("AI_REQ", `"${normalizedTranscript || "photo"}"`);
    this._devLog("command_dispatched", { requestId: clientReqId, seq: reqSeq, hasImage: Boolean(attachedImage) });

    this.setState("PROCESSING");
    const tapBtn = document.getElementById("mayaTapSpeakText");
    if (tapBtn) tapBtn.textContent = "Thinking";

    this._appendTranscriptMessage(normalizedTranscript || "Analyze this kitchen photo", "user", attachedImage);

    const csrfToken = this._getCsrf();
    const timeoutMs = this.requestTimeoutMs || 45000;
    const reqController = typeof AbortController === "function" ? new AbortController() : null;
    const reqTimer = reqController ? setTimeout(() => reqController.abort(), timeoutMs) : null;
    const tReqStart = Date.now();
    let streamBubbleEl = null;
    try {
      const payload = {
        text: normalizedTranscript,
        language: this.currentLanguage,
        page_context: window.location.pathname || "/kitchen",
        image: attachedImage,
        privacy_mode: this.privacyMode,
        source: "interactive",
        request_id: clientReqId,
        csrf_token: csrfToken,
      };
      const endpoint = !attachedImage && typeof ReadableStream !== "undefined" ? "/api/maya/chat/stream" : "/api/maya/chat";
      const fetchOpts = {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-CSRFToken": csrfToken },
        body: JSON.stringify(payload),
      };
      if (reqController) fetchOpts.signal = reqController.signal;
      const res = await fetch(endpoint, fetchOpts);
      if (reqSeq !== this._requestSeq) {
        this._devLog("stale_response_discarded", { requestId: clientReqId, seq: reqSeq });
        return;
      }
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || `HTTP ${res.status}`);
      }

      let data = null;
      let firstTokenAt = 0;
      let streamedText = "";
      let streamSpokenCursor = 0;
      let streamVoiceQueue = [];
      let streamVoiceBusy = false;
      let earlyVoiceStarted = false;
      const startEarlyVoiceTurn = () => {
        if (earlyVoiceStarted) return;
        earlyVoiceStarted = true;
        this._streamSpeechReqSeq = reqSeq;
        this._streamConsumedChars = 0;
      };
      const drainEarlyVoiceQueue = async () => {
        if (streamVoiceBusy) return;
        streamVoiceBusy = true;
        try {
          while (streamVoiceQueue.length > 0 && reqSeq === this._requestSeq) {
            const segText = streamVoiceQueue.shift();
            if (!segText) continue;
            await new Promise((resolve) => {
              this._speakIncrementalSegment(segText, () => resolve());
            });
          }
        } finally {
          streamVoiceBusy = false;
        }
      };

      const contentType = String(res.headers?.get?.("content-type") || "").toLowerCase();
      if (contentType.includes("x-ndjson") && res.body && typeof res.body.getReader === "function") {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          if (reqSeq !== this._requestSeq) return;
          buffer += decoder.decode(value, { stream: true });
          let nl = buffer.indexOf("\n");
          while (nl !== -1) {
            const line = buffer.slice(0, nl).trim();
            buffer = buffer.slice(nl + 1);
            if (line) {
              try {
                const evt = JSON.parse(line);
                if (evt.type === "token" && evt.delta) {
                  if (!firstTokenAt) {
                    firstTokenAt = Date.now();
                    this._devLog("api_first_token", { requestId: clientReqId, firstTokenMs: firstTokenAt - tReqStart });
                  }
                  streamedText += evt.delta;
                  const area = document.getElementById("mayaTranscriptArea");
                  if (area && !streamedText.trim().startsWith("{")) {
                    if (!streamBubbleEl) {
                      streamBubbleEl = document.createElement("div");
                      streamBubbleEl.className = "maya-msg maya-msg-assistant is-streaming";
                      area.appendChild(streamBubbleEl);
                    }
                    streamBubbleEl.textContent = streamedText;
                    area.scrollTop = area.scrollHeight;
                  }
                  // Pipeline complete sentences to voice immediately instead of waiting for entire generation
                  if (!streamedText.trim().startsWith("{") && "speechSynthesis" in window) {
                    const pendingSlice = streamedText.slice(streamSpokenCursor);
                    const boundaryMatch = pendingSlice.match(/^([\s\S]{18,}?[.!?।])(?:\s|$)/);
                    if (boundaryMatch && boundaryMatch[1]) {
                      const sentence = boundaryMatch[1].trim();
                      streamSpokenCursor += boundaryMatch[0].length;
                      this._streamConsumedChars = streamSpokenCursor;
                      if (sentence) {
                        startEarlyVoiceTurn();
                        streamVoiceQueue.push(sentence);
                        void drainEarlyVoiceQueue();
                      }
                    }
                  }
                } else if (evt.type === "done" && evt.data) {
                  data = evt.data;
                } else if (evt.type === "error") {
                  throw new Error(evt.error || "Streaming error");
                }
              } catch (parseErr) {
                if (parseErr && parseErr.message && parseErr.message !== "Unexpected end of JSON input") {
                  // Ignore partial non-JSON lines cleanly
                }
              }
            }
            nl = buffer.indexOf("\n");
          }
        }
      } else {
        data = await res.json();
      }

      if (streamBubbleEl && streamBubbleEl.parentNode) {
        streamBubbleEl.parentNode.removeChild(streamBubbleEl);
        streamBubbleEl = null;
      }
      if (reqSeq !== this._requestSeq) {
        this._devLog("stale_response_discarded", { requestId: data?.requestId || clientReqId, seq: reqSeq });
        return;
      }
      if (!data) throw new Error("Empty response from Maya endpoint");
      this._devLog("perf_timing", {
        requestId: data?.requestId || clientReqId,
        apiFirstTokenMs: firstTokenAt ? firstTokenAt - tReqStart : Date.now() - tReqStart,
        apiTotalMs: Date.now() - tReqStart,
        provider: data?.ai_provider || "unknown",
        model: data?.engine || "unknown",
      });
      this.diag.aiStatus = data.engine || "DONE";
      // Wait for any already-started early sentence before finishing remainder so speech never overlaps
      if (earlyVoiceStarted && streamVoiceBusy) {
        this._streamSpeechChain = (async () => {
          while (streamVoiceBusy || streamVoiceQueue.length > 0) {
            await new Promise((r) => setTimeout(r, 25));
            if (reqSeq !== this._requestSeq) return;
          }
        })();
      } else {
        this._streamSpeechChain = null;
      }
      this._handleApiResponse(data, clientReqId, reqSeq);
    } catch (err) {
      if (streamBubbleEl && streamBubbleEl.parentNode) {
        streamBubbleEl.parentNode.removeChild(streamBubbleEl);
      }
      if (reqSeq !== this._requestSeq) return;
      this.diag.aiStatus = "ERROR";
      const isTimeout = err && err.name === "AbortError";
      this.diag.lastError = isTimeout ? `Request timed out after ${Math.round(timeoutMs / 1000)}s` : (err?.message || "API request failed");
      this._logDiag("AI_ERR", this.diag.lastError);
      this._devLog("api_request_error", { requestId: clientReqId, timeout: isTimeout });
      const errMsg = isTimeout
        ? (this.currentLanguage === "ta"
            ? "மன்னிக்கவும், பதில் வர அதிக நேரம் எடுத்தது. மீண்டும் முயற்சிக்கவும்."
            : "Sorry, that request timed out. Please try again.")
        : (this.currentLanguage === "ta"
            ? "மன்னிக்கவும், பிழை ஏற்பட்டது. மீண்டும் முயற்சிக்கவும்."
            : "Sorry, I ran into an issue processing that request.");
      this.mayaResponse = errMsg;
      this.speechOutput = errMsg;
      this.setState("ERROR");
      if (tapBtn) tapBtn.textContent = "Speak";
      this._appendTranscriptMessage(this.mayaResponse, "assistant");
      this.speakText(this.speechOutput, "Sorry, an error occurred. Please try again.", false);
    } finally {
      if (reqTimer) clearTimeout(reqTimer);
      if (reqSeq === this._requestSeq) this.isDispatching = false;
    }
  }

  _handleApiResponse(data, clientReqId = "", reqSeq = 0) {
    this._lastVoiceProfile = data?.voice_profile || null;
    const rawSpoken = String(data?.speechOutput ?? data?.spoken_text ?? data?.display_text ?? "").trim();
    const rawDisplay = String(data?.mayaResponse ?? data?.display_text ?? rawSpoken ?? "").trim();
    const intentCode = String(data?.intentResult?.intent || data?.detected_intent || data?.engine || "UNKNOWN");
    const isSilent = Boolean(data?.silent_tts);

    this.intentResult = data?.intentResult || { intent: intentCode, language: data?.language || this.currentLanguage };
    this.aiResponse = data?.aiResponse ?? null;

    this._devLog("api_response_received", {
      requestId: data?.requestId || clientReqId,
      selectedProvider: data?.ai_provider || "unknown",
      aiMode: data?.ai_mode || "auto",
      intent: intentCode,
      emptyResponse: !rawDisplay && !rawSpoken,
    });

    const emptyFallback =
      this.currentLanguage === "ta"
        ? "மன்னிக்கவும், தெளிவான பதில் கிடைக்கவில்லை. தயவுசெய்து மீண்டும் முயற்சிக்கவும்."
        : "Sorry, Maya received an empty response. Please try asking again.";
    const echoFallback =
      this.currentLanguage === "ta"
        ? "மன்னிக்கவும், தெளிவான பதில் உருவாக்க முடியவில்லை. மீண்டும் கேளுங்கள்."
        : "Sorry, I didn't get a clear response for that. Please try asking another kitchen question.";

    const userNorm = this._normalizeEchoText(this.normalizedTranscript || this.userTranscript);
    const respNorm = this._normalizeEchoText(rawSpoken || rawDisplay);
    const isEchoedBack =
      Boolean(userNorm && respNorm && userNorm === respNorm && intentCode !== "APP_REPEAT");
    const isEmptyNonSilent = !isSilent && !rawDisplay && !rawSpoken;

    if (isEmptyNonSilent) {
      this.setState("ERROR", emptyFallback);
      this.mayaResponse = emptyFallback;
      this.speechOutput = emptyFallback;
    } else if (isEchoedBack) {
      this.mayaResponse = echoFallback;
      this.speechOutput = echoFallback;
    } else {
      this.mayaResponse = rawDisplay;
      this.speechOutput = isSilent ? "" : (rawSpoken || rawDisplay);
    }

    const timerStatusOverride = Array.isArray(data.ui_actions)
      ? this._resolveTimerStatusAnnouncement(data.ui_actions)
      : null;
    if (timerStatusOverride) {
      this.mayaResponse = timerStatusOverride;
      this.speechOutput = timerStatusOverride;
    }

    const spokenEn = timerStatusOverride
      ? timerStatusOverride
      : isEmptyNonSilent
      ? "Sorry, Maya received an empty response. Please try asking again."
      : isEchoedBack
      ? "Sorry, I didn't get a clear response for that."
      : (data?.spoken_text_en || this.speechOutput);

    this.diag.detectedLanguage = data.detected_language || data.language || this.currentLanguage;
    this.diag.detectedIntent = intentCode;
    this.diag.selectedAction = data.selected_action || (data.actions_executed && data.actions_executed[0]) || "none";
    this.diag.actionResult = data.action_result ? `${data.action_result.status}` : "ok";

    if (data.ai_mode) this._refreshAiModeBadge(data.ai_mode, data.ai_provider);
    const intentBadge = document.getElementById("mayaIntentBadge");
    if (intentBadge) intentBadge.textContent = `Intent: ${this.diag.detectedIntent}`;

    this._logDiag("EXEC", `mode=${data.ai_mode || "auto"} intent=${this.diag.detectedIntent} action=${this.diag.selectedAction}`);

    if (Array.isArray(data.actions_executed) && data.actions_executed.length > 0) {
      this._renderActionPills(data.actions_executed);
    }

    this._appendTranscriptMessage(this.mayaResponse, "assistant", null, spokenEn);

    if (data.workflow) {
      const area = document.getElementById("mayaTranscriptArea");
      if (area) {
        area.appendChild(this._buildWorkflowElement(data.workflow, false));
        area.scrollTop = area.scrollHeight;
      }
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

    const navTarget = data?.navigation_action?.target || data?.navigate_to;
    if (navTarget) {
      this._executePageNavigation(navTarget);
    }

    if (data.requires_confirmation) {
      this._renderConfirmationCard(data.pending_prompt || this.mayaResponse);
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

    this.lastSpokenText = this.speechOutput;
    if (this.handsFreeEnabled && navTarget) {
      this._resumeListenAfterNav = true;
      try {
        if (typeof sessionStorage !== "undefined") {
          sessionStorage.setItem("maya_resume_listen_until", String(Date.now() + 8000));
        }
      } catch {}
    }
    const allowAutoListen = this.handsFreeEnabled && !navTarget;
    if (this._streamSpeechChain && reqSeq && this._streamSpeechReqSeq === reqSeq && this._streamConsumedChars > 0) {
      const remaining = String(this.speechOutput || "").slice(this._streamConsumedChars).trim();
      const pendingWait = this._streamSpeechChain;
      this._streamSpeechChain = null;
      this._streamConsumedChars = 0;
      pendingWait.then(() => {
        if (reqSeq !== this._requestSeq) return;
        if (remaining) {
          this.speakText(remaining, spokenEn, allowAutoListen, null, {
            voiceProfile: this._lastVoiceProfile,
            preserveQueue: true,
          });
        } else {
          this._finishSpeaking(allowAutoListen);
        }
      });
      return;
    }
    this._streamSpeechChain = null;
    this._streamConsumedChars = 0;
    this.speakText(this.speechOutput, spokenEn, allowAutoListen, null, {
      voiceProfile: this._lastVoiceProfile,
    });
  }

  _refreshAiModeBadge(aiMode, provider) {
    const pill = document.getElementById("mayaAiModePill");
    if (!pill) return;
    if (aiMode === "online_cloud") {
      pill.textContent = provider ? `Cloud` : "Cloud AI";
      pill.classList.remove("is-local");
    } else if (aiMode === "local_ollama") {
      pill.textContent = "Local LLM";
      pill.classList.add("is-local");
    } else {
      pill.textContent = this.privacyMode ? "Private" : "Local";
      pill.classList.add("is-local");
    }
  }

  _renderGroundingSources(sources) {
    const area = document.getElementById("mayaTranscriptArea");
    if (!area || !Array.isArray(sources) || sources.length === 0) return;
    const wrap = document.createElement("div");
    wrap.className = "maya-rich-card";
    const hdr = document.createElement("div");
    hdr.className = "maya-rc-header";
    hdr.innerHTML = `<span class="maya-rc-title">Verified Web Sources</span><span class="maya-rc-meta">${sources.length} refs</span>`;
    wrap.appendChild(hdr);
    const list = document.createElement("div");
    list.className = "maya-sources-list";
    sources.slice(0, 5).forEach((src) => {
      if (!src || !src.uri) return;
      const a = document.createElement("a");
      a.className = "maya-source-link";
      a.href = src.uri;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.textContent = `${src.title || src.uri} ↗`;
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

    if (card.type === "workflow" && card.workflow) {
      area.appendChild(this._buildWorkflowElement(card.workflow, false));
      area.scrollTop = area.scrollHeight;
      return;
    }

    const el = document.createElement("div");
    el.className = "maya-rich-card";
    const header = document.createElement("div");
    header.className = "maya-rc-header";
    const title = document.createElement("div");
    title.className = "maya-rc-title";

    if (card.type === "web_intel") {
      title.textContent = card.title || "Live Web Intelligence";
      header.appendChild(title);
      const meta = document.createElement("span");
      meta.className = "maya-rc-meta";
      meta.textContent = card.grounded ? "Grounded" : "Web";
      header.appendChild(meta);
      el.appendChild(header);
      if (Array.isArray(card.sources) && card.sources.length > 0) {
        const list = document.createElement("div");
        list.className = "maya-sources-list";
        card.sources.slice(0, 5).forEach((s) => {
          if (!s?.uri) return;
          const a = document.createElement("a");
          a.className = "maya-source-link";
          a.href = s.uri;
          a.target = "_blank";
          a.rel = "noopener noreferrer";
          a.textContent = `${s.title || s.uri} ↗`;
          list.appendChild(a);
        });
        el.appendChild(list);
      }
    } else if (card.type === "recipe") {
      title.textContent = card.title || "Kitchen Recipe";
      header.appendChild(title);
      const meta = document.createElement("span");
      meta.className = "maya-rc-meta";
      meta.textContent = `${card.cook_time || 15} min${card.match_pct ? ` • ${card.match_pct}%` : ""}`;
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

      const actionsRow = document.createElement("div");
      actionsRow.className = "maya-rc-actions-row";
      const timerBtn = document.createElement("button");
      timerBtn.type = "button";
      timerBtn.className = "maya-rc-link-btn";
      timerBtn.textContent = `Start ${card.cook_time || 15}m Timer`;
      timerBtn.addEventListener("click", () => this.startTimer(card.title || "Cooking", (card.cook_time || 15) * 60));
      actionsRow.appendChild(timerBtn);

      if (Array.isArray(card.missing_items) && card.missing_items.length > 0) {
        const cartBtn = document.createElement("button");
        cartBtn.type = "button";
        cartBtn.className = "maya-rc-link-btn";
        cartBtn.textContent = "+ Missing to Cart";
        cartBtn.addEventListener("click", () => {
          this._dispatchUserQuery(`Add ${card.missing_items.slice(0, 4).join(", ")} to shopping list`);
        });
        actionsRow.appendChild(cartBtn);
      }
      el.appendChild(actionsRow);
    } else if (card.type === "health") {
      title.textContent = card.product_name || "Product Health Verdict";
      header.appendChild(title);
      const meta = document.createElement("span");
      meta.className = "maya-rc-meta";
      meta.textContent = "18-Group Check";
      header.appendChild(meta);
      el.appendChild(header);

      const banner = document.createElement("div");
      banner.className = `maya-rc-banner ${card.user_in_avoid ? "is-danger" : card.user_in_limit ? "is-warn" : "is-safe"}`;
      banner.textContent = card.banner || "Safe for your active health profile";
      el.appendChild(banner);

      const nut = card.nutrition || {};
      const grid = document.createElement("div");
      grid.className = "maya-rc-grid";
      [["Sugar", `${nut.sugar ?? 0}g`], ["Protein", `${nut.protein ?? 0}g`], ["Sodium", `${nut.sodium ?? 0}mg`]].forEach(([lbl, val]) => {
        const stat = document.createElement("div");
        stat.className = "maya-rc-stat";
        stat.innerHTML = `<div class="maya-rc-stat-val">${this._esc(val)}</div><div class="maya-rc-stat-lbl">${this._esc(lbl)}</div>`;
        grid.appendChild(stat);
      });
      el.appendChild(grid);

      if (card.product_name) {
        const actionsRow = document.createElement("div");
        actionsRow.className = "maya-rc-actions-row";
        const addCartBtn = document.createElement("button");
        addCartBtn.type = "button";
        addCartBtn.className = "maya-rc-link-btn";
        addCartBtn.textContent = "+ Smart Cart";
        addCartBtn.addEventListener("click", () => this._dispatchUserQuery(`Add 1 pack ${card.product_name} to shopping list`));
        actionsRow.appendChild(addCartBtn);
        el.appendChild(actionsRow);
      }
    } else if (card.type === "pantry" || card.type === "inventory" || card.type === "cart" || card.type === "help") {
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
        const qtyStr = it.qty || (it.quantity !== undefined ? `${it.quantity} ${it.unit || ""}`.trim() : "");
        const left = document.createElement("span");
        left.className = "maya-rc-row-main";
        left.textContent = `${it.name}${qtyStr ? ` (${qtyStr})` : ""}`;

        const right = document.createElement("div");
        right.className = "maya-rc-row-right";

        const meta = document.createElement("span");
        meta.className = "maya-rc-meta";
        const isDanger = it.urgency === "danger" || it.status === "expired";
        const isWarn = it.urgency === "warning" || it.status === "soon" || it.status === "today";
        meta.style.color = isDanger ? "#fda4af" : isWarn ? "#fbbf24" : "#34d399";
        meta.textContent = it.badge || it.badge_text || it.price || (it.days_left !== undefined && it.days_left !== null ? `${it.days_left}d` : it.status || "");
        right.appendChild(meta);

        // Actionable inline button for urgent pantry items
        if ((card.type === "pantry" || card.type === "inventory") && isWarn && it.name) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "maya-rc-mini-btn";
          btn.textContent = "Rescue";
          btn.addEventListener("click", () => this._dispatchUserQuery(`Rescue recipe for ${it.name}`));
          right.appendChild(btn);
        }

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
        stat.innerHTML = `<div class="maya-rc-stat-val">${this._esc(val)}</div><div class="maya-rc-stat-lbl">${this._esc(lbl)}</div>`;
        grid.appendChild(stat);
      });
      el.appendChild(grid);
    } else if (card.type === "substitute") {
      title.textContent = `Substitutes for ${card.ingredient || "Ingredient"}`;
      header.appendChild(title);
      const meta = document.createElement("span");
      meta.className = "maya-rc-meta";
      meta.textContent = `${(card.substitutes || []).length} options`;
      header.appendChild(meta);
      el.appendChild(header);
      const list = document.createElement("div");
      list.className = "maya-rc-list";
      (card.substitutes || []).forEach((s) => {
        const row = document.createElement("div");
        row.className = "maya-rc-row";
        const left = document.createElement("span");
        left.className = "maya-rc-row-main";
        left.textContent = `${s.name} (${s.ratio || "1:1"})`;
        const right = document.createElement("div");
        right.className = "maya-rc-row-right";
        const tag = document.createElement("span");
        tag.className = "maya-rc-meta";
        tag.style.color = s.in_pantry ? "#34d399" : "#fbbf24";
        tag.textContent = s.in_pantry ? `In Pantry (${s.pantry_qty || "ready"})` : "Add to Cart";
        right.appendChild(tag);
        if (!s.in_pantry && s.name) {
          const addBtn = document.createElement("button");
          addBtn.type = "button";
          addBtn.className = "maya-rc-mini-btn";
          addBtn.textContent = "+ Cart";
          addBtn.addEventListener("click", () => this._dispatchUserQuery(`Add ${s.name} to shopping list`));
          right.appendChild(addBtn);
        }
        row.appendChild(left);
        row.appendChild(right);
        list.appendChild(row);
      });
      el.appendChild(list);
    } else if (card.type === "store_comparison") {
      title.textContent = card.title || "Store Price Comparison";
      header.appendChild(title);
      if (card.cheapest?.store_name) {
        const meta = document.createElement("span");
        meta.className = "maya-rc-meta";
        meta.textContent = `Best: ${card.cheapest.store_name}`;
        header.appendChild(meta);
      }
      el.appendChild(header);
      const list = document.createElement("div");
      list.className = "maya-rc-list";
      (card.stores || []).forEach((st) => {
        const row = document.createElement("div");
        row.className = "maya-rc-row";
        const left = document.createElement("span");
        left.className = "maya-rc-row-main";
        left.textContent = st.store_name || "Store";
        const right = document.createElement("span");
        right.className = "maya-rc-meta";
        right.style.color = card.cheapest && st.store_name === card.cheapest.store_name ? "#34d399" : "#cbd5e1";
        right.textContent = `₹${Number(st.avg_price ?? st.last_price ?? 0).toFixed(0)} avg`;
        row.appendChild(left);
        row.appendChild(right);
        list.appendChild(row);
      });
      el.appendChild(list);
    } else if (card.type === "autonomous_plan") {
      title.textContent = card.title || "Autonomous Kitchen Plan";
      header.appendChild(title);
      const meta = document.createElement("span");
      meta.className = "maya-rc-meta";
      meta.textContent = card.state || "COMPLETED";
      header.appendChild(meta);
      el.appendChild(header);
      const list = document.createElement("div");
      list.className = "maya-rc-list";
      (card.steps || []).forEach((st) => {
        const row = document.createElement("div");
        row.className = "maya-rc-row";
        const left = document.createElement("span");
        left.className = "maya-rc-row-main";
        left.textContent = st.title || st.tool || "Step";
        const right = document.createElement("span");
        right.className = "maya-rc-meta";
        right.textContent = st.status || "DONE";
        row.appendChild(left);
        row.appendChild(right);
        list.appendChild(row);
      });
      el.appendChild(list);
    } else if (card.type === "routine") {
      title.textContent = card.title || "Voice Routines";
      header.appendChild(title);
      el.appendChild(header);
      const list = document.createElement("div");
      list.className = "maya-rc-list";
      (card.routines || []).forEach((r) => {
        const row = document.createElement("div");
        row.className = "maya-rc-row";
        const left = document.createElement("span");
        left.className = "maya-rc-row-main";
        left.textContent = `${r.name} (${(r.steps || []).length} steps)`;
        const runBtn = document.createElement("button");
        runBtn.type = "button";
        runBtn.className = "maya-rc-mini-btn";
        runBtn.textContent = "Run";
        runBtn.addEventListener("click", () => this._dispatchUserQuery(`/routine run ${r.name}`));
        row.appendChild(left);
        row.appendChild(runBtn);
        list.appendChild(row);
      });
      el.appendChild(list);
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
    btn.addEventListener("click", () => { window.location.href = path; });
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
    const csrfToken = this._getCsrf();
    try {
      const res = await fetch("/api/maya/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-CSRFToken": csrfToken },
        body: JSON.stringify({ decision, language: this.currentLanguage, privacy_mode: this.privacyMode, csrf_token: csrfToken }),
      });
      const data = await res.json();
      this._handleApiResponse(data);
    } catch {
      this.setState("ERROR", "Confirmation failed.");
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Live Cooking Timers
  // ─────────────────────────────────────────────────────────────────────────

  startTimer(label, seconds) {
    const id = this.nextTimerId++;
    this.timers.push({ id, label: String(label || "Kitchen Timer"), remaining: Math.max(1, Math.round(seconds)), paused: false });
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
        const msg = this.currentLanguage === "ta"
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
      lbl.textContent = t.label;
      const right = document.createElement("div");
      right.className = "maya-timer-right";
      const clock = document.createElement("span");
      clock.className = "maya-timer-clock";
      clock.textContent = `${Math.floor(t.remaining / 60)}:${String(t.remaining % 60).padStart(2, "0")}`;
      const pauseBtn = document.createElement("button");
      pauseBtn.type = "button";
      pauseBtn.className = "maya-timer-btn";
      pauseBtn.textContent = t.paused ? "Resume" : "Pause";
      pauseBtn.addEventListener("click", () => { t.paused = !t.paused; this._renderTimers(); });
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
    } catch {}
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Live Kitchen Mate Page Sync & UI Actions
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
      if (typeof window.kmNotifications?.refreshAll === "function") window.kmNotifications.refreshAll();
      this._loadBriefing(false);
    } catch {}
  }

  _executePageNavigation(targetPath) {
    const cleanPath = String(targetPath || "").trim();
    if (!cleanPath || !cleanPath.startsWith("/")) return;
    const now = Date.now();
    if (cleanPath === this._lastNavTarget && now - (this._lastNavAt || 0) < 1200) {
      return;
    }
    this._lastNavTarget = cleanPath;
    this._lastNavAt = now;

    if (this._pendingNavTimer) {
      clearTimeout(this._pendingNavTimer);
      this._pendingNavTimer = null;
    }

    if (cleanPath === window.location.pathname) {
      return;
    }

    this._devLog("navigate_page_execute", { target: cleanPath });
    this._pendingNavTimer = setTimeout(() => {
      this._pendingNavTimer = null;
      if (window.kmSmoothRouter && typeof window.kmSmoothRouter.navigate === "function") {
        window.kmSmoothRouter.navigate(cleanPath, true);
      } else {
        try {
          if (this._queuedPostNavUiActions?.length > 0 && typeof sessionStorage !== "undefined") {
            sessionStorage.setItem("maya_post_nav_actions", JSON.stringify(this._queuedPostNavUiActions));
          }
        } catch {}
        if (typeof window.location?.assign === "function") {
          window.location.assign(cleanPath);
        } else {
          window.location.href = cleanPath;
        }
      }
    }, 180);
  }

  _flushQueuedPostNavUiActions() {
    let pending = [];
    if (Array.isArray(this._queuedPostNavUiActions) && this._queuedPostNavUiActions.length > 0) {
      pending = this._queuedPostNavUiActions.splice(0, this._queuedPostNavUiActions.length);
    } else {
      try {
        const raw = typeof sessionStorage !== "undefined" ? sessionStorage.getItem("maya_post_nav_actions") : null;
        if (raw) {
          sessionStorage.removeItem("maya_post_nav_actions");
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) pending = parsed;
        }
      } catch {}
    }
    if (pending.length > 0) {
      this._executeUiActions(pending, true);
    }
  }

  _closeActiveModal() {
    try {
      const modals = Array.from(document.querySelectorAll('[id$="Modal"], [id$="-modal"]'));
      const openModals = modals.filter((el) => el && el.classList && !el.classList.contains("hidden"));
      const topModal = openModals[openModals.length - 1];
      if (topModal) {
        if (typeof window.closeModal === "function") {
          window.closeModal(topModal.id);
        } else {
          topModal.classList.add("hidden");
        }
        return;
      }
      if (document.getElementById("kmNotifDropdown")?.classList && !document.getElementById("kmNotifDropdown").classList.contains("hidden")) {
        document.getElementById("kmNotifDropdown").classList.add("hidden");
      }
    } catch {}
  }

  _executeUiActions(actions, fromQueue = false) {
    if (!Array.isArray(actions) || actions.length === 0) return;

    if (!fromQueue) {
      const navAct = actions.find((a) => a && a.type === "NAVIGATE_PAGE" && (a.payload?.path || a.payload?.route || a.payload?.target));
      if (navAct) {
        const targetPath = String(navAct.payload?.path || navAct.payload?.route || navAct.payload?.target || "").trim();
        const curPath = window.location?.pathname || "/";
        if (targetPath && targetPath !== curPath) {
          const deferred = actions.filter((a) => a && a.type !== "NAVIGATE_PAGE");
          if (deferred.length > 0) {
            this._queuedPostNavUiActions = deferred;
          }
          this._executePageNavigation(targetPath);
          return;
        }
      }
    }

    for (const act of actions) {
      if (!act || !act.type) continue;
      const payload = act.payload || {};
      if (act.type === "NAVIGATE_PAGE" && (payload.path || payload.route || payload.target)) {
        this._executePageNavigation(payload.path || payload.route || payload.target);
      } else if (act.type === "go_back") {
        setTimeout(() => window.history.back(), 700);
      } else if (act.type === "scroll_down") {
        const main = document.getElementById("kmMainContent");
        window.scrollBy?.({ top: 420, behavior: "smooth" });
        if (main && typeof main.scrollBy === "function") main.scrollBy({ top: 420, behavior: "smooth" });
      } else if (act.type === "scroll_up") {
        const main = document.getElementById("kmMainContent");
        window.scrollBy?.({ top: -420, behavior: "smooth" });
        if (main && typeof main.scrollBy === "function") main.scrollBy({ top: -420, behavior: "smooth" });
      } else if (act.type === "scroll_top") {
        const main = document.getElementById("kmMainContent");
        window.scrollTo?.({ top: 0, behavior: "smooth" });
        if (main && typeof main.scrollTo === "function") main.scrollTo({ top: 0, behavior: "smooth" });
      } else if (act.type === "scroll_bottom") {
        const main = document.getElementById("kmMainContent");
        const docH = document.documentElement?.scrollHeight || document.body?.scrollHeight || 4000;
        window.scrollTo?.({ top: docH, behavior: "smooth" });
        if (main && typeof main.scrollTo === "function") main.scrollTo({ top: main.scrollHeight || docH, behavior: "smooth" });
      } else if (act.type === "toggle_sidebar") {
        const sidebar = document.querySelector?.("aside");
        if (sidebar && sidebar.classList) {
          const isHiddenDesktop = sidebar.classList.contains("md:hidden");
          sidebar.classList.toggle("md:hidden", !isHiddenDesktop);
          sidebar.classList.toggle("md:flex", isHiddenDesktop);
        }
      } else if (act.type === "close_modal") {
        this._closeActiveModal();
      } else if (act.type === "refresh_page") {
        this._syncKitchenUi();
        if (window.kmSmoothRouter && typeof window.kmSmoothRouter.navigate === "function" && window.location?.pathname) {
          window.kmSmoothRouter.navigate(window.location.pathname + (window.location.search || ""), false);
        }
      } else if (act.type === "set_theme" && payload.theme) {
        if (window.themeManager) {
          window.themeManager.applyTheme(payload.theme);
          window.themeManager.syncThemeToServer?.(payload.theme);
        } else {
          document.documentElement.setAttribute("data-theme", payload.theme);
        }
      } else if (act.type === "set_language" && payload.language) {
        this.setLanguage(payload.language);
      } else if (act.type === "set_kitchen_view" && payload.mode) {
        if (typeof window.setInventoryViewMode === "function") {
          window.setInventoryViewMode(payload.mode === "table" ? "table" : "cards");
        }
      } else if (act.type === "filter_kitchen") {
        if (payload.clear) {
          const inp = document.getElementById("inventorySearchInput");
          if (inp) {
            inp.value = "";
            inp.dispatchEvent?.(new Event("input", { bubbles: true }));
          }
          const sel = document.getElementById("inventorySortSelect");
          if (sel) {
            sel.value = "expiry";
            sel.dispatchEvent?.(new Event("change", { bubbles: true }));
          }
          const allPill = Array.from(document.querySelectorAll?.(".category-pill") || []).find(
            (b) => (b.getAttribute("data-category") || "").toLowerCase() === "all"
          );
          if (allPill) allPill.click();
        }
        if (payload.category) {
          const pill = Array.from(document.querySelectorAll?.(".category-pill") || []).find(
            (b) => (b.getAttribute("data-category") || "").toLowerCase() === String(payload.category).toLowerCase()
          );
          if (pill) pill.click();
        }
        if (payload.search) {
          const inp = document.getElementById("inventorySearchInput");
          if (inp) {
            inp.value = payload.search;
            inp.dispatchEvent?.(new Event("input", { bubbles: true }));
          }
        }
        if (payload.sort) {
          const sel = document.getElementById("inventorySortSelect");
          if (sel) {
            sel.value = payload.sort;
            sel.dispatchEvent?.(new Event("change", { bubbles: true }));
          }
        }
      } else if (act.type === "open_modal") {
        const modalId = payload.modal;
        if (modalId === "notifications_dropdown") {
          const bellBtn = document.getElementById("kmNotifBellBtn") || document.getElementById("kmNotifMobileBellBtn");
          bellBtn?.click();
        } else if (modalId === "addFoodModal") {
          if (typeof window.openModal === "function") window.openModal("addFoodModal");
          else document.getElementById("addFoodModal")?.classList?.remove("hidden");
          if (payload.scanTab && typeof window.switchScanTab === "function") {
            setTimeout(() => window.switchScanTab(payload.scanTab), 40);
          }
        } else if (modalId === "addCartModal") {
          if (typeof window.openAddCartModal === "function") window.openAddCartModal();
          else if (typeof window.openModal === "function") window.openModal("addCartModal");
          else document.getElementById("addCartModal")?.classList?.remove("hidden");
        } else if (modalId === "cartSettingsModal") {
          if (typeof window.openCartSettingsModal === "function") window.openCartSettingsModal();
          else if (typeof window.openModal === "function") window.openModal("cartSettingsModal");
          else document.getElementById("cartSettingsModal")?.classList?.remove("hidden");
        } else if (modalId === "recordPurchaseModal") {
          if (typeof window.openRecordPurchaseModal === "function") window.openRecordPurchaseModal();
          else if (typeof window.openModal === "function") window.openModal("recordPurchaseModal");
          else document.getElementById("recordPurchaseModal")?.classList?.remove("hidden");
        } else if (modalId === "cookingModeModal") {
          if (payload.recipe) {
            window.activeFoodRescueRecipe = payload.recipe;
          } else if (!window.activeFoodRescueRecipe && payload.recipeTitle) {
            window.activeFoodRescueRecipe = {
              title: payload.recipeTitle,
              steps: ["Prep and wash ingredients.", "Cook over medium heat until ready.", "Serve fresh."],
              ingredients: [],
            };
          }
          if (typeof window.startCookingMode === "function") {
            window.startCookingMode();
          } else if (typeof window.openModal === "function") {
            window.openModal("cookingModeModal");
          }
        } else if (modalId) {
          if (typeof window.openModal === "function") window.openModal(modalId);
          else document.getElementById(modalId)?.classList?.remove("hidden");
        }
      } else if (act.type === "open_edit_modal" && payload.id) {
        if (typeof window.openEditFoodModal === "function") window.openEditFoodModal(payload.id);
      } else if (act.type === "show_notifications" && Array.isArray(payload.alerts) && payload.alerts.length > 0) {
        if (typeof window.showToast === "function") {
          window.showToast(`${payload.alerts.length} kitchen alert(s): ${payload.alerts[0].item_name}`, "warning");
        }
      } else if (act.type === "refresh_notifications") {
        window.kmNotifications?.refreshAll?.();
      } else if (act.type === "filter_notifications") {
        if (typeof window.kmNotifications?.setHistoryFilter === "function") {
          if (payload.category) window.kmNotifications.setHistoryFilter("category", payload.category);
          if (typeof payload.unread_only === "boolean") window.kmNotifications.setHistoryFilter("unreadOnly", payload.unread_only);
        }
      } else if (act.type === "google_signin") {
        if (window.kmFirebase && typeof window.kmFirebase.signInWithGoogle === "function") {
          window.kmFirebase.signInWithGoogle();
        } else {
          document.getElementById("kmSidebarSignInBtn")?.click();
        }
      } else if (act.type === "export_data") {
        try {
          const link = document.createElement("a");
          link.href = "/api/settings/export";
          link.download = "kitchen-mate-backup.json";
          link.style.display = "none";
          document.body?.appendChild?.(link);
          link.click?.();
          setTimeout(() => link.remove?.(), 200);
        } catch {}
      } else if (act.type === "refresh_coach") {
        if (typeof window.loadKitchenCoach === "function") {
          window.loadKitchenCoach(true);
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
      } else if (act.type === "open_maya_camera") {
        void this.openCameraSnap();
      } else if (act.type === "timer_control") {
        this._handleTimerControl(payload);
      } else if (act.type === "voice_setting") {
        this._handleVoiceSetting(payload);
      }
    }
  }

  _pickBestCommandAlternative(resultItem) {
    const first = (resultItem?.[0]?.transcript || "").trim();
    const len = Math.min(3, Number(resultItem?.length || 1));
    if (len <= 1) return first;
    const domainCueRe =
      /\b(?:add|delete|remove|consume|used|discard|update|set|open|show|list|pantry|kitchen|cart|shopping|expire|expiring|expired|recipe|rescue|timer|briefing|audit|milk|tomato|tomatoes|rice|bread|egg|eggs|butter|cheese|onion|potato|yes|no|confirm|cancel|pause|resume)\b/i;
    let best = first;
    let bestScore = (first.match(new RegExp(domainCueRe.source, "gi")) || []).length;
    for (let i = 1; i < len; i++) {
      const alt = (resultItem[i]?.transcript || "").trim();
      if (!alt) continue;
      const score = (alt.match(new RegExp(domainCueRe.source, "gi")) || []).length;
      if (score > bestScore) {
        best = alt;
        bestScore = score;
      }
    }
    return best;
  }

  _resolveTimerStatusAnnouncement(actions) {
    const hasStatus = Array.isArray(actions) && actions.some((a) => a?.type === "timer_control" && a?.payload?.action === "timer_status");
    if (!hasStatus) return null;
    if (!this.timers || this.timers.length === 0) {
      return this.currentLanguage === "ta"
        ? "தற்போது செயலில் உள்ள நேரக்கடிகாரம் எதுவும் இல்லை."
        : "You have no active cooking timers running right now.";
    }
    const parts = this.timers.map((t) => {
      const mins = Math.floor(t.remaining / 60);
      const secs = t.remaining % 60;
      const stateTxt = t.paused ? " (paused)" : "";
      if (mins > 0 && secs > 0) return `${t.label}${stateTxt} has ${mins} minute${mins === 1 ? "" : "s"} and ${secs} second${secs === 1 ? "" : "s"} left`;
      if (mins > 0) return `${t.label}${stateTxt} has ${mins} minute${mins === 1 ? "" : "s"} left`;
      return `${t.label}${stateTxt} has ${secs} second${secs === 1 ? "" : "s"} left`;
    });
    return `${parts.join(". ")}.`;
  }

  _handleTimerControl(payload = {}) {
    const act = payload.action;
    if (!act || act === "timer_status") return;
    if (act === "timer_pause") {
      this.timers.forEach((t) => { t.paused = true; });
      this._renderTimers();
      this._updateTriggerBadge();
    } else if (act === "timer_resume") {
      this.timers.forEach((t) => { t.paused = false; });
      this._renderTimers();
      this._updateTriggerBadge();
    } else if (act === "timer_cancel") {
      this.timers = [];
      if (this.timerInterval) {
        clearInterval(this.timerInterval);
        this.timerInterval = null;
      }
      this._renderTimers();
      this._updateTriggerBadge();
    } else if (act === "timer_extend") {
      const addSecs = Math.max(10, Math.round(Number(payload.minutes || 2) * 60));
      if (this.timers.length > 0) {
        const latest = this.timers[this.timers.length - 1];
        latest.remaining += addSecs;
        this._renderTimers();
        this._updateTriggerBadge();
      } else {
        this.startTimer("Kitchen Timer", addSecs);
      }
    }
  }

  _handleVoiceSetting(payload = {}) {
    const act = payload.action;
    if (act === "speed_up" || act === "slow_down" || act === "reset_speed") {
      const next =
        act === "reset_speed"
          ? 1.02
          : Math.min(1.5, Math.max(0.7, Number((this.speechRate + (act === "speed_up" ? 0.15 : -0.15)).toFixed(2))));
      this.speechRate = next;
      localStorage.setItem("maya_rate", String(next));
      const slider = document.getElementById("mayaRateSlider");
      const valEl = document.getElementById("mayaRateVal");
      if (slider) slider.value = String(next);
      if (valEl) valEl.textContent = `${next.toFixed(2)}x`;
    } else if (act === "hands_free_on" || act === "hands_free_off") {
      this.handsFreeEnabled = act === "hands_free_on";
      localStorage.setItem("maya_hands_free", this.handsFreeEnabled ? "true" : "false");
      const sw = document.getElementById("mayaHandsFreeSwitch");
      if (sw) {
        sw.classList.toggle("is-on", this.handsFreeEnabled);
        sw.setAttribute("aria-checked", String(this.handsFreeEnabled));
      }
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Diagnostics & Cleanup
  // ─────────────────────────────────────────────────────────────────────────

  _logDiag(stage, message) {
    const d = new Date();
    const ts = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}`;
    const safeMsg = String(message || "").replace(/(AIza|gsk_|sk-)[A-Za-z0-9_-]{8,}/g, "[REDACTED]");
    this.diagEvents.push({ ts, stage, message: safeMsg });
    if (this.diagEvents.length > 35) this.diagEvents.shift();
    this._renderLiveDiagIfOpen();
  }

  _renderLiveDiagIfOpen() {
    if (this.activeAux === "diag" && this.activeTab === "memory") {
      const panel = document.getElementById("mayaAuxPanel");
      if (panel) this._renderDiagPanel(panel);
    }
  }

  _renderDiagPanel(panel) {
    const audioSum = window.mayaAudio ? window.mayaAudio.getStatusSummary() : { state: "unknown", label: "unknown" };
    const wwState = window.mayaWakeWord ? window.mayaWakeWord.engineState : "NONE";
    const rowsHtml = this.diagEvents
      .slice(-12)
      .reverse()
      .map(
        (ev) =>
          `<div><span class="maya-diag-ts">[${this._esc(ev.ts)}]</span><strong>${this._esc(ev.stage)}</strong> ${this._esc(ev.message)}</div>`
      )
      .join("");

    panel.innerHTML = `
      <div class="maya-settings-card">
        <div class="maya-diag-grid">
          <div class="maya-diag-cell">State: ${this._esc(this.state)}</div>
          <div class="maya-diag-cell">Lang: ${this._esc(this.diag.detectedLanguage || this.currentLanguage)}</div>
          <div class="maya-diag-cell">Mic: ${this._esc(audioSum.label)}</div>
          <div class="maya-diag-cell">Wake: ${this._esc(wwState)}</div>
          <div class="maya-diag-cell">Intent: ${this._esc(this.diag.detectedIntent)}</div>
          <div class="maya-diag-cell">Action: ${this._esc(this.diag.selectedAction)}</div>
        </div>
        <div class="maya-diag-events">${rowsHtml || "<div>No events recorded yet.</div>"}</div>
      </div>
    `;
  }

  _updateDiagnostics(reason = "", customRecovery = "") {
    const hintBox = document.getElementById("mayaRecoveryHint");
    const audioSummary = window.mayaAudio
      ? window.mayaAudio.getStatusSummary()
      : { state: "prompt", label: "Ready", recovery: "" };

    if (hintBox) {
      let recovery = customRecovery || audioSummary.recovery || "";
      if (!recovery && reason === "tab_hidden" && this.wakeWordEnabled) {
        recovery = "Wake-word listening paused while this tab is inactive.";
      } else if (!recovery && (reason === "unsupported_browser" || this.state === "MIC_UNAVAILABLE")) {
        recovery = "Browser speech recognition is unavailable here. Use Chrome/Edge over HTTPS or type your command below.";
      } else if (!recovery && reason === "network_offline") {
        recovery = "Network offline: browser speech recognition paused; typed local queries remain available.";
      } else if (!recovery && (reason === "permission_required" || this.state === "PERMISSION_REQUIRED")) {
        recovery = "Allow microphone access so you can say \"Hey Maya\" hands-free.";
      }

      hintBox.innerHTML = "";
      if (recovery) {
        const span = document.createElement("span");
        span.textContent = recovery;
        hintBox.appendChild(span);
        if (
          (this.state === "PERMISSION_REQUIRED" || reason === "needs_gesture" || reason === "permission_required") &&
          audioSummary.state !== "denied" &&
          audioSummary.state !== "unsupported"
        ) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "maya-hint-allow-btn";
          btn.textContent = "Allow Microphone";
          btn.addEventListener("click", () => this.enableWakeWord(true));
          hintBox.appendChild(btn);
        }
      }
      hintBox.classList.toggle("is-visible", Boolean(recovery));
    }
    this._syncMicStatusPill();
    this._renderLiveDiagIfOpen();
  }

  _cleanupResources() {
    if (this.animationFrameId) cancelAnimationFrame(this.animationFrameId);
    if (this.timerInterval) clearInterval(this.timerInterval);
    this.closeCameraSnap();
    if (this.isLiveActive) this._stopLiveSession(true);
    this.interruptSpeech(true);
    if (window.mayaWakeWord) window.mayaWakeWord.stop();
    if (window.mayaAudio) window.mayaAudio.releaseMicrophone();
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Dual-Engine Speech Synthesis (Neural Cloud TTS -> Web Speech Fallback)
  // ─────────────────────────────────────────────────────────────────────────

  _splitSpeechChunks(text, langHint = "en", voiceProfile = null) {
    if (voiceProfile && Array.isArray(voiceProfile.chunks) && voiceProfile.chunks.length > 0 && text === (voiceProfile.formattedText || text)) {
      return voiceProfile.chunks;
    }
    const clean = this._formatForNaturalSpeech(text, langHint === "ta" ? "ta" : "en");
    if (!clean) return [];
    const prosody = voiceProfile?.prosody || { emotion: "explanation", rate: 1.0, pitch: 1.02 };
    const sentences = clean.split(/(?<=[.!?।])\s+/).map((s) => s.trim()).filter(Boolean);
    const out = [];
    for (let i = 0; i < sentences.length; i++) {
      const s = sentences[i];
      if (s.length <= 165) {
        out.push({
          index: out.length,
          text: s,
          language: /[\u0B80-\u0BFF]/.test(s) ? "ta" : "en",
          emotion: prosody.emotion || "explanation",
          rate: Number(prosody.rate || 1.0),
          pitch: Number(prosody.pitch || 1.02),
          pauseAfterMs: i === sentences.length - 1 ? 0 : 130,
        });
      } else {
        const clauses = s.split(/(?<=[,;:])\s+/);
        let buf = "";
        for (const c of clauses) {
          if (!buf) buf = c;
          else if (buf.length + 1 + c.length <= 165) buf += " " + c;
          else {
            out.push({
              index: out.length,
              text: buf,
              language: /[\u0B80-\u0BFF]/.test(buf) ? "ta" : "en",
              emotion: prosody.emotion || "explanation",
              rate: Number(prosody.rate || 1.0),
              pitch: Number(prosody.pitch || 1.02),
              pauseAfterMs: 95,
            });
            buf = c;
          }
        }
        if (buf) {
          out.push({
            index: out.length,
            text: buf,
            language: /[\u0B80-\u0BFF]/.test(buf) ? "ta" : "en",
            emotion: prosody.emotion || "explanation",
            rate: Number(prosody.rate || 1.0),
            pitch: Number(prosody.pitch || 1.02),
            pauseAfterMs: i === sentences.length - 1 ? 0 : 130,
          });
        }
      }
    }
    return out;
  }

  async _fetchTtsAudioBlob(chunkText, chunkLang, emotion, intent, myGen) {
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    if (controller) this._ttsAbortControllers.add(controller);
    try {
      const fetchOpts = {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-CSRFToken": this._getCsrf() },
        body: JSON.stringify({
          text: chunkText,
          language: chunkLang || this.currentLanguage,
          emotion: emotion || "explanation",
          intent: intent || this.diag.detectedIntent || "",
        }),
      };
      if (controller) fetchOpts.signal = controller.signal;
      const res = await fetch("/api/maya/tts/stream", fetchOpts);
      if (myGen !== this._speakGen || !res.ok) return { fallback: true };
      const ctype = String(res.headers?.get?.("content-type") || "").toLowerCase();
      if (ctype.includes("application/json")) {
        const meta = await res.json().catch(() => ({ fallback: true }));
        if (meta && meta.audio_base64) {
          return { dataUri: `data:${meta.mime_type || "audio/mpeg"};base64,${meta.audio_base64}`, fallback: false };
        }
        return { fallback: true };
      }
      const blob = await res.blob();
      if (myGen !== this._speakGen || !blob || blob.size === 0) return { fallback: true };
      const url = typeof URL !== "undefined" && typeof URL.createObjectURL === "function" ? URL.createObjectURL(blob) : null;
      return url ? { blobUrl: url, fallback: false } : { fallback: true };
    } catch {
      return { fallback: true };
    } finally {
      if (controller) this._ttsAbortControllers.delete(controller);
    }
  }

  _playAudioSource(srcUrl, isBlobUrl, rate, myGen) {
    return new Promise((resolve) => {
      if (myGen !== this._speakGen || !srcUrl) {
        if (isBlobUrl && typeof URL !== "undefined" && URL.revokeObjectURL) try { URL.revokeObjectURL(srcUrl); } catch {}
        resolve(false);
        return;
      }
      const audio = new Audio(srcUrl);
      audio.volume = this.speechVolume;
      audio.playbackRate = Math.min(1.25, Math.max(0.85, rate || this.speechRate || 1.0));
      this.currentAudio = audio;
      if (isBlobUrl) this._activeAudioBlobUrl = srcUrl;
      const cleanup = (ok) => {
        if (this.currentAudio === audio) this.currentAudio = null;
        if (isBlobUrl && srcUrl && typeof URL !== "undefined" && URL.revokeObjectURL) {
          try { URL.revokeObjectURL(srcUrl); } catch {}
          if (this._activeAudioBlobUrl === srcUrl) this._activeAudioBlobUrl = null;
        }
        resolve(ok);
      };
      audio.onended = () => cleanup(true);
      audio.onerror = () => cleanup(false);
      Promise.resolve(audio.play()).catch(() => cleanup(false));
    });
  }

  _speakWebSpeechChunk(chunk, englishFallbackText, myGen) {
    return new Promise((resolve) => {
      if (myGen !== this._speakGen || !("speechSynthesis" in window)) {
        resolve();
        return;
      }
      try {
        if (window.speechSynthesis.paused) window.speechSynthesis.resume();
      } catch {}

      const voices = window.speechSynthesis.getVoices();
      const targetLang = chunk.language === "ta" || /[\u0B80-\u0BFF]/.test(chunk.text) ? "ta" : "en";
      let voice = this._pickBestVoice(voices, targetLang);
      let rawChunkText = chunk.text;
      let langToUse = targetLang === "ta" ? "ta-IN" : "en-IN";

      if (targetLang === "ta") {
        if (!voice) {
          voice = this._pickBestVoice(voices, "en");
          if (voice) {
            langToUse = voice.lang;
            if (englishFallbackText && chunk.index === 0) rawChunkText = englishFallbackText;
          }
        } else {
          langToUse = voice.lang;
        }
      } else if (voice) {
        langToUse = voice.lang;
      }

      const textToSpeak = this._formatForNaturalSpeech(rawChunkText, langToUse.startsWith("ta") ? "ta" : "en");
      if (!textToSpeak) {
        resolve();
        return;
      }

      const utterance = new SpeechSynthesisUtterance(textToSpeak);
      utterance.lang = langToUse;
      const emotionRate = Number(chunk.rate || 1.0);
      const userRate = Number(this.speechRate || 1.02);
      utterance.rate = Math.min(1.28, Math.max(0.84, Number((emotionRate * userRate).toFixed(2))));
      utterance.pitch = Math.min(1.18, Math.max(0.92, Number(chunk.pitch || 1.02)));
      utterance.volume = this.speechVolume;
      if (voice) utterance.voice = voice;
      this.selectedVoice = voice || null;

      this._devLog("tts_voice_selected", {
        voice: voice ? voice.name : "browser_default",
        lang: langToUse,
        emotion: chunk.emotion || "explanation",
        rate: utterance.rate,
        pitch: utterance.pitch,
      });

      if (this._ttsWatchdog) clearTimeout(this._ttsWatchdog);
      if (this._ttsKeepAliveTimer) clearInterval(this._ttsKeepAliveTimer);
      let doneFlag = false;
      const done = () => {
        if (doneFlag) return;
        doneFlag = true;
        if (this._ttsWatchdog) { clearTimeout(this._ttsWatchdog); this._ttsWatchdog = null; }
        if (this._ttsKeepAliveTimer) { clearInterval(this._ttsKeepAliveTimer); this._ttsKeepAliveTimer = null; }
        this.currentUtterance = null;
        resolve();
      };

      utterance.onend = done;
      utterance.onerror = (ev) => {
        const errType = String(ev?.error || "");
        if (errType === "not-allowed") {
          this._pendingSpeechOnGesture = {
            text: textToSpeak,
            lang: langToUse,
            rate: utterance.rate,
            pitch: utterance.pitch,
            voice,
          };
          this._updateDiagnostics("tts_gesture", "Click anywhere once so Chrome can play Maya's voice reply.");
        }
        if (errType && errType !== "canceled" && errType !== "interrupted") {
          this._devLog("tts_error", { error: errType });
        }
        done();
      };
      this.currentUtterance = utterance;

      this._ttsKeepAliveTimer = setInterval(() => {
        try {
          if (window.speechSynthesis.speaking && !window.speechSynthesis.paused) {
            window.speechSynthesis.resume();
          }
        } catch {}
      }, 4500);

      const wordCount = Math.max(1, String(textToSpeak).trim().split(/\s+/).length);
      const maxSpeakMs = Math.max(3500, Math.min(18000, Math.round((wordCount * 520) / Math.max(0.7, utterance.rate))));
      this._ttsWatchdog = setTimeout(() => {
        try { window.speechSynthesis.cancel(); } catch {}
        done();
      }, maxSpeakMs);

      try {
        window.speechSynthesis.speak(utterance);
      } catch {
        done();
      }
    });
  }

  async _speakIncrementalSegment(sentenceText, onDone) {
    try {
      const myGen = this._speakGen;
      if (window.mayaWakeWord && window.mayaWakeWord.isEnabled && (window.mayaWakeWord.isListening || window.mayaWakeWord.isAborting)) {
        await window.mayaWakeWord.pauseAndWait("PAUSED_SPEECH", 180);
      } else if (window.mayaWakeWord && window.mayaWakeWord.isEnabled) {
        window.mayaWakeWord.pause("PAUSED_SPEECH");
      }
      if (myGen !== this._speakGen) {
        onDone?.();
        return;
      }
      this.setState("MAYA_SPEAKING");
      this.diag.ttsStatus = "SPEAKING";
      const tapBtn = document.getElementById("mayaTapSpeakText");
      if (tapBtn) tapBtn.textContent = "Speaking";

      const chunk = {
        index: 0,
        text: sentenceText,
        language: /[\u0B80-\u0BFF]/.test(sentenceText) ? "ta" : this.currentLanguage,
        emotion: "explanation",
        rate: 1.0,
        pitch: 1.02,
      };
      if (!this.privacyMode && this.neuralVoiceEnabled && this.aiCapabilities.tts_available) {
        const audioRes = await this._fetchTtsAudioBlob(chunk.text, chunk.language, chunk.emotion, this.diag.detectedIntent, myGen);
        if (!audioRes.fallback && (audioRes.blobUrl || audioRes.dataUri)) {
          const played = await this._playAudioSource(audioRes.blobUrl || audioRes.dataUri, Boolean(audioRes.blobUrl), this.speechRate, myGen);
          if (played) {
            onDone?.();
            return;
          }
        }
      }
      await this._speakWebSpeechChunk(chunk, null, myGen);
      onDone?.();
    } catch {
      onDone?.();
    }
  }

  async speakText(text, englishFallbackText = null, autoContinue = false, onComplete = null, opts = {}) {
    if (!text) {
      this._onSpeechComplete = onComplete;
      this._finishSpeaking(autoContinue);
      return;
    }

    const preserveQueue = Boolean(opts && opts.preserveQueue);
    const now = Date.now();
    const speakSig = `${this.currentLanguage}:${String(text).trim()}`;
    if (
      !preserveQueue &&
      this._lastSpeakSig === speakSig &&
      now - this._lastSpeakAt < 1500 &&
      (this.currentAudio || ("speechSynthesis" in window && window.speechSynthesis.speaking))
    ) {
      return;
    }
    this._lastSpeakSig = speakSig;
    this._lastSpeakAt = now;
    this._lastSpokenAt = now;
    if (!preserveQueue) {
      this.lastSpokenText = String(text).trim();
      this.interruptSpeech(true);
    }
    const myGen = ++this._speakGen;

    if (this.activeRecognition) {
      try { this.activeRecognition.abort(); } catch {}
      this.activeRecognition = null;
    }

    // Echo protection: pause wake-word spotter only if it is actively listening
    if (window.mayaWakeWord && window.mayaWakeWord.isEnabled) {
      if ((window.mayaWakeWord.isListening || window.mayaWakeWord.isAborting) && typeof window.mayaWakeWord.pauseAndWait === "function") {
        await window.mayaWakeWord.pauseAndWait("PAUSED_SPEECH", 180);
      } else {
        window.mayaWakeWord.pause("PAUSED_SPEECH");
      }
    }
    if (myGen !== this._speakGen) return;

    this._onSpeechComplete = typeof onComplete === "function" ? onComplete : null;
    this.setState("MAYA_SPEAKING");
    this.diag.ttsStatus = "SPEAKING";
    const voiceProfile = opts?.voiceProfile || this._lastVoiceProfile || null;
    const ttsStartAt = Date.now();
    this._devLog("tts_started", {
      length: String(text).length,
      lang: voiceProfile?.language || this.currentLanguage,
      emotion: voiceProfile?.emotion || "explanation",
    });
    const tapBtn = document.getElementById("mayaTapSpeakText");
    if (tapBtn) tapBtn.textContent = "Speaking";

    const chunks = this._splitSpeechChunks(text, this.currentLanguage, voiceProfile);
    if (chunks.length === 0) {
      this._finishSpeaking(autoContinue);
      return;
    }

    let allowNeural = !this.privacyMode && this.neuralVoiceEnabled && Boolean(this.aiCapabilities.tts_available);
    let nextPrefetch = allowNeural
      ? this._fetchTtsAudioBlob(chunks[0].text, chunks[0].language, chunks[0].emotion, this.diag.detectedIntent, myGen)
      : null;

    for (let i = 0; i < chunks.length; i++) {
      if (myGen !== this._speakGen) return;
      const chunk = chunks[i];
      const currentAudioPromise = nextPrefetch;

      // Pre-fetch chunk i+1 while chunk i plays so transitions have near-zero gap
      nextPrefetch =
        allowNeural && i + 1 < chunks.length
          ? this._fetchTtsAudioBlob(chunks[i + 1].text, chunks[i + 1].language, chunks[i + 1].emotion, this.diag.detectedIntent, myGen)
          : null;

      let playedNeural = false;
      if (allowNeural && currentAudioPromise) {
        const audioRes = await currentAudioPromise;
        if (myGen !== this._speakGen) return;
        if (i === 0) {
          this._devLog("tts_ttfa", { ttfaMs: Date.now() - ttsStartAt, provider: audioRes.fallback ? "browser" : "neural_stream" });
        }
        if (!audioRes.fallback && (audioRes.blobUrl || audioRes.dataUri)) {
          playedNeural = await this._playAudioSource(
            audioRes.blobUrl || audioRes.dataUri,
            Boolean(audioRes.blobUrl),
            Number(chunk.rate || 1.0) * Number(this.speechRate || 1.0),
            myGen
          );
        } else {
          // Disable neural for remaining chunks of this utterance if server fallback triggered
          allowNeural = false;
        }
      }

      if (!playedNeural) {
        if (myGen !== this._speakGen) return;
        await this._speakWebSpeechChunk(chunk, englishFallbackText, myGen);
      }

      if (myGen !== this._speakGen) return;
      if (chunk.pauseAfterMs > 0 && i < chunks.length - 1) {
        await new Promise((r) => setTimeout(r, Math.min(180, chunk.pauseAfterMs)));
      }
    }

    if (myGen !== this._speakGen) return;
    this._finishSpeaking(autoContinue);
  }

  _speakBrowserFallback(text, englishFallbackText, autoContinue) {
    // Legacy compatibility helper forwarding into chunked browser speaker
    const myGen = this._speakGen;
    const chunks = this._splitSpeechChunks(text, this.currentLanguage, this._lastVoiceProfile);
    if (chunks.length === 0) {
      this._finishSpeaking(autoContinue);
      return;
    }
    (async () => {
      for (let i = 0; i < chunks.length; i++) {
        if (myGen !== this._speakGen) return;
        await this._speakWebSpeechChunk(chunks[i], englishFallbackText, myGen);
        if (chunks[i].pauseAfterMs > 0 && i < chunks.length - 1) {
          await new Promise((r) => setTimeout(r, Math.min(180, chunks[i].pauseAfterMs)));
        }
      }
      if (myGen === this._speakGen) this._finishSpeaking(autoContinue);
    })();
  }

  _finishSpeaking(autoContinue) {
    if (this._ttsWatchdog) {
      clearTimeout(this._ttsWatchdog);
      this._ttsWatchdog = null;
    }
    if (this._ttsKeepAliveTimer) {
      clearInterval(this._ttsKeepAliveTimer);
      this._ttsKeepAliveTimer = null;
    }
    if (this._echoResumeTimer) {
      clearTimeout(this._echoResumeTimer);
      this._echoResumeTimer = null;
    }
    this.diag.ttsStatus = "IDLE";
    this._lastSpokenAt = Date.now();
    this._ttsCooldownUntil = this._lastSpokenAt + 420;
    this._devLog("tts_completed", { wakeWordEnabled: this.wakeWordEnabled, autoContinue });
    const tapBtn = document.getElementById("mayaTapSpeakText");
    if (tapBtn) tapBtn.textContent = "Speak";

    const cb = this._onSpeechComplete;
    this._onSpeechComplete = null;
    if (typeof cb === "function") {
      this._echoResumeTimer = setTimeout(() => cb(), 260);
      this._renderLiveDiagIfOpen();
      return;
    }

    const shouldResumeNav = Boolean(this._resumeListenAfterNav && this.handsFreeEnabled);
    if (shouldResumeNav) {
      this._resumeListenAfterNav = false;
      try {
        if (typeof sessionStorage !== "undefined") sessionStorage.removeItem("maya_resume_listen_until");
      } catch {}
    }
    if ((autoContinue || shouldResumeNav) && this.isOpen && this.handsFreeEnabled) {
      this._echoResumeTimer = setTimeout(() => {
        if (this.isOpen && this.state === "MAYA_SPEAKING") this.startListeningUserCommand();
      }, 360);
      return;
    }

    if (this.wakeWordEnabled && window.mayaWakeWord) {
      // Delay resumption briefly so speaker room echo decays before wake-word mic re-arms
      window.mayaWakeWord.resume(380);
      this.setState("WAKE_WORD_LISTENING");
    } else {
      this.setState("IDLE");
    }
    this._renderLiveDiagIfOpen();
  }

  interruptSpeech(silent = false) {
    this._speakGen += 1;
    this._onSpeechComplete = null;
    this._streamSpeechChain = null;
    this._streamConsumedChars = 0;
    if (this._ttsWatchdog) {
      clearTimeout(this._ttsWatchdog);
      this._ttsWatchdog = null;
    }
    if (this._ttsKeepAliveTimer) {
      clearInterval(this._ttsKeepAliveTimer);
      this._ttsKeepAliveTimer = null;
    }
    if (this._echoResumeTimer) {
      clearTimeout(this._echoResumeTimer);
      this._echoResumeTimer = null;
    }
    if (this._ttsAbortControllers && this._ttsAbortControllers.size > 0) {
      this._ttsAbortControllers.forEach((ctrl) => { try { ctrl.abort(); } catch {} });
      this._ttsAbortControllers.clear();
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
    if (this._activeAudioBlobUrl && typeof URL !== "undefined" && URL.revokeObjectURL) {
      try { URL.revokeObjectURL(this._activeAudioBlobUrl); } catch {}
      this._activeAudioBlobUrl = null;
    }
    if ("speechSynthesis" in window && (window.speechSynthesis.speaking || window.speechSynthesis.pending)) {
      window.speechSynthesis.cancel();
      this.currentUtterance = null;
      wasSpeaking = true;
    }
    if (wasSpeaking && !silent) {
      const tapBtn = document.getElementById("mayaTapSpeakText");
      if (tapBtn) tapBtn.textContent = "Speak";
      this.setState("INTERRUPTED");
      setTimeout(() => this.setState(this.wakeWordEnabled ? "WAKE_WORD_LISTENING" : "IDLE"), 450);
    }
  }

  async globalStopBackend() {
    try {
      await fetch("/api/maya/stop", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-CSRFToken": this._getCsrf() },
      });
    } catch {}
  }

  async clearHistory() {
    try {
      await fetch("/api/maya/clear", {
        method: "POST",
        headers: { "X-CSRFToken": this._getCsrf() },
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
    } catch {}
  }

  _appendTranscriptMessage(text, role, photoDataUri = null, spokenEn = null) {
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

    if (role === "assistant" && text) {
      const tools = document.createElement("div");
      tools.className = "maya-msg-tools";

      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "maya-msg-tool-btn";
      copyBtn.textContent = "Copy";
      copyBtn.addEventListener("click", () => {
        navigator.clipboard?.writeText(text).catch(() => {});
        copyBtn.textContent = "Copied";
        setTimeout(() => { copyBtn.textContent = "Copy"; }, 1200);
      });

      const replayBtn = document.createElement("button");
      replayBtn.type = "button";
      replayBtn.className = "maya-msg-tool-btn";
      replayBtn.textContent = "Speak";
      replayBtn.addEventListener("click", () => this.speakText(text, spokenEn || text, false));

      const upBtn = document.createElement("button");
      upBtn.type = "button";
      upBtn.className = "maya-msg-tool-btn";
      upBtn.textContent = "Helpful";
      upBtn.addEventListener("click", () => {
        upBtn.classList.add("is-voted");
        fetch("/api/ai/feedback", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-CSRFToken": this._getCsrf() },
          body: JSON.stringify({ rating: 1, comment: text.slice(0, 140) }),
        }).catch(() => {});
      });

      tools.appendChild(copyBtn);
      tools.appendChild(replayBtn);
      tools.appendChild(upBtn);
      msg.appendChild(tools);
    }

    area.appendChild(msg);
    area.scrollTop = area.scrollHeight;
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Cohesive Obsidian Botanical Aurora Waveform Renderer (Dock + Command Stage)
  // ─────────────────────────────────────────────────────────────────────────

  _startWaveformRenderer() {
    const canvas = document.getElementById("mayaWaveformCanvas");
    const triggerCanvas = document.getElementById("mayaTriggerWaveCanvas");
    if (!canvas && !triggerCanvas) return;
    const ctx = canvas ? canvas.getContext("2d") : null;
    const triggerCtx = triggerCanvas ? triggerCanvas.getContext("2d") : null;
    const prefersReducedMotion =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    let phase = 0;
    let triggerHoverSmooth = 0;
    let triggerEnergySmooth = 0.0;
    let lastStaticKey = "";

    const isDarkTheme = () =>
      document.documentElement.classList.contains("dark") ||
      document.documentElement.getAttribute("data-theme") === "dark";

    const drawRestingBaseline = (targetCtx, w, h, isDock) => {
      const midY = h * 0.5;
      const padX = isDock ? 12 : 16;
      const spanW = w - padX * 2;
      const isHovered = isDock && this.isTriggerHovered;
      const isErr = this.state === "ERROR" || this.state === "INTERRUPTED" || this.state === "MIC_UNAVAILABLE" || this.state === "PERMISSION_REQUIRED";
      const dark = isDock ? isDarkTheme() : true;
      targetCtx.clearRect(0, 0, w, h);

      if (!isDock) {
        const bed = targetCtx.createRadialGradient(w * 0.5, midY, 2, w * 0.5, midY, w * 0.42);
        bed.addColorStop(
          0,
          isErr
            ? "rgba(225, 29, 72, 0.16)"
            : isHovered
              ? "rgba(20, 184, 166, 0.22)"
              : "rgba(13, 148, 136, 0.12)"
        );
        bed.addColorStop(1, "rgba(0, 0, 0, 0)");
        targetCtx.fillStyle = bed;
        targetCtx.fillRect(0, 0, w, h);
      }

      const lineGrad = targetCtx.createLinearGradient(padX, midY, w - padX, midY);
      if (isErr) {
        lineGrad.addColorStop(0, "rgba(225, 29, 72, 0)");
        lineGrad.addColorStop(0.22, dark ? "rgba(251, 113, 133, 0.72)" : "rgba(225, 29, 72, 0.72)");
        lineGrad.addColorStop(0.5, dark ? "rgba(254, 205, 211, 0.96)" : "rgba(190, 18, 60, 0.98)");
        lineGrad.addColorStop(0.78, dark ? "rgba(251, 113, 133, 0.72)" : "rgba(225, 29, 72, 0.72)");
        lineGrad.addColorStop(1, "rgba(225, 29, 72, 0)");
      } else if (!dark) {
        lineGrad.addColorStop(0, "rgba(38, 61, 50, 0)");
        lineGrad.addColorStop(0.22, isHovered ? "rgba(38, 61, 50, 0.90)" : "rgba(38, 61, 50, 0.76)");
        lineGrad.addColorStop(0.5, isHovered ? "rgba(30, 49, 40, 1)" : "rgba(38, 61, 50, 0.96)");
        lineGrad.addColorStop(0.78, isHovered ? "rgba(213, 163, 106, 0.85)" : "rgba(77, 135, 109, 0.72)");
        lineGrad.addColorStop(1, "rgba(38, 61, 50, 0)");
      } else {
        lineGrad.addColorStop(0, "rgba(106, 168, 139, 0)");
        lineGrad.addColorStop(0.22, isHovered ? "rgba(106, 168, 139, 0.80)" : "rgba(106, 168, 139, 0.58)");
        lineGrad.addColorStop(0.5, isHovered ? "rgba(242, 239, 231, 0.96)" : "rgba(137, 190, 170, 0.92)");
        lineGrad.addColorStop(0.78, isHovered ? "rgba(213, 163, 106, 0.78)" : "rgba(213, 163, 106, 0.56)");
        lineGrad.addColorStop(1, "rgba(106, 168, 139, 0)");
      }

      if (isDock) {
        // Calm static flowing ribbon waveform silhouette at rest (matches active ribbon wave)
        const samples = 64;
        const energy = isErr ? 0.48 : isHovered ? 1.18 : 0.96;
        const restRibbons = isErr
          ? [
              { top: dark ? "rgba(251, 113, 133, 0.65)" : "rgba(225, 29, 72, 0.54)", bot: "rgba(225, 29, 72, 0.03)", freq: 1.5, shift: 0.2, height: h * 0.2, skew: 0.16 },
            ]
          : [
              { top: dark ? "rgba(20, 184, 166, 0.66)" : "rgba(13, 148, 136, 0.50)", bot: dark ? "rgba(20, 184, 166, 0.03)" : "rgba(13, 148, 136, 0.02)", freq: 1.45, shift: 0.4, height: h * 0.24, skew: 0.22 },
              { top: dark ? "rgba(94, 234, 212, 0.48)" : "rgba(45, 212, 191, 0.34)", bot: "rgba(94, 234, 212, 0.02)", freq: 2.35, shift: 1.4, height: h * 0.19, skew: -0.14 },
              { top: dark ? "rgba(213, 163, 106, 0.46)" : "rgba(213, 163, 106, 0.34)", bot: "rgba(213, 163, 106, 0.02)", freq: 2.1, shift: 2.6, height: h * 0.15, skew: -0.2 },
            ];

        targetCtx.save();
        targetCtx.globalCompositeOperation = dark ? "lighter" : "source-over";

        restRibbons.forEach((ribbon, rIdx) => {
          const up = [];
          const dn = [];
          for (let i = 0; i <= samples; i++) {
            const p = i / samples;
            const x = padX + p * spanW;
            const env = Math.pow(Math.sin(p * Math.PI), 1.9);
            const drift = Math.sin(p * Math.PI * 2 * ribbon.freq + ribbon.shift) * (h * 0.06) * env * energy;
            const lobe = 0.55 + 0.45 * Math.sin(p * Math.PI * (1.8 + rIdx * 0.4) + ribbon.shift);
            const thick = ribbon.height * env * energy * (0.42 + lobe * 0.62);
            up.push([x, midY + drift - thick * (1 + ribbon.skew)]);
            dn.push([x, midY + drift + thick * (1 - ribbon.skew)]);
          }

          targetCtx.beginPath();
          targetCtx.moveTo(up[0][0], up[0][1]);
          for (let i = 1; i < up.length; i++) {
            targetCtx.quadraticCurveTo(up[i - 1][0], up[i - 1][1], (up[i - 1][0] + up[i][0]) * 0.5, (up[i - 1][1] + up[i][1]) * 0.5);
          }
          targetCtx.lineTo(up[up.length - 1][0], up[up.length - 1][1]);
          for (let i = dn.length - 1; i >= 1; i--) {
            targetCtx.quadraticCurveTo(dn[i][0], dn[i][1], (dn[i][0] + dn[i - 1][0]) * 0.5, (dn[i][1] + dn[i - 1][1]) * 0.5);
          }
          targetCtx.closePath();

          const grad = targetCtx.createLinearGradient(0, midY - h * 0.36, 0, midY + h * 0.36);
          grad.addColorStop(0, ribbon.bot);
          grad.addColorStop(0.45, ribbon.top);
          grad.addColorStop(0.55, ribbon.top);
          grad.addColorStop(1, ribbon.bot);
          targetCtx.fillStyle = grad;
          targetCtx.fill();
        });

        targetCtx.beginPath();
        for (let i = 0; i <= samples; i++) {
          const p = i / samples;
          const x = padX + p * spanW;
          const env = Math.pow(Math.sin(p * Math.PI), 1.65);
          const wave = Math.sin(p * Math.PI * 3.4 + 0.8) * 0.72 + Math.cos(p * Math.PI * 5.2 - 0.5) * 0.28;
          const y = midY + wave * env * (h * 0.08) * energy;
          if (i === 0) targetCtx.moveTo(x, y);
          else targetCtx.lineTo(x, y);
        }
        targetCtx.strokeStyle = lineGrad;
        targetCtx.lineWidth = 2.2;
        targetCtx.lineCap = "round";
        targetCtx.lineJoin = "round";
        targetCtx.shadowColor = dark ? "rgba(45, 212, 191, 0.48)" : "rgba(13, 110, 91, 0.22)";
        targetCtx.shadowBlur = dark ? 8 : 4;
        targetCtx.stroke();
        targetCtx.restore();
      } else {
        // Resting stage spectrum ticks + luminous center node
        const tickCount = 32;
        targetCtx.save();
        for (let i = 0; i < tickCount; i++) {
          const p = (i + 0.5) / tickCount;
          const x = padX + p * spanW;
          const env = Math.pow(Math.sin(p * Math.PI), 1.7);
          const barH = (2.5 + env * 7.5) * (isHovered ? 1.25 : 1.0);
          targetCtx.beginPath();
          targetCtx.moveTo(x, midY - barH);
          targetCtx.lineTo(x, midY + barH);
          targetCtx.strokeStyle = isErr
            ? `rgba(251, 113, 133, ${(0.18 + env * 0.35).toFixed(2)})`
            : `rgba(94, 234, 212, ${(0.14 + env * 0.32).toFixed(2)})`;
          targetCtx.lineWidth = 2.2;
          targetCtx.lineCap = "round";
          targetCtx.stroke();
        }
        targetCtx.restore();

        targetCtx.beginPath();
        targetCtx.moveTo(padX, midY);
        targetCtx.lineTo(w - padX, midY);
        targetCtx.strokeStyle = lineGrad;
        targetCtx.lineWidth = 2.0;
        targetCtx.stroke();

        targetCtx.beginPath();
        targetCtx.arc(w * 0.5, midY, 4.2, 0, Math.PI * 2);
        targetCtx.fillStyle = isErr
          ? "rgba(251, 113, 133, 0.92)"
          : isHovered
            ? "rgba(94, 234, 212, 0.98)"
            : "rgba(45, 212, 191, 0.85)";
        targetCtx.fill();
      }
    };

    const drawRibbonWave = (targetCtx, w, h, level, freqData, isDock) => {
      if (this.state === "IDLE" || (prefersReducedMotion && this.state !== "USER_SPEAKING")) {
        drawRestingBaseline(targetCtx, w, h, isDock);
        return;
      }

      const midY = h * 0.5;
      targetCtx.clearRect(0, 0, w, h);

      const hoverTarget = isDock && this.isTriggerHovered ? 1 : 0;
      if (isDock) triggerHoverSmooth += (hoverTarget - triggerHoverSmooth) * 0.12;

      let targetEnergy = 0.55;
      let speedMul = 1.0;
      if (this.state === "USER_SPEAKING") {
        targetEnergy = Math.max(0.88, Math.min(1.58, 0.78 + level * 2.35));
        speedMul = 2.2;
      } else if (this.state === "MAYA_SPEAKING") {
        targetEnergy = 1.08 + Math.sin(phase * 2.8) * 0.18 + Math.cos(phase * 4.1) * 0.08;
        speedMul = 1.95;
      } else if (this.state === "PROCESSING") {
        targetEnergy = 0.92;
        speedMul = 2.4;
      } else if (this.state === "WAKE_WORD_LISTENING" || this.state === "ACTIVATED" || this.state === "INITIALIZING") {
        targetEnergy = this.state === "ACTIVATED" ? 0.98 : 0.62 + triggerHoverSmooth * 0.2;
        speedMul = this.state === "ACTIVATED" ? 1.9 : 1.32;
      } else if (this.state === "ERROR" || this.state === "INTERRUPTED" || this.state === "PERMISSION_REQUIRED" || this.state === "MIC_UNAVAILABLE") {
        targetEnergy = 0.38;
        speedMul = 0.75;
      }

      if (isDock) triggerEnergySmooth += (targetEnergy - triggerEnergySmooth) * 0.16;
      const energy = isDock ? triggerEnergySmooth : targetEnergy;
      const t = phase * speedMul;

      let palettes;
      if (this.state === "PROCESSING") {
        palettes = [
          { top: "rgba(245, 158, 11, 0.82)", bot: "rgba(213, 163, 106, 0.04)", freq: 1.55, speed: 1.3, shift: 0.0, height: h * 0.28, skew: 0.22 },
          { top: "rgba(20, 184, 166, 0.66)", bot: "rgba(13, 148, 136, 0.04)", freq: 2.15, speed: -1.15, shift: 1.7, height: h * 0.22, skew: -0.18 },
        ];
      } else if (this.state === "WAKE_WORD_LISTENING" || this.state === "ACTIVATED" || this.state === "INITIALIZING") {
        palettes = [
          { top: "rgba(56, 189, 248, 0.72)", bot: "rgba(56, 189, 248, 0.04)", freq: 1.6, speed: 1.0, shift: 0.4, height: h * 0.23, skew: 0.18 },
          { top: "rgba(20, 184, 166, 0.66)", bot: "rgba(13, 148, 136, 0.04)", freq: 2.25, speed: -0.95, shift: 2.1, height: h * 0.19, skew: -0.14 },
          { top: "rgba(213, 163, 106, 0.44)", bot: "rgba(213, 163, 106, 0.03)", freq: 2.7, speed: 0.85, shift: 3.4, height: h * 0.14, skew: 0.1 },
        ];
      } else if (this.state === "ERROR" || this.state === "INTERRUPTED" || this.state === "PERMISSION_REQUIRED" || this.state === "MIC_UNAVAILABLE") {
        palettes = [
          { top: "rgba(244, 63, 94, 0.76)", bot: "rgba(225, 29, 72, 0.04)", freq: 1.4, speed: 0.8, shift: 0.0, height: h * 0.2, skew: 0.15 },
          { top: "rgba(213, 163, 106, 0.52)", bot: "rgba(213, 163, 106, 0.04)", freq: 2.0, speed: -0.9, shift: 2.1, height: h * 0.16, skew: -0.14 },
        ];
      } else {
        palettes = [
          { top: "rgba(20, 184, 166, 0.84)", bot: "rgba(13, 148, 136, 0.04)", freq: 1.45, speed: 0.92, shift: 0.2, height: h * 0.30, skew: 0.25 },
          { top: "rgba(94, 234, 212, 0.68)", bot: "rgba(45, 212, 191, 0.04)", freq: 2.35, speed: 1.24, shift: 2.8, height: h * 0.24, skew: 0.15 },
          { top: "rgba(213, 163, 106, 0.56)", bot: "rgba(185, 131, 73, 0.03)", freq: 2.05, speed: -0.94, shift: 1.5, height: h * 0.18, skew: -0.2 },
        ];
      }

      if (!isDock) {
        const bed = targetCtx.createRadialGradient(w * 0.5, midY, 4, w * 0.5, midY, w * 0.46);
        bed.addColorStop(
          0,
          this.state === "PROCESSING"
            ? "rgba(245, 158, 11, 0.22)"
            : this.state === "WAKE_WORD_LISTENING" || this.state === "INITIALIZING"
              ? "rgba(56, 189, 248, 0.18)"
              : this.state === "ERROR" || this.state === "INTERRUPTED" || this.state === "PERMISSION_REQUIRED" || this.state === "MIC_UNAVAILABLE"
                ? "rgba(225, 29, 72, 0.18)"
                : "rgba(20, 184, 166, 0.24)"
        );
        bed.addColorStop(1, "rgba(0, 0, 0, 0)");
        targetCtx.fillStyle = bed;
        targetCtx.fillRect(0, 0, w, h);
      }

      const dark = isDock ? isDarkTheme() : true;
      targetCtx.save();
      targetCtx.globalCompositeOperation = dark ? "lighter" : "source-over";

      const padX = isDock ? 10 : 18;
      const spanW = w - padX * 2;
      const samples = isDock ? 56 : 76;

      // Symmetric Micro-Equalizer Spectrum Bars behind the Aurora Ribbons on the Voice Stage
      if (!isDock) {
        const barCount = 40;
        const scanPos = ((t * 0.22) % 1 + 1) % 1;
        for (let b = 0; b < barCount; b++) {
          const p = (b + 0.5) / barCount;
          const x = padX + p * spanW;
          const env = Math.pow(Math.sin(p * Math.PI), 1.55);
          let binGain = 0.35 + 0.25 * Math.sin(p * Math.PI * 5 + t * 1.4);
          if (freqData && freqData.length > 0 && this.state === "USER_SPEAKING") {
            const symP = Math.abs(p - 0.5) * 2;
            const fIdx = Math.min(freqData.length - 1, Math.floor(symP * (freqData.length * 0.42)));
            binGain = 0.25 + (freqData[fIdx] / 255.0) * 1.35;
          } else if (this.state === "MAYA_SPEAKING") {
            binGain = 0.45 + 0.48 * Math.abs(Math.sin(p * 11 - t * 1.8) * Math.cos(p * 6 + t * 1.1));
          } else if (this.state === "PROCESSING") {
            const dist = Math.abs(p - scanPos);
            binGain = 0.2 + Math.max(0, 1 - dist * 5.2) * 0.95;
          }
          const halfBar = Math.max(3, Math.min(h * 0.34, h * 0.14 * env * energy * binGain));
          targetCtx.beginPath();
          targetCtx.moveTo(x, midY - halfBar);
          targetCtx.lineTo(x, midY + halfBar);
          targetCtx.strokeStyle =
            this.state === "PROCESSING"
              ? `rgba(245, 158, 11, ${(0.18 + env * 0.34).toFixed(2)})`
              : this.state === "ERROR" || this.state === "INTERRUPTED"
                ? `rgba(251, 113, 133, ${(0.18 + env * 0.32).toFixed(2)})`
                : b % 4 === 0
                  ? `rgba(213, 163, 106, ${(0.18 + env * 0.32).toFixed(2)})`
                  : `rgba(94, 234, 212, ${(0.16 + env * 0.34).toFixed(2)})`;
          targetCtx.lineWidth = Math.max(2.4, (spanW / barCount) * 0.38);
          targetCtx.lineCap = "round";
          targetCtx.stroke();
        }
      }

      palettes.forEach((ribbon, rIdx) => {
        const up = [];
        const dn = [];
        for (let i = 0; i <= samples; i++) {
          const p = i / samples;
          const x = padX + p * spanW;
          const env = Math.pow(Math.sin(p * Math.PI), 2.0);
          let audioLift = 1.0;
          if (freqData && freqData.length > 0 && this.state === "USER_SPEAKING") {
            const fIdx = Math.min(freqData.length - 1, Math.floor(p * (freqData.length * 0.38)));
            audioLift = 1.0 + (freqData[fIdx] / 255.0) * 1.18;
          }
          const hA = Math.sin(p * Math.PI * 2 * ribbon.freq + t * ribbon.speed + ribbon.shift);
          const hB = Math.cos(p * Math.PI * 3.0 - t * ribbon.speed * 0.72 + ribbon.shift * 1.2);
          const drift = (hA * 0.65 + hB * 0.35) * (h * 0.08) * env * energy;
          const lobe = 0.54 + 0.46 * Math.sin(p * Math.PI * (1.8 + rIdx * 0.35) + t * ribbon.speed * 0.8 + ribbon.shift);
          const thick = ribbon.height * env * energy * audioLift * (0.42 + lobe * 0.66);
          up.push([x, midY + drift - thick * (1 + ribbon.skew)]);
          dn.push([x, midY + drift + thick * (1 - ribbon.skew)]);
        }

        targetCtx.beginPath();
        targetCtx.moveTo(up[0][0], up[0][1]);
        for (let i = 1; i < up.length; i++) {
          targetCtx.quadraticCurveTo(up[i - 1][0], up[i - 1][1], (up[i - 1][0] + up[i][0]) * 0.5, (up[i - 1][1] + up[i][1]) * 0.5);
        }
        targetCtx.lineTo(up[up.length - 1][0], up[up.length - 1][1]);
        for (let i = dn.length - 1; i >= 1; i--) {
          targetCtx.quadraticCurveTo(dn[i][0], dn[i][1], (dn[i][0] + dn[i - 1][0]) * 0.5, (dn[i][1] + dn[i - 1][1]) * 0.5);
        }
        targetCtx.closePath();

        const grad = targetCtx.createLinearGradient(0, midY - h * 0.42, 0, midY + h * 0.42);
        grad.addColorStop(0, ribbon.bot);
        grad.addColorStop(0.4, ribbon.top);
        grad.addColorStop(0.6, ribbon.top);
        grad.addColorStop(1, ribbon.bot);
        targetCtx.fillStyle = grad;
        targetCtx.fill();
      });

      // Luminous Filament Core
      targetCtx.beginPath();
      for (let i = 0; i <= samples; i++) {
        const p = i / samples;
        const x = padX + p * spanW;
        const env = Math.pow(Math.sin(p * Math.PI), 1.85);
        const y = midY + (Math.sin(p * Math.PI * 3.4 + t * 1.15) * (h * 0.055) + Math.cos(p * Math.PI * 5.2 - t * 0.9) * (h * 0.025)) * env * energy;
        if (i === 0) targetCtx.moveTo(x, y);
        else targetCtx.lineTo(x, y);
      }
      const spineGrad = targetCtx.createLinearGradient(padX, midY, w - padX, midY);
      if (dark) {
        spineGrad.addColorStop(0, "rgba(242,239,231,0)");
        spineGrad.addColorStop(0.24, "rgba(94,234,212,0.88)");
        spineGrad.addColorStop(0.5, "rgba(255,255,255,0.98)");
        spineGrad.addColorStop(0.76, "rgba(213,163,106,0.84)");
        spineGrad.addColorStop(1, "rgba(242,239,231,0)");
      } else {
        spineGrad.addColorStop(0, "rgba(38,61,50,0)");
        spineGrad.addColorStop(0.24, "rgba(13,148,136,0.90)");
        spineGrad.addColorStop(0.5, "rgba(38,61,50,1)");
        spineGrad.addColorStop(0.76, "rgba(213,163,106,0.86)");
        spineGrad.addColorStop(1, "rgba(38,61,50,0)");
      }
      targetCtx.strokeStyle = spineGrad;
      targetCtx.lineWidth = isDock ? 2.2 : 2.6;
      targetCtx.shadowColor = dark ? "rgba(45, 212, 191, 0.55)" : "rgba(13, 148, 136, 0.24)";
      targetCtx.shadowBlur = dark ? 6 : 3;
      targetCtx.stroke();

      // Crystalline Center Pulse Node on Stage
      if (!isDock) {
        const pulseRadius = Math.max(3.5, Math.min(8.5, 4.2 + energy * 2.4));
        targetCtx.beginPath();
        targetCtx.arc(w * 0.5, midY, pulseRadius, 0, Math.PI * 2);
        targetCtx.fillStyle =
          this.state === "PROCESSING"
            ? "rgba(252, 211, 77, 0.92)"
            : this.state === "ERROR" || this.state === "INTERRUPTED"
              ? "rgba(253, 164, 175, 0.92)"
              : "rgba(240, 253, 250, 0.95)";
        targetCtx.fill();
      }
      targetCtx.restore();
    };

    const render = () => {
      this.animationFrameId = requestAnimationFrame(render);

      const isStaticFrame = this.state === "IDLE" || prefersReducedMotion;
      const staticKey = `${this.state}:${this.isOpen}:${this.activeTab}:${this.isTriggerHovered}:${isDarkTheme()}`;
      if (isStaticFrame && staticKey === lastStaticKey) {
        return;
      }

      if (isStaticFrame) {
        lastStaticKey = staticKey;
        phase = 1.25;
      } else {
        lastStaticKey = "";
        phase += 0.048;
      }

      let level = 0.0;
      let freqData = new Uint8Array(0);
      if (window.mayaAudio && window.mayaAudio.isMicActive) {
        level = window.mayaAudio.getAudioLevel();
        freqData = window.mayaAudio.getFrequencyData();
      }

      if (triggerCanvas && triggerCtx) {
        drawRibbonWave(triggerCtx, triggerCanvas.width, triggerCanvas.height, level, freqData, true);
      }
      if (canvas && ctx && this.isOpen && this.activeTab === "chat") {
        drawRibbonWave(ctx, canvas.width, canvas.height, level, freqData, false);
      }
    };

    render();
  }
}

document.addEventListener("DOMContentLoaded", () => {
  if (!window.maya) {
    window.maya = new MayaAssistant();
  }
});
