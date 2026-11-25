/**
 * Maya AI 3.0 — Audio Infrastructure & Web Audio Analyser
 * Handles microphone permissions, real-time frequency analysis, Voice Activity Detection (VAD),
 * and clean resource lifecycle management.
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
    this.permissionState = "prompt"; // "prompt" | "granted" | "denied"
    this.listeners = {
      onError: [],
      onDeviceChange: [],
      onLevelChange: []
    };

    // Monitor hardware disconnection
    if (navigator.mediaDevices && navigator.mediaDevices.ondevicechange !== undefined) {
      navigator.mediaDevices.ondevicechange = () => {
        this._emit("onDeviceChange");
      };
    }
  }

  /**
   * Request explicit microphone permission and bind Web Audio Analyser.
   */
  async requestMicrophone() {
    if (this.isMicActive && this.mediaStream) {
      return this.mediaStream;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        }
      });

      this.mediaStream = stream;
      this.permissionState = "granted";
      this.isMicActive = true;

      // Handle stream track termination (e.g., unplugged mic)
      stream.getAudioTracks().forEach(track => {
        track.onended = () => {
          this.releaseMicrophone();
          this._emit("onError", "Microphone disconnected or disabled by operating system.");
        };
      });

      // Initialize Web Audio pipeline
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
      this.permissionState = err.name === "NotAllowedError" || err.name === "PermissionDeniedError" ? "denied" : "prompt";
      this.isMicActive = false;
      this._emit("onError", err.name === "NotAllowedError" ? "Microphone permission was denied." : err.message);
      throw err;
    }
  }

  /**
   * Returns normalized audio energy level between 0.0 and 1.0.
   */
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
    return Math.min(1.0, rms * 4.0); // Boosted for visible orb reactivity
  }

  /**
   * Returns frequency spectrum data for canvas waveform visualization.
   */
  getFrequencyData() {
    if (!this.analyserNode || !this.frequencyArray || !this.isMicActive) {
      return new Uint8Array(0);
    }
    this.analyserNode.getByteFrequencyData(this.frequencyArray);
    return this.frequencyArray;
  }

  /**
   * Completely stops all microphone hardware tracks and cleans up audio context.
   */
  releaseMicrophone() {
    if (this.mediaStream) {
      this.mediaStream.getAudioTracks().forEach(track => {
        try {
          track.stop();
        } catch (e) {
          // ignore
        }
      });
      this.mediaStream = null;
    }

    if (this.sourceNode) {
      try {
        this.sourceNode.disconnect();
      } catch (e) {}
      this.sourceNode = null;
    }

    if (this.analyserNode) {
      try {
        this.analyserNode.disconnect();
      } catch (e) {}
      this.analyserNode = null;
    }

    if (this.audioContext && this.audioContext.state !== "closed") {
      try {
        this.audioContext.suspend();
      } catch (e) {}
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
      this.listeners[event].forEach(cb => cb(data));
    }
  }
}

// Global instance
window.mayaAudio = new MayaAudioEngine();
