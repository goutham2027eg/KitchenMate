import {
  AIChatOptions,
  AIChatResult,
  AIHealthSnapshot,
  AIMode,
  AIModePreference,
  AIProviderName,
  ProviderCircuitStatus,
} from '../types.js';
import { geminiProvider } from './geminiProvider.js';
import { groqProvider } from './groqProvider.js';
import { ollamaProvider } from './ollamaProvider.js';

interface CircuitState {
  failures: number;
  openUntil: number | null;
  lastError: string | null;
  lastLatencyMs: number | null;
}

const CIRCUIT_FAILURE_THRESHOLD = 3;
const CIRCUIT_COOLDOWN_MS = 60_000;

class AIProviderManager {
  private circuits = new Map<AIProviderName, CircuitState>();

  private testHooks: {
    geminiChat?: (opts: AIChatOptions) => Promise<AIChatResult>;
    groqChat?: (opts: AIChatOptions) => Promise<AIChatResult>;
    ollamaChat?: (opts: AIChatOptions) => Promise<AIChatResult>;
    ollamaAvailable?: () => Promise<boolean>;
  } = {};

  setTestHooks(hooks: typeof this.testHooks) {
    this.testHooks = hooks;
  }

  resetCircuits() {
    this.circuits.clear();
    ollamaProvider.resetHealthCache();
  }

  private getCircuit(provider: AIProviderName): CircuitState {
    let st = this.circuits.get(provider);
    if (!st) {
      st = { failures: 0, openUntil: null, lastError: null, lastLatencyMs: null };
      this.circuits.set(provider, st);
    }
    if (st.openUntil && Date.now() >= st.openUntil) {
      // Half-open recovery probe allowed once cooldown expires
      st.openUntil = null;
      st.failures = Math.max(0, CIRCUIT_FAILURE_THRESHOLD - 1);
    }
    return st;
  }

  isCircuitOpen(provider: AIProviderName): boolean {
    const st = this.getCircuit(provider);
    return Boolean(st.openUntil && Date.now() < st.openUntil);
  }

  recordExternalSuccess(provider: AIProviderName, latencyMs: number) {
    this.recordSuccess(provider, latencyMs);
  }

  recordExternalFailure(provider: AIProviderName, err: unknown) {
    this.recordFailure(provider, err);
  }

  private recordSuccess(provider: AIProviderName, latencyMs: number) {
    const st = this.getCircuit(provider);
    st.failures = 0;
    st.openUntil = null;
    st.lastError = null;
    st.lastLatencyMs = latencyMs;
  }

  private recordFailure(provider: AIProviderName, err: unknown) {
    const st = this.getCircuit(provider);
    const msg = err instanceof Error ? err.message : String(err || 'Provider failure');
    st.failures += 1;
    st.lastError = msg.slice(0, 200);
    // Open circuit immediately on explicit rate limits or after threshold consecutive failures
    if (msg.includes('429') || st.failures >= CIRCUIT_FAILURE_THRESHOLD) {
      st.openUntil = Date.now() + CIRCUIT_COOLDOWN_MS;
    }
  }

  private async runWithBoundedRetry(
    provider: AIProviderName,
    fn: () => Promise<AIChatResult>,
    maxRetries = 1
  ): Promise<AIChatResult> {
    let lastErr: unknown;
    const attempts = Math.min(2, Math.max(1, maxRetries + 1));
    for (let i = 0; i < attempts; i++) {
      try {
        const res = await fn();
        this.recordSuccess(provider, res.latencyMs);
        return res;
      } catch (err) {
        lastErr = err;
        const msg = err instanceof Error ? err.message : String(err);
        // Never retry rate limits or missing-key configuration errors
        if (msg.includes('429') || msg.includes('not configured')) {
          break;
        }
      }
    }
    this.recordFailure(provider, lastErr);
    throw lastErr;
  }

  canUseGemini(privacyMode = false, preferredMode: AIModePreference = 'auto'): boolean {
    if (privacyMode) return false;
    if (preferredMode === 'offline_deterministic' || preferredMode === 'local_ollama') return false;
    const configured = Boolean(this.testHooks.geminiChat) || geminiProvider.isConfigured();
    return configured && !this.isCircuitOpen('gemini');
  }

  async getHealthSnapshot(
    privacyMode = false,
    preferredMode: AIModePreference = 'auto'
  ): Promise<AIHealthSnapshot> {
    const geminiConfigured = Boolean(this.testHooks.geminiChat) || geminiProvider.isConfigured();
    const groqConfigured = Boolean(this.testHooks.groqChat) || groqProvider.isConfigured();
    const forceOllamaProbe = preferredMode === 'local_ollama';
    const ollamaAvail = this.testHooks.ollamaAvailable
      ? await this.testHooks.ollamaAvailable()
      : await ollamaProvider.isAvailable(forceOllamaProbe);

    const buildStatus = (
      provider: AIProviderName,
      configured: boolean,
      available: boolean
    ): ProviderCircuitStatus => {
      const st = this.getCircuit(provider);
      const open = Boolean(st.openUntil && Date.now() < st.openUntil);
      return {
        provider,
        configured,
        available: available && !open,
        circuitState: open ? 'OPEN' : 'CLOSED',
        consecutiveFailures: st.failures,
        openUntil: st.openUntil,
        lastError: st.lastError,
        lastLatencyMs: st.lastLatencyMs,
      };
    };

    const allowCloud = !privacyMode && (preferredMode === 'auto' || preferredMode === 'online_cloud');
    const allowOllama = preferredMode !== 'offline_deterministic';

    const gStatus = buildStatus('gemini', geminiConfigured, geminiConfigured && allowCloud);
    const qStatus = buildStatus('groq', groqConfigured, groqConfigured && allowCloud);
    const oStatus = buildStatus('ollama', true, ollamaAvail && allowOllama);
    const dStatus = buildStatus('deterministic', true, true);

    let activeMode: AIMode = 'offline_deterministic';
    let activeProvider: AIProviderName = 'deterministic';

    if (preferredMode === 'offline_deterministic') {
      activeMode = 'offline_deterministic';
      activeProvider = 'deterministic';
    } else if (allowCloud && gStatus.available) {
      activeMode = 'online_cloud';
      activeProvider = 'gemini';
    } else if (allowCloud && qStatus.available) {
      activeMode = 'online_cloud';
      activeProvider = 'groq';
    } else if (allowOllama && oStatus.available) {
      activeMode = 'local_ollama';
      activeProvider = 'ollama';
    }

    return {
      activeMode,
      activeProvider,
      privacyModeSupported: true,
      providers: [gStatus, qStatus, oStatus, dStatus],
      checkedAt: new Date().toISOString(),
    };
  }

  /**
   * Automatic Hybrid Fallback Chain honoring privacyMode & preferredMode:
   * Online Cloud (Gemini -> Groq) -> Local Ollama -> Deterministic Fallback signal (null)
   */
  async executeChat(opts: AIChatOptions): Promise<{
    result: AIChatResult | null;
    activeMode: AIMode;
    activeProvider: AIProviderName;
    errors: string[];
  }> {
    const errors: string[] = [];
    const maxRetries = Math.min(1, Math.max(0, opts.maxRetries ?? 1));
    const preferredMode: AIModePreference = opts.preferredMode || 'auto';

    if (preferredMode === 'offline_deterministic') {
      return {
        result: null,
        activeMode: 'offline_deterministic',
        activeProvider: 'deterministic',
        errors,
      };
    }

    const allowCloud = !opts.privacyMode && (preferredMode === 'auto' || preferredMode === 'online_cloud');

    if (allowCloud) {
      // 1. Primary Cloud Provider: Gemini
      const canGemini = (Boolean(this.testHooks.geminiChat) || geminiProvider.isConfigured()) && !this.isCircuitOpen('gemini');
      if (canGemini) {
        try {
          const fn = () =>
            this.testHooks.geminiChat ? this.testHooks.geminiChat(opts) : geminiProvider.chat(opts);
          const result = await this.runWithBoundedRetry('gemini', fn, maxRetries);
          return { result, activeMode: 'online_cloud', activeProvider: 'gemini', errors };
        } catch (err) {
          errors.push(`gemini: ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      // 2. Secondary Cloud Provider: Groq
      const canGroq = (Boolean(this.testHooks.groqChat) || groqProvider.isConfigured()) && !this.isCircuitOpen('groq');
      if (canGroq) {
        try {
          const fn = () =>
            this.testHooks.groqChat ? this.testHooks.groqChat(opts) : groqProvider.chat(opts);
          const result = await this.runWithBoundedRetry('groq', fn, maxRetries);
          result.fallbackUsed = errors.length > 0;
          result.fallbackReason = errors[0];
          return { result, activeMode: 'online_cloud', activeProvider: 'groq', errors };
        } catch (err) {
          errors.push(`groq: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }

    // 3. Offline Local Inference: Ollama (never receives raw external cloud calls)
    const allowOllama = preferredMode === 'auto' || preferredMode === 'local_ollama' || (preferredMode === 'online_cloud' && errors.length > 0);
    if (allowOllama) {
      const ollamaAvail = this.testHooks.ollamaAvailable
        ? await this.testHooks.ollamaAvailable()
        : await ollamaProvider.isAvailable(preferredMode === 'local_ollama');
      if (ollamaAvail && !this.isCircuitOpen('ollama')) {
        try {
          const fn = () =>
            this.testHooks.ollamaChat ? this.testHooks.ollamaChat(opts) : ollamaProvider.chat(opts);
          const result = await this.runWithBoundedRetry('ollama', fn, 0);
          result.fallbackUsed = errors.length > 0;
          result.fallbackReason = errors.join('; ') || undefined;
          return { result, activeMode: 'local_ollama', activeProvider: 'ollama', errors };
        } catch (err) {
          errors.push(`ollama: ${err instanceof Error ? err.message : String(err)}`);
        }
      } else if (preferredMode === 'local_ollama') {
        errors.push(
          this.isCircuitOpen('ollama')
            ? 'ollama: circuit temporarily open after repeated failures'
            : 'ollama: local service unavailable or configured model missing'
        );
      }
    }

    // 4. Deterministic Rule Engine Fallback (always available)
    return {
      result: null,
      activeMode: 'offline_deterministic',
      activeProvider: 'deterministic',
      errors,
    };
  }
}

export const aiProviderManager = new AIProviderManager();
