/**
 * Kitchen Mate v2 - Chat & AI Streaming Manager
 */

class ChatManager {
  constructor() {
    this.chatContainer = null;
    this.chatInput = null;
    this.sendBtn = null;
    this.isStreaming = false;
    this.init();
  }

  init() {
    this.chatContainer = document.getElementById('chatMessages');
    this.chatInput = document.getElementById('chatTextInput');
    this.sendBtn = document.getElementById('chatSendBtn');

    if (this.sendBtn && this.chatInput) {
      this.sendBtn.addEventListener('click', () => {
        const text = this.chatInput.value.trim();
        if (text) {
          this.sendMessage(text);
          this.chatInput.value = '';
        }
      });

      this.chatInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          const text = this.chatInput.value.trim();
          if (text) {
            this.sendMessage(text);
            this.chatInput.value = '';
          }
        }
      });
    }

    // Quick Prompt Chips
    document.querySelectorAll('.quick-prompt-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const prompt = btn.getAttribute('data-prompt');
        if (prompt) {
          this.sendMessage(prompt);
        }
      });
    });

    // Check for prompt parameter in URL (e.g. from Food Rescue voice guidance)
    const urlParams = new URLSearchParams(window.location.search);
    const queryPrompt = urlParams.get('prompt');
    if (queryPrompt) {
      window.history.replaceState({}, document.title, window.location.pathname);
      setTimeout(() => {
        this.sendMessage(queryPrompt);
      }, 350);
    }

    // Load initial chat history if container exists
    if (this.chatContainer) {
      this.loadHistory();
    }
  }

  async loadHistory() {
    try {
      const res = await fetch('/api/chat/history');
      if (res.ok) {
        const history = await res.json();
        if (history.length > 0) {
          this.chatContainer.innerHTML = '';
          history.forEach(item => {
            this.appendMessage(item.role, item.content);
          });
          this.scrollToBottom();
        }
      }
    } catch (e) {
      console.warn('Could not load chat history:', e);
    }
  }

  appendMessage(role, content) {
    if (!this.chatContainer) return null;

    const isUser = role === 'user';
    const msgWrapper = document.createElement('div');
    msgWrapper.className = `flex items-end gap-3 ${isUser ? 'justify-end' : 'justify-start'} animate-fade-in`;

    const buddyName = (window.currentUser && window.currentUser.buddy_name) || 'Maya';
    const buddyGender = (window.currentUser && window.currentUser.buddy_gender) || 'girl';
    const avatarSrc = buddyGender === 'boy' ? '/static/img/ravi.jpg' : '/static/img/maya.jpg';

    let html = '';
    if (!isUser) {
      html += `
        <div class="w-8 h-8 rounded-full overflow-hidden flex-shrink-0 border border-amber-200 shadow-sm">
          <img src="${avatarSrc}" alt="${buddyName}" class="w-full h-full object-cover">
        </div>
      `;
    }

    html += `
      <div class="${isUser ? 'chat-bubble-user' : 'chat-bubble-ai'} max-w-[85%] md:max-w-[75%] px-4 py-3 text-sm leading-relaxed whitespace-pre-wrap">
        ${this.formatContent(content)}
      </div>
    `;

    if (isUser) {
      html += `
        <div class="w-8 h-8 rounded-full bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-200 flex items-center justify-center font-bold text-xs flex-shrink-0 shadow-sm">
          You
        </div>
      `;
    }

    msgWrapper.innerHTML = html;
    this.chatContainer.appendChild(msgWrapper);
    this.scrollToBottom();
    return msgWrapper.querySelector(isUser ? '.chat-bubble-user' : '.chat-bubble-ai');
  }

  formatContent(text) {
    // Basic markdown conversion for bolding
    return text.replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>');
  }

  scrollToBottom() {
    if (this.chatContainer) {
      this.chatContainer.scrollTop = this.chatContainer.scrollHeight;
    }
  }

  async sendMessage(messageText) {
    if (this.isStreaming || !messageText.trim()) return;

    this.appendMessage('user', messageText);

    // Set companion state to processing
    if (window.jarvisCompanion3D) {
      window.jarvisCompanion3D.setState('processing');
    }
    if (window.jarvis?.controller) {
      window.jarvis.controller.setState('thinking');
    }
    if (window.voiceManager) {
      window.voiceManager.setVisualState('thinking');
    }

    // Create placeholder AI bubble with typing dots
    const aiBubble = this.appendMessage('assistant', '<span class="inline-flex items-center gap-1 py-1"><span class="w-2 h-2 rounded-full bg-amber-500 animate-bounce"></span><span class="w-2 h-2 rounded-full bg-amber-500 animate-bounce" style="animation-delay:150ms"></span><span class="w-2 h-2 rounded-full bg-amber-500 animate-bounce" style="animation-delay:300ms"></span></span>');
    this.isStreaming = true;

    try {
      const response = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: messageText })
      });

      if (!response.ok) {
        throw new Error('Chat API returned an error');
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let accumulatedText = '';
      let isFirstChunk = true;

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;

        const chunk = decoder.decode(value, { stream: true });
        const lines = chunk.split('\n');

        for (const line of lines) {
          if (line.startsWith('data: ')) {
            try {
              const payload = JSON.parse(line.substring(6));
              if (payload.token) {
                if (isFirstChunk) {
                  accumulatedText = '';
                  isFirstChunk = false;
                }
                accumulatedText += payload.token;
                if (aiBubble) {
                  aiBubble.innerHTML = this.formatContent(accumulatedText);
                  this.scrollToBottom();
                }
              }
              if (payload.done) {
                if (window.jarvisCompanion3D) {
                  window.jarvisCompanion3D.setState('done');
                }
                if (window.jarvis?.controller) {
                  window.jarvis.controller.setState('done');
                }
                // Trigger speech output if requested
                if (window.voiceManager && accumulatedText) {
                  window.voiceManager.speak(accumulatedText);
                }
              }
            } catch (e) {
              // Ignore partial JSON chunks
            }
          }
        }
      }
    } catch (err) {
      console.error('Chat streaming failed:', err);
      if (aiBubble) {
        aiBubble.textContent = "I'm right here! Could you please ask again?";
      }
      if (window.jarvisCompanion3D) {
        window.jarvisCompanion3D.setState('error');
        setTimeout(() => window.jarvisCompanion3D?.setState('idle'), 2000);
      }
      if (window.jarvis?.controller) {
        window.jarvis.controller.setState('error');
      }
      if (window.voiceManager) {
        window.voiceManager.setVisualState('idle');
      }
    } finally {
      this.isStreaming = false;
    }
  }
}

// Global initialization
document.addEventListener('DOMContentLoaded', () => {
  window.chatManager = new ChatManager();
});
document.addEventListener('km:pageloaded', () => {
  if (document.getElementById('chatMessages')) {
    if (!window.chatManager) {
      window.chatManager = new ChatManager();
    } else {
      window.chatManager.init();
    }
  }
});
