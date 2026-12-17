/**
 * Kitchen Mate v2 - Voice Compatibility Bridge
 * Facades and routes all voice actions to the unified window.mayaVoice controller.
 * Eliminates duplicate microphone acquisition, competing recognition engines, and MediaRecorder conflicts.
 */

class VoiceManager {
  constructor() {
    this.buddyGender = window.currentUser?.buddy_gender || 'girl';
    this.buddyName = window.currentUser?.buddy_name || 'Maya';
    this.language = window.currentUser?.language || 'en';

    this.micBtn = null;
    this.micStateLabel = null;
    this.waveformContainer = null;
    this.liveTranscriptEl = null;
    this.charAvatarEl = null;

    this.init();
  }

  init() {
    this.micBtn = document.getElementById('mainMicBtn');
    this.micStateLabel = document.getElementById('micStateLabel');
    this.waveformContainer = document.getElementById('micWaveform');
    this.liveTranscriptEl = document.getElementById('liveTranscript');
    this.charAvatarEl = document.getElementById('assistantCharacterAvatar');

    // Listen for unified Maya state machine events
    window.addEventListener('maya:state-change', (e) => {
      const st = e.detail?.state;
      if (st) {
        this.setVisualState(st === 'processing' ? 'thinking' : st);
      }
    });

    // Listen for settings update event
    window.addEventListener('kitchen:settings_updated', (e) => {
      const user = e.detail;
      if (user) {
        this.buddyGender = user.buddy_gender || this.buddyGender;
        this.buddyName = user.buddy_name || this.buddyName;
        this.language = user.language || this.language;
      }
    });
  }

  get isListening() {
    return window.mayaVoice ? (window.mayaVoice.state === 'LISTENING') : false;
  }

  get isSpeaking() {
    return window.mayaVoice ? (window.mayaVoice.state === 'SPEAKING') : false;
  }

  toggleListening() {
    if (window.mayaVoice) {
      window.mayaVoice.handleMicButtonClick();
    }
  }

  startListening() {
    if (window.mayaVoice) {
      window.mayaVoice.startListening();
    }
  }

  stopListening() {
    if (window.mayaVoice) {
      window.mayaVoice.stopListening();
    }
  }

  speak(text) {
    if (window.mayaVoice) {
      return window.mayaVoice.speak(text);
    }
    return Promise.resolve();
  }

  stopSpeaking() {
    if (window.mayaVoice) {
      window.mayaVoice.interrupt();
    }
  }

  setVisualState(state) {
    if (!this.micBtn) return;

    this.micBtn.classList.remove('state-idle', 'state-listening', 'state-thinking', 'state-speaking', 'state-paused', 'state-error');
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
}

// Global initialization singleton
document.addEventListener('DOMContentLoaded', () => {
  window.voiceManager = new VoiceManager();
});
