/**
 * Kitchen Mate v2 - Universal Voice Assistant Engine
 * Hybrid Dual-Engine: High-Accuracy Groq Whisper Server STT + Web Speech Recognition Fallback + SpeechSynthesis Voice
 */

class VoiceManager {
  constructor() {
    this.recognition = null;
    this.mediaRecorder = null;
    this.audioChunks = [];
    this.audioStream = null;
    this.synthesis = window.speechSynthesis;
    this.isListening = false;
    this.isSpeaking = false;
    this.silenceTimer = null;
    this.hasFinalTranscript = false;
    this.lastSpokenText = '';

    this.buddyGender = 'girl';
    this.buddyName = 'Maya';
    this.language = 'en';
    this.voicePreference = 'auto';

    this.micBtn = null;
    this.micStateLabel = null;
    this.waveformContainer = null;
    this.liveTranscriptEl = null;
    this.charAvatarEl = null;
    this.isToggling = false;

    this.init();
  }

  init() {
    this.micBtn = document.getElementById('mainMicBtn');
    this.micStateLabel = document.getElementById('micStateLabel');
    this.waveformContainer = document.getElementById('micWaveform');
    this.liveTranscriptEl = document.getElementById('liveTranscript');
    this.charAvatarEl = document.getElementById('assistantCharacterAvatar');

    // Load initial user voice settings from window.currentUser
    if (window.currentUser) {
      this.buddyGender = window.currentUser.buddy_gender || 'girl';
      this.buddyName = window.currentUser.buddy_name || 'Maya';
      this.language = window.currentUser.language || 'en';
      this.voicePreference = window.currentUser.voice_preference || 'auto';
    }

    // Bind Mic button (Guarded to prevent duplicate event listener bindings)
    if (this.micBtn && !this.micBtn._hasVoiceBound) {
      this.micBtn._hasVoiceBound = true;

      const triggerAction = (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.toggleListening();
      };

      this.micBtn.addEventListener('click', triggerAction);
      this.micBtn.addEventListener('touchend', triggerAction, { passive: false });
    }

    // Bind inline assistant mic icon
    const inlineMic = document.getElementById('inlineMicBtn');
    if (inlineMic && !inlineMic._hasVoiceBound) {
      inlineMic._hasVoiceBound = true;
      inlineMic.addEventListener('click', (e) => {
        e.preventDefault();
        this.toggleListening();
      });
    }

    // Listen for settings update event
    window.addEventListener('kitchen:settings_updated', (e) => {
      const user = e.detail;
      if (user) {
        this.buddyGender = user.buddy_gender || this.buddyGender;
        this.buddyName = user.buddy_name || this.buddyName;
        this.language = user.language || this.language;
      }
    });

    // Populate voices when synthesis is ready
    if (this.synthesis) {
      if (speechSynthesis.onvoiceschanged !== undefined) {
        speechSynthesis.onvoiceschanged = () => this.getBestVoice();
      }
    }
  }

  toggleListening() {
    // 250ms debounce protection against rapid multi-clicking
    if (this.isToggling) return;
    this.isToggling = true;
    setTimeout(() => { this.isToggling = false; }, 250);

    // If AI is currently speaking, stop voice immediately
    if (this.isSpeaking) {
      this.stopSpeaking();
      return;
    }

    if (this.isListening) {
      this.stopListening();
    } else {
      this.startListening();
    }
  }

  createRecognizer() {
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) return null;

    try {
      const recognizer = new SpeechRecognition();
      recognizer.continuous = false;
      recognizer.interimResults = true;
      recognizer.maxAlternatives = 1;

      if (this.language === 'ta') {
        recognizer.lang = 'ta-IN';
      } else if (this.language === 'hi') {
        recognizer.lang = 'hi-IN';
      } else {
        recognizer.lang = 'en-IN';
      }

      recognizer.onstart = () => {
        if (this.liveTranscriptEl) {
          this.liveTranscriptEl.textContent = '🎙️ Listening... Speak now';
          this.liveTranscriptEl.classList.remove('hidden');
        }
      };

      recognizer.onresult = (event) => {
        let interimTranscript = '';
        let finalTranscript = '';

        for (let i = event.resultIndex; i < event.results.length; ++i) {
          const item = event.results[i];
          if (item.isFinal) {
            finalTranscript += item[0].transcript;
          } else {
            interimTranscript += item[0].transcript;
          }
        }

        const spokenText = (finalTranscript || interimTranscript).trim();
        if (spokenText) {
          this.lastSpokenText = spokenText;
          if (this.liveTranscriptEl) {
            this.liveTranscriptEl.textContent = `"${spokenText}"`;
          }
          const chatInput = document.getElementById('chatTextInput');
          if (chatInput) {
            chatInput.value = spokenText;
          }
        }

        if (finalTranscript.trim().length > 0) {
          this.hasFinalTranscript = true;
          clearTimeout(this.silenceTimer);
          this.silenceTimer = setTimeout(() => {
            this.stopListening();
          }, 800);
        }
      };

      recognizer.onerror = (event) => {
        console.warn('[VoiceManager] Web Speech error (falling back to Whisper):', event.error);
      };

      recognizer.onend = () => {
        // Recognition ended
      };

      return recognizer;
    } catch (e) {
      console.warn('[VoiceManager] Could not initialize Web Speech recognizer:', e);
      return null;
    }
  }

  async startListening() {
    this.stopSpeaking();
    this.hasFinalTranscript = false;
    this.lastSpokenText = '';
    this.audioChunks = [];

    // Tactile haptic & audio feedback
    if (navigator.vibrate) {
      try { navigator.vibrate(50); } catch(e) {}
    }
    this.playAudioCue(660);

    // Set visual state to listening
    this.isListening = true;
    this.setVisualState('listening');

    if (this.liveTranscriptEl) {
      this.liveTranscriptEl.textContent = '🎙️ Listening... Speak now';
      this.liveTranscriptEl.classList.remove('hidden');
    }

    // 1. Hardware Microphone Stream Capture (MediaRecorder)
    if (navigator.mediaDevices?.getUserMedia) {
      try {
        this.audioStream = await navigator.mediaDevices.getUserMedia({ audio: true });
        const mimeType = MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm' : (MediaRecorder.isTypeSupported('audio/mp4') ? 'audio/mp4' : '');
        this.mediaRecorder = mimeType ? new MediaRecorder(this.audioStream, { mimeType }) : new MediaRecorder(this.audioStream);
        
        this.mediaRecorder.ondataavailable = (e) => {
          if (e.data && e.data.size > 0) {
            this.audioChunks.push(e.data);
          }
        };

        this.mediaRecorder.start(200); // chunk every 200ms
      } catch (err) {
        console.warn('[VoiceManager] getUserMedia mic access error:', err);
        window.showToast?.('Please allow microphone access in your browser to speak.', 'warning');
        this.stopListening();
        return;
      }
    }

    // 2. Parallel Web Speech API for instant interim text
    try {
      this.recognition = this.createRecognizer();
      if (this.recognition) {
        this.recognition.start();
      }
    } catch (e) {
      console.warn('[VoiceManager] Recognizer start exception:', e);
    }

    // Auto safety silence cutoff after 8 seconds of continuous recording if user doesn't stop
    clearTimeout(this.silenceTimer);
    this.silenceTimer = setTimeout(() => {
      if (this.isListening) {
        this.stopListening();
      }
    }, 8000);
  }

  async stopListening() {
    if (!this.isListening) return;
    this.isListening = false;
    clearTimeout(this.silenceTimer);

    this.setVisualState('thinking');

    // 1. Stop Web Speech recognition
    if (this.recognition) {
      try { this.recognition.stop(); } catch(e) {}
      this.recognition = null;
    }

    // 2. Stop MediaRecorder & collect audio
    let audioBlob = null;
    if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
      try {
        audioBlob = await new Promise((resolve) => {
          this.mediaRecorder.onstop = () => {
            const blobType = this.mediaRecorder.mimeType || 'audio/webm';
            const blob = new Blob(this.audioChunks, { type: blobType });
            resolve(blob);
          };
          this.mediaRecorder.stop();
        });
      } catch(e) {
        console.warn('[VoiceManager] MediaRecorder stop error:', e);
      }
    }

    // Stop physical stream tracks
    if (this.audioStream) {
      this.audioStream.getTracks().forEach(t => t.stop());
      this.audioStream = null;
    }

    // 3. Resolve user spoken text
    let finalText = this.lastSpokenText.trim();

    // If Web Speech didn't capture clean text, use high-speed Groq Whisper server transcription
    if (!finalText && audioBlob && audioBlob.size > 1000) {
      if (this.liveTranscriptEl) {
        this.liveTranscriptEl.textContent = '✨ Processing voice with AI Whisper...';
      }

      try {
        const formData = new FormData();
        formData.append('audio', audioBlob, 'speech.webm');
        const csrfToken = window.csrfToken || document.querySelector('meta[name="csrf-token"]')?.getAttribute('content') || '';
        
        const res = await fetch('/api/voice/transcribe', {
          method: 'POST',
          headers: { 'X-CSRFToken': csrfToken },
          body: formData
        });

        if (res.ok) {
          const data = await res.json();
          if (data.text && data.text.trim()) {
            finalText = data.text.trim();
          }
        }
      } catch (err) {
        console.error('[VoiceManager] Whisper server transcription failed:', err);
      }
    }

    // 4. Send recognized message to AI Companion
    if (finalText) {
      if (this.liveTranscriptEl) {
        this.liveTranscriptEl.textContent = `"${finalText}"`;
      }
      const chatInput = document.getElementById('chatTextInput');
      if (chatInput) {
        chatInput.value = finalText;
      }
      if (window.chatManager) {
        window.chatManager.sendMessage(finalText);
      }
    } else {
      this.setVisualState('idle');
      if (this.liveTranscriptEl) {
        this.liveTranscriptEl.textContent = 'No speech detected. Tap mic to try again!';
        setTimeout(() => {
          if (!this.isListening && this.liveTranscriptEl) {
            this.liveTranscriptEl.classList.add('hidden');
          }
        }, 2500);
      }
    }
  }

  playAudioCue(freq = 660) {
    try {
      const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, audioCtx.currentTime);
      gain.gain.setValueAtTime(0.15, audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.01, audioCtx.currentTime + 0.12);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start();
      osc.stop(audioCtx.currentTime + 0.12);
    } catch(e) {}
  }

  setVisualState(state) {
    if (!this.micBtn) return;

    // Reset base classes
    this.micBtn.classList.remove('state-idle', 'state-listening', 'state-thinking', 'state-speaking');
    this.micBtn.classList.add(`state-${state}`);

    if (this.charAvatarEl) {
      this.charAvatarEl.classList.remove('character-idle', 'character-listening', 'character-thinking', 'character-speaking');
      this.charAvatarEl.classList.add(`character-${state}`);
    }

    if (this.micStateLabel) {
      if (state === 'listening') {
        this.micStateLabel.textContent = `🎙️ Listening... Talk to ${this.buddyName} (Tap to send)`;
        this.micStateLabel.className = 'text-sm font-bold text-rose-500 animate-pulse';
      } else if (state === 'thinking') {
        this.micStateLabel.textContent = `💭 ${this.buddyName} is thinking...`;
        this.micStateLabel.className = 'text-sm font-bold text-teal-600 animate-pulse';
      } else if (state === 'speaking') {
        this.micStateLabel.textContent = `🔊 ${this.buddyName} is speaking (Tap to mute)`;
        this.micStateLabel.className = 'text-sm font-bold text-emerald-600';
      } else {
        this.micStateLabel.textContent = `Tap mic to talk with ${this.buddyName}`;
        this.micStateLabel.className = 'text-sm font-medium text-stone-500 dark:text-stone-400';
      }
    }

    if (this.waveformContainer) {
      if (state === 'listening') {
        this.waveformContainer.classList.remove('hidden');
      } else {
        this.waveformContainer.classList.add('hidden');
      }
    }
  }

  getBestVoice() {
    if (!this.synthesis) return null;
    const voices = this.synthesis.getVoices();
    if (!voices || voices.length === 0) return null;

    const isGirl = this.buddyGender === 'girl';

    // 1. Check for Indian accent voice first
    let voice = voices.find(v => {
      const name = v.name.toLowerCase();
      const lang = v.lang.toLowerCase();
      if (lang.includes('en-in') || lang.includes('ta-in') || lang.includes('hi-in')) {
        return isGirl ? (name.includes('female') || name.includes('zira') || name.includes('veena') || name.includes('heera') || name.includes('neerja') || name.includes('google'))
                      : (name.includes('male') || name.includes('ravi') || name.includes('prabhat') || name.includes('david'));
      }
      return false;
    });

    // 2. Generic gender match
    if (!voice) {
      voice = voices.find(v => {
        const name = v.name.toLowerCase();
        return isGirl ? (name.includes('female') || name.includes('samantha') || name.includes('victoria') || name.includes('karen') || name.includes('zira'))
                      : (name.includes('male') || name.includes('daniel') || name.includes('alex') || name.includes('george') || name.includes('david'));
      });
    }

    // 3. Fallback
    return voice || voices[0];
  }

  speak(text) {
    if (!this.synthesis) return;
    this.stopSpeaking();

    // Clean markdown asterisks, bold tags, and emojis from text for clean voice playback
    const cleanText = text
      .replace(/<[^>]*>/g, '')
      .replace(/[*#_`~]/g, '')
      .replace(/[\u{1F600}-\u{1E007}]/gu, '')
      .replace(/\s+/g, ' ')
      .trim();

    if (!cleanText) return;

    const utterance = new SpeechSynthesisUtterance(cleanText);
    const chosenVoice = this.getBestVoice();
    if (chosenVoice) {
      utterance.voice = chosenVoice;
    }
    utterance.rate = 1.05;
    utterance.pitch = this.buddyGender === 'girl' ? 1.12 : 0.95;

    utterance.onstart = () => {
      this.isSpeaking = true;
      this.setVisualState('speaking');
    };

    utterance.onend = () => {
      this.isSpeaking = false;
      this.setVisualState('idle');
    };

    utterance.onerror = () => {
      this.isSpeaking = false;
      this.setVisualState('idle');
    };

    this.synthesis.speak(utterance);
  }

  stopSpeaking() {
    this.isSpeaking = false;
    if (this.synthesis) {
      this.synthesis.cancel();
    }
    if (!this.isListening) {
      this.setVisualState('idle');
    }
  }
}

// Global initialization
document.addEventListener('DOMContentLoaded', () => {
  window.voiceManager = new VoiceManager();
});
