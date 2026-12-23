import { RecipeRecord } from '../catalog.js';
import { notificationEventService } from '../notifications/NotificationEventService.js';
import { nowTimestamp, store } from '../store.js';
import { inventoryService } from './inventoryService.js';

const STOPWORDS = new Set([
  'and', 'or', 'fresh', 'powder', 'leaves', 'seeds', 'oil', 'water',
  'pinch', 'tsp', 'tbsp', 'cup', 'cups',
]);

type Stock = ReturnType<typeof inventoryService.getInventory>[number];
type Portion = { name: string; quantity: string; notes: string; stockId: number; amount: number };
const source = 'My Kitchen';
const noMatch = 'No verified recipe fits your current quantities, expiry dates and dietary preferences. Check the amounts, units and dates in My Kitchen.';

// Each requirement is a distinct food. Counts and weights are independent serving
// options, never inferred conversions between pieces and grams.
const foods = {
  tomato: ['tomato', 'tomatoes'], cucumber: ['cucumber', 'cucumbers'],
  onion: ['onion', 'onions'], potato: ['potato', 'potatoes'],
  carrot: ['carrot', 'carrots'], spinach: ['spinach', 'palak'],
  apple: ['apple', 'apples'], banana: ['banana', 'bananas'],
  mango: ['mango', 'mangoes'], milk: ['milk', 'cow milk'],
  egg: ['egg', 'eggs'], rice: ['rice'], water: ['water'],
  oats: ['rolled oats', 'oats'], yogurt: ['plain yogurt', 'plain yoghurt', 'curd'],
  paneer: ['paneer'], cooked: ['cooked rice']
};
type Food = keyof typeof foods;
type Need = [Food, number, number?]; // grams or millilitres, optional whole pieces
type Plan = [string, Need[], number, string[]];
const plans: Plan[] = [
  ['Tomato cucumber salad', [['tomato',100,1],['cucumber',100,1]], 5,
    ['Dice the tomato and cucumber.', 'Toss together and serve.']],
  ['Tomato onion relish', [['tomato',100,1],['onion',50,1]], 8,
    ['Finely chop the onion and dice the tomato.', 'Mix and rest for five minutes.']],
  ['Cucumber carrot ribbons', [['cucumber',100,1],['carrot',80,1]], 6,
    ['Shave the cucumber and carrot into ribbons.', 'Twist together and serve.']],
  ['Cucumber raita', [['cucumber',100,1],['yogurt',100]], 5,
    ['Grate the cucumber.', 'Whisk the dairy base until smooth and fold in the cucumber.']],
  ['Wilted spinach', [['spinach',100,1]], 5,
    ['Place the spinach in a covered nonstick pan over low heat.', 'Turn frequently until fully wilted.']],
  ['Spinach paneer skillet', [['spinach',100,1],['paneer',80]], 12,
    ['Wilt chopped spinach in a covered nonstick pan.', 'Stir in diced paneer and heat through.']],
  ['Baked potato', [['potato',150,1]], 60,
    ['Prick the potato with a fork.', 'Bake at 200°C until tender throughout, then split open.']],
  ['Roasted potato and carrot', [['potato',150,1],['carrot',80,1]], 35,
    ['Cut both vegetables into small cubes.', 'Spread on a lined tray and roast at 200°C until tender, turning halfway.']],
  ['Soft scrambled eggs', [['egg',0,2]], 7,
    ['Beat the eggs.', 'Stir gently in a nonstick pan over low heat until fully set.']],
  ['Tomato egg scramble', [['tomato',100,1],['egg',0,2]], 10,
    ['Soften diced tomato in a covered nonstick pan.', 'Add beaten eggs and stir until fully set.']],
  ['Banana egg pancakes', [['banana',100,1],['egg',0,2]], 12,
    ['Mash banana and whisk with the eggs.', 'Cook small rounds in a nonstick pan over medium-low heat, flipping until fully cooked through.']],
  ['Steamed rice', [['rice',100],['water',200]], 25,
    ['Bring rice and water to a boil.', 'Cover and simmer gently until tender and absorbed. Rest covered for five minutes.']],
  ['Curd rice', [['cooked',150],['yogurt',100]], 4,
    ['Loosen the cooked rice with a fork.', 'Fold in the dairy base and serve.']],
  ['Apple oat porridge', [['apple',100,1],['oats',40],['milk',200]], 12,
    ['Grate the apple.', 'Simmer with oats and milk, stirring until tender.']],
  ['Banana milkshake', [['banana',100,1],['milk',200]], 3,
    ['Peel and slice the banana.', 'Blend with the milk until smooth.']],
  ['Mango yogurt bowl', [['mango',120,1],['yogurt',100]], 4,
    ['Dice the mango flesh.', 'Mash half into the dairy base and top with the remaining fruit.']],
  ['Frozen banana cream', [['banana',100,1]], 185,
    ['Peel, slice and freeze the banana until solid.', 'Pulse in a food processor until creamy.']],
  ['Baked apple slices', [['apple',120,1]], 22,
    ['Core and slice the apple.', 'Bake on a lined tray at 180°C until soft.']],
  ['Apple banana fruit bowl', [['apple',100,1],['banana',100,1]], 5,
    ['Core and dice the apple.', 'Peel and slice the banana and toss with the apple.']]
];

function allowedFoods(sessionId: string) {
  const user = store.ensureUserSession(sessionId);
  const profile = store.getOrCreateHealthProfile(sessionId);
  const allowed = new Set(Object.keys(foods) as Food[]);
  const exclude = (...keys: Food[]) => keys.forEach(key => allowed.delete(key));
  for (const value of [user.diet_mode, profile.diet]) {
    const norm = String(value || '').toLowerCase().replace(/[ _-]/g, '');
    if (!norm) continue;
    switch (norm) {
      case 'all': case 'nonveg': case 'nonvegetarian': case 'omnivore':
      case 'none': case 'balanced': case 'pescatarian': break;
      case 'jain': exclude('egg','potato','onion','carrot'); break;
      case 'veg': case 'vegetarian': exclude('egg'); break;
      case 'vegan': case 'plantbased': exclude('milk','paneer','yogurt','egg'); break;
      case 'glutenfree': exclude('oats'); break;
      case 'dairyfree': exclude('milk','paneer','yogurt'); break;
      default: allowed.clear();
    }
  }
  for (const entry of [...(user.allergies || []), ...(profile.allergies || [])]) {
    const key = String(entry || '').trim().toLowerCase().replace(/ allergy$/, '');
    if (!key) continue;
    if (/^(milk|dairy|cow milk|lactose|lactose intolerance|casein|whey)$/.test(key)) exclude('milk','paneer','yogurt');
    else if (/^(gluten|wheat|oat|oats)$/.test(key)) exclude('oats');
    else if (/^(nuts?|tree nuts?|peanuts?|soy|soya|fish|shellfish|sesame|none)$/.test(key)) continue;
    else if (/^(rice|cooked rice)$/.test(key)) exclude('rice','cooked');
    else {
      const food = (Object.keys(foods) as Food[]).find(f => foods[f].includes(key));
      if (food) exclude(food);
      else allowed.clear(); // unknown free-text restriction
    }
  }
  return allowed;
}

function measure(item: Stock, [food, base, count]: Need): Portion | undefined {
  if (!foods[food].includes(item.name.trim().toLowerCase())) return;
  const unit = item.unit.trim().toLowerCase();
  const liquid = food === 'milk' || food === 'water';
  let amount: number | undefined;
  if (/^(pcs?|pieces?|units?|nos?|each)$/.test(unit) || (food === 'spinach' && /^bunch(es)?$/.test(unit))) amount = count;
  else if (liquid ? /^(ml|millilitres?|milliliters?)$/.test(unit) : /^(g|gm|grams?)$/.test(unit)) amount = base;
  else if (liquid ? /^(l|litres?|liters?)$/.test(unit) : /^(kg|kilograms?)$/.test(unit)) amount = base / 1000;
  if (!amount || !Number.isFinite(item.quantity) || item.quantity < amount) return;
  return { stockId: item.id, amount, name: item.name, quantity: amount + ' ' + item.unit,
    notes: 'Expires ' + item.expiry_date };
}

function candidates(sessionId: string, focus?: number) {
  const allowed = allowedFoods(sessionId);
  const stock = inventoryService.getInventory(sessionId, null, 'active')
    .filter(i => i.days_left != null && i.days_left >= 0 && i.expiry_date &&
      Number.isFinite(Date.parse(i.expiry_date)) && new Date(i.expiry_date).toISOString().slice(0,10) === i.expiry_date)
    .sort((a,b) => a.days_left! - b.days_left!);
  return plans.flatMap(([title, needs, minutes, steps]) => {
    const ingredients: Portion[] = [];
    let first = Infinity;
    for (const need of needs) {
      if (!allowed.has(need[0])) return [];
      const item = stock.find(i => (!focus || i.id === focus) && measure(i, need))
        || stock.find(i => measure(i, need));
      if (!item) return [];
      first = Math.min(first, item.days_left!);
      ingredients.push(measure(item, need)!);
    }
    if (focus !== undefined && !ingredients.some(i => i.stockId === focus)) return [];
    return [{ title, ingredients, minutes, steps, first }];
  }).sort((a,b) => a.first - b.first || b.ingredients.length - a.ingredients.length);
}

function verified(recipe: RecipeRecord, stock: Stock[], allowed: Set<Food>) {
  const plan = plans.find(([title]) => title === recipe.title);
  if (!plan || plan[1].length !== recipe.ingredients.length) return false;
  return plan[1].every((need, index) => {
    const part = recipe.ingredients[index] as Portion;
    const row = stock.find(i => i.id === part.stockId);
    if (!row || !allowed.has(need[0]) || row.days_left == null || row.days_left < 0) return false;
    const current = measure(row, need);
    return current && current.amount === part.amount && current.name === part.name &&
      current.quantity === part.quantity && current.notes === part.notes;
  });
}

class RecipeService {
  getAllRecipes(sessionId?: string): RecipeRecord[] {
    return store.recipes
      .filter((r) => !sessionId || r.family_id === null || r.family_id === sessionId)
      .sort((a, b) => b.id - a.id);
  }

  getRecipeById(recipeId: number): RecipeRecord | null {
    return store.recipes.find((r) => r.id === recipeId) || null;
  }

  matchRecipesForUser(sessionId: string) {
    const allActive = inventoryService.getInventory(sessionId);
    // Exclude expired items so unsafe expired stock is never matched as cookable ingredients
    const safeItems = allActive.filter((it) => it.status !== 'expired');
    const allowed = allowedFoods(sessionId);
    const recipes = this.getAllRecipes(sessionId).filter(r =>
      r.source_person !== source || verified(r, safeItems, allowed));

    const results = recipes.map((rec) => {
      const ingList = rec.ingredients || [];
      let matchedCount = 0;
      const missingItems: string[] = [];
      const availableItems: string[] = [];
      const expiringMatchedSet = new Set<string>();

      for (const ing of ingList) {
        if (rec.source_person === source) {
          const item = safeItems.find(i => i.id === (ing as Portion).stockId)!;
          availableItems.push(item.name);
          matchedCount++;
          if (item.status === 'today' || item.status === 'soon') expiringMatchedSet.add(item.name);
          continue;
        }
        const rawName = typeof ing === 'object' && ing ? ing.name || '' : String(ing);
        const cleanName = rawName.toLowerCase().replace(/\(.*?\)/g, '').trim();

        let matchedUserItem: any = null;
        for (const uItem of safeItems) {
          const uClean = uItem.name.toLowerCase().replace(/\(.*?\)/g, '').trim();
          if (uClean.includes(cleanName) || cleanName.includes(uClean)) {
            matchedUserItem = uItem;
            break;
          }
          const uStem = uClean.replace(/es$/, '').replace(/s$/, '');
          const nameStem = cleanName.replace(/es$/, '').replace(/s$/, '');
          if (uStem.length >= 3 && (uStem.includes(nameStem) || nameStem.includes(uStem))) {
            matchedUserItem = uItem;
            break;
          }
          const uWords = new Set(uClean.match(/\w+/g) || []);
          const nameWords = new Set(cleanName.match(/\w+/g) || []);
          let overlap = false;
          for (const w of uWords) {
            if (nameWords.has(w) && !STOPWORDS.has(w)) {
              overlap = true;
              break;
            }
          }
          if (overlap) {
            matchedUserItem = uItem;
            break;
          }
        }

        if (matchedUserItem) {
          matchedCount += 1;
          availableItems.push(rawName);
          if (matchedUserItem.status === 'today' || matchedUserItem.status === 'soon') {
            expiringMatchedSet.add(matchedUserItem.name);
          }
        } else {
          missingItems.push(rawName);
        }
      }

      const totalIngs = Math.max(1, ingList.length);
      const matchPct = Math.floor((matchedCount / totalIngs) * 100);
      const usesExpiringItems = [...expiringMatchedSet];
      const isFullyCookable = missingItems.length === 0 && matchedCount > 0;

      return {
        ...rec,
        match_percentage: matchPct,
        matched_count: matchedCount,
        total_ingredients: totalIngs,
        available_items: availableItems,
        missing_items: missingItems,
        uses_expiring_items: usesExpiringItems,
        expiring_matches_count: usesExpiringItems.length,
        is_fully_cookable: isFullyCookable,
        safety_note:
          missingItems.length > 0
            ? `Missing ${missingItems.length} ingredient(s): ${missingItems.join(', ')}`
            : 'All required ingredients available in safe pantry stock.',
        can_cook_now: matchPct >= 50,
      };
    });

    return results.sort((a, b) => {
      // Prioritize recipes rescuing soon-to-expire safe items, then full cookability, then match %
      if (a.expiring_matches_count !== b.expiring_matches_count) {
        return b.expiring_matches_count - a.expiring_matches_count;
      }
      if (a.match_percentage !== b.match_percentage) {
        return b.match_percentage - a.match_percentage;
      }
      return (b.is_fully_cookable ? 1 : 0) - (a.is_fully_cookable ? 1 : 0);
    });
  }

  getSurplusFoodForRescue(sessionId: string) {
    const activeItems = inventoryService.getInventory(sessionId, null, 'active');
    const warningDays = inventoryService.getExpiryWarningDays(sessionId);
    const matchedRecipes = this.matchRecipesForUser(sessionId);

    const suitableItems: any[] = [];
    const excludedUnsafe: any[] = [];

    for (const it of activeItems) {
      if (it.status === 'expired') {
        excludedUnsafe.push({
          id: it.id,
          name: it.name,
          category: it.category,
          quantity: it.quantity,
          unit: it.unit,
          expiry_date: it.expiry_date,
          days_left: it.days_left,
          safe_for_donation: false,
          safety_reason: 'Expired item — unsafe for donation or consumption. Discard safely.',
        });
        continue;
      }

      const days = it.days_left;
      const isSoonOrToday = days !== null && days !== undefined && days >= 0 && days <= Math.max(warningDays, 3);
      const isSurplusQty = Number(it.quantity || 0) >= 2;
      if (!isSoonOrToday && !isSurplusQty) continue;

      const safeForDonation = days === null || days === undefined || days >= 1;
      const rescueChannel =
        days === 0
          ? 'Cook / Freeze Today'
          : safeForDonation
          ? 'Safe to Share / Donate or Cook'
          : 'Priority Home Use';

      const donationRecommendation =
        days === 0
          ? `Expires today (${it.expiry_date}). Best cooked, frozen, or processed immediately at home rather than donated.`
          : safeForDonation
          ? `Safe with ${days !== null && days !== undefined ? `${days} day(s)` : 'active shelf life'} left${it.expiry_date ? ` (until ${it.expiry_date})` : ''}. Suitable to share with neighbours, community fridge, or cook today.`
          : `Prioritize for today's meal prep.`;

      const relatedRecipes = matchedRecipes
        .filter((r) =>
          (r.available_items || []).some((a: string) =>
            a.toLowerCase().includes(it.name.toLowerCase()) ||
            it.name.toLowerCase().includes(a.toLowerCase())
          )
        )
        .slice(0, 2)
        .map((r) => ({ id: r.id, title: r.title, cook_time: r.cooking_time_minutes }));

      suitableItems.push({
        id: it.id,
        name: it.name,
        category: it.category,
        quantity: it.quantity,
        unit: it.unit,
        expiry_date: it.expiry_date,
        days_left: it.days_left,
        status: it.status,
        badge_text: it.badge_text,
        is_surplus_qty: isSurplusQty,
        is_expiring_soon: isSoonOrToday,
        safe_for_donation: safeForDonation,
        rescue_channel: rescueChannel,
        donation_recommendation: donationRecommendation,
        matching_recipes: relatedRecipes,
      });
    }

    suitableItems.sort((a, b) => (a.days_left ?? 999) - (b.days_left ?? 999));

    return {
      suitable_items: suitableItems,
      excluded_unsafe: excludedUnsafe,
      summary: {
        suitable_count: suitableItems.length,
        donation_ready_count: suitableItems.filter((i) => i.safe_for_donation).length,
        cook_urgent_count: suitableItems.filter((i) => !i.safe_for_donation).length,
        excluded_expired_count: excludedUnsafe.length,
      },
    };
  }

  suggestFromKitchen(sessionId: string, focusItemId?: number | string | null) {
    const focus = focusItemId == null ? undefined : Number(focusItemId);
    const options = candidates(sessionId, focus).slice(0, 8);
    if (!options.length) return [];
    const records = options.map(({title, ingredients, minutes, steps}) => {
      const existing = store.recipes.find(r => r.family_id === sessionId &&
        r.source_person === source && r.title === title &&
        JSON.stringify(r.ingredients) === JSON.stringify(ingredients));
      if (existing) return existing;
      const record: RecipeRecord = {
        id: store.nextId('recipes'), family_id: sessionId, source_person: source,
        title, name: title, recipe_name: title, category: source, occasion: 'Food Rescue',
        description: ingredients.map(i => i.quantity + ' ' + i.name).join(' · '),
        ingredients, steps: steps.map((instruction, i) => ({step_number: i+1, instruction})),
        cooking_time_minutes: minutes, cook_time: minutes, serves: 1,
        tips: [], tips_list: [], difficulty: 'Easy', image_url: 'food_rescue',
        created_at: nowTimestamp(),
      };
      store.recipes.push(record);
      return record;
    });
    void notificationEventService.emitEvent({
      sessionId, category: 'recipes', eventType: 'recipe.rescue_generated',
      priority: 'normal', title: records[0].title,
      message: 'Recipe suggestions from My Kitchen are ready.',
      actionLabel: 'View recipes', actionUrl: '/food-rescue',
      dedupeKey: 'recipe_gen:' + records[0].id,
    });
    return records;
  }

  async generatePantryRescueRecipe(sessionId: string, focusItemId?: number | string | null) {
    const [recipe] = this.suggestFromKitchen(sessionId, focusItemId);
    if (!recipe) throw new Error(noMatch);
    return recipe;
  }

  cookSuggestion(sessionId: string, recipe: RecipeRecord) {
    if (!verified(recipe, inventoryService.getInventory(sessionId), allowedFoods(sessionId))) return false;
    for (const part of recipe.ingredients as Portion[]) {
      inventoryService.consumeItem(sessionId, part.stockId, part.amount);
    }
    return true;
  }
}

export const recipeService = new RecipeService();
