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
    this.neuralVoiceEnabled = localStorage.getItem("maya_neural_voice") !== "false";
    this.handsFreeEnabled = localStorage.getItem("maya_hands_free") === "true";
    this.isOpen = false;
    this.briefingLoaded = false;
    this.aiCapabilities = { ai_powered: false, tts_available: false, transcribe_available: false };
    this.urgentCount = 0;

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
        this.enableWakeWord(true);
      }, 1000);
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
          </div>
          <div class="maya-header-controls">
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
            <canvas id="mayaWaveformCanvas" width="360" height="82"></canvas>
            <div class="maya-waveform-hint">
              <span class="mwh-pulse"></span>
              <span class="mwh-label">Live Voice</span>
            </div>
          </div>
          <div class="maya-status-text" id="mayaStatusText">Tap wave, speak, or snap a photo</div>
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
      window.mayaWakeWord.onActivated(() => {
        this.openWindow();
        this.setState("ACTIVATED");
        setTimeout(() => {
          this.startListeningUserCommand();
        }, 420);
      });
    }

    if (window.mayaAudio) {
      window.mayaAudio.on("onError", (msg) => {
        this.setState("ERROR", msg);
      });
    }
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

      const studioBtn = document.getElementById("mayaStudioMicBtn");
      if (studioBtn) {
        studioBtn.style.display = this.aiCapabilities.transcribe_available && typeof MediaRecorder !== "undefined" ? "inline-flex" : "none";
      }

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

  openWindow() {
    this.isOpen = true;
    const win = document.getElementById("mayaWindow");
    if (win) win.classList.add("is-open");
    this._loadBriefing(false);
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

  async enableWakeWord(enable) {
    this.wakeWordEnabled = enable;
    localStorage.setItem("maya_ww_enabled", enable ? "true" : "false");
    document.getElementById("mayaWwSwitch")?.classList.toggle("is-on", enable);

    if (enable) {
      if (window.mayaWakeWord) {
        const started = await window.mayaWakeWord.start();
        if (started) this.setState("WAKE_WORD_LISTENING");
        else this.setState("ERROR", "Microphone required for 'Hey Maya'");
      }
    } else {
      if (window.mayaWakeWord) window.mayaWakeWord.stop();
      if (window.mayaAudio) window.mayaAudio.releaseMicrophone();
      this.setState("IDLE");
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Voice Input Mode 1: Instant Browser SpeechRecognition (with Studio Fallback)
  // ─────────────────────────────────────────────────────────────────────────

  async startListeningUserCommand() {
    this.interruptSpeech();
    if (this.isRecordingStudio) {
      this._stopStudioRecording(false);
      return;
    }

    if (window.mayaWakeWord) window.mayaWakeWord.pause();

    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRec) {
      if (this.aiCapabilities.transcribe_available && typeof MediaRecorder !== "undefined") {
        this.toggleStudioRecording();
        return;
      }
      this.setState("ERROR", "Speech recognition unavailable in this browser. Type below.");
      return;
    }

    try {
      if (window.mayaAudio) await window.mayaAudio.requestMicrophone();
    } catch {
      this.setState("ERROR", "Microphone access denied. Please allow mic or type below.");
      return;
    }

    this.setState("USER_SPEAKING");
    const tapBtn = document.getElementById("mayaTapSpeakText");
    if (tapBtn) tapBtn.textContent = "Listening...";

    if (this.activeRecognition) {
      try { this.activeRecognition.abort(); } catch {}
    }

    setTimeout(() => {
      const rec = new SpeechRec();
      rec.continuous = false;
      rec.interimResults = true;
      rec.maxAlternatives = 1;
      rec.lang = this.currentLanguage === "ta" ? "ta-IN" : "en-US";

      let finalTranscript = "";

      rec.onresult = (e) => {
        let interim = "";
        for (let i = e.resultIndex; i < e.results.length; ++i) {
          if (e.results[i].isFinal) finalTranscript += e.results[i][0].transcript;
          else interim += e.results[i][0].transcript;
        }
        const liveText = finalTranscript || interim;
        if (liveText) {
          const statusText = document.getElementById("mayaStatusText");
          if (statusText) statusText.textContent = `"${liveText}"`;
        }
      };

      rec.onerror = (e) => {
        if (tapBtn) tapBtn.textContent = "Tap to Speak";
        if (e.error !== "no-speech" && e.error !== "aborted") {
          this.setState("ERROR", `Mic error: ${e.error}`);
        } else {
          this.setState(this.wakeWordEnabled ? "WAKE_WORD_LISTENING" : "IDLE");
        }
        if (this.wakeWordEnabled && window.mayaWakeWord) window.mayaWakeWord.resume();
      };

      rec.onend = () => {
        this.activeRecognition = null;
        if (tapBtn) tapBtn.textContent = "Tap to Speak";
        if (finalTranscript.trim()) {
          this._dispatchUserQuery(finalTranscript.trim());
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
      } catch {
        if (tapBtn) tapBtn.textContent = "Tap to Speak";
        if (this.wakeWordEnabled && window.mayaWakeWord) window.mayaWakeWord.resume();
      }
    }, 100);
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Voice Input Mode 2: Studio AI Mic (MediaRecorder -> Gemini 3.5 Transcribe)
  // ─────────────────────────────────────────────────────────────────────────

  async toggleStudioRecording() {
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
    const attachedImage = this.pendingImageBase64;
    this._clearPendingPhoto();

    this.setState("PROCESSING");
    const tapBtn = document.getElementById("mayaTapSpeakText");
    if (tapBtn) tapBtn.textContent = "Thinking...";

    this._appendTranscriptMessage(text || "Analyze this kitchen photo", "user", attachedImage);

    const csrfToken = window.csrfToken || document.querySelector('meta[name="csrf-token"]')?.content || "";

    try {
      const res = await fetch("/api/maya/chat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-CSRFToken": csrfToken,
        },
        body: JSON.stringify({
          text: text,
          language: this.currentLanguage,
          page_context: window.location.pathname || "/kitchen",
          image: attachedImage,
          source: "interactive",
          csrf_token: csrfToken,
        }),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || `HTTP ${res.status}`);
      }

      const data = await res.json();
      this._handleApiResponse(data);
    } catch (err) {
      console.error("[Maya] API Error:", err);
      const errMsg =
        this.currentLanguage === "ta"
          ? "மன்னிக்கவும், பிழை ஏற்பட்டது. மீண்டும் முயற்சிக்கவும்."
          : "Sorry, I ran into an issue processing that request.";
      this.setState("ERROR");
      if (tapBtn) tapBtn.textContent = "Tap to Speak";
      this._appendTranscriptMessage(errMsg, "assistant");
      this.speakText(errMsg, "Sorry, an error occurred. Please try again.", false);
    }
  }

  _handleApiResponse(data) {
    const spoken = data.spoken_text || data.display_text || "";
    const spokenEn = data.spoken_text_en || spoken;
    const display = data.display_text || spoken;

    if (Array.isArray(data.actions_executed) && data.actions_executed.length > 0) {
      this._renderActionPills(data.actions_executed);
    }

    this._appendTranscriptMessage(display, "assistant");

    if (Array.isArray(data.grounding_sources) && data.grounding_sources.length > 0) {
      this._renderGroundingSources(data.grounding_sources);
    }

    if (data.rich_card) {
      this._renderRichCard(data.rich_card);
    }

    if (data.timer && data.timer.seconds > 0) {
      this.startTimer(data.timer.label || "Kitchen Timer", data.timer.seconds);
    }

    if (data.navigate_to) {
      this._renderNavigateButton(data.navigate_to);
      if (data.navigate_to !== window.location.pathname) {
        setTimeout(() => {
          window.location.href = data.navigate_to;
        }, 1600);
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

    const allowAutoListen = this.handsFreeEnabled && !data.requires_confirmation && !data.navigate_to;
    this.speakText(spoken, spokenEn, allowAutoListen);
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
    } else if (card.type === "pantry" || card.type === "cart") {
      title.textContent = card.title || (card.type === "cart" ? "Smart Cart" : "Pantry Overview");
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
          badge.style.display = data.count > 0 ? "inline-flex" : "none";
        }
      }
      if (typeof window.loadInventory === "function") window.loadInventory();
      if (typeof window.loadCart === "function") window.loadCart();
      if (typeof window.loadUseFirst === "function") window.loadUseFirst();
      if (typeof window.loadInsights === "function") window.loadInsights();
      if (typeof window.loadPriceIntelligence === "function") window.loadPriceIntelligence();
      this._loadBriefing(false);
    } catch {
      // Non-fatal
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Dual-Engine TTS: Studio Neural Voice (Gemini TTS) -> Web Speech Fallback
  // ─────────────────────────────────────────────────────────────────────────

  async speakText(text, englishFallbackText = null, autoContinue = false) {
    if (!text) {
      this._finishSpeaking(autoContinue);
      return;
    }

    this.interruptSpeech(true);
    this.setState("MAYA_SPEAKING");
    const tapBtn = document.getElementById("mayaTapSpeakText");
    if (tapBtn) tapBtn.textContent = "Speaking...";

    // 1. Try Studio Neural Voice (Gemini 3.8 Flash Lite TTS) first when enabled
    if (this.neuralVoiceEnabled && this.aiCapabilities.tts_available) {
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
    utterance.rate = 1.02;
    utterance.pitch = 1.04;
    if (voice) utterance.voice = voice;

    utterance.onend = () => {
      this.currentUtterance = null;
      this._finishSpeaking(autoContinue);
    };
    utterance.onerror = () => {
      this.currentUtterance = null;
      this._finishSpeaking(false);
    };

    this.currentUtterance = utterance;
    try {
      window.speechSynthesis.speak(utterance);
    } catch {
      this._finishSpeaking(false);
    }
  }

  _finishSpeaking(autoContinue) {
    const tapBtn = document.getElementById("mayaTapSpeakText");
    if (tapBtn) tapBtn.textContent = "Tap to Speak";

    if (autoContinue && this.isOpen && this.handsFreeEnabled) {
      setTimeout(() => {
        if (this.isOpen && this.state === "MAYA_SPEAKING") {
          this.startListeningUserCommand();
        }
      }, 450);
      return;
    }

    if (this.wakeWordEnabled && window.mayaWakeWord) {
      window.mayaWakeWord.resume();
      this.setState("WAKE_WORD_LISTENING");
    } else {
      this.setState("IDLE");
    }
  }

  interruptSpeech(silent = false) {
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

    const render = () => {
      this.animationFrameId = requestAnimationFrame(render);
      phase += 0.048;

      const width = canvas.width;
      const height = canvas.height;
      const midY = height / 2;
      ctx.clearRect(0, 0, width, height);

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
  window.maya = new MayaAssistantController();
});
