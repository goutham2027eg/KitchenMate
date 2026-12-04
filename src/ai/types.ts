export type AIMode = 'online_cloud' | 'local_ollama' | 'offline_deterministic';

export type AIProviderName = 'gemini' | 'groq' | 'ollama' | 'deterministic';

export interface AIToolSpec {
  name: string;
  description: string;
  parametersSchema?: Record<string, any>;
}

export interface AIToolCall {
  name: string;
  args: Record<string, any>;
}

export interface AIMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
  imageBase64?: string | null;
}

export interface AIChatOptions {
  systemInstruction?: string;
  messages: AIMessage[];
  tools?: AIToolSpec[];
  timeoutMs?: number;
  maxRetries?: number;
  privacyMode?: boolean;
  temperature?: number;
  jsonMode?: boolean;
}

export interface AIChatResult {
  provider: AIProviderName;
  mode: AIMode;
  model: string;
  text: string;
  toolCalls: AIToolCall[];
  latencyMs: number;
  fallbackUsed: boolean;
  fallbackReason?: string;
}

export interface ProviderCircuitStatus {
  provider: AIProviderName;
  configured: boolean;
  available: boolean;
  circuitState: 'CLOSED' | 'OPEN';
  consecutiveFailures: number;
  openUntil: number | null;
  lastError: string | null;
  lastLatencyMs: number | null;
}

export interface AIHealthSnapshot {
  activeMode: AIMode;
  activeProvider: AIProviderName;
  privacyModeSupported: boolean;
  providers: ProviderCircuitStatus[];
  checkedAt: string;
}

export type WorkflowExecutionState =
  | 'PENDING'
  | 'RUNNING'
  | 'WAITING_FOR_CONFIRMATION'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELLED';

export type MemoryCategory =
  | 'language'
  | 'favorite_recipe'
  | 'food_preference'
  | 'shopping_preference'
  | 'budget'
  | 'frequent_product'
  | 'unit_preference'
  | 'interaction_preference';
