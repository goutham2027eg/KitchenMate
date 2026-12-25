import { memoryService } from '../ai/memory/memoryService.js';
import { Behavior, InteractionStatus, LiveServerMessage, Modality, ThinkingLevel } from '@google/genai';
import type { WebSocket } from 'ws';
import { getLiveGeminiClient, MAYA_LIVE_MODEL } from '../geminiClient.js';
import { store } from '../store.js';
import { inventoryService } from '../services/inventoryService.js';
import { buildMayaSystemPrompt, processVoiceInteract } from './mayaSuperEngine.js';
import { executeMayaTool, getFunctionDeclarations, getUserVoiceSettings, VOICE_PRESETS } from './mayaTools.js';

export function handleNativeVoiceWebSocket(clientWs: WebSocket, sessionId: string) {
  const user = store.ensureUserSession(sessionId, (sid) => {
    if (!sid.startsWith('user_')) inventoryService.seedDemoPantryItems(sid);
  });
  const companionName = user.buddy_name || 'Maya';
  const liveAi = memoryService.getAiPreferences(sessionId).privacy_mode ? null : getLiveGeminiClient();
  let liveSession: any = null;
  let connectingLive = false;
  let closed = false;
  let activeTurnGeneration = 0;

  const safeSend = (payload: any) => {
    if (clientWs.readyState === 1) {
      try {
        clientWs.send(JSON.stringify(payload));
      } catch {}
    }
  };

  safeSend({
    type: 'connection_ready',
    session_id: sessionId,
    companion_name: companionName,
    live_supported: Boolean(liveAi),
    model: MAYA_LIVE_MODEL,
    message: `Connected to ${companionName}'s Live Duplex channel.`,
  });

  async function ensureLiveSession(deep = false): Promise<any> {
    if (closed) return null;
    if (liveSession) return liveSession;
    if (connectingLive || !liveAi) return null;
    connectingLive = true;

    try {
      const voiceCfg = getUserVoiceSettings(sessionId);
      const preset = VOICE_PRESETS.find((p) => p.key === voiceCfg.voice_preset) || VOICE_PRESETS[0];
      const liveVoiceName = preset?.gender === 'boy' ? 'Puck' : 'Aoede';
      const fnDecls = getFunctionDeclarations().slice(0, 24).map((fn) => ({
        name: fn.name,
        description: fn.description,
        behavior: Behavior.NON_BLOCKING,
        parameters: fn.parameters as any,
      }));

      const config: any = {
        responseModalities: [Modality.AUDIO],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName: liveVoiceName },
          },
        },
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        proactivity: { proactiveAudio: true, proactiveVideo: true },
        systemInstruction: buildMayaSystemPrompt(sessionId),
        tools: [{ functionDeclarations: fnDecls }],
      };
      if (deep) {
        config.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
      }

      const session = await liveAi.live.connect({
        model: MAYA_LIVE_MODEL,
        config,
        callbacks: {
          onopen: () => {
            safeSend({ type: 'live_ready', model: MAYA_LIVE_MODEL, voice: liveVoiceName });
          },
          onmessage: async (message: LiveServerMessage) => {
            if (closed) return;
            const content = message.serverContent;

            if (content?.inputTranscription?.text) {
              safeSend({ type: 'input_transcript', text: content.inputTranscription.text });
            }
            if (content?.outputTranscription?.text) {
              safeSend({ type: 'output_transcript', text: content.outputTranscription.text });
            }

            for (const part of content?.modelTurn?.parts ?? []) {
              if (part.inlineData?.data) {
                safeSend({
                  type: 'audio',
                  data: part.inlineData.data,
                  mimeType: part.inlineData.mimeType || 'audio/pcm;rate=24000',
                });
              }
            }

            if (content?.interrupted) {
              safeSend({ type: 'interrupted', reason: 'barge_in' });
            }

            if (content?.interactionStatus === InteractionStatus.IN_PROGRESS) {
              safeSend({ type: 'live_status', status: 'thinking' });
            } else if (content?.interactionStatus === InteractionStatus.IDLE || content?.turnComplete) {
              safeSend({ type: 'live_status', status: 'idle' });
            }

            const toolCalls = message.toolCall?.functionCalls ?? [];
            if (toolCalls.length > 0) {
              const responses: Array<{ id?: string; name?: string; response: Record<string, any> }> = [];
              for (const call of toolCalls) {
                const fnName = String(call.name || '');
                const fnArgs = (call.args && typeof call.args === 'object') ? call.args : {};
                const outcome = await executeMayaTool(fnName, fnArgs, sessionId);
                safeSend({
                  type: 'tool_result',
                  name: fnName,
                  result: outcome,
                });
                if (outcome.ui_event) {
                  safeSend({ type: 'ui_event', ui_event: outcome.ui_event });
                }
                responses.push({
                  id: call.id,
                  name: fnName,
                  response: { output: outcome },
                });
              }
              try {
                session.sendToolResponse({ functionResponses: responses });
              } catch {}
            }
          },
          onerror: (err: any) => {
            safeSend({ type: 'live_error', error: err?.message || 'Live session error' });
          },
          onclose: () => {
            liveSession = null;
            if (!closed) safeSend({ type: 'live_closed' });
          },
        },
      });

      liveSession = session;
      return session;
    } catch (err: any) {
      safeSend({ type: 'live_error', error: err?.message || 'Failed to connect Gemini Live' });
      return null;
    } finally {
      connectingLive = false;
    }
  }

  clientWs.on('message', async (rawData) => {
    if (liveAi && memoryService.getAiPreferences(sessionId).privacy_mode) {
      clientWs.close(1008, 'Privacy mode enabled');
      return;
    }
    try {
      const msg = JSON.parse(rawData.toString());
      const type = String(msg?.type || '').toLowerCase();

      if (type === 'tool_call') {
        const fnName = String(msg.name || '');
        const outcome = await executeMayaTool(fnName, msg.args || {}, sessionId);
        safeSend({ type: 'tool_result', name: fnName, result: outcome });
        if (outcome.ui_event) safeSend({ type: 'ui_event', ui_event: outcome.ui_event });
        return;
      }

      if (type === 'start_live') {
        if (!liveAi) {
          safeSend({
            type: 'live_unavailable',
            reason: 'Configure GEMINI_API_KEY in environment secrets for live bidirectional audio & camera streaming.',
          });
          return;
        }
        await ensureLiveSession(Boolean(msg.deep));
        return;
      }

      if (type === 'stop_live') {
        if (liveSession) {
          try {
            liveSession.close();
          } catch {}
          liveSession = null;
        }
        safeSend({ type: 'live_closed' });
        return;
      }

      if (type === 'audio' && msg.data) {
        const s = await ensureLiveSession(false);
        if (s) {
          s.sendRealtimeInput({
            audio: { data: String(msg.data), mimeType: String(msg.mimeType || 'audio/pcm;rate=16000') },
          });
        }
        return;
      }

      if (type === 'video' && msg.data) {
        const s = await ensureLiveSession(false);
        if (s) {
          s.sendRealtimeInput({
            video: { data: String(msg.data), mimeType: String(msg.mimeType || 'image/jpeg') },
          });
        }
        return;
      }

      if (type === 'context_update' && msg.page) {
        if (liveSession && typeof liveSession.sendContextUpdate === 'function') {
          try {
            liveSession.sendContextUpdate({
              systemInstruction: buildMayaSystemPrompt(sessionId, String(msg.page)),
            });
          } catch {}
        }
        return;
      }

      if (type === 'cancel_turn' || type === 'interrupt' || type === 'barge_in') {
        activeTurnGeneration += 1;
        if (liveSession) {
          try {
            liveSession.sendClientContent({ turnComplete: false });
          } catch {}
        }
        safeSend({ type: 'interrupted', reason: 'client_interrupt' });
        return;
      }

      if (type === 'text' && msg.text) {
        const cleanText = String(msg.text).trim();
        const turnGen = ++activeTurnGeneration;
        if (liveSession && !msg.deep) {
          liveSession.sendClientContent({
            turns: [{ role: 'user', parts: [{ text: cleanText }] }],
            turnComplete: true,
          });
        } else {
          const out = await processVoiceInteract({
            query: cleanText,
            sessionId,
            currentPage: msg.page || '/assistant',
            deep: Boolean(msg.deep),
            displayLanguageOverride: msg.display_language ? String(msg.display_language) : undefined,
            spokenLanguageOverride: msg.spoken_language ? String(msg.spoken_language) : undefined,
          });
          if (closed || turnGen !== activeTurnGeneration) {
            return;
          }
          safeSend({
            type: 'assistant_reply',
            ...(msg.request_id !== undefined ? { request_id: msg.request_id } : {}),
            ...out,
          });
        }
        return;
      }
    } catch (err: any) {
      safeSend({ type: 'error', error: err?.message || 'Malformed WebSocket message' });
    }
  });

  clientWs.on('close', () => {
    closed = true;
    if (liveSession) {
      try {
        liveSession.close();
      } catch {}
      liveSession = null;
    }
  });
}
