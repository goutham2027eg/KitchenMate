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



