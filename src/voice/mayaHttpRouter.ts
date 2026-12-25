import { memoryService } from '../ai/memory/memoryService.js';
import os from 'os';
import { Router, Request, Response } from 'express';
import express from 'express';
import { getGeminiApiKey, MAYA_LIVE_MODEL, MAYA_TEXT_MODEL } from '../geminiClient.js';
import { store } from '../store.js';
import { getOllamaConfig, ollamaProvider } from '../ai/providers/ollamaProvider.js';
import { inventoryService } from '../services/inventoryService.js';
import {
  analyzeVisionSnapshot,
  buildMayaSystemPrompt,
  getChatHistoryRows,
  getVoiceTranscriptRows,
  processVoiceInteract,
  saveChatExchange,
  saveVoiceSessionRecord,
  synthesizeMayaSpeech,
  synthesizeMayaSpeechStream,
  transcribeMayaAudio,
} from './mayaSuperEngine.js';
import { getTtsProviderStatusAsync } from './mayaTtsAdapter.js';
import {
  addComplaint,
  answerPendingAction,
  executeMayaTool,
  getComplaints,
  getFunctionDeclarations,
  getJarvisPreferences,
  getSessionActivePage,
  getUserVoiceSettings,
  MAYA_TOOLS_REGISTRY,
  resolveComplaint,
  setSessionActivePage,
  updateJarvisPreferences,
  updateUserVoiceSettings,
  VOICE_PRESETS,
} from './mayaTools.js';

function getSessionId(req: Request): string {
  return (req as any).kmSessionId || 'km_default_session';
}

function extractMultipartFile(rawBody: Buffer, contentType: string): { buffer: Buffer; mimeType: string } | null {
  const bMatch = contentType.match(/boundary=(?:"([^"]+)"|([^;\s]+))/i);
  if (!bMatch) return null;
  const boundary = bMatch[1] || bMatch[2];
  const delim = Buffer.from(`--${boundary}`);
  const firstIdx = rawBody.indexOf(delim);
  if (firstIdx < 0) return null;

  let pos = firstIdx + delim.length;
  while (pos < rawBody.length) {
    const headerEnd = rawBody.indexOf(Buffer.from('\r\n\r\n'), pos);
    if (headerEnd < 0) break;
    const headersText = rawBody.slice(pos, headerEnd).toString('utf8');
    const dataStart = headerEnd + 4;
    const nextBoundary = rawBody.indexOf(delim, dataStart);
    if (nextBoundary < 0) break;
    const dataEnd = Math.max(dataStart, nextBoundary - 2); // strip trailing \r\n

    if (/name="audio"|filename=/i.test(headersText)) {
      const ctMatch = headersText.match(/Content-Type:\s*([^\r\n;]+)/i);
      return {
        buffer: rawBody.slice(dataStart, dataEnd),
        mimeType: ctMatch ? ctMatch[1].trim() : 'audio/webm',
      };
    }
    pos = nextBoundary + delim.length;
  }
  return null;
}

export function createNativeMayaRouter(): Router {
  const router = Router();

  // ── JARVIS Preferences & Direct Actions ────────────────────────────────────
  router.get('/api/jarvis/preferences', (req: Request, res: Response) => {
    const sid = getSessionId(req);
    res.json({ status: 'ok', preferences: getJarvisPreferences(sid) });
  });

  router.post('/api/jarvis/preferences', (req: Request, res: Response) => {
    const sid = getSessionId(req);
    const body = req.body || {};
    const preferences = updateJarvisPreferences(sid, {
      jarvis_mode: body.jarvis_mode,
      allowed_tool_groups: body.allowed_tool_groups,
      destructive_confirm_level: body.destructive_confirm_level,
      quiet_until: body.quiet_until,
    });
    res.json({ status: 'updated', preferences });
  });

  router.post('/api/jarvis/page-context', (req: Request, res: Response) => {
    const sid = getSessionId(req);
    const page = String(req.body?.page || '/assistant');
    setSessionActivePage(sid, page);
    res.json({ status: 'ok', current_page: page });
  });

  router.use(['/api/voice/transcribe', '/api/voice/vision', '/api/voice/synthesize', '/api/voice/preview'], (req, res, next) => {
    if (memoryService.getAiPreferences(getSessionId(req)).privacy_mode) {
      res.status(403).json({ success: false, error: 'Privacy mode blocks cloud audio and image processing.' });
      return;
    }
    next();
  });

  router.post('/api/jarvis/action', async (req: Request, res: Response) => {
    const sid = getSessionId(req);
    const toolName = String(req.body?.tool_name || req.body?.name || '').trim();
    if (!toolName) {
      res.status(400).json({ error: 'tool_name is required' });
      return;
    }
    const result = await executeMayaTool(toolName, req.body?.args || {}, sid);
    res.json(result);
  });

  router.post('/api/jarvis/undo', async (req: Request, res: Response) => {
    const sid = getSessionId(req);
    const result = await executeMayaTool('undo_last_action', {}, sid);
    res.json(result);
  });

  // ── Voice Presets, Settings, TTS & Transcription ───────────────────────────
  router.get('/api/voice/presets', (_req: Request, res: Response) => {
    res.json({ status: 'ok', presets: VOICE_PRESETS });
  });

  router.get('/api/voice/providers', async (_req: Request, res: Response) => {
    const status = await getTtsProviderStatusAsync();
    res.json({ status: 'ok', ...status });
  });

  router.get('/api/voice/settings', (req: Request, res: Response) => {
    const sid = getSessionId(req);
    res.json({ status: 'ok', settings: getUserVoiceSettings(sid) });
  });

  router.post('/api/voice/settings', (req: Request, res: Response) => {
    const sid = getSessionId(req);
    const b = req.body || {};
    const settings = updateUserVoiceSettings(sid, {
      voice_preset: b.voice_preset,
      voice_speed: b.voice_speed !== undefined ? Number(b.voice_speed) : undefined,
      voice_pitch: b.voice_pitch,
      voice_provider: b.voice_provider,
      display_language: b.display_language,
      spoken_language: b.spoken_language,
      auto_detect_language: b.auto_detect_language !== undefined ? Boolean(b.auto_detect_language) : undefined,
      continuous_mode: b.continuous_mode !== undefined ? Boolean(b.continuous_mode) : undefined,
      wake_word_enabled: b.wake_word_enabled !== undefined ? Boolean(b.wake_word_enabled) : undefined,
      voice_personality: b.voice_personality,
    });
    res.json({ status: 'updated', settings });
  });

  router.post('/api/voice/preview', async (req: Request, res: Response) => {
    const sid = getSessionId(req);
    const langMode = req.body?.spoken_language || req.body?.language;
    const defaultSample =
      langMode === 'ta'
        ? 'சரி! நான் மாயா. உங்களுக்கு இன்னைக்கு என்ன சமைக்கணும்?'
        : langMode === 'tanglish'
        ? 'Seri! Naan Maya. Inniku enna samaikka poringa?'
        : "Hi! I'm Maya, your Kitchen Mate assistant. What would you like to cook today?";
    const text = String(req.body?.text || defaultSample);
    const presetKey = req.body?.preset || req.body?.voice_preset;
    const result = await synthesizeMayaSpeech({
      sessionId: sid,
      text,
      presetKey,
      providerOverride: req.body?.provider || req.body?.voice_provider,
      speed: req.body?.speed !== undefined ? Number(req.body.speed) : undefined,
      pitch: req.body?.pitch,
      emotion: req.body?.emotion || 'warm',
      displayLanguage: req.body?.display_language,
      spokenLanguage: langMode,
      fullSpeech: true,
    });
    if (result.fallback_to_browser || !result.audioBuffer) {
      res.json({
        fallback_to_browser: true,
        text,
        tts_text: result.tts_text,
        tts_lang: result.tts_lang,
        spoken_text: result.spoken_text,
        script_converted: result.script_converted,
        recommended_gender: result.recommended_gender,
        recommended_rate: result.recommended_rate,
        recommended_pitch: result.recommended_pitch,
        emotion: result.emotion,
        provider: result.provider,
        latency_ms: result.latency_ms,
        reason: result.reason || 'provider_unavailable',
      });
      return;
    }
    res.setHeader('Content-Type', result.mimeType || 'audio/mpeg');
    res.setHeader('X-TTS-Provider', result.provider || 'omnivoice');
    res.setHeader('X-TTS-Lang', result.tts_lang);
    res.setHeader('X-TTS-Cache', result.cached ? 'HIT' : 'MISS');
    res.setHeader('X-TTS-Latency-Ms', String(result.latency_ms));
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(result.audioBuffer);
  });

  router.post('/api/voice/synthesize', async (req: Request, res: Response) => {
    const sid = getSessionId(req);
    const text = String(req.body?.text || '').trim();
    if (!text) {
      res.status(400).json({ error: 'Text is required' });
      return;
    }
    const presetKey = req.body?.preset || req.body?.voice_preset;
    const result = await synthesizeMayaSpeech({
      sessionId: sid,
      text,
      presetKey,
      providerOverride: req.body?.provider || req.body?.voice_provider,
      speed: req.body?.speed !== undefined ? Number(req.body.speed) : undefined,
      pitch: req.body?.pitch,
      emotion: req.body?.emotion,
      displayLanguage: req.body?.display_language,
      spokenLanguage: req.body?.spoken_language || req.body?.language,
      fullSpeech: Boolean(req.body?.full_speech),
    });
    if (result.fallback_to_browser || !result.audioBuffer) {
      res.json({
        fallback_to_browser: true,
        text,
        tts_text: result.tts_text,
        tts_lang: result.tts_lang,
        spoken_text: result.spoken_text,
        script_converted: result.script_converted,
        recommended_gender: result.recommended_gender,
        recommended_rate: result.recommended_rate,
        recommended_pitch: result.recommended_pitch,
        emotion: result.emotion,
        provider: result.provider,
        latency_ms: result.latency_ms,
        reason: result.reason || 'provider_unavailable',
      });
      return;
    }
    res.setHeader('Content-Type', result.mimeType || 'audio/mpeg');
    res.setHeader('X-TTS-Provider', result.provider || 'omnivoice');
    res.setHeader('X-TTS-Lang', result.tts_lang);
    res.setHeader('X-TTS-Cache', result.cached ? 'HIT' : 'MISS');
    res.setHeader('X-TTS-Latency-Ms', String(result.latency_ms));
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(result.audioBuffer);
  });

  router.post('/api/voice/synthesize/stream', async (req: Request, res: Response) => {
    const sid = getSessionId(req);
    const text = String(req.body?.text || '').trim();
    if (!text) {
      res.status(400).json({ error: 'Text is required' });
      return;
    }
    const result = await synthesizeMayaSpeechStream({
      sessionId: sid,
      text,
      presetKey: req.body?.preset || req.body?.voice_preset,
      providerOverride: req.body?.provider || req.body?.voice_provider,
      speed: req.body?.speed !== undefined ? Number(req.body.speed) : undefined,
      pitch: req.body?.pitch,
      emotion: req.body?.emotion,
      displayLanguage: req.body?.display_language,
      spokenLanguage: req.body?.spoken_language || req.body?.language,
      fullSpeech: Boolean(req.body?.full_speech),
    });

    if (result.streaming === true) {
      res.setHeader('Content-Type', result.mimeType || 'audio/mpeg');
      res.setHeader('X-TTS-Provider', result.provider);
      res.setHeader('X-TTS-Lang', result.tts_lang);
      res.setHeader('X-TTS-Streaming', 'true');
      res.setHeader('X-TTS-Latency-Ms', String(result.latency_ms));
      res.setHeader('Cache-Control', 'no-cache');
      const reader = result.streamResponse.body!.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value && !res.destroyed) {
            res.write(Buffer.from(value));
          } else if (res.destroyed) {
            await reader.cancel();
            break;
          }
        }
      } catch {
        // Client aborted stream cleanly
      } finally {
        if (!res.writableEnded) res.end();
      }
      return;
    }

    const buffered = result as Extract<typeof result, { streaming: false }>;
    if (buffered.fallback_to_browser || !buffered.audioBuffer) {
      res.json({
        fallback_to_browser: true,
        text,
        tts_text: buffered.tts_text,
        tts_lang: buffered.tts_lang,
        spoken_text: buffered.spoken_text,
        recommended_gender: buffered.recommended_gender,
        recommended_rate: buffered.recommended_rate,
        recommended_pitch: buffered.recommended_pitch,
        emotion: buffered.emotion,
        provider: buffered.provider,
        latency_ms: buffered.latency_ms,
        reason: buffered.reason || 'provider_unavailable',
      });
      return;
    }

    res.setHeader('Content-Type', buffered.mimeType || 'audio/mpeg');
    res.setHeader('X-TTS-Provider', buffered.provider);
    res.setHeader('X-TTS-Lang', buffered.tts_lang);
    res.setHeader('X-TTS-Streaming', 'false');
    res.setHeader('X-TTS-Cache', buffered.cached ? 'HIT' : 'MISS');
    res.setHeader('X-TTS-Latency-Ms', String(buffered.latency_ms));
    res.send(buffered.audioBuffer);
  });

  router.post(
    '/api/voice/transcribe',
    express.raw({ type: ['multipart/form-data', 'audio/*', 'application/octet-stream'], limit: '15mb' }),
    async (req: Request, res: Response) => {
      try {
        let audioBuffer: Buffer | null = null;
        let mimeType = 'audio/webm';
        const langHint = String(req.query.lang || 'en-IN');

        if (Buffer.isBuffer(req.body) && req.body.length > 0) {
          const ct = String(req.headers['content-type'] || '');
          if (ct.includes('multipart/form-data')) {
            const parsed = extractMultipartFile(req.body, ct);
            if (parsed) {
              audioBuffer = parsed.buffer;
              mimeType = parsed.mimeType;
            }
          } else {
            audioBuffer = req.body;
            mimeType = ct.split(';')[0] || 'audio/webm';
          }
        } else if (req.body && typeof req.body === 'object' && req.body.audio_base64) {
          const clean = String(req.body.audio_base64).replace(/^data:[^;]+;base64,/, '');
          audioBuffer = Buffer.from(clean, 'base64');
          mimeType = String(req.body.mime_type || 'audio/webm');
        }

        if (!audioBuffer || audioBuffer.length === 0) {
          res.status(400).json({ error: 'Audio payload required', text: '', success: false });
          return;
        }

        const out = await transcribeMayaAudio({ audioBuffer, mimeType, languageHint: langHint });
        res.json({ success: Boolean(out.text), text: out.text, provider: out.provider });
      } catch (err: any) {
        res.status(200).json({ success: false, text: '', error: err?.message || 'Transcription unavailable' });
      }
    }
  );

  // ── Voice Session, Context, Health, Vision & Super-Interact ────────────────
  router.post('/api/voice/session', (req: Request, res: Response) => {
    const sid = getSessionId(req);
    const user = store.ensureUserSession(sid, (newSid) => {
      if (!newSid.startsWith('user_')) inventoryService.seedDemoPantryItems(newSid);
    });
    const systemPrompt = buildMayaSystemPrompt(sid, getSessionActivePage(sid));
    const tools = getFunctionDeclarations();

    res.json({
      status: 'success',
      session_id: sid,
      token: 'maya_native_session',
      ws_url: '/ws/voice',
      model: MAYA_LIVE_MODEL,
      text_model: MAYA_TEXT_MODEL,
      live_supported: Boolean(getGeminiApiKey()),
      companion_name: user.buddy_name || 'Maya',
      companion_gender: user.buddy_gender || 'girl',
      system_prompt: systemPrompt,
      tools,
      sample_rate_input: 16000,
      sample_rate_output: 24000,
    });
  });

  router.get('/api/voice/context', (req: Request, res: Response) => {
    const sid = getSessionId(req);
    const user = store.ensureUserSession(sid, (newSid) => {
      if (!newSid.startsWith('user_')) inventoryService.seedDemoPantryItems(newSid);
    });
    const health = store.getOrCreateHealthProfile(sid);
    const pantry = inventoryService.getInventory(sid, null, 'active');
    const expiring = pantry.filter((i) => i.status === 'expired' || (i.days_left !== null && i.days_left <= 3));

    res.json({
      session_id: sid,
      companion_name: user.buddy_name || 'Maya',
      companion_gender: user.buddy_gender || 'girl',
      user_profile: { name: user.buddy_name, language: user.language, theme: user.theme },
      diet: health.diet,
      allergies: health.allergies,
      conditions: health.conditions,
      pantry_items: pantry,
      expiring_soon: expiring,
      total_pantry_count: pantry.length,
    });
  });

  router.get('/api/voice/health', async (_req: Request, res: Response) => {
    const ttsStatus = await getTtsProviderStatusAsync();
    const activeTts =
      ttsStatus.providers.find(
        (p) => p.id !== 'browser' && p.configured && !p.cooling_down && p.reachable !== false
      )?.id || 'browser';
    res.json({
      status: 'ok',
      mode: getGeminiApiKey() ? 'gemini-5-super-hybrid' : 'offline-deterministic-hybrid',
      engine: 'Kitchen Mate Maya 5.0 Native Super Engine',
      live_model: MAYA_LIVE_MODEL,
      text_model: MAYA_TEXT_MODEL,
      tts_model: (process.env.OMNIVOICE_MODEL || 'omnivoice').trim() || 'omnivoice',
      active_tts_provider: activeTts,
      tts_providers: ttsStatus.providers,
      tts_cache_entries: ttsStatus.cache_entries,
      languages: ['en', 'tanglish', 'ta'],
      gemini_api_key_configured: Boolean(getGeminiApiKey()),
      tool_count: MAYA_TOOLS_REGISTRY.length,
      supported_tools: MAYA_TOOLS_REGISTRY.map((t) => t.name),
    });
  });

  router.post('/api/voice/interact', async (req: Request, res: Response) => {
    const sid = getSessionId(req);
    const b = req.body || {};
    const spokenText = String(b.message || b.transcript || b.query || '').trim();
    if (!spokenText) {
      res.status(400).json({ error: 'Empty spoken audio input' });
      return;
    }
    const currentPage = String(b.current_page || '/assistant');
    const deep = Boolean(b.deep);

    try {
      const result = await processVoiceInteract({
        query: spokenText,
        sessionId: sid,
        currentPage,
        deep,
        displayLanguageOverride: b.display_language ? String(b.display_language) : undefined,
        spokenLanguageOverride: b.spoken_language ? String(b.spoken_language) : undefined,
      });
      res.json(result);
    } catch (err: any) {
      res.status(502).json({
        status: 'error',
        error: err?.message || 'Maya super-engine request failed',
      });
    }
  });

  router.post('/api/voice/vision', async (req: Request, res: Response) => {
    const sid = getSessionId(req);
    const b = req.body || {};
    const imageBase64 = String(b.image_base64 || b.image || '').trim();
    if (!imageBase64) {
      res.status(400).json({ error: 'image_base64 is required' });
      return;
    }
    try {
      const out = await analyzeVisionSnapshot({
        sessionId: sid,
        imageBase64,
        mimeType: String(b.mime_type || 'image/jpeg'),
        prompt: b.prompt ? String(b.prompt) : undefined,
      });
      res.json(out);
    } catch (err: any) {
      res.status(502).json({ error: err?.message || 'Vision analysis failed' });
    }
  });

  router.post('/api/voice/tool-call', async (req: Request, res: Response) => {
    const sid = getSessionId(req);
    const fnName = String(req.body?.name || '').trim();
    if (!fnName) {
      res.status(400).json({ error: 'Function name is required' });
      return;
    }
    const result = await executeMayaTool(fnName, req.body?.args || {}, sid);
    res.json({ name: fnName, response: result });
  });

  router.post('/api/voice/action-confirm', async (req: Request, res: Response) => {
    const sid = getSessionId(req);
    const actionType = String(req.body?.action || '');
    const choice = String(req.body?.choice || '').toLowerCase();
    if (choice !== 'yes' && choice !== 'no') {
      res.status(400).json({ success: false, error: 'Please choose yes or no.' });
      return;
    }

    if (choice === 'yes' && ['curd_alternative', 'find_alternative', 'substitute_ingredient'].includes(actionType)) {
      const out = await executeMayaTool('suggest_ingredient_substitute', { ingredient: req.body?.ingredient || 'curd' }, sid);
      res.json({ status: 'ok', success: out.success, message: out.message, action_result: out });
      return;
    }
    const out = await answerPendingAction(sid, actionType, choice === 'yes', req.body?.name, req.body?.request_id || '');
    res.status(out.success ? 200 : 409).json({ status: out.success ? 'ok' : 'error', success: out.success, message: out.message, action_result: out });
  });

  router.post('/api/voice/session/save', (req: Request, res: Response) => {
    const sid = getSessionId(req);
    const b = req.body || {};
    const saved = saveVoiceSessionRecord({
      sessionId: sid,
      companion: b.companion,
      startedAt: b.started_at,
      endedAt: b.ended_at,
      totalTurns: b.total_turns,
      durationSeconds: b.duration_seconds,
      transcripts: b.transcripts,
    });
    res.json({ status: 'saved', ...saved });
  });

  router.get('/api/voice/transcripts', (req: Request, res: Response) => {
    const sid = getSessionId(req);
    const transcripts = getVoiceTranscriptRows(sid);
    res.json({ session_id: sid, transcripts, count: transcripts.length });
  });

  // ── Streaming /api/chat & History ──────────────────────────────────────────
  router.post('/api/chat', async (req: Request, res: Response) => {
    const sid = getSessionId(req);
    const userMessage = String(req.body?.message || '').trim();
    if (!userMessage) {
      res.status(400).json({ error: 'Message cannot be empty' });
      return;
    }

    try {
      const out = await processVoiceInteract({
        query: userMessage,
        sessionId: sid,
        currentPage: String(req.body?.current_page || '/assistant'),
        deep: Boolean(req.body?.deep),
      });

      const finalText = out.response || "I'm right here with you in the kitchen!";
      if (out.intent !== 'PRIVATE_INPUT') saveChatExchange({
        sessionId: sid,
        userMessage,
        assistantMessage: finalText,
        intent: out.intent,
        sources: out.sources,
        richCard: out.rich_card,
      });

      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');

      const words = finalText.split(' ');
      for (let i = 0; i < words.length; i++) {
        const token = words[i] + (i < words.length - 1 ? ' ' : '');
        res.write(`data: ${JSON.stringify({ token, done: false })}\n\n`);
      }
      res.write(
        `data: ${JSON.stringify({
          token: '',
          done: true,
          full_text: out.display_text || finalText,
          display_text: out.display_text || finalText,
          spoken_text: out.spoken_text || finalText,
          tts_text: out.tts_text || finalText,
          tts_lang: out.tts_lang || 'en-IN',
          detected_language: out.detected_language || 'en',
          emotion: out.emotion || 'warm',
          latency_ms: out.latency_ms,
          intent: out.intent,
          engine: out.engine,
          sources: out.sources || [],
          rich_card: out.rich_card || null,
          ui_event: out.ui_event || null,
          ui_actions: out.ui_actions || [],
          live_actions: out.live_actions || [],
        })}\n\n`
      );
      res.end();
    } catch (err: any) {
      if (!res.headersSent) {
        res.status(502).json({ error: err?.message || 'Chat engine error' });
      } else {
        res.write(`data: ${JSON.stringify({ error: err?.message || 'Stream error', done: true })}\n\n`);
        res.end();
      }
    }
  });

  router.get('/api/chat/history', (req: Request, res: Response) => {
    const sid = getSessionId(req);
    res.json(getChatHistoryRows(sid));
  });

  // ── Kitchen Complaints ─────────────────────────────────────────────────────
  router.get('/api/complaints', (req: Request, res: Response) => {
    const sid = getSessionId(req);
    const status = req.query.status ? String(req.query.status) : undefined;
    const complaints = getComplaints(sid, status);
    res.json({ success: true, complaints, count: complaints.length });
  });

  router.post('/api/complaints', (req: Request, res: Response) => {
    const sid = getSessionId(req);
    const text = String(req.body?.complaint_text || req.body?.text || '').trim();
    if (!text) {
      res.status(400).json({ success: false, error: 'Complaint text required' });
      return;
    }
    const complaint = addComplaint(sid, text, req.body?.appliance || null, String(req.body?.urgency || 'normal'));
    res.json({ success: true, complaint });
  });

  router.post('/api/complaints/:complaintId/resolve', (req: Request, res: Response) => {
    const sid = getSessionId(req);
    const id = Number(req.params.complaintId);
    const ok = Number.isFinite(id) ? resolveComplaint(sid, id) : false;
    res.json({ success: ok, complaint_id: id });
  });

  // ── Diagnostics ────────────────────────────────────────────────────────────
  router.get('/api/system/health', async (req: Request, res: Response) => {
    const sid = getSessionId(req);
    const freeMemMb = Math.round(os.freemem() / (1024 * 1024));
    const totalMemMb = Math.round(os.totalmem() / (1024 * 1024));
    const ollamaCfg = getOllamaConfig();
    let ollamaOnline = false;
    let ollamaModels: string[] = [];
    if (ollamaCfg.enabled && process.env.KM_NO_LISTEN !== '1') {
      try {
        const resolved = await ollamaProvider.resolveModel(false);
        ollamaModels = resolved.installedModels || [];
        ollamaOnline = ollamaModels.length > 0;
      } catch {
        ollamaOnline = false;
      }
    }
    const activeModel = getGeminiApiKey()
      ? MAYA_TEXT_MODEL
      : ollamaOnline
      ? ollamaCfg.model
      : 'offline-deterministic';
    res.json({
      status: 'ok',
      ai_engine: {
        available: true,
        active_model: activeModel,
        live_model: MAYA_LIVE_MODEL,
        provider: getGeminiApiKey() ? 'gemini' : ollamaOnline ? 'ollama' : 'deterministic',
        free_ram_mb: freeMemMb,
        total_ram_mb: totalMemMb,
      },
      ollama: {
        online: ollamaOnline,
        active_model: activeModel,
        installed_models: ollamaModels.length ? ollamaModels : [MAYA_TEXT_MODEL, MAYA_LIVE_MODEL],
        free_ram_mb: freeMemMb,
      },
      hardware: {
        platform: os.platform(),
        cpus: os.cpus().length,
        free_ram_mb: freeMemMb,
      },
      preferences: getJarvisPreferences(sid),
    });
  });

  router.post('/api/ai/select-model', (req: Request, res: Response) => {
    const modelName = String(req.body?.model || req.body?.model_name || MAYA_TEXT_MODEL);
    res.json({
      status: 'ok',
      success: true,
      active_model: modelName,
      model_status: { available: true, active_model: modelName },
    });
  });

  return router;
}
