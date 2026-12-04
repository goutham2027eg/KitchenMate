import { detectPromptInjectionAttempt, sanitizeAiOutputText, sanitizeUntrustedInput, wrapUntrustedBlock } from '../../security/promptGuard.js';
import { inventoryService } from '../../services/inventoryService.js';
import { memoryService } from '../memory/memoryService.js';
import { aiProviderManager } from '../providers/providerManager.js';
import { AIChatOptions, AIMode, AIProviderName } from '../types.js';
import { workflowEngine } from '../workflows/workflowEngine.js';
import { aiAuditLogger } from './auditLogger.js';
import { classifySpecialIntent, detectSpokenLanguage } from './intentClassifier.js';

export interface OrchestratedPreResult {
  handled: boolean;
  response?: Record<string, any>;
  sanitizedText: string;
  detectedLanguage: 'en' | 'ta';
  activeWorkflowId?: string;
}

class AiOrchestrator {
  private pendingWorkflowIds = new Map<string, string>();

  getPendingWorkflowId(sessionId: string): string | null {
    return this.pendingWorkflowIds.get(sessionId) || null;
  }

  setPendingWorkflowId(sessionId: string, wfId: string | null) {
    if (!wfId) this.pendingWorkflowIds.delete(sessionId);
    else {
      if (this.pendingWorkflowIds.size > 400) {
        const first = this.pendingWorkflowIds.keys().next().value;
        if (first) this.pendingWorkflowIds.delete(first);
      }
      this.pendingWorkflowIds.set(sessionId, wfId);
    }
  }

  async resolveModeAndProvider(privacyMode = false): Promise<{
    aiMode: AIMode;
    aiProvider: AIProviderName;
  }> {
    const snap = await aiProviderManager.getHealthSnapshot(privacyMode);
    return { aiMode: snap.activeMode, aiProvider: snap.activeProvider };
  }

  async handleSpecialFlows(params: {
    sessionId: string;
    rawText: string;
    fallbackLang: string;
    privacyMode: boolean;
    onRequestConfirmation: (actionType: string, actionParams: Record<string, any>, prompt: string, lang: 'en' | 'ta') => void;
  }): Promise<OrchestratedPreResult> {
    const cleanText = sanitizeUntrustedInput(params.rawText, 1500);
    const detectedLanguage = detectSpokenLanguage(cleanText, params.fallbackLang);

    // 1. Prompt injection defense on untrusted user utterances
    const inj = detectPromptInjectionAttempt(cleanText);
    if (inj.suspicious) {
      const msg =
        detectedLanguage === 'ta'
          ? 'பாதுகாப்பு காரணங்களுக்காக இந்த கட்டளை தடுக்கப்பட்டது. சமையலறை தொடர்பான உதவியை கேளுங்கள்.'
          : 'For security reasons, that instruction cannot be executed. Ask me about your pantry, recipes, shopping list, or settings.';
      aiAuditLogger.logMessage({
        sessionId: params.sessionId,
        role: 'user',
        content: cleanText,
        intent: 'SECURITY_BLOCKED',
      });
      aiAuditLogger.logToolExecution({
        sessionId: params.sessionId,
        toolName: 'prompt_guard',
        args: { reasons: inj.reasons },
        status: 'BLOCKED',
        provider: 'deterministic',
        aiMode: 'offline_deterministic',
        durationMs: 0,
        errorMessage: `Blocked prompt injection attempt: ${inj.reasons.join(', ')}`,
      });
      return {
        handled: true,
        sanitizedText: cleanText,
        detectedLanguage,
        response: {
          spoken_text: msg,
          display_text: msg,
          detected_intent: 'SECURITY_BLOCKED',
          selected_action: 'prompt_guard',
          action_result: { status: 'blocked', reasons: inj.reasons },
          language: detectedLanguage,
          detected_language: detectedLanguage,
          ai_mode: 'offline_deterministic',
          ai_provider: 'deterministic',
          security_notice: 'Prompt injection attempt blocked safely.',
          state: 'IDLE',
        },
      };
    }

    // 2. Pending workflow confirmation resolution (yes / no / cancel)
    const pendingWfId = this.pendingWorkflowIds.get(params.sessionId);
    if (pendingWfId) {
      const wf = workflowEngine.getForSession(params.sessionId, pendingWfId);
      const lower = cleanText.toLowerCase();
      if (wf && wf.state === 'WAITING_FOR_CONFIRMATION') {
        if (/(?:^|\s)(?:yes|yep|yeah|sure|confirm|proceed|ok|okay|save|add|ஆம்|சரி|sari)(?:$|\s|[.,!?])/.test(lower)) {
          const confirmRes = workflowEngine.confirmWorkflow(params.sessionId, pendingWfId, 'yes');
          this.pendingWorkflowIds.delete(params.sessionId);
          const doneWf = confirmRes.workflow;
          const summary = confirmRes.error || doneWf?.result_summary || 'Workflow processed.';
          return {
            handled: true,
            sanitizedText: cleanText,
            detectedLanguage,
            response: {
              spoken_text: summary,
              display_text: summary,
              detected_intent: confirmRes.ok ? 'WORKFLOW_CONFIRMED' : 'WORKFLOW_EXPIRED',
              selected_action: `workflow:${doneWf?.type || 'unknown'}`,
              action_result: { status: confirmRes.ok ? 'success' : 'error', workflow_state: doneWf?.state },
              workflow: doneWf,
              refresh_ui: confirmRes.ok,
              language: detectedLanguage,
              detected_language: detectedLanguage,
              ai_mode: 'offline_deterministic',
              ai_provider: 'deterministic',
              state: 'IDLE',
            },
          };
        }
        if (/(?:^|\s)(?:no|nope|cancel|stop|nevermind|இல்லை|வேண்டாம்|vendaam)(?:$|\s|[.,!?])/.test(lower)) {
          const cancelRes = workflowEngine.confirmWorkflow(params.sessionId, pendingWfId, 'no');
          this.pendingWorkflowIds.delete(params.sessionId);
          const cancelledWf = cancelRes.workflow;
          const summary = cancelRes.error || cancelledWf?.result_summary || 'Workflow cancelled.';
          return {
            handled: true,
            sanitizedText: cleanText,
            detectedLanguage,
            response: {
              spoken_text: summary,
              display_text: summary,
              detected_intent: 'WORKFLOW_CANCELLED',
              selected_action: `workflow:${cancelledWf?.type || 'unknown'}`,
              action_result: { status: 'cancelled', workflow_state: cancelledWf?.state },
              workflow: cancelledWf,
              language: detectedLanguage,
              detected_language: detectedLanguage,
              ai_mode: 'offline_deterministic',
              ai_provider: 'deterministic',
              state: 'IDLE',
            },
          };
        }
      } else {
        this.pendingWorkflowIds.delete(params.sessionId);
      }
    }

    const intent = classifySpecialIntent(cleanText);

    // 3. Batch Delete All Expired Products -> Always preview count + ask confirmation
    if (intent === 'BATCH_DELETE_EXPIRED') {
      const active = inventoryService.getInventory(params.sessionId, null, 'active');
      const expired = active.filter((i) => i.status === 'expired');
      if (expired.length === 0) {
        const msg = 'Good news! You have zero expired products in your pantry right now.';
        return {
          handled: true,
          sanitizedText: cleanText,
          detectedLanguage,
          response: {
            spoken_text: msg,
            display_text: msg,
            detected_intent: 'BATCH_DELETE_EXPIRED',
            selected_action: 'batch_delete_expired_pantry',
            action_result: { status: 'success', count: 0 },
            language: detectedLanguage,
            detected_language: detectedLanguage,
            ai_mode: 'offline_deterministic',
            ai_provider: 'deterministic',
            state: 'IDLE',
          },
        };
      }
      const names = expired.map((e) => e.name);
      const ids = expired.map((e) => e.id);
      const prompt = `I found ${expired.length} expired product${expired.length > 1 ? 's' : ''} (${names.slice(0, 5).join(', ')}). Do you want me to delete all ${expired.length}?`;
      params.onRequestConfirmation('BATCH_DELETE_EXPIRED_CONFIRM', { ids, names }, prompt, detectedLanguage);
      aiAuditLogger.createConfirmationRecord({
        sessionId: params.sessionId,
        actionType: 'BATCH_DELETE_EXPIRED_CONFIRM',
        params: { ids, names },
        prompt,
      });
      return {
        handled: true,
        sanitizedText: cleanText,
        detectedLanguage,
        response: {
          spoken_text: prompt,
          display_text: prompt,
          requires_confirmation: true,
          pending_prompt: prompt,
          detected_intent: 'BATCH_DELETE_EXPIRED_CONFIRM',
          selected_action: 'batch_delete_expired_pantry',
          action_result: { status: 'confirmation_required', count: expired.length },
          language: detectedLanguage,
          detected_language: detectedLanguage,
          ai_mode: 'offline_deterministic',
          ai_provider: 'deterministic',
          state: 'MAYA_SPEAKING',
        },
      };
    }

    // 4. Multi-step Automation Workflows
    if (intent === 'WORKFLOW_FRIDGE_RESCUE' || intent === 'WORKFLOW_WEEKLY_SHOPPING' || intent === 'WORKFLOW_BUDGET_FORECAST') {
      const wfType =
        intent === 'WORKFLOW_FRIDGE_RESCUE'
          ? 'fridge_expiry_rescue'
          : intent === 'WORKFLOW_WEEKLY_SHOPPING'
          ? 'weekly_shopping_prep'
          : 'grocery_budget_analysis';
      const wf = await workflowEngine.startWorkflow(params.sessionId, wfType);
      if (wf.state === 'WAITING_FOR_CONFIRMATION') {
        this.pendingWorkflowIds.set(params.sessionId, wf.id);
      }
      return {
        handled: true,
        sanitizedText: cleanText,
        detectedLanguage,
        response: {
          spoken_text: wf.result_summary,
          display_text: wf.result_summary,
          requires_confirmation: wf.state === 'WAITING_FOR_CONFIRMATION',
          pending_prompt: wf.pending_confirmation_prompt,
          workflow: wf,
          detected_intent: intent,
          selected_action: `workflow:${wf.type}`,
          action_result: { status: wf.state === 'WAITING_FOR_CONFIRMATION' ? 'confirmation_required' : 'success', workflow_state: wf.state },
          language: detectedLanguage,
          detected_language: detectedLanguage,
          ai_mode: 'offline_deterministic',
          ai_provider: 'deterministic',
          state: wf.state === 'WAITING_FOR_CONFIRMATION' ? 'MAYA_SPEAKING' : 'IDLE',
        },
      };
    }

    // 5. Personal AI Memory Commands
    if (intent === 'MEMORY_SAVE') {
      const extracted = cleanText
        .replace(/^(?:hey\s+maya|maya)[,:\s]*/i, '')
        .replace(/^(?:remember\s+(?:that\s+)?|save\s+preference\s*:?|note\s+that\s+i\s+prefer\s*)/i, '')
        .trim();
      if (!extracted) {
        const ask = 'What preference would you like me to remember?';
        return {
          handled: true,
          sanitizedText: cleanText,
          detectedLanguage,
          response: {
            spoken_text: ask,
            display_text: ask,
            detected_intent: 'MEMORY_SAVE',
            selected_action: 'memory_save',
            language: detectedLanguage,
            detected_language: detectedLanguage,
            ai_mode: 'offline_deterministic',
            ai_provider: 'deterministic',
            state: 'IDLE',
          },
        };
      }
      try {
        const category = /budget|₹|rupee|cost/i.test(extracted)
          ? 'budget'
          : /shop|store|dmart|bigbasket|zepto|blinkit/i.test(extracted)
          ? 'shopping_preference'
          : /recipe|dish|cook/i.test(extracted)
          ? 'favorite_recipe'
          : /kg|litre|liter|gram|pack|unit/i.test(extracted)
          ? 'unit_preference'
          : 'food_preference';
        const keySlug = extracted.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 48) || 'preference';
        const rec = memoryService.upsertMemory({
          sessionId: params.sessionId,
          category,
          key: keySlug,
          value: extracted,
          source: 'voice_or_chat',
        });
        const msg = `Got it. I saved "${rec.mem_value}" to your personal kitchen memory under ${rec.category.replace('_', ' ')}.`;
        return {
          handled: true,
          sanitizedText: cleanText,
          detectedLanguage,
          response: {
            spoken_text: msg,
            display_text: msg,
            detected_intent: 'MEMORY_SAVE',
            selected_action: 'memory_save',
            memory_record: rec,
            action_result: { status: 'success' },
            language: detectedLanguage,
            detected_language: detectedLanguage,
            ai_mode: 'offline_deterministic',
            ai_provider: 'deterministic',
            state: 'IDLE',
          },
        };
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : 'Unable to store that preference.';
        return {
          handled: true,
          sanitizedText: cleanText,
          detectedLanguage,
          response: {
            spoken_text: errMsg,
            display_text: errMsg,
            detected_intent: 'MEMORY_REJECTED',
            selected_action: 'memory_save',
            action_result: { status: 'error' },
            language: detectedLanguage,
            detected_language: detectedLanguage,
            ai_mode: 'offline_deterministic',
            ai_provider: 'deterministic',
            state: 'IDLE',
          },
        };
      }
    }

    if (intent === 'MEMORY_LIST') {
      const memories = memoryService.listMemories(params.sessionId);
      const msg =
        memories.length > 0
          ? `I remember ${memories.length} personal preference${memories.length > 1 ? 's' : ''}: ${memories
              .slice(0, 5)
              .map((m) => m.mem_value)
              .join('; ')}.`
          : 'You have no saved personal AI memories yet. Tell me "Remember that I prefer oat milk" anytime.';
      return {
        handled: true,
        sanitizedText: cleanText,
        detectedLanguage,
        response: {
          spoken_text: msg,
          display_text: msg,
          detected_intent: 'MEMORY_LIST',
          selected_action: 'memory_list',
          memories,
          action_result: { status: 'success', count: memories.length },
          language: detectedLanguage,
          detected_language: detectedLanguage,
          ai_mode: 'offline_deterministic',
          ai_provider: 'deterministic',
          state: 'IDLE',
        },
      };
    }

    return { handled: false, sanitizedText: cleanText, detectedLanguage };
  }

  async runHybridLlm(opts: AIChatOptions) {
    const safeMessages = opts.messages.map((m) =>
      m.role === 'user'
        ? { ...m, content: wrapUntrustedBlock('user_query', m.content) }
        : m
    );
    return aiProviderManager.executeChat({
      ...opts,
      messages: safeMessages,
    });
  }

  finalizeResponse(params: {
    sessionId: string;
    userText: string;
    response: Record<string, any>;
    aiMode: AIMode;
    aiProvider: AIProviderName;
    durationMs: number;
  }): Record<string, any> {
    const out = { ...params.response };
    if (out.spoken_text) out.spoken_text = sanitizeAiOutputText(out.spoken_text);
    if (out.display_text) out.display_text = sanitizeAiOutputText(out.display_text);
    if (!out.ai_mode) out.ai_mode = params.aiMode;
    if (!out.ai_provider) out.ai_provider = params.aiProvider;
    out.memory_count = memoryService.listMemories(params.sessionId).length;

    try {
      aiAuditLogger.logMessage({
        sessionId: params.sessionId,
        role: 'user',
        content: params.userText,
        intent: out.detected_intent,
        provider: out.ai_provider,
        aiMode: out.ai_mode,
      });
      aiAuditLogger.logMessage({
        sessionId: params.sessionId,
        role: 'assistant',
        content: out.display_text || out.spoken_text || '',
        intent: out.detected_intent,
        provider: out.ai_provider,
        aiMode: out.ai_mode,
      });
      if (out.selected_action && out.selected_action !== 'none') {
        aiAuditLogger.logToolExecution({
          sessionId: params.sessionId,
          toolName: String(out.selected_action),
          args: { intent: out.detected_intent },
          status: String(out.action_result?.status || 'success'),
          provider: out.ai_provider,
          aiMode: out.ai_mode,
          durationMs: params.durationMs,
        });
      }
    } catch {
      // Non-fatal audit logging guard
    }

    return out;
  }
}

export const aiOrchestrator = new AiOrchestrator();
