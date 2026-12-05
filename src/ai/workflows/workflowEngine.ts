import crypto from 'crypto';
import { sqliteClient } from '../../db/sqliteClient.js';
import { inventoryService } from '../../services/inventoryService.js';
import { mealPlanService } from '../../services/mealPlanService.js';
import { priceService } from '../../services/priceService.js';
import { recipeService } from '../../services/recipeService.js';
import { addCartItem, getCartItems } from '../../services/replenishmentService.js';
import { store } from '../../store.js';
import { smartScannerService } from '../../services/smartScannerService.js';
import { WorkflowExecutionState } from '../types.js';
import { aiAuditLogger } from '../orchestrator/auditLogger.js';

export type WorkflowType =
  | 'fridge_expiry_rescue'
  | 'weekly_shopping_prep'
  | 'grocery_budget_analysis'
  | 'smart_pantry_audit';

export interface WorkflowStepRecord {
  name: string;
  status: 'pending' | 'running' | 'completed' | 'failed';
  summary?: string;
}

export interface WorkflowInstance {
  id: string;
  session_id: string;
  type: WorkflowType;
  state: WorkflowExecutionState;
  steps: WorkflowStepRecord[];
  result_summary: string;
  pending_confirmation_prompt?: string;
  proposed_payload?: Record<string, any>;
  error_message?: string;
  expires_at?: string;
  created_at: string;
  updated_at: string;
}

const WORKFLOW_CONFIRM_TTL_MS = 10 * 60 * 1000;

class WorkflowEngine {
  private workflows = new Map<string, WorkflowInstance>();

  private persistWorkflow(wf: WorkflowInstance) {
    try {
      const db = sqliteClient.getDb();
      db.prepare(
        `INSERT INTO km_workflows (id, session_id, type, state, steps_json, result_summary, pending_confirmation_prompt, proposed_payload_json, error_message, expires_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id)
         DO UPDATE SET state = excluded.state, steps_json = excluded.steps_json, result_summary = excluded.result_summary, pending_confirmation_prompt = excluded.pending_confirmation_prompt, proposed_payload_json = excluded.proposed_payload_json, error_message = excluded.error_message, expires_at = excluded.expires_at, updated_at = excluded.updated_at`
      ).run(
        wf.id,
        wf.session_id,
        wf.type,
        wf.state,
        JSON.stringify(wf.steps || []),
        wf.result_summary || '',
        wf.pending_confirmation_prompt ?? null,
        wf.proposed_payload ? JSON.stringify(wf.proposed_payload) : null,
        wf.error_message ?? null,
        wf.expires_at ?? null,
        wf.created_at,
        wf.updated_at
      );
    } catch {
      // Non-fatal persistence guard
    }
  }

  private hydrateWorkflow(row: any): WorkflowInstance {
    return {
      id: String(row.id),
      session_id: String(row.session_id),
      type: row.type as WorkflowType,
      state: row.state as WorkflowExecutionState,
      steps: JSON.parse(row.steps_json || '[]'),
      result_summary: String(row.result_summary || ''),
      pending_confirmation_prompt: row.pending_confirmation_prompt || undefined,
      proposed_payload: row.proposed_payload_json ? JSON.parse(row.proposed_payload_json) : undefined,
      error_message: row.error_message || undefined,
      expires_at: row.expires_at || undefined,
      created_at: String(row.created_at),
      updated_at: String(row.updated_at),
    };
  }

  listForSession(sessionId: string): WorkflowInstance[] {
    try {
      const db = sqliteClient.getDb();
      const rows = db
        .prepare("SELECT * FROM km_workflows WHERE session_id = ? AND type != 'autonomous_plan' ORDER BY created_at DESC LIMIT 15")
        .all(sessionId);
      const list = rows.map((r) => this.hydrateWorkflow(r));
      for (const wf of list) this.workflows.set(wf.id, wf);
      return list;
    } catch {
      return [...this.workflows.values()]
        .filter((w) => w.session_id === sessionId)
        .sort((a, b) => (a.created_at < b.created_at ? 1 : -1))
        .slice(0, 15);
    }
  }

  getForSession(sessionId: string, workflowId: string): WorkflowInstance | null {
    let wf = this.workflows.get(workflowId);
    if (!wf) {
      try {
        const db = sqliteClient.getDb();
        const row = db
          .prepare('SELECT * FROM km_workflows WHERE id = ? AND session_id = ?')
          .get(workflowId, sessionId);
        if (row) {
          wf = this.hydrateWorkflow(row);
          this.workflows.set(wf.id, wf);
        }
      } catch {
        return null;
      }
    }
    if (!wf || wf.session_id !== sessionId) return null;
    return wf;
  }

  async startWorkflow(sessionId: string, type: WorkflowType): Promise<WorkflowInstance> {
    const id = `wf_${crypto.randomBytes(6).toString('hex')}`;
    const now = new Date().toISOString();
    const wf: WorkflowInstance = {
      id,
      session_id: sessionId,
      type,
      state: 'PENDING',
      steps: [],
      result_summary: '',
      created_at: now,
      updated_at: now,
    };
    this.workflows.set(id, wf);
    if (this.workflows.size > 300) {
      const oldest = this.workflows.keys().next().value;
      if (oldest) this.workflows.delete(oldest);
    }

    try {
      wf.state = 'RUNNING';
      if (type === 'fridge_expiry_rescue') {
        await this.runFridgeExpiryRescue(sessionId, wf);
      } else if (type === 'weekly_shopping_prep') {
        await this.runWeeklyShoppingPrep(sessionId, wf);
      } else if (type === 'smart_pantry_audit') {
        await this.runSmartPantryAudit(sessionId, wf);
      } else {
        await this.runBudgetAnalysis(sessionId, wf);
      }
    } catch (err) {
      wf.state = 'FAILED';
      wf.error_message = err instanceof Error ? err.message : 'Workflow failed';
      wf.updated_at = new Date().toISOString();
    }

    this.persistWorkflow(wf);

    aiAuditLogger.logToolExecution({
      sessionId,
      toolName: `workflow:${type}`,
      args: { workflow_id: wf.id },
      status: wf.state,
      provider: 'deterministic',
      aiMode: 'offline_deterministic',
      durationMs: 0,
      errorMessage: wf.error_message,
    });

    return wf;
  }

  private async runFridgeExpiryRescue(sessionId: string, wf: WorkflowInstance) {
    const inventory = inventoryService.getInventory(sessionId, null, 'active');
    wf.steps.push({
      name: 'Retrieve Pantry Inventory',
      status: 'completed',
      summary: `Scanned ${inventory.length} active pantry items.`,
    });

    const atRisk = inventory
      .filter((i) => ['expired', 'today', 'soon'].includes(i.status))
      .sort((a, b) => (a.days_left ?? 999) - (b.days_left ?? 999));
    wf.steps.push({
      name: 'Prioritize Expiring Stock',
      status: 'completed',
      summary: atRisk.length
        ? `Found ${atRisk.length} urgent item(s): ${atRisk.slice(0, 5).map((i) => i.name).join(', ')}.`
        : 'No urgent expiring items right now.',
    });

    const recipes = recipeService.matchRecipesForUser(sessionId);
    let topRecipe: any = recipes[0];
    if (!topRecipe && inventory.length > 0) {
      topRecipe = await recipeService.generatePantryRescueRecipe(sessionId, atRisk[0]?.id || inventory[0]?.id);
    }
    wf.steps.push({
      name: 'Prepare Rescue Recipes',
      status: 'completed',
      summary: topRecipe
        ? `Top rescue match: ${topRecipe.title} (${topRecipe.match_percentage ?? 100}% pantry match).`
        : 'Add ingredients to unlock personalized rescue recipes.',
    });

    if (topRecipe) {
      wf.state = 'WAITING_FOR_CONFIRMATION';
      wf.expires_at = new Date(Date.now() + WORKFLOW_CONFIRM_TTL_MS).toISOString();
      wf.pending_confirmation_prompt = `Found ${atRisk.length} at-risk item(s) and prepared rescue recipe "${topRecipe.title}". Do you want me to schedule "${topRecipe.title}" on Monday's Meal Plan?`;
      wf.proposed_payload = {
        recipe_title: topRecipe.title,
        prep_minutes: topRecipe.cooking_time_minutes || 25,
        uses_pantry: topRecipe.available_items || [],
        missing_ingredients: topRecipe.missing_items || [],
      };
      wf.result_summary = wf.pending_confirmation_prompt;
    } else {
      wf.state = 'COMPLETED';
      wf.result_summary = 'Scanned your pantry. No active ingredients matched yet — add items to start Food Rescue.';
    }
    wf.updated_at = new Date().toISOString();
  }

  private async runWeeklyShoppingPrep(sessionId: string, wf: WorkflowInstance) {
    const plan = mealPlanService.getMealPlan(sessionId);
    const inventoryNames = new Set(inventoryService.getInventory(sessionId, null, 'active').map((i) => i.name.toLowerCase()));
    const cartNames = new Set(getCartItems(sessionId).map((c) => c.name.toLowerCase()));

    wf.steps.push({
      name: 'Analyze Weekly Meal Plan & Pantry',
      status: 'completed',
      summary: `Checked ${plan.days.length} planned days against ${inventoryNames.size} active pantry products.`,
    });

    const missing = new Set<string>();
    for (const day of plan.days) {
      for (const slot of [day.breakfast, day.lunch, day.dinner]) {
        for (const m of slot.missing_ingredients || []) {
          const clean = String(m || '').trim();
          if (clean && !inventoryNames.has(clean.toLowerCase()) && !cartNames.has(clean.toLowerCase())) {
            missing.add(clean);
          }
        }
      }
    }

    const candidates = [...missing].slice(0, 12);
    wf.steps.push({
      name: 'Compute Missing Essentials',
      status: 'completed',
      summary: `Identified ${candidates.length} missing ingredient(s) not in pantry or cart.`,
    });

    if (candidates.length > 0) {
      wf.state = 'WAITING_FOR_CONFIRMATION';
      wf.expires_at = new Date(Date.now() + WORKFLOW_CONFIRM_TTL_MS).toISOString();
      wf.pending_confirmation_prompt = `Weekly shopping prep found ${candidates.length} missing ingredient(s) (${candidates.slice(0, 5).join(', ')}). Should I add them to your Smart Cart?`;
      wf.proposed_payload = { items: candidates };
      wf.result_summary = wf.pending_confirmation_prompt;
    } else {
      wf.state = 'COMPLETED';
      wf.result_summary = 'All ingredients for this week are already in your pantry or Smart Cart.';
    }
    wf.updated_at = new Date().toISOString();
  }

  private async runBudgetAnalysis(sessionId: string, wf: WorkflowInstance) {
    const spending = priceService.getSpendingAnalytics(sessionId);
    const settings = store.getCartSettings(sessionId);
    const curMonth = Number(spending.current_month_spending || 0);
    const series = spending.monthly_series || [];
    const avgMonth = series.length
      ? series.reduce((s, m) => s + Number(m.total_spent || 0), 0) / series.length
      : curMonth;
    const totalPurchases = series.reduce((s, m) => s + Number(m.purchases_count || 0), 0);
    const budget = Number(settings.budget_limit || 0);

    wf.steps.push({
      name: 'Aggregate Actual Purchase Records',
      status: 'completed',
      summary: `Actual spend this month: ₹${curMonth.toFixed(0)} across ${totalPurchases} recorded purchases.`,
    });
    wf.steps.push({
      name: 'Compute Projected Monthly Forecast',
      status: 'completed',
      summary: `Historical baseline estimate: ₹${avgMonth.toFixed(0)}/month${budget > 0 ? ` vs budget limit ₹${budget}` : ''}.`,
    });

    wf.state = 'COMPLETED';
    wf.result_summary = `Actual spend this month is ₹${curMonth.toFixed(0)} (recorded purchases). Forecasted baseline from historical trend is ₹${avgMonth.toFixed(0)} (estimate).`;
    wf.updated_at = new Date().toISOString();
  }

  private async runSmartPantryAudit(sessionId: string, wf: WorkflowInstance) {
    const useFirst = inventoryService.getUseFirstItems(sessionId);
    const scannerInsights = smartScannerService.getScannedInventoryInsights(sessionId);
    const depletion = inventoryService.getDepletionPredictions(sessionId);
    const lowStock = (depletion.predictions || []).filter(
      (p) => Number(p.estimated_depletion_days ?? 99) <= 3 || Number(p.quantity ?? 0) <= 1
    );
    const cartNames = new Set(getCartItems(sessionId).map((c) => c.name.toLowerCase()));

    wf.steps.push({
      name: 'Audit Expiry & Freshness Risk',
      status: 'completed',
      summary: `${useFirst.urgent.length} expiring soon, ${useFirst.expired.length} expired, ${scannerInsights.needs_expiry_count} missing expiry dates.`,
    });

    wf.steps.push({
      name: 'Detect Duplicates & Depletion',
      status: 'completed',
      summary: `${scannerInsights.possible_duplicates_count} duplicate group(s) detected; ${lowStock.length} staple(s) running low.`,
    });

    const restockCandidates = lowStock
      .map((p: any) => String(p.name || '').trim())
      .filter((n: string) => n && !cartNames.has(n.toLowerCase()))
      .slice(0, 8);

    wf.steps.push({
      name: 'Build Actionable Restock Plan',
      status: 'completed',
      summary: restockCandidates.length
        ? `Prepared ${restockCandidates.length} low-stock replenishment item(s): ${restockCandidates.slice(0, 4).join(', ')}.`
        : 'All essential staples are stocked or already in Smart Cart.',
    });

    if (restockCandidates.length > 0) {
      wf.state = 'WAITING_FOR_CONFIRMATION';
      wf.expires_at = new Date(Date.now() + WORKFLOW_CONFIRM_TTL_MS).toISOString();
      wf.pending_confirmation_prompt = `Audit found ${useFirst.urgent.length} expiring item(s), ${scannerInsights.needs_expiry_count} missing expiry dates, and ${restockCandidates.length} running-low staple(s) (${restockCandidates.slice(0, 4).join(', ')}). Add those low-stock staples to your Smart Cart?`;
      wf.proposed_payload = {
        items: restockCandidates,
        urgent_count: useFirst.urgent.length,
        expired_count: useFirst.expired.length,
        needs_expiry_count: scannerInsights.needs_expiry_count,
        duplicates_count: scannerInsights.possible_duplicates_count,
      };
      wf.result_summary = wf.pending_confirmation_prompt;
    } else {
      wf.state = 'COMPLETED';
      wf.result_summary = `Pantry audit complete: ${useFirst.urgent.length} expiring soon, ${useFirst.expired.length} expired, ${scannerInsights.needs_expiry_count} missing expiry dates, and ${scannerInsights.possible_duplicates_count} duplicate group(s).`;
    }
    wf.updated_at = new Date().toISOString();
  }

  confirmWorkflow(
    sessionId: string,
    workflowId: string,
    decision: 'yes' | 'no'
  ): { ok: boolean; error?: string; status?: number; workflow?: WorkflowInstance } {
    const wf = this.getForSession(sessionId, workflowId);
    if (!wf) return { ok: false, error: 'Workflow not found for your session', status: 404 };
    if (wf.state !== 'WAITING_FOR_CONFIRMATION') {
      return {
        ok: false,
        error: `Workflow is already ${wf.state} and cannot be re-confirmed.`,
        status: 409,
        workflow: wf,
      };
    }

    if (wf.expires_at && new Date(wf.expires_at).getTime() <= Date.now()) {
      wf.state = 'CANCELLED';
      wf.result_summary = 'Workflow confirmation expired after 10 minutes; please re-run.';
      wf.updated_at = new Date().toISOString();
      this.persistWorkflow(wf);
      return { ok: false, error: wf.result_summary, status: 410, workflow: wf };
    }

    if (decision === 'no') {
      wf.state = 'CANCELLED';
      wf.result_summary = 'Workflow cancelled by user; no changes saved.';
      wf.updated_at = new Date().toISOString();
      this.persistWorkflow(wf);
      return { ok: true, workflow: wf };
    }

    // Lock state synchronously before mutating downstream stores to prevent replay races
    wf.state = 'RUNNING';
    try {
      if (wf.type === 'fridge_expiry_rescue' && wf.proposed_payload?.recipe_title) {
        mealPlanService.updateMealSlot(sessionId, 0, 'dinner', {
          title: wf.proposed_payload.recipe_title,
          prep_minutes: wf.proposed_payload.prep_minutes || 25,
          notes: 'Scheduled by Maya Fridge Rescue workflow',
        });
        wf.steps.push({
          name: 'Save Rescue Plan',
          status: 'completed',
          summary: `Saved "${wf.proposed_payload.recipe_title}" to Monday Dinner.`,
        });
        wf.state = 'COMPLETED';
        wf.result_summary = `Scheduled "${wf.proposed_payload.recipe_title}" on Monday Dinner.`;
      } else if (
        (wf.type === 'weekly_shopping_prep' || wf.type === 'smart_pantry_audit') &&
        Array.isArray(wf.proposed_payload?.items)
      ) {
        const added: string[] = [];
        for (const name of wf.proposed_payload.items) {
          addCartItem({
            sessionId,
            name: String(name),
            quantity: 1,
            unit: 'pack',
            origin: wf.type === 'smart_pantry_audit' ? 'workflow_pantry_audit' : 'workflow_weekly_prep',
            reason: wf.type === 'smart_pantry_audit' ? 'Smart Pantry Audit workflow' : 'Weekly shopping prep workflow',
          });
          added.push(String(name));
        }
        wf.steps.push({
          name: 'Add Approved Items to Cart',
          status: 'completed',
          summary: `Added ${added.length} item(s) to Smart Cart.`,
        });
        wf.state = 'COMPLETED';
        wf.result_summary = `Added ${added.length} approved item(s) to your Smart Cart.`;
      } else {
        wf.state = 'COMPLETED';
      }
    } catch (err) {
      wf.state = 'FAILED';
      wf.error_message = err instanceof Error ? err.message : 'Workflow execution error';
    }

    wf.updated_at = new Date().toISOString();
    this.persistWorkflow(wf);
    store.persistSessionToDb(sessionId);
    return { ok: true, workflow: wf };
  }

  cancelWorkflow(sessionId: string, workflowId: string): WorkflowInstance | null {
    const wf = this.getForSession(sessionId, workflowId);
    if (!wf) return null;
    if (wf.state === 'COMPLETED' || wf.state === 'CANCELLED') return wf;
    wf.state = 'CANCELLED';
    wf.result_summary = 'Workflow cancelled cleanly.';
    wf.updated_at = new Date().toISOString();
    this.persistWorkflow(wf);
    return wf;
  }
}

export const workflowEngine = new WorkflowEngine();
