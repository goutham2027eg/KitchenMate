import { ThinkingLevel } from '@google/genai';
import { getGeminiClient, MAYA_TEXT_MODEL } from '../geminiClient.js';
import { MealPlanDay, MealSlot, nowTimestamp, store, WeeklyMealPlan } from '../store.js';
import { insightsService } from './insightsService.js';
import { inventoryService } from './inventoryService.js';
import { priceService } from './priceService.js';
import { addCartItem, getCartItems } from './replenishmentService.js';

const WEEK_DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

function extractJson(text: string): string | null {
  if (!text) return null;
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
  if (fenced) return fenced[1].trim();
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1);
  }
  return null;
}

class MealPlanService {
  getMealPlan(sessionId: string): WeeklyMealPlan {
    const existing = store.mealPlans.get(sessionId);
    if (existing) return existing;
    const starter = this.buildSmartFallbackPlan(sessionId, 'balanced');
    store.mealPlans.set(sessionId, starter);
    return starter;
  }

  async generateWeeklyPlan(
    sessionId: string,
    options: { focus?: string; maxPrepMinutes?: number } = {}
  ): Promise<WeeklyMealPlan> {
    const focus = String(options.focus || 'balanced').trim().toLowerCase();
    const maxPrep = Number(options.maxPrepMinutes || 35);
    const items = inventoryService.getInventory(sessionId);
    const profile = store.getOrCreateHealthProfile(sessionId);
    const user = store.ensureUserSession(sessionId);

    const urgentItems = items
      .filter((i) => i.status === 'expired' || i.status === 'today' || i.status === 'soon')
      .map((i) => `${i.name} (${i.quantity} ${i.unit}, ${i.badge_text})`);
    const allPantryNames = items.map((i) => i.name);

    const ai = getGeminiClient();
    if (ai) {
      try {
        const prompt = `Create a practical, appetizing 7-day Indian & global homestyle weekly meal plan for a Kitchen Mate household.
User Profile:
- Diet: ${profile.diet || user.diet_mode || 'balanced'}
- Allergies to STRICTLY avoid: ${JSON.stringify(profile.allergies || [])}
- Health Conditions: ${JSON.stringify(profile.conditions || [])}
- Daily Targets: ~${user.daily_calorie_target || 2000} kcal, ~${user.daily_protein_target || 65}g protein
- Focus style: ${focus} (max ~${maxPrep} mins prep where possible)
- Urgent Expiring Pantry Items to prioritize on Monday–Wednesday: ${urgentItems.length ? urgentItems.join('; ') : 'None urgent'}
- All Available Pantry Stock: ${allPantryNames.length ? allPantryNames.join(', ') : 'Basic Indian pantry staples'}

Return ONLY valid JSON matching this exact structure:
{
  "pantry_items_rescued": ["Item1", "Item2"],
  "days": [
    {
      "day": "Monday",
      "breakfast": { "title": "...", "prep_minutes": 15, "calories": 380, "protein_g": 14, "uses_pantry": ["..."], "missing_ingredients": ["..."], "notes": "Short practical tip" },
      "lunch": { "title": "...", "prep_minutes": 25, "calories": 580, "protein_g": 22, "uses_pantry": ["..."], "missing_ingredients": ["..."], "notes": "..." },
      "dinner": { "title": "...", "prep_minutes": 25, "calories": 520, "protein_g": 20, "uses_pantry": ["..."], "missing_ingredients": ["..."], "notes": "..." }
    }
  ]
}
Include all 7 days Monday through Sunday.`;

        const resp = await ai.models.generateContent({
          model: MAYA_TEXT_MODEL,
          contents: prompt,
          config: {
            responseMimeType: 'application/json',
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          },
        });
        const clean = extractJson(resp.text || '');
        if (clean) {
          const parsed = JSON.parse(clean);
          if (Array.isArray(parsed.days) && parsed.days.length >= 7) {
            const normalizedDays: MealPlanDay[] = WEEK_DAYS.map((dayName, idx) => {
              const rawDay = parsed.days[idx] || {};
              return {
                day: dayName,
                breakfast: this.normalizeSlot(rawDay.breakfast, 'Warm Homestyle Breakfast', 15, 360, 14),
                lunch: this.normalizeSlot(rawDay.lunch, 'Balanced Pantry Lunch Bowl', 25, 580, 22),
                dinner: this.normalizeSlot(rawDay.dinner, 'Light Comfort Dinner', 25, 500, 20),
              };
            });

            const plan: WeeklyMealPlan = {
              session_id: sessionId,
              focus,
              diet: profile.diet || user.diet_mode || 'balanced',
              generated_at: nowTimestamp(),
              engine: MAYA_TEXT_MODEL,
              pantry_items_rescued: Array.isArray(parsed.pantry_items_rescued)
                ? parsed.pantry_items_rescued.map(String).slice(0, 8)
                : items.slice(0, 4).map((i) => i.name),
              days: normalizedDays,
            };
            store.mealPlans.set(sessionId, plan);
            return plan;
          }
        }
      } catch (err) {
        console.warn('[MealPlanService] Gemini generation failed, using pantry-aware planner:', (err as Error)?.message || err);
      }
    }

    const fallback = this.buildSmartFallbackPlan(sessionId, focus);
    store.mealPlans.set(sessionId, fallback);
    return fallback;
  }

  private normalizeSlot(raw: any, fallbackTitle: string, defPrep: number, defCal: number, defPro: number): MealSlot {
    return {
      title: String(raw?.title || fallbackTitle).trim(),
      prep_minutes: Math.max(5, Math.min(120, Number(raw?.prep_minutes) || defPrep)),
      calories: Math.max(120, Math.min(1500, Number(raw?.calories) || defCal)),
      protein_g: Math.max(2, Math.min(100, Number(raw?.protein_g) || defPro)),
      uses_pantry: Array.isArray(raw?.uses_pantry) ? raw.uses_pantry.map(String).filter(Boolean) : [],
      missing_ingredients: Array.isArray(raw?.missing_ingredients)
        ? raw.missing_ingredients.map(String).filter(Boolean)
        : [],
      notes: raw?.notes ? String(raw.notes).trim() : '',
      cooked: Boolean(raw?.cooked),
    };
  }

  private buildSmartFallbackPlan(sessionId: string, focus: string): WeeklyMealPlan {
    const items = inventoryService.getInventory(sessionId);
    const profile = store.getOrCreateHealthProfile(sessionId);
    const diet = (profile.diet || 'vegetarian').toLowerCase();
    const isVegan = diet === 'vegan';
    const isJain = diet === 'jain';
    const pantryNames = items.map((i) => i.name);
    const lowerPantry = pantryNames.map((n) => n.toLowerCase());

    const matchPantry = (candidates: string[]): [string[], string[]] => {
      const used: string[] = [];
      const missing: string[] = [];
      for (const c of candidates) {
        const cl = c.toLowerCase();
        const foundIdx = lowerPantry.findIndex((p) => p.includes(cl) || cl.includes(p.split(' ')[0]));
        if (foundIdx >= 0) used.push(pantryNames[foundIdx]);
        else missing.push(c);
      }
      return [used, missing];
    };

    const isHighProtein = focus === 'high-protein';
    const isQuick = focus === 'quick';

    const templates: Array<{ b: [string, number, number, number, string[]]; l: [string, number, number, number, string[]]; d: [string, number, number, number, string[]] }> = [
      {
        b: [isVegan ? 'Spiced Tomato Toast & Oats' : 'Cardamom Milk Toast & Oats', 10, 390, isHighProtein ? 18 : 13, isVegan ? ['Whole Wheat Bread', 'Oats', 'Country Tomatoes'] : ['Fresh Dairy Milk', 'Whole Wheat Bread']],
        l: [isJain ? 'Tomato Basmati Pulao & Dal' : 'Homestyle Tomato Rice & Moong Dal', 22, 590, isHighProtein ? 24 : 18, ['Country Tomatoes', 'Basmati Rice', 'Moong Dal']],
        d: [isQuick ? '15-Min Masala Khichdi' : 'Tadka Dal with Steamed Basmati Rice', 20, 510, 21, ['Basmati Rice', 'Yellow Dal', 'Ghee']],
      },
      {
        b: ['Vegetable Rava Upma with Peanuts', 15, 380, 12, ['Rava (Semolina)', 'Country Tomatoes', 'Peanuts']],
        l: [isVegan ? 'Chickpea Spinach Bowl & Rice' : 'Paneer Bhurji Wrap & Curd', 20, 610, isHighProtein ? 30 : 24, isVegan ? ['Chickpeas', 'Spinach', 'Basmati Rice'] : ['Paneer', 'Whole Wheat Bread', 'Curd']],
        d: ['South Indian Sambar & Soft Idli', 25, 490, 17, ['Toor Dal', 'Idli Batter', 'Country Tomatoes']],
      },
      {
        b: ['Moong Dal Chilla with Mint Chutney', 15, 370, 20, ['Moong Dal', 'Coriander Leaves', 'Ginger']],
        l: ['Rajma Masala & Jeera Basmati Rice', 28, 630, 24, ['Rajma', 'Basmati Rice', 'Country Tomatoes']],
        d: ['Light Vegetable Dalia Porridge', 18, 450, 15, ['Broken Wheat', 'Carrots', 'Green Peas']],
      },
      {
        b: ['Poha with Roasted Peanuts & Lemon', 12, 360, 11, ['Poha', 'Peanuts', 'Lemon']],
        l: [isVegan ? 'Tofu Stir-Fry & Brown Rice' : 'Palak Paneer & Whole Wheat Roti', 25, 620, 28, isVegan ? ['Tofu', 'Spinach', 'Basmati Rice'] : ['Spinach', 'Paneer', 'Whole Wheat Atta']],
        d: ['Lemon Pepper Rasam & Steamed Rice', 18, 470, 13, ['Country Tomatoes', 'Basmati Rice', 'Black Pepper']],
      },
      {
        b: [isVegan ? 'Peanut Butter Banana Toast' : 'Masala Omelette / Besan Toast & Milk', 10, 410, 20, isVegan ? ['Whole Wheat Bread', 'Bananas', 'Peanut Butter'] : ['Whole Wheat Bread', 'Fresh Dairy Milk', 'Besan']],
        l: ['Chole Masala & Jeera Rice', 25, 640, 23, ['Chickpeas', 'Basmati Rice', 'Country Tomatoes']],
        d: ['Stir-Fried Veggies & Millet Roti', 20, 480, 16, ['Bell Peppers', 'Millet Flour', 'Cumin']],
      },
      {
        b: ['Crispy Masala Dosa & Coconut Chutney', 20, 430, 12, ['Dosa Batter', 'Potatoes', 'Coconut']],
        l: ['Vegetable Biryani with Cooling Raita', 30, 650, 19, ['Basmati Rice', 'Mixed Vegetables', isVegan ? 'Coconut Yogurt' : 'Curd']],
        d: ['Roasted Tomato Soup & Grilled Sandwich', 15, 460, 15, ['Country Tomatoes', 'Whole Wheat Bread']],
      },
      {
        b: [isVegan ? 'Chia Fruit Bowl with Almonds' : 'Fresh Fruit Yogurt & Granola Parfait', 8, 370, 16, isVegan ? ['Oats', 'Almonds', 'Seasonal Fruit'] : ['Fresh Dairy Milk', 'Curd', 'Almonds']],
        l: ['Sunday Dal Makhani & Steamed Rice', 30, 640, 24, ['Black Urad Dal', 'Basmati Rice', 'Country Tomatoes']],
        d: ['Comfort Vegetable Pulao & Cucumber Salad', 20, 490, 15, ['Basmati Rice', 'Cucumber', 'Green Peas']],
      },
    ];

    const rescuedSet = new Set<string>();
    const days: MealPlanDay[] = WEEK_DAYS.map((day, idx) => {
      const tpl = templates[idx % templates.length];
      const make = (entry: [string, number, number, number, string[]]): MealSlot => {
        const [used, missing] = matchPantry(entry[4]);
        used.forEach((u) => rescuedSet.add(u));
        return {
          title: entry[0],
          prep_minutes: isQuick ? Math.min(entry[1], 18) : entry[1],
          calories: entry[2],
          protein_g: entry[3],
          uses_pantry: used,
          missing_ingredients: missing,
          notes: used.length > 0 ? `Uses ${used[0]} from your pantry` : 'Fresh homestyle prep',
          cooked: false,
        };
      };
      return {
        day,
        breakfast: make(tpl.b),
        lunch: make(tpl.l),
        dinner: make(tpl.d),
      };
    });

    return {
      session_id: sessionId,
      focus,
      diet,
      generated_at: nowTimestamp(),
      engine: 'pantry-smart-planner',
      pantry_items_rescued: Array.from(rescuedSet).slice(0, 8),
      days,
    };
  }

  updateMealSlot(
    sessionId: string,
    dayIndex: number,
    mealType: 'breakfast' | 'lunch' | 'dinner',
    patch: Partial<MealSlot>
  ): WeeklyMealPlan {
    const plan = this.getMealPlan(sessionId);
    const day = plan.days[dayIndex];
    if (!day || !['breakfast', 'lunch', 'dinner'].includes(mealType)) {
      throw new Error('Invalid meal slot');
    }
    const current = day[mealType];
    day[mealType] = {
      ...current,
      title: patch.title !== undefined ? String(patch.title).trim() || current.title : current.title,
      prep_minutes: patch.prep_minutes !== undefined ? Math.max(5, Number(patch.prep_minutes) || current.prep_minutes) : current.prep_minutes,
      calories: patch.calories !== undefined ? Math.max(100, Number(patch.calories) || current.calories) : current.calories,
      protein_g: patch.protein_g !== undefined ? Math.max(1, Number(patch.protein_g) || current.protein_g) : current.protein_g,
      notes: patch.notes !== undefined ? String(patch.notes) : current.notes,
      cooked: patch.cooked !== undefined ? Boolean(patch.cooked) : current.cooked,
    };
    return plan;
  }

  syncMissingToCart(sessionId: string) {
    const plan = this.getMealPlan(sessionId);
    const existingCart = new Set(getCartItems(sessionId).map((c) => c.name.toLowerCase()));
    const pantryLower = inventoryService.getInventory(sessionId).map((i) => i.name.toLowerCase());

    const missingMap = new Map<string, number>();
    for (const d of plan.days) {
      for (const slot of [d.breakfast, d.lunch, d.dinner]) {
        if (slot.cooked) continue;
        for (const ing of slot.missing_ingredients || []) {
          const clean = ing.trim();
          if (!clean) continue;
          const lower = clean.toLowerCase();
          const alreadyInPantry = pantryLower.some((p) => p.includes(lower) || lower.includes(p));
          if (!alreadyInPantry && !existingCart.has(lower)) {
            missingMap.set(clean, (missingMap.get(clean) || 0) + 1);
          }
        }
      }
    }

    const added: any[] = [];
    for (const [name] of missingMap) {
      const item = addCartItem({
        sessionId,
        name,
        quantity: 1,
        unit: 'pack',
        origin: 'meal_plan',
        reason: 'Required for your 7-day Meal Plan',
      });
      added.push(item);
    }

    return {
      added_count: added.length,
      items: added,
    };
  }

  async getKitchenCoachBrief(sessionId: string) {
    const insights = insightsService.getInsights(sessionId);
    const priceSummary = priceService.getPriceIntelligenceSummary(sessionId);
    const items = inventoryService.getInventory(sessionId);
    const profile = store.getOrCreateHealthProfile(sessionId);

    const urgent = items.filter((i) => i.status === 'expired' || i.status === 'today' || i.status === 'soon');
    const rising = priceSummary.rising_products || [];

    const ai = getGeminiClient();
    if (ai) {
      try {
        const prompt = `You are a practical Kitchen Mate nutrition, budgeting, and zero-waste coach.
Household Live Snapshot:
- Active pantry items: ${items.length} (total value ₹${insights.kpis.total_pantry_value}, freshness ${insights.kpis.freshness_score}%)
- Urgent expiring items: ${urgent.map((u) => `${u.name} (${u.badge_text})`).join(', ') || 'None'}
- Food saved count: ${insights.kpis.food_saved_count}, Waste loss: ₹${insights.kpis.waste_cost}
- Monthly grocery spend: ₹${priceSummary.spending.current_month_spending}
- Rising price items: ${rising.slice(0, 3).map((r: any) => `${r.product_name} (+${r.change_pct}%)`).join(', ') || 'None'}
- Health profile: diet=${profile.diet}, conditions=${JSON.stringify(profile.conditions)}, allergies=${JSON.stringify(profile.allergies)}

Return ONLY JSON:
{
  "headline": "One punchy 1-sentence weekly coaching headline",
  "estimated_monthly_savings_inr": 450,
  "tips": [
    { "category": "Zero Waste|Smart Budget|Nutrition", "title": "Short title", "detail": "Concrete 1-sentence actionable tip referencing their real pantry or spending data." }
  ]
}
Provide exactly 3 tips.`;

        const resp = await ai.models.generateContent({
          model: MAYA_TEXT_MODEL,
          contents: prompt,
          config: {
            responseMimeType: 'application/json',
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          },
        });
        const clean = extractJson(resp.text || '');
        if (clean) {
          const parsed = JSON.parse(clean);
          if (parsed && parsed.headline && Array.isArray(parsed.tips)) {
            return { ...parsed, engine: MAYA_TEXT_MODEL };
          }
        }
      } catch {
        // Fall through to deterministic coach
      }
    }

    const tips = [
      {
        category: 'Zero Waste',
        title: urgent.length > 0 ? `Cook ${urgent[0].name} First` : 'Freshness Buffer Strong',
        detail:
          urgent.length > 0
            ? `${urgent.length} item(s) including ${urgent[0].name} need priority use — schedule them into tonight's meal plan to avoid ₹${Math.round(urgent.reduce((s, i) => s + (i.cost || 45), 0))} in spoilage.`
            : 'All tracked pantry stock is comfortably fresh. Keep logging expiry dates when unpacking groceries.',
      },
      {
        category: 'Smart Budget',
        title: rising.length > 0 ? `Price Watch: ${rising[0].product_name}` : 'Optimize Weekly Restocks',
        detail:
          rising.length > 0
            ? `${rising[0].product_name} rose ${rising[0].change_pct}% recently — compare alternate stores in Price Intel before restocking.`
            : `Your active pantry holds ₹${Math.round(insights.kpis.total_pantry_value)} of value; syncing your 7-day meal plan prevents duplicate buys.`,
      },
      {
        category: 'Nutrition',
        title: `Aligned for ${profile.diet || 'Balanced'} Dining`,
        detail:
          profile.conditions.length > 0
            ? `Screening packaged foods against ${profile.conditions.join(', ')} keeps hidden sodium and added sugar out of daily meals.`
            : 'Pair pantry grains with lentils, curd, or fresh produce across your weekly plan to hit steady daily protein targets.',
      },
    ];

    return {
      headline:
        urgent.length > 0
          ? `Rescuing ${urgent.length} expiring pantry item(s) this week can protect your grocery budget immediately.`
          : `Your kitchen is running at ${insights.kpis.freshness_score}% freshness with ₹${Math.round(insights.kpis.total_pantry_value)} stocked.`,
      estimated_monthly_savings_inr: Math.max(250, Math.round(insights.kpis.waste_cost + urgent.length * 110)),
      tips,
      engine: 'kitchen-coach-local',
    };
  }
}

export const mealPlanService = new MealPlanService();
