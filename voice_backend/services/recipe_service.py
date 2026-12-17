import json
import re
import requests
from typing import List, Dict, Any, Optional
from config import Config
from database import get_db_connection, create_family_recipe, get_family_recipes, get_recipe_by_id
from services.inventory_service import inventory_service

class RecipeService:
    """Service for AI Chef Inheritance family recipe structuring, retrieval, and smart Food Rescue suggestions."""

    @classmethod
    def structure_recipe_from_transcript(cls, source_person: str, transcript: str, 
                                         audio_url: str = None, family_id: str = "default_family") -> Dict[str, Any]:
        """
        Structures raw spoken family recipe audio transcript into a structured recipe
        using Gemini / Groq AI with zero-hallucination fallback.
        """
        source_person = source_person or "Amma"
        transcript = transcript or ""

        prompt = f"""You are structuring a family recipe from voice transcript.
Person: {source_person}
Transcript: {transcript}

Return ONLY JSON:
{{
  "recipe_name": "name of dish",
  "category": "Sambar/Rasam/Curry/Sweet/Breakfast/Main Course/Side Dish",
  "occasion": "Daily/Festival/Special/Comfort",
  "ingredients": [{{"name": "ingredient name", "quantity": "measured amount", "notes": "optional notes"}}],
  "steps": [{{"step_number": 1, "instruction": "clear spoken instruction", "duration_minutes": 5, "tips": "special technique or tip"}}],
  "cooking_time_minutes": 20,
  "serves": 4,
  "tips": ["handy family tip 1", "handy family tip 2"],
  "difficulty": "easy/medium/hard"
}}"""

        structured = None

        # 1. Try Groq API (Primary ultra-fast inference)
        if Config.GROQ_API_KEY:
            try:
                url = "https://api.groq.com/openai/v1/chat/completions"
                headers = {"Authorization": f"Bearer {Config.GROQ_API_KEY}", "Content-Type": "application/json"}
                payload = {
                    "model": Config.GROQ_MODEL,
                    "messages": [
                        {"role": "system", "content": "You are a professional Indian chef assistant. Output valid JSON only, without markdown wrappers."},
                        {"role": "user", "content": prompt}
                    ],
                    "temperature": 0.2,
                    "max_tokens": 450
                }
                res = requests.post(url, json=payload, headers=headers, timeout=3.5)
                if res.status_code == 200:
                    raw_text = res.json()["choices"][0]["message"]["content"]
                    clean_json = cls._extract_json(raw_text)
                    if clean_json:
                        structured = json.loads(clean_json)
            except Exception as e:
                print(f"[RecipeService] Groq structuring error: {e}")

        # 2. Try Google Gemini API (if valid Google AI Studio key provided)
        if not structured and Config.GEMINI_API_KEY and Config.GEMINI_API_KEY.startswith("AIza"):
            try:
                url = f"https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key={Config.GEMINI_API_KEY}"
                payload = {
                    "contents": [{"parts": [{"text": prompt}]}],
                    "generationConfig": {"temperature": 0.2, "responseMimeType": "application/json"}
                }
                res = requests.post(url, json=payload, timeout=3.0)
                if res.status_code == 200:
                    raw_text = res.json()["candidates"][0]["content"]["parts"][0]["text"]
                    clean_json = cls._extract_json(raw_text)
                    if clean_json:
                        structured = json.loads(clean_json)
            except Exception as e:
                print(f"[RecipeService] Gemini structuring error: {e}")

        # 3. Deterministic Local Structuring Fallback (if offline or API error)
        if not structured:
            structured = cls._fallback_structure(source_person, transcript)

        # Standardize structured data
        recipe_name = structured.get("recipe_name") or f"{source_person}'s Special Recipe"
        category = structured.get("category") or "Indian"
        occasion = structured.get("occasion") or "Daily"
        ingredients = structured.get("ingredients") or []
        steps = structured.get("steps") or []
        cooking_time = int(structured.get("cooking_time_minutes") or 20)
        serves = int(structured.get("serves") or 4)
        tips = structured.get("tips") or []
        difficulty = structured.get("difficulty") or "easy"

        # Prepare audio segments per step
        audio_segments = []
        if steps:
            for st in steps:
                st_num = st.get("step_number") if isinstance(st, dict) else 1
                audio_segments.append({
                    "step_number": st_num,
                    "audio_url": audio_url,
                    "transcript_snippet": st.get("instruction") if isinstance(st, dict) else str(st)
                })

        db_payload = {
            "family_id": family_id,
            "source_person": source_person,
            "recipe_name": recipe_name,
            "category": category,
            "occasion": occasion,
            "ingredients_json": ingredients,
            "steps_json": steps,
            "cooking_time_minutes": cooking_time,
            "serves": serves,
            "tips": tips,
            "difficulty": difficulty,
            "audio_path": audio_url,
            "audio_segments_json": audio_segments,
            "image_url": "curry"
        }

        recipe_id = create_family_recipe(db_payload)
        saved_recipe = get_recipe_by_id(recipe_id)

        return {
            "recipe_id": recipe_id,
            "recipe": saved_recipe
        }

    @staticmethod
    def _extract_json(text: str) -> Optional[str]:
        """Safely extracts JSON string from markdown fences or text."""
        if not text:
            return None
        text = text.strip()
        match = re.search(r"```(?:json)?\s*([\s\S]*?)\s*```", text)
        if match:
            return match.group(1).strip()
        if text.startswith("{") and text.endswith("}"):
            return text
        return None

    @classmethod
    def _fallback_structure(cls, source_person: str, transcript: str) -> Dict[str, Any]:
        """Provides high-quality heuristic parsing of recipe transcript when offline."""
        lines = [line.strip() for line in transcript.split(".") if line.strip()]
        steps = []
        for idx, line in enumerate(lines, 1):
            steps.append({
                "step_number": idx,
                "instruction": line + ".",
                "duration_minutes": 3,
                "tips": "Cook with love and patience"
            })

        if not steps:
            steps = [{
                "step_number": 1,
                "instruction": transcript or "Cook homestyle according to family tradition.",
                "duration_minutes": 15,
                "tips": "Serve hot"
            }]

        return {
            "recipe_name": f"{source_person}'s Comfort Recipe",
            "category": "Main Course",
            "occasion": "Daily",
            "ingredients": [
                {"name": "Main Ingredients", "quantity": "As preferred", "notes": f"Spoken by {source_person}"}
            ],
            "steps": steps,
            "cooking_time_minutes": 20,
            "serves": 4,
            "tips": [f"Passed down with love by {source_person}"],
            "difficulty": "easy"
        }

    @classmethod
    def get_all_recipes(cls, family_id: str = None, source_person: str = None, 
                        category: str = None, search: str = None) -> List[Dict[str, Any]]:
        """Fetches all recipes (seed and preserved family recipes)."""
        from services.km_bridge_client import km_bridge_client
        if km_bridge_client.is_enabled():
            res = km_bridge_client.get(
                "/internal/km-bridge/recipes",
                family_id or "km_default_session",
                params={"source_person": source_person or "", "category": category or "", "search": search or ""},
            )
            if isinstance(res, dict) and isinstance(res.get("recipes"), list):
                return res["recipes"]
        return get_family_recipes(family_id=family_id, source_person=source_person, category=category, search=search)

    @classmethod
    def get_recipe_by_id(cls, recipe_id: int) -> Optional[Dict[str, Any]]:
        """Retrieves a single recipe by its primary ID."""
        from services.km_bridge_client import km_bridge_client
        if km_bridge_client.is_enabled():
            res = km_bridge_client.get(f"/internal/km-bridge/recipes/{int(recipe_id)}", "km_default_session")
            if isinstance(res, dict) and res.get("recipe"):
                return res["recipe"]
        return get_recipe_by_id(recipe_id)

    @classmethod
    def generate_pantry_rescue_recipe(cls, session_id: str, focus_item_id: int = None) -> Dict[str, Any]:
        """
        Dynamically generates an AI Food Rescue recipe using the user's available or expiring pantry items.
        Saves the structured recipe to the database and returns it with 100% pantry match.
        """
        from services.km_bridge_client import km_bridge_client
        if km_bridge_client.is_enabled():
            res = km_bridge_client.post(
                "/internal/km-bridge/recipes/rescue",
                session_id,
                {"focus_item_id": focus_item_id},
                timeout=12.0,
            )
            if isinstance(res, dict) and res.get("recipe"):
                return res["recipe"]
        user_items = inventory_service.get_inventory(session_id)
        if not user_items:
            raise ValueError("No pantry items available to rescue. Please add grocery items first!")

        # Find primary item (focus_item_id if provided, else earliest expiring item)
        primary_item = None
        if focus_item_id is not None:
            try:
                f_id = int(focus_item_id)
                for it in user_items:
                    if int(it.get("id")) == f_id:
                        primary_item = it
                        break
            except (ValueError, TypeError):
                for it in user_items:
                    if str(it.get("id")) == str(focus_item_id):
                        primary_item = it
                        break

        if not primary_item:
            def item_priority(it):
                st = it.get("status")
                if st == "expired":
                    return 0
                elif st == "today":
                    return 1
                elif st == "soon":
                    return 2
                return 3
            sorted_items = sorted(user_items, key=item_priority)
            primary_item = sorted_items[0]

        primary_name = primary_item.get("name", "Pantry Item")
        other_names = [it["name"] for it in user_items if it.get("id") != primary_item.get("id")]
        other_str = ", ".join(other_names[:6]) if other_names else "Standard kitchen spices and water"

        prompt = f"""You are Chef Maya, an expert Indian home chef and zero-waste food rescue specialist.
Create an authentic, creative, and delicious food rescue recipe specifically designed to use:
- Primary Ingredient to Rescue: {primary_name}
- Other Available Pantry Items: {other_str}

Ensure the recipe actually uses {primary_name} as a hero or key ingredient.
Return ONLY valid JSON matching this exact structure:
{{
  "recipe_name": "Creative Delicious Name",
  "category": "Snacks/Dessert/Breakfast/Main Course/Beverages",
  "occasion": "Food Rescue",
  "description": "Appetizing 1-2 sentence description explaining how it rescues {primary_name}.",
  "ingredients": [
    {{"name": "{primary_name}", "quantity": "amount", "notes": "from your pantry"}},
    {{"name": "ingredient 2", "quantity": "amount", "notes": "optional"}}
  ],
  "steps": [
    {{"step_number": 1, "instruction": "Clear step instruction", "duration_minutes": 3, "tips": "Helpful tip"}},
    {{"step_number": 2, "instruction": "Second step instruction", "duration_minutes": 5, "tips": "Tip"}}
  ],
  "cooking_time_minutes": 15,
  "serves": 2,
  "tips": ["Zero-waste kitchen tip 1", "Flavor tip 2"],
  "difficulty": "Easy"
}}"""

        structured = None

        # 1. Try Groq API (Primary ultra-fast inference)
        if Config.GROQ_API_KEY:
            try:
                url = "https://api.groq.com/openai/v1/chat/completions"
                headers = {"Authorization": f"Bearer {Config.GROQ_API_KEY}", "Content-Type": "application/json"}
                payload = {
                    "model": Config.GROQ_MODEL,
                    "messages": [
                        {"role": "system", "content": "You are Chef Maya, an expert zero-waste chef. Output raw valid JSON only matching the schema, with no markdown tags."},
                        {"role": "user", "content": prompt}
                    ],
                    "temperature": 0.3,
                    "max_tokens": 500
                }
                res = requests.post(url, json=payload, headers=headers, timeout=3.5)
                if res.status_code == 200:
                    raw_text = res.json()["choices"][0]["message"]["content"]
                    clean_json = cls._extract_json(raw_text)
                    if clean_json:
                        structured = json.loads(clean_json)
            except Exception as e:
                print(f"[RecipeService] Groq rescue generation error: {e}")

        # 2. Try Gemini API (only if valid Google AI key provided)
        if not structured and Config.GEMINI_API_KEY and Config.GEMINI_API_KEY.startswith("AIza"):
            try:
                url = f"https://generativelanguage.googleapis.com/v1beta/models/{Config.GEMINI_MODEL}:generateContent?key={Config.GEMINI_API_KEY}"
                payload = {
                    "contents": [{"parts": [{"text": prompt}]}],
                    "generationConfig": {"temperature": 0.3, "responseMimeType": "application/json"}
                }
                res = requests.post(url, json=payload, timeout=3.0)
                if res.status_code == 200:
                    raw_text = res.json()["candidates"][0]["content"]["parts"][0]["text"]
                    clean_json = cls._extract_json(raw_text)
                    if clean_json:
                        structured = json.loads(clean_json)
            except Exception as e:
                print(f"[RecipeService] Gemini rescue generation error: {e}")

        # 3. Intelligent Culinary Heuristics Fallback (Instant in 0.01s)
        if not structured:
            name_lower = primary_name.lower()
            if any(w in name_lower for w in ["complan", "chocolate", "horlicks", "bournvita", "cocoa", "malt"]):
                structured = {
                    "recipe_name": f"Creamy {primary_name} Comfort Mug Pudding & Thickshake",
                    "category": "Dessert / Beverages",
                    "occasion": "Food Rescue",
                    "description": f"Rescue your {primary_name} into a luxurious warm chocolate pudding or velvety chilled thickshake in under 10 minutes.",
                    "ingredients": [
                        {"name": primary_name, "quantity": "3-4 tbsp", "notes": "Hero pantry ingredient"},
                        {"name": "Milk or Warm Water", "quantity": "1 cup", "notes": "To dissolve and thicken"},
                        {"name": "Sugar or Jaggery", "quantity": "1 tsp", "notes": "To taste"},
                        {"name": "Pinch of Cinnamon or Nutmeg", "quantity": "1 pinch", "notes": "Aromatic touch"}
                    ],
                    "steps": [
                        {"step_number": 1, "instruction": f"In a saucepan or microwave mug, warm 1 cup of milk or water over gentle heat.", "duration_minutes": 3, "tips": "Do not overheat or boil rapidly."},
                        {"step_number": 2, "instruction": f"Whisk in 3-4 tbsp of {primary_name} continuously using a spoon or whisk until smooth and creamy with zero lumps.", "duration_minutes": 2, "tips": "Whisking vigorously creates a cafe-style frothy head."},
                        {"step_number": 3, "instruction": "Simmer for 2 minutes on low flame to thicken into a comforting dessert, or chill in the fridge for 15 minutes for a thickshake.", "duration_minutes": 3, "tips": "Garnish with crushed nuts or biscuit crumbs."}
                    ],
                    "cooking_time_minutes": 8,
                    "serves": 2,
                    "tips": [f"Zero-waste hack: Uses up {primary_name} quickly while tasting like a bakery dessert!"],
                    "difficulty": "Easy"
                }
            elif any(w in name_lower for w in ["lays", "chips", "crisp", "kurkure", "snack"]):
                structured = {
                    "recipe_name": f"Crunchy {primary_name} Street-Style Bhel Chaat",
                    "category": "Snacks",
                    "occasion": "Food Rescue",
                    "description": f"Transform {primary_name} into an irresistible Mumbai/Chennai street-style crunchy chaat tossed with fresh aromatics.",
                    "ingredients": [
                        {"name": primary_name, "quantity": "1 packet (50g)", "notes": "Crushed lightly"},
                        {"name": "Finely Chopped Onion", "quantity": "1 small", "notes": "For crunch"},
                        {"name": "Finely Chopped Tomato", "quantity": "1 small", "notes": "Deseceded"},
                        {"name": "Fresh Lemon Juice", "quantity": "1 tsp", "notes": "For tanginess"},
                        {"name": "Chaat Masala or Red Chilli", "quantity": "1/2 tsp", "notes": "Street spices"}
                    ],
                    "steps": [
                        {"step_number": 1, "instruction": f"Crush {primary_name} lightly inside a mixing bowl so you have bite-sized crunchy shards.", "duration_minutes": 1, "tips": "Do not powder; keep chunks for texture."},
                        {"step_number": 2, "instruction": "Add chopped onions, tomatoes, and a sprinkle of chaat masala or chilli powder.", "duration_minutes": 2, "tips": "You can also toss in boiled potatoes or sev if in pantry."},
                        {"step_number": 3, "instruction": "Drizzle fresh lemon juice, toss gently for 10 seconds, and eat immediately while intensely crisp!", "duration_minutes": 1, "tips": "Eat instantly so the chips stay delightfully crispy."}
                    ],
                    "cooking_time_minutes": 5,
                    "serves": 2,
                    "tips": ["Zero waste, 5-minute snack that turns packaged chips into fresh chaat!"],
                    "difficulty": "Easy"
                }
            else:
                structured = {
                    "recipe_name": f"Homestyle Pan-Roasted {primary_name} Delight",
                    "category": "Comfort Food",
                    "occasion": "Food Rescue",
                    "description": f"A quick 15-minute zero-waste pan roast utilizing {primary_name} with Indian tempering spices.",
                    "ingredients": [
                        {"name": primary_name, "quantity": "Portion available", "notes": "Pantry rescue"},
                        {"name": "Cooking Oil or Ghee", "quantity": "1 tbsp", "notes": "For sautéing"},
                        {"name": "Mustard Seeds & Cumin", "quantity": "1/2 tsp each", "notes": "Tempering"},
                        {"name": "Turmeric & Salt", "quantity": "to taste", "notes": "Seasoning"}
                    ],
                    "steps": [
                        {"step_number": 1, "instruction": f"Prepare {primary_name} by cutting or portioning into uniform bite-sized pieces.", "duration_minutes": 3, "tips": "Uniform sizing ensures even cooking."},
                        {"step_number": 2, "instruction": f"Heat oil in a kadai. Sizzle cumin seeds and aromatics, then add {primary_name} with turmeric and salt.", "duration_minutes": 5, "tips": "Toss gently to preserve texture."},
                        {"step_number": 3, "instruction": "Cover and cook on medium flame for 5-7 minutes until hot and aromatic. Serve steaming!", "duration_minutes": 7, "tips": "Pairs well with warm rice, rotis, or as a quick meal."}
                    ],
                    "cooking_time_minutes": 15,
                    "serves": 2,
                    "tips": ["Simple homestyle method to ensure zero pantry waste."],
                    "difficulty": "Easy"
                }

        # Save to database
        recipe_name = structured.get("recipe_name") or f"Pantry Rescue {primary_name}"
        db_payload = {
            "family_id": session_id,
            "source_person": "Maya AI Rescue",
            "recipe_name": recipe_name,
            "title": recipe_name,
            "description": structured.get("description") or f"Quick zero-waste recipe using {primary_name}.",
            "category": structured.get("category") or "Food Rescue",
            "occasion": "Food Rescue",
            "ingredients_json": structured.get("ingredients") or [],
            "steps_json": structured.get("steps") or [],
            "cooking_time_minutes": int(structured.get("cooking_time_minutes") or 15),
            "serves": int(structured.get("serves") or 2),
            "tips": structured.get("tips") or ["Zero waste recipe"],
            "difficulty": structured.get("difficulty") or "Easy",
            "image_url": "food_rescue"
        }

        recipe_id = create_family_recipe(db_payload)
        saved = get_recipe_by_id(recipe_id)
        return saved

    @classmethod
    def match_recipes_for_user(cls, session_id: str) -> List[Dict[str, Any]]:
        """Calculates matching percentage of user inventory items against recipe ingredients."""
        from services.km_bridge_client import km_bridge_client
        if km_bridge_client.is_enabled():
            res = km_bridge_client.get("/internal/km-bridge/recipes/match", session_id)
            if isinstance(res, dict) and isinstance(res.get("recipes"), list):
                return res["recipes"]
        user_items = inventory_service.get_inventory(session_id)
        user_item_names = [it["name"].lower() for it in user_items]
        recipes = cls.get_all_recipes(family_id=session_id)

        matched_results = []
        for rec in recipes:
            ing_list = rec.get("ingredients") or []
            matched_count = 0
            missing_items = []
            available_items = []

            for ing in ing_list:
                name = ing.get("name", "").lower() if isinstance(ing, dict) else str(ing).lower()
                clean_name = re.sub(r"\(.*?\)", "", name).strip()

                is_available = False
                for u_name in user_item_names:
                    u_clean = re.sub(r"\(.*?\)", "", u_name).strip()
                    # 1. Exact or substring match
                    if u_clean in clean_name or clean_name in u_clean:
                        is_available = True
                        break
                    # 2. Singular/plural match (e.g. tomato/tomatoes, potato/potatoes, egg/eggs)
                    u_stem = u_clean.rstrip("es").rstrip("s")
                    name_stem = clean_name.rstrip("es").rstrip("s")
                    if len(u_stem) >= 3 and (u_stem in name_stem or name_stem in u_stem):
                        is_available = True
                        break
                    # 3. Meaningful word token overlap
                    u_words = set(re.findall(r"\w+", u_clean))
                    name_words = set(re.findall(r"\w+", clean_name))
                    stopwords = {"and", "or", "fresh", "powder", "leaves", "seeds", "oil", "water", "pinch", "tsp", "tbsp", "cup", "cups"}
                    if (u_words & name_words) - stopwords:
                        is_available = True
                        break

                ing_display = ing.get("name") if isinstance(ing, dict) else str(ing)
                if is_available:
                    matched_count += 1
                    available_items.append(ing_display)
                else:
                    missing_items.append(ing_display)

            total_ings = max(1, len(ing_list))
            match_percentage = int((matched_count / total_ings) * 100)

            rec_copy = dict(rec)
            rec_copy["match_percentage"] = match_percentage
            rec_copy["matched_count"] = matched_count
            rec_copy["total_ingredients"] = total_ings
            rec_copy["available_items"] = available_items
            rec_copy["missing_items"] = missing_items
            rec_copy["can_cook_now"] = match_percentage >= 50
            matched_results.append(rec_copy)

        return sorted(matched_results, key=lambda x: x["match_percentage"], reverse=True)

# Global singleton
recipe_service = RecipeService()
