import crypto from 'node:crypto';
import { detectPromptInjectionAttempt, sanitizeAiOutputText, sanitizeUntrustedInput, wrapUntrustedBlock } from '../../security/promptGuard.js';
import { inventoryService } from '../../services/inventoryService.js';
import { listCommandMetadata, MayaCommandContext } from '../../services/mayaCommandRegistry.js';
import { memoryService } from '../memory/memoryService.js';
import { aiProviderManager } from '../providers/providerManager.js';
import { AIChatOptions, AIMode, AIModePreference, AIProviderName } from '../types.js';
import { workflowEngine } from '../workflows/workflowEngine.js';
import { aiAuditLogger } from './auditLogger.js';
import { classifySpecialIntent, detectSpokenLanguage } from './intentClassifier.js';
import { autonomousPlanner, detectAutonomousGoal } from '../planner/autonomousPlanner.js';
import { buildVoiceDirective } from '../voice/voiceExpressionEngine.js';
import {
  buildToolPromptCatalog,
  executeNormalizedToolCalls,
  ExecutedToolOutcome,
  extractNormalizedToolCalls,
} from './toolCallAdapter.js';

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

  async resolveModeAndProvider(
    privacyMode = false,
    preferredMode: AIModePreference = 'auto'
  ): Promise<{
    aiMode: AIMode;
    aiProvider: AIProviderName;
  }> {
    const snap = await aiProviderManager.getHealthSnapshot(privacyMode, preferredMode);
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

    // 2b. Clean up pending workflow & autonomous plan state when user issues a stop command
    if (intent === 'STOP_MAYA') {
      const activeWfId = this.pendingWorkflowIds.get(params.sessionId);
      if (activeWfId) {
        workflowEngine.cancelWorkflow(params.sessionId, activeWfId);
        this.pendingWorkflowIds.delete(params.sessionId);
      }
      const activePlan = autonomousPlanner.getActivePlanForSession(params.sessionId);
      if (activePlan) {
        autonomousPlanner.cancelPlan(params.sessionId, activePlan.id);
      }
      return { handled: false, sanitizedText: cleanText, detectedLanguage };
    }

    // 2c. Resolve active autonomous plan controls (pause / resume / cancel / status / yes-no approval)
    const activePlan = autonomousPlanner.getActivePlanForSession(params.sessionId);
    if (activePlan) {
      const lower = cleanText.toLowerCase().trim();
      if (/\b(?:pause|hold)\s+(?:my\s+|the\s+)?plan\b/.test(lower)) {
        const res = autonomousPlanner.pausePlan(params.sessionId, activePlan.id);
        const msg = res.plan?.result_summary || res.error || 'Plan paused.';
        return {
          handled: true,
          sanitizedText: cleanText,
          detectedLanguage,
          response: {
            spoken_text: msg,
            display_text: msg,
            detected_intent: 'AUTONOMOUS_PLAN_PAUSED',
            selected_action: `plan:${activePlan.goal_type}`,
            plan: res.plan,
            action_result: { status: res.ok ? 'paused' : 'error', plan_state: res.plan?.state },
            language: detectedLanguage,
            detected_language: detectedLanguage,
            ai_mode: 'offline_deterministic',
            ai_provider: 'deterministic',
            state: 'IDLE',
          },
        };
      }
      if (/\b(?:resume|continue)\s+(?:my\s+|the\s+)?plan\b/.test(lower)) {
        const res = await autonomousPlanner.resumePlan(params.sessionId, activePlan.id);
        const msg = res.plan?.result_summary || res.error || 'Plan resumed.';
        return {
          handled: true,
          sanitizedText: cleanText,
          detectedLanguage,
          response: {
            spoken_text: msg,
            display_text: msg,
            detected_intent: 'AUTONOMOUS_PLAN_RESUMED',
            selected_action: `plan:${activePlan.goal_type}`,
            plan: res.plan,
            requires_confirmation: res.plan?.state === 'WAITING_FOR_CONFIRMATION',
            pending_prompt: res.plan?.pending_confirmation_prompt,
            action_result: { status: res.ok ? 'success' : 'error', plan_state: res.plan?.state },
            language: detectedLanguage,
            detected_language: detectedLanguage,
            ai_mode: 'offline_deterministic',
            ai_provider: 'deterministic',
            state: res.plan?.state === 'WAITING_FOR_CONFIRMATION' ? 'MAYA_SPEAKING' : 'IDLE',
          },
        };
      }
      if (/\b(?:cancel|abort|stop)\s+(?:my\s+|the\s+)?plan\b/.test(lower)) {
        const cancelled = autonomousPlanner.cancelPlan(params.sessionId, activePlan.id);
        const msg = cancelled?.result_summary || 'Plan cancelled.';
        return {
          handled: true,
          sanitizedText: cleanText,
          detectedLanguage,
          response: {
            spoken_text: msg,
            display_text: msg,
            detected_intent: 'AUTONOMOUS_PLAN_CANCELLED',
            selected_action: `plan:${activePlan.goal_type}`,
            plan: cancelled,
            action_result: { status: 'cancelled', plan_state: cancelled?.state },
            language: detectedLanguage,
            detected_language: detectedLanguage,
            ai_mode: 'offline_deterministic',
            ai_provider: 'deterministic',
            state: 'IDLE',
          },
        };
      }
      if (activePlan.state === 'WAITING_FOR_CONFIRMATION') {
        const wordCount = lower.trim().split(/\s+/).filter(Boolean).length;
        const isExplicitYes =
          /(?:^|\s)(?:yes|yep|yeah|sure|confirm|proceed|ok|okay|ஆம்|சரி|sari)(?:$|\s|[.,!?])/.test(lower) ||
          (wordCount <= 4 &&
            /(?:^|\s)(?:save|add)(?:$|\s|[.,!?])/.test(lower) &&
            !/\b(?:pantry|cart|timer|routine|kg|litres?|ml|grams?)\b/i.test(lower));
        if (isExplicitYes) {
          const confirmRes = await autonomousPlanner.confirmPendingStep(params.sessionId, activePlan.id, 'yes');
          const donePlan = confirmRes.plan;
          const summary = confirmRes.error || donePlan?.result_summary || 'Autonomous plan updated.';
          return {
            handled: true,
            sanitizedText: cleanText,
            detectedLanguage,
            response: {
              spoken_text: summary,
              display_text: summary,
              detected_intent: confirmRes.ok ? 'AUTONOMOUS_PLAN_CONFIRMED' : 'AUTONOMOUS_PLAN_EXPIRED',
              selected_action: `plan:${donePlan?.goal_type || 'unknown'}`,
              plan: donePlan,
              refresh_ui: confirmRes.ok,
              action_result: { status: confirmRes.ok ? 'success' : 'error', plan_state: donePlan?.state },
              language: detectedLanguage,
              detected_language: detectedLanguage,
              ai_mode: 'offline_deterministic',
              ai_provider: 'deterministic',
              state: 'IDLE',
            },
          };
        }
        const isExplicitNo =
          /(?:^|\s)(?:no|nope|skip|cancel|nevermind|இல்லை|வேண்டாம்|vendaam)(?:$|\s|[.,!?])/.test(lower) ||
          (wordCount <= 3 && /(?:^|\s)stop(?:$|\s|[.,!?])/.test(lower));
        if (isExplicitNo) {
          const skipRes = await autonomousPlanner.confirmPendingStep(params.sessionId, activePlan.id, 'no');
          const donePlan = skipRes.plan;
          const summary = skipRes.error || donePlan?.result_summary || 'Skipped shopping list update and completed plan.';
          return {
            handled: true,
            sanitizedText: cleanText,
            detectedLanguage,
            response: {
              spoken_text: summary,
              display_text: summary,
              detected_intent: 'AUTONOMOUS_PLAN_STEP_SKIPPED',
              selected_action: `plan:${donePlan?.goal_type || 'unknown'}`,
              plan: donePlan,
              action_result: { status: 'success', plan_state: donePlan?.state },
              language: detectedLanguage,
              detected_language: detectedLanguage,
              ai_mode: 'offline_deterministic',
              ai_provider: 'deterministic',
              state: 'IDLE',
            },
          };
        }
      }
    }

    // 2d. High-Level Autonomous Goal Recognition (e.g., "Manage my kitchen for this week")
    const detectedGoal = detectAutonomousGoal(cleanText);
    if (detectedGoal) {
      const plan = await autonomousPlanner.startPlan({
        sessionId: params.sessionId,
        goal: cleanText,
        goalType: detectedGoal,
      });
      return {
        handled: true,
        sanitizedText: cleanText,
        detectedLanguage,
        response: {
          spoken_text: plan.result_summary,
          display_text: plan.result_summary,
          requires_confirmation: plan.state === 'WAITING_FOR_CONFIRMATION',
          pending_prompt: plan.pending_confirmation_prompt,
          plan,
          detected_intent: 'AUTONOMOUS_GOAL_PLAN',
          selected_action: `plan:${plan.goal_type}`,
          action_result: {
            status: plan.state === 'WAITING_FOR_CONFIRMATION' ? 'confirmation_required' : plan.state === 'COMPLETED' ? 'success' : 'error',
            plan_state: plan.state,
            progress_pct: plan.progress_pct,
          },
          suggestions:
            plan.state === 'WAITING_FOR_CONFIRMATION'
              ? ['Yes, proceed', 'Skip cart update', 'Cancel plan']
              : ['Show my shopping list', "What's expiring soon?", 'Show meal plan'],
          language: detectedLanguage,
          detected_language: detectedLanguage,
          ai_mode: 'offline_deterministic',
          ai_provider: 'deterministic',
          state: plan.state === 'WAITING_FOR_CONFIRMATION' ? 'MAYA_SPEAKING' : 'IDLE',
        },
      };
    }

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

  /**
   * Unified cross-provider intelligence execution for Gemini, Groq, and Ollama.
   * Normalizes native tool calls and application-side JSON tool envelopes and
   * executes ONLY validated commands through mayaCommandRegistry.
   */
  async executeNormalizedHybridTurn(params: {
    sessionId: string;
    userText: string;
    lang: string;
    pageContext: string;
    privacyMode: boolean;
    preferredMode: AIModePreference;
    memoryContext: string;
    recentHistory?: Array<{ user: string; maya: string }>;
    cmdCtx: MayaCommandContext;
    onToken?: (delta: string) => void;
  }): Promise<{
    handled: boolean;
    text: string | null;
    activeMode: AIMode;
    activeProvider: AIProviderName;
    model?: string;
    fallbackUsed: boolean;
    fallbackReason?: string;
    toolOutcomes: ExecutedToolOutcome[];
    rejectedTools: string[];
    groundingSources: Array<{ title: string; uri: string }>;
    metrics?: {
      loadMs?: number;
      promptEvalMs?: number;
      evalMs?: number;
      promptTokens?: number;
      evalTokens?: number;
      tokensPerSec?: number;
    };
  }> {
    const tTurn0 = Date.now();
    const needsTools =
      /\b(?:add|remove|delete|consume|deduct|clear|reset|open|navigate|go\s+to|switch|set\s+(?:a\s+)?timer|mark|buy|shop|check\s+(?:my|the)|show\s+(?:my|the)|what(?:'s|\s+is|\s+are)\s+(?:in\s+)?my|how\s+many|my\s+(?:pantry|kitchen|cart|fridge|items|inventory|spending|budget|meal\s+plan)|பட்டியல்|கார்ட்|டைமர்)\b/i.test(
        params.userText
      );

    const safeMemoryBlock =
      params.memoryContext && params.memoryContext !== 'None recorded'
        ? wrapUntrustedBlock('user_memory_context', params.memoryContext)
        : '';
    const activeItems = inventoryService.getInventory(params.sessionId, null, 'active');
    const pantryBrief =
      activeItems.length > 0
        ? activeItems
            .slice(0, 8)
            .map((i) => `${i.name} (${i.quantity} ${i.unit})`)
            .join(', ')
        : 'Empty pantry';
    const safePantryBlock = needsTools || activeItems.length > 0 ? wrapUntrustedBlock('pantry_snapshot', pantryBrief) : '';

    const systemParts = [
      `You are Maya, a warm, friendly kitchen voice assistant (page: ${params.pageContext}).`,
      `Reply concisely in 1-2 short natural conversational sentences (plain spoken text, Indian Rupees ₹, no markdown or bullet lists). Language preference: ${params.lang === 'ta' ? 'Natural Indian Tamil (தமிழ்) or Tamil-English matching the user' : 'Natural Indian English (or Tamil-English if user mixes Tamil)'}. Never translate or rewrite the user's language unnecessarily.`,
      'Never invent pantry items, quantities, or prices. Never repeat the user prompt back.',
    ];
    if (safeMemoryBlock) systemParts.push(safeMemoryBlock);
    if (safePantryBlock) systemParts.push(safePantryBlock);
    if (needsTools) systemParts.push(buildToolPromptCatalog(16));
    const systemInstruction = systemParts.join('\n\n');

    const messages: AIChatOptions['messages'] = [];
    for (const h of (params.recentHistory || []).slice(-2)) {
      if (h.user) messages.push({ role: 'user', content: h.user });
      if (h.maya) messages.push({ role: 'assistant', content: h.maya });
    }
    messages.push({ role: 'user', content: params.userText });

    const tools = needsTools
      ? listCommandMetadata().map((m) => ({
          name: m.id,
          description: m.description,
        }))
      : [];

    let hybrid: Awaited<ReturnType<AiOrchestrator['runHybridLlm']>>;
    if (
      params.onToken &&
      !needsTools &&
      params.preferredMode !== 'offline_deterministic' &&
      (params.preferredMode === 'local_ollama' || params.privacyMode || params.preferredMode === 'auto')
    ) {
      try {
        const { ollamaProvider } = await import('../providers/ollamaProvider.js');
        if (await ollamaProvider.isAvailable(false)) {
          const safeMessages = messages.map((m) =>
            m.role === 'user' ? { ...m, content: wrapUntrustedBlock('user_query', m.content) } : m
          );
          const streamRes = await ollamaProvider.chatStream(
            {
              privacyMode: params.privacyMode,
              preferredMode: params.preferredMode,
              systemInstruction,
              messages: safeMessages,
              tools: [],
              maxTokens: 140,
              numCtx: 4096,
              temperature: 0.35,
            },
            params.onToken
          );
          hybrid = {
            result: streamRes,
            activeMode: 'local_ollama',
            activeProvider: 'ollama',
            errors: [],
          };
        } else {
          hybrid = await this.runHybridLlm({
            privacyMode: params.privacyMode,
            preferredMode: params.preferredMode,
            systemInstruction,
            messages,
            tools,
            maxTokens: 140,
            numCtx: 4096,
          });
        }
      } catch {
        hybrid = await this.runHybridLlm({
          privacyMode: params.privacyMode,
          preferredMode: params.preferredMode,
          systemInstruction,
          messages,
          tools,
          maxTokens: 140,
          numCtx: 4096,
        });
      }
    } else {
      hybrid = await this.runHybridLlm({
        privacyMode: params.privacyMode,
        preferredMode: params.preferredMode,
        systemInstruction,
        messages,
        tools,
        maxTokens: needsTools ? 180 : 140,
        numCtx: 4096,
      });
    }

    if (!hybrid.result) {
      return {
        handled: false,
        text: null,
        activeMode: hybrid.activeMode,
        activeProvider: hybrid.activeProvider,
        fallbackUsed: hybrid.errors.length > 0,
        fallbackReason: hybrid.errors.join('; ') || undefined,
        toolOutcomes: [],
        rejectedTools: [],
        groundingSources: [],
      };
    }

    const extracted = extractNormalizedToolCalls(hybrid.result.text, hybrid.result.toolCalls);

    if (extracted.rejectedTools.length > 0) {
      aiAuditLogger.logToolExecution({
        sessionId: params.sessionId,
        toolName: extracted.rejectedTools.join(','),
        args: { source: 'normalized_tool_adapter' },
        status: 'BLOCKED',
        provider: hybrid.activeProvider,
        aiMode: hybrid.activeMode,
        durationMs: hybrid.result.latencyMs,
        errorMessage: `Blocked unregistered tool call(s): ${extracted.rejectedTools.join(', ')}`,
      });
    }

    const toolOutcomes =
      extracted.toolCalls.length > 0
        ? await executeNormalizedToolCalls(extracted.toolCalls, params.cmdCtx)
        : [];

    let finalText = extracted.cleanReplyText || '';
    if (toolOutcomes.length > 0) {
      const firstErr = toolOutcomes.find((o) => o.status === 'error');
      if (!finalText) {
        if (firstErr && toolOutcomes.every((o) => o.status === 'error')) {
          finalText = firstErr.error || 'Could not complete that kitchen action.';
        } else if (params.cmdCtx.artifacts.pendingPrompt) {
          finalText = params.cmdCtx.artifacts.pendingPrompt;
        } else if (params.cmdCtx.artifacts.actionsExecuted.length > 0) {
          finalText = `Done: ${params.cmdCtx.artifacts.actionsExecuted.join(', ')}.`;
        } else {
          finalText = 'Completed your kitchen request.';
        }
      }
    } else if (!finalText && extracted.rejectedTools.length > 0) {
      finalText = 'That action is not supported in Kitchen Mate. Ask me about your pantry, expiry dates, recipes, or shopping list.';
    }

    const normText = (s: string) =>
      String(s || '')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s]/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if (finalText && toolOutcomes.length === 0 && normText(finalText) === normText(params.userText)) {
      finalText = '';
    }

    return {
      handled: Boolean(finalText || toolOutcomes.length > 0),
      text: finalText || null,
      activeMode: hybrid.activeMode,
      activeProvider: hybrid.activeProvider,
      model: hybrid.result.model,
      fallbackUsed: hybrid.result.fallbackUsed || hybrid.errors.length > 0,
      fallbackReason: hybrid.result.fallbackReason || (hybrid.errors.join('; ') || undefined),
      toolOutcomes,
      rejectedTools: extracted.rejectedTools,
      groundingSources: hybrid.result.groundingSources || [],
      metrics: hybrid.result.metrics || { evalMs: Date.now() - tTurn0 },
    };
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
    const requestId = String(out.requestId || `req_${crypto.randomBytes(6).toString('hex')}`);
    const userTranscript = sanitizeUntrustedInput(String(params.userText || ''), 1500);
    const normalizedTranscript = userTranscript
      .replace(/^(?:hey\s+maya|hey\s+maia|hey\s+miya|hai\s+maya|hi\s+maya|ok\s+maya|maya|maia|ஹே\s*மாயா|ஹை\s*மாயா|மாயா)[,:\s.!?]*/i, '')
      .trim() || userTranscript;

    const normalizeCompare = (s: string) =>
      String(s || '')
        .toLowerCase()
        .replace(/^(?:hey\s+maya|hey\s+maia|maya|ஹே\s*மாயா|மாயா)[,:\s.!?]*/i, '')
        .replace(/[^\p{L}\p{N}\s]/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim();

    if (out.spoken_text) out.spoken_text = sanitizeAiOutputText(out.spoken_text);
    if (out.display_text) out.display_text = sanitizeAiOutputText(out.display_text);

    // Anti-echo & empty-response guard: never return userTranscript or empty fallback as Maya's response
    const userNorm = normalizeCompare(userTranscript);
    const spokenNorm = normalizeCompare(out.spoken_text || out.display_text || '');
    const isEmptyResp = !String(out.spoken_text || out.display_text || '').trim() && !out.silent_tts;
    const isEchoResp = Boolean(userNorm && spokenNorm && userNorm === spokenNorm && out.detected_intent !== 'APP_REPEAT');

    if (isEmptyResp || isEchoResp) {
      const safeFallback =
        out.language === 'ta'
          ? 'மன்னிக்கவும், தெளிவான பதில் உருவாக்க முடியவில்லை. தயவுசெய்து மீண்டும் முயற்சிக்கவும்.'
          : "Sorry, I couldn't generate a proper answer for that. Please try asking again.";
      out.spoken_text = safeFallback;
      out.display_text = safeFallback;
    }

    if (!out.spoken_text && out.display_text) out.spoken_text = out.display_text;
    if (!out.display_text && out.spoken_text) out.display_text = out.spoken_text;

    if (!out.ai_mode) out.ai_mode = params.aiMode;
    if (!out.ai_provider) out.ai_provider = params.aiProvider;
    out.memory_count = memoryService.listMemories(params.sessionId).length;

    // Phase 3 strict separated response contract (alongside legacy spoken_text / display_text fields)
    out.requestId = requestId;
    out.userTranscript = userTranscript;
    out.normalizedTranscript = normalizedTranscript;
    out.intentResult = {
      intent: String(out.action === 'NAVIGATE_PAGE' ? 'NAVIGATE_PAGE' : (out.detected_intent || 'UNKNOWN')),
      ...(out.action === 'NAVIGATE_PAGE' ? { legacyIntent: String(out.detected_intent || 'NAVIGATE') } : {}),
      language: String(out.detected_language || out.language || 'en'),
      selected_action: String(out.selected_action || 'none'),
      status: String(out.action_result?.status || 'success'),
    };
    out.aiResponse = out.ai_response ?? (out.ai_mode === 'local_ollama' || out.ai_mode === 'online_cloud' ? out.display_text : null);
    out.mayaResponse = String(out.display_text || out.spoken_text || '');
    out.speechOutput = out.silent_tts ? '' : String(out.spoken_text || out.display_text || '');
    if (out.speechOutput) {
      out.voice_profile = buildVoiceDirective({
        text: out.speechOutput,
        languageHint: out.intentResult.language,
        intent: out.intentResult.intent,
        status: out.intentResult.status,
      });
    }

    if (process.env.NODE_ENV !== 'production' && process.env.KM_NO_LISTEN !== '1') {
      console.debug('[MayaPipeline:Backend]', {
        requestId,
        selectedProvider: out.ai_provider,
        aiMode: out.ai_mode,
        intent: out.intentResult.intent,
        durationMs: params.durationMs,
        hasSpeechOutput: Boolean(out.speechOutput),
      });
    }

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
