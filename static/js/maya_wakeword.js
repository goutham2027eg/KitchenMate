/**
 * Maya AI 3.0 — Wake-Word Engine ("Hey Maya")
 * Lightweight, continuous, client-side keyword spotter.
 * Supports English and Tamil wake phrases with debouncing and tab suspension awareness.
 */

class MayaWakeWordEngine {
  constructor() {
    this.recognition = null;
    this.isListening = false;
    this.isEnabled = false;
    this.isPaused = false;
    this.lastActivationTime = 0;
    this.cooldownMs = 2500; // Prevent rapid duplicate triggers
    this.wakeKeywords = [
      "hey maya", "maya", "hai maya", "a maya", "ay maya",
      "ஹே மாயா", "மாயா", "ஹை மாயா"
    ];
    this.onActivatedCallbacks = [];
    this.onStatusChangeCallbacks = [];

    // Support check
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    this.isSupported = !!SpeechRec;

    // Listen to tab visibility changes
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        if (this.isListening) {
          this._stopRecognitionInstance();
        }
      } else {
        if (this.isEnabled && !this.isListening) {
          this.start();
        }
      }
    });
  }

  /**
   * Initializes the continuous SpeechRecognition engine specifically for wake-phrase spotting.
   */
  _initRecognition() {
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRec) return null;

    const rec = new SpeechRec();
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 3;
    rec.lang = "en-US"; // Also catches phonetically similar sounds

    rec.onresult = (event) => {
      const now = Date.now();
      if (now - this.lastActivationTime < this.cooldownMs) {
        return;
      }

      for (let i = event.resultIndex; i < event.results.length; i++) {
        const transcript = event.results[i][0].transcript.toLowerCase().trim();
        for (const kw of this.wakeKeywords) {
          if (transcript.includes(kw)) {
            this.lastActivationTime = now;
            this._triggerActivation(transcript);
            return;
          }
        }
      }
    };

    rec.onerror = (event) => {
      // Ignore routine aborts when switching to active user speech
      if (event.error === "aborted" || event.error === "no-speech") {
        return;
      }
      console.warn("[MayaWakeWord] Spotter warning:", event.error);
    };

    rec.onend = () => {
      this.isListening = false;
      // Auto-restart only if wake-word detection is enabled, not paused, and tab is visible
      if (this.isEnabled && !this.isPaused && !document.hidden) {
        setTimeout(() => {
          if (this.isEnabled && !this.isPaused && !this.isListening) {
            try {
              rec.start();
              this.isListening = true;
            } catch (e) {
              // Ignore restart collision
            }
          }
        }, 300);
      }
      this._emitStatus();
    };

    return rec;
  }

  /**
   * Enables continuous wake-word detection.
   */
  async start() {
    if (!this.isSupported) {
      console.info("[MayaWakeWord] Web Speech recognition not supported in this browser.");
      return false;
    }

    this.isEnabled = true;
    if (this.isListening) return true;

    try {
      // Ensure microphone access is granted
      await window.mayaAudio.requestMicrophone();
      if (!this.recognition) {
        this.recognition = this._initRecognition();
      }
      if (this.recognition) {
        this.recognition.start();
        this.isListening = true;
        this._emitStatus();
      }
      return true;
    } catch (err) {
      this.isEnabled = false;
      this.isListening = false;
      this._emitStatus();
      return false;
    }
  }

  /**
   * Pauses wake-word recognition safely without disabling it.
   */
  pause() {
    this.isPaused = true;
    this._stopRecognitionInstance();
  }

  /**
   * Resumes wake-word recognition if enabled.
   */
  resume() {
    this.isPaused = false;
    if (this.isEnabled && !document.hidden && !this.isListening) {
      setTimeout(() => {
        if (this.isEnabled && !this.isPaused && !this.isListening) {
          try {
            if (!this.recognition) this.recognition = this._initRecognition();
            if (this.recognition) {
              this.recognition.start();
              this.isListening = true;
              this._emitStatus();
            }
          } catch (e) {}
        }
      }, 350);
    }
  }

  /**
   * Pauses or disables wake-word spotting.
   */
  stop() {
    this.isEnabled = false;
    this.isPaused = false;
    this._stopRecognitionInstance();
    this._emitStatus();
  }

  _stopRecognitionInstance() {
    if (this.recognition) {
      try {
        this.recognition.abort();
      } catch (e) {}
    }
    this.isListening = false;
  }

  _triggerActivation(transcript) {
    this._emitActivated(transcript);
  }

  onActivated(callback) {
    this.onActivatedCallbacks.push(callback);
  }

  _emitActivated(transcript) {
    this.onActivatedCallbacks.forEach(cb => cb(transcript));
  }

  onStatusChange(callback) {
    this.onStatusChangeCallbacks.push(callback);
  }

  _emitStatus() {
    this.onStatusChangeCallbacks.forEach(cb => cb({
      isEnabled: this.isEnabled,
      isListening: this.isListening,
      isSupported: this.isSupported
    }));
  }
}

// Global instance
window.mayaWakeWord = new MayaWakeWordEngine();
