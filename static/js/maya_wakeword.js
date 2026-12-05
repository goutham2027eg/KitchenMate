/**
 * Maya AI 3.0 — Client-Side Wake-Word Engine ("Hey Maya" / "Maya")
 * Fixes:
 * 1. Fresh SpeechRecognition instance per restart cycle (prevents Chromium dead-instance stalls).
 * 2. Safe async pauseAndWait() interlock so single-recognition browsers release mic before command capture.
 * 3. Full-phrase capture for single-breath commands ("Hey Maya, open my products") via final/debounce gate
 *    instead of premature 2-word interim truncation.
 * 4. Honest browser capability, tab suspension, and acoustic echo pause/resume interlocks.
 * Zero continuous microphone audio uploads.
 */

class MayaWakeWordEngine {
  constructor() {
    this.recognition = null;
    this.engineState = "STOPPED"; // STOPPED | STARTING | LISTENING | PAUSED_COMMAND | PAUSED_SPEECH | SUSPENDED_TAB | UNSUPPORTED | ERROR
    this.isListening = false;
    this.isEnabled = false;
    this.isPaused = false;
    this.isAborting = false;
    this.abortWaiters = [];

    this.strictMode = localStorage.getItem("maya_ww_strict") === "true";
    this.lang = localStorage.getItem("maya_lang") === "ta" ? "ta-IN" : "en-US";
    this.lastActivationTime = 0;
    this.cooldownMs = 2200;
    this.trailingTimer = null;
    this.pendingTrailingHit = null;
    this.restartTimer = null;

    this.strictKeywords = ["hey maya", "hai maya", "a maya", "ay maya", "he maya", "ஹே மாயா", "ஹை மாயா"];
    this.flexibleKeywords = [...this.strictKeywords, "maya", "மாயா"];

    this.onActivatedCallbacks = [];
    this.onStatusChangeCallbacks = [];
    this.onDiagnosticCallbacks = [];

    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    this.isSupported = Boolean(SpeechRec);
    if (!this.isSupported) {
      this.engineState = "UNSUPPORTED";
    }

    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        if (this.isListening) {
          this.engineState = "SUSPENDED_TAB";
          this._stopRecognitionInstance();
          this._emitStatus("tab_hidden");
          this._diag("WAKE_WORD", "Paused (tab hidden)");
        }
      } else {
        if (this.isEnabled && !this.isPaused && !this.isListening) {
          this._diag("WAKE_WORD", "Tab visible again; resuming wake word");
          this.start();
        }
      }
    });
  }

  _diag(stage, message) {
    this.onDiagnosticCallbacks.forEach((cb) => cb({ stage, message, state: this.engineState }));
  }

  setStrictMode(strict) {
    this.strictMode = Boolean(strict);
    localStorage.setItem("maya_ww_strict", this.strictMode ? "true" : "false");
    this._emitStatus("config_updated");
    this._diag("WAKE_WORD", `Wake phrase mode: ${this.strictMode ? "Strict (Hey Maya)" : "Flexible (Hey Maya / Maya)"}`);
  }

  setLanguage(langCode) {
    const nextLang = langCode === "ta" || langCode === "ta-IN" ? "ta-IN" : "en-US";
    if (this.lang === nextLang) return;
    this.lang = nextLang;
    this._diag("WAKE_WORD", `Wake-word language set to ${this.lang}`);
    if (this.isEnabled && !this.isPaused && this.isListening) {
      this._stopRecognitionInstance();
      setTimeout(() => {
        if (this.isEnabled && !this.isPaused) this.start();
      }, 220);
    }
  }

  _matchWakePhrase(transcriptLower) {
    const kws = this.strictMode ? this.strictKeywords : this.flexibleKeywords;
    for (const kw of kws) {
      const escaped = kw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const rx = new RegExp(`(?:^|\\s)${escaped}(?:$|\\s|[,:;.!?])`, "i");
      const m = transcriptLower.match(rx);
      if (m) {
        const idx = m.index ?? 0;
        const afterStart = idx + m[0].length;
        const trailing = transcriptLower.slice(afterStart).trim();
        return { matched: kw, trailingCommand: trailing };
      }
    }
    return null;
  }

  _clearTrailingTimer() {
    if (this.trailingTimer) {
      clearTimeout(this.trailingTimer);
      this.trailingTimer = null;
    }
  }

  _flushPendingTrailing() {
    this._clearTrailingTimer();
    if (!this.pendingTrailingHit) return;
    const hit = this.pendingTrailingHit;
    this.pendingTrailingHit = null;
    this.lastActivationTime = Date.now();
    this._diag("WAKE_WORD", `Activated (${hit.wakePhrase}) -> trailing: "${hit.trailingCommand || "(none)"}"`);
    this._emitActivated(hit);
  }

  _createFreshRecognition() {
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRec) return null;

    const rec = new SpeechRec();
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 2;
    rec.lang = this.lang || "en-US";

    rec.onstart = () => {
      this.isListening = true;
      this.isAborting = false;
      this.engineState = "LISTENING";
      this._emitStatus("active");
      this._diag("WAKE_WORD", "Listening for 'Hey Maya'");
    };

    rec.onresult = (event) => {
      if (this.isPaused) return;
      const now = Date.now();
      if (now - this.lastActivationTime < this.cooldownMs) {
        return;
      }

      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        const raw = (result[0]?.transcript || "").trim();
        const lower = raw.toLowerCase();
        if (!lower) continue;

        // Hands-free stop listening
        if (lower === "stop listening" || lower === "disable wake word") {
          this.lastActivationTime = now;
          this._clearTrailingTimer();
          this.pendingTrailingHit = null;
          this._diag("WAKE_WORD", "Hands-free stop listening heard");
          this._emitActivated({ transcript: raw, trailingCommand: "stop listening", wakePhrase: "stop listening" });
          return;
        }

        const hit = this._matchWakePhrase(lower);
        if (!hit) continue;

        if (!hit.trailingCommand) {
          // Bare "Hey Maya": Wait briefly (350ms) in case user continues speaking in the same breath!
          if (result.isFinal) {
            this._flushPendingTrailing();
            this.lastActivationTime = now;
            this._diag("WAKE_WORD", `Activated on bare wake phrase "${hit.matched}"`);
            this._emitActivated({ transcript: raw, trailingCommand: "", wakePhrase: hit.matched });
            return;
          }
          this.pendingTrailingHit = { transcript: raw, trailingCommand: "", wakePhrase: hit.matched };
          this._clearTrailingTimer();
          this.trailingTimer = setTimeout(() => {
            this._flushPendingTrailing();
          }, 550);
        } else {
          // Single-breath command ("Hey Maya open my products"): wait for final result or 650ms speech pause
          this.pendingTrailingHit = {
            transcript: raw,
            trailingCommand: hit.trailingCommand,
            wakePhrase: hit.matched,
          };
          if (result.isFinal) {
            this._flushPendingTrailing();
            return;
          }
          this._clearTrailingTimer();
          this.trailingTimer = setTimeout(() => {
            this._flushPendingTrailing();
          }, 650);
        }
      }
    };

    rec.onerror = (event) => {
      if (event.error === "aborted" || event.error === "no-speech") {
        return;
      }
      if (event.error === "not-allowed" || event.error === "service-not-allowed") {
        this.isEnabled = false;
        this.isListening = false;
        this.engineState = "ERROR";
        this._emitStatus("permission_denied");
        this._diag("WAKE_WORD", `Permission blocked: ${event.error}`);
        return;
      }
      this._diag("WAKE_WORD", `Spotter error: ${event.error}`);
      this._emitStatus(`error:${event.error}`);
    };

    rec.onend = () => {
      const wasAborting = this.isAborting;
      this.isListening = false;
      this.isAborting = false;
      this.recognition = null;

      // Flush any trailing command waiting if recognition stopped cleanly
      if (this.pendingTrailingHit && !this.isPaused) {
        this._flushPendingTrailing();
      }

      // Resolve anyone waiting for .abort() to complete cleanly
      while (this.abortWaiters.length > 0) {
        const resolve = this.abortWaiters.shift();
        try { resolve(); } catch {}
      }

      if (this.isEnabled && !this.isPaused && !document.hidden) {
        if (this.restartTimer) clearTimeout(this.restartTimer);
        this.restartTimer = setTimeout(() => {
          if (this.isEnabled && !this.isPaused && !this.isListening && !document.hidden) {
            this._startFreshInstance();
          }
        }, wasAborting ? 350 : 280);
      } else {
        this.engineState = document.hidden
          ? "SUSPENDED_TAB"
          : this.isPaused
          ? "PAUSED_COMMAND"
          : "STOPPED";
        this._emitStatus(document.hidden ? "tab_hidden" : this.isPaused ? "paused" : "stopped");
      }
    };

    return rec;
  }

  _startFreshInstance() {
    if (!this.isSupported || this.isListening || this.isPaused || document.hidden) return false;
    try {
      const rec = this._createFreshRecognition();
      if (!rec) return false;
      this.recognition = rec;
      this.engineState = "STARTING";
      rec.start();
      return true;
    } catch (err) {
      this.isListening = false;
      this.recognition = null;
      this.engineState = "ERROR";
      this._diag("WAKE_WORD", `Start collision (${err?.message || "unknown"}); retrying`);
      return false;
    }
  }

  async start() {
    if (!this.isSupported) {
      this.engineState = "UNSUPPORTED";
      this._emitStatus("unsupported_browser");
      this._diag("WAKE_WORD", "Browser does not support Web SpeechRecognition");
      return false;
    }

    if (document.hidden) {
      this.isEnabled = true;
      this.engineState = "SUSPENDED_TAB";
      this._emitStatus("tab_hidden");
      return false;
    }

    this.isEnabled = true;
    this.isPaused = false;
    if (this.isListening) return true;

    // Request mic permission only once if needed; release immediately so SpeechRecognition has uncontested mic access
    if (window.mayaAudio && window.mayaAudio.permissionState === "prompt") {
      try {
        await window.mayaAudio.requestMicrophone();
        window.mayaAudio.releaseMicrophone();
      } catch {
        this.isEnabled = false;
        this.isListening = false;
        this.engineState = "ERROR";
        this._emitStatus("permission_denied");
        this._diag("WAKE_WORD", "Microphone permission denied");
        return false;
      }
    }

    return this._startFreshInstance();
  }

  pause(reason = "PAUSED_COMMAND") {
    this.isPaused = true;
    this._clearTrailingTimer();
    this.pendingTrailingHit = null;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    this.engineState = reason;
    this._stopRecognitionInstance();
    this._emitStatus("paused");
  }

  /**
   * Abort active wake-word recognition and wait until browser releases audio capture.
   */
  pauseAndWait(reason = "PAUSED_COMMAND", timeoutMs = 340) {
    const wasRunning = this.isListening || Boolean(this.recognition);
    this.pause(reason);
    if (!wasRunning) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };
      this.abortWaiters.push(done);
      setTimeout(done, timeoutMs);
    });
  }

  resume(delayMs = 360) {
    this.isPaused = false;
    if (this.isEnabled && !document.hidden && !this.isListening) {
      if (this.restartTimer) clearTimeout(this.restartTimer);
      this.restartTimer = setTimeout(() => {
        if (this.isEnabled && !this.isPaused && !this.isListening && !document.hidden) {
          this._startFreshInstance();
        }
      }, delayMs);
    } else if (!this.isEnabled) {
      this.engineState = "STOPPED";
      this._emitStatus("stopped");
    }
  }

  stop() {
    this.isEnabled = false;
    this.isPaused = false;
    this._clearTrailingTimer();
    this.pendingTrailingHit = null;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    this.engineState = "STOPPED";
    this._stopRecognitionInstance();
    this._emitStatus("stopped");
    this._diag("WAKE_WORD", "Stopped");
  }

  _stopRecognitionInstance() {
    if (this.recognition) {
      this.isAborting = true;
      try {
        this.recognition.abort();
      } catch {}
    }
    this.isListening = false;
  }

  onActivated(callback) {
    this.onActivatedCallbacks.push(callback);
  }

  _emitActivated(payload) {
    this.onActivatedCallbacks.forEach((cb) => cb(payload));
  }

  onStatusChange(callback) {
    this.onStatusChangeCallbacks.push(callback);
  }

  onDiagnostic(callback) {
    this.onDiagnosticCallbacks.push(callback);
  }

  _emitStatus(reason = "update") {
    this.onStatusChangeCallbacks.forEach((cb) =>
      cb({
        isEnabled: this.isEnabled,
        isListening: this.isListening,
        isSupported: this.isSupported,
        strictMode: this.strictMode,
        engineState: this.engineState,
        reason,
      })
    );
  }
}

window.mayaWakeWord = new MayaWakeWordEngine();
