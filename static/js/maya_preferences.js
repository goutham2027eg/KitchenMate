(() => {
  async function refreshOmniStatus(badge) {
    if (!badge) return;
    try {
      const res = await fetch('/api/voice/providers');
      if (!res.ok) throw new Error('status_failed');
      const data = await res.json();
      const omni = (data.providers || []).find((p) => p.id === 'omnivoice');
      if (!omni || !omni.configured) {
        badge.textContent = 'OmniVoice: Not configured in .env (using Browser voice)';
        badge.dataset.state = 'offline';
        return;
      }
      if (omni.reachable) {
        const hw = omni.gpu_name ? `${omni.gpu_name} (${omni.device || 'cuda'})` : (omni.device || 'local');
        const loadState = omni.model_loaded ? 'loaded' : 'standby (loads on first speech)';
        const voiceCount = Array.isArray(omni.voices) && omni.voices.length > 0 ? ` · ${omni.voices.length} saved voice(s)` : '';
        const ffmpegNote = omni.ffmpeg_available === false ? ' · install ffmpeg for .webm mic ASR' : '';
        badge.textContent = `OmniVoice Online · ${hw} · ${loadState}${voiceCount}${ffmpegNote}`;
        badge.dataset.state = 'online';
      } else {
        badge.textContent = 'OmniVoice Offline (port 3900) — start D:\\OmniVoice\\start_server.ps1 or run app.py. Falling back to Browser voice.';
        badge.dataset.state = 'offline';
      }
    } catch {
      badge.textContent = 'OmniVoice status unavailable';
      badge.dataset.state = 'offline';
    }
  }

  async function bindPreferences() {
    const form = document.getElementById('mayaPreferences');
    if (!form || form.dataset.bound) return;
    form.dataset.bound = 'true';
    const fields = form.querySelector('fieldset');
    const status = form.querySelector('[role=status]');
    const omniBadge = document.getElementById('omnivoiceStatusBadge');
    const inputs = [...fields.querySelectorAll('[name]')];
    const endpoint = '/api/voice/settings';
    function populate(settings) {
      for (const el of inputs) {
        if (el.type === 'checkbox') el.checked = Boolean(settings[el.name]);
        else el.value = settings[el.name] || 'auto';
      }
    }
    try {
      const response = await fetch(endpoint);
      if (!response.ok) throw Error();
      populate((await response.json()).settings);
      fields.disabled = false;
      status.textContent = 'Previews use your selected voice provider (with Browser fallback). Hands-free mode skips the wake word.';
      void refreshOmniStatus(omniBadge);
    } catch {
      status.textContent = 'Could not load voice settings. Reload to try again.';
      delete form.dataset.bound;
      return;
    }
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const body = Object.fromEntries(inputs.map(el => [el.name, el.type === 'checkbox' ? el.checked : el.value]));
      fields.disabled = true;
      status.textContent = 'Saving…';
      try {
        const response = await fetch(endpoint, {
          method: 'POST',
          headers: {'Content-Type':'application/json', 'X-CSRFToken':window.csrfToken || ''},
          body: JSON.stringify(body)
        });
        if (!response.ok) throw Error();
        populate((await response.json()).settings);
        await window.mayaVoice?.syncSettingsAndProviders?.();
        await refreshOmniStatus(omniBadge);
        status.textContent = 'Voice settings saved.';
      } catch {
        status.textContent = 'Could not save settings. Please try again.';
      } finally {
        fields.disabled = false;
      }
    });
    const samples = {
      en: 'Hello, I am Maya. What shall we cook today?',
      ta: 'வணக்கம்! நான் மாயா. இன்று என்ன சமைக்கலாம்?',
      tanglish: 'Vanakkam! Naan Maya. Innaikku enna samaikkalaam?'
    };
    form.addEventListener('click', async event => {
      const mode = event.target.dataset.preview;
      if (!mode) return;
      const selectedProvider = form.querySelector('#voiceProviderSelect')?.value || 'auto';
      const useBrowserOnly = selectedProvider === 'browser';
      status.textContent = useBrowserOnly ? 'Playing browser preview…' : 'Synthesizing voice preview (OmniVoice with browser fallback)…';
      const result = await window.mayaVoice?.speak?.(samples[mode], {
        lang: mode === 'ta' ? 'ta-IN' : 'en-IN',
        provider: selectedProvider,
        browserOnly: useBrowserOnly,
        forceNeural: selectedProvider === 'omnivoice',
        alreadyAppended: true
      });
      if (result?.success) {
        status.textContent = `Preview played via ${result.provider || (useBrowserOnly ? 'browser' : 'Maya voice')}.`;
      } else {
        status.textContent = 'Preview unavailable or interrupted. Check OmniVoice server or browser speech support.';
      }
    });
  }
  document.addEventListener('km:pageloaded', bindPreferences);
  bindPreferences();
})();
