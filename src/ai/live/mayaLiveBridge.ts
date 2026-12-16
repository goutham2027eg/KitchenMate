import crypto from 'crypto';
import type { IncomingMessage, Server as HttpServer } from 'http';
import type { Duplex } from 'stream';
import { Modality } from '@google/genai';
import { WebSocket, WebSocketServer } from 'ws';
import { getLiveGeminiClient, MAYA_LIVE_MODEL } from '../../geminiClient.js';
import { verifySignedSessionCookie } from '../../security/sessionAuth.js';
import { memoryService } from '../memory/memoryService.js';
import { MAYA_TOOLS, mayaService } from '../../services/mayaService.js';

interface TicketEntry {
  sessionId: string;
  lang: string;
  pageContext: string;
  expiresAt: number;
}

const liveTickets = new Map<string, TicketEntry>();
const MAX_TICKETS = 2000;

export function issueLiveSessionTicket(sessionId: string, lang = 'en', pageContext = '/kitchen'): string {
  const now = Date.now();
  for (const [k, v] of liveTickets.entries()) {
    if (v.expiresAt <= now) liveTickets.delete(k);
  }
  if (liveTickets.size >= MAX_TICKETS) {
    const oldest = liveTickets.keys().next().value;
    if (oldest) liveTickets.delete(oldest);
  }
  const ticket = crypto.randomBytes(24).toString('base64url');
  liveTickets.set(ticket, {
    sessionId,
    lang: lang === 'ta' ? 'ta' : 'en',
    pageContext: String(pageContext || '/kitchen').slice(0, 120),
    expiresAt: now + 45_000,
  });
  return ticket;
}

function consumeLiveSessionTicket(ticket: string): TicketEntry | null {
  if (!ticket) return null;
  const entry = liveTickets.get(ticket);
  if (!entry) return null;
  liveTickets.delete(ticket);
  if (entry.expiresAt <= Date.now()) return null;
  return entry;
}

function parseCookies(cookieHeader?: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

function safeSend(ws: WebSocket, payload: Record<string, any>) {
  if (ws.readyState === WebSocket.OPEN) {
    try {
      ws.send(JSON.stringify(payload));
    } catch {}
  }
}

export function attachMayaLiveWebSocket(server: HttpServer) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 * 1024 });

  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    let urlObj: URL;
    try {
      urlObj = new URL(req.url || '/', 'http://localhost');
    } catch {
      return;
    }
    if (urlObj.pathname !== '/ws/maya-live') {
      return;
    }

    const ticket = urlObj.searchParams.get('ticket') || '';
    const ticketEntry = consumeLiveSessionTicket(ticket);

    let sessionId = ticketEntry?.sessionId || '';
    let lang = ticketEntry?.lang || (urlObj.searchParams.get('lang') === 'ta' ? 'ta' : 'en');
    let pageContext = ticketEntry?.pageContext || String(urlObj.searchParams.get('page') || '/kitchen').slice(0, 120);

    if (!sessionId) {
      const cookies = parseCookies(req.headers.cookie);
      const cookieSid = cookies.km_session_id;
      const verified = verifySignedSessionCookie(cookieSid);
      if (cookieSid && !verified.tampered && !verified.expiredOrRevoked && !verified.needsSetCookie) {
        sessionId = verified.sessionId;
      }
    }

    if (!sessionId) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      void handleLiveClientSocket(ws, { sessionId, lang, pageContext });
    });
  });

  return wss;
}

async function handleLiveClientSocket(
  ws: WebSocket,
  ctx: { sessionId: string; lang: string; pageContext: string }
) {
  const { sessionId, lang, pageContext } = ctx;
  const prefs = memoryService.getAiPreferences(sessionId);
  if (prefs.privacy_mode) {
    safeSend(ws, { type: 'error', message: 'Live Cloud Voice is disabled while Voice Privacy Mode is enabled.' });
    ws.close(1008, 'Privacy mode active');
    return;
  }

  const liveAi = getLiveGeminiClient();
  if (!liveAi) {
    safeSend(ws, { type: 'error', message: 'Live Gemini Voice requires GEMINI_API_KEY configuration.' });
    ws.close(1013, 'Live service unavailable');
    return;
  }

  let liveSession: any = null;
  let closed = false;
  let lastVideoAt = 0;

  const cleanup = () => {
    if (closed) return;
    closed = true;
    try {
      liveSession?.close?.();
    } catch {}
    liveSession = null;
    if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
      try {
        ws.close();
      } catch {}
    }
  };

  ws.on('close', cleanup);
  ws.on('error', cleanup);

  try {
    const systemInstruction = mayaService.buildLiveSystemInstruction(sessionId, lang, pageContext);
    liveSession = await liveAi.live.connect({
      model: MAYA_LIVE_MODEL,
      config: {
        responseModalities: [Modality.AUDIO],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: {
              voiceName: 'Aoede',
            },
          },
        },
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        tools: [{ functionDeclarations: MAYA_TOOLS }],
        systemInstruction,
      },
      callbacks: {
        onopen: () => {
          safeSend(ws, { type: 'ready', model: MAYA_LIVE_MODEL, voice: 'Aoede' });
        },
        onmessage: async (message: any) => {
          if (closed) return;
          const sc = message?.serverContent;
          if (sc?.interrupted) {
            safeSend(ws, { type: 'interrupted' });
          }
          if (sc?.inputTranscription?.text) {
            safeSend(ws, { type: 'input_transcript', text: sc.inputTranscription.text });
          }
          if (sc?.outputTranscription?.text) {
            safeSend(ws, { type: 'output_transcript', text: sc.outputTranscription.text });
          }
          if (Array.isArray(sc?.modelTurn?.parts)) {
            for (const part of sc.modelTurn.parts) {
              if (part?.inlineData?.data) {
                safeSend(ws, {
                  type: 'audio',
                  data: part.inlineData.data,
                  mimeType: part.inlineData.mimeType || 'audio/pcm;rate=24000',
                });
              }
            }
          }
          if (sc?.turnComplete) {
            safeSend(ws, { type: 'turn_complete' });
          }

          const calls = message?.toolCall?.functionCalls;
          if (Array.isArray(calls) && calls.length > 0 && liveSession) {
            const functionResponses: Array<{ id?: string; name?: string; response: { result: any } }> = [];
            for (const call of calls) {
              try {
                const { result, artifacts } = await mayaService.executeLiveToolCall(
                  sessionId,
                  call.name || '',
                  (call.args || {}) as Record<string, any>,
                  { lang, pageContext }
                );
                safeSend(ws, {
                  type: 'ui_bundle',
                  actions_executed: artifacts.actionsExecuted,
                  ui_actions: artifacts.uiActions,
                  navigate_to: artifacts.navigateTo,
                  rich_card: artifacts.richCard,
                  timer: artifacts.timer,
                  refresh_ui: artifacts.refreshUi,
                  suggestions: artifacts.suggestions,
                });
                functionResponses.push({
                  id: call.id,
                  name: call.name,
                  response: { result },
                });
              } catch (err) {
                functionResponses.push({
                  id: call.id,
                  name: call.name,
                  response: { result: { error: (err as Error)?.message || 'Tool execution error' } },
                });
              }
            }
            try {
              liveSession.sendToolResponse({ functionResponses });
            } catch {}
          }
        },
        onerror: (err: any) => {
          safeSend(ws, { type: 'error', message: err?.message || 'Live voice connection interrupted.' });
          cleanup();
        },
        onclose: () => {
          safeSend(ws, { type: 'closed' });
          cleanup();
        },
      },
    });
  } catch (err) {
    safeSend(ws, { type: 'error', message: (err as Error)?.message || 'Failed to start Gemini Live session.' });
    cleanup();
    return;
  }

  ws.on('message', (raw) => {
    if (closed || !liveSession) return;
    let msg: any;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (msg?.type === 'audio' && typeof msg.data === 'string' && msg.data.length > 0) {
      try {
        liveSession.sendRealtimeInput({
          audio: {
            data: msg.data,
            mimeType: 'audio/pcm;rate=16000',
          },
        });
      } catch {}
    } else if (msg?.type === 'video' && typeof msg.data === 'string' && msg.data.length > 0) {
      const now = Date.now();
      if (now - lastVideoAt >= 950) {
        lastVideoAt = now;
        const cleanB64 = msg.data.replace(/^data:image\/\w+;base64,/, '');
        try {
          liveSession.sendRealtimeInput({
            video: {
              data: cleanB64,
              mimeType: 'image/jpeg',
            },
          });
        } catch {}
      }
    } else if (msg?.type === 'text' && typeof msg.text === 'string' && msg.text.trim()) {
      try {
        liveSession.sendRealtimeInput({ text: msg.text.trim().slice(0, 1000) });
      } catch {}
    } else if (msg?.type === 'stop') {
      cleanup();
    }
  });
}
