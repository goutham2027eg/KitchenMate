import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

process.env.KM_NO_LISTEN = '1';
process.env.KM_FORCE_NATIVE_VOICE = '1';
process.env.KM_DISABLE_VOICE_SPAWN = '1';
process.env.GEMINI_API_KEY = '';
process.env.ELEVENLABS_API_KEY = '';
process.env.AZURE_SPEECH_KEY = '';
process.env.GOOGLE_TTS_API_KEY = '';
process.env.CARTESIA_API_KEY = '';
process.env.OMNIVOICE_API_URL = '';

const { app } = await import('../server.js');
const { attachVoiceWebSocketProxy } = await import('../src/voiceBridge.js');
const { detectLanguage, normalizeMultilingualItemName, parseServingCount, extractRecipeRequestDish } = await import('../src/voice/mayaLanguageEngine.js');
const { convertTamilToNaturalThanglish, convertThanglishToTamilScript, normalizeForDisplayAndSpeech } = await import('../src/voice/mayaSpeechNormalizer.js');
const { transcribeMayaAudio } = await import('../src/voice/mayaSuperEngine.js');
const { clearTtsAudioCache, getTtsProviderStatus, resetTtsCircuitBreakers, synthesizeWithAdapter, synthesizeStreamWithAdapter } = await import('../src/voice/mayaTtsAdapter.js');
const { notificationHistoryService } = await import('../src/notifications/NotificationHistoryService.js');

let server: http.Server;
let baseUrl = '';

async function reqJson(route: string, method = 'GET', body?: any, cookie?: string) {
  const res = await fetch(`${baseUrl}${route}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json: any = {};
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { raw: text };
  }
  return { status: res.status, json, text, headers: res.headers };
}

test.before(async () => {
  server = http.createServer(app);
  attachVoiceWebSocketProxy(server);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as any;
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

test.after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

test('V5-01. Multilingual detection (Tamil, Thanglish, English, mixed, regional)', () => {
  assert.equal(detectLanguage('சரி! உங்களுக்கு என்ன சமைக்கணும்?').detected, 'ta');
  assert.equal(detectLanguage('Seri! Inniku enna samaikka poringa?').detected, 'tanglish');
  assert.equal(detectLanguage('Sure! What would you like to cook today?').detected, 'en');
  assert.equal(detectLanguage('Maya, enakku chicken biryani recipe sollu.').detected, 'tanglish');
  assert.equal(detectLanguage('Maya, enakku chicken biryani recipe sollu.').mixed, true);
  assert.equal(detectLanguage('உங்கள் shopping cart-ல் chicken சேர்க்கப்பட்டுள்ளது.').detected, 'ta');
  assert.equal(detectLanguage('உங்கள் shopping cart-ல் chicken சேர்க்கப்பட்டுள்ளது.').mixed, true);
  // Short follow-up preserves previous Thanglish conversation language
  assert.equal(detectLanguage('Four people.', 'auto', true, 'tanglish').effective, 'tanglish');
  // Regional/colloquial food items
  assert.equal(normalizeMultilingualItemName('kozhi'), 'Chicken');
  assert.equal(normalizeMultilingualItemName('தக்காளி'), 'Tomatoes');
  assert.equal(normalizeMultilingualItemName('வெங்காயத்தை'), 'Onions');
  assert.equal(normalizeMultilingualItemName('Amul Butter'), 'Amul Butter');
  assert.equal(parseServingCount('Four people.'), 4);
  assert.equal(parseServingCount('naalu perukku'), 4);
  assert.equal(parseServingCount('நாலு பேர்'), 4);
  assert.equal(extractRecipeRequestDish('Maya, enakku chicken biryani recipe sollu.'), 'chicken biryani');
  assert.equal(extractRecipeRequestDish('தக்காளி ரசம் ரெசிபி சொல்லு'), 'tomato rasam');
});

test('V5-02. Speech normalization pipeline preserves display vs spoken vs Tamil TTS script', () => {
  const internal = 'உங்கள் shopping cart-ல் chicken சேர்க்கப்பட்டுள்ளது.';
  const thanglish = convertTamilToNaturalThanglish(internal);
  assert.equal(thanglish, 'Unga shopping cart-la chicken add panniten!');

  const normSeparate = normalizeForDisplayAndSpeech({
    text: internal,
    sourceLanguage: 'ta',
    displayLanguage: 'ta',
    spokenLanguage: 'tanglish',
    ttsProvider: 'browser',
  });
  assert.equal(normSeparate.display_text, internal);
  assert.equal(normSeparate.spoken_text, 'Unga shopping cart-la chicken add panniten!');
  assert.ok(normSeparate.spoken_text.includes('chicken'));
  assert.ok(normSeparate.spoken_text.includes('shopping cart'));

  const tamilScript = convertThanglishToTamilScript('Unga shopping cart-la 2 kg chicken add panniten!');
  assert.equal(tamilScript.converted, true);
  assert.ok(tamilScript.text.includes('உங்க'), `Expected Tamil script for "Unga", got: ${tamilScript.text}`);
  assert.ok(tamilScript.text.includes('shopping cart'), 'English noun phrase must be preserved');
  assert.ok(tamilScript.text.includes('chicken'), 'English product name must be preserved');
  assert.ok(tamilScript.text.includes('2 kg'), 'Measurement must be preserved');
});

test('V5-03. Multi-turn Thanglish recipe dialog (guided Chicken Biryani + real DB Tomato Rasam)', async () => {
  const initRes = await fetch(`${baseUrl}/api/inventory`);
  const cookie = (initRes.headers.get('set-cookie') || '').split(';')[0];

  // Guided dish not in seed DB: Chicken Biryani
  const r1 = await reqJson('/api/voice/interact', 'POST', { query: 'Maya, enakku chicken biryani recipe sollu.' }, cookie);
  assert.equal(r1.status, 200);
  assert.equal(r1.json.intent, 'RECIPE_ASK_SERVINGS');
  assert.equal(r1.json.detected_language, 'tanglish');
  assert.ok(r1.json.response.toLowerCase().includes('evlo perukku'));
  assert.ok(r1.json.latency_ms < 500, `Expected fast response <500ms, got ${r1.json.latency_ms}ms`);

  const r2 = await reqJson('/api/voice/interact', 'POST', { query: 'Four people.' }, cookie);
  assert.equal(r2.status, 200);
  assert.equal(r2.json.intent, 'RECIPE_SERVINGS_SCALED');
  assert.equal(r2.json.spoken_language, 'tanglish');
  assert.ok(r2.json.response.toLowerCase().includes('4 perukku'));
  assert.ok(r2.json.rich_card?.items?.length >= 4);

  // Real DB recipe: Simple Tomato Rasam (sub-second, no 9s Ollama hang!)
  const db1 = await reqJson('/api/voice/interact', 'POST', { query: 'Maya, enakku tomato rasam recipe sollu' }, cookie);
  assert.equal(db1.status, 200);
  assert.equal(db1.json.intent, 'RECIPE_ASK_SERVINGS');
  assert.ok(db1.json.response.includes('Simple Tomato Rasam'));
  assert.ok(db1.json.latency_ms < 500, `Expected fast DB recipe match, got ${db1.json.latency_ms}ms`);

  const db2 = await reqJson('/api/voice/interact', 'POST', { query: 'naalu perukku' }, cookie);
  assert.equal(db2.status, 200);
  assert.equal(db2.json.intent, 'RECIPE_SERVINGS_SCALED');
  assert.ok(db2.json.response.includes('Simple Tomato Rasam'));
  assert.ok(db2.json.response.includes('2 ripe mashed'), `Expected parsed string qty, got: ${db2.json.response}`);

  // Honest open_recipe: must NOT lie and open Comfort Dal Rice when dish does not exist
  const fakeOpen = await reqJson('/api/jarvis/action', 'POST', { tool_name: 'open_recipe', args: { recipe_name: 'Truffle Lobster Thermidor' } }, cookie);
  assert.equal(fakeOpen.status, 200);
  assert.equal(fakeOpen.json.success, false);
  assert.ok(fakeOpen.json.message.includes("couldn't find"));
});

test('V5-04. Real app control: cart add/update/remove, notifications read/mark-read, dedup guard', async () => {
  const initRes = await fetch(`${baseUrl}/api/inventory`);
  const cookie = (initRes.headers.get('set-cookie') || '').split(';')[0];
  const sidRes = await reqJson('/api/voice/context', 'GET', undefined, cookie);
  const sid = sidRes.json.session_id;

  // Cart add in Thanglish
  const addCart = await reqJson('/api/voice/interact', 'POST', { query: 'chicken cart-la podu' }, cookie);
  assert.equal(addCart.status, 200);
  assert.equal(addCart.json.intent, 'SHOPPING_ADD');
  assert.ok(addCart.json.response.toLowerCase().includes('chicken'));

  // Duplicate rapid command must be deduplicated cleanly
  const dupCart = await reqJson('/api/voice/interact', 'POST', { query: 'chicken cart-la podu' }, cookie);
  assert.equal(dupCart.status, 200);
  assert.equal(dupCart.json.deduplicated, true);

  const cartAfterAdd = await reqJson('/api/cart', 'GET', undefined, cookie);
  const chickenItems = (cartAfterAdd.json.items || []).filter((c: any) => c.name.toLowerCase().includes('chicken'));
  assert.equal(chickenItems.length, 1, 'Duplicate command must not create duplicate cart rows');

  // Update cart item quantity
  const updCart = await reqJson('/api/voice/interact', 'POST', { query: 'update chicken quantity to 3 in cart' }, cookie);
  assert.equal(updCart.status, 200);
  assert.equal(updCart.json.intent, 'CART_UPDATE');
  const cartAfterUpd = await reqJson('/api/cart', 'GET', undefined, cookie);
  const updatedChicken = (cartAfterUpd.json.items || []).find((c: any) => c.name.toLowerCase().includes('chicken'));
  assert.equal(Number(updatedChicken.quantity), 3);

  // Remove cart item in Thanglish
  const rmCart = await reqJson('/api/voice/interact', 'POST', { query: 'cart-la chicken remove pannu' }, cookie);
  assert.equal(rmCart.status, 200);
  assert.equal(rmCart.json.intent, 'CART_REMOVE');

  // Seed a real notification and read + mark-read via Maya voice
  notificationHistoryService.createNotification({
    sessionId: sid,
    category: 'expiry',
    eventType: 'expiring_soon',
    priority: 'high',
    title: 'Milk expiring today',
    message: 'Use Fresh Dairy Milk today for tea or rasam.',
  });
  const readN = await reqJson('/api/voice/interact', 'POST', { query: 'read my notifications' }, cookie);
  assert.equal(readN.status, 200);
  assert.equal(readN.json.intent, 'READ_NOTIFICATIONS');
  assert.ok(readN.json.response.includes('Milk expiring today'));

  const markN = await reqJson('/api/voice/interact', 'POST', { query: 'mark all notifications read' }, cookie);
  assert.equal(markN.status, 200);
  assert.equal(markN.json.intent, 'MARK_NOTIFICATIONS_READ');
  assert.equal(notificationHistoryService.getUnreadCount(sid), 0);
});

test('V5-05. Voice settings v5 persistence, provider safety (zero key leaks), and pure Tamil flow', async () => {
  const initRes = await fetch(`${baseUrl}/api/inventory`);
  const cookie = (initRes.headers.get('set-cookie') || '').split(';')[0];

  const saveRes = await reqJson(
    '/api/voice/settings',
    'POST',
    {
      voice_preset: 'ananya_warm',
      voice_provider: 'auto',
      voice_speed: 0.96,
      voice_pitch: 'mid',
      display_language: 'ta',
      spoken_language: 'tanglish',
      auto_detect_language: false,
      continuous_mode: true,
      wake_word_enabled: true,
      voice_personality: 'soft_sweet',
    },
    cookie
  );
  assert.equal(saveRes.status, 200);
  assert.equal(saveRes.json.settings.display_language, 'ta');
  assert.equal(saveRes.json.settings.spoken_language, 'tanglish');
  assert.equal(saveRes.json.settings.auto_detect_language, false);
  assert.equal(saveRes.json.settings.voice_personality, 'soft_sweet');

  // Verify providers endpoint never exposes secrets
  const provRes = await reqJson('/api/voice/providers', 'GET', undefined, cookie);
  assert.equal(provRes.status, 200);
  assert.ok(provRes.json.providers.some((p: any) => p.id === 'elevenlabs'));
  assert.ok(provRes.json.providers.some((p: any) => p.id === 'browser' && p.free === true));
  assert.ok(!/apiKey|secret|xi-api-key|sk-/i.test(provRes.text), 'Providers endpoint must never expose API keys');

  // Verify settings UI & assistant pages expose Maya 5.0 controls cleanly
  const settingsHtml = await (await fetch(`${baseUrl}/settings`)).text();
  assert.ok(settingsHtml.includes('id="voiceProviderSelect"'));
  assert.ok(settingsHtml.includes('id="voiceDisplayLangSelect"'));
  assert.ok(settingsHtml.includes('id="voiceSpokenLangSelect"'));
  assert.ok(settingsHtml.includes('id="voiceAutoDetectToggle"'));
  assert.ok(settingsHtml.includes('id="voiceContinuousToggle"'));
  assert.ok(settingsHtml.includes('id="voiceWakeWordToggle"'));
  assert.ok(settingsHtml.includes('Preview Thanglish'));
  assert.ok(settingsHtml.includes('Preview Tamil'));
  const baseHtml = await (await fetch(`${baseUrl}/assistant`)).text();
  assert.match(baseHtml, /\/static\/js\/maya_voice\.js\?v=5\.\d+/);
  assert.ok(baseHtml.includes('value="tanglish"'));

  // Pure Tamil greeting check
  const taGreet = await reqJson('/api/voice/interact', 'POST', { query: 'வணக்கம் மாயா' }, cookie);
  assert.equal(taGreet.status, 200);
  assert.equal(taGreet.json.intent, 'GREETING');
  assert.equal(taGreet.json.detected_language, 'ta');
  assert.ok(/[\u0B80-\u0BFF]/.test(taGreet.json.display_text));
  // Spoken language was explicitly configured to Thanglish, independent of display Tamil!
  assert.ok(/[a-zA-Z]/.test(taGreet.json.spoken_text), `Expected Thanglish spoken_text, got: ${taGreet.json.spoken_text}`);
});

test('V5-06. Provider-independent TTS adapter (mock ElevenLabs, cache hit, streaming, failure fallback)', async () => {
  clearTtsAudioCache();
  resetTtsCircuitBreakers();
  const fakeMp3 = Buffer.from('ID3-FAKE-MP3-AUDIO-DATA');
  let fetchCalls = 0;
  let capturedHeaderKey = '';

  const origFetch = globalThis.fetch;
  process.env.ELEVENLABS_API_KEY = 'test-eleven-secret-key';
  process.env.TTS_PROVIDER = 'elevenlabs';

  try {
    globalThis.fetch = (async (input: any, init?: any) => {
      const url = String(input);
      if (url.includes('api.elevenlabs.io')) {
        fetchCalls += 1;
        capturedHeaderKey = String(init?.headers?.['xi-api-key'] || '');
        if (url.includes('/stream')) {
          return new Response(new ReadableStream({
            start(controller) {
              controller.enqueue(new Uint8Array(fakeMp3.subarray(0, 10)));
              controller.enqueue(new Uint8Array(fakeMp3.subarray(10)));
              controller.close();
            },
          }), { status: 200, headers: { 'Content-Type': 'audio/mpeg' } });
        }
        return new Response(fakeMp3, { status: 200, headers: { 'Content-Type': 'audio/mpeg' } });
      }
      return origFetch(input, init);
    }) as any;

    const status = getTtsProviderStatus();
    assert.equal(status.providers.find((p) => p.id === 'elevenlabs')?.configured, true);
    assert.ok(!JSON.stringify(status).includes('test-eleven-secret-key'), 'Secret key must never leak in provider status');

    // First call hits mock ElevenLabs
    const s1 = await synthesizeWithAdapter({ text: 'Seri! Inniku enna samaikka poringa?', presetKey: 'maya_young', spokenLanguage: 'tanglish' });
    assert.equal(s1.fallback_to_browser, false);
    assert.equal(s1.provider, 'elevenlabs');
    assert.equal(s1.cached, false);
    assert.equal(capturedHeaderKey, 'test-eleven-secret-key');
    assert.equal(s1.audioBuffer?.toString(), fakeMp3.toString());

    // Second identical call hits SQLite cache (no extra network call)
    const s2 = await synthesizeWithAdapter({ text: 'Seri! Inniku enna samaikka poringa?', presetKey: 'maya_young', spokenLanguage: 'tanglish' });
    assert.equal(s2.cached, true);
    assert.equal(fetchCalls, 1);

    // Streaming synthesis
    const st = await synthesizeStreamWithAdapter({ text: 'Chicken biryani ready panren!', presetKey: 'maya_young', spokenLanguage: 'tanglish' });
    assert.equal(st.streaming, true);
    if (st.streaming === true) {
      const streamedBuf = Buffer.from(await st.streamResponse.arrayBuffer());
      assert.equal(streamedBuf.toString(), fakeMp3.toString());
    }

    // Provider failure falls back cleanly to browser speech without throwing
    globalThis.fetch = (async (input: any, init?: any) => {
      if (String(input).includes('api.elevenlabs.io')) {
        return new Response('rate limit', { status: 429 });
      }
      return origFetch(input, init);
    }) as any;

    const failRes = await synthesizeWithAdapter({ text: 'Unique phrase after failure', presetKey: 'maya_young', spokenLanguage: 'en' });
    assert.equal(failRes.fallback_to_browser, true);
    assert.equal(failRes.provider, 'browser');
    assert.ok(failRes.tts_text.includes('Unique phrase'));
  } finally {
    globalThis.fetch = origFetch;
    process.env.ELEVENLABS_API_KEY = '';
    process.env.TTS_PROVIDER = 'auto';
    resetTtsCircuitBreakers();
  }
});

test('V5-07. Local OmniVoice Studio TTS & Whisper STT adapter (Tamil/English instruct, cache, fallback)', async () => {
  clearTtsAudioCache();
  resetTtsCircuitBreakers();
  const fakeWav = Buffer.from('RIFF-FAKE-WAV-AUDIO-DATA');
  let speechCalls = 0;
  let lastSpeechBody: any = null;
  let sttCalls = 0;

  const origFetch = globalThis.fetch;
  process.env.OMNIVOICE_API_URL = 'http://127.0.0.1:3900';
  process.env.OMNIVOICE_MODEL = 'omnivoice';
  process.env.TTS_PROVIDER = 'auto';

  try {
    globalThis.fetch = (async (input: any, init?: any) => {
      const url = String(input);
      if (url === 'http://127.0.0.1:3900/v1/audio/speech') {
        speechCalls += 1;
        lastSpeechBody = JSON.parse(String(init?.body || '{}'));
        return new Response(fakeWav, { status: 200, headers: { 'Content-Type': 'audio/wav' } });
      }
      if (url === 'http://127.0.0.1:3900/v1/audio/transcriptions') {
        sttCalls += 1;
        return new Response(JSON.stringify({ text: 'Enakku tomato rasam venum' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return origFetch(input, init);
    }) as any;

    const status = getTtsProviderStatus();
    const omni = status.providers.find((p) => p.id === 'omnivoice');
    assert.ok(omni, 'Expected omnivoice provider in status');
    assert.equal(omni?.configured, true);
    assert.equal(omni?.free, true);
    assert.equal(omni?.supports_tamil, true);

    // English synthesis includes indian accent instruct
    const enRes = await synthesizeWithAdapter({ text: 'Hello from Maya!', presetKey: 'maya_young', spokenLanguage: 'en' });
    assert.equal(enRes.fallback_to_browser, false);
    assert.equal(enRes.provider, 'omnivoice');
    assert.equal(enRes.mimeType, 'audio/wav');
    assert.equal(enRes.cached, false);
    assert.equal(lastSpeechBody?.language, 'en');
    assert.equal(lastSpeechBody?.response_format, 'wav');
    assert.equal(lastSpeechBody?.instruct, 'female, young adult, moderate pitch, indian accent');

    // Second identical call hits SQLite cache
    const enCached = await synthesizeWithAdapter({ text: 'Hello from Maya!', presetKey: 'maya_young', spokenLanguage: 'en' });
    assert.equal(enCached.cached, true);
    assert.equal(speechCalls, 1);

    // Tamil synthesis omits English accent instruct and uses language='ta'
    const taRes = await synthesizeWithAdapter({ text: 'வணக்கம் மாயா!', presetKey: 'maya_young', spokenLanguage: 'ta' });
    assert.equal(taRes.provider, 'omnivoice');
    assert.equal(lastSpeechBody?.language, 'ta');
    assert.equal(lastSpeechBody?.instruct, 'female, young adult, moderate pitch');

    // Local Whisper STT fallback works without cloud API keys
    const sttRes = await transcribeMayaAudio({
      audioBuffer: Buffer.from('FAKE-AUDIO-BYTES'),
      mimeType: 'audio/webm',
      languageHint: 'ta-IN',
    });
    assert.equal(sttCalls, 1);
    assert.equal(sttRes.provider, 'omnivoice-whisper');
    assert.equal(sttRes.text, 'Enakku tomato rasam venum');

    // Graceful fallback when OmniVoice server is down
    globalThis.fetch = (async (input: any, init?: any) => {
      if (String(input).startsWith('http://127.0.0.1:3900/')) {
        return new Response('server error', { status: 503 });
      }
      return origFetch(input, init);
    }) as any;

    const failRes = await synthesizeWithAdapter({ text: 'Unique phrase when omni down', presetKey: 'maya_young', spokenLanguage: 'en' });
    assert.equal(failRes.fallback_to_browser, true);
    assert.equal(failRes.provider, 'browser');
  } finally {
    globalThis.fetch = origFetch;
    process.env.OMNIVOICE_API_URL = '';
    process.env.OMNIVOICE_MODEL = '';
    process.env.TTS_PROVIDER = 'auto';
    resetTtsCircuitBreakers();
  }
});
