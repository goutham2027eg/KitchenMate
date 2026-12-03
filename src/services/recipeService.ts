import { ThinkingLevel } from '@google/genai';
import { getGeminiClient, MAYA_TEXT_MODEL } from '../geminiClient.js';
import { RecipeRecord } from '../catalog.js';
import { nowTimestamp, store } from '../store.js';
import { inventoryService } from './inventoryService.js';

const STOPWORDS = new Set([
  'and', 'or', 'fresh', 'powder', 'leaves', 'seeds', 'oil', 'water',
  'pinch', 'tsp', 'tbsp', 'cup', 'cups',
]);

function extractJson(text: string): string | null {
  if (!text) return null;
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
  if (fenced) return fenced[1].trim();
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) return trimmed;
  return null;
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
    const userItems = inventoryService.getInventory(sessionId);
    const userItemNames = userItems.map((it) => it.name.toLowerCase());
    const recipes = this.getAllRecipes(sessionId);

    const results = recipes.map((rec) => {
      const ingList = rec.ingredients || [];
      let matchedCount = 0;
      const missingItems: string[] = [];
      const availableItems: string[] = [];

      for (const ing of ingList) {
        const rawName = typeof ing === 'object' && ing ? ing.name || '' : String(ing);
        const cleanName = rawName.toLowerCase().replace(/\(.*?\)/g, '').trim();

        let isAvailable = false;
        for (const uName of userItemNames) {
          const uClean = uName.replace(/\(.*?\)/g, '').trim();
          if (uClean.includes(cleanName) || cleanName.includes(uClean)) {
            isAvailable = true;
            break;
          }
          const uStem = uClean.replace(/es$/, '').replace(/s$/, '');
          const nameStem = cleanName.replace(/es$/, '').replace(/s$/, '');
          if (uStem.length >= 3 && (uStem.includes(nameStem) || nameStem.includes(uStem))) {
            isAvailable = true;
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
            isAvailable = true;
            break;
          }
        }

        if (isAvailable) {
          matchedCount += 1;
          availableItems.push(rawName);
        } else {
          missingItems.push(rawName);
        }
      }

      const totalIngs = Math.max(1, ingList.length);
      const matchPct = Math.floor((matchedCount / totalIngs) * 100);

      return {
        ...rec,
        match_percentage: matchPct,
        matched_count: matchedCount,
        total_ingredients: totalIngs,
        available_items: availableItems,
        missing_items: missingItems,
        can_cook_now: matchPct >= 50,
      };
    });

    return results.sort((a, b) => b.match_percentage - a.match_percentage);
  }

  async generatePantryRescueRecipe(sessionId: string, focusItemId?: number | string | null) {
    const userItems = inventoryService.getInventory(sessionId);
    if (userItems.length === 0) {
      throw new Error('No pantry items available to rescue. Please add grocery items first!');
    }

    let primaryItem: any = null;
    if (focusItemId !== undefined && focusItemId !== null && String(focusItemId).trim() !== '') {
      primaryItem = userItems.find((it) => String(it.id) === String(focusItemId)) || null;
    }

    if (!primaryItem) {
      const priority = (st: string) =>
        st === 'expired' ? 0 : st === 'today' ? 1 : st === 'soon' ? 2 : 3;
      primaryItem = [...userItems].sort((a, b) => priority(a.status) - priority(b.status))[0];
    }

    const primaryName: string = primaryItem.name || 'Pantry Item';
    const otherNames = userItems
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
    return newRecipe;
  }
}

export const recipeService = new RecipeService();
