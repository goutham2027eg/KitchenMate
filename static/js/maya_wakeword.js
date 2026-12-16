/**
 * Maya AI 4.0 — Global Client-Side Wake-Word Engine ("Hey Maya" / "Hey Maia" / Tamil / Tanglish)
 * Fixes:
 * 1. Fresh SpeechRecognition instance per cycle with strict singleton lock (prevents multi-instance collisions).
 * 2. Eliminates double-activation race between interim debounce and final transcript arrival.
 * 3. Expands phonetic variations ("Hey Maya", "Hey Maia", "Hey Miya", "Hai Maya", Tamil) & cleans punctuation.
 * 4. Inspects all SpeechRecognition alternatives, not only index 0.
 * 5. Syncs strictMode default with Maya UI, eliminates startup getUserMedia thrashing when permission is already granted,
 *    and enforces bounded exponential backoff + online/offline suspension to prevent infinite restart loops.
 * Zero continuous microphone audio uploads.
 */

class MayaWakeWordEngine {
  constructor() {
    this.recognition = null;
    this.engineState = "STOPPED"; // STOPPED | INITIALIZING | STARTING | LISTENING | PAUSED_COMMAND | PAUSED_SPEECH | SUSPENDED_TAB | SUSPENDED_OFFLINE | PERMISSION_REQUIRED | PERMISSION_DENIED | MIC_UNAVAILABLE | UNSUPPORTED | ERROR
    this.isListening = false;
    this.isEnabled = false;
    this.isPaused = false;
    this.isAborting = false;
    this.abortWaiters = [];

    // Default strict mode ON (matches maya.js default `!== "false"`)
    this.strictMode = localStorage.getItem("maya_ww_strict") !== "false";
    this.lang = this._resolveWakeLanguage(localStorage.getItem("maya_lang"));
    this.lastActivationTime = 0;
    this.cooldownMs = 2200;
    this.trailingTimer = null;
    this.pendingTrailingHit = null;
    this.restartTimer = null;
    this.startStableTimer = null;
    this.consecutiveErrors = 0;
    this.maxConsecutiveErrors = 5;
    this.lastFatalError = "";
    this._startInFlight = null;

    this.strictKeywords = [
      "hey maya",
      "hey maia",
      "hey miya",
      "hey mia",
      "hey meya",
      "hey mya",
      "hey mahia",
      "hey mahiya",
      "hey mayer",
      "hey myers",
      "hey amaya",
      "hey mayaa",
      "hey maaya",
      "hey myra",
      "hai maya",
      "hai maia",
      "hay maya",
      "hei maya",
      "he maya",
      "hi maya",
      "a maya",
      "ay maya",
      "ok maya",
      "okay maya",
      "vanakkam maya",
      "வணக்கம் மாயா",
      "ஹே மாயா",
      "ஹை மாயா",
      "ஏ மாயா",
    ];
    this.flexibleKeywords = [...this.strictKeywords, "maya", "maia", "மாயா"];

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
        if (this.restartTimer) {
          clearTimeout(this.restartTimer);
          this.restartTimer = null;
        }
        if (this.isListening || this.recognition) {
          this.engineState = "SUSPENDED_TAB";
          this._stopRecognitionInstance();
          this._emitStatus("tab_hidden");
          this._diag("WAKE_WORD", "Paused (tab hidden)");
        }
      } else {
        if (this.isEnabled && !this.isPaused && !this.isListening && navigator.onLine !== false) {
          this._diag("WAKE_WORD", "Tab visible again; resuming wake word");
          this.consecutiveErrors = 0;
          this.start();
        }
      }
    });

    window.addEventListener("offline", () => {
      if (this.restartTimer) {
        clearTimeout(this.restartTimer);
        this.restartTimer = null;
      }
      if (this.isEnabled) {
        this.engineState = "SUSPENDED_OFFLINE";
        this._stopRecognitionInstance();
        this._emitStatus("network_offline");
        this._diag("WAKE_WORD", "Paused (network offline — browser SpeechRecognition requires connectivity)");
      }
    });

    window.addEventListener("online", () => {
      if (this.isEnabled && !this.isPaused && !document.hidden && !this.isListening) {
        this.consecutiveErrors = 0;
        this.lastFatalError = "";
        this._diag("WAKE_WORD", "Network online; resuming wake word");
        this.resume(350);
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

  _resolveWakeLanguage(langPref) {
    if (langPref === "ta" || langPref === "ta-IN") return "ta-IN";
    const navLang = typeof navigator !== "undefined" ? String(navigator.language || "").toLowerCase() : "";
    if (navLang === "en-in" || navLang.startsWith("en-in")) return "en-IN";
    return "en-US";
  }

  setLanguage(langCode) {
    const nextLang = this._resolveWakeLanguage(langCode);
    if (this.lang === nextLang) return;
    this.lang = nextLang;
    this._diag("WAKE_WORD", `Wake-word language set to ${this.lang}`);
    if (this.isEnabled && !this.isPaused && (this.isListening || this.recognition)) {
      this._stopRecognitionInstance();
      if (this.restartTimer) clearTimeout(this.restartTimer);
      this.restartTimer = setTimeout(() => {
        if (this.isEnabled && !this.isPaused && !document.hidden) this.start();
      }, 240);
    }
  }

  _normalizeForMatch(text) {
    return String(text || "")
      .toLowerCase()
      .replace(/[\p{P}\p{S}]+/gu, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  _matchWakePhrase(transcriptRaw) {
    const normalized = this._normalizeForMatch(transcriptRaw);
    if (!normalized) return null;
    const kws = this.strictMode ? this.strictKeywords : this.flexibleKeywords;
    for (const kw of kws) {
      const escaped = kw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const rx = new RegExp(`(?:^|\\s)${escaped}(?:$|\\s)`, "i");
      const m = normalized.match(rx);
      if (m) {
        const idx = m.index ?? 0;
        const afterStart = idx + m[0].length;
        const trailing = normalized.slice(afterStart).trim();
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
    if (!this.pendingTrailingHit) return false;
    const hit = this.pendingTrailingHit;
    this.pendingTrailingHit = null;
    const now = Date.now();
    if (now - this.lastActivationTime < this.cooldownMs) {
      return false;
    }
    this.lastActivationTime = now;
    this._diag("WAKE_WORD", `Activated (${hit.wakePhrase}) -> trailing: "${hit.trailingCommand || "(none)"}"`);
    this._emitActivated(hit);
    return true;
  }

  _scheduleRestart(delayMs) {
    if (!this.isEnabled || this.isPaused || document.hidden || navigator.onLine === false) {
      return;
    }
    if (this.consecutiveErrors >= this.maxConsecutiveErrors) {
      this.isEnabled = false;
      this.engineState = "ERROR";
      this._emitStatus("restart_limit");
      this._diag("WAKE_WORD", `Stopped after ${this.maxConsecutiveErrors} consecutive errors (${this.lastFatalError || "unknown"})`);
      return;
    }
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      if (this.isEnabled && !this.isPaused && !this.isListening && !this.recognition && !document.hidden && navigator.onLine !== false) {
        this._startFreshInstance();
      }
    }, delayMs);
  }

  _createFreshRecognition() {
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRec) return null;

    const rec = new SpeechRec();
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 5;
    rec.lang = this.lang || "en-US";

    rec.onstart = () => {
      if (this.recognition !== rec) return;
      this.isListening = true;
      this.isAborting = false;
      this.engineState = "LISTENING";
      if (this.startStableTimer) clearTimeout(this.startStableTimer);
      this.startStableTimer = setTimeout(() => {
        if (this.recognition === rec && this.isListening) {
          this.consecutiveErrors = 0;
          this.lastFatalError = "";
        }
      }, 700);
      this._emitStatus("active");
      this._diag("WAKE_WORD", "Listening for 'Hey Maya'");
      window.maya?._devLog?.("recognition_started", { kind: "wake_word", lang: this.lang });
    };

    rec.onresult = (event) => {
      if (this.isPaused || this.recognition !== rec) return;
      if (window.maya && (window.maya.state === "MAYA_SPEAKING" || Date.now() < (window.maya._ttsCooldownUntil || 0))) {
        return;
      }
      this.consecutiveErrors = 0;
      const now = Date.now();
      if (now - this.lastActivationTime < this.cooldownMs) {
        return;
      }

      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        let chosenRaw = (result[0]?.transcript || "").trim();
        let bestHit = null;

        // Inspect all recognition alternatives so phonetic variants like "Hey Maia" match reliably
        const altCount = Math.min(5, result.length || 1);
        for (let a = 0; a < altCount; a++) {
          const altRaw = (result[a]?.transcript || "").trim();
          if (!altRaw) continue;
          const candidate = this._matchWakePhrase(altRaw);
          if (candidate) {
            chosenRaw = altRaw;
            bestHit = candidate;
            break;
          }
        }

        const lower = chosenRaw.toLowerCase();
        if (!lower) continue;

        // Hands-free stop listening
        if (lower === "stop listening" || lower === "disable wake word") {
          this.lastActivationTime = now;
          this._clearTrailingTimer();
          this.pendingTrailingHit = null;
          this._diag("WAKE_WORD", "Hands-free stop listening heard");
          this._emitActivated({ transcript: chosenRaw, trailingCommand: "stop listening", wakePhrase: "stop listening" });
          return;
        }

        if (!bestHit) continue;

        if (!bestHit.trailingCommand) {
          // Wait briefly on interim in case user continues speaking in the same breath; finalize once on final!
          if (result.isFinal) {
            this._clearTrailingTimer();
            this.pendingTrailingHit = null;
            this.lastActivationTime = now;
            this._diag("WAKE_WORD", `Activated on wake phrase "${bestHit.matched}"`);
            this._emitActivated({ transcript: chosenRaw, trailingCommand: "", wakePhrase: bestHit.matched });
            return;
          }
          this.pendingTrailingHit = { transcript: chosenRaw, trailingCommand: "", wakePhrase: bestHit.matched };
          this._clearTrailingTimer();
          this.trailingTimer = setTimeout(() => {
            this._flushPendingTrailing();
          }, 420);
        } else {
          // Single-breath command ("Hey Maya show my kitchen inventory"): wait for final or brief pause
          this.pendingTrailingHit = {
            transcript: chosenRaw,
            trailingCommand: bestHit.trailingCommand,
            wakePhrase: bestHit.matched,
          };
          if (result.isFinal) {
            this._flushPendingTrailing();
            return;
          }
          this._clearTrailingTimer();
          this.trailingTimer = setTimeout(() => {
            this._flushPendingTrailing();
          }, 320);
        }
      }
    };

    rec.onerror = (event) => {
      if (this.recognition !== rec) return;
      const errCode = String(event?.error || "");
      if (errCode === "aborted" || errCode === "no-speech") {
        return;
      }
      this.lastFatalError = errCode;
      if (errCode === "not-allowed" || errCode === "service-not-allowed") {
        this.isEnabled = false;
        this.isListening = false;
        this.engineState = "PERMISSION_DENIED";
        this._emitStatus("permission_denied");
        this._diag("WAKE_WORD", `Permission blocked: ${errCode}`);
        return;
      }
      if (errCode === "audio-capture") {
        this.consecutiveErrors += 1;
        this.isEnabled = false;
        this.isListening = false;
        this.engineState = "MIC_UNAVAILABLE";
        this._emitStatus("mic_unavailable");
        this._diag("WAKE_WORD", "Microphone unavailable or captured by another app (audio-capture)");
        return;
      }
      if (errCode === "network") {
        this.consecutiveErrors += 1;
        this._diag("WAKE_WORD", navigator.onLine === false ? "Network offline" : "Speech service network hiccup");
        if (navigator.onLine === false) {
          this.engineState = "SUSPENDED_OFFLINE";
          this._emitStatus("network_offline");
        } else {
          this.engineState = "ERROR";
          this._emitStatus("error:network");
        }
        return;
      }
      this.consecutiveErrors += 1;
      this.engineState = "ERROR";
      this._diag("WAKE_WORD", `Spotter error: ${errCode}`);
      this._emitStatus(`error:${errCode}`);
    };

    rec.onend = () => {
      if (this.recognition !== rec) {
        while (this.abortWaiters.length > 0) {
          const resolve = this.abortWaiters.shift();
          try { resolve(); } catch {}
        }
        return;
      }
      if (this.startStableTimer) {
        clearTimeout(this.startStableTimer);
        this.startStableTimer = null;
      }
      const wasAborting = this.isAborting;
      this.isListening = false;
      this.isAborting = false;
      this.recognition = null;

      if (this.pendingTrailingHit && !this.isPaused) {
        this._flushPendingTrailing();
      }

      while (this.abortWaiters.length > 0) {
        const resolve = this.abortWaiters.shift();
        try { resolve(); } catch {}
      }

      if (navigator.onLine === false) {
        this.engineState = "SUSPENDED_OFFLINE";
        this._emitStatus("network_offline");
        return;
      }

      if (this.isEnabled && !this.isPaused && !document.hidden) {
        const delay = wasAborting
          ? 200
          : this.consecutiveErrors > 0
          ? Math.min(8000, 450 * Math.pow(2, this.consecutiveErrors - 1))
          : 180;
        window.maya?._devLog?.("wake_word_restarted", { delayMs: delay });
        this._scheduleRestart(delay);
      } else {
        this.engineState = document.hidden
          ? "SUSPENDED_TAB"
          : this.isPaused
          ? "PAUSED_COMMAND"
          : this.engineState === "PERMISSION_DENIED" || this.engineState === "MIC_UNAVAILABLE" || this.engineState === "ERROR"
          ? this.engineState
          : "STOPPED";
        this._emitStatus(
          document.hidden
            ? "tab_hidden"
            : this.isPaused
            ? "paused"
            : this.engineState === "PERMISSION_DENIED"
            ? "permission_denied"
            : this.engineState === "MIC_UNAVAILABLE"
            ? "mic_unavailable"
            : "stopped"
        );
      }
    };

    return rec;
  }

  _startFreshInstance() {
    if (
      !this.isSupported ||
      this.isListening ||
      this.recognition ||
      this.isPaused ||
      document.hidden ||
      navigator.onLine === false ||
      window.maya?.activeRecognition ||
      window.maya?.isStartingCommandRec
    ) {
      return false;
    }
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
      this.consecutiveErrors += 1;
      this.lastFatalError = err?.message || "start_error";
      this.engineState = "ERROR";
      this._diag("WAKE_WORD", `Start collision (${this.lastFatalError}); scheduling backoff retry`);
      const backoff = Math.min(8000, 500 * Math.pow(2, this.consecutiveErrors - 1));
      this._scheduleRestart(backoff);
      return false;
    }
  }

  async start() {
    if (this._startInFlight) {
      return this._startInFlight;
    }
    this._startInFlight = this._startInternal().finally(() => {
      this._startInFlight = null;
    });
    return this._startInFlight;
  }

  async _startInternal() {
    if (!this.isSupported) {
      this.engineState = "UNSUPPORTED";
      this._emitStatus("unsupported_browser");
      this._diag("WAKE_WORD", "Browser does not support Web SpeechRecognition");
      return false;
    }

    if (navigator.onLine === false) {
      this.isEnabled = true;
      this.engineState = "SUSPENDED_OFFLINE";
      this._emitStatus("network_offline");
      return false;
    }

    if (document.hidden) {
      this.isEnabled = true;
      this.engineState = "SUSPENDED_TAB";
      this._emitStatus("tab_hidden");
      return false;
    }

    if (this.isListening || this.recognition) {
      this.isEnabled = true;
      this.isPaused = false;
      return true;
    }

    this.engineState = "INITIALIZING";
    this._emitStatus("initializing");

    // Always resolve real Permission API state before deciding whether getUserMedia is needed
    let permState = window.mayaAudio?.permissionState || "prompt";
    if (window.mayaAudio && typeof window.mayaAudio.refreshPermissionState === "function") {
      permState = await window.mayaAudio.refreshPermissionState();
    }

    if (permState === "unsupported") {
      this.isEnabled = false;
      this.engineState = "MIC_UNAVAILABLE";
      this._emitStatus("mic_unavailable");
      return false;
    }

    if (permState === "denied") {
      this.isEnabled = false;
      this.engineState = "PERMISSION_DENIED";
      this._emitStatus("permission_denied");
      this._diag("WAKE_WORD", "Microphone permission denied in browser settings");
      return false;
    }

    // Only invoke getUserMedia to trigger browser consent when still in "prompt" state
    if (window.mayaAudio && permState === "prompt") {
      try {
        await window.mayaAudio.requestMicrophone();
        window.mayaAudio.releaseMicrophone();
      } catch (err) {
        let verifiedPerm = "prompt";
        try {
          if (typeof window.mayaAudio.refreshPermissionState === "function") {
            verifiedPerm = await window.mayaAudio.refreshPermissionState();
          }
        } catch {}
        const isNotFound = err && (err.name === "NotFoundError" || err.name === "DevicesNotFoundError");
        const isTrulyDenied =
          verifiedPerm === "denied" ||
          (verifiedPerm !== "prompt" && err && (err.name === "NotAllowedError" || err.name === "PermissionDeniedError"));
        this.isEnabled = false;
        this.isListening = false;
        this.engineState = isNotFound ? "MIC_UNAVAILABLE" : isTrulyDenied ? "PERMISSION_DENIED" : "PERMISSION_REQUIRED";
        this._emitStatus(isNotFound ? "mic_unavailable" : isTrulyDenied ? "permission_denied" : "permission_required");
        this._diag("WAKE_WORD", isNotFound ? "No microphone device found" : "Microphone permission required");
        return false;
      }
    }

    this.isEnabled = true;
    this.isPaused = false;
    this.consecutiveErrors = 0;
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

  pauseAndWait(reason = "PAUSED_COMMAND", timeoutMs = 520) {
    const wasRunning = this.isListening || Boolean(this.recognition);
    if (!wasRunning) {
      this.pause(reason);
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
      this.pause(reason);
    });
  }

  resume(delayMs = 380) {
    this.isPaused = false;
    if (navigator.onLine === false) {
      if (this.isEnabled) {
        this.engineState = "SUSPENDED_OFFLINE";
        this._emitStatus("network_offline");
      }
      return;
    }
    if (this.isEnabled && !document.hidden && !this.isListening && !this.recognition) {
      this._scheduleRestart(delayMs);
    } else if (!this.isEnabled) {
      this.engineState = "STOPPED";
      this._emitStatus("stopped");
    }
  }

  stop() {
    this.isEnabled = false;
    this.isPaused = false;
    this.consecutiveErrors = 0;
    this._clearTrailingTimer();
    this.pendingTrailingHit = null;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    if (this.startStableTimer) {
      clearTimeout(this.startStableTimer);
      this.startStableTimer = null;
    }
    this.engineState = this.isSupported ? "STOPPED" : "UNSUPPORTED";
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

if (!window.mayaWakeWord) {
  window.mayaWakeWord = new MayaWakeWordEngine();
}
