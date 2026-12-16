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
    this.pcmCaptureNode = null;
    this.pcmSilentGain = null;
    this.pcmCaptureCallback = null;
    this.playbackCtx = null;
    this.nextPlaybackTime = 0;
    this.activePlaybackSources = new Set();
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

  _downsampleFloat32ToInt16(float32, inRate, outRate = 16000) {
    if (!float32 || float32.length === 0) return new Int16Array(0);
    if (!inRate || inRate <= outRate) {
      const out = new Int16Array(float32.length);
      for (let i = 0; i < float32.length; i++) {
        const s = Math.max(-1, Math.min(1, float32[i]));
        out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
      }
      return out;
    }
    const ratio = inRate / outRate;
    const outLen = Math.max(1, Math.floor(float32.length / ratio));
    const out = new Int16Array(outLen);
    for (let i = 0; i < outLen; i++) {
      const idx = i * ratio;
      const i0 = Math.floor(idx);
      const i1 = Math.min(float32.length - 1, i0 + 1);
      const frac = idx - i0;
      const sample = float32[i0] + (float32[i1] - float32[i0]) * frac;
      const s = Math.max(-1, Math.min(1, sample));
      out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return out;
  }

  _int16ToBase64(int16Arr) {
    const bytes = new Uint8Array(int16Arr.buffer, int16Arr.byteOffset, int16Arr.byteLength);
    let binary = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return typeof btoa === "function" ? btoa(binary) : "";
  }

  _base64ToInt16(b64) {
    if (!b64 || typeof atob !== "function") return new Int16Array(0);
    const binary = atob(b64);
    const len = binary.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new Int16Array(bytes.buffer, 0, Math.floor(bytes.byteLength / 2));
  }

  async startPcmCapture(onPcm16Base64) {
    if (typeof onPcm16Base64 !== "function") return false;
    await this.requestMicrophone();
    if (!this.audioContext || !this.sourceNode) {
      return false;
    }
    this.stopPcmCapture();
    this.pcmCaptureCallback = onPcm16Base64;
    if (typeof this.audioContext.createScriptProcessor === "function") {
      const proc = this.audioContext.createScriptProcessor(2048, 1, 1);
      const silentGain = this.audioContext.createGain();
      silentGain.gain.value = 0;
      const inRate = this.audioContext.sampleRate || 48000;
      proc.onaudioprocess = (ev) => {
        if (!this.isMicActive || !this.pcmCaptureCallback) return;
        const input = ev.inputBuffer.getChannelData(0);
        const pcm16 = this._downsampleFloat32ToInt16(input, inRate, 16000);
        if (pcm16.length > 0) {
          const b64 = this._int16ToBase64(pcm16);
          if (b64) this.pcmCaptureCallback(b64);
        }
      };
      this.sourceNode.connect(proc);
      proc.connect(silentGain);
      silentGain.connect(this.audioContext.destination);
      this.pcmCaptureNode = proc;
      this.pcmSilentGain = silentGain;
    }
    return true;
  }

  stopPcmCapture() {
    this.pcmCaptureCallback = null;
    if (this.pcmCaptureNode) {
      try {
        this.pcmCaptureNode.onaudioprocess = null;
        this.pcmCaptureNode.disconnect();
      } catch {}
      this.pcmCaptureNode = null;
    }
    if (this.pcmSilentGain) {
      try {
        this.pcmSilentGain.disconnect();
      } catch {}
      this.pcmSilentGain = null;
    }
  }

  enqueuePcm24k(base64Pcm, volume = 1.0) {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx || !base64Pcm) return false;
    const pcm16 = this._base64ToInt16(base64Pcm);
    if (!pcm16 || pcm16.length === 0) return false;
    if (!this.playbackCtx || this.playbackCtx.state === "closed") {
      try {
        this.playbackCtx = new AudioCtx({ sampleRate: 24000 });
      } catch {
        this.playbackCtx = new AudioCtx();
      }
      this.nextPlaybackTime = 0;
    }
    if (this.playbackCtx.state === "suspended") {
      try { void this.playbackCtx.resume(); } catch {}
    }
    const ctx = this.playbackCtx;
    const float32 = new Float32Array(pcm16.length);
    for (let i = 0; i < pcm16.length; i++) {
      float32[i] = pcm16[i] / 32768.0;
    }
    const audioBuf = ctx.createBuffer(1, float32.length, 24000);
    audioBuf.getChannelData(0).set(float32);

    const source = ctx.createBufferSource();
    source.buffer = audioBuf;
    const gain = ctx.createGain();
    gain.gain.value = Math.max(0.05, Math.min(1.0, Number(volume) || 1.0));
    source.connect(gain);
    gain.connect(ctx.destination);

    const now = ctx.currentTime;
    const startAt = Math.max(now + 0.015, this.nextPlaybackTime || now + 0.015);
    this.nextPlaybackTime = startAt + audioBuf.duration;

    this.activePlaybackSources.add(source);
    source.onended = () => {
      this.activePlaybackSources.delete(source);
      try { gain.disconnect(); } catch {}
    };
    source.start(startAt);
    return true;
  }

  stopPcmPlayback() {
    this.nextPlaybackTime = 0;
    if (this.activePlaybackSources && this.activePlaybackSources.size > 0) {
      this.activePlaybackSources.forEach((src) => {
        try {
          src.onended = null;
          src.stop();
          src.disconnect();
        } catch {}
      });
      this.activePlaybackSources.clear();
    }
  }

  releaseMicrophone() {
    this.stopPcmCapture();
    this.stopPcmPlayback();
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
