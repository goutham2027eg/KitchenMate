/**
 * Maya AI 3.0 — Audio Infrastructure & Web Audio Analyser
 * Handles explicit microphone permission status, real-time RMS & FFT frequency analysis,
 * device change detection, and clean hardware track disposal.
 */

class MayaAudioEngine {
  constructor() {
    this.audioContext = null;
    this.mediaStream = null;
    this.sourceNode = null;
    this.analyserNode = null;
    this.dataArray = null;
    this.frequencyArray = null;
    this.isMicActive = false;
    this.permissionState = "prompt"; // "prompt" | "granted" | "denied" | "unsupported"
    this.lastError = null;
    this.listeners = {
      onError: [],
      onDeviceChange: [],
      onPermissionChange: [],
      onDiagnostic: [],
    };

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      this.permissionState = "unsupported";
    } else {
      this._initPermissionWatcher();
    }

    if (navigator.mediaDevices && navigator.mediaDevices.ondevicechange !== undefined) {
      navigator.mediaDevices.ondevicechange = () => {
        this._emit("onDeviceChange");
      };
    }
  }

  async refreshPermissionState() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      this.permissionState = "unsupported";
      return this.permissionState;
    }
    try {
      if (navigator.permissions && typeof navigator.permissions.query === "function") {
        const status = await navigator.permissions.query({ name: "microphone" });
        this.permissionState = status.state || "prompt";
        if (!status.onchange) {
          status.onchange = () => {
            this.permissionState = status.state || "prompt";
            if (this.permissionState === "denied") {
              this.releaseMicrophone();
              this._emit("onError", "Microphone permission was revoked in browser settings.");
            }
            this._emit("onPermissionChange", this.permissionState);
          };
        }
      }
    } catch {
      // Safari / unsupported Permissions API for microphone
    }
    return this.permissionState;
  }

  async _initPermissionWatcher() {
    const prev = this.permissionState;
    const next = await this.refreshPermissionState();
    if (next !== prev || next !== "prompt") {
      this._emit("onPermissionChange", this.permissionState);
    }
  }

  getStatusSummary() {
    if (this.permissionState === "unsupported") {
      return {
        state: "unsupported",
        label: "Mic Unavailable",
        recovery: "Use HTTPS or localhost in Chrome/Edge, or type your command below.",
      };
    }
    if (this.permissionState === "denied") {
      return {
        state: "denied",
        label: "Mic Blocked",
        recovery: "Click the lock/mic icon in your browser address bar to allow Microphone access.",
      };
    }
    if (this.isMicActive) {
      return {
        state: "active",
        label: "Mic Active",
        recovery: "",
      };
    }
    return {
      state: this.permissionState,
      label: this.permissionState === "granted" ? "Mic Ready" : "Mic Prompt",
      recovery: "",
    };
  }

  async requestMicrophone() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      this.permissionState = "unsupported";
      this._emit("onPermissionChange", "unsupported");
      throw new Error("Microphone API requires HTTPS or localhost.");
    }

    if (this.isMicActive && this.mediaStream) {
      const liveTracks = this.mediaStream.getAudioTracks().filter((t) => t.readyState === "live");
      if (liveTracks.length > 0) {
        if (this.audioContext && this.audioContext.state === "suspended") {
          try { await this.audioContext.resume(); } catch {}
        }
        return this.mediaStream;
      }
      this.releaseMicrophone();
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });

      this.mediaStream = stream;
      this.permissionState = "granted";
      this.lastError = null;
      this.isMicActive = true;
      this._emit("onPermissionChange", "granted");

      stream.getAudioTracks().forEach((track) => {
        track.onended = () => {
          this.releaseMicrophone();
          this._emit("onDiagnostic", { stage: "MIC", message: "Hardware track ended (mic disconnected)" });
          this._emit("onError", "Microphone disconnected or stopped by the operating system.");
        };
      });

      this._emit("onDiagnostic", { stage: "MIC", message: "Microphone stream active" });

      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        if (!this.audioContext || this.audioContext.state === "closed") {
          this.audioContext = new AudioCtx();
        }
        if (this.audioContext.state === "suspended") {
          await this.audioContext.resume();
        }

        this.sourceNode = this.audioContext.createMediaStreamSource(stream);
        this.analyserNode = this.audioContext.createAnalyser();
        this.analyserNode.fftSize = 256;
        this.analyserNode.smoothingTimeConstant = 0.8;

        const bufferLength = this.analyserNode.frequencyBinCount;
        this.dataArray = new Uint8Array(bufferLength);
        this.frequencyArray = new Uint8Array(bufferLength);

        this.sourceNode.connect(this.analyserNode);
      }

      return stream;
    } catch (err) {
      const isDenied =
        err && (err.name === "NotAllowedError" || err.name === "PermissionDeniedError");
      const isNotFound = err && (err.name === "NotFoundError" || err.name === "DevicesNotFoundError");
      this.permissionState = isDenied ? "denied" : "prompt";
      this.isMicActive = false;
      const msg = isDenied
        ? "Microphone permission denied. Allow mic in browser settings or type below."
        : isNotFound
        ? "No microphone device detected."
        : err?.message || "Could not access microphone.";
      this.lastError = msg;
      this._emit("onPermissionChange", this.permissionState);
      this._emit("onError", msg);
      throw err;
    }
  }

  getAudioLevel() {
    if (!this.analyserNode || !this.dataArray || !this.isMicActive) {
      return 0.0;
    }
    this.analyserNode.getByteTimeDomainData(this.dataArray);
    let sum = 0.0;
    for (let i = 0; i < this.dataArray.length; i++) {
      const normalized = (this.dataArray[i] - 128) / 128.0;
      sum += normalized * normalized;
    }
    const rms = Math.sqrt(sum / this.dataArray.length);
    return Math.min(1.0, rms * 4.0);
  }

  getFrequencyData() {
    if (!this.analyserNode || !this.frequencyArray || !this.isMicActive) {
      return new Uint8Array(0);
    }
    this.analyserNode.getByteFrequencyData(this.frequencyArray);
    return this.frequencyArray;
  }

  releaseMicrophone() {
    if (this.mediaStream) {
      this.mediaStream.getAudioTracks().forEach((track) => {
        try {
          track.onended = null;
          track.stop();
        } catch {}
      });
      this.mediaStream = null;
    }

    if (this.sourceNode) {
      try {
        this.sourceNode.disconnect();
      } catch {}
      this.sourceNode = null;
    }

    if (this.analyserNode) {
      try {
        this.analyserNode.disconnect();
      } catch {}
      this.analyserNode = null;
    }

    if (this.audioContext && this.audioContext.state !== "closed") {
      try {
        this.audioContext.suspend();
      } catch {}
    }

    this.isMicActive = false;
  }

  on(event, callback) {
    if (this.listeners[event]) {
      this.listeners[event].push(callback);
    }
  }

  _emit(event, data) {
    if (this.listeners[event]) {
      this.listeners[event].forEach((cb) => cb(data));
    }
  }
}

window.mayaAudio = new MayaAudioEngine();
