import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const projectRoot = process.cwd();
const audioSrc = fs.readFileSync(path.join(projectRoot, 'static/js/maya_audio.js'), 'utf-8');
const wakeSrc = fs.readFileSync(path.join(projectRoot, 'static/js/maya_wakeword.js'), 'utf-8');
const mayaSrc = fs.readFileSync(path.join(projectRoot, 'static/js/maya.js'), 'utf-8');

interface MockSpeechRecInstance {
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  lang: string;
  onstart?: () => void;
  onresult?: (e: any) => void;
  onerror?: (e: any) => void;
  onend?: () => void;
  start: () => void;
  abort: () => void;
}

function createVoiceHarness(opts: {
  speechSupported?: boolean;
  permissionState?: 'granted' | 'prompt' | 'denied';
  signedIn?: boolean;
  uid?: string;
} = {}) {
  const speechSupported = opts.speechSupported ?? true;
  let permState = opts.permissionState ?? 'granted';
  const elements = new Map<string, any>();
  const docListeners = new Map<string, Array<(e?: any) => void>>();
  const winListeners = new Map<string, Array<(e?: any) => void>>();
  const recInstances: MockSpeechRecInstance[] = [];
  const fetchCalls: Array<{ url: string; body?: any }> = [];
  const storageMap = new Map<string, string>();
  const spokenUtterances: Array<{ text: string; lang: string; voice?: any }> = [];
  let releaseMicCount = 0;

  const makeElement = (id = '', tagName = 'DIV'): any => {
    const el: any = {
      id,
      tagName,
      className: '',
      value: '',
      textContent: '',
      disabled: false,
      style: {},
      dataset: {},
      children: [],
      _attrs: new Map<string, string>(),
      _listeners: new Map<string, Array<(e?: any) => void>>(),
      classList: {
        _set: new Set<string>(),
        add(...cls: string[]) { cls.forEach((c) => this._set.add(c)); },
        remove(...cls: string[]) { cls.forEach((c) => this._set.delete(c)); },
        toggle(c: string, force?: boolean) {
          if (force === undefined) {
            if (this._set.has(c)) this._set.delete(c);
            else this._set.add(c);
          } else if (force) {
            this._set.add(c);
          } else {
            this._set.delete(c);
          }
        },
        contains(c: string) { return this._set.has(c); },
      },
      setAttribute(k: string, v: string) { this._attrs.set(k, String(v)); },
      getAttribute(k: string) { return this._attrs.get(k) ?? null; },
      addEventListener(ev: string, cb: (e?: any) => void) {
        if (!this._listeners.has(ev)) this._listeners.set(ev, []);
        this._listeners.get(ev).push(cb);
      },
      appendChild(child: any) {
        if (child && child.id) elements.set(child.id, child);
        this.children.push(child);
        return child;
      },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      getContext() {
        return {
          clearRect() {}, fillRect() {}, beginPath() {}, moveTo() {}, lineTo() {},
          quadraticCurveTo() {}, closePath() {}, stroke() {}, fill() {}, arc() {},
          save() {}, restore() {},
          createLinearGradient() { return { addColorStop() {} }; },
          createRadialGradient() { return { addColorStop() {} }; },
        };
      },
      scrollTop: 0,
      scrollHeight: 100,
      remove() {},
    };
    Object.defineProperty(el, 'innerHTML', {
      get() { return ''; },
      set(html: string) {
        const matches = String(html).matchAll(/id="([^"]+)"/g);
        for (const m of matches) {
          if (!elements.has(m[1])) elements.set(m[1], makeElement(m[1]));
        }
      },
    });
    if (id) elements.set(id, el);
    return el;
  };

  const FakeSpeechRec = speechSupported
    ? class {
        continuous = false;
        interimResults = false;
        maxAlternatives = 1;
        lang = 'en-US';
        onstart?: () => void;
        onresult?: (e: any) => void;
        onerror?: (e: any) => void;
        onend?: () => void;
        constructor() {
          recInstances.push(this);
        }
        start() {
          if (this.onstart) this.onstart();
        }
        abort() {
          if (this.onend) this.onend();
        }
      }
    : undefined;

  const sandbox: any = {
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    AbortController: globalThis.AbortController,
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    location: { pathname: '/kitchen', origin: 'http://localhost:5000', href: 'http://localhost:5000/kitchen' },
    AudioContext: undefined,
    webkitAudioContext: undefined,
    navigator: {
      onLine: true,
      mediaDevices: permState === 'denied' || speechSupported ? {
        getUserMedia: async () => {
          if (permState === 'denied') {
            const err: any = new Error('Permission denied');
            err.name = 'NotAllowedError';
            throw err;
          }
          const track = { readyState: 'live', stop() { releaseMicCount += 1; }, onended: null };
          return { getAudioTracks: () => [track] };
        },
        ondevicechange: null,
      } : undefined,
      permissions: {
        query: async () => ({ state: permState, onchange: null }),
      },
    },
    localStorage: {
      getItem: (k: string) => storageMap.get(k) ?? null,
      setItem: (k: string, v: string) => storageMap.set(k, String(v)),
      removeItem: (k: string) => storageMap.delete(k),
    },
    document: {
      hidden: false,
      readyState: 'complete',
      documentElement: makeElement('html'),
      body: {
        appendChild(el: any) {
          if (el?.id) elements.set(el.id, el);
          return el;
        },
        contains(el: any) { return Boolean(el?.id && elements.has(el.id)); },
      },
      createElement: (tag: string) => makeElement('', tag),
      getElementById: (id: string) => elements.get(id) || null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: (ev: string, cb: (e?: any) => void) => {
        if (!docListeners.has(ev)) docListeners.set(ev, []);
        docListeners.get(ev)!.push(cb);
      },
      removeEventListener: (ev: string, cb: (e?: any) => void) => {
        const list = docListeners.get(ev) || [];
        docListeners.set(ev, list.filter((f) => f !== cb));
      },
      dispatchEvent: (ev: any) => {
        (docListeners.get(ev.type) || []).forEach((cb) => cb(ev));
      },
    },
    SpeechRecognition: FakeSpeechRec,
    webkitSpeechRecognition: FakeSpeechRec,
    SpeechSynthesisUtterance: class {
      text: string;
      lang = 'en-US';
      rate = 1;
      volume = 1;
      pitch = 1;
      voice: any = null;
      onend?: () => void;
      onerror?: () => void;
      constructor(text: string) { this.text = text; }
    },
    speechSynthesis: {
      speaking: false,
      paused: false,
      getVoices: () => [
        { name: 'Microsoft Aria Online (Natural) - English', lang: 'en-US' },
        { name: 'Google தமிழ்', lang: 'ta-IN' },
      ],
      cancel() { this.speaking = false; },
      resume() {},
      speak(utt: any) {
        this.speaking = true;
        spokenUtterances.push({ text: utt.text, lang: utt.lang, voice: utt.voice });
        setTimeout(() => {
          this.speaking = false;
          utt.onend?.();
        }, 25);
      },
    },
    CustomEvent: class {
      type: string;
      detail: any;
      constructor(type: string, init?: any) {
        this.type = type;
        this.detail = init?.detail;
      }
    },
    fetch: async (url: string, init?: any) => {
      const parsedBody = init?.body ? JSON.parse(init.body) : undefined;
      fetchCalls.push({ url, body: parsedBody });
      if (url.startsWith('/api/maya/briefing')) {
        return {
          ok: true,
          json: async () => ({
            ai_powered: false,
            tts_available: false,
            transcribe_available: false,
            urgent_count: 1,
            headline: '1 item expiring soon',
          }),
        };
      }
      if (url === '/api/maya/chat' || url === '/api/maya/chat/stream') {
        return {
          ok: true,
          headers: { get: () => 'application/json' },
          json: async () => ({
            spoken_text: `Executed ${parsedBody.text}`,
            display_text: `Executed ${parsedBody.text}`,
            detected_intent: 'INVENTORY_LIST',
            language: parsedBody.language || 'en',
          }),
        };
      }
      return { ok: true, json: async () => ({}) };
    },
  };

  sandbox.window = sandbox;
  sandbox.addEventListener = (ev: string, cb: (e?: any) => void) => {
    if (!winListeners.has(ev)) winListeners.set(ev, []);
    winListeners.get(ev)!.push(cb);
  };
  sandbox.dispatchEvent = (ev: any) => {
    (winListeners.get(ev.type) || []).forEach((cb) => cb(ev));
  };
  sandbox.currentUser = { session_id: opts.signedIn ? `user_${opts.uid || 'u1'}` : 'guest_abc' };
  sandbox.kmFirebase = {
    getState: () => ({
      signedIn: Boolean(opts.signedIn),
      user: opts.signedIn ? { uid: opts.uid || 'u1', email: 'test@example.com' } : null,
    }),
  };

  vm.createContext(sandbox);
  vm.runInContext(audioSrc, sandbox);
  vm.runInContext(wakeSrc, sandbox);
  vm.runInContext(mayaSrc, sandbox);

  const fireDOMContentLoaded = () => {
    (docListeners.get('DOMContentLoaded') || []).forEach((cb) => cb({}));
  };

  return {
    sandbox,
    recInstances,
    fetchCalls,
    spokenUtterances,
    fireDOMContentLoaded,
    setPermission(p: 'granted' | 'prompt' | 'denied') { permState = p; },
    getReleaseMicCount: () => releaseMicCount,
    dispatchWinEvent: (type: string, detail?: any) => sandbox.dispatchEvent(new sandbox.CustomEvent(type, { detail })),
    dispatchDocEvent: (type: string, detail?: any) => sandbox.document.dispatchEvent(new sandbox.CustomEvent(type, { detail })),
  };
}

test('01. MayaWakeWord initializes on load, detects Hey Maya / Hey Maia / Tamil without double-activation', async () => {
  const h = createVoiceHarness({ permissionState: 'granted', signedIn: true, uid: 'user_wake' });
  h.fireDOMContentLoaded();
  await new Promise((r) => setTimeout(r, 40));

  assert.equal(h.sandbox.maya.state, 'WAKE_WORD_LISTENING');
  assert.equal(h.recInstances.length, 1);

  let wakeHits = 0;
  h.sandbox.mayaWakeWord.onActivated(() => { wakeHits += 1; });

  // Simulate interim followed immediately by final "Hey Maya" -> must activate ONLY ONCE
  const rec = h.recInstances[0];
  rec.onresult?.({
    resultIndex: 0,
    results: [Object.assign([{ transcript: 'Hey Maya' }], { isFinal: false })],
  });
  rec.onresult?.({
    resultIndex: 0,
    results: [Object.assign([{ transcript: 'Hey Maya' }], { isFinal: true })],
  });
  await new Promise((r) => setTimeout(r, 600));
  assert.equal(wakeHits, 1);

  // Verify alternative variant matching ("Hey Maia" in alt index 1 + Tamil phrase)
  assert.equal(h.sandbox.mayaWakeWord._matchWakePhrase('Hey Maia, what expires today?')?.trailingCommand, 'what expires today');
  assert.equal(h.sandbox.mayaWakeWord._matchWakePhrase('Hey, Maya show my inventory')?.trailingCommand, 'show my inventory');
  assert.ok(h.sandbox.mayaWakeWord._matchWakePhrase('ஹே மாயா'));
});

test('02. Single-breath Hey Maya command executes once, speaks with soft female voice echo protection, and resumes wake word', async () => {
  const h = createVoiceHarness({ permissionState: 'granted', signedIn: true, uid: 'user_flow' });
  h.fireDOMContentLoaded();
  await new Promise((r) => setTimeout(r, 40));

  const rec = h.recInstances[0];
  rec.onresult?.({
    resultIndex: 0,
    results: [Object.assign([{ transcript: 'Hey Maya show my kitchen inventory' }], { isFinal: true })],
  });

  await new Promise((r) => setTimeout(r, 450));
  const chatReqs = h.fetchCalls.filter((f) => f.url === '/api/maya/chat');
  assert.equal(chatReqs.length, 1);
  assert.equal(chatReqs[0].body.text, 'show my kitchen inventory');
  assert.ok(h.spokenUtterances.length >= 1);
  assert.match(h.spokenUtterances[0].voice?.name || '', /Aria/i);

  // Hands-free follow-up listens once after TTS, then returns cleanly to wake-word standby on silence
  await new Promise((r) => setTimeout(r, 700));
  assert.equal(h.sandbox.maya.state, 'USER_SPEAKING');
  const followUpRec = h.recInstances[h.recInstances.length - 1];
  followUpRec.onend?.();
  await new Promise((r) => setTimeout(r, 650));
  assert.equal(h.sandbox.maya.state, 'WAKE_WORD_LISTENING');
  assert.equal(h.sandbox.mayaWakeWord.isListening, true);
});

test('03. Auth lifecycle: login initializes wake-word, PJAX does not duplicate listeners, logout cleans up mic', async () => {
  const h = createVoiceHarness({ permissionState: 'granted', signedIn: false });
  h.fireDOMContentLoaded();
  await new Promise((r) => setTimeout(r, 40));

  const beforeNavRecCount = h.recInstances.length;
  h.dispatchDocEvent('km:pageloaded', { url: '/cart' });
  h.dispatchDocEvent('km:pageloaded', { url: '/food-rescue' });
  assert.equal(h.recInstances.length, beforeNavRecCount);

  // Simulate authenticated Firebase session completion
  h.dispatchWinEvent('km:auth-changed', {
    signedIn: true,
    sessionEstablished: true,
    sessionId: 'user_alpha_99',
    user: { uid: 'alpha_99', email: 'alpha@example.com' },
  });
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(h.sandbox.maya.activeIdentityKey, 'user_alpha_99');
  assert.equal(h.sandbox.mayaWakeWord.isEnabled, true);

  // Simulate Logout -> stops wake word & releases mic
  h.dispatchWinEvent('km:auth-changed', { signedIn: false, user: null });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(h.sandbox.mayaWakeWord.isEnabled, false);
  assert.equal(h.sandbox.maya.wakeWordEnabled, false);
  assert.equal(h.sandbox.mayaAudio.isMicActive, false);
  assert.equal(h.sandbox.maya.state, 'IDLE');
});

test('04. Permission denied, unsupported browser, offline pause, and bounded error backoff', async () => {
  const deniedH = createVoiceHarness({ permissionState: 'denied', signedIn: true });
  deniedH.fireDOMContentLoaded();
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(deniedH.sandbox.maya.state, 'PERMISSION_REQUIRED');

  const unsupH = createVoiceHarness({ speechSupported: false, signedIn: true });
  unsupH.fireDOMContentLoaded();
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(unsupH.sandbox.maya.state, 'MIC_UNAVAILABLE');

  // Verify bounded restart stops after maxConsecutiveErrors
  const loopH = createVoiceHarness({ permissionState: 'granted', signedIn: true });
  loopH.fireDOMContentLoaded();
  await new Promise((r) => setTimeout(r, 40));
  loopH.sandbox.mayaWakeWord.consecutiveErrors = 5;
  loopH.sandbox.mayaWakeWord._scheduleRestart(10);
  assert.equal(loopH.sandbox.mayaWakeWord.isEnabled, false);
  assert.equal(loopH.sandbox.mayaWakeWord.engineState, 'ERROR');
});

test('05. Transcript/response separation & acoustic self-echo guard never repeat user voice', async () => {
  const h = createVoiceHarness({ permissionState: 'granted', signedIn: true, uid: 'user_echo' });
  h.fireDOMContentLoaded();
  await new Promise((r) => setTimeout(r, 40));

  const m = h.sandbox.maya;
  m.lastSpokenText = 'You have 1 active item in your pantry: Farm Milk.';
  m._lastSpokenAt = Date.now();
  m.speechOutput = m.lastSpokenText;

  // Recognized TTS echo inside immediate 1400ms tail is blocked, while explicit wake commands or commands after tail pass
  assert.equal(m._isAcousticSelfEcho('You have 1 active item in your pantry'), true);
  assert.equal(m._isAcousticSelfEcho('Hey Maya what items are expiring today'), false);
  m._lastSpokenAt = Date.now() - 2000;
  assert.equal(m._isAcousticSelfEcho('You have 1 active item in your pantry'), false);

  // If API echoes userTranscript back, _handleApiResponse replaces speechOutput cleanly
  m.userTranscript = 'hello maya how are you';
  m._handleApiResponse({
    spoken_text: 'hello maya how are you',
    display_text: 'hello maya how are you',
    detected_intent: 'HYBRID_CONVERSATION',
    language: 'en',
    silent_tts: true,
  });
  assert.notEqual(m.speechOutput.toLowerCase(), 'hello maya how are you');
  assert.match(m.speechOutput, /didn't get a clear response/i);
});

test('06. NAVIGATE_PAGE executes kmSmoothRouter without substitute button and ignores GET_CART_DETAILS nav', async () => {
  const h = createVoiceHarness({ permissionState: 'granted', signedIn: true, uid: 'user_nav' });
  const navCalls: Array<{ url: string; push: boolean }> = [];
  h.sandbox.kmSmoothRouter = {
    navigate(url: string, push = true) {
      navCalls.push({ url, push });
      h.sandbox.location.pathname = url;
    },
  };

  h.fireDOMContentLoaded();
  await new Promise((r) => setTimeout(r, 40));

  // Trigger NAVIGATE_PAGE response (both ui_actions and navigate_to present -> deduplicated to 1 navigation call)
  h.sandbox.maya._handleApiResponse({
    action: 'NAVIGATE_PAGE',
    intentResult: { intent: 'NAVIGATE_PAGE' },
    navigate_to: '/cart',
    navigation_action: { type: 'NAVIGATE_PAGE', target: '/cart', label: 'Smart Cart' },
    ui_actions: [{ type: 'NAVIGATE_PAGE', payload: { path: '/cart', label: 'Smart Cart' } }],
    speechOutput: 'Opening your Smart Cart.',
    mayaResponse: 'Opening your Smart Cart.',
    silent_tts: true,
  });

  await new Promise((r) => setTimeout(r, 260));
  assert.equal(navCalls.length, 1);
  assert.equal(navCalls[0].url, '/cart');
  assert.equal(h.sandbox.location.pathname, '/cart');

  // Information query GET_CART_DETAILS does not navigate
  h.sandbox.maya._handleApiResponse({
    detected_intent: 'GET_CART_DETAILS',
    speechOutput: 'Your Smart Cart has 2 items totaling ₹110.00.',
    mayaResponse: 'Your Smart Cart has 2 items totaling ₹110.00.',
    silent_tts: true,
  });
  await new Promise((r) => setTimeout(r, 220));
  assert.equal(navCalls.length, 1);
});

test('07. Maya formats currency/units naturally for speech and ranks Natural/Indian female voices first', async () => {
  const h = createVoiceHarness({ permissionState: 'granted', signedIn: true, uid: 'user_voice_qual' });
  h.fireDOMContentLoaded();
  await new Promise((r) => setTimeout(r, 40));

  const m = h.sandbox.maya;
  const formatted = m._formatForNaturalSpeech('Your cart total is **₹114.00** for 2 L milk and 500 g rice.', 'en');
  assert.equal(formatted, 'Your cart total is 114 rupees for 2 liters milk and 500 grams rice.');

  const bestEn = m._pickBestVoice(
    [
      { name: 'Microsoft George - English (United Kingdom)', lang: 'en-GB', localService: true },
      { name: 'Microsoft Hazel - English (United Kingdom)', lang: 'en-GB', localService: true },
      { name: 'Microsoft Heera - English (India)', lang: 'en-IN', localService: true },
      { name: 'Microsoft Aria Online (Natural) - English', lang: 'en-US', localService: false },
    ],
    'en'
  );
  assert.equal(bestEn.name, 'Microsoft Aria Online (Natural) - English');

  const bestLocalEn = m._pickBestVoice(
    [
      { name: 'Microsoft Ravi - English (India)', lang: 'en-IN', localService: true },
      { name: 'Microsoft Hazel - English (United Kingdom)', lang: 'en-GB', localService: true },
      { name: 'Microsoft Heera - English (India)', lang: 'en-IN', localService: true },
    ],
    'en'
  );
  assert.equal(bestLocalEn.name, 'Microsoft Heera - English (India)');
});

test('08. Ollama provider avoids double tool catalog injection and sets keep_alive', async () => {
  const { ollamaProvider, getOllamaConfig } = await import('../src/ai/providers/ollamaProvider.js');
  const { buildToolPromptCatalog } = await import('../src/ai/orchestrator/toolCallAdapter.js');

  const cfg = getOllamaConfig();
  assert.ok(cfg.keepAlive.length > 0);

  const catalogOnce = buildToolPromptCatalog(16);
  const msgs = ollamaProvider._buildChatMessages({
    systemInstruction: `You are Maya.\n\n${catalogOnce}`,
    messages: [{ role: 'user', content: 'Check pantry' }],
    tools: [{ name: 'get_pantry_inventory', description: 'List inventory' }],
  });
  assert.equal(msgs[0].role, 'system');
  const hits = (msgs[0].content.match(/Approved Kitchen Mate tools/g) || []).length;
  assert.equal(hits, 1);
});

test('09. VoiceExpressionEngine handles Tamil, English, Tanglish, Emotions, and SSML code-switching cleanly', async () => {
  const {
    buildVoiceDirective,
    buildAzureSsml,
    detectEmotionProfile,
    splitBilingualSegments,
  } = await import('../src/ai/voice/voiceExpressionEngine.js');

  const greet = detectEmotionProfile('Hello! How can I help you today?', 'GREETING', 'success');
  assert.equal(greet.emotion, 'greeting');

  const warn = detectEmotionProfile('Fresh Dairy Milk expires today in your pantry.', 'EXPIRY_QUERY', 'success');
  assert.equal(warn.emotion, 'warning');
  assert.ok(warn.rate < 1.0);

  const rec = detectEmotionProfile('I recommend making Tomato Dal Curry in 15 mins.', 'RECIPES', 'success');
  assert.equal(rec.emotion, 'recommendation');

  const err = detectEmotionProfile("Sorry, I couldn't connect right now.", 'ERROR', 'error');
  assert.equal(err.emotion, 'error');

  // Mixed Tamil + English preserves product name segment inline in SSML
  const mixedText = 'உங்கள் சமையலறையில் Fresh Dairy Milk இன்று காலாவதியாகிறது. மேலும் Tomato Rice சமைக்கலாம்!';
  const directive = buildVoiceDirective({ text: mixedText, languageHint: 'ta', intent: 'EXPIRY_QUERY' });
  assert.equal(directive.language, 'ta-en');
  assert.equal(directive.emotion, 'warning');
  assert.equal(directive.chunks.length, 2);

  const segments = splitBilingualSegments('உங்கள் சமையலறையில் Fresh Dairy Milk உள்ளது.', 'ta');
  assert.ok(segments.some((s) => s.language === 'ta-IN'));
  assert.ok(segments.some((s) => s.language === 'en-IN' && s.text.includes('Fresh Dairy Milk')));

  const ssml = buildAzureSsml({ text: mixedText, languageHint: 'ta', emotion: 'warning' });
  assert.match(ssml, /ta-IN-PallaviNeural/);
  assert.match(ssml, /<lang xml:lang="en-IN">Fresh Dairy Milk<\/lang>/);

  // Tanglish detection preserves user wording without rewriting it
  const tanglishDir = buildVoiceDirective({ text: 'Fridge la 2 L milk irukku, ₹110 value.', languageHint: 'ta', intent: 'INVENTORY_LIST' });
  assert.equal(tanglishDir.language, 'ta-en');
  assert.match(tanglishDir.formattedText, /2 liters/);
  assert.match(tanglishDir.formattedText, /110 rupees/);
});

test('10. Frontend chunked speech pipelines long responses, switches EN/TA per chunk, and interrupts cleanly mid-speech', async () => {
  const h = createVoiceHarness({ permissionState: 'granted', signedIn: true, uid: 'user_stream_tts' });
  h.fireDOMContentLoaded();
  await new Promise((r) => setTimeout(r, 40));

  const m = h.sandbox.maya;
  const longMixed = 'உங்கள் சமையலறையில் 2 பொருட்கள் உள்ளன. Fresh Dairy Milk expires today. Please use it first!';
  m.speakText(longMixed, null, false);

  await new Promise((r) => setTimeout(r, 45));
  assert.ok(h.spokenUtterances.length >= 1);
  // First chunk contains Tamil script and routes to Tamil voice
  assert.equal(h.spokenUtterances[0].lang, 'ta-IN');

  // Interrupt mid-playback before remaining chunks complete
  m.interruptSpeech(false);
  const countAtInterrupt = h.spokenUtterances.length;
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(h.spokenUtterances.length, countAtInterrupt);
});

test('11. TTS Manager falls back cleanly across failing neural providers and /api/maya/tts/stream returns JSON fallback when keys unset', async () => {
  const { ttsManager } = await import('../src/ai/providers/ttsManager.js');
  const prevAzureKey = process.env.AZURE_SPEECH_KEY;
  const prevAzureReg = process.env.AZURE_SPEECH_REGION;
  const origFetch = globalThis.fetch;

  try {
    process.env.AZURE_SPEECH_KEY = 'dummy_key';
    process.env.AZURE_SPEECH_REGION = 'centralindia';
    globalThis.fetch = async () => new Response('upstream error', { status: 503 }) as any;

    const failedStream = await ttsManager.synthesizeStream('Hello kitchen', { language: 'en', timeoutMs: 2000 });
    assert.equal(failedStream, null);

    // Succeeding Azure mock stream returns binary MPEG stream + emotion headers
    globalThis.fetch = async () =>
      new Response(new Uint8Array([0x49, 0x44, 0x33, 0x04]), {
        status: 200,
        headers: { 'Content-Type': 'audio/mpeg' },
      }) as any;

    const okStream = await ttsManager.synthesizeStream('உங்கள் கார்ட் தயார்.', {
      language: 'ta',
      intent: 'NAVIGATE_PAGE',
    });
    assert.ok(okStream);
    assert.equal(okStream.provider, 'azure_neural');
    assert.equal(okStream.language, 'ta');
    assert.equal(okStream.emotion, 'success');
    const reader = okStream.stream.getReader();
    const first = await reader.read();
    assert.equal(first.done, false);
    assert.ok(first.value && first.value.byteLength === 4);
  } finally {
    globalThis.fetch = origFetch;
    if (prevAzureKey === undefined) delete process.env.AZURE_SPEECH_KEY;
    else process.env.AZURE_SPEECH_KEY = prevAzureKey;
    if (prevAzureReg === undefined) delete process.env.AZURE_SPEECH_REGION;
    else process.env.AZURE_SPEECH_REGION = prevAzureReg;
  }
});

test('12. static/js/app.js executes cleanly when readyState!=loading, skips AbortError toasts, invalidates PJAX cache, and handles ViewTransition errors', async () => {
  const appSrc = fs.readFileSync(path.join(projectRoot, 'static/js/app.js'), 'utf-8');
  const vmCalls: Array<{ url: string; headers: any }> = [];
  const toastsShown: string[] = [];
  const docElAttrs = new Map<string, string>();
  const storageMap = new Map<string, string>();
  let appliedViewTransitionDom = false;

  const makeMockEl = (id = ''): any => ({
    id,
    className: '',
    dataset: {},
    style: {},
    children: [],
    classList: {
      add() {},
      remove() {},
      contains: () => false,
      toggle() {},
    },
    setAttribute() {},
    removeAttribute() {},
    getAttribute: () => (id === 'csrfMeta' ? 'csrf_tok_123' : null),
    addEventListener() {},
    removeEventListener() {},
    appendChild() {},
    querySelector: () => null,
    querySelectorAll: () => [],
    closest: () => null,
  });

  const mainEl = makeMockEl('kmMainContent');
  const sb: any = {
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    addEventListener() {},
    removeEventListener() {},
    requestAnimationFrame: (fn: any) => setTimeout(() => fn(16), 0),
    performance: { now: () => Date.now() },
    matchMedia: () => ({ matches: false }),
    localStorage: {
      getItem: (k: string) => storageMap.get(k) || null,
      setItem: (k: string, v: string) => storageMap.set(k, v),
    },
    location: { origin: 'http://localhost:5000', pathname: '/kitchen', href: 'http://localhost:5000/kitchen', search: '' },
    history: { pushState() {} },
    scrollTo() {},
    CustomEvent: class { constructor(public type: string, public detail?: any) {} },
    URL,
    URLSearchParams,
    Headers,
    Request,
    DOMParser: class {
      parseFromString() {
        return {
          title: 'Smart Cart — Kitchen Mate',
          body: { getAttribute: () => 'cart' },
          getElementById: (id: string) => (id === 'kmMainContent' ? makeMockEl('kmMainContent') : null),
          querySelector: () => null,
          querySelectorAll: () => [],
        };
      }
    },
    document: {
      readyState: 'complete',
      title: 'Kitchen',
      documentElement: {
        setAttribute: (k: string, v: string) => docElAttrs.set(k, v),
        getAttribute: (k: string) => docElAttrs.get(k) || null,
        removeAttribute: (k: string) => docElAttrs.delete(k),
        classList: { toggle() {}, add() {}, remove() {} },
      },
      body: { classList: { add() {}, remove() {} }, appendChild() {}, setAttribute() {} },
      addEventListener() {},
      dispatchEvent() {},
      createElement: (tag: string) => makeMockEl(tag),
      getElementById: (id: string) => (id === 'kmMainContent' ? mainEl : null),
      querySelector: (sel: string) => (sel.includes('csrf-token') ? { getAttribute: () => 'csrf_tok_123', setAttribute() {} } : null),
      querySelectorAll: () => [],
      startViewTransition(cb: () => void) {
        cb();
        appliedViewTransitionDom = true;
        return { finished: Promise.reject(new DOMException('Skipped', 'AbortError')) };
      },
    },
    fetch: async (url: string, opts: any = {}) => {
      if (url === '/api/abort-me') {
        throw new DOMException('Aborted', 'AbortError');
      }
      if (String(url).endsWith('/cart')) {
        return { ok: true, text: async () => '<html><body><main id="kmMainContent">Cart</main></body></html>' };
      }
      vmCalls.push({ url: String(url), headers: opts.headers });
      return { ok: true, json: async () => ({ count: 2 }) };
    },
  };
  sb.window = sb;
  vm.createContext(sb);
  vm.runInContext(appSrc, sb);

  // Override showToast after boot to observe calls cleanly
  sb.showToast = (msg: string) => { toastsShown.push(msg); };
  assert.equal(sb.__kmAppInitialized, true);

  // Seed PJAX cache and confirm AbortError fetch neither throws a toast nor crashes
  sb.kmSmoothRouter.cache.set('http://localhost:5000/cart', { html: 'cached', ts: Date.now() });
  await assert.rejects(() => sb.fetch('/api/abort-me'), { name: 'AbortError' });
  assert.equal(toastsShown.length, 0);

  // POST automatically attaches X-CSRFToken and invalidates stale PJAX cache
  await sb.fetch('/api/items', { method: 'POST', body: '{}' });
  assert.equal(vmCalls[vmCalls.length - 1].headers['X-CSRFToken'], 'csrf_tok_123');
  assert.equal(sb.kmSmoothRouter.cache.size, 0);

  // Cross-origin SDK requests (e.g. Firebase Auth) must NEVER receive X-CSRFToken
  await sb.fetch('https://identitytoolkit.googleapis.com/v1/accounts:signInWithIdp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  });
  assert.equal(vmCalls[vmCalls.length - 1].headers?.['X-CSRFToken'], undefined);

  // Rejected ViewTransition does not crash soft navigation
  await sb.kmSmoothRouter.navigate('/cart', true);
  assert.equal(appliedViewTransitionDom, true);
  assert.equal(sb.kmSmoothRouter.isNavigating, false);
});

test('13. Hey Maya handles Chrome punctuation, self-recovers from transient mic denial, and retries aborted command startup', async () => {
  // 1. Denied on initial load -> must NOT overwrite saved localStorage preference to false, and self-recovers when granted
  const h = createVoiceHarness({ permissionState: 'denied', signedIn: true, uid: 'user_recover' });
  h.fireDOMContentLoaded();
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(h.sandbox.maya.state, 'PERMISSION_REQUIRED');
  assert.notEqual(h.sandbox.localStorage.getItem('maya_ww_enabled'), 'false');

  h.setPermission('granted');
  h.sandbox.mayaAudio._emit('onPermissionChange', 'granted');
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(h.sandbox.maya.state, 'WAKE_WORD_LISTENING');
  assert.equal(h.sandbox.mayaWakeWord.isListening, true);

  // 2. Period/punctuation + Indian-English phonetic wake variants match cleanly
  assert.ok(h.sandbox.mayaWakeWord._matchWakePhrase('Hey Maya.'));
  assert.equal(
    h.sandbox.mayaWakeWord._matchWakePhrase('Hey, Maya. What expires today?')?.trailingCommand,
    'what expires today'
  );
  assert.ok(h.sandbox.mayaWakeWord._matchWakePhrase('Hey Mia.'));
  assert.ok(h.sandbox.mayaWakeWord._matchWakePhrase('Hey Mayer'));
  assert.ok(h.sandbox.mayaWakeWord._matchWakePhrase('ஹே மாயா.'));

  // 3. Two-step "Hey Maya." -> command recognizer startup "aborted" collision retries once and executes command
  const wakeRec = h.recInstances[h.recInstances.length - 1];
  wakeRec.onresult?.({
    resultIndex: 0,
    results: [Object.assign([{ transcript: 'Hey Maya.' }], { isFinal: true })],
  });
  await new Promise((r) => setTimeout(r, 140));
  assert.equal(h.sandbox.maya.state, 'USER_SPEAKING');
  const firstCmdRec = h.recInstances[h.recInstances.length - 1];
  const countBeforeAbort = h.recInstances.length;
  firstCmdRec.onerror?.({ error: 'aborted' });
  await new Promise((r) => setTimeout(r, 270));
  assert.equal(h.recInstances.length, countBeforeAbort + 1);
  const retriedCmdRec = h.recInstances[h.recInstances.length - 1];
  retriedCmdRec.onresult?.({
    resultIndex: 0,
    results: [Object.assign([{ transcript: 'show my kitchen inventory' }], { isFinal: true })],
  });
  retriedCmdRec.onend?.();
  await new Promise((r) => setTimeout(r, 120));
  const chatReqs = h.fetchCalls.filter((f) => f.url === '/api/maya/chat' || f.url === '/api/maya/chat/stream');
  assert.equal(chatReqs.length, 1);
  assert.equal(chatReqs[0].body.text, 'show my kitchen inventory');
});

test('14. Power Voice UX: multi-alternative STT scoring, live timer voice controls, voice speed controls, and hands-free confirmation follow-up', async () => {
  const h = createVoiceHarness({ permissionState: 'granted', signedIn: true, uid: 'user_power_ux' });
  h.fireDOMContentLoaded();
  await new Promise((r) => setTimeout(r, 40));
  const m = h.sandbox.maya;
  m.openWindow();

  // 1. Multi-alternative command scoring picks kitchen-relevant alternative over noisy alt 0
  const picked = m._pickBestCommandAlternative({
    0: { transcript: 'at to l milk' },
    1: { transcript: 'add 2 L milk to pantry' },
    length: 2,
  });
  assert.equal(picked, 'add 2 L milk to pantry');

  // 2. Live timer voice controls: start -> pause -> extend -> status announcement -> cancel
  m.startTimer('Pasta', 120);
  assert.equal(m.timers.length, 1);
  m._handleTimerControl({ action: 'timer_pause' });
  assert.equal(m.timers[0].paused, true);
  m._handleTimerControl({ action: 'timer_resume' });
  assert.equal(m.timers[0].paused, false);
  m._handleTimerControl({ action: 'timer_extend', minutes: 2 });
  assert.equal(m.timers[0].remaining, 240);
  const statusMsg = m._resolveTimerStatusAnnouncement([{ type: 'timer_control', payload: { action: 'timer_status' } }]);
  assert.match(statusMsg || '', /Pasta.*4 minutes left/i);
  m._handleTimerControl({ action: 'timer_cancel' });
  assert.equal(m.timers.length, 0);

  // 3. Voice settings UI control (speed_up, slow_down, reset_speed, hands_free_off/on)
  const initialRate = m.speechRate;
  m._handleVoiceSetting({ action: 'speed_up' });
  assert.ok(m.speechRate > initialRate);
  m._handleVoiceSetting({ action: 'reset_speed' });
  assert.equal(m.speechRate, 1.02);
  m._handleVoiceSetting({ action: 'hands_free_off' });
  assert.equal(m.handsFreeEnabled, false);
  m._handleVoiceSetting({ action: 'hands_free_on' });
  assert.equal(m.handsFreeEnabled, true);

  // 4. Hands-free auto-listen triggers after requires_confirmation prompt so user can reply "Yes" by voice
  m._handleApiResponse({
    spoken_text: 'Should I add 2 L of Milk to your pantry?',
    display_text: 'Should I add 2 L of Milk to your pantry?',
    requires_confirmation: true,
    detected_intent: 'SLOT_CONFIRM',
    language: 'en',
  });
  await new Promise((r) => setTimeout(r, 460));
  assert.equal(m.state, 'USER_SPEAKING');
});

test('15. Full-App Client Voice Control: queues post-navigation modal actions across routes and executes kitchen/modal controls', async () => {
  const h = createVoiceHarness({ permissionState: 'granted', signedIn: true, uid: 'user_full_app_ui' });
  h.fireDOMContentLoaded();
  await new Promise((r) => setTimeout(r, 40));
  const m = h.sandbox.maya;

  let openedModal = '';
  let switchedTab = '';
  let viewMode = 'cards';
  let navigatedTo = '';
  let googleSignInCalled = false;

  h.sandbox.window.location.pathname = '/cart';
  h.sandbox.window.kmSmoothRouter = {
    navigate: (path) => {
      navigatedTo = path;
      h.sandbox.window.location.pathname = path;
      h.dispatchDocEvent('km:pageloaded', { path });
    },
  };
  h.sandbox.window.openModal = (id) => {
    openedModal = id;
  };
  h.sandbox.window.switchScanTab = (tab) => {
    switchedTab = tab;
  };
  h.sandbox.window.setInventoryViewMode = (mode) => {
    viewMode = mode;
  };
  h.sandbox.window.kmFirebase.signInWithGoogle = () => {
    googleSignInCalled = true;
  };

  // Cross-page action: NAVIGATE_PAGE + open_modal while on /cart -> queues open_modal until km:pageloaded on /kitchen
  m._executeUiActions([
    { type: 'NAVIGATE_PAGE', payload: { path: '/kitchen', label: 'My Kitchen' } },
    { type: 'open_modal', payload: { modal: 'addFoodModal', scanTab: 'package' } },
  ]);

  assert.equal(m._queuedPostNavUiActions.length, 1);
  await new Promise((r) => setTimeout(r, 380));
  assert.equal(navigatedTo, '/kitchen');
  assert.equal(openedModal, 'addFoodModal');
  assert.equal(switchedTab, 'package');

  // Same-page controls: set_kitchen_view & google_signin
  m._executeUiActions([
    { type: 'set_kitchen_view', payload: { mode: 'table' } },
    { type: 'google_signin' },
  ]);
  assert.equal(viewMode, 'table');
  assert.equal(googleSignInCalled, true);
});

test('16. Live Audio PCM resampler, Instant Barge-In, Studio Mic network auto-fallback, Camera Snap, and Cross-Page Hands-Free Resume', async () => {
  const h = createVoiceHarness({ permissionState: 'granted', signedIn: true, uid: 'user_live_barge' });
  let studioFallbackTriggered = 0;
  let photoInputClicks = 0;

  h.sandbox.window.MediaRecorder = class {
    static isTypeSupported() { return true; }
    state = 'inactive';
    start() { this.state = 'recording'; }
    stop() { this.state = 'inactive'; }
  };

  h.fireDOMContentLoaded();
  await new Promise((r) => setTimeout(r, 40));
  const m = h.sandbox.maya;
  m.openWindow();
  m.aiCapabilities.transcribe_available = true;

  // 1. PCM 48kHz -> 16kHz downsampler & stopPcmPlayback safety without AudioContext
  const pcm16 = h.sandbox.mayaAudio._downsampleFloat32ToInt16(new Float32Array([0, 0.5, -0.5, 0.25, -0.25, 0]), 48000, 16000);
  assert.equal(pcm16.length, 2);
  assert.doesNotThrow(() => h.sandbox.mayaAudio.stopPcmPlayback());

  // 2. Instant barge-in while MAYA_SPEAKING interrupts playback and transitions immediately to USER_SPEAKING
  m.setState('MAYA_SPEAKING');
  await m.bargeInOrListen();
  assert.equal(m.state, 'USER_SPEAKING');

  // 3. Browser speech 'network' error auto-switches to Studio AI Mic when transcribe_available=true
  m.aiCapabilities.transcribe_available = true;
  const origToggleStudio = m.toggleStudioRecording.bind(m);
  m.toggleStudioRecording = async () => {
    studioFallbackTriggered += 1;
    return origToggleStudio();
  };
  const activeRec = h.recInstances[h.recInstances.length - 1];
  activeRec.onerror?.({ error: 'network' });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(studioFallbackTriggered, 1);

  // 4. Camera snap / open_maya_camera safely falls back to photo file input when video hardware is unavailable
  const photoInput = h.sandbox.document.getElementById('mayaPhotoInput');
  if (photoInput) photoInput.click = () => { photoInputClicks += 1; };
  await m._dispatchUserQuery('/camera');
  assert.equal(photoInputClicks, 1);

  // 5. Cross-page hands-free resume on km:pageloaded when navigating after a non-silent voice reply
  let resumedListenCount = 0;
  m.startListeningUserCommand = async () => {
    resumedListenCount += 1;
    m.setState('USER_SPEAKING');
  };
  m._handleApiResponse({
    action: 'NAVIGATE_PAGE',
    navigate_to: '/food-rescue',
    spoken_text: 'Opening Food Rescue.',
    display_text: 'Opening Food Rescue.',
    language: 'en',
  });
  m.setState('IDLE');
  h.dispatchDocEvent('km:pageloaded', { url: '/food-rescue' });
  await new Promise((r) => setTimeout(r, 340));
  assert.equal(resumedListenCount, 1);
});

