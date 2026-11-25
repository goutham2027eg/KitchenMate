/**
 * Maya AI 3.0 — Master Voice Assistant Controller
 * Orchestrates:
 * 1. 9 Assistant States (IDLE, WAKE_WORD_LISTENING, ACTIVATED, USER_SPEAKING,
 *    PROCESSING, MAYA_SPEAKING, INTERRUPTED, ERROR, OFFLINE)
 * 2. Real-time Audio Waveform & Siri Orb visual physics
 * 3. Client-side "Hey Maya" wake-phrase spotter
 * 4. Multilingual STT & Female TTS (English & Tamil)
 * 5. Bounded Kitchen Mate conversational context and action confirmations
 */

class MayaAssistantController {
  constructor() {
    this.state = "IDLE";
    this.currentLanguage = localStorage.getItem("maya_lang") || "en";
    this.wakeWordEnabled = localStorage.getItem("maya_ww_enabled") === "true";
    this.isOpen = false;
    this.activeRecognition = null;
    this.currentUtterance = null;
    this.selectedVoice = null;
    this.animationFrameId = null;

    // State mapping descriptions (English / Tamil)
    this.stateDescriptions = {
      IDLE: { en: "Tap orb or say 'Hey Maya'", ta: "ஆர்பை தொடவும் அல்லது 'Hey Maya' என கூறவும்" },
      WAKE_WORD_LISTENING: { en: "Listening for 'Hey Maya'...", ta: "'Hey Maya' என அழைக்க காத்திருக்கிறது..." },
      ACTIVATED: { en: "Listening to you...", ta: "நான் கேட்கிறேன்..." },
      USER_SPEAKING: { en: "Listening...", ta: "கேட்கிறது..." },
      PROCESSING: { en: "Processing command...", ta: "செயலாக்குகிறது..." },
      MAYA_SPEAKING: { en: "Speaking...", ta: "பதிலளிக்கிறது..." },
      INTERRUPTED: { en: "Interrupted", ta: "நிறுத்தப்பட்டது" },
      ERROR: { en: "Error encountered", ta: "பிழை ஏற்பட்டது" },
      OFFLINE: { en: "Assistant offline", ta: "ஆஃப்லைனில் உள்ளது" }
    };

    this._initDom();
    this._initVoices();
    this._bindEvents();
    this._startWaveformRenderer();

    // Auto-resume wake word if enabled previously
    if (this.wakeWordEnabled) {
      setTimeout(() => {
        this.enableWakeWord(true);
      }, 1000);
    }
  }

  /**
   * Inject floating UI elements if not already in document.
   */
  _initDom() {
    if (document.getElementById("mayaFloatingContainer")) return;

    const container = document.createElement("div");
    container.id = "mayaFloatingContainer";
    container.className = "state-idle";
    container.innerHTML = `
      <!-- Floating Orb Trigger Button -->
      <button class="maya-trigger-btn" id="mayaTriggerBtn" aria-label="Open Maya Voice Assistant" title="Maya AI 3.0 (Alt+M)">
        <div class="maya-mini-orb"></div>
      </button>

      <!-- Glassmorphism Assistant Window -->
      <div class="maya-window" id="mayaWindow">
        <!-- Header -->
        <div class="maya-header">
          <div class="maya-title-wrap">
            <span class="text-sm font-bold text-white tracking-wide">Maya AI</span>
            <span class="maya-badge">3.0</span>
          </div>
          <div class="maya-header-controls">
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

        <!-- Siri Orb Section -->
        <div class="maya-orb-section">
          <div class="maya-orb-stage">
            <div class="maya-orb-halo"></div>
            <div class="maya-siri-orb" id="mayaMainOrb"></div>
          </div>
          <div class="maya-waveform-wrap">
            <canvas id="mayaWaveformCanvas" width="300" height="34"></canvas>
          </div>
          <div class="maya-status-text" id="mayaStatusText">Tap orb or say 'Hey Maya'</div>
          <button class="maya-tap-speak-btn" id="mayaTapSpeakBtn" title="Click to speak">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="23"/><line x1="8" y1="23" x2="16" y2="23"/></svg>
            <span id="mayaTapSpeakText">Tap to Speak</span>
          </button>
        </div>

        <!-- Conversation Transcript Area -->
        <div class="maya-transcript-area" id="mayaTranscriptArea">
          <div class="maya-msg maya-msg-assistant">
            Hello! I am Maya. Ask me about your pantry, expiring items, recipes, or cart.
          </div>
        </div>

        <!-- Interactive Text Input Bar -->
        <form class="maya-text-form" id="mayaTextForm">
          <input type="text" class="maya-text-input" id="mayaTextInput" placeholder="Type a command or tap mic..." autocomplete="off" />
          <button type="submit" class="maya-send-btn" title="Send message" aria-label="Send">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>
          </button>
        </form>

        <!-- Diagnostics Status Bar -->
        <div class="maya-diag-bar">
          <span id="mayaMicStatus">Mic: Ready</span>
          <span id="mayaVoiceStatus">Voice: Auto</span>
        </div>

        <!-- Footer Controls -->
        <div class="maya-footer">
          <!-- Language Toggle -->
          <div class="maya-lang-toggle">
            <div class="maya-lang-opt ${this.currentLanguage === 'en' ? 'is-active' : ''}" data-lang="en">EN</div>
            <div class="maya-lang-opt ${this.currentLanguage === 'ta' ? 'is-active' : ''}" data-lang="ta">தமிழ்</div>
          </div>

          <!-- Wake Word Toggle -->
          <div class="maya-ww-wrap" id="mayaWwToggle" title="Continuous 'Hey Maya' Wake Word">
            <div class="maya-switch ${this.wakeWordEnabled ? 'is-on' : ''}" id="mayaWwSwitch">
              <div class="maya-switch-thumb"></div>
            </div>
            <span>Hey Maya</span>
          </div>
        </div>
      </div>
    `;

    document.body.appendChild(container);
  }

  /**
   * Discover and cache high-quality natural female voices across English and Tamil.
   */
  _initVoices() {
    if (!("speechSynthesis" in window)) return;

    const loadVoices = () => {
      const voices = window.speechSynthesis.getVoices();
      if (!voices || voices.length === 0) return;

      const voiceStatus = document.getElementById("mayaVoiceStatus");

      if (this.currentLanguage === "ta") {
        this.selectedVoice = voices.find(v => v.lang.startsWith("ta") || v.lang.includes("Tamil")) || null;
        if (voiceStatus) {
          voiceStatus.textContent = this.selectedVoice ? `Voice: ${this.selectedVoice.name}` : "Voice: English Fallback (No Tamil OS Voice)";
        }
      } else {
        // Find natural female English voice
        this.selectedVoice = voices.find(v => 
          v.lang.startsWith("en") && 
          (v.name.toLowerCase().includes("female") || 
           v.name.toLowerCase().includes("natural") || 
           v.name.toLowerCase().includes("google uk english female") ||
           v.name.toLowerCase().includes("zira") ||
           v.name.toLowerCase().includes("hazel") ||
           v.name.toLowerCase().includes("samantha") ||
           v.name.toLowerCase().includes("jenny"))
        ) || voices.find(v => v.lang.startsWith("en")) || null;

        if (voiceStatus) {
          voiceStatus.textContent = this.selectedVoice ? `Voice: ${this.selectedVoice.name}` : "Voice: Standard Default";
        }
      }
    };

    loadVoices();
    if (window.speechSynthesis.onvoiceschanged !== undefined) {
      window.speechSynthesis.onvoiceschanged = loadVoices;
    }
  }

  _bindEvents() {
    // 1. Trigger Orb & Tap to Speak
    const triggerBtn = document.getElementById("mayaTriggerBtn");
    const mainOrb = document.getElementById("mayaMainOrb");
    const tapSpeakBtn = document.getElementById("mayaTapSpeakBtn");
    const closeBtn = document.getElementById("mayaCloseBtn");
    const clearBtn = document.getElementById("mayaClearBtn");
    const stopBtn = document.getElementById("mayaStopBtn");
    const wwToggle = document.getElementById("mayaWwToggle");
    const textForm = document.getElementById("mayaTextForm");
    const textInput = document.getElementById("mayaTextInput");

    triggerBtn.addEventListener("click", () => this.toggleWindow());
    mainOrb.addEventListener("click", () => this.startListeningUserCommand());
    if (tapSpeakBtn) {
      tapSpeakBtn.addEventListener("click", () => this.startListeningUserCommand());
    }
    closeBtn.addEventListener("click", () => this.closeWindow());

    // 2. Interactive Text Input Form
    if (textForm) {
      textForm.addEventListener("submit", (e) => {
        e.preventDefault();
        const val = textInput.value.trim();
        if (val) {
          textInput.value = "";
          this._dispatchUserQuery(val);
        }
      });
    }

    // 3. Clear History
    clearBtn.addEventListener("click", () => this.clearHistory());

    // 4. Stop Speaking / Interruption
    stopBtn.addEventListener("click", () => this.interruptSpeech());

    // 5. Wake-Word Toggle Switch
    wwToggle.addEventListener("click", () => {
      this.enableWakeWord(!this.wakeWordEnabled);
    });

    // 6. Language Switcher
    document.querySelectorAll(".maya-lang-opt").forEach(opt => {
      opt.addEventListener("click", (e) => {
        const lang = e.currentTarget.dataset.lang;
        this.setLanguage(lang);
      });
    });

    // 7. Keyboard Shortcut: Alt + M
    document.addEventListener("keydown", (e) => {
      if (e.altKey && (e.key === "m" || e.key === "M")) {
        e.preventDefault();
        this.toggleWindow();
        if (this.isOpen) {
          this.startListeningUserCommand();
        }
      }
    });

    // 8. Bind Wake-Word Activation Event
    if (window.mayaWakeWord) {
      window.mayaWakeWord.onActivated((transcript) => {
        console.info("[Maya] Wake-word triggered:", transcript);
        this.openWindow();
        this.setState("ACTIVATED");
        setTimeout(() => {
          this.startListeningUserCommand();
        }, 500);
      });
    }

    // 9. Bind Audio Hardware Disconnect / Error
    if (window.mayaAudio) {
      window.mayaAudio.on("onError", (msg) => {
        this.setState("ERROR", msg);
        const micStatus = document.getElementById("mayaMicStatus");
        if (micStatus) micStatus.textContent = "Mic: Blocked/Offline";
      });
    }
  }

  /**
   * Set one of the 9 strict assistant states.
   */
  setState(newState, customStatus = null) {
    this.state = newState;
    const container = document.getElementById("mayaFloatingContainer");
    const statusText = document.getElementById("mayaStatusText");

    if (container) {
      container.className = `state-${newState.toLowerCase()}`;
    }

    if (statusText) {
      const descObj = this.stateDescriptions[newState] || { en: newState, ta: newState };
      statusText.textContent = customStatus || (this.currentLanguage === "ta" ? descObj.ta : descObj.en);
    }
  }

  toggleWindow() {
    if (this.isOpen) {
      this.closeWindow();
    } else {
      this.openWindow();
    }
  }

  openWindow() {
    this.isOpen = true;
    const win = document.getElementById("mayaWindow");
    if (win) win.classList.add("is-open");
  }

  closeWindow() {
    this.isOpen = false;
    const win = document.getElementById("mayaWindow");
    if (win) win.classList.remove("is-open");
    this.interruptSpeech();

    // If wake-word is active, return to wake-word listening
    if (this.wakeWordEnabled) {
      this.setState("WAKE_WORD_LISTENING");
    } else {
      this.setState("IDLE");
    }
  }

  setLanguage(lang) {
    this.currentLanguage = lang;
    localStorage.setItem("maya_lang", lang);
    document.querySelectorAll(".maya-lang-opt").forEach(opt => {
      opt.classList.toggle("is-active", opt.dataset.lang === lang);
    });
    this._initVoices();
    this.setState(this.state);
  }

  async enableWakeWord(enable) {
    this.wakeWordEnabled = enable;
    localStorage.setItem("maya_ww_enabled", enable ? "true" : "false");
    const sw = document.getElementById("mayaWwSwitch");
    if (sw) sw.classList.toggle("is-on", enable);

    if (enable) {
      if (window.mayaWakeWord) {
        const started = await window.mayaWakeWord.start();
        if (started) {
          this.setState("WAKE_WORD_LISTENING");
        } else {
          this.setState("ERROR", "Microphone required for 'Hey Maya'");
        }
      }
    } else {
      if (window.mayaWakeWord) {
        window.mayaWakeWord.stop();
      }
      if (window.mayaAudio) {
        window.mayaAudio.releaseMicrophone();
      }
      this.setState("IDLE");
    }
  }

  /**
   * Start listening to user speech command (STT).
   */
  async startListeningUserCommand() {
    this.interruptSpeech();

    // Pause wake-word spotter to prevent Chrome SpeechRecognition collision
    if (window.mayaWakeWord) {
      window.mayaWakeWord.pause();
    }

    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRec) {
      this.setState("ERROR", "Speech recognition not supported in this browser. Please type below.");
      return;
    }

    try {
      await window.mayaAudio.requestMicrophone();
      const micStatus = document.getElementById("mayaMicStatus");
      if (micStatus) micStatus.textContent = "Mic: Active";
    } catch (e) {
      this.setState("ERROR", "Microphone access denied. Please click allow in browser or type below.");
      return;
    }

    this.setState("USER_SPEAKING");
    const tapBtn = document.getElementById("mayaTapSpeakText");
    if (tapBtn) tapBtn.textContent = "Listening... Speak now";

    if (this.activeRecognition) {
      try { this.activeRecognition.abort(); } catch (e) {}
    }

    // Delay initialization slightly to let the previous audio session release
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
          if (e.results[i].isFinal) {
            finalTranscript += e.results[i][0].transcript;
          } else {
            interim += e.results[i][0].transcript;
          }
        }
        const liveText = finalTranscript || interim;
        if (liveText) {
          const statusText = document.getElementById("mayaStatusText");
          if (statusText) statusText.textContent = `"${liveText}"`;
        }
      };

      rec.onerror = (e) => {
        console.warn("[Maya] Recognition error:", e.error);
        if (tapBtn) tapBtn.textContent = "Tap to Speak";
        if (e.error !== "no-speech") {
          this.setState("ERROR", `Speech error: ${e.error}`);
        } else {
          this.setState(this.wakeWordEnabled ? "WAKE_WORD_LISTENING" : "IDLE");
        }
        if (this.wakeWordEnabled && window.mayaWakeWord) {
          window.mayaWakeWord.resume();
        }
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
      } catch (err) {
        console.warn("[Maya] Start rec failed:", err);
        if (this.wakeWordEnabled && window.mayaWakeWord) {
          window.mayaWakeWord.resume();
        }
      }
    }, 120);
  }

  /**
   * Dispatch spoken query to backend API.
   */
  async _dispatchUserQuery(text) {
    this.setState("PROCESSING");
    const tapBtn = document.getElementById("mayaTapSpeakText");
    if (tapBtn) tapBtn.textContent = "Processing...";
    this._appendTranscriptMessage(text, "user");

    const csrfToken = window.csrfToken || document.querySelector('meta[name="csrf-token"]')?.content || "";

    try {
      const res = await fetch("/api/maya/chat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-CSRFToken": csrfToken
        },
        body: JSON.stringify({
          text: text,
          language: this.currentLanguage,
          source: "interactive",
          csrf_token: csrfToken
        })
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || `HTTP ${res.status}`);
      }

      const data = await res.json();
      this._handleApiResponse(data);
    } catch (err) {
      console.error("[Maya] API Error:", err);
      const errMsg = this.currentLanguage === "ta" 
        ? "மன்னிக்கவும், பிழை ஏற்பட்டது. மீண்டும் முயற்சிக்கவும்." 
        : "Sorry, I encountered an error processing your request.";
      this.setState("ERROR");
      this._appendTranscriptMessage(errMsg, "assistant");
      this.speakText(errMsg, "Sorry, an error occurred. Please try again.");
    }
  }

  _handleApiResponse(data) {
    const spoken = data.spoken_text || data.display_text || "";
    const spokenEn = data.spoken_text_en || spoken;
    const display = data.display_text || spoken;

    this._appendTranscriptMessage(display, "assistant");

    // If sensitive action requires confirmation, render confirmation card
    if (data.requires_confirmation) {
      this._renderConfirmationCard(data.pending_prompt || display);
    }

    this.speakText(spoken, spokenEn);
  }

  _renderConfirmationCard(prompt) {
    const area = document.getElementById("mayaTranscriptArea");
    if (!area) return;

    const card = document.createElement("div");
    card.className = "maya-confirm-card";
    card.innerHTML = `
      <div class="text-xs text-amber-200 font-medium">${prompt}</div>
      <div class="maya-confirm-actions">
        <button class="maya-btn-confirm" id="mayaConfirmYes">Confirm</button>
        <button class="maya-btn-cancel" id="mayaConfirmNo">Cancel</button>
      </div>
    `;

    card.querySelector("#mayaConfirmYes").addEventListener("click", () => {
      card.remove();
      this._sendConfirmationDecision("yes");
    });

    card.querySelector("#mayaConfirmNo").addEventListener("click", () => {
      card.remove();
      this._sendConfirmationDecision("no");
    });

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
          "X-CSRFToken": csrfToken
        },
        body: JSON.stringify({
          decision: decision,
          language: this.currentLanguage,
          csrf_token: csrfToken
        })
      });

      const data = await res.json();
      this._handleApiResponse(data);
    } catch (e) {
      this.setState("ERROR", "Confirmation failed.");
    }
  }

  /**
   * Speak output via SpeechSynthesis (TTS) with natural female voice.
   * Handles Windows SAPI voice culture constraints gracefully.
   */
  speakText(text, englishFallbackText = null) {
    if (!("speechSynthesis" in window) || !text) {
      if (this.wakeWordEnabled && window.mayaWakeWord) {
        window.mayaWakeWord.resume();
        this.setState("WAKE_WORD_LISTENING");
      } else {
        this.setState("IDLE");
      }
      return;
    }

    try {
      window.speechSynthesis.cancel();
      window.speechSynthesis.resume();
    } catch (e) {}

    this.setState("MAYA_SPEAKING");
    const tapBtn = document.getElementById("mayaTapSpeakText");
    if (tapBtn) tapBtn.textContent = "Speaking...";

    const voices = window.speechSynthesis.getVoices();
    let voice = null;
    let textToSpeak = text;
    let langToUse = this.currentLanguage === "ta" ? "ta-IN" : "en-US";

    if (this.currentLanguage === "ta") {
      voice = voices.find(v => v.lang.startsWith("ta") || v.lang.includes("Tamil"));
      if (!voice) {
        // No Tamil voice installed on OS -> fall back to English female voice
        voice = voices.find(v => 
          v.name.toLowerCase().includes("zira") || 
          v.name.toLowerCase().includes("hazel") || 
          (v.lang.startsWith("en") && v.name.toLowerCase().includes("female"))
        ) || voices.find(v => v.lang.startsWith("en"));

        if (voice) {
          langToUse = voice.lang;
          textToSpeak = englishFallbackText || text;
        }
      }
    } else {
      voice = voices.find(v => 
        v.name.toLowerCase().includes("zira") || 
        v.name.toLowerCase().includes("hazel") || 
        (v.lang.startsWith("en") && v.name.toLowerCase().includes("female"))
      ) || voices.find(v => v.lang.startsWith("en"));

      if (voice) {
        langToUse = voice.lang;
      }
    }

    const utterance = new SpeechSynthesisUtterance(textToSpeak);
    utterance.lang = langToUse;
    utterance.rate = 1.0;
    utterance.pitch = 1.05;

    if (voice) {
      utterance.voice = voice;
    }

    const onFinish = () => {
      this.currentUtterance = null;
      if (tapBtn) tapBtn.textContent = "Tap to Speak";
      if (this.wakeWordEnabled && window.mayaWakeWord) {
        window.mayaWakeWord.resume();
        this.setState("WAKE_WORD_LISTENING");
      } else {
        this.setState("IDLE");
      }
    };

    utterance.onend = onFinish;
    utterance.onerror = (e) => {
      console.warn("[Maya] TTS error:", e);
      onFinish();
    };

    this.currentUtterance = utterance;
    try {
      window.speechSynthesis.speak(utterance);
    } catch (e) {
      onFinish();
    }
  }

  interruptSpeech() {
    if ("speechSynthesis" in window && window.speechSynthesis.speaking) {
      window.speechSynthesis.cancel();
      this.currentUtterance = null;
      this.setState("INTERRUPTED");
      setTimeout(() => {
        this.setState(this.wakeWordEnabled ? "WAKE_WORD_LISTENING" : "IDLE");
      }, 500);
    }
  }

  async clearHistory() {
    const csrfToken = document.querySelector('meta[name="csrf-token"]')?.content || "";
    try {
      await fetch("/api/maya/clear", {
        method: "POST",
        headers: { "X-CSRFToken": csrfToken }
      });
      const area = document.getElementById("mayaTranscriptArea");
      if (area) {
        area.innerHTML = `
          <div class="maya-msg maya-msg-assistant">
            ${this.currentLanguage === 'ta' ? 'உரையாடல் வரலாறு அழிக்கப்பட்டது. நான் கேட்கிறேன்.' : 'Conversation history cleared. I am listening.'}
          </div>
        `;
      }
    } catch (e) {
      console.warn("[Maya] Clear history failed:", e);
    }
  }

  _appendTranscriptMessage(text, role) {
    const area = document.getElementById("mayaTranscriptArea");
    if (!area) return;

    const msg = document.createElement("div");
    msg.className = `maya-msg maya-msg-${role}`;
    msg.textContent = text;
    area.appendChild(msg);
    area.scrollTop = area.scrollHeight;
  }

  /**
   * Real-time canvas waveform and Siri Orb physical reactivity.
   */
  _startWaveformRenderer() {
    const canvas = document.getElementById("mayaWaveformCanvas");
    const orb = document.getElementById("mayaMainOrb");
    if (!canvas) return;
    const ctx = canvas.getContext("2d");

    const render = () => {
      this.animationFrameId = requestAnimationFrame(render);

      const width = canvas.width;
      const height = canvas.height;
      ctx.clearRect(0, 0, width, height);

      // Get real audio energy level
      let level = 0.0;
      let freqData = new Uint8Array(0);
      if (window.mayaAudio && window.mayaAudio.isMicActive) {
        level = window.mayaAudio.getAudioLevel();
        freqData = window.mayaAudio.getFrequencyData();
      }

      // 1. Physically scale the Siri Orb to actual microphone energy
      if (orb) {
        if (this.state === "USER_SPEAKING") {
          const orbScale = 1.0 + level * 0.45;
          orb.style.transform = `scale(${orbScale.toFixed(3)})`;
        } else if (this.state !== "MAYA_SPEAKING" && this.state !== "ACTIVATED") {
          orb.style.transform = "scale(1)";
        }
      }

      // 2. Draw live curved audio waveform on canvas
      ctx.lineWidth = 2.5;
      const gradient = ctx.createLinearGradient(0, 0, width, 0);
      gradient.addColorStop(0, "rgba(56, 189, 248, 0.2)");
      gradient.addColorStop(0.5, "rgba(129, 140, 248, 0.9)");
      gradient.addColorStop(1, "rgba(52, 211, 153, 0.8)");
      ctx.strokeStyle = gradient;

      ctx.beginPath();
      const points = 32;
      const sliceWidth = width / (points - 1);

      for (let i = 0; i < points; i++) {
        const x = i * sliceWidth;
        let amp = 0.0;

        if (freqData.length > 0 && (this.state === "USER_SPEAKING" || this.state === "WAKE_WORD_LISTENING")) {
          const freqIndex = Math.floor((i / points) * (freqData.length / 2));
          amp = (freqData[freqIndex] / 255.0) * (height / 2.2);
        } else if (this.state === "MAYA_SPEAKING") {
          // Synthetic pulse rhythm
          amp = Math.sin(Date.now() / 150 + i * 0.5) * 8.0;
        }

        const y = height / 2 + (i % 2 === 0 ? amp : -amp);
        if (i === 0) {
          ctx.moveTo(x, y);
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
    };

    render();
  }
}

// Auto-initialize Maya when DOM is ready
document.addEventListener("DOMContentLoaded", () => {
  window.maya = new MayaAssistantController();
});
