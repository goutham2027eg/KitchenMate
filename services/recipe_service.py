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

        # 1. Try Google Gemini API
        if Config.GEMINI_API_KEY:
            try:
                url = f"https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key={Config.GEMINI_API_KEY}"
                payload = {
                    "contents": [{"parts": [{"text": prompt}]}],
                    "generationConfig": {"temperature": 0.2, "responseMimeType": "application/json"}
                }
                res = requests.post(url, json=payload, timeout=8.0)
                if res.status_code == 200:
                    raw_text = res.json()["candidates"][0]["content"]["parts"][0]["text"]
                    clean_json = cls._extract_json(raw_text)
                    if clean_json:
                        structured = json.loads(clean_json)
            except Exception as e:
                print(f"[RecipeService] Gemini structuring error: {e}")

        # 2. Fallback to Groq API
        if not structured and Config.GROQ_API_KEY:
            try:
                url = "https://api.groq.com/openai/v1/chat/completions"
                headers = {"Authorization": f"Bearer {Config.GROQ_API_KEY}", "Content-Type": "application/json"}
                payload = {
                    "model": Config.GROQ_MODEL,
                    "messages": [
                        {"role": "system", "content": "You are a professional chef assistant. Output valid JSON only."},
                        {"role": "user", "content": prompt}
                    ],
                    "temperature": 0.2,
                    "response_format": {"type": "json_object"}
                }
                res = requests.post(url, json=payload, headers=headers, timeout=8.0)
                if res.status_code == 200:
                    raw_text = res.json()["choices"][0]["message"]["content"]
                    clean_json = cls._extract_json(raw_text)
                    if clean_json:
                        structured = json.loads(clean_json)
            except Exception as e:
                print(f"[RecipeService] Groq structuring error: {e}")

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
        return get_family_recipes(family_id=family_id, source_person=source_person, category=category, search=search)

    @classmethod
    def get_recipe_by_id(cls, recipe_id: int) -> Optional[Dict[str, Any]]:
        """Retrieves a single recipe by its primary ID."""
        return get_recipe_by_id(recipe_id)

    @classmethod
    def match_recipes_for_user(cls, session_id: str) -> List[Dict[str, Any]]:
        """Calculates matching percentage of user inventory items against recipe ingredients."""
        user_items = inventory_service.get_inventory(session_id)
        user_item_names = [it["name"].lower() for it in user_items]
        recipes = cls.get_all_recipes()

        matched_results = []
        for rec in recipes:
            ing_list = rec.get("ingredients") or []
            matched_count = 0
            missing_items = []
            available_items = []

            for ing in ing_list:
                name = ing.get("name", "").lower() if isinstance(ing, dict) else str(ing).lower()
                is_available = any(
                    user_name in name or name in user_name 
                    for user_name in user_item_names
                )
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
