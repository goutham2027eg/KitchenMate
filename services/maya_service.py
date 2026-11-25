"""
Maya AI 3.0 — Core Voice Coordinator & Execution Service
Orchestrates multilingual speech requests, connects directly to existing Kitchen Mate services,
enforces safety confirmations, and provides natural bilingual responses (English & Tamil).
"""

import json
import logging
import requests
from typing import Dict, Any, List, Optional
from config import Config
from database import (
    get_cart_items, add_cart_item, clear_cart,
    get_product_purchases, get_cart_settings
)
from services.inventory_service import inventory_service
from services.recipe_service import recipe_service
from services.replenishment_service import replenishment_service
from services.price_service import price_service
from services.insights_service import insights_service
from services.maya_context_service import maya_context_service
from services.maya_intent_service import maya_intent_service

logger = logging.getLogger(__name__)


class MayaService:
    """High-level autonomous voice assistant engine for Kitchen Mate."""

    def __init__(self):
        self.groq_api_key = Config.GROQ_API_KEY
        self.gemini_api_key = Config.GEMINI_API_KEY

    def process_query(self, session_id: str, text: str, requested_lang: str = "en") -> Dict[str, Any]:
        """Main entrypoint for processing spoken or typed user input."""
        if not text or not text.strip():
            return {
                "spoken_text": "I am listening. How can I help you in the kitchen today?" if requested_lang != "ta" else "நான் கேட்கிறேன். சமையலறையில் என்ன உதவி வேண்டும்?",
                "display_text": "I am listening." if requested_lang != "ta" else "நான் கேட்கிறேன்.",
                "language": requested_lang,
                "state": "IDLE"
            }

        # Step 1: Parse intent and extract parameters
        parsed = maya_intent_service.parse_intent(session_id, text, requested_lang)
        intent = parsed["intent"]
        lang = parsed.get("language", requested_lang)

        # Step 2: Check for pending confirmations first
        pending = maya_context_service.get_pending_action(session_id)
        if pending:
            if intent == "CONFIRMATION_YES":
                return self._execute_confirmed_action(session_id, pending, lang)
            elif intent == "CONFIRMATION_NO":
                maya_context_service.clear_pending_action(session_id)
                msg_en = "Understood. The action has been cancelled."
                msg_ta = "சரி, செயல்பாடு ரத்து செய்யப்பட்டது."
                spoken = msg_ta if lang == "ta" else msg_en
                maya_context_service.add_turn(session_id, text, spoken, intent)
                return {
                    "spoken_text": spoken,
                    "display_text": spoken,
                    "language": lang,
                    "state": "IDLE"
                }

        # Step 3: Route to specific Kitchen Mate domain handler
        if intent == "GREETING":
            spoken_en = "Hello! I am Maya, your kitchen assistant. How can I help you today?"
            spoken_ta = "வணக்கம்! நான் மாயா, உங்கள் சமையலறை உதவியாளர். இன்று என்ன செய்ய வேண்டும்?"
            resp = spoken_ta if lang == "ta" else spoken_en
            maya_context_service.add_turn(session_id, text, resp, intent)
            return {"spoken_text": resp, "spoken_text_en": spoken_en, "display_text": resp, "language": lang, "state": "IDLE"}

        if intent == "HELP":
            spoken_en = "You can ask me what items you have, what expires today, what to cook, add items to cart, or check your monthly grocery spending."
            spoken_ta = "பொருட்கள் என்ன இருக்கு, எது காலாவதியாகிறது, என்ன சமைக்கலாம் அல்லது கார்ட்டில் சேர்க்க சொல்லலாம்."
            resp = spoken_ta if lang == "ta" else spoken_en
            maya_context_service.add_turn(session_id, text, resp, intent)
            return {"spoken_text": resp, "spoken_text_en": spoken_en, "display_text": resp, "language": lang, "state": "IDLE"}

        if intent == "RESET_DATA":
            prompt_en = "Are you sure you want to reset all your kitchen data? This will clear your inventory and cart."
            prompt_ta = "உங்கள் சமையலறை மற்றும் கார்ட் தரவை முழுமையாக அழிக்க விரும்புகிறீர்களா?"
            maya_context_service.set_pending_action(
                session_id, "RESET_DATA", {}, prompt_ta if lang == "ta" else prompt_en, lang
            )
            prompt = prompt_ta if lang == "ta" else prompt_en
            maya_context_service.add_turn(session_id, text, prompt, intent)
            return {
                "spoken_text": prompt,
                "spoken_text_en": prompt_en,
                "display_text": prompt,
                "language": lang,
                "requires_confirmation": True,
                "state": "MAYA_SPEAKING"
            }

        # --- MY KITCHEN HANDLERS ---
        if intent == "INVENTORY_LIST":
            return self._handle_inventory_list(session_id, lang, text)

        if intent == "INVENTORY_ITEM_QUERY":
            return self._handle_inventory_item_query(session_id, parsed.get("name"), lang, text)

        if intent == "INVENTORY_LOW_STOCK":
            return self._handle_low_stock(session_id, lang, text)

        if intent == "INVENTORY_ADD":
            return self._handle_inventory_add(session_id, parsed, lang, text)

        if intent == "INVENTORY_DELETE":
            return self._handle_inventory_delete_request(session_id, parsed.get("name"), lang, text)

        # --- USE FIRST HANDLERS ---
        if intent == "USE_FIRST_EXPIRING":
            return self._handle_expiring_items(session_id, lang, text)

        if intent == "USE_FIRST_EXPIRED":
            return self._handle_expired_items(session_id, lang, text)

        # --- FOOD RESCUE / RECIPES ---
        if intent == "FOOD_RESCUE_RECIPES":
            return self._handle_recipes(session_id, parsed.get("entities", []), lang, text)

        # --- SMART REPLENISHMENT CART ---
        if intent == "CART_LIST":
            return self._handle_cart_list(session_id, lang, text)

        if intent == "CART_ADD":
            return self._handle_cart_add(session_id, parsed.get("name"), parsed.get("quantity"), parsed.get("unit"), lang, text)

        if intent == "CART_ADD_RECIPE_INGREDIENTS":
            return self._handle_cart_add_recipe_ingredients(session_id, lang, text)

        if intent == "CART_ADD_MULTIPLE":
            return self._handle_cart_add_multiple(session_id, parsed.get("names", []), lang, text)

        if intent == "CART_CLEAR":
            return self._handle_cart_clear_request(session_id, lang, text)

        if intent == "CART_TOTAL":
            return self._handle_cart_total(session_id, lang, text)

        # --- PRICE INTELLIGENCE ---
        if intent == "PRICE_LAST_PURCHASE":
            return self._handle_last_purchase(session_id, parsed.get("name"), lang, text)

        if intent == "PRICE_SPENDING":
            return self._handle_spending(session_id, lang, text)

        # --- KITCHEN INSIGHTS ---
        if intent == "INSIGHTS_SUMMARY":
            return self._handle_insights_summary(session_id, lang, text)

        # --- CONVERSATIONAL FALLBACK (GROQ / GEMINI / LOCAL HEURISTIC) ---
        return self._handle_conversational_fallback(session_id, text, lang)

    # ─────────────────────────────────────────────────────────────
    # DOMAIN ACTION HANDLERS
    # ─────────────────────────────────────────────────────────────

    def _handle_inventory_list(self, session_id: str, lang: str, raw_text: str) -> Dict[str, Any]:
        items = inventory_service.get_inventory(session_id)
        if not items:
            msg_en = "Your kitchen pantry is currently empty. Would you like to add some groceries?"
            msg_ta = "உங்கள் சமையலறையில் இப்போது பொருட்கள் எதுவும் இல்லை. புதிய பொருட்களை சேர்க்கவா?"
            resp = msg_ta if lang == "ta" else msg_en
            maya_context_service.add_turn(session_id, raw_text, resp, "INVENTORY_LIST")
            return {"spoken_text": resp, "display_text": resp, "language": lang, "state": "IDLE"}

        names = [item["name"] for item in items]
        top_names = names[:5]
        total_count = len(items)
        maya_context_service.set_last_entities(session_id, top_names)

        if lang == "ta":
            resp = f"உங்கள் சமையலறையில் மொத்தம் {total_count} பொருட்கள் உள்ளன: {', '.join(top_names)}."
        else:
            resp = f"You have {total_count} products in your kitchen: {', '.join(top_names)}."
            if total_count > 5:
                resp += f" and {total_count - 5} more."

        maya_context_service.add_turn(session_id, raw_text, resp, "INVENTORY_LIST", top_names)
        return {
            "spoken_text": resp,
            "display_text": resp,
            "entities": top_names,
            "language": lang,
            "state": "IDLE"
        }

    def _handle_inventory_item_query(self, session_id: str, name: Optional[str], lang: str, raw_text: str) -> Dict[str, Any]:
        if not name:
            msg = "பொருளின் பெயரை சொல்லுங்கள்." if lang == "ta" else "Which product would you like to check?"
            return {"spoken_text": msg, "display_text": msg, "language": lang, "state": "IDLE"}

        items = inventory_service.get_inventory(session_id)
        matches = [i for i in items if name.lower() in i["name"].lower()]
        if not matches:
            msg_en = f"I could not find {name} in your pantry."
            msg_ta = f"உங்கள் சமையலறையில் {name} இல்லை."
            resp = msg_ta if lang == "ta" else msg_en
            maya_context_service.add_turn(session_id, raw_text, resp, "INVENTORY_ITEM_QUERY")
            return {"spoken_text": resp, "display_text": resp, "language": lang, "state": "IDLE"}

        item = matches[0]
        qty = item.get("quantity", 0)
        unit = item.get("unit", "units")
        status = item.get("expiry_status", "fresh")
        maya_context_service.set_last_entities(session_id, [item["name"]])

        if lang == "ta":
            resp = f"உங்கள் சமையலறையில் {item['name']} {qty} {unit} உள்ளது. நிலை: {status}."
        else:
            resp = f"You have {qty} {unit} of {item['name']} in your pantry. It is currently {status}."

        maya_context_service.add_turn(session_id, raw_text, resp, "INVENTORY_ITEM_QUERY", [item["name"]])
        return {"spoken_text": resp, "display_text": resp, "language": lang, "state": "IDLE"}

    def _handle_low_stock(self, session_id: str, lang: str, raw_text: str) -> Dict[str, Any]:
        items = inventory_service.get_inventory(session_id)
        low_items = [i for i in items if float(i.get("quantity") or 0) <= 1.0 or i.get("is_low_stock")]
        if not low_items:
            resp = "எந்தப் பொருளும் குறைவாக இல்லை." if lang == "ta" else "All your pantry items are well stocked right now."
            maya_context_service.add_turn(session_id, raw_text, resp, "INVENTORY_LOW_STOCK")
            return {"spoken_text": resp, "display_text": resp, "language": lang, "state": "IDLE"}

        low_names = [i["name"] for i in low_items[:4]]
        maya_context_service.set_last_entities(session_id, low_names)
        if lang == "ta":
            resp = f"குறைவாக உள்ள பொருட்கள்: {', '.join(low_names)}. கார்ட்டில் சேர்க்கவா?"
        else:
            resp = f"The following items are running low: {', '.join(low_names)}. Would you like me to add them to your shopping cart?"

        maya_context_service.add_turn(session_id, raw_text, resp, "INVENTORY_LOW_STOCK", low_names)
        return {"spoken_text": resp, "display_text": resp, "language": lang, "state": "IDLE"}

    def _handle_inventory_add(self, session_id: str, parsed: Dict[str, Any], lang: str, raw_text: str) -> Dict[str, Any]:
        name = parsed.get("name")
        qty = parsed.get("quantity")
        unit = parsed.get("unit") or "pcs"

        if not name:
            resp = "எந்த பொருளை சேர்க்க வேண்டும்?" if lang == "ta" else "Which product would you like to add?"
            return {"spoken_text": resp, "display_text": resp, "language": lang, "state": "IDLE"}

        # Validate mandatory quantity
        if qty is None:
            msg_en = f"How much {name} would you like to add? Please specify the quantity and unit."
            msg_ta = f"{name} எவ்வளவு சேர்க்க வேண்டும்? அளவை சொல்லுங்கள்."
            resp = msg_ta if lang == "ta" else msg_en
            maya_context_service.set_last_entities(session_id, [name])
            return {"spoken_text": resp, "display_text": resp, "language": lang, "state": "IDLE"}

        # Add to inventory via service
        new_item = inventory_service.add_item(
            session_id=session_id,
            name=name.title(),
            category="Pantry",
            quantity=float(qty),
            unit=unit
        )
        maya_context_service.set_last_entities(session_id, [name.title()])

        if lang == "ta":
            resp = f"{float(qty)} {unit} {name.title()} சமையலறையில் சேர்க்கப்பட்டது."
        else:
            resp = f"Successfully added {float(qty)} {unit} of {name.title()} to your pantry."

        maya_context_service.add_turn(session_id, raw_text, resp, "INVENTORY_ADD", [name.title()])
        return {
            "spoken_text": resp,
            "display_text": resp,
            "action_taken": "inventory_add",
            "item": new_item,
            "language": lang,
            "state": "IDLE"
        }

    def _handle_inventory_delete_request(self, session_id: str, name: Optional[str], lang: str, raw_text: str) -> Dict[str, Any]:
        if not name:
            resp = "எந்த பொருளை நீக்க வேண்டும்?" if lang == "ta" else "Which product would you like to remove?"
            return {"spoken_text": resp, "display_text": resp, "language": lang, "state": "IDLE"}

        items = inventory_service.get_inventory(session_id)
        matches = [i for i in items if name.lower() in i["name"].lower()]
        if not matches:
            resp = f"{name} சமையலறையில் காணப்படவில்லை." if lang == "ta" else f"I could not find {name} in your pantry."
            return {"spoken_text": resp, "display_text": resp, "language": lang, "state": "IDLE"}

        target_item = matches[0]
        prompt_en = f"Are you sure you want to remove {target_item['name']} from your pantry?"
        prompt_ta = f"உங்கள் சமையலறையிலிருந்து {target_item['name']}-ஐ நீக்கவா?"
        prompt = prompt_ta if lang == "ta" else prompt_en

        maya_context_service.set_pending_action(
            session_id=session_id,
            action_type="INVENTORY_DELETE",
            params={"id": target_item["id"], "name": target_item["name"]},
            prompt=prompt,
            language=lang
        )
        maya_context_service.add_turn(session_id, raw_text, prompt, "INVENTORY_DELETE")
        return {
            "spoken_text": prompt,
            "display_text": prompt,
            "requires_confirmation": True,
            "language": lang,
            "state": "MAYA_SPEAKING"
        }

    def _handle_expiring_items(self, session_id: str, lang: str, raw_text: str) -> Dict[str, Any]:
        items = inventory_service.get_use_first_items(session_id)
        expiring = items.get("urgent", []) or items.get("expiring_soon", []) + items.get("expiring_today", [])

        if "today" in raw_text.lower() or "இன்று" in raw_text:
            today_matches = [i for i in expiring if i.get("status") == "today" or i.get("days_left") == 0]
            if today_matches:
                expiring = today_matches

        if not expiring:
            resp = "இப்போது காலாவதியாகும் பொருட்கள் எதுவும் இல்லை." if lang == "ta" else "Good news! You have no products nearing expiry today."
            maya_context_service.add_turn(session_id, raw_text, resp, "USE_FIRST_EXPIRING")
            return {"spoken_text": resp, "display_text": resp, "language": lang, "state": "IDLE"}

        exp_names = [i["name"] for i in expiring[:4]]
        maya_context_service.set_last_entities(session_id, exp_names)

        if lang == "ta":
            resp = f"விரைவில் காலாவதியாகும் பொருட்கள்: {', '.join(exp_names)}. இவற்றை வைத்து என்ன சமைக்கலாம் என்று பார்க்கவா?"
        else:
            resp = f"{', '.join(exp_names)} are expiring today or very soon. Would you like me to suggest recipes to use them first?"

        maya_context_service.add_turn(session_id, raw_text, resp, "USE_FIRST_EXPIRING", exp_names)
        return {
            "spoken_text": resp,
            "display_text": resp,
            "entities": exp_names,
            "language": lang,
            "state": "IDLE"
        }

    def _handle_expired_items(self, session_id: str, lang: str, raw_text: str) -> Dict[str, Any]:
        items = inventory_service.get_use_first_items(session_id)
        expired = items.get("expired", [])

        if not expired:
            resp = "காலாவதியான பொருட்கள் எதுவும் இல்லை." if lang == "ta" else "Great! There are no expired products in your kitchen."
            maya_context_service.add_turn(session_id, raw_text, resp, "USE_FIRST_EXPIRED")
            return {"spoken_text": resp, "display_text": resp, "language": lang, "state": "IDLE"}

        names = [i["name"] for i in expired[:3]]
        maya_context_service.set_last_entities(session_id, names)
        if lang == "ta":
            resp = f"காலாவதியானவை: {', '.join(names)}. பாதுகாப்பிற்காக இவற்றை அப்புறப்படுத்துங்கள்."
        else:
            resp = f"You have {len(expired)} expired items: {', '.join(names)}. For food safety, please inspect and discard them."

        maya_context_service.add_turn(session_id, raw_text, resp, "USE_FIRST_EXPIRED", names)
        return {"spoken_text": resp, "display_text": resp, "language": lang, "state": "IDLE"}

    def _handle_recipes(self, session_id: str, target_entities: List[str], lang: str, raw_text: str) -> Dict[str, Any]:
        matched = recipe_service.match_recipes_for_user(session_id)
        if isinstance(matched, dict):
            available_recipes = matched.get("fully_available", []) + matched.get("partial_available", [])
        elif isinstance(matched, list):
            available_recipes = matched
        else:
            available_recipes = []

        if available_recipes:
            recipe = available_recipes[0]
            name = recipe.get("title") or recipe.get("name") or "Pantry Recipe"
            cook_time = recipe.get("cook_time") or recipe.get("cooking_time_minutes") or 20
            maya_context_service.set_last_entities(session_id, [name])
            maya_context_service.set_last_recipe(session_id, recipe)

            if lang == "ta":
                resp = f"உங்கள் பொருட்களுடன் '{name}' சமைக்கலாம். நேரம் சுமார் {cook_time} நிமிடங்கள் ஆகும்."
            else:
                resp = f"You can make '{name}' with your current ingredients. It takes about {cook_time} minutes."

            maya_context_service.add_turn(session_id, raw_text, resp, "FOOD_RESCUE_RECIPES", [name])
            return {
                "spoken_text": resp,
                "display_text": resp,
                "recipe": recipe,
                "language": lang,
                "state": "IDLE"
            }

        # Dynamic AI fallback for food rescue recipe
        rescue = recipe_service.generate_pantry_rescue_recipe(session_id)
        maya_context_service.set_last_recipe(session_id, rescue)
        title = rescue.get("name") or "Quick Vegetable Pulao"
        if lang == "ta":
            resp = f"இருப்பவற்றைக் கொண்டு '{title}' செய்யலாம்."
        else:
            resp = f"Based on your available items, I recommend '{title}'."

        maya_context_service.add_turn(session_id, raw_text, resp, "FOOD_RESCUE_RECIPES", [title])
        return {"spoken_text": resp, "display_text": resp, "language": lang, "state": "IDLE"}

    def _handle_cart_add_recipe_ingredients(self, session_id: str, lang: str, raw_text: str) -> Dict[str, Any]:
        last_recipe = maya_context_service.get_last_recipe(session_id)
        if not last_recipe:
            resp = "சமீபத்திய சமையல் குறிப்பு எதுவும் இல்லை." if lang == "ta" else "I don't have a recent recipe in context. Please ask for a recipe first."
            return {"spoken_text": resp, "display_text": resp, "language": lang, "state": "IDLE"}

        missing = last_recipe.get("missing_items", [])
        recipe_title = last_recipe.get("title") or last_recipe.get("name") or "recipe"
        if not missing:
            all_ing = last_recipe.get("ingredients", [])
            missing = [i["name"] if isinstance(i, dict) else str(i) for i in all_ing[:4]]

        if missing:
            prompt_en = f"'{recipe_title}' requires {', '.join(missing[:4])}. Would you like me to add these {len(missing[:4])} ingredients to your shopping cart?"
            prompt_ta = f"'{recipe_title}' செய்வதற்கு {', '.join(missing[:4])} தேவை. இவற்றை கார்ட்டில் சேர்க்கவா?"
            prompt = prompt_ta if lang == "ta" else prompt_en

            maya_context_service.set_pending_action(
                session_id=session_id,
                action_type="CART_ADD_MULTIPLE",
                params={"names": missing[:4]},
                prompt=prompt,
                language=lang
            )
            maya_context_service.add_turn(session_id, raw_text, prompt, "CART_ADD_RECIPE_INGREDIENTS")
            return {
                "spoken_text": prompt,
                "display_text": prompt,
                "requires_confirmation": True,
                "language": lang,
                "state": "MAYA_SPEAKING"
            }
        else:
            resp = "தேவையான பொருட்கள் அனைத்தும் ஏற்கனவே உங்களிடம் உள்ளன." if lang == "ta" else "You already have all the ingredients for this recipe!"
            return {"spoken_text": resp, "display_text": resp, "language": lang, "state": "IDLE"}

    def _handle_cart_list(self, session_id: str, lang: str, raw_text: str) -> Dict[str, Any]:
        items = get_cart_items(session_id)
        if not items:
            resp = "உங்கள் கார்ட் காலியாக உள்ளது." if lang == "ta" else "Your shopping cart is currently empty."
            maya_context_service.add_turn(session_id, raw_text, resp, "CART_LIST")
            return {"spoken_text": resp, "display_text": resp, "language": lang, "state": "IDLE"}

        names = [i["name"] for i in items[:4]]
        maya_context_service.set_last_entities(session_id, names)
        if lang == "ta":
            resp = f"கார்ட்டில் மொத்தம் {len(items)} பொருட்கள் உள்ளன: {', '.join(names)}."
        else:
            resp = f"You have {len(items)} items in your shopping list, including {', '.join(names)}."

        maya_context_service.add_turn(session_id, raw_text, resp, "CART_LIST", names)
        return {"spoken_text": resp, "display_text": resp, "language": lang, "state": "IDLE"}

    def _handle_cart_add(self, session_id: str, name: Optional[str], qty: Optional[float], unit: Optional[str], lang: str, raw_text: str) -> Dict[str, Any]:
        if not name:
            resp = "கார்ட்டில் என்ன சேர்க்க வேண்டும்?" if lang == "ta" else "What item should I add to your shopping cart?"
            return {"spoken_text": resp, "display_text": resp, "language": lang, "state": "IDLE"}

        quantity = float(qty) if qty else 1.0
        u = unit or "pcs"
        add_cart_item(session_id, name.title(), quantity, u)
        maya_context_service.set_last_entities(session_id, [name.title()])

        if lang == "ta":
            resp = f"{quantity} {u} {name.title()} கார்ட்டில் சேர்க்கப்பட்டது."
        else:
            resp = f"Added {quantity} {u} of {name.title()} to your shopping cart."

        maya_context_service.add_turn(session_id, raw_text, resp, "CART_ADD", [name.title()])
        return {"spoken_text": resp, "display_text": resp, "language": lang, "state": "IDLE"}

    def _handle_cart_add_multiple(self, session_id: str, names: List[str], lang: str, raw_text: str) -> Dict[str, Any]:
        if not names:
            resp = "கார்ட்டில் சேர்க்க பொருட்கள் எதுவும் தேர்ந்தெடுக்கப்படவில்லை." if lang == "ta" else "No items found to add to cart."
            return {"spoken_text": resp, "display_text": resp, "language": lang, "state": "IDLE"}

        for n in names:
            add_cart_item(session_id, n.title(), 1.0, "pcs")

        if lang == "ta":
            resp = f"{', '.join(names)} ஆகியவை கார்ட்டில் சேர்க்கப்பட்டன."
        else:
            resp = f"Added {', '.join(names)} to your shopping cart."

        maya_context_service.add_turn(session_id, raw_text, resp, "CART_ADD_MULTIPLE", names)
        return {"spoken_text": resp, "display_text": resp, "language": lang, "state": "IDLE"}

    def _handle_cart_clear_request(self, session_id: str, lang: str, raw_text: str) -> Dict[str, Any]:
        prompt_en = "Are you sure you want to clear your entire shopping cart?"
        prompt_ta = "உங்கள் ஷாப்பிங் கார்ட்டை முழுமையாக அழிக்கவா?"
        prompt = prompt_ta if lang == "ta" else prompt_en

        maya_context_service.set_pending_action(
            session_id=session_id,
            action_type="CART_CLEAR",
            params={},
            prompt=prompt,
            language=lang
        )
        maya_context_service.add_turn(session_id, raw_text, prompt, "CART_CLEAR")
        return {
            "spoken_text": prompt,
            "display_text": prompt,
            "requires_confirmation": True,
            "language": lang,
            "state": "MAYA_SPEAKING"
        }

    def _handle_cart_total(self, session_id: str, lang: str, raw_text: str) -> Dict[str, Any]:
        summary = replenishment_service.get_budget_summary(session_id)
        total = summary.get("estimated_cart_total", 0.0)
        items_count = summary.get("cart_items_count", 0)

        if lang == "ta":
            resp = f"கார்ட்டில் {items_count} பொருட்கள் உள்ளன. உத்தேச மொத்த தொகை ₹{total:.2f}."
        else:
            resp = f"Your shopping cart has {items_count} items with an estimated total of ₹{total:.2f}."

        maya_context_service.add_turn(session_id, raw_text, resp, "CART_TOTAL")
        return {"spoken_text": resp, "display_text": resp, "language": lang, "state": "IDLE"}

    def _handle_last_purchase(self, session_id: str, name: Optional[str], lang: str, raw_text: str) -> Dict[str, Any]:
        if name:
            history = price_service.get_product_price_history(session_id, name)
            points = history.get("history", [])
            if points:
                last_pt = points[-1]
                price = last_pt.get("purchase_price", 0.0)
                store = last_pt.get("store_name", "Local Store")
                if lang == "ta":
                    resp = f"{name} கடைசியாக ₹{price:.2f}-க்கு {store}-ல் வாங்கப்பட்டது."
                else:
                    resp = f"The last recorded purchase price for {name} was ₹{price:.2f} at {store}."
                maya_context_service.add_turn(session_id, raw_text, resp, "PRICE_LAST_PURCHASE", [name])
                return {"spoken_text": resp, "display_text": resp, "language": lang, "state": "IDLE"}

        purchases = get_product_purchases(session_id, limit=3)
        if not purchases:
            resp = "சமீபத்திய வாங்குதல் விவரங்கள் இல்லை." if lang == "ta" else "You have no recorded purchase records yet."
            return {"spoken_text": resp, "display_text": resp, "language": lang, "state": "IDLE"}

        p0 = purchases[0]
        p_name = p0["product_name"]
        p_price = p0["purchase_price"]
        p_store = p0.get("store_name") or "Local Store"

        if lang == "ta":
            resp = f"உங்கள் கடைசி வாங்குதல் {p_name}, விலை ₹{p_price:.2f} ({p_store})."
        else:
            resp = f"Your most recent grocery purchase was {p_name} for ₹{p_price:.2f} at {p_store}."

        maya_context_service.add_turn(session_id, raw_text, resp, "PRICE_LAST_PURCHASE", [p_name])
        return {"spoken_text": resp, "display_text": resp, "language": lang, "state": "IDLE"}

    def _handle_spending(self, session_id: str, lang: str, raw_text: str) -> Dict[str, Any]:
        analytics = price_service.get_spending_analytics(session_id)
        spent = analytics.get("total_spent", 0.0)
        items = analytics.get("total_items_bought", 0)

        if lang == "ta":
            resp = f"இந்த மாதம் மளிகைக்காக ₹{spent:.2f} செலவிடப்பட்டுள்ளது ({items} பொருட்கள்)."
        else:
            resp = f"You have spent ₹{spent:.2f} across {items} grocery purchases this month."

        maya_context_service.add_turn(session_id, raw_text, resp, "PRICE_SPENDING")
        return {"spoken_text": resp, "display_text": resp, "language": lang, "state": "IDLE"}

    def _handle_insights_summary(self, session_id: str, lang: str, raw_text: str) -> Dict[str, Any]:
        insights = insights_service.get_insights(session_id)
        summary = insights.get("summary", {})
        waste_cost = summary.get("waste_cost", 0.0)
        savings = summary.get("savings", 0.0)

        if lang == "ta":
            resp = f"சமையலறை நிலவரம்: விரயமான உணவு மதிப்பு ₹{waste_cost:.2f}, மிச்சப்படுத்திய தொகை ₹{savings:.2f}."
        else:
            resp = f"Kitchen summary: Food waste cost is ₹{waste_cost:.2f}, with an estimated ₹{savings:.2f} saved."

        maya_context_service.add_turn(session_id, raw_text, resp, "INSIGHTS_SUMMARY")
        return {"spoken_text": resp, "display_text": resp, "language": lang, "state": "IDLE"}

    # ─────────────────────────────────────────────────────────────
    # CONFIRMATION EXECUTION
    # ─────────────────────────────────────────────────────────────

    def _execute_confirmed_action(self, session_id: str, pending: Dict[str, Any], lang: str) -> Dict[str, Any]:
        action_type = pending.get("action_type")
        params = pending.get("params", {})
        maya_context_service.clear_pending_action(session_id)

        if action_type == "INVENTORY_DELETE":
            item_id = params.get("id")
            name = params.get("name", "Product")
            if item_id:
                inventory_service.delete_item(session_id, item_id)
            resp = f"{name} சமையலறையிலிருந்து நீக்கப்பட்டது." if lang == "ta" else f"{name} has been removed from your pantry."
            return {"spoken_text": resp, "display_text": resp, "action_executed": action_type, "language": lang, "state": "IDLE"}

        if action_type == "CART_CLEAR":
            clear_cart(session_id)
            resp = "கார்ட் வெற்றிகரமாக அழிக்கப்பட்டது." if lang == "ta" else "Your shopping cart has been emptied."
            return {"spoken_text": resp, "display_text": resp, "action_executed": action_type, "language": lang, "state": "IDLE"}

        if action_type == "CART_ADD_MULTIPLE":
            names = params.get("names", [])
            for n in names:
                add_cart_item(session_id, n.title(), 1.0, "pcs")
            resp = f"{', '.join(names)} கார்ட்டில் சேர்க்கப்பட்டன." if lang == "ta" else f"Added {', '.join(names)} to your shopping cart."
            return {"spoken_text": resp, "display_text": resp, "action_executed": action_type, "language": lang, "state": "IDLE"}

        if action_type == "RESET_DATA":
            # Call settings reset logic directly
            from routes.settings import reset_all_data
            # In-process reset
            from database import get_db_connection
            conn = get_db_connection()
            with conn:
                cur = conn.cursor()
                for tbl in ["inventory", "shopping_list", "product_purchases", "food_waste", "reminders"]:
                    cur.execute(f"DELETE FROM {tbl} WHERE session_id = ?", (session_id,))
            conn.close()
            resp = "அனைத்து தரவுகளும் அழிக்கப்பட்டு மீட்டமைக்கப்பட்டன." if lang == "ta" else "All your kitchen data has been reset to defaults."
            return {"spoken_text": resp, "display_text": resp, "action_executed": action_type, "language": lang, "state": "IDLE"}

        resp = "செயல்பாடு நிறைவேற்றப்பட்டது." if lang == "ta" else "The confirmed action was executed."
        return {"spoken_text": resp, "display_text": resp, "language": lang, "state": "IDLE"}

    # ─────────────────────────────────────────────────────────────
    # CONVERSATIONAL FALLBACK (AI OR HEURISTIC)
    # ─────────────────────────────────────────────────────────────

    def _handle_conversational_fallback(self, session_id: str, raw_text: str, lang: str) -> Dict[str, Any]:
        # 1. Attempt Groq API if key present
        if self.groq_api_key:
            try:
                system_prompt = (
                    "You are Maya, an intelligent personal voice assistant integrated into the Kitchen Mate website. "
                    "You assist with kitchen pantry inventory, food safety, recipe rescue, and shopping. "
                    "Keep responses concise, conversational, and direct (1 to 2 sentences max) suitable for text-to-speech. "
                    f"Respond in {'Tamil' if lang == 'ta' else 'English'}. Strictly do not use emojis."
                )
                headers = {"Authorization": f"Bearer {self.groq_api_key}", "Content-Type": "application/json"}
                payload = {
                    "model": Config.GROQ_MODEL,
                    "messages": [
                        {"role": "system", "content": system_prompt},
                        {"role": "user", "content": raw_text}
                    ],
                    "temperature": 0.3,
                    "max_tokens": 100
                }
                r = requests.post("https://api.groq.com/openai/v1/chat/completions", headers=headers, json=payload, timeout=5)
                if r.status_code == 200:
                    data = r.json()
                    ans = data["choices"][0]["message"]["content"].strip()
                    maya_context_service.add_turn(session_id, raw_text, ans, "CONVERSATIONAL")
                    return {"spoken_text": ans, "display_text": ans, "language": lang, "state": "IDLE"}
            except Exception as e:
                logger.warning(f"[MayaService] Groq fallback error: {e}")

        # 2. Local graceful response
        if lang == "ta":
            resp = "சமையலறையில் உள்ள பொருட்கள், காலாவதி அல்லது என்ன சமைக்கலாம் என்பது பற்றி என்னிடம் கேளுங்கள்."
        else:
            resp = "I am here to help. You can ask me what items are in your pantry, what expires soon, or for recipe ideas."

        maya_context_service.add_turn(session_id, raw_text, resp, "CONVERSATIONAL")
        return {"spoken_text": resp, "display_text": resp, "language": lang, "state": "IDLE"}


# Singleton instance
maya_service = MayaService()
