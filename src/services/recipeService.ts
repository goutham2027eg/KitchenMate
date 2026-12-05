import { ThinkingLevel } from '@google/genai';
import { getGeminiClient, MAYA_TEXT_MODEL } from '../geminiClient.js';
import { RecipeRecord } from '../catalog.js';
import { notificationEventService } from '../notifications/NotificationEventService.js';
import { nowTimestamp, store } from '../store.js';
import { extractJson } from '../utils/common.js';
import { inventoryService } from './inventoryService.js';

const STOPWORDS = new Set([
  'and', 'or', 'fresh', 'powder', 'leaves', 'seeds', 'oil', 'water',
  'pinch', 'tsp', 'tbsp', 'cup', 'cups',
]);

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
    const recipes = this.getAllRecipes(sessionId);

    const results = recipes.map((rec) => {
      const ingList = rec.ingredients || [];
      let matchedCount = 0;
      const missingItems: string[] = [];
      const availableItems: string[] = [];
      const expiringMatchedSet = new Set<string>();

      for (const ing of ingList) {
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

  async generatePantryRescueRecipe(sessionId: string, focusItemId?: number | string | null) {
    const userItems = inventoryService.getInventory(sessionId);
    if (userItems.length === 0) {
      throw new Error('No pantry items available to rescue. Please add grocery items first!');
    }

    let primaryItem: any = null;
    if (focusItemId !== undefined && focusItemId !== null && String(focusItemId).trim() !== '') {
      primaryItem = userItems.find((it) => String(it.id) === String(focusItemId)) || null;
      if (primaryItem && primaryItem.status === 'expired') {
        throw new Error(`Safety Block: ${primaryItem.name} is expired and cannot be converted into a safe recipe.`);
      }
    }

    const safeUserItems = userItems.filter((it) => it.status !== 'expired');
    if (safeUserItems.length === 0) {
      throw new Error('Only expired items remain in pantry. Please discard expired items safely rather than cooking them.');
    }

    if (!primaryItem) {
      const priority = (st: string) => (st === 'today' ? 0 : st === 'soon' ? 1 : 2);
      primaryItem = [...safeUserItems].sort((a, b) => priority(a.status) - priority(b.status))[0];
    }

    const primaryName: string = primaryItem.name || 'Pantry Item';
    const otherNames = safeUserItems
      .filter((it) => it.id !== primaryItem.id)
      .map((it) => it.name)
      .slice(0, 6);
    const otherStr = otherNames.length ? otherNames.join(', ') : 'Standard kitchen spices and water';

    let structured: any = null;

    const ai = getGeminiClient();
    if (ai) {
      try {
        const prompt = `You are an expert Indian home chef and zero-waste food rescue specialist.
Create an authentic, creative, and delicious food rescue recipe specifically designed to use:
- Primary Ingredient to Rescue: ${primaryName}
- Other Available Pantry Items: ${otherStr}

Return ONLY valid JSON with keys: recipe_name, category, occasion, description, ingredients (array of {name, quantity, notes}), steps (array of {step_number, instruction, duration_minutes, tips}), cooking_time_minutes, serves, tips (array of strings), difficulty.`;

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
          structured = JSON.parse(clean);
        }
      } catch {
        // Fallback to instant culinary heuristics
      }
    }

    if (!structured) {
      const lower = primaryName.toLowerCase();
      if (['complan', 'chocolate', 'horlicks', 'bournvita', 'cocoa', 'malt'].some((w) => lower.includes(w))) {
        structured = {
          recipe_name: `Creamy ${primaryName} Comfort Mug Pudding & Thickshake`,
          category: 'Dessert / Beverages',
          occasion: 'Food Rescue',
          description: `Rescue your ${primaryName} into a luxurious warm chocolate pudding or velvety chilled thickshake in under 10 minutes.`,
          ingredients: [
            { name: primaryName, quantity: '3-4 tbsp', notes: 'Hero pantry ingredient' },
            { name: 'Milk or Warm Water', quantity: '1 cup', notes: 'To dissolve and thicken' },
            { name: 'Sugar or Jaggery', quantity: '1 tsp', notes: 'To taste' },
            { name: 'Pinch of Cinnamon or Nutmeg', quantity: '1 pinch', notes: 'Aromatic touch' },
          ],
          steps: [
            { step_number: 1, instruction: 'In a saucepan or microwave mug, warm 1 cup of milk or water over gentle heat.', duration_minutes: 3, tips: 'Do not overheat or boil rapidly.' },
            { step_number: 2, instruction: `Whisk in 3-4 tbsp of ${primaryName} continuously until smooth and creamy with zero lumps.`, duration_minutes: 2, tips: 'Whisking vigorously creates a cafe-style frothy head.' },
            { step_number: 3, instruction: 'Simmer for 2 minutes on low flame to thicken into a comforting dessert, or chill for 15 minutes for a thickshake.', duration_minutes: 3, tips: 'Garnish with crushed nuts or biscuit crumbs.' },
          ],
          cooking_time_minutes: 8,
          serves: 2,
          tips: [`Zero-waste hack: Uses up ${primaryName} quickly while tasting like a bakery dessert!`],
          difficulty: 'Easy',
        };
      } else if (['lays', 'chips', 'crisp', 'kurkure', 'snack'].some((w) => lower.includes(w))) {
        structured = {
          recipe_name: `Crunchy ${primaryName} Street-Style Bhel Chaat`,
          category: 'Snacks',
          occasion: 'Food Rescue',
          description: `Transform ${primaryName} into an irresistible street-style crunchy chaat tossed with fresh aromatics.`,
          ingredients: [
            { name: primaryName, quantity: '1 packet (50g)', notes: 'Crushed lightly' },
            { name: 'Finely Chopped Onion', quantity: '1 small', notes: 'For crunch' },
            { name: 'Finely Chopped Tomato', quantity: '1 small', notes: 'Deseeded' },
            { name: 'Fresh Lemon Juice', quantity: '1 tsp', notes: 'For tanginess' },
            { name: 'Chaat Masala or Red Chilli', quantity: '1/2 tsp', notes: 'Street spices' },
          ],
          steps: [
            { step_number: 1, instruction: `Crush ${primaryName} lightly inside a mixing bowl for bite-sized crunchy shards.`, duration_minutes: 1, tips: 'Do not powder; keep chunks for texture.' },
            { step_number: 2, instruction: 'Add chopped onions, tomatoes, and a sprinkle of chaat masala or chilli powder.', duration_minutes: 2, tips: 'Toss in boiled potatoes or sev if available.' },
            { step_number: 3, instruction: 'Drizzle fresh lemon juice, toss gently for 10 seconds, and eat immediately while crisp!', duration_minutes: 1, tips: 'Serve right away so chips stay crunchy.' },
          ],
          cooking_time_minutes: 5,
          serves: 2,
          tips: ['Zero waste, 5-minute snack that turns packaged chips into fresh chaat!'],
          difficulty: 'Easy',
        };
      } else if (lower.includes('milk')) {
        structured = {
          recipe_name: `Cardamom ${primaryName} Instant Kheer`,
          category: 'Dessert',
          occasion: 'Food Rescue',
          description: `Simmer ${primaryName} with pantry staples into a fragrant, creamy cardamom kheer before it spoils.`,
          ingredients: [
            { name: primaryName, quantity: '2 cups', notes: 'Hero pantry ingredient' },
            { name: 'Basmati Rice or Vermicelli', quantity: '3 tbsp', notes: 'Thickener' },
            { name: 'Sugar or Jaggery', quantity: '3 tbsp', notes: 'To taste' },
            { name: 'Cardamom Powder', quantity: '1/4 tsp', notes: 'Aromatic spice' },
          ],
          steps: [
            { step_number: 1, instruction: `Bring ${primaryName} to a gentle simmer in a heavy-bottomed pan.`, duration_minutes: 4, tips: 'Stir frequently to prevent scorching.' },
            { step_number: 2, instruction: 'Add rinsed rice or roasted vermicelli and cook on low heat until tender and creamy.', duration_minutes: 8, tips: 'Keep flame low for rich reduction.' },
            { step_number: 3, instruction: 'Stir in sugar and cardamom powder, simmer 2 minutes, and serve warm or chilled.', duration_minutes: 3, tips: 'Top with toasted nuts if available.' },
          ],
          cooking_time_minutes: 15,
          serves: 2,
          tips: ['Boiling and reducing milk immediately extends enjoyment and prevents dairy waste.'],
          difficulty: 'Easy',
        };
      } else {
        structured = {
          recipe_name: `Homestyle Pan-Roasted ${primaryName} Delight`,
          category: 'Comfort Food',
          occasion: 'Food Rescue',
          description: `A quick 15-minute zero-waste pan roast utilizing ${primaryName} with Indian tempering spices.`,
          ingredients: [
            { name: primaryName, quantity: 'Portion available', notes: 'Pantry rescue' },
            { name: 'Cooking Oil or Ghee', quantity: '1 tbsp', notes: 'For sautéing' },
            { name: 'Mustard Seeds & Cumin', quantity: '1/2 tsp each', notes: 'Tempering' },
            { name: 'Turmeric & Salt', quantity: 'to taste', notes: 'Seasoning' },
          ],
          steps: [
            { step_number: 1, instruction: `Prepare ${primaryName} by cutting or portioning into uniform bite-sized pieces.`, duration_minutes: 3, tips: 'Uniform sizing ensures even cooking.' },
            { step_number: 2, instruction: `Heat oil in a kadai. Sizzle cumin seeds and aromatics, then add ${primaryName} with turmeric and salt.`, duration_minutes: 5, tips: 'Toss gently to preserve texture.' },
            { step_number: 3, instruction: 'Cover and cook on medium flame for 5-7 minutes until hot and aromatic. Serve steaming!', duration_minutes: 7, tips: 'Pairs well with warm rice, rotis, or as a quick meal.' },
          ],
          cooking_time_minutes: 15,
          serves: 2,
          tips: ['Simple homestyle method to ensure zero pantry waste.'],
          difficulty: 'Easy',
        };
      }
    }

    const recipeName = structured.recipe_name || `Pantry Rescue ${primaryName}`;
    const tipsList = Array.isArray(structured.tips)
      ? structured.tips
      : structured.tips
      ? [String(structured.tips)]
      : ['Zero waste recipe'];

    const newRecipe: RecipeRecord = {
      id: store.nextId('recipes'),
      family_id: sessionId,
      source_person: 'AI Food Rescue',
      recipe_name: recipeName,
      title: recipeName,
      name: recipeName,
      description: structured.description || `Quick zero-waste recipe using ${primaryName}.`,
      category: structured.category || 'Food Rescue',
      occasion: 'Food Rescue',
      ingredients: structured.ingredients || [],
      steps: structured.steps || [],
      cooking_time_minutes: Number(structured.cooking_time_minutes || 15),
      cook_time: Number(structured.cooking_time_minutes || 15),
      serves: Number(structured.serves || 2),
      tips: tipsList,
      tips_list: tipsList,
      difficulty: structured.difficulty || 'Easy',
      image_url: 'food_rescue',
      created_at: nowTimestamp(),
    };

    store.recipes.push(newRecipe);
    void notificationEventService.emitEvent({
      sessionId,
      category: 'recipes',
      eventType: 'recipe.rescue_generated',
      priority: 'normal',
      title: `New Rescue Recipe: ${newRecipe.title}`,
      message: `Created a ${newRecipe.cooking_time_minutes}-min rescue recipe using ${primaryName}.`,
      actionLabel: 'Cook Now',
      actionUrl: '/food-rescue',
      dedupeKey: `recipe_gen:${newRecipe.id}`,
    });
    return newRecipe;
  }
}

export const recipeService = new RecipeService();
