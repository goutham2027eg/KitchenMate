(() => {
  async function bindPreferences() {
    const form = document.getElementById('mayaPreferences');
    if (!form || form.dataset.bound) return;
    form.dataset.bound = 'true';
    const fields = form.querySelector('fieldset');
    const status = form.querySelector('[role=status]');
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
      status.textContent = 'Previews use your browser voices. Hands-free mode skips the wake word.';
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
      const result = await window.mayaVoice?.speak?.(samples[mode], {
        lang: mode === 'ta' ? 'ta-IN' : 'en-IN', browserOnly: true, alreadyAppended: true
      });
      if (!result?.success) status.textContent = 'Preview unavailable or interrupted. Check browser speech support.';
    });
  }
  document.addEventListener('km:pageloaded', bindPreferences);
  bindPreferences();
})();
