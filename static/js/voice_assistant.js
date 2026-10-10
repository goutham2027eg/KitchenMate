/**
 * Kitchen Mate v2 — Real-Time Voice Assistant Manager
 * Powered by Google Gemini Live API & Groq Dual-Engine + Web Audio API + Speech Engine
 * Features:
 * 1. Continuous hands-free listening
 * 2. Word-by-word streaming live transcripts
 * 3. Instant barge-in / speech interruption
 * 4. Full kitchen & health context awareness
 * 5. Natural Tanglish (Tamil + English) speech synthesis
 * 6. Live visual 60fps waveform analyzer & glowing avatar aura
 * 7. Session persistence & graceful error handling
 */

class VoiceAssistant {
  constructor() {
    this.ws = null;
    this.audioContextIn = null;
    this.audioContextOut = null;
    this.mediaStream = null;
    this.sourceNode = null;
    this.processorNode = null;
    this.analyserNodeIn = null;
    this.analyserNodeOut = null;
    this.speechRecognizer = null;
    this.synthesis = window.speechSynthesis;

    this.state = 'idle'; // 'idle' | 'listening' | 'thinking' | 'speaking' | 'interrupted' | 'paused'
    this.isMuted = false;
    this.isPaused = false;
    this.isPlayingAudio = false;

    this.audioQueue = [];
    this.activeSourceNodes = [];
    this.nextPlayTime = 0;

    this.sessionStartTime = null;
    this.timerInterval = null;
    this.turnsCount = 0;
    this.transcripts = [];

    this.lastSpokenUtterance = '';
    this.silenceTimeout = null;

    this.companionName = window.currentUser?.buddy_name || 'Maya';
    this.companionGender = window.currentUser?.buddy_gender || 'girl';
    this.sessionId = window.currentUser?.session_id || 'km_default_session';

    this.animationFrameId = null;

    // DOM Elements
    this.elements = {};
  }

  init() {
    this.cacheElements();
    this.bindEvents();
  }

  cacheElements() {
    this.elements = {
      container: document.getElementById('voiceAssistantContainer'),
      avatarWrapper: document.getElementById('voiceAvatarWrapper'),
      avatarImg: document.getElementById('voiceAvatarImg'),
      statusLabel: document.getElementById('voiceStatusLabel'),
      waveformCanvas: document.getElementById('voiceWaveformCanvas'),
      inputTranscript: document.getElementById('voiceInputTranscript'),
      outputTranscript: document.getElementById('voiceOutputTranscript'),
      sessionTimer: document.getElementById('voiceSessionTimer'),
      startBtn: document.getElementById('startVoiceModeBtn'),
      muteBtn: document.getElementById('voiceMuteBtn'),
      stopSpeakingBtn: document.getElementById('voiceStopSpeakingBtn'),
      pauseBtn: document.getElementById('voicePauseBtn'),
      endBtn: document.getElementById('voiceEndBtn'),
      errorBanner: document.getElementById('voiceErrorBanner'),
      errorMessage: document.getElementById('voiceErrorMessage'),
      voiceTabBtn: document.getElementById('tabVoiceBtn'),
      textTabBtn: document.getElementById('tabTextBtn'),
      voiceTabContent: document.getElementById('voiceModeSection'),
      textTabContent: document.getElementById('textModeSection')
    };
  }

  bindEvents() {
    if (this.elements.startBtn) {
      this.elements.startBtn.addEventListener('click', (e) => {
        e.preventDefault();
        this.startSession();
      });
    }
    if (this.elements.muteBtn) {
      this.elements.muteBtn.addEventListener('click', (e) => {
        e.preventDefault();
        this.toggleMute();
      });
    }
    if (this.elements.stopSpeakingBtn) {
      this.elements.stopSpeakingBtn.addEventListener('click', (e) => {
        e.preventDefault();
        this.stopSpeaking();
        this.setState('listening');
        this.updateStatus(`Listening... Speak with ${this.companionName}`);
      });
    }
    if (this.elements.pauseBtn) {
      this.elements.pauseBtn.addEventListener('click', (e) => {
        e.preventDefault();
        this.togglePause();
      });
    }
    if (this.elements.endBtn) {
      this.elements.endBtn.addEventListener('click', (e) => {
        e.preventDefault();
        this.endSession();
      });
    }

    // Tab switcher events
    if (this.elements.voiceTabBtn && this.elements.textTabBtn) {
      this.elements.voiceTabBtn.addEventListener('click', () => this.switchTab('voice'));
      this.elements.textTabBtn.addEventListener('click', () => this.switchTab('text'));
    }
  }

  switchTab(tabName) {
    if (!this.elements.voiceTabBtn || !this.elements.textTabBtn) return;
    
    if (tabName === 'voice') {
      this.elements.voiceTabBtn.classList.add('active');
      this.elements.textTabBtn.classList.remove('active');
      this.elements.voiceTabContent?.classList.remove('hidden');
      this.elements.textTabContent?.classList.add('hidden');
    } else {
      this.elements.textTabBtn.classList.add('active');
      this.elements.voiceTabBtn.classList.remove('active');
      this.elements.textTabContent?.classList.remove('hidden');
      this.elements.voiceTabContent?.classList.add('hidden');
      
      // Stop speech playback if user leaves tab
      this.stopSpeaking();
    }
  }

  async startSession() {
    this.hideError();
    this.setState('thinking');
    this.updateStatus(`Connecting to ${this.companionName}...`);

    // 1. Request Microphone Access
    try {
      this.mediaStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          sampleRate: 16000,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        }
      });
    } catch (micErr) {
      console.warn('[VoiceAssistant] Mic permission notice:', micErr);
      this.showError('Microphone access was denied. Please allow microphone permissions in your browser address bar to speak.');
      this.setState('idle');
      return;
    }

    // 2. Fetch session parameters from backend
    let sessionData = null;
    try {
      const res = await fetch('/api/voice/session', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRFToken': window.csrfToken || ''
        },
        body: JSON.stringify({ 
          session_id: this.sessionId,
          csrf_token: window.csrfToken || ''
        })
      });
      if (res.ok) {
        sessionData = await res.json();
        this.companionName = sessionData.companion_name || this.companionName;
        this.companionGender = sessionData.companion_gender || this.companionGender;
      }
    } catch (fetchErr) {
      console.warn('[VoiceAssistant] Session config fetch warning:', fetchErr);
    }

    // 3. Initialize Web Audio Contexts & Analyser Graph
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.audioContextIn = new AudioCtx();
      this.audioContextOut = new AudioCtx();

      this.sourceNode = this.audioContextIn.createMediaStreamSource(this.mediaStream);
      this.analyserNodeIn = this.audioContextIn.createAnalyser();
      this.analyserNodeIn.fftSize = 128;
      this.sourceNode.connect(this.analyserNodeIn);

      this.analyserNodeOut = this.audioContextOut.createAnalyser();
      this.analyserNodeOut.fftSize = 128;
      this.analyserNodeOut.connect(this.audioContextOut.destination);

      this.setupAudioProcessing();
    } catch (audioErr) {
      console.warn('[VoiceAssistant] Web Audio setup notice:', audioErr);
    }

    // 4. Try connecting WebSocket bridge if available
    try {
      if (sessionData && sessionData.ws_url) {
        this.connectWebSocket(sessionData.ws_url);
      }
    } catch (wsErr) {
      console.warn('[VoiceAssistant] WS setup notice:', wsErr);
    }

    // 5. Setup Live Speech Recognition Engine (Tamil + English)
    this.setupWebSpeechRecognizer();

    // 6. Start Visual Waveform rendering & Session Timer
    this.startWaveformVisualizer();
    this.startSessionTimer();

    // 7. Update UI to Active Mode
    this.elements.startBtn?.classList.add('hidden');
    document.getElementById('voiceActiveControls')?.classList.remove('hidden');

    this.setState('listening');
    this.updateStatus(`Listening... Speak with ${this.companionName} in Tanglish or English`);
    this.showToast(`Real-Time Voice Assistant active with ${this.companionName}!`, 'success');

    // Initial greeting if first time
    if (this.transcripts.length === 0) {
      setTimeout(() => {
        const welcomeText = `Vanakkam! I'm ${this.companionName}, your kitchen buddy. What are we cooking today?`;
        this.speakReply(welcomeText);
      }, 400);
    }
  }

  setupAudioProcessing() {
    if (!this.audioContextIn || !this.sourceNode) return;
    try {
      const bufferSize = 2048;
      this.processorNode = this.audioContextIn.createScriptProcessor(bufferSize, 1, 1);

      this.processorNode.onaudioprocess = (e) => {
        if (this.isMuted || this.isPaused || this.state === 'idle') return;

        const inputData = e.inputBuffer.getChannelData(0);

        // Send 16-bit PCM chunk over websocket if active
        if (this.ws && this.ws.readyState === WebSocket.OPEN) {
          const pcm16 = new Int16Array(inputData.length);
          for (let i = 0; i < inputData.length; i++) {
            const s = Math.max(-1, Math.min(1, inputData[i]));
            pcm16[i] = s < 0 ? s * 0x8000 : s * 0x7FFF;
          }
          const base64Audio = this.arrayBufferToBase64(pcm16.buffer);
          this.ws.send(JSON.stringify({
            type: 'audio_chunk',
            data: base64Audio
          }));
        }
      };

      this.sourceNode.connect(this.processorNode);
      this.processorNode.connect(this.audioContextIn.destination);
    } catch (e) {}
  }

  connectWebSocket(wsPath) {
    try {
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${protocol}//${window.location.host}${wsPath}?session_id=${encodeURIComponent(this.sessionId)}`;
      this.ws = new WebSocket(wsUrl);

      this.ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data);
          if (msg.type === 'audio' && msg.data) {
            this.playAudioChunk(msg.data);
          } else if (msg.type === 'transcript') {
            if (msg.role === 'assistant') {
              this.appendAssistantTranscript(msg.text);
            }
          } else if (msg.type === 'interrupted') {
            this.handleInterruption();
          }
        } catch (e) {}
      };

      this.ws.onerror = () => {};
      this.ws.onclose = () => {};
    } catch (e) {}
  }

  setupWebSpeechRecognizer() {
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) return;

    try {
      if (this.speechRecognizer) {
        try { this.speechRecognizer.stop(); } catch (e) {}
      }

      this.speechRecognizer = new SpeechRecognition();
      this.speechRecognizer.continuous = true;
      this.speechRecognizer.interimResults = true;
      this.speechRecognizer.lang = 'en-IN';

      this.speechRecognizer.onresult = (event) => {
        if (this.isMuted || this.isPaused || this.state === 'idle') return;

        let interim = '';
        let final = '';

        for (let i = event.resultIndex; i < event.results.length; ++i) {
          if (event.results[i].isFinal) {
            final += event.results[i][0].transcript;
          } else {
            interim += event.results[i][0].transcript;
          }
        }

        const spoken = (final || interim).trim();
        if (spoken) {
          this.lastSpokenUtterance = spoken;
          this.appendUserTranscript(spoken);

          // If AI was speaking and user speaks substantial new words (> 4 chars), trigger barge-in
          if (this.isPlayingAudio && spoken.length > 3) {
            this.handleInterruption();
          }

          // Clear any pending timeout
          clearTimeout(this.silenceTimeout);

          // Comfortable conversational pause: 1800ms for natural Tanglish speech
          this.silenceTimeout = setTimeout(() => {
            if (this.lastSpokenUtterance.trim().length > 1 && !this.isPlayingAudio && this.state !== 'thinking') {
              const textToSend = this.lastSpokenUtterance.trim();
              this.lastSpokenUtterance = '';
              this.sendVoiceQuery(textToSend);
            }
          }, 1800);
        }
      };

      this.speechRecognizer.onerror = (event) => {
        if (event.error !== 'no-speech') {
          console.log('[VoiceAssistant] Speech recognizer notice:', event.error);
        }
      };

      this.speechRecognizer.onend = () => {
        // Automatically restart speech recognition while in active session
        if (this.state !== 'idle' && !this.isPaused) {
          setTimeout(() => {
            try { this.speechRecognizer.start(); } catch (e) {}
          }, 200);
        }
      };

      this.speechRecognizer.start();
    } catch (e) {
      console.warn('[VoiceAssistant] Speech recognizer exception:', e);
    }
  }

  async sendVoiceQuery(queryText) {
    if (!queryText || this.state === 'idle') return;

    this.setState('thinking');
    this.updateStatus(`${this.companionName} is thinking...`);
    if (this.elements.outputTranscript) {
      this.elements.outputTranscript.textContent = '';
    }

    try {
      const res = await fetch('/api/voice/interact', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRFToken': window.csrfToken || ''
        },
        body: JSON.stringify({
          session_id: this.sessionId,
          message: queryText,
          csrf_token: window.csrfToken || ''
        })
      });

      if (res.ok) {
        const data = await res.json();
        const replyText = data.reply || "Sure pa, I'm here!";
        this.turnsCount++;

        if (data.tools_called && data.tools_called.length > 0) {
          this.updateStatus(`Checked ${data.tools_called.join(', ')}...`);
        }

        // Speak aloud with speech synthesis
        this.speakReply(replyText);
      } else {
        this.setState('listening');
        this.updateStatus(`Listening... Speak with ${this.companionName}`);
      }
    } catch (e) {
      console.warn('[VoiceAssistant] Interact error:', e);
      this.setState('listening');
      this.updateStatus(`Listening... Speak with ${this.companionName}`);
    }
  }

  async speakReply(text) {
    if (!text || this.state === 'idle') return;

    this.stopSpeaking();
    this.setState('speaking');
    this.updateStatus(`${this.companionName} is speaking...`);

    // Word-by-word streaming transcript animation
    if (this.elements.outputTranscript) {
      this.elements.outputTranscript.textContent = '';
      const words = text.split(' ');
      let currentIdx = 0;
      const streamInterval = setInterval(() => {
        if (currentIdx < words.length && this.isPlayingAudio) {
          this.elements.outputTranscript.textContent += (currentIdx > 0 ? ' ' : '') + words[currentIdx];
          this.elements.outputTranscript.scrollTop = this.elements.outputTranscript.scrollHeight;
          currentIdx++;
        } else {
          if (!this.isPlayingAudio) {
            this.elements.outputTranscript.textContent = text;
          }
          clearInterval(streamInterval);
        }
      }, 100);
    }

    // 1. Try 3-Tier TTS Service (Cartesia / Google Cloud / Cache)
    try {
      this.isPlayingAudio = true;
      const res = await fetch('/api/voice/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: text,
          session_id: this.sessionId
        })
      });

      if (res.ok && this.isPlayingAudio) {
        const blob = await res.blob();
        if (blob.size > 200) {
          const audioUrl = URL.createObjectURL(blob);
          this.activeAudio = new Audio(audioUrl);
          
          this.activeAudio.onended = () => {
            this.isPlayingAudio = false;
            this.activeAudio = null;
            if (this.state === 'speaking') {
              this.setState('listening');
              this.updateStatus(`Listening... Speak with ${this.companionName}`);
            }
          };

          this.activeAudio.onerror = () => {
            this.activeAudio = null;
            this.fallbackSpeak(text);
          };

          await this.activeAudio.play();
          return;
        }
      }
    } catch(err) {
      console.log('[VoiceAssistant] External TTS notice, using fallback:', err);
    }

    // 2. Fallback to Web Speech API SpeechSynthesis
    this.fallbackSpeak(text);
  }

  fallbackSpeak(text) {
    if (this.synthesis) {
      try {
        this.synthesis.cancel();
        this.synthesis.resume();
      } catch (e) {}

      this.currentUtterance = new SpeechSynthesisUtterance(text);
      this.currentUtterance.lang = 'en-IN';
      this.currentUtterance.rate = 1.0;
      this.currentUtterance.pitch = this.companionGender === 'girl' ? 1.15 : 0.95;

      const voices = this.synthesis.getVoices();
      if (voices && voices.length > 0) {
        const isGirl = this.companionGender === 'girl';
        let matchedVoice = voices.find(v => {
          const name = v.name.toLowerCase();
          const lang = v.lang.toLowerCase();
          if (lang.includes('en-in') || lang.includes('ta')) {
            return isGirl ? (name.includes('female') || name.includes('zira') || name.includes('veena') || name.includes('heera') || name.includes('google'))
                          : (name.includes('male') || name.includes('ravi') || name.includes('prabhat') || name.includes('david'));
          }
          return false;
        });

        if (matchedVoice) {
          this.currentUtterance.voice = matchedVoice;
        }
      }

      this.isPlayingAudio = true;

      this.currentUtterance.onend = () => {
        this.isPlayingAudio = false;
        if (this.state === 'speaking') {
          this.setState('listening');
          this.updateStatus(`Listening... Speak with ${this.companionName}`);
        }
      };

      this.currentUtterance.onerror = (err) => {
        this.isPlayingAudio = false;
        if (this.state === 'speaking') {
          this.setState('listening');
          this.updateStatus(`Listening... Speak with ${this.companionName}`);
        }
      };

      this.synthesis.speak(this.currentUtterance);
    } else {
      this.isPlayingAudio = false;
      this.setState('listening');
      this.updateStatus(`Listening... Speak with ${this.companionName}`);
    }
  }

  stopSpeaking() {
    if (this.activeAudio) {
      try {
        this.activeAudio.pause();
        this.activeAudio = null;
      } catch (e) {}
    }
    if (this.synthesis) {
      try {
        this.synthesis.cancel();
      } catch (e) {}
    }
    this.currentUtterance = null;
    for (const node of this.activeSourceNodes) {
      try {
        node.stop();
        node.disconnect();
      } catch (e) {}
    }
    this.activeSourceNodes = [];
    this.isPlayingAudio = false;
  }

  playAudioChunk(base64Data) {
    if (this.isPaused) return;

    try {
      const pcm16Buffer = this.base64ToArrayBuffer(base64Data);
      const int16Array = new Int16Array(pcm16Buffer);
      const float32Array = new Float32Array(int16Array.length);

      for (let i = 0; i < int16Array.length; i++) {
        float32Array[i] = int16Array[i] / 32768.0;
      }

      if (!this.audioContextOut) return;

      const audioBuffer = this.audioContextOut.createBuffer(1, float32Array.length, 24000);
      audioBuffer.getChannelData(0).set(float32Array);

      const sourceNode = this.audioContextOut.createBufferSource();
      sourceNode.buffer = audioBuffer;
      sourceNode.connect(this.analyserNodeOut);

      const currentTime = this.audioContextOut.currentTime;
      if (this.nextPlayTime < currentTime) {
        this.nextPlayTime = currentTime;
      }

      sourceNode.start(this.nextPlayTime);
      this.nextPlayTime += audioBuffer.duration;

      this.activeSourceNodes.push(sourceNode);
      this.isPlayingAudio = true;
      this.setState('speaking');
      this.updateStatus(`${this.companionName} is speaking...`);

      sourceNode.onended = () => {
        const index = this.activeSourceNodes.indexOf(sourceNode);
        if (index > -1) {
          this.activeSourceNodes.splice(index, 1);
        }
        if (this.activeSourceNodes.length === 0) {
          this.isPlayingAudio = false;
          if (this.state === 'speaking') {
            this.setState('listening');
            this.updateStatus(`Listening... Speak with ${this.companionName}`);
          }
        }
      };
    } catch (e) {}
  }

  startWaveformVisualizer() {
    const canvas = this.elements.waveformCanvas;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const bufferLength = 64;
    const dataArray = new Uint8Array(bufferLength);

    const render = () => {
      this.animationFrameId = requestAnimationFrame(render);
      const width = canvas.width;
      const height = canvas.height;
      ctx.clearRect(0, 0, width, height);

      const currentAnalyser = this.isPlayingAudio ? this.analyserNodeOut : this.analyserNodeIn;
      if (currentAnalyser && !this.isPaused && this.state !== 'idle') {
        currentAnalyser.getByteFrequencyData(dataArray);
      } else {
        dataArray.fill(0);
      }

      const barWidth = (width / bufferLength) * 1.6;
      let x = 0;

      for (let i = 0; i < bufferLength; i++) {
        let barHeight = (dataArray[i] / 255) * height * 0.85;
        if (barHeight < 3) barHeight = 3;

        let barColor = '#3b82f6'; // blue for listening
        if (this.state === 'speaking') {
          barColor = '#10b981'; // green
        } else if (this.state === 'thinking') {
          barColor = '#f59e0b'; // amber
        } else if (this.state === 'interrupted') {
          barColor = '#ef4444'; // red
        }

        ctx.fillStyle = barColor;
        ctx.beginPath();
        ctx.roundRect(x, (height - barHeight) / 2, barWidth - 2, barHeight, 4);
        ctx.fill();

        x += barWidth;
        if (x > width) break;
      }
    };

    render();
  }

  startSessionTimer() {
    this.sessionStartTime = Date.now();
    clearInterval(this.timerInterval);

    this.timerInterval = setInterval(() => {
      const elapsedSec = Math.floor((Date.now() - this.sessionStartTime) / 1000);
      const mins = String(Math.floor(elapsedSec / 60)).padStart(2, '0');
      const secs = String(elapsedSec % 60).padStart(2, '0');
      if (this.elements.sessionTimer) {
        this.elements.sessionTimer.textContent = `${mins}:${secs}`;
      }

      if (elapsedSec >= 600) {
        this.showToast('Voice session reached 10-minute duration limit. Summary saved!', 'info');
        this.endSession();
      }
    }, 1000);
  }

  toggleMute() {
    this.isMuted = !this.isMuted;
    if (this.elements.muteBtn) {
      if (this.isMuted) {
        this.elements.muteBtn.innerHTML = '<span>🔊</span><span>Unmute Mic</span>';
        this.elements.muteBtn.classList.add('bg-rose-500', 'text-white');
        this.updateStatus('Microphone muted');
      } else {
        this.elements.muteBtn.innerHTML = '<span>🔇</span><span>Mute Mic</span>';
        this.elements.muteBtn.classList.remove('bg-rose-500', 'text-white');
        this.updateStatus(`Listening... Speak with ${this.companionName}`);
      }
    }
  }

  togglePause() {
    this.isPaused = !this.isPaused;
    if (this.elements.pauseBtn) {
      if (this.isPaused) {
        this.stopSpeaking();
        this.elements.pauseBtn.innerHTML = '<span>▶️</span><span>Resume</span>';
        this.setState('paused');
        this.updateStatus('Session paused');
      } else {
        this.elements.pauseBtn.innerHTML = '<span>⏸️</span><span>Pause</span>';
        this.setState('listening');
        this.updateStatus(`Listening... Speak with ${this.companionName}`);
      }
    }
  }

  setState(newState) {
    this.state = newState;
    const wrapper = this.elements.avatarWrapper;
    if (wrapper) {
      wrapper.classList.remove('state-idle', 'state-listening', 'state-thinking', 'state-processing', 'state-speaking', 'state-interrupted', 'state-paused', 'state-error');
      wrapper.classList.add(`state-${newState}`);
    }

    // Synchronize with global 3D companion & orb
    if (window.jarvisCompanion3D) {
      window.jarvisCompanion3D.setState(newState);
    }
    if (window.jarvis?.controller && window.jarvis.controller.state !== newState) {
      window.jarvis.controller.setState(newState);
    }
    if (window.kitchen3D && typeof window.kitchen3D.setCompanionState === 'function') {
      window.kitchen3D.setCompanionState(newState);
    }

    window.dispatchEvent(new CustomEvent('jarvis-state-change', { detail: { state: newState } }));
  }

  updateStatus(text) {
    if (this.elements.statusLabel) {
      this.elements.statusLabel.textContent = text;
    }
  }

  appendUserTranscript(text) {
    if (!this.elements.inputTranscript) return;
    this.elements.inputTranscript.textContent = `"${text}"`;
  }

  appendAssistantTranscript(token) {
    if (!this.elements.outputTranscript) return;
    this.elements.outputTranscript.textContent += token;
    this.elements.outputTranscript.scrollTop = this.elements.outputTranscript.scrollHeight;
  }

  showError(msg) {
    if (this.elements.errorBanner && this.elements.errorMessage) {
      this.elements.errorMessage.textContent = msg;
      this.elements.errorBanner.classList.remove('hidden');
    }
  }

  hideError() {
    this.elements.errorBanner?.classList.add('hidden');
  }

  showToast(msg, type = 'info') {
    if (window.showToast) {
      window.showToast(msg, type);
    }
  }

  async endSession() {
    this.stopSpeaking();
    clearInterval(this.timerInterval);
    if (this.animationFrameId) cancelAnimationFrame(this.animationFrameId);

    if (this.speechRecognizer) {
      try { this.speechRecognizer.stop(); } catch (e) {}
    }

    if (this.mediaStream) {
      this.mediaStream.getTracks().forEach(t => t.stop());
    }

    if (this.audioContextIn) {
      try { this.audioContextIn.close(); } catch (e) {}
    }
    if (this.audioContextOut) {
      try { this.audioContextOut.close(); } catch (e) {}
    }

    // Save session transcript to DB
    const duration = this.sessionStartTime ? (Date.now() - this.sessionStartTime) / 1000 : 0;
    try {
      await fetch('/api/voice/session/save', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRFToken': window.csrfToken || ''
        },
        body: JSON.stringify({
          session_id: this.sessionId,
          companion: this.companionName,
          duration_seconds: duration,
          total_turns: this.turnsCount,
          csrf_token: window.csrfToken || ''
        })
      });
    } catch (e) {}

    if (this.ws) {
      try {
        this.ws.send(JSON.stringify({ type: 'end_session' }));
        this.ws.close();
      } catch (e) {}
    }

    this.setState('idle');
    this.updateStatus('Voice session ended. Tap "Start Real-Time Voice" to begin anytime.');
    this.elements.startBtn?.classList.remove('hidden');
    document.getElementById('voiceActiveControls')?.classList.add('hidden');
    if (this.elements.sessionTimer) {
      this.elements.sessionTimer.textContent = '00:00';
    }
  }

  arrayBufferToBase64(buffer) {
    let binary = '';
    const bytes = new Uint8Array(buffer);
    const len = bytes.byteLength;
    for (let i = 0; i < len; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    return window.btoa(binary);
  }

  base64ToArrayBuffer(base64) {
    const binaryString = window.atob(base64);
    const len = binaryString.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      bytes[i] = binaryString.charCodeAt(i);
    }
    return bytes.buffer;
  }
}

// Global initialization
window.addEventListener('DOMContentLoaded', () => {
  window.realtimeVoiceAssistant = new VoiceAssistant();
  window.realtimeVoiceAssistant.init();
});
