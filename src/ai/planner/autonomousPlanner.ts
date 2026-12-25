import crypto from 'crypto';
import { sqliteClient } from '../../db/sqliteClient.js';
import { sanitizeUntrustedInput } from '../../security/promptGuard.js';
import { inventoryService } from '../../services/inventoryService.js';
import { insightsService } from '../../services/insightsService.js';
import { mealPlanService } from '../../services/mealPlanService.js';
import { recipeService } from '../../services/recipeService.js';
import { addCartItem, getCartItems, replenishmentService } from '../../services/replenishmentService.js';
import { store } from '../../store.js';

export type PlannerUserRole = 'owner' | 'member' | 'guest';

const PLANNER_COMMAND_META: ReadonlyMap<string, { permission: 'read' | 'write' | 'sensitive' }> = new Map([
  ['get_pantry_inventory', { permission: 'read' }],
  ['get_expiring_and_use_first', { permission: 'read' }],
  ['get_rescue_surplus', { permission: 'read' }],
  ['get_recipes_or_rescue', { permission: 'read' }],
  ['get_food_waste_analytics', { permission: 'read' }],
  ['get_shopping_recommendations', { permission: 'read' }],
  ['add_to_cart', { permission: 'write' }],
  ['get_smart_cart', { permission: 'read' }],
  ['get_price_and_insights', { permission: 'read' }],
  ['get_meal_plan', { permission: 'read' }],
  ['clear_shopping_cart', { permission: 'sensitive' }],
  ['delete_inventory_item', { permission: 'sensitive' }],
]);

async function executePlannerCommand(
  commandId: string,
  args: Record<string, any>,
  sessionId: string
): Promise<any> {
  switch (commandId) {
    case 'get_pantry_inventory': {
      const rawStatus = String(args?.status || 'active');
      const status = (['active', 'consumed', 'discarded'].includes(rawStatus)
        ? rawStatus
        : 'active') as 'active' | 'consumed' | 'discarded';
      const items = inventoryService.getInventory(sessionId, null, status);
      return { count: items.length, items };
    }
    case 'get_expiring_and_use_first': {
      const uf = inventoryService.getUseFirstItems(sessionId);
      const urgent = Array.isArray(uf.urgent) ? uf.urgent : [];
      const expired = Array.isArray(uf.expired) ? uf.expired : [];
      return {
        urgent,
        expired,
        chosen_count: urgent.length,
        chosen_names: urgent.map((i: any) => i.name),
        urgent_count: urgent.length,
        expired_count: expired.length,
      };
    }
    case 'get_rescue_surplus': {
      const active = inventoryService.getInventory(sessionId, null, 'active');
      const suitable = active.filter(
        (i: any) => i.status !== 'expired' && i.days_left !== null && i.days_left !== undefined && i.days_left <= 3
      );
      return { suitable_count: suitable.length, suitable_items: suitable };
    }
    case 'get_recipes_or_rescue': {
      const matched = recipeService.matchRecipesForUser(sessionId);
      return { top_recipes: matched.slice(0, 5) };
    }
    case 'get_food_waste_analytics': {
      const insights = insightsService.getInsights(sessionId, 'all');
      return {
        waste_count: insights.kpis.waste_count,
        waste_cost: insights.kpis.waste_cost,
        food_saved_count: insights.kpis.food_saved_count,
        efficiency_pct: insights.kpis.efficiency_pct,
      };
    }
    case 'get_shopping_recommendations': {
      const recommendations = replenishmentService.getLowStockSuggestions(sessionId);
      return { recommended_count: recommendations.length, recommendations };
    }
    case 'add_to_cart': {
      const rawItems = Array.isArray(args?.items) ? args.items : [];
      const added: any[] = [];
      for (const entry of rawItems) {
        const name = String(entry?.name || '').trim();
        if (!name) continue;
        added.push(
          addCartItem({
            sessionId,
            name,
            quantity: Number(entry?.quantity || 1) || 1,
            unit: String(entry?.unit || 'pack'),
            origin: 'autonomous_plan',
          })
        );
      }
      return { added_count: added.length, added };
    }
    case 'get_smart_cart': {
      const items = getCartItems(sessionId);
      const budget = replenishmentService.getBudgetSummary(sessionId);
      return { items_count: items.length, items, budget };
    }
    case 'get_price_and_insights': {
      const insights = insightsService.getInsights(sessionId, 'all');
      return {
        ...insights,
        spending: { current_month_spending: insights.cart_budget?.summary?.total_cost ?? 0 },
      };
    }
    case 'get_meal_plan': {
      const plan = mealPlanService.getMealPlan(sessionId);
      const todayIdx = (new Date().getDay() + 6) % 7;
      const today = Array.isArray(plan?.days) ? plan.days[todayIdx] || plan.days[0] : null;
      return { plan, today };
    }
    default:
      return { error: `Unsupported planner command '${commandId}'.` };
  }
}
import { notificationEventService } from '../../notifications/NotificationEventService.js';
import { memoryService } from '../memory/memoryService.js';
import { aiAuditLogger } from '../orchestrator/auditLogger.js';
import { proactiveEngine } from '../proactive/proactiveEngine.js';
import {
  AutonomousGoalType,
  AutonomousPlan,
  AutonomousPlanBudget,
  AutonomousPlanStep,
  PlanTaskPriority,
} from '../types.js';

const PLAN_CONFIRM_TTL_MS = 10 * 60 * 1000;
const DEFAULT_MAX_STEPS = 10;
const DEFAULT_MAX_DURATION_MS = 25_000;
const DEFAULT_MAX_WRITES = 3;

const PRIORITY_WEIGHT: Record<PlanTaskPriority, number> = {
  critical: 0,
  high: 1,
  normal: 2,
  low: 3,
};

export function detectAutonomousGoal(cleanText: string): AutonomousGoalType | null {
  const lower = String(cleanText || '').toLowerCase().trim();
  if (!lower) return null;

  if (
    /\b(?:manage|organize|handle|coordinate|plan|run)\s+(?:my\s+)?(?:whole\s+|entire\s+|full\s+)?kitchen\s+(?:for\s+)?(?:this\s+|the\s+)?week\b/i.test(lower) ||
    /\b(?:full|complete)\s+weekly\s+kitchen\s+(?:plan|management|routine|setup)\b/i.test(lower) ||
    /\bplan\s+my\s+(?:entire|whole)\s+week(?:'s)?\s+(?:meals|food|kitchen|groceries)\b/i.test(lower) ||
    /(?:வாரத்திற்கான|இந்த\s+வாரம்).*(?:சமையலறை|திட்ட)/i.test(lower) ||
    /\bintha\s+vaaram.*(?:kitchen|samayal|plan)/i.test(lower)
  ) {
    return 'weekly_kitchen_management';
  }

  if (
    /\b(?:avoid|prevent|reduce|eliminate|stop)\s+(?:all\s+)?food\s+waste\s+(?:this\s+week|today|now)?\b/i.test(lower) ||
    /\b(?:save|rescue)\s+(?:all\s+)?(?:my\s+)?expiring\s+(?:food|items|products).*(?:plan|meals|recipes|week)\b/i.test(lower) ||
    /\bzero\s*waste\s+(?:plan|rescue\s+plan|strategy)\b/i.test(lower)
  ) {
    return 'zero_waste_rescue_plan';
  }

  if (
    /\b(?:audit|review|check)\s+(?:my\s+)?(?:pantry|kitchen|inventory)\s+and\s+(?:prepare|build|create|make)\s+(?:a\s+|my\s+)?(?:grocery|shopping)\s*(?:list|plan)\b/i.test(lower) ||
    /\brestock\s+(?:my\s+)?(?:kitchen|pantry)\s+(?:smartly|for\s+this\s+week|plan)\b/i.test(lower)
  ) {
    return 'pantry_restock_optimization';
  }

  if (
    /\b(?:optimize|plan)\s+(?:my\s+)?(?:grocery\s+)?budget\s+and\s+(?:weekly\s+)?meals\b/i.test(lower) ||
    /\bbudget[- ]friendly\s+(?:weekly\s+)?(?:meal|kitchen)\s+plan\b/i.test(lower)
  ) {
    return 'budget_and_meal_optimization';
  }

  return null;
}

export interface PlanValidationResult {
  valid: boolean;
  errors: string[];
  orderedStepIds: string[];
}

/**
 * Validates an autonomous plan:
 * - Every commandId must be registered in PLANNER_COMMAND_META
 * - No unsupported or unknown dependencies
 * - Acyclic dependency graph (DAG topological sort with priority ordering)
 * - Within execution budget limits
 */
export function validateAutonomousPlan(plan: Pick<AutonomousPlan, 'steps' | 'budget'>): PlanValidationResult {
  const errors: string[] = [];

  if (!Array.isArray(plan.steps) || plan.steps.length === 0) {
    return { valid: false, errors: ['Plan must contain at least one step.'], orderedStepIds: [] };
  }

  if (plan.steps.length > plan.budget.maxSteps) {
    errors.push(`Plan has ${plan.steps.length} steps, exceeding budget maxSteps (${plan.budget.maxSteps}).`);
  }

  const stepMap = new Map<string, AutonomousPlanStep>();
  let writeCount = 0;

  for (const step of plan.steps) {
    if (!step.id || stepMap.has(step.id)) {
      errors.push(`Duplicate or missing step id: '${step.id}'.`);
      continue;
    }
    stepMap.set(step.id, step);

    const meta = PLANNER_COMMAND_META.get(step.commandId);
    if (!meta) {
      errors.push(`Unsupported command '${step.commandId}' in step '${step.id}'.`);
    } else if (meta.permission === 'sensitive') {
      errors.push(`Sensitive destructive command '${step.commandId}' cannot be auto-scheduled inside an autonomous plan.`);
    }

    if (step.permission === 'write') {
      writeCount += 1;
    }
  }

  if (writeCount > plan.budget.maxWrites) {
    errors.push(`Plan schedules ${writeCount} write step(s), exceeding budget maxWrites (${plan.budget.maxWrites}).`);
  }

  for (const step of plan.steps) {
    for (const dep of step.dependsOn || []) {
      if (!stepMap.has(dep)) {
        errors.push(`Step '${step.id}' depends on unknown step '${dep}'.`);
      }
      if (dep === step.id) {
        errors.push(`Step '${step.id}' cannot depend on itself.`);
      }
    }
  }

  if (errors.length > 0) {
    return { valid: false, errors, orderedStepIds: [] };
  }

  // Kahn's algorithm with priority tie-breaking for deterministic dependency-aware execution order
  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();

  for (const step of plan.steps) {
    inDegree.set(step.id, (step.dependsOn || []).length);
    dependents.set(step.id, []);
  }
  for (const step of plan.steps) {
    for (const dep of step.dependsOn || []) {
      dependents.get(dep)!.push(step.id);
    }
  }

  const ready: AutonomousPlanStep[] = plan.steps.filter((s) => (inDegree.get(s.id) || 0) === 0);
  const orderedStepIds: string[] = [];

  while (ready.length > 0) {
    ready.sort((a, b) => PRIORITY_WEIGHT[a.priority] - PRIORITY_WEIGHT[b.priority]);
    const current = ready.shift()!;
    orderedStepIds.push(current.id);

    for (const nextId of dependents.get(current.id) || []) {
      const nextDeg = (inDegree.get(nextId) || 1) - 1;
      inDegree.set(nextId, nextDeg);
      if (nextDeg === 0) {
        ready.push(stepMap.get(nextId)!);
      }
    }
  }

  if (orderedStepIds.length !== plan.steps.length) {
    return {
      valid: false,
      errors: ['Cyclic dependency detected in autonomous task plan.'],
      orderedStepIds: [],
    };
  }

  return { valid: true, errors: [], orderedStepIds };
}

function buildStepsForGoal(goalType: AutonomousGoalType): AutonomousPlanStep[] {
  if (goalType === 'zero_waste_rescue_plan') {
    return [
      {
        id: 'review_inventory',
        title: 'Review Active Pantry Inventory',
        commandId: 'get_pantry_inventory',
        args: { status: 'active' },
        dependsOn: [],
        priority: 'critical',
        permission: 'read',
        status: 'pending',
      },
      {
        id: 'identify_expiring',
        title: 'Identify Expiring & Use-First Products',
        commandId: 'get_expiring_and_use_first',
        args: { scope: 'use_first' },
        dependsOn: ['review_inventory'],
        priority: 'critical',
        permission: 'read',
        status: 'pending',
      },
      {
        id: 'check_surplus_rescue',
        title: 'Evaluate Safe Food Rescue Opportunities',
        commandId: 'get_rescue_surplus',
        args: {},
        dependsOn: ['identify_expiring'],
        priority: 'high',
        permission: 'read',
        status: 'pending',
      },
      {
        id: 'suggest_recipes',
        title: 'Generate Expiring-Ingredient Rescue Recipes',
        commandId: 'get_recipes_or_rescue',
        args: {},
        dependsOn: ['identify_expiring'],
        priority: 'high',
        permission: 'read',
        status: 'pending',
      },
      {
        id: 'verify_waste_baseline',
        title: 'Verify Waste Risk & Completion Summary',
        commandId: 'get_food_waste_analytics',
        args: {},
        dependsOn: ['check_surplus_rescue', 'suggest_recipes'],
        priority: 'normal',
        permission: 'read',
        status: 'pending',
      },
    ];
  }

  if (goalType === 'pantry_restock_optimization') {
    return [
      {
        id: 'review_inventory',
        title: 'Review Active Pantry Stock',
        commandId: 'get_pantry_inventory',
        args: { status: 'active' },
        dependsOn: [],
        priority: 'critical',
        permission: 'read',
        status: 'pending',
      },
      {
        id: 'identify_expiring',
        title: 'Check Expiring & Missing-Date Products',
        commandId: 'get_expiring_and_use_first',
        args: { scope: 'urgent' },
        dependsOn: ['review_inventory'],
        priority: 'high',
        permission: 'read',
        status: 'pending',
      },
      {
        id: 'identify_missing',
        title: 'Analyze Low-Stock & Missing Essentials',
        commandId: 'get_shopping_recommendations',
        args: {},
        dependsOn: ['review_inventory', 'identify_expiring'],
        priority: 'high',
        permission: 'read',
        status: 'pending',
      },
      {
        id: 'prepare_shopping_list',
        title: 'Prepare Smart Cart Restock Items',
        commandId: 'add_to_cart',
        args: { items: [] },
        dependsOn: ['identify_missing'],
        priority: 'normal',
        permission: 'write',
        status: 'pending',
      },
      {
        id: 'verify_results',
        title: 'Verify Updated Smart Cart & Budget',
        commandId: 'get_smart_cart',
        args: {},
        dependsOn: ['prepare_shopping_list'],
        priority: 'high',
        permission: 'read',
        status: 'pending',
      },
    ];
  }

  if (goalType === 'budget_and_meal_optimization') {
    return [
      {
        id: 'review_inventory',
        title: 'Review Available Pantry Ingredients',
        commandId: 'get_pantry_inventory',
        args: { status: 'active' },
        dependsOn: [],
        priority: 'critical',
        permission: 'read',
        status: 'pending',
      },
      {
        id: 'analyze_budget',
        title: 'Review Spending & Price Intelligence',
        commandId: 'get_price_and_insights',
        args: {},
        dependsOn: ['review_inventory'],
        priority: 'critical',
        permission: 'read',
        status: 'pending',
      },
      {
        id: 'generate_meal_plan',
        title: 'Build Budget-Aware Weekly Meal Plan',
        commandId: 'get_meal_plan',
        args: { generate: false },
        dependsOn: ['review_inventory', 'analyze_budget'],
        priority: 'high',
        permission: 'read',
        status: 'pending',
      },
      {
        id: 'identify_missing',
        title: 'Compute Missing Meal Essentials',
        commandId: 'get_shopping_recommendations',
        args: {},
        dependsOn: ['generate_meal_plan'],
        priority: 'high',
        permission: 'read',
        status: 'pending',
      },
      {
        id: 'prepare_shopping_list',
        title: 'Prepare Smart Shopping List',
        commandId: 'add_to_cart',
        args: { items: [] },
        dependsOn: ['identify_missing'],
        priority: 'normal',
        permission: 'write',
        status: 'pending',
      },
      {
        id: 'verify_results',
        title: 'Verify Budget & Shopping List State',
        commandId: 'get_smart_cart',
        args: {},
        dependsOn: ['prepare_shopping_list'],
        priority: 'high',
        permission: 'read',
        status: 'pending',
      },
    ];
  }

  // Default: weekly_kitchen_management ("Manage my kitchen for this week")
  return [
    {
      id: 'review_inventory',
      title: 'Review Pantry Inventory',
      commandId: 'get_pantry_inventory',
      args: { status: 'active' },
      dependsOn: [],
      priority: 'critical',
      permission: 'read',
      status: 'pending',
    },
    {
      id: 'identify_expiring',
      title: 'Identify Expiring & Use-First Products',
      commandId: 'get_expiring_and_use_first',
      args: { scope: 'use_first' },
      dependsOn: ['review_inventory'],
      priority: 'critical',
      permission: 'read',
      status: 'pending',
    },
    {
      id: 'suggest_recipes',
      title: 'Match Pantry & Rescue Recipes',
      commandId: 'get_recipes_or_rescue',
      args: {},
      dependsOn: ['identify_expiring'],
      priority: 'high',
      permission: 'read',
      status: 'pending',
    },
    {
      id: 'build_weekly_meals',
      title: 'Review Weekly Meal Plan',
      commandId: 'get_meal_plan',
      args: { generate: false },
      dependsOn: ['suggest_recipes'],
      priority: 'high',
      permission: 'read',
      status: 'pending',
    },
    {
      id: 'identify_missing',
      title: 'Identify Missing & Low-Stock Ingredients',
      commandId: 'get_shopping_recommendations',
      args: {},
      dependsOn: ['review_inventory', 'build_weekly_meals'],
      priority: 'high',
      permission: 'read',
      status: 'pending',
    },
    {
      id: 'prepare_shopping_list',
      title: 'Prepare Weekly Shopping List',
      commandId: 'add_to_cart',
      args: { items: [] },
      dependsOn: ['identify_missing'],
      priority: 'normal',
      permission: 'write',
      status: 'pending',
    },
    {
      id: 'verify_results',
      title: 'Verify Pantry & Shopping List Results',
      commandId: 'get_smart_cart',
      args: {},
      dependsOn: ['prepare_shopping_list'],
      priority: 'high',
      permission: 'read',
      status: 'pending',
    },
  ];
}

class AutonomousPlanner {
  private plans = new Map<string, AutonomousPlan>();

  clearMemoryCache() {
    this.plans.clear();
  }

  private computeProgress(steps: AutonomousPlanStep[]): number {
    if (!steps.length) return 100;
    const settled = steps.filter((s) => ['completed', 'skipped'].includes(s.status)).length;
    return Math.round((settled / steps.length) * 100);
  }

  private persistPlan(plan: AutonomousPlan) {
    try {
      const db = sqliteClient.getDb();
      const payload = {
        goal: plan.goal,
        goal_type: plan.goal_type,
        progress_pct: plan.progress_pct,
        budget: plan.budget,
        pending_approval_step_id: plan.pending_approval_step_id,
        proposed_cart_items: plan.proposed_cart_items,
        verification_summary: plan.verification_summary,
      };
      db.prepare(
        `INSERT INTO km_workflows (id, session_id, type, state, steps_json, result_summary, pending_confirmation_prompt, proposed_payload_json, error_message, expires_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id)
         DO UPDATE SET state = excluded.state, steps_json = excluded.steps_json, result_summary = excluded.result_summary, pending_confirmation_prompt = excluded.pending_confirmation_prompt, proposed_payload_json = excluded.proposed_payload_json, error_message = excluded.error_message, expires_at = excluded.expires_at, updated_at = excluded.updated_at`
      ).run(
        plan.id,
        plan.session_id,
        'autonomous_plan',
        plan.state,
        JSON.stringify(plan.steps),
        plan.result_summary || '',
        plan.pending_confirmation_prompt ?? null,
        JSON.stringify(payload),
        plan.error_message ?? null,
        plan.expires_at ?? null,
        plan.created_at,
        plan.updated_at
      );
    } catch {
      // Non-fatal persistence guard
    }
  }

  private hydratePlan(row: any): AutonomousPlan {
    const payload = row.proposed_payload_json ? JSON.parse(row.proposed_payload_json) : {};
    const steps: AutonomousPlanStep[] = JSON.parse(row.steps_json || '[]');
    return {
      id: String(row.id),
      session_id: String(row.session_id),
      goal: String(payload.goal || 'Autonomous Kitchen Plan'),
      goal_type: (payload.goal_type || 'weekly_kitchen_management') as AutonomousGoalType,
      state: row.state,
      progress_pct: typeof payload.progress_pct === 'number' ? payload.progress_pct : this.computeProgress(steps),
      budget: payload.budget || {
        maxSteps: DEFAULT_MAX_STEPS,
        maxDurationMs: DEFAULT_MAX_DURATION_MS,
        maxWrites: DEFAULT_MAX_WRITES,
        stepsExecuted: 0,
        writesExecuted: 0,
        elapsedMs: 0,
      },
      steps,
      pending_approval_step_id: payload.pending_approval_step_id || undefined,
      pending_confirmation_prompt: row.pending_confirmation_prompt || undefined,
      proposed_cart_items: Array.isArray(payload.proposed_cart_items) ? payload.proposed_cart_items : undefined,
      result_summary: String(row.result_summary || ''),
      verification_summary: payload.verification_summary || undefined,
      error_message: row.error_message || undefined,
      expires_at: row.expires_at || undefined,
      created_at: String(row.created_at),
      updated_at: String(row.updated_at),
    };
  }

  listPlans(sessionId: string): AutonomousPlan[] {
    try {
      const db = sqliteClient.getDb();
      const rows = db
        .prepare("SELECT * FROM km_workflows WHERE session_id = ? AND type = 'autonomous_plan' ORDER BY created_at DESC LIMIT 15")
        .all(sessionId);
      const list = rows.map((r) => this.hydratePlan(r));
      for (const p of list) this.plans.set(p.id, p);
      return list;
    } catch {
      return [...this.plans.values()]
        .filter((p) => p.session_id === sessionId)
        .sort((a, b) => (a.created_at < b.created_at ? 1 : -1))
        .slice(0, 15);
    }
  }

  getPlan(sessionId: string, planId: string): AutonomousPlan | null {
    let plan = this.plans.get(planId);
    if (!plan) {
      try {
        const db = sqliteClient.getDb();
        const row = db
          .prepare("SELECT * FROM km_workflows WHERE id = ? AND session_id = ? AND type = 'autonomous_plan'")
          .get(planId, sessionId);
        if (row) {
          plan = this.hydratePlan(row);
          this.plans.set(plan.id, plan);
        }
      } catch {
        return null;
      }
    }
    if (!plan || plan.session_id !== sessionId) return null;
    return plan;
  }

  getActivePlanForSession(sessionId: string): AutonomousPlan | null {
    const plans = this.listPlans(sessionId);
    return (
      plans.find((p) => ['RUNNING', 'PAUSED', 'WAITING_FOR_CONFIRMATION'].includes(p.state)) || null
    );
  }

  async startPlan(params: {
    sessionId: string;
    goal: string;
    goalType?: AutonomousGoalType;
    userRole?: PlannerUserRole;
    startPaused?: boolean;
    budget?: Partial<Pick<AutonomousPlanBudget, 'maxSteps' | 'maxDurationMs' | 'maxWrites'>>;
  }): Promise<AutonomousPlan> {
    const cleanGoal = sanitizeUntrustedInput(params.goal, 240) || 'Manage my kitchen for this week';
    const goalType = params.goalType || detectAutonomousGoal(cleanGoal) || 'weekly_kitchen_management';
    const id = `plan_${crypto.randomBytes(6).toString('hex')}`;
    const now = new Date().toISOString();

    const steps = buildStepsForGoal(goalType);
    const budget: AutonomousPlanBudget = {
      maxSteps: Math.max(1, Math.min(15, Number(params.budget?.maxSteps ?? DEFAULT_MAX_STEPS))),
      maxDurationMs: Math.max(2000, Math.min(60_000, Number(params.budget?.maxDurationMs ?? DEFAULT_MAX_DURATION_MS))),
      maxWrites: Math.max(0, Math.min(5, Number(params.budget?.maxWrites ?? DEFAULT_MAX_WRITES))),
      stepsExecuted: 0,
      writesExecuted: 0,
      elapsedMs: 0,
    };

    const plan: AutonomousPlan = {
      id,
      session_id: params.sessionId,
      goal: cleanGoal,
      goal_type: goalType,
      state: 'PENDING',
      progress_pct: 0,
      budget,
      steps,
      result_summary: '',
      created_at: now,
      updated_at: now,
    };

    const validation = validateAutonomousPlan(plan);
    if (!validation.valid) {
      plan.state = 'FAILED';
      plan.error_message = validation.errors.join(' ');
      plan.result_summary = `Plan validation failed: ${plan.error_message}`;
      this.plans.set(id, plan);
      this.persistPlan(plan);
      return plan;
    }

    // Reorder steps strictly into validated topological + priority order
    const stepById = new Map(plan.steps.map((s) => [s.id, s]));
    plan.steps = validation.orderedStepIds.map((sid) => stepById.get(sid)!);
    this.plans.set(id, plan);
    if (this.plans.size > 300) {
      const oldest = this.plans.keys().next().value;
      if (oldest) this.plans.delete(oldest);
    }

    if (params.startPaused) {
      plan.state = 'PAUSED';
      plan.result_summary = `Prepared ${plan.steps.length}-step plan for "${cleanGoal}" (paused before execution).`;
      plan.updated_at = new Date().toISOString();
      this.persistPlan(plan);
      return plan;
    }

    await this.executeAvailableSteps(plan, params.userRole || 'member', false);
    return plan;
  }

  private summarizeStepResult(step: AutonomousPlanStep, res: any): string {
    if (!res || typeof res !== 'object') return `Completed ${step.title}.`;
    switch (step.commandId) {
      case 'get_pantry_inventory':
        return `Reviewed ${Number(res.count || 0)} active pantry item(s).`;
      case 'get_expiring_and_use_first': {
        const urgent = (res.urgent || res.chosen_names || []).length;
        const expired = (res.expired || []).length;
        return `Identified ${urgent} use-first/expiring item(s) and ${expired} expired item(s).`;
      }
      case 'get_recipes_or_rescue': {
        const top = res.generated_recipe || res.top_recipes?.[0];
        return top ? `Matched rescue recipe "${top.title}".` : 'No rescue recipes matched available ingredients.';
      }
      case 'get_meal_plan': {
        const td = res.today;
        return td
          ? `Reviewed weekly meal plan (today: ${td.breakfast?.title || 'Breakfast'}, ${td.lunch?.title || 'Lunch'}, ${td.dinner?.title || 'Dinner'}).`
          : 'Reviewed weekly meal plan.';
      }
      case 'get_shopping_recommendations': {
        const recs = Array.isArray(res.recommendations) ? res.recommendations : [];
        return recs.length > 0
          ? `Identified ${recs.length} missing/low-stock item(s): ${recs.slice(0, 5).map((r: any) => r.name).join(', ')}.`
          : 'All essential staples are currently stocked or already in Smart Cart.';
      }
      case 'get_rescue_surplus': {
        const safeCount = (res.suitable_items || []).length;
        return `Found ${safeCount} safe surplus item(s) eligible for food rescue.`;
      }
      case 'get_food_waste_analytics':
        return `Verified waste baseline: ${res.waste_count || 0} wasted record(s), ${res.efficiency_pct ?? 100}% zero-waste efficiency.`;
      case 'get_price_and_insights':
        return `Reviewed pantry value ₹${Number(res.kpis?.total_pantry_value || 0).toFixed(0)} and monthly spend ₹${Number(res.spending?.current_month_spending || 0).toFixed(0)}.`;
      case 'add_to_cart': {
        const added = Array.isArray(res.added) ? res.added.length : 0;
        return `Added ${added} item(s) to Smart Cart.`;
      }
      case 'get_smart_cart':
        return `Verified Smart Cart: ${Number(res.items_count || 0)} item(s) totaling ₹${Number(res.budget?.total_cost || 0).toFixed(0)}.`;
      default:
        return `Completed ${step.title}.`;
    }
  }

  private collectProposedCartItems(sessionId: string, stepOutputs: Map<string, any>): string[] {
    const existingPantry = new Set(
      inventoryService.getInventory(sessionId, null, 'active').map((i) => i.name.toLowerCase())
    );
    const existingCart = new Set(getCartItems(sessionId).map((c) => c.name.toLowerCase()));
    const candidates = new Set<string>();

    const recsOut = stepOutputs.get('identify_missing');
    if (recsOut && Array.isArray(recsOut.recommendations)) {
      for (const r of recsOut.recommendations) {
        const nm = String(r?.name || '').trim();
        if (nm && !existingCart.has(nm.toLowerCase())) {
          candidates.add(nm);
        }
      }
    }

    const recipeOut = stepOutputs.get('suggest_recipes');
    const topRec = recipeOut?.generated_recipe || recipeOut?.top_recipes?.[0];
    if (topRec && Array.isArray(topRec.missing_items)) {
      for (const m of topRec.missing_items) {
        const nm = String(m || '').trim();
        if (nm && !existingPantry.has(nm.toLowerCase()) && !existingCart.has(nm.toLowerCase())) {
          candidates.add(nm);
        }
      }
    }

    return [...candidates].slice(0, 10);
  }

  private buildCompletionSummary(plan: AutonomousPlan): string {
    const completed = plan.steps.filter((s) => s.status === 'completed');
    const skipped = plan.steps.filter((s) => s.status === 'skipped');
    const highlights = completed
      .map((s) => s.summary)
      .filter(Boolean)
      .slice(-3)
      .join(' ');
    const skipNote = skipped.length > 0 ? ` (${skipped.length} optional step skipped.)` : '';
    return `Completed "${plan.goal}" (${completed.length}/${plan.steps.length} steps verified). ${highlights}${skipNote}`.trim();
  }

  private async executeAvailableSteps(
    plan: AutonomousPlan,
    userRole: PlannerUserRole,
    approvedWriteStep: boolean
  ): Promise<void> {
    if (['COMPLETED', 'CANCELLED', 'FAILED'].includes(plan.state)) return;

    const approvedId = approvedWriteStep ? plan.pending_approval_step_id : undefined;
    const runStart = Date.now();
    plan.state = 'RUNNING';
    plan.pending_approval_step_id = undefined;
    plan.pending_confirmation_prompt = undefined;

    const stepOutputs = new Map<string, any>();

    for (const step of plan.steps) {
      if (['completed', 'skipped', 'cancelled'].includes(step.status)) continue;

      // Enforce execution budget
      const totalElapsed = plan.budget.elapsedMs + (Date.now() - runStart);
      if (plan.budget.stepsExecuted >= plan.budget.maxSteps || totalElapsed >= plan.budget.maxDurationMs) {
        plan.state = 'PAUSED';
        plan.result_summary = `Paused "${plan.goal}" after reaching execution budget (${plan.budget.stepsExecuted}/${plan.budget.maxSteps} steps). Resume anytime.`;
        break;
      }

      // Verify all dependencies succeeded or skipped cleanly
      const depsReady = step.dependsOn.every((depId) => {
        const dep = plan.steps.find((s) => s.id === depId);
        return dep && (dep.status === 'completed' || dep.status === 'skipped');
      });
      if (!depsReady) {
        step.status = 'failed';
        step.error = 'Blocked by incomplete dependency.';
        plan.state = 'FAILED';
        plan.error_message = step.error;
        plan.result_summary = `Plan "${plan.goal}" stopped because a prerequisite step did not complete.`;
        break;
      }

      // Dynamic payload hydration + approval gate for write step (prepare_shopping_list)
      if (step.permission === 'write') {
        // Guests may approve only their own demo cart. Shared-kitchen writes need a verified membership.
        if (userRole === 'guest' && (plan.session_id.startsWith('user_') || step.commandId !== 'add_to_cart')) {
          step.status = 'failed';
          plan.state = 'FAILED';
          plan.result_summary = step.error = 'This write is unavailable to guests.';
          break;
        }
        approvedWriteStep = approvedId === step.id && approvedWriteStep;
        if (plan.budget.writesExecuted >= plan.budget.maxWrites) {
          step.status = 'skipped';
          step.summary = 'Skipped write step because write budget was reached.';
          continue;
        }

        if (step.commandId === 'add_to_cart') {
          const itemsToAdd =
            plan.proposed_cart_items && plan.proposed_cart_items.length > 0
              ? plan.proposed_cart_items
              : this.collectProposedCartItems(plan.session_id, stepOutputs);
          plan.proposed_cart_items = itemsToAdd;

          if (itemsToAdd.length === 0) {
            step.status = 'skipped';
            step.summary = 'No missing essentials needed for Smart Cart.';
            step.verified = true;
            continue;
          }

          if (!approvedWriteStep) {
            step.status = 'awaiting_approval';
            plan.state = 'WAITING_FOR_CONFIRMATION';
            plan.pending_approval_step_id = step.id;
            plan.expires_at = new Date(Date.now() + PLAN_CONFIRM_TTL_MS).toISOString();
            const preview = itemsToAdd.slice(0, 5).join(', ');
            const doneCount = plan.steps.filter((s) => s.status === 'completed').length;
            plan.pending_confirmation_prompt = `Completed ${doneCount}/${plan.steps.length} analysis steps for "${plan.goal}". Ready to add ${itemsToAdd.length} missing item(s) (${preview}${itemsToAdd.length > 5 ? ', ...' : ''}) to your Smart Cart. Should I proceed?`;
            plan.result_summary = plan.pending_confirmation_prompt;
            break;
          }

          step.args = {
            items: itemsToAdd.map((name) => ({ name, quantity: 1, unit: 'pack' })),
          };
        } else if (!approvedWriteStep) {
          step.status = 'awaiting_approval';
          plan.state = 'WAITING_FOR_CONFIRMATION';
          plan.pending_approval_step_id = step.id;
          plan.expires_at = new Date(Date.now() + PLAN_CONFIRM_TTL_MS).toISOString();
          plan.pending_confirmation_prompt = `Ready to execute "${step.title}" for your plan "${plan.goal}". Should I proceed?`;
          plan.result_summary = plan.pending_confirmation_prompt;
          break;
        }
      }

      const tStep = Date.now();
      step.status = 'running';
      step.startedAt = new Date().toISOString();

      const res = await executePlannerCommand(step.commandId, step.args, plan.session_id);
      step.durationMs = Date.now() - tStep;
      step.completedAt = new Date().toISOString();
      plan.budget.stepsExecuted += 1;

      if (res && typeof res === 'object' && res.error) {
        step.status = 'failed';
        step.error = String(res.error);
        step.verified = false;
        plan.state = 'FAILED';
        plan.error_message = step.error;
        plan.result_summary = `Step "${step.title}" failed: ${step.error}`;
        aiAuditLogger.logToolExecution({
          sessionId: plan.session_id,
          toolName: `plan:${step.commandId}`,
          args: { plan_id: plan.id, step_id: step.id },
          status: 'FAILED',
          provider: 'deterministic',
          aiMode: 'offline_deterministic',
          durationMs: step.durationMs,
          errorMessage: step.error,
        });
        break;
      }

      step.status = 'completed';
      step.summary = this.summarizeStepResult(step, res);
      step.verified = true;
      stepOutputs.set(step.id, res);
      if (step.permission === 'write') {
        plan.budget.writesExecuted += 1;
        approvedWriteStep = false; // Require explicit approval per write step
      }

      aiAuditLogger.logToolExecution({
        sessionId: plan.session_id,
        toolName: `plan:${step.commandId}`,
        args: { plan_id: plan.id, step_id: step.id },
        status: 'COMPLETED',
        provider: 'deterministic',
        aiMode: 'offline_deterministic',
        durationMs: step.durationMs,
      });
    }

    plan.budget.elapsedMs += Date.now() - runStart;
    plan.progress_pct = this.computeProgress(plan.steps);

    const allSettled = plan.steps.every((s) => ['completed', 'skipped'].includes(s.status));
    if (allSettled && plan.state === 'RUNNING') {
      plan.state = 'COMPLETED';
      const verifyStep = plan.steps[plan.steps.length - 1];
      plan.verification_summary = verifyStep?.summary || 'Verified live kitchen state.';
      plan.result_summary = this.buildCompletionSummary(plan);
      try {
        const perms = proactiveEngine.getPermissions(plan.session_id);
        memoryService.recordTaskOutcome(
          plan.session_id,
          plan.goal_type,
          plan.result_summary,
          perms.allowMemoryLearning
        );
      } catch {
        // Non-fatal memory recording guard
      }
      void notificationEventService.emitEvent({
        sessionId: plan.session_id,
        category: 'inventory',
        eventType: 'planner.plan_completed',
        priority: 'normal',
        title: `Kitchen plan completed: ${plan.goal}`,
        message: plan.result_summary || plan.verification_summary || 'Autonomous kitchen plan completed.',
        actionLabel: 'View Kitchen',
        actionUrl: '/kitchen',
        dedupeKey: `kitchen_plan_done:${plan.id}`,
      });
    }

    plan.updated_at = new Date().toISOString();
    this.persistPlan(plan);
    store.persistSessionToDb(plan.session_id);
  }

  pausePlan(sessionId: string, planId: string): { ok: boolean; error?: string; status?: number; plan?: AutonomousPlan } {
    const plan = this.getPlan(sessionId, planId);
    if (!plan) return { ok: false, error: 'Plan not found for your session.', status: 404 };
    if (['COMPLETED', 'CANCELLED', 'FAILED'].includes(plan.state)) {
      return { ok: false, error: `Plan is already ${plan.state} and cannot be paused.`, status: 409, plan };
    }
    plan.state = 'PAUSED';
    plan.result_summary = `Paused plan "${plan.goal}" at ${plan.progress_pct}% progress. Say "resume plan" whenever ready.`;
    plan.updated_at = new Date().toISOString();
    this.persistPlan(plan);
    return { ok: true, plan };
  }

  async resumePlan(
    sessionId: string,
    planId: string,
    userRole: PlannerUserRole = 'member'
  ): Promise<{ ok: boolean; error?: string; status?: number; plan?: AutonomousPlan }> {
    const plan = this.getPlan(sessionId, planId);
    if (!plan) return { ok: false, error: 'Plan not found for your session.', status: 404 };
    if (plan.state !== 'PAUSED') {
      return { ok: false, error: `Plan is currently ${plan.state} and cannot be resumed.`, status: 409, plan };
    }
    await this.executeAvailableSteps(plan, userRole, false);
    return { ok: true, plan };
  }

  async confirmPendingStep(
    sessionId: string,
    planId: string,
    decision: 'yes' | 'no',
    userRole: PlannerUserRole = 'member'
  ): Promise<{ ok: boolean; error?: string; status?: number; plan?: AutonomousPlan }> {
    const plan = this.getPlan(sessionId, planId);
    if (!plan) return { ok: false, error: 'Plan not found for your session.', status: 404 };
    if (plan.state !== 'WAITING_FOR_CONFIRMATION') {
      return {
        ok: false,
        error: `Plan is ${plan.state} and is not waiting for confirmation.`,
        status: 409,
        plan,
      };
    }

    if (plan.expires_at && new Date(plan.expires_at).getTime() <= Date.now()) {
      plan.state = 'CANCELLED';
      plan.result_summary = 'Plan approval expired after 10 minutes; please start a fresh plan.';
      plan.updated_at = new Date().toISOString();
      this.persistPlan(plan);
      return { ok: false, error: plan.result_summary, status: 410, plan };
    }

    const pendingStep = plan.steps.find(s => s.id === plan.pending_approval_step_id &&
      s.status === 'awaiting_approval' && s.permission === 'write');
    if (!pendingStep) return { ok: false, status: 409, error: 'No matching write awaiting approval.' };
    if (decision === 'no') {
      if (pendingStep) {
        pendingStep.status = 'skipped';
        pendingStep.summary = 'Skipped by user during approval.';
      }
      // Continue remaining read-only verification steps cleanly without modifying cart!
      await this.executeAvailableSteps(plan, userRole, false);
      return { ok: true, plan };
    }

    if (pendingStep) {
      pendingStep.status = 'pending';
    }
    await this.executeAvailableSteps(plan, userRole, true);
    return { ok: true, plan };
  }

  cancelPlan(sessionId: string, planId: string): AutonomousPlan | null {
    const plan = this.getPlan(sessionId, planId);
    if (!plan) return null;
    if (plan.state === 'COMPLETED' || plan.state === 'CANCELLED') return plan;
    for (const step of plan.steps) {
      if (['pending', 'running', 'awaiting_approval'].includes(step.status)) {
        step.status = 'cancelled';
      }
    }
    plan.state = 'CANCELLED';
    plan.pending_approval_step_id = undefined;
    plan.pending_confirmation_prompt = undefined;
    plan.result_summary = `Cancelled plan "${plan.goal}" cleanly.`;
    plan.updated_at = new Date().toISOString();
    this.persistPlan(plan);
    return plan;
  }

  /**
   * Detects plans left in RUNNING state across an unexpected crash/restart
   * and transitions them safely to PAUSED so completed steps are never repeated.
   */
  recoverInterruptedPlans(sessionId: string): AutonomousPlan[] {
    const plans = this.listPlans(sessionId);
    const recovered: AutonomousPlan[] = [];
    for (const plan of plans) {
      if (plan.state === 'RUNNING') {
        for (const step of plan.steps) {
          if (step.status === 'running') {
            step.status = step.permission === 'read' ? 'pending' : 'awaiting_approval';
          }
        }
        plan.state = 'PAUSED';
        plan.result_summary = `Recovered interrupted plan "${plan.goal}" at ${plan.progress_pct}% progress. Completed steps were preserved; resume anytime.`;
        plan.updated_at = new Date().toISOString();
        this.persistPlan(plan);
        recovered.push(plan);
        try {
          aiAuditLogger.logToolExecution({
            sessionId,
            toolName: 'plan:recovery',
            args: { plan_id: plan.id, progress_pct: plan.progress_pct },
            status: 'RECOVERED',
            provider: 'deterministic',
            aiMode: 'offline_deterministic',
            durationMs: 0,
          });
        } catch {}
      }
    }
    return recovered;
  }
}

export const autonomousPlanner = new AutonomousPlanner();
