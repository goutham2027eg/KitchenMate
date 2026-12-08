export type AIMode = 'online_cloud' | 'local_ollama' | 'offline_deterministic';

export type AIModePreference = 'auto' | AIMode;

export type AIProviderName = 'gemini' | 'groq' | 'ollama' | 'deterministic';

export type AIThinkingLevel = 'LOW' | 'MEDIUM' | 'HIGH';

export interface AIToolSpec {
  name: string;
  description: string;
  parametersSchema?: Record<string, any>;
}

export interface AIToolCall {
  id?: string;
  name: string;
  args: Record<string, any>;
}

export interface AIGroundingSource {
  title: string;
  uri: string;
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
  preferredMode?: AIModePreference;
  thinkingLevel?: AIThinkingLevel;
  enableGoogleSearch?: boolean;
  temperature?: number;
  maxTokens?: number;
  numCtx?: number;
  jsonMode?: boolean;
}

export interface AIChatResult {
  provider: AIProviderName;
  mode: AIMode;
  model: string;
  text: string;
  toolCalls: AIToolCall[];
  groundingSources?: AIGroundingSource[];
  latencyMs: number;
  fallbackUsed: boolean;
  fallbackReason?: string;
  metrics?: {
    loadMs?: number;
    promptEvalMs?: number;
    evalMs?: number;
    promptTokens?: number;
    evalTokens?: number;
    tokensPerSec?: number;
  };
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
  | 'PAUSED'
  | 'WAITING_FOR_CONFIRMATION'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELLED';

export type PlanTaskPriority = 'critical' | 'high' | 'normal' | 'low';

export type PlanTaskStatus =
  | 'pending'
  | 'running'
  | 'completed'
  | 'skipped'
  | 'failed'
  | 'cancelled'
  | 'awaiting_approval';

export type AutonomousGoalType =
  | 'weekly_kitchen_management'
  | 'zero_waste_rescue_plan'
  | 'pantry_restock_optimization'
  | 'budget_and_meal_optimization';

export interface AutonomousPlanStep {
  id: string;
  title: string;
  commandId: string;
  args: Record<string, any>;
  dependsOn: string[];
  priority: PlanTaskPriority;
  permission: 'read' | 'write' | 'sensitive' | 'ui_control';
  status: PlanTaskStatus;
  startedAt?: string;
  completedAt?: string;
  durationMs?: number;
  summary?: string;
  error?: string;
  verified?: boolean;
}

export interface AutonomousPlanBudget {
  maxSteps: number;
  maxDurationMs: number;
  maxWrites: number;
  stepsExecuted: number;
  writesExecuted: number;
  elapsedMs: number;
}

export interface AutonomousPlan {
  id: string;
  session_id: string;
  goal: string;
  goal_type: AutonomousGoalType;
  state: WorkflowExecutionState;
  progress_pct: number;
  budget: AutonomousPlanBudget;
  steps: AutonomousPlanStep[];
  pending_approval_step_id?: string;
  pending_confirmation_prompt?: string;
  proposed_cart_items?: string[];
  result_summary: string;
  verification_summary?: string;
  error_message?: string;
  expires_at?: string;
  created_at: string;
  updated_at: string;
}

export type MemoryCategory =
  | 'language'
  | 'favorite_recipe'
  | 'food_preference'
  | 'shopping_preference'
  | 'budget'
  | 'frequent_product'
  | 'unit_preference'
  | 'interaction_preference';
