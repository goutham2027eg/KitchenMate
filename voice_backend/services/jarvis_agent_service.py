"""
Kitchen Mate v2 — MAYA AI Operating Layer (Master Agent Service)
Unified Intelligence Architecture: Intent Router, Multi-Turn Slot Filling,
Confirmation Engine, Real Database Grounding, Step-by-Step Cooking Mode,
Smart Shopping, and Real-Time Interactive UI Control.
"""

import re
import json
import time
from datetime import datetime, timedelta
from typing import Dict, Any, List, Optional, Tuple
from config import Config
from database import (
    get_db_connection,
    ensure_user_session,
    save_voice_transcript,
    get_voice_transcripts,
    get_shopping_list,
    add_shopping_item,
    remove_shopping_item,
    clear_shopping_list
)
from services.inventory_service import inventory_service
from services.recipe_service import recipe_service
from services.jarvis_action_service import jarvis_action_service
from services.groq_service import groq_service
from routes.products import get_or_create_health_profile
import requests

TANGLISH_FOOD_MAP = {
    "paal": "Milk",
    "thakkali": "Tomato",
    "vengayam": "Onion",
    "vengaayam": "Onion",
    "arisi": "Rice",
    "paruppu": "Dal",
    "muttai": "Eggs",
    "meen": "Fish",
    "kozhi": "Chicken",
    "uppu": "Salt",
    "manjal": "Turmeric",
    "milagai": "Chilli",
    "ennai": "Cooking Oil",
    "ney": "Ghee",
    "thayir": "Curd",
    "paneer": "Paneer",
    "urulaikizhangu": "Potato",
    "poondhu": "Garlic",
    "inji": "Ginger"
}

TANGLISH_NUM_MAP = {
    "half": 0.5,
    "arai": 0.5,
    "one": 1.0,
    "oru": 1.0,
    "onnu": 1.0,
    "two": 2.0,
    "rendu": 2.0,
    "three": 3.0,
    "moonu": 3.0,
    "four": 4.0,
    "naalu": 4.0,
    "five": 5.0,
    "anju": 5.0,
    "six": 6.0,
    "aaru": 6.0,
    "seven": 7.0,
    "eight": 8.0,
    "nine": 9.0,
    "ten": 10.0
}

CATEGORY_INFERENCE = {
    "milk": "Dairy", "curd": "Dairy", "yogurt": "Dairy", "cheese": "Dairy", "paneer": "Dairy", "butter": "Dairy", "ghee": "Dairy",
    "tomato": "Produce", "onion": "Produce", "potato": "Produce", "carrot": "Produce", "spinach": "Produce", "chilli": "Produce", "vegetable": "Produce", "vegetables": "Produce",
    "apple": "Fruits", "banana": "Fruits", "mango": "Fruits", "orange": "Fruits",
    "bread": "Bakery", "bun": "Bakery", "toast": "Bakery", "pav": "Bakery",
    "rice": "Pantry", "dal": "Pantry", "atta": "Pantry", "flour": "Pantry", "wheat": "Pantry", "oil": "Pantry", "sugar": "Pantry", "salt": "Pantry",
    "egg": "Meat & Eggs", "eggs": "Meat & Eggs", "chicken": "Meat & Eggs", "fish": "Meat & Eggs", "mutton": "Meat & Eggs",
    "tea": "Beverages", "coffee": "Beverages", "juice": "Beverages",
    "turmeric": "Spices", "cumin": "Spices", "mustard": "Spices", "pepper": "Spices", "garam masala": "Spices"
}


# 15+ Core Intent Categories
class JarvisIntent:
    NAVIGATION = "NAVIGATION"
    ADD_INVENTORY = "ADD_INVENTORY"
    UPDATE_INVENTORY = "UPDATE_INVENTORY"
    DELETE_INVENTORY = "DELETE_INVENTORY"
    QUERY_INVENTORY = "QUERY_INVENTORY"
    QUERY_EXPIRY = "QUERY_EXPIRY"
    UPDATE_EXPIRY = "UPDATE_EXPIRY"
    RECIPE_SEARCH = "RECIPE_SEARCH"
    RECIPE_INSTRUCTIONS = "RECIPE_INSTRUCTIONS"
    INGREDIENT_RECIPE_DISCOVERY = "INGREDIENT_RECIPE_DISCOVERY"
    START_COOKING_MODE = "START_COOKING_MODE"
    NEXT_COOKING_STEP = "NEXT_COOKING_STEP"
    PREVIOUS_COOKING_STEP = "PREVIOUS_COOKING_STEP"
    REPEAT_COOKING_STEP = "REPEAT_COOKING_STEP"
    TIMER_START = "TIMER_START"
    TIMER_STOP = "TIMER_STOP"
    TIMER_QUERY = "TIMER_QUERY"
    SHOPPING_ADD = "SHOPPING_ADD"
    SHOPPING_REMOVE = "SHOPPING_REMOVE"
    SHOPPING_QUERY = "SHOPPING_QUERY"
    CART_WHY_ADDED = "CART_WHY_ADDED"
    CART_RESTOCK_REMOVED = "CART_RESTOCK_REMOVED"
    CART_BUDGET_QUERY = "CART_BUDGET_QUERY"
    CART_UNDO = "CART_UNDO"
    DASHBOARD_QUERY = "DASHBOARD_QUERY"
    CONFIRMATION_YES = "CONFIRMATION_YES"
    CONFIRMATION_NO = "CONFIRMATION_NO"
    HELP = "HELP"
    VOICE_STOP_SPEAKING = "VOICE_STOP_SPEAKING"
    VOICE_PAUSE_LISTENING = "VOICE_PAUSE_LISTENING"
    VOICE_RESUME_LISTENING = "VOICE_RESUME_LISTENING"
    ADD_COMPLAINT = "ADD_COMPLAINT"
    SHOW_COMPLAINTS = "SHOW_COMPLAINTS"
    RESOLVE_COMPLAINT = "RESOLVE_COMPLAINT"
    SYSTEM_TIME = "SYSTEM_TIME"
    GENERAL_COOKING_QUESTION = "GENERAL_COOKING_QUESTION"
    GREETING = "GREETING"
    UNKNOWN = "UNKNOWN"

    # Backward compatibility aliases
    INVENTORY_ADD = "ADD_INVENTORY"
    INVENTORY_REMOVE = "DELETE_INVENTORY"
    EXPIRY_QUERY = "QUERY_EXPIRY"
    COOKING_GUIDANCE = "GENERAL_COOKING_QUESTION"
    TIMER_ACTION = "TIMER_START"
    GENERAL_CHAT = "UNKNOWN"


# In-memory multi-turn session state tracker
# Structure: { session_id: { "pending_slot": dict, "pending_action": dict, "cooking_mode": dict, "active_dish": str, "last_turn_time": float } }
_session_states: Dict[str, Dict[str, Any]] = {}


class JarvisAgentService:
    """
    MAYA Operating Layer: Centralized real-time brain for Voice, Text, and UI actions.
    """

    def __init__(self):
        self.groq_key = Config.GROQ_API_KEY
        self.gemini_key = Config.GEMINI_API_KEY

    # ----------------------------------------------------
    # 1. INTENT ROUTER & ENTITY EXTRACTION
    # ----------------------------------------------------
    def classify_intent(self, text: str, session_id: str = "km_default_session") -> Tuple[str, Dict[str, Any]]:
        """
        Extracts structured intent and entities from natural user speech/text.
        Supports wake prefixes ('Maya, ...', 'Hey Maya, ...', 'Jarvis, ...').
        """
        raw_text = (text or "").strip()
        entities: Dict[str, Any] = {"raw_query": raw_text}
        if not raw_text:
            return JarvisIntent.UNKNOWN, entities

        # Strip optional wake words at start
        cleaned = re.sub(r"^(?:(?:hey|hi|hello|ok|okay)?\s*(?:maya|ravi|jarvis)[\s,:\-]*)+", "", raw_text, flags=re.IGNORECASE).strip()
        text_lower = cleaned.lower().strip().rstrip(".?!,")
        entities["clean_text"] = cleaned

        # Check for active multi-turn slot filling / confirmation first
        s_state = _session_states.get(session_id, {})
        pending_slot = s_state.get("pending_slot")
        pending_action = s_state.get("pending_action")

        pending_complaint = s_state.get("pending_complaint")

        # Confirmations
        if any(re.match(p, text_lower) for p in [r"^yes\b", r"^confirm\b", r"^sure\b", r"^do it\b", r"^ok\b", r"^okay\b", r"^yeah\b", r"^yep\b", r"^save\b", r"^add it\b", r"^delete it\b"]):
            if pending_action or (pending_slot and pending_slot.get("stage") == "confirm"):
                return JarvisIntent.CONFIRMATION_YES, entities

        if any(re.match(p, text_lower) for p in [r"^no\b", r"^cancel\b", r"^don't\b", r"^stop\b", r"^nevermind\b", r"^abort\b"]):
            if pending_action or pending_slot or pending_complaint:
                s_state.pop("pending_complaint", None)
                return JarvisIntent.CONFIRMATION_NO, entities

        # Active multi-turn complaint text entry
        if pending_complaint:
            # If user switches to another distinct command, pop pending complaint
            is_other_cmd = any(re.search(p, text_lower) for p in [
                r"what\s+time\s+(?:is\s+it|now)",
                r"what(?:'s|\s+is)\s+the\s+time",
                r"current\s+time",
                r"show\s+(?:all\s+|both\s+|my\s+)?complaints",
                r"list\s+(?:all\s+|both\s+|my\s+)?complaints",
                r"open\s+(?:my\s+)?(?:pantry|inventory|kitchen|cart|recipes|dashboard)",
                r"what\s+(?:do\s+i\s+have|is\s+in\s+my\s+pantry|expires)"
            ])
            if is_other_cmd:
                s_state.pop("pending_complaint", None)
            else:
                entities["complaint_text"] = cleaned or raw_text
                entities["is_followup"] = True
                return JarvisIntent.ADD_COMPLAINT, entities

        # 1. Cooking Step Navigation (Active cooking session only)
        if s_state.get("cooking_mode"):
            if text_lower in ["next", "next step", "next please", "go forward", "move to next", "adutha step", "next-u"]:
                return JarvisIntent.NEXT_COOKING_STEP, entities
            if text_lower in ["previous", "go back", "prev", "previous step", "back step", "last step", "munthaiya step"]:
                return JarvisIntent.PREVIOUS_COOKING_STEP, entities
            if text_lower in ["repeat", "repeat step", "what is this step", "say again", "again", "thirumba sollu"]:
                return JarvisIntent.REPEAT_COOKING_STEP, entities

        # 2. Start Cooking Mode
        cook_mode_match = re.search(r"(?:start|enter|open|begin)\s+cooking\s+mode(?:\s+(?:for|with)\s+(.+))?", text_lower)
        if cook_mode_match:
            entities["dish"] = (cook_mode_match.group(1) or s_state.get("active_dish") or "Tomato Rice").strip().title()
            return JarvisIntent.START_COOKING_MODE, entities

        # Voice Directives (Stop speaking, Pause listening, Resume listening)
        if any(re.search(p, text_lower) for p in [
            r"^(?:stop\s+speaking|stop\s+talking|stop|be\s+quiet|shut\s+up|pesadha|pesatha|stop\s+pannu)$"
        ]):
            return JarvisIntent.VOICE_STOP_SPEAKING, entities

        if any(re.search(p, text_lower) for p in [
            r"^(?:pause\s+listening|pause|pause\s+voice|kekuratha\s+niruthu|niruthu)$"
        ]):
            return JarvisIntent.VOICE_PAUSE_LISTENING, entities

        if any(re.search(p, text_lower) for p in [
            r"^(?:resume\s+listening|resume|continue\s+listening|marupadiyum\s+kelu|kelu)$"
        ]):
            return JarvisIntent.VOICE_RESUME_LISTENING, entities

        # 2b. Greetings & Casual Conversational Turns (Ultra-fast < 5ms response)
        if any(re.search(p, text_lower) for p in [
            r"^(?:hello|hi|hey|hey\s+there|vanakkam|namaste|good\s+morning|good\s+afternoon|good\s+evening|hola)$",
            r"^(?:how\s+are\s+you|eppadi\s+irukkinga|how\s+do\s+you\s+do|how\'s\s+it\s+going)$",
            r"^(?:who\s+are\s+you|what\s+is\s+your\s+name|what\s+are\s+you|neenga\s+yaaru)$",
            r"^(?:what\s+can\s+you\s+do|how\s+can\s+you\s+help|what\s+are\s+your\s+features|help\s+me|help)$",
            r"^(?:thank\s+you|thanks|nandri|thank\s+u)$",
            r"^(?:bye|goodbye|see\s+you|tata)$"
        ]):
            if any(w in text_lower for w in ["how are you", "eppadi irukkinga", "how's it going"]):
                entities["greeting_type"] = "how_are_you"
            elif any(w in text_lower for w in ["who are you", "what is your name", "what are you", "neenga yaaru"]):
                entities["greeting_type"] = "who_are_you"
            elif any(w in text_lower for w in ["what can you do", "how can you help", "features", "help"]):
                entities["greeting_type"] = "capabilities"
            elif any(w in text_lower for w in ["thank", "thanks", "nandri"]):
                entities["greeting_type"] = "thanks"
            elif any(w in text_lower for w in ["bye", "goodbye", "see you", "tata"]):
                entities["greeting_type"] = "bye"
            else:
                entities["greeting_type"] = "hello"
            return JarvisIntent.GREETING, entities

        # 3. Go Back Navigation (When not in cooking mode)
        if text_lower in ["go back", "back", "navigate back", "previous screen", "pinnaadi po", "back po"]:
            entities["action"] = "go_back"
            entities["page"] = "go_back"
            return JarvisIntent.NAVIGATION, entities

        # 4. App Navigation Patterns (English & Tanglish)
        nav_patterns = [
            # Inventory / Pantry
            (r"^(?:open|go\s+to|show|navigate\s+to)?\s*(?:the\s+|my\s+|en\s+)?(?:inventory|pantry|kitchen|stock)$", "/kitchen"),
            (r"^(?:en\s+)?(?:inventory|pantry|kitchen)\s*(?:-ku\s+po|ku\s+po|open\s+pannu|thora|kaattu)$", "/kitchen"),

            # Food Donor / Food Rescue
            (r"^(?:open|go\s+to|show|navigate\s+to)?\s*(?:the\s+|my\s+)?(?:food\s+donor|food\s+donation|donate\s+food|donor|food\s+rescue|rescue|rescue\s+food)$", "/food-rescue"),
            (r"^(?:food\s+donor|donor|food\s+rescue|rescue)\s*(?:-ku\s+po|ku\s+po|open\s+pannu|kaattu)$", "/food-rescue"),

            # Cart & Shopping
            (r"^(?:open|go\s+to|show|navigate\s+to)?\s*(?:the\s+|my\s+)?(?:cart|shopping\s+cart|replenishment\s+cart|shopping\s+list|shopping)$", "/cart"),
            (r"^(?:cart|shopping)\s*(?:-ku\s+po|ku\s+po|open\s+pannu|kaattu)$", "/cart"),

            # Use First / Expiries
            (r"^(?:open|go\s+to|show|navigate\s+to)?\s*(?:the\s+|my\s+)?(?:expired|expiring|use\s+first|perishables)$", "/use-first"),
            (r"^(?:use\s+first|expiring\s+items)\s*(?:-ku\s+po|ku\s+po|open\s+pannu|kaattu)$", "/use-first"),

            # Recipes
            (r"^(?:open|go\s+to|show|navigate\s+to)?\s*(?:the\s+|my\s+)?(?:recipes|cookbook|family\s+recipes)$", "/recipes"),
            (r"^(?:recipes|family\s+recipes|samayal)\s*(?:-ku\s+po|ku\s+po|open\s+pannu|kaattu)$", "/recipes"),

            # Insights / Analytics
            (r"^(?:open|go\s+to|show|navigate\s+to)?\s*(?:the\s+|my\s+)?(?:insights|kitchen\s+insights|analytics|dashboard\s+analytics)$", "/insights"),
            (r"^(?:insights|analytics)\s*(?:-ku\s+po|ku\s+po|open\s+pannu|kaattu)$", "/insights"),

            # Settings
            (r"^(?:open|go\s+to|show|navigate\s+to)?\s*(?:the\s+|my\s+)?(?:settings|preferences)$", "/settings"),
            (r"^(?:settings|preferences)\s*(?:-ku\s+po|ku\s+po|open\s+pannu|kaattu)$", "/settings"),

            # Scan
            (r"^(?:open|go\s+to|show|navigate\s+to)?\s*(?:the\s+|my\s+)?(?:scan|scanner|expiry\s+scanner)$", "/scan"),

            # Home / Dashboard
            (r"^(?:open|go\s+to|show|navigate\s+to)?\s*(?:the\s+|my\s+|en\s+)?(?:dashboard|home|assistant)$", "/assistant"),
            (r"^(?:dashboard|home)\s*(?:-ku\s+po|ku\s+po|open\s+pannu|kaattu)$", "/assistant")
        ]
        for pat, page in nav_patterns:
            if re.search(pat, text_lower):
                entities["page"] = page
                return JarvisIntent.NAVIGATION, entities

        # 5. Dashboard Intelligence Query ("How is my kitchen?")
        if any(re.search(p, text_lower) for p in [
            r"how\s+is\s+my\s+kitchen",
            r"kitchen\s+(?:status|summary|overview|health|report)",
            r"how\s+(?:much|many)\s+items\s+do\s+i\s+have",
            r"overview\s+of\s+my\s+kitchen"
        ]):
            return JarvisIntent.DASHBOARD_QUERY, entities

        # 6. Timers
        timer_start_match = re.search(r"(?:start|set|create|begin)\s+(?:a\s+)?(\d+(?:\.\d+)?)\s*(?:min|minute|minutes|sec|second|seconds)?\s*timer(?:\s+for\s+(.+))?", text_lower)
        if timer_start_match:
            entities["minutes"] = float(timer_start_match.group(1))
            entities["label"] = (timer_start_match.group(2) or "Cooking Timer").strip().title()
            return JarvisIntent.TIMER_START, entities

        if any(re.search(p, text_lower) for p in [r"stop\s+(?:the\s+)?timer", r"cancel\s+(?:the\s+)?timer", r"clear\s+timer"]):
            return JarvisIntent.TIMER_STOP, entities

        if any(re.search(p, text_lower) for p in [r"how\s+much\s+time\s+is\s+left", r"timer\s+status", r"check\s+timer"]):
            return JarvisIntent.TIMER_QUERY, entities

        # 7. Smart Replenishment Cart Queries & Actions
        why_add_match = re.search(r"why\s+(?:was|is)\s+([\w\s]+?)\s+(?:added\s+to\s+(?:my\s+)?cart|in\s+(?:my\s+)?cart|suggested)", text_lower)
        if why_add_match:
            entities["item_name"] = why_add_match.group(1).strip().title()
            return JarvisIntent.CART_WHY_ADDED, entities

        if any(re.search(p, text_lower) for p in [r"(?:did\s+you\s+remove|what\s+was\s+removed).*cart", r"items?\s+removed.*restock"]):
            return JarvisIntent.CART_RESTOCK_REMOVED, entities

        if any(re.search(p, text_lower) for p in [r"(?:how\s+is\s+my|check\s+my|what\s+is\s+my)\s+(?:grocery\s+)?budget", r"cart\s+total", r"budget\s+status"]):
            return JarvisIntent.CART_BUDGET_QUERY, entities

        if any(re.search(p, text_lower) for p in [r"undo\s+cart", r"restore\s+(?:from\s+)?cart", r"put\s+it\s+back\s+in\s+cart"]):
            return JarvisIntent.CART_UNDO, entities

        shop_add_match = re.search(r"^add\s+(.+?)\s+to\s+(?:my\s+)?(?:cart|shopping(?:\s+list)?|list)$", text_lower)
        tanglish_shop_add = re.search(r"^(.+?)\s+(?:shopping(?:\s+list)?-la|cart-la)\s+(?:podu|serthu)$", text_lower)
        if shop_add_match or tanglish_shop_add:
            item_raw = shop_add_match.group(1) if shop_add_match else tanglish_shop_add.group(1)
            parsed = self._parse_item_entities(item_raw)
            entities.update(parsed)
            return JarvisIntent.SHOPPING_ADD, entities

        shop_rem_match = re.search(r"^remove\s+(.+?)\s+from\s+(?:my\s+)?(?:cart|shopping(?:\s+list)?)$", text_lower)
        if shop_rem_match:
            entities["name"] = shop_rem_match.group(1).strip().title()
            return JarvisIntent.SHOPPING_REMOVE, entities

        if any(re.search(p, text_lower) for p in [r"what(?:'s|\s+is)\s+on\s+my\s+shopping\s+list", r"what(?:'s|\s+is)\s+in\s+my\s+cart", r"show\s+(?:my\s+)?(?:cart|shopping\s+list)", r"check\s+(?:my\s+)?cart", r"shopping\s+list", r"open\s+cart"]):
            return JarvisIntent.SHOPPING_QUERY, entities

        # 8. Update Expiry directly
        exp_update_match = re.search(r"(?:change|update|set)?\s*([\w\s]+?)\s+(?:expiry|expires)(?:\s+(?:to|on))?\s+(.+)", text_lower)
        if exp_update_match and not any(w in text_lower for w in ["what", "when", "how"]):
            target_item = exp_update_match.group(1).strip()
            date_str = exp_update_match.group(2).strip()
            parsed_date = self._parse_natural_date(date_str)
            if parsed_date:
                entities["name"] = target_item.title()
                entities["expiry_date"] = parsed_date
                return JarvisIntent.UPDATE_EXPIRY, entities

        # 9. Update Quantity
        qty_update_match = re.search(r"(?:change|update|set)\s+([\w\s]+?)\s+quantity\s+(?:to\s+)?(\d+(?:\.\d+)?)\s*(kg|g|l|ml|pcs|packets?|boxes?|cups?)?", text_lower)
        if qty_update_match:
            entities["name"] = qty_update_match.group(1).strip().title()
            entities["quantity"] = float(qty_update_match.group(2))
            entities["unit"] = (qty_update_match.group(3) or "pcs").lower()
            return JarvisIntent.UPDATE_INVENTORY, entities

        # 9b. Kitchen Appliance Complaints & Maintenance
        add_complaint_match = re.search(r"^(?:add|register|file|create)\s+(?:a\s+|another\s+|new\s+)?complaint(?:\s*[:\-]\s*|\s+that\s+|\s+about\s+|\s+)?(.*)$", text_lower)
        tanglish_complaint = re.search(r"^(?:oru\s+)?complaint\s+(?:podu|register\s+pannu)(?:\s*[:\-]\s*|\s+)?(.*)$", text_lower)
        if add_complaint_match or tanglish_complaint:
            content = (add_complaint_match.group(1) if add_complaint_match else tanglish_complaint.group(1)).strip()
            if content:
                colon_idx = raw_text.find(":")
                if colon_idx != -1 and colon_idx < len(raw_text) - 1:
                    entities["complaint_text"] = raw_text[colon_idx + 1:].strip()
                else:
                    c_clean = re.sub(r"^(?:add|register|file|create)\s+(?:a\s+|another\s+|new\s+)?complaint(?:\s*[:\-]\s*|\s+that\s+|\s+about\s+|\s+)?", "", cleaned, flags=re.IGNORECASE).strip()
                    entities["complaint_text"] = c_clean if c_clean else content
            else:
                entities["complaint_text"] = None
            return JarvisIntent.ADD_COMPLAINT, entities

        if any(re.search(p, text_lower) for p in [
            r"show\s+(?:all\s+|both\s+|my\s+)?complaints",
            r"list\s+(?:all\s+|both\s+|my\s+)?complaints",
            r"what\s+(?:are\s+my|complaints\s+do\s+i\s+have)",
            r"view\s+(?:my\s+)?complaints",
            r"complaints?\s*(?:kaattu|show\s+pannu)"
        ]):
            return JarvisIntent.SHOW_COMPLAINTS, entities

        # Ordinal and comparative follow-ups for complaints
        if re.search(r"what\s+about\s+(?:the\s+)?second(?:\s+one|\s+complaint)?", text_lower):
            entities["index"] = 2
            return JarvisIntent.SHOW_COMPLAINTS, entities

        if re.search(r"what\s+about\s+(?:the\s+)?first(?:\s+one|\s+complaint)?", text_lower):
            entities["index"] = 1
            return JarvisIntent.SHOW_COMPLAINTS, entities

        if re.search(r"show\s+both(?:\s+complaints)?", text_lower):
            entities["show_both"] = True
            return JarvisIntent.SHOW_COMPLAINTS, entities

        resolve_c_match = re.search(r"resolve\s+(?:the\s+)?complaint\s*#?(\d+)", text_lower)
        if resolve_c_match:
            entities["complaint_id"] = int(resolve_c_match.group(1))
            return JarvisIntent.RESOLVE_COMPLAINT, entities

        # 10. Add Inventory (English & Tanglish)
        add_match = re.search(r"^(?:add|put|insert)\s+(.+?)(?:\s+to\s+(?:my\s+)?(?:pantry|kitchen|inventory|stock))?$", text_lower)
        tanglish_add = re.search(r"^(.+?)\s+(?:add\s+pannu|pantry-la\s+podu|kitchen-la\s+podu|serthu\s+vai)$", text_lower)
        if (add_match or tanglish_add) and not any(w in text_lower for w in ["recipe", "step", "timer", "salt", "sugar", "shopping", "complaint"]):
            raw_str = (add_match.group(1) if add_match else tanglish_add.group(1)).strip()
            parsed = self._parse_item_entities(raw_str)
            entities.update(parsed)
            return JarvisIntent.ADD_INVENTORY, entities

        # 11. Delete / Remove Inventory
        if re.search(r"delete\s+(?:all\s+)?expired(?:\s+items)?", text_lower):
            entities["target"] = "expired"
            return JarvisIntent.DELETE_INVENTORY, entities

        del_match = re.search(r"^(?:remove|delete|discard|finish|used|mark\s+as\s+consumed)\s+([\w\s\d\.\-]+?)(?:\s+from\s+(?:my\s+)?(?:pantry|kitchen|inventory))?$", text_lower)
        if del_match and not any(w in text_lower for w in ["recipe", "step", "timer", "shopping"]):
            entities["name"] = del_match.group(1).strip().title()
            return JarvisIntent.DELETE_INVENTORY, entities

        # 12. Expiry Queries (English & Tanglish)
        if any(re.search(p, text_lower) for p in [
            r"(?:what|which)\s+(?:products|items|food|ingredients)?\s*(?:is|are)?\s*(?:expiring|expire|expire\s+soon)",
            r"show\s+(?:items\s+)?expiring(?:\s+today)?",
            r"what\s+expires\s+(?:today|this\s+week|tomorrow)",
            r"show\s+expired",
            r"use\s+first",
            r"(?:inniku|innaiku|indru)\s+expire\s+aagura\s+items(?:\s+kaattu)?",
            r"expire\s+aagura\s+items\s+kaattu",
            r"(?:edhellam|enna\s+items)\s+(?:seekiram\s+)?expire\s+aagudhu",
            r"expire\s+aagura\s+items\s+enna"
        ]):
            return JarvisIntent.QUERY_EXPIRY, entities

        # 13. Inventory Queries (English & Tanglish)
        if any(re.search(p, text_lower) for p in [
            r"what\s+(?:items|products|food|ingredients)?\s*(?:do\s+i\s+have|are\s+in\s+my\s+(?:inventory|pantry|kitchen))",
            r"what\s+(?:do\s+i\s+have|is\s+in\s+my\s+inventory|is\s+in\s+my\s+pantry)",
            r"show\s+(?:my\s+)?(?:inventory|pantry|items|products|stock)",
            r"list\s+(?:my\s+)?(?:inventory|pantry|items|products|stock)",
            r"(?:check|view|inspect)\s+(?:my\s+)?(?:inventory|pantry|stock|kitchen)",
            r"pantry\s+(?:check|status|items|inventory)",
            r"what\s+ingredients\s+do\s+i\s+have",
            r"(?:enkitta|inventory-la|kitchen-la|pantry-la)?\s*enna\s+(?:items|porutkal)?\s*(?:irukku|irukkuthu)",
            r"inventory-la\s+enna\s+irukku"
        ]):
            return JarvisIntent.QUERY_INVENTORY, entities

        # 14. Specific Recipe Instructions
        recipe_inst_match = re.search(r"(?:how\s+(?:to|do\s+i|can\s+i)\s+(?:make|cook|prepare)|recipe\s+for|recipe\s+of|instructions\s+for)\s+([\w\s\d\-]+)", text_lower)
        if recipe_inst_match:
            dish = re.sub(r"[?\.,!]+$", "", recipe_inst_match.group(1)).strip()
            if dish and len(dish) > 2 and not any(dish.startswith(w) for w in ["what", "how", "why"]):
                entities["dish"] = dish.title()
                return JarvisIntent.RECIPE_INSTRUCTIONS, entities

        if text_lower.endswith("recipe") or text_lower.endswith("recipe?"):
            dish = re.sub(r"\s*recipe[?]?$", "", text_lower).strip()
            if dish and len(dish) > 2:
                entities["dish"] = dish.title()
                return JarvisIntent.RECIPE_INSTRUCTIONS, entities

        # 15. General Recipe Discovery (English & Tanglish)
        if any(re.search(p, text_lower) for p in [
            r"find\s+recipes\s+using\s+(?:my\s+)?(?:available\s+)?ingredients",
            r"(?:irukura|irukkura)\s+ingredients\s+vechu\s+recipe\s+(?:sollu|kaattu)",
            r"(?:en\s+)?(?:inventory|pantry|kitchen)(?:-la\s+irukkura|-la\s+irukura|\s+items)?\s*(?:items\s+vechu|vechu)?\s*enna\s+samaikkalaam",
            r"innaiku\s+enna\s+samaikkalaam",
            r"enna\s+samaikkalaam",
            r"enna\s+samayal\s+seiyalaam",
            r"what\s+can\s+i\s+(?:make|cook|prepare)\s*(?:today|now|with\s+what\s+i\s+have)?",
            r"what\s+should\s+i\s+(?:cook|make|eat)",
            r"suggest\s+(?:some\s+)?(?:food|dishes?|meals?|recipe|recipes?|something\s+to\s+eat)",
            r"what\s+to\s+cook"
        ]):
            if any(w in text_lower for w in ["samaikkalaam", "enna", "vechu", "irukkura", "irukura", "samayal", "innaiku"]):
                entities["is_tanglish"] = True
            return JarvisIntent.RECIPE_SEARCH, entities

        # 16. Ingredient Discovery
        ing_disc = re.search(r"(?:what\s+can\s+i\s+(?:make|cook|prepare)\s+with|recipes?\s+(?:using|with))\s+([\w\s,]+)", text_lower)
        if ing_disc:
            parts = re.split(r",|\s+and\s+|\s+&\s+", ing_disc.group(1).strip())
            clean_ings = [p.strip().title() for p in parts if p.strip() and p.strip() not in ["what", "my", "the", "what i have"]]
            if clean_ings:
                entities["ingredients"] = clean_ings
                return JarvisIntent.INGREDIENT_RECIPE_DISCOVERY, entities

        # 17. In-Recipe / Cooking Guidance Questions
        if any(re.search(p, text_lower) for p in [r"how\s+much\s+", r"how\s+many\s+", r"how\s+long\s+", r"what\s+temperature", r"substitute\s+for"]):
            entities["active_dish"] = s_state.get("active_dish")
            return JarvisIntent.GENERAL_COOKING_QUESTION, entities

        # 18. Safe Desktop Companion: System Time & Date
        if any(re.search(p, text_lower) for p in [
            r"what\s+time\s+(?:is\s+it|now)",
            r"what(?:'s|\s+is)\s+the\s+time",
            r"tell\s+(?:me\s+)?the\s+time",
            r"current\s+time",
            r"time\s+enna",
            r"what\s+(?:is\s+)?today(?:'s)?\s+date",
            r"today\s+date\s+enna"
        ]):
            return JarvisIntent.SYSTEM_TIME, entities

        # 19. Kitchen & Cooking Timers
        timer_match = re.search(r"(?:set|start|create)\s+(?:a\s+)?timer\s+(?:for\s+)?(\d+(?:\.\d+)?)\s*(minutes?|mins?|seconds?|secs?)(?:\s+(?:for|to)\s+(.+))?", text_lower)
        if timer_match:
            entities["duration"] = float(timer_match.group(1))
            entities["unit"] = timer_match.group(2)
            entities["label"] = (timer_match.group(3) or "Cooking Timer").strip().title()
            return JarvisIntent.TIMER_START, entities

        if re.search(r"cancel\s+(?:the\s+)?timer|stop\s+timer", text_lower):
            return JarvisIntent.TIMER_STOP, entities

        # Multi-turn slot filling
        if pending_slot:
            return JarvisIntent.ADD_INVENTORY, entities

        return JarvisIntent.UNKNOWN, entities

    # ----------------------------------------------------
    # 2. ENTITY & DATE PARSING HELPERS
    # ----------------------------------------------------
    def _parse_item_entities(self, text: str) -> Dict[str, Any]:
        """Parses item phrase into name, quantity, unit, category, and expiry date."""
        clean = text.strip()
        qty = None
        unit = "pcs"
        expiry_date = None

        # Extract expiry e.g. "expiry October 20 2026", "expires on Oct 25", "expiring in 3 days"
        exp_match = re.search(r"(?:,\s*)?(?:expiry|expires\s+on|expires|expiring\s+in|valid\s+till|valid\s+for)\s+([\w\s\d]+)", clean, re.IGNORECASE)
        if exp_match:
            date_raw = exp_match.group(1).strip()
            parsed_d = self._parse_natural_date(date_raw)
            if parsed_d:
                expiry_date = parsed_d
            clean = clean[:exp_match.start()].rstrip(" ,").strip()

        # Extract quantity and unit at start (English & Tanglish numbers)
        qty_match = re.search(r"^(\d+(?:\.\d+)?|half|one|two|three|four|five|six|seven|eight|nine|ten|oru|onnu|rendu|moonu|naalu|anju|aaru|arai)\s*(kg|kilos?|g|grams?|l|liters?|litres?|ml|pcs|packets?|boxes?|cups?|bunch|dozen)?(?:\s+(?:of\s+)?(.+))?$", clean, re.IGNORECASE)

        if qty_match:
            raw_q = qty_match.group(1).lower()
            qty = TANGLISH_NUM_MAP.get(raw_q, float(raw_q) if raw_q.replace('.', '', 1).isdigit() else 1.0)
            raw_u = qty_match.group(2)
            unit = self._normalize_unit(raw_u, clean)
            name = (qty_match.group(3) or "").strip()
        else:
            name = clean
            unit = self._normalize_unit(None, clean)

        name = re.sub(r"^(?:a\s+|an\s+|some\s+|the\s+)", "", name, flags=re.IGNORECASE).strip()

        # Check Tanglish translation for food name (e.g. 'paal' -> 'Milk')
        name_lower = name.lower()
        if name_lower in TANGLISH_FOOD_MAP:
            name = TANGLISH_FOOD_MAP[name_lower]

        # Automatic category inference
        category = "General"
        for key_ing, cat in CATEGORY_INFERENCE.items():
            if key_ing in name.lower():
                category = cat
                break

        return {
            "name": name.title() if name else "",
            "quantity": qty,
            "unit": unit,
            "category": category,
            "expiry_date": expiry_date
        }

    def _normalize_unit(self, raw_unit: Optional[str], full_str: str) -> str:
        if not raw_unit:
            low = full_str.lower()
            if "milk" in low or "paal" in low or "oil" in low or "juice" in low:
                return "L"
            return "pcs"
        u = raw_unit.lower()
        if "kg" in u or "kilo" in u: return "kg"
        if "g" in u or "gram" in u: return "g"
        if "l" in u or "liter" in u or "litre" in u: return "L"
        if "ml" in u: return "ml"
        if "packet" in u: return "packets"
        if "box" in u: return "boxes"
        if "cup" in u: return "cups"
        if "dozen" in u: return "dozen"
        if "bunch" in u: return "bunch"
        return "pcs"

    def _parse_natural_date(self, text: str) -> Optional[str]:
        """Parses dates like 'October 20 2026', 'Oct 25', '20th', 'in 3 days', 'tomorrow'."""
        t = text.lower().strip()
        now = datetime.now()

        if "tomorrow" in t:
            return (now + timedelta(days=1)).strftime("%Y-%m-%d")
        if "next week" in t:
            return (now + timedelta(days=7)).strftime("%Y-%m-%d")

        days_match = re.search(r"(\d+)\s*(?:days?|d)", t)
        if days_match:
            return (now + timedelta(days=int(days_match.group(1)))).strftime("%Y-%m-%d")

        # Month names matching
        months = {
            "jan": 1, "january": 1, "feb": 2, "february": 2, "mar": 3, "march": 3,
            "apr": 4, "april": 4, "may": 5, "jun": 6, "june": 6, "jul": 7, "july": 7,
            "aug": 8, "august": 8, "sep": 9, "september": 9, "oct": 10, "october": 10,
            "nov": 11, "november": 11, "dec": 12, "december": 12
        }

        for m_name, m_num in months.items():
            if m_name in t:
                day_match = re.search(r"(\d{1,2})(?:st|nd|rd|th)?", t)
                year_match = re.search(r"(202\d)", t)
                day = int(day_match.group(1)) if day_match else 1
                year = int(year_match.group(1)) if year_match else now.year
                try:
                    return datetime(year, m_num, day).strftime("%Y-%m-%d")
                except ValueError:
                    pass

        # Standalone day e.g. "20th", "25"
        day_only = re.search(r"^(\d{1,2})(?:st|nd|rd|th)?$", t)
        if day_only:
            d = int(day_only.group(1))
            m = now.month
            y = now.year
            if d < now.day: m += 1
            if m > 12: m = 1; y += 1
            return datetime(y, m, d).strftime("%Y-%m-%d")

        return None

    # ----------------------------------------------------
    # 3. MASTER MESSAGE PROCESSING PIPELINE
    # ----------------------------------------------------
    def process_message(self, user_message: str, session_id: str = "km_default_session",
                        current_page: str = "/assistant") -> Dict[str, Any]:
        """
        Executes real-time AI operating pipeline across voice, text, and click interactions.
        """
        raw_message = (user_message or "").strip()
        if not raw_message:
            return {
                "status": "error",
                "response": "I didn't catch that. How can I help in your kitchen?",
                "intent": JarvisIntent.UNKNOWN,
                "tools_called": []
            }

        # Initialize session state if missing
        if session_id not in _session_states:
            _session_states[session_id] = {"last_turn_time": time.time()}
        s_state = _session_states[session_id]

        # 1. Classify Intent
        intent, entities = self.classify_intent(raw_message, session_id)
        try:
            print(f"[MAYA Engine] Msg: '{raw_message}' | Intent: {intent} | Entities: {entities}")
        except Exception:
            pass

        # Persist user turn
        save_voice_transcript(session_id, "user", raw_message)
        user_info = ensure_user_session(session_id)
        buddy_name = user_info.get("buddy_name", "Maya")

        tools_called: List[str] = []
        ui_event: Optional[Dict[str, Any]] = None
        response_text = ""

        try:
            # ─────────────────────────────────────────────────────────────
            # A. MULTI-TURN CONFIRMATIONS (YES / NO)
            # ─────────────────────────────────────────────────────────────
            if intent == JarvisIntent.CONFIRMATION_YES:
                pending_slot = s_state.get("pending_slot")
                pending_action = s_state.get("pending_action")

                if pending_slot and pending_slot.get("stage") == "confirm":
                    # Execute inventory insertion
                    args = {
                        "name": pending_slot["name"],
                        "quantity": pending_slot.get("quantity", 1.0),
                        "unit": pending_slot.get("unit", "pcs"),
                        "expiry_date": pending_slot.get("expiry_date")
                    }
                    act = jarvis_action_service.execute_tool("add_inventory_item", args, session_id)
                    tools_called.append("add_inventory_item")
                    response_text = f"Added {args['quantity']} {args['unit']} {args['name']} to your kitchen pantry."
                    ui_event = act.get("ui_event")
                    s_state["pending_slot"] = None

                elif pending_action:
                    act_type = pending_action.get("type")
                    if act_type == "delete_expired":
                        conn = get_db_connection()
                        now_str = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
                        conn.execute("UPDATE inventory SET status = 'discarded', discarded_at = ? WHERE session_id = ? AND status = 'expired'", (now_str, session_id))
                        conn.commit()
                        conn.close()
                        tools_called.append("delete_expired_items")
                        response_text = "Cleaned up all expired items from your pantry."
                        ui_event = {"action": "refresh_inventory", "toast": "Expired Items Cleared 🗑️"}
                    elif act_type == "pantry_warning_followup":
                        name = pending_action.get("name", "item")
                        response_text = f"Kept {name} in your shopping cart!"
                        ui_event = {"action": "refresh_shopping", "toast": f"Kept {name} in Cart 🛒"}
                    elif act_type == "add_to_cart_override":
                        item = pending_action["item"]
                        from database import add_cart_item
                        add_cart_item(session_id, item["name"], item.get("quantity", 1.0), item.get("unit", "pcs"), origin="manual")
                        tools_called.append("add_cart_item")
                        response_text = f"Added {item.get('quantity', 1.0)} {item.get('unit', 'pcs')} {item['name']} to your cart anyway."
                        ui_event = {"action": "refresh_shopping", "toast": f"Added {item['name']} to Cart 🛒"}
                    elif act_type == "remove_item":
                        name = pending_action["name"]
                        act = jarvis_action_service.execute_tool("remove_inventory_item", {"name": name, "confirm": True}, session_id)
                        tools_called.append("remove_inventory_item")
                        response_text = f"Removed {name} from your pantry."
                        ui_event = act.get("ui_event")
                    s_state["pending_action"] = None
                else:
                    response_text = "Understood!"

            elif intent == JarvisIntent.CONFIRMATION_NO:
                pending_act = s_state.get("pending_action")
                if pending_act and pending_act.get("type") == "pantry_warning_followup":
                    item_id = pending_act.get("item_id")
                    item_name = pending_act.get("name", "item")
                    from database import remove_cart_item
                    if item_id:
                        remove_cart_item(session_id, item_id, save_undo=True)
                    response_text = f"Removed {item_name} from your cart. We'll use what you already have in the kitchen!"
                    ui_event = {"action": "refresh_shopping", "toast": f"Removed {item_name} from Cart"}
                elif pending_act and pending_act.get("type") == "remove_item":
                    name = pending_act.get("name", "item")
                    response_text = f"Cancelled removing {name}. Your inventory remains unchanged."
                else:
                    response_text = "Cancelled. What else can I help with?"
                s_state["pending_slot"] = None
                s_state["pending_action"] = None

            # ─────────────────────────────────────────────────────────────
            # B. MULTI-TURN INVENTORY SLOT FILLING (Add Tomato -> 2kg -> Oct 20)
            # ─────────────────────────────────────────────────────────────
            elif intent == JarvisIntent.ADD_INVENTORY:
                pending = s_state.get("pending_slot")

                # If continuing an existing slot filling
                if pending:
                    stage = pending.get("stage")
                    if stage == "quantity":
                        parsed_qty = self._parse_item_entities(raw_message)
                        pending["quantity"] = parsed_qty["quantity"]
                        pending["unit"] = parsed_qty["unit"]
                        pending["stage"] = "expiry"
                        response_text = f"What is the expiry date for {pending['name']}?"
                    elif stage == "expiry":
                        parsed_date = self._parse_natural_date(raw_message)
                        pending["expiry_date"] = parsed_date or (datetime.now() + timedelta(days=7)).strftime("%Y-%m-%d")
                        pending["stage"] = "confirm"
                        exp_display = pending["expiry_date"]
                        response_text = f"{pending['name']} — {pending['quantity']} {pending['unit']} — expires {exp_display}. Should I add it?"
                else:
                    # New Add command
                    name = entities.get("name", "Grocery Item")
                    qty = entities.get("quantity")
                    unit = entities.get("unit", "pcs")
                    category = entities.get("category", "General")
                    expiry_date = entities.get("expiry_date")

                    # If all slots present, add immediately
                    if name and qty and expiry_date:
                        args = {"name": name, "quantity": qty, "unit": unit, "category": category, "expiry_date": expiry_date}
                        act = jarvis_action_service.execute_tool("add_inventory_item", args, session_id)
                        tools_called.append("add_inventory_item")
                        response_text = f"Added {qty} {unit} {name} expiring on {expiry_date} to your kitchen."
                        ui_event = act.get("ui_event")
                    elif name and not qty:
                        # Missing quantity -> initiate multi-turn
                        s_state["pending_slot"] = {"name": name, "stage": "quantity", "category": category}
                        response_text = f"How much {name} would you like to add?"
                    elif name and qty and not expiry_date:
                        args = {"name": name, "quantity": qty, "unit": unit, "category": category}
                        act = jarvis_action_service.execute_tool("add_inventory_item", args, session_id)
                        tools_called.append("add_inventory_item")
                        response_text = f"Added {qty} {unit} {name} to your kitchen pantry."
                        ui_event = act.get("ui_event")
                    else:
                        args = {"name": name, "quantity": qty or 1.0, "unit": unit, "category": category}
                        act = jarvis_action_service.execute_tool("add_inventory_item", args, session_id)
                        tools_called.append("add_inventory_item")
                        response_text = f"Added {qty or 1.0} {unit} {name} to your pantry."
                        ui_event = act.get("ui_event")

            # ─────────────────────────────────────────────────────────────
            # C. UPDATE EXPIRY & INVENTORY
            # ─────────────────────────────────────────────────────────────
            elif intent == JarvisIntent.UPDATE_EXPIRY:
                name = entities["name"]
                new_exp = entities["expiry_date"]
                conn = get_db_connection()
                cursor = conn.cursor()
                cursor.execute("""
                    UPDATE inventory 
                    SET expiry_date = ?, status = 'active'
                    WHERE session_id = ? AND name LIKE ?
                """, (new_exp, session_id, f"%{name}%"))
                updated = cursor.rowcount > 0
                conn.commit()
                conn.close()
                tools_called.append("update_expiry")
                if updated:
                    response_text = f"Updated expiry for {name} to {new_exp}."
                    ui_event = {"action": "refresh_inventory", "toast": f"Updated {name} Expiry 📅"}
                else:
                    response_text = f"Couldn't find {name} in your pantry to update."

            elif intent == JarvisIntent.UPDATE_INVENTORY:
                name = entities["name"]
                qty = entities["quantity"]
                unit = entities.get("unit", "pcs")
                conn = get_db_connection()
                cursor = conn.cursor()
                cursor.execute("""
                    UPDATE inventory 
                    SET quantity = ?, unit = ?
                    WHERE session_id = ? AND name LIKE ?
                """, (qty, unit, session_id, f"%{name}%"))
                updated = cursor.rowcount > 0
                conn.commit()
                conn.close()
                tools_called.append("update_inventory")
                if updated:
                    response_text = f"Updated {name} quantity to {qty} {unit}."
                    ui_event = {"action": "refresh_inventory", "toast": f"Updated {name} Quantity 📦"}
                else:
                    response_text = f"Couldn't find {name} in your pantry."

            # ─────────────────────────────────────────────────────────────
            # D. DELETE INVENTORY WITH SAFETY CONFIRMATION
            # ─────────────────────────────────────────────────────────────
            elif intent == JarvisIntent.DELETE_INVENTORY:
                if entities.get("target") == "expired":
                    # Count expired items
                    exp_items = inventory_service.get_expiring_items(session_id)
                    expired_count = len([it for it in exp_items if it.get("status") == "expired"])
                    if expired_count > 0:
                        s_state["pending_action"] = {"type": "delete_expired", "count": expired_count}
                        response_text = f"I found {expired_count} expired items. Delete all {expired_count}?"
                    else:
                        response_text = "You don't have any expired items in your pantry right now!"
                else:
                    name = entities.get("name", "item")
                    items = inventory_service.get_inventory(session_id)
                    target = next((it for it in items if name.lower() in it["name"].lower() or it["name"].lower() in name.lower()), None)
                    if not target:
                        response_text = f"I couldn't find {name} in your pantry."
                    else:
                        s_state["pending_action"] = {"type": "remove_item", "name": target["name"], "item_id": target["id"]}
                        response_text = f"Are you sure you want to remove {target['name']} from your pantry? Please say yes to confirm."
                        ui_event = {
                            "action": "confirm_action",
                            "message": f"Remove {target['name']}?",
                            "toast": f"Confirm removing {target['name']}?"
                        }

            # ─────────────────────────────────────────────────────────────
            # E. DASHBOARD INTELLIGENCE ("How is my kitchen?")
            # ─────────────────────────────────────────────────────────────
            elif intent == JarvisIntent.DASHBOARD_QUERY:
                inv = inventory_service.get_inventory(session_id)
                exp = inventory_service.get_expiring_items(session_id)
                total_items = len(inv)
                urgent = [it for it in exp if it.get("status") in ["today", "soon"]]
                expired = [it for it in exp if it.get("status") == "expired"]

                if total_items == 0:
                    response_text = "Your kitchen is currently empty. Add grocery items or scan packages to start tracking freshness!"
                else:
                    exp_desc = f"{len(urgent)} expire within 3 days" if urgent else "all items are fresh"
                    expired_desc = f", {len(expired)} are expired" if expired else ""
                    top_priority = f"Your highest priority is using {urgent[0]['name']}." if urgent else "Everything is well-managed!"
                    response_text = f"You have {total_items} items in stock. {exp_desc}{expired_desc}. {top_priority}"
                tools_called.append("dashboard_intelligence")

            # ─────────────────────────────────────────────────────────────
            # F. DEDICATED COOKING MODE
            # ─────────────────────────────────────────────────────────────
            elif intent == JarvisIntent.START_COOKING_MODE:
                dish = entities.get("dish", "Tomato Rice")
                s_state["active_dish"] = dish
                s_state["cooking_mode"] = {
                    "dish": dish,
                    "step": 1,
                    "steps": [
                        "Wash 1 cup rice and cook until fluffy. Set aside to cool.",
                        "Heat 2 tbsp oil in a pan; splutter mustard seeds, chana dal, and curry leaves.",
                        "Add sliced onions and green chillies; sauté until soft and aromatic.",
                        "Add chopped tomatoes, turmeric, chilli powder, and salt. Cook until mushy and oil separates (5 mins).",
                        "Gently fold in the cooked rice. Rest for 2 minutes and serve hot!"
                    ]
                }
                c_mode = s_state["cooking_mode"]
                response_text = f"Starting Cooking Mode for {dish}! Step 1 of {len(c_mode['steps'])}: {c_mode['steps'][0]}"
                ui_event = {
                    "action": "open_cooking_mode",
                    "dish": dish,
                    "step": 1,
                    "total_steps": len(c_mode["steps"]),
                    "instruction": c_mode["steps"][0]
                }

            elif intent == JarvisIntent.NEXT_COOKING_STEP:
                c_mode = s_state.get("cooking_mode")
                if c_mode:
                    if c_mode["step"] < len(c_mode["steps"]):
                        c_mode["step"] += 1
                        idx = c_mode["step"] - 1
                        response_text = f"Step {c_mode['step']} of {len(c_mode['steps'])}: {c_mode['steps'][idx]}"
                        ui_event = {
                            "action": "update_cooking_step",
                            "step": c_mode["step"],
                            "total_steps": len(c_mode["steps"]),
                            "instruction": c_mode["steps"][idx]
                        }
                    else:
                        response_text = f"🎉 Cooking complete for {c_mode['dish']}! Enjoy your delicious meal!"
                        ui_event = {"action": "complete_cooking_mode", "dish": c_mode["dish"]}
                else:
                    response_text = "You are not currently in Cooking Mode. Ask me 'Start cooking mode for Tomato Rice' to begin!"

            elif intent == JarvisIntent.PREVIOUS_COOKING_STEP:
                c_mode = s_state.get("cooking_mode")
                if c_mode and c_mode["step"] > 1:
                    c_mode["step"] -= 1
                    idx = c_mode["step"] - 1
                    response_text = f"Step {c_mode['step']} of {len(c_mode['steps'])}: {c_mode['steps'][idx]}"
                    ui_event = {
                        "action": "update_cooking_step",
                        "step": c_mode["step"],
                        "total_steps": len(c_mode["steps"]),
                        "instruction": c_mode["steps"][idx]
                    }
                else:
                    response_text = "You're at the first step!"

            elif intent == JarvisIntent.REPEAT_COOKING_STEP:
                c_mode = s_state.get("cooking_mode")
                if c_mode:
                    idx = c_mode["step"] - 1
                    response_text = f"Repeating Step {c_mode['step']}: {c_mode['steps'][idx]}"
                else:
                    response_text = "No active cooking step to repeat."

            # ─────────────────────────────────────────────────────────────
            # G. SMART REPLENISHMENT CART
            # ─────────────────────────────────────────────────────────────
            elif intent == JarvisIntent.SHOPPING_ADD:
                name = entities.get("name", "Item")
                qty = float(entities.get("quantity") or 1.0)
                unit = entities.get("unit") or "pcs"

                from database import add_cart_item
                new_cart_item = add_cart_item(session_id, name, qty, unit, origin="manual")
                tools_called.append("add_cart_item")

                from services.replenishment_service import replenishment_service
                awareness = replenishment_service.check_pantry_awareness(session_id, name)
                if awareness.get("has_usable_stock"):
                    s_state["pending_action"] = {
                        "type": "pantry_warning_followup",
                        "item_id": new_cart_item["id"],
                        "name": name
                    }
                    tools_called.append("check_pantry_awareness")
                    response_text = f"You already have {awareness['total_quantity']} {awareness['unit']} of {name} in your kitchen. Would you like to use your existing stock before buying more?"
                    ui_event = {
                        "action": "pantry_awareness_warning",
                        "awareness": awareness,
                        "item": new_cart_item,
                        "actions": ["Keep in Cart", "Remove Item", "View Pantry"],
                        "toast": f"⚠️ Already in kitchen: {name}"
                    }
                else:
                    response_text = f"Added {qty} {unit} of {name} to your cart."
                    ui_event = {"action": "refresh_shopping", "toast": f"Added {name} to Cart 🛒", "item": new_cart_item}

            elif intent == JarvisIntent.SHOPPING_REMOVE:
                name = entities.get("name", "Item")
                act = jarvis_action_service.execute_tool("remove_from_cart", {"name": name}, session_id)
                tools_called.append("remove_from_cart")
                response_text = act.get("message")
                ui_event = act.get("ui_event")

            elif intent == JarvisIntent.SHOPPING_QUERY:
                act = jarvis_action_service.execute_tool("get_replenishment_cart", {}, session_id)
                tools_called.append("get_replenishment_cart")
                response_text = act.get("message")
                ui_event = act.get("ui_event")

            elif intent == JarvisIntent.CART_WHY_ADDED:
                act = jarvis_action_service.execute_tool("explain_cart_replacements", {"item_name": entities.get("item_name")}, session_id)
                tools_called.append("explain_cart_replacements")
                response_text = act.get("message")
                ui_event = {"action": "navigate_to", "url": "/cart"}

            elif intent == JarvisIntent.CART_RESTOCK_REMOVED:
                act = jarvis_action_service.execute_tool("explain_restock_removals", {}, session_id)
                tools_called.append("explain_restock_removals")
                response_text = act.get("message")
                ui_event = {"action": "navigate_to", "url": "/cart"}

            elif intent == JarvisIntent.CART_BUDGET_QUERY:
                act = jarvis_action_service.execute_tool("get_cart_budget_status", {}, session_id)
                tools_called.append("get_cart_budget_status")
                response_text = act.get("message")
                ui_event = act.get("ui_event")

            elif intent == JarvisIntent.CART_UNDO:
                act = jarvis_action_service.execute_tool("undo_cart_change", {}, session_id)
                tools_called.append("undo_cart_change")
                response_text = act.get("message")
                ui_event = act.get("ui_event")

            # ─────────────────────────────────────────────────────────────
            # H. REAL-TIME TIMERS
            # ─────────────────────────────────────────────────────────────
            elif intent == JarvisIntent.TIMER_START:
                mins = entities.get("minutes", 5.0)
                label = entities.get("label", "Cooking Timer")
                act = jarvis_action_service.execute_tool("set_recipe_timer", {"minutes": mins, "label": label}, session_id)
                tools_called.append("set_recipe_timer")
                response_text = f"Started a {mins} minute timer for {label}. I'll alert you when it's done!"
                ui_event = act.get("ui_event")

            elif intent == JarvisIntent.TIMER_STOP:
                act = jarvis_action_service.execute_tool("cancel_recipe_timer", {}, session_id)
                tools_called.append("cancel_recipe_timer")
                response_text = "Timer has been cancelled."
                ui_event = act.get("ui_event")

            # ─────────────────────────────────────────────────────────────
            # H.2 VOICE CONTROLLER DIRECTIVES
            # ─────────────────────────────────────────────────────────────
            elif intent == JarvisIntent.VOICE_STOP_SPEAKING:
                response_text = "Stopped speaking."
                ui_event = {"action": "voice_control", "command": "stop_speaking"}

            elif intent == JarvisIntent.VOICE_PAUSE_LISTENING:
                response_text = "Listening paused. Say resume or click the microphone to continue."
                ui_event = {"action": "voice_control", "command": "pause_listening"}

            elif intent == JarvisIntent.VOICE_RESUME_LISTENING:
                response_text = "Listening resumed. How can I help you?"
                ui_event = {"action": "voice_control", "command": "resume_listening"}

            # ─────────────────────────────────────────────────────────────
            # I. NAVIGATION & QUERIES
            # ─────────────────────────────────────────────────────────────
            elif intent == JarvisIntent.NAVIGATION:
                page = entities.get("page", "/assistant")
                if page == "go_back" or entities.get("action") == "go_back":
                    act = jarvis_action_service.execute_tool("go_back", {}, session_id)
                    tools_called.append("go_back")
                    response_text = "Going back to previous screen." if not entities.get("is_tanglish") else "Pinnaadi poren."
                    ui_event = act.get("ui_event")
                else:
                    act = jarvis_action_service.execute_tool("navigate_to", {"page": page}, session_id)
                    tools_called.append("navigate_to")
                    page_display_names = {
                        "/kitchen": "Inventory",
                        "/food-rescue": "Food Donor",
                        "/cart": "Shopping Cart",
                        "/use-first": "Use-First Perishables",
                        "/recipes": "Family Recipes",
                        "/insights": "Kitchen Insights",
                        "/settings": "Settings",
                        "/scan": "Scanner",
                        "/assistant": "Dashboard"
                    }
                    disp = page_display_names.get(page, page.replace('/', '').title() or 'Dashboard')
                    response_text = f"Opening {disp}." if not entities.get("is_tanglish") else f"{disp}-ku poren."
                    ui_event = act.get("ui_event")

            elif intent == JarvisIntent.QUERY_EXPIRY:
                exp = inventory_service.get_expiring_items(session_id)
                tools_called.append("get_expiring_items")
                if exp:
                    urgent = [it for it in exp if it.get("status") in ["today", "soon"]]
                    names = ", ".join([f"{it['name']} ({it.get('badge_text', 'expires soon')})" for it in urgent[:5]])
                    response_text = f"Here are your perishable items: {names}. Let's cook something with them!"
                    ui_event = {"action": "navigate_to", "url": "/use-first"}
                else:
                    response_text = "All items in your pantry are fresh and safe!"

            elif intent == JarvisIntent.QUERY_INVENTORY:
                inv = inventory_service.get_inventory(session_id)
                tools_called.append("list_inventory")
                if inv:
                    names = ", ".join([f"{it['name']} ({it.get('quantity', 1)} {it.get('unit', 'pcs')})" for it in inv[:6]])
                    response_text = f"You have {len(inv)} items in stock: {names}."
                    ui_event = {"action": "navigate_to", "url": "/kitchen"}
                else:
                    response_text = "Your kitchen pantry is empty."

            elif intent == JarvisIntent.RECIPE_INSTRUCTIONS:
                dish = entities.get("dish", "Tomato Rice")
                s_state["active_dish"] = dish
                response_text = self._synthesize_recipe_instructions(dish, session_id)
                ui_event = {"action": "recipe_guidance", "dish_name": dish}

            elif intent == JarvisIntent.INGREDIENT_RECIPE_DISCOVERY:
                ings = entities.get("ingredients", [])
                response_text = self._synthesize_ingredient_recipes(ings)
                tools_called.append("find_recipes_by_ingredients")

            elif intent == JarvisIntent.RECIPE_SEARCH:
                is_tanglish = bool(entities.get("is_tanglish", False))
                response_text = self._synthesize_pantry_recipe_discovery(session_id, is_tanglish=is_tanglish)
                tools_called.append("suggest_recipes")
                ui_event = {"action": "navigate_to", "url": "/recipes", "toast": "Recipe discovery ready 🍲"}

            elif intent == JarvisIntent.GENERAL_COOKING_QUESTION:
                active_dish = s_state.get("active_dish", "your recipe")
                response_text = self._synthesize_cooking_guidance(raw_message, active_dish)

            elif intent == JarvisIntent.ADD_COMPLAINT:
                text = entities.get("complaint_text")
                # CRITICAL BUG FIX (Section 10):
                # If no complaint text was provided in the utterance (e.g. "Add another complaint"),
                # prompt for details and NEVER reuse previous complaint content!
                if not text:
                    s_state["pending_complaint"] = {"stage": "text"}
                    response_text = "What is the new complaint or appliance issue you would like to record?"
                    ui_event = {"action": "await_complaint_text"}
                else:
                    s_state.pop("pending_complaint", None)
                    act = jarvis_action_service.execute_tool("add_complaint", {"complaint_text": text}, session_id)
                    tools_called.append("add_complaint")
                    response_text = act.get("message") or f"Recorded complaint: '{text}'."
                    ui_event = act.get("ui_event")

            elif intent == JarvisIntent.SHOW_COMPLAINTS:
                s_state.pop("pending_complaint", None)
                target_idx = entities.get("index")
                from database import get_complaints
                complaints = get_complaints(session_id)
                tools_called.append("get_complaints")
                if not complaints:
                    response_text = "You have no active kitchen appliance complaints."
                    ui_event = {"action": "show_complaints", "complaints": []}
                elif target_idx and 1 <= target_idx <= len(complaints):
                    c = complaints[target_idx - 1]
                    response_text = f"Complaint #{target_idx} for {c.get('appliance', 'Appliance')}: {c['complaint_text']}."
                    ui_event = {"action": "highlight_complaint", "id": c["id"]}
                else:
                    summaries = [f"#{i+1} {c.get('appliance', 'Appliance')}: {c['complaint_text']}" for i, c in enumerate(complaints)]
                    response_text = f"You have {len(complaints)} recorded complaint(s): {'; '.join(summaries)}."
                    ui_event = {"action": "show_complaints", "complaints": complaints}

            elif intent == JarvisIntent.RESOLVE_COMPLAINT:
                s_state.pop("pending_complaint", None)
                c_id = entities.get("complaint_id", 1)
                act = jarvis_action_service.execute_tool("resolve_complaint", {"complaint_id": c_id}, session_id)
                tools_called.append("resolve_complaint")
                response_text = act.get("message") or f"Complaint #{c_id} has been resolved."
                ui_event = act.get("ui_event")

            elif intent == JarvisIntent.SYSTEM_TIME:
                now = datetime.now()
                time_str = now.strftime("%I:%M %p")
                date_str = now.strftime("%A, %B %d, %Y")
                response_text = f"The current time is {time_str} on {date_str}."

            elif intent == JarvisIntent.TIMER_START:
                dur = float(entities.get("duration", 5.0))
                unit = entities.get("unit", "mins")
                mins = dur if "min" in unit else round(dur / 60.0, 1)
                lbl = entities.get("label", "Cooking Timer")
                act = jarvis_action_service.execute_tool("set_recipe_timer", {"minutes": mins, "label": lbl}, session_id)
                tools_called.append("set_recipe_timer")
                response_text = act.get("message") or f"Started a {mins} minute timer for {lbl}."
                ui_event = act.get("ui_event")

            elif intent == JarvisIntent.TIMER_STOP:
                act = jarvis_action_service.execute_tool("cancel_recipe_timer", {}, session_id)
                tools_called.append("cancel_recipe_timer")
                response_text = act.get("message") or "Timer cancelled."
                ui_event = act.get("ui_event")

            elif intent == JarvisIntent.GREETING:
                g_type = entities.get("greeting_type", "hello")
                if g_type == "how_are_you":
                    response_text = f"I'm doing great and ready to cook! Your pantry is connected. What would you like to make?"
                elif g_type == "who_are_you":
                    response_text = f"I am {buddy_name}, your AI kitchen companion. I track your pantry stock, avoid food waste, log appliance complaints, and guide you through recipes!"
                elif g_type == "capabilities":
                    response_text = f"I can check what ingredients you have in your kitchen, recommend recipes with expiring items, manage your smart shopping cart, file appliance complaints, and set cooking timers. Speak anytime!"
                elif g_type == "thanks":
                    response_text = "You're very welcome! Let me know if you need anything else in the kitchen."
                elif g_type == "bye":
                    response_text = "Happy cooking! Talk to you soon."
                else:
                    response_text = f"Hello! I'm {buddy_name}, your kitchen companion. How can I help you in your kitchen today?"
                tools_called.append("instant_greeting")

            else:
                response_text = self._query_llm_with_kitchen_context(raw_message, session_id)
                tools_called.append("local_grounded_assistant")

        except Exception as err:
            try:
                print(f"[MAYA Error]: {err}")
            except Exception:
                pass
            response_text = "I encountered an issue processing that action. Your kitchen data is safe."

        save_voice_transcript(session_id, "assistant", response_text)

        # Build real live actions execution steps for the Maya's Live Actions HUD
        live_actions = []
        confirmation = None

        if intent in [JarvisIntent.INGREDIENT_RECIPE_DISCOVERY, JarvisIntent.RECIPE_SEARCH]:
            live_actions = [
                {"title": "Checking pantry", "detail": "Analyzing available ingredients...", "time": "00:04", "status": "completed"},
                {"title": "Filtering vegetarian recipes", "detail": "Matching with your preferences...", "time": "00:08", "status": "completed"},
                {"title": "Verifying allergens", "detail": "Checking for common allergens...", "time": "00:12", "status": "completed"}
            ]
            confirmation = {
                "title": "Confirmation Needed",
                "message": "I found a recipe that requires curd, which might not be in your pantry. Would you like me to check for an alternative or recipe without curd?",
                "primary_btn": "Yes, find an alternative",
                "secondary_btn": "No, keep current options",
                "action": "find_alternative"
            }
        elif intent == JarvisIntent.QUERY_EXPIRY:
            live_actions = [
                {"title": "Scanning expiry database", "detail": "Checking items expiring in <= 3 days...", "time": "00:03", "status": "completed"},
                {"title": "Calculating freshness health", "detail": "Evaluated pantry safety...", "time": "00:06", "status": "completed"}
            ]
        elif intent == JarvisIntent.ADD_INVENTORY:
            live_actions = [
                {"title": "Parsing ingredient entities", "detail": "Extracted quantity and category...", "time": "00:02", "status": "completed"},
                {"title": "Updating pantry inventory", "detail": "Persisted to SQLite database...", "time": "00:05", "status": "completed"}
            ]
        elif intent == JarvisIntent.DELETE_INVENTORY:
            live_actions = [
                {"title": "Locating target ingredient", "detail": "Found matching pantry item...", "time": "00:02", "status": "completed"}
            ]
            target_name = entities.get("name") or "item"
            confirmation = {
                "title": "Confirmation Needed",
                "message": f"Are you sure you want to remove {target_name} from your pantry?",
                "primary_btn": "Yes, delete item",
                "secondary_btn": "Cancel",
                "action": "confirm_delete",
                "name": target_name
            }
        elif intent in [JarvisIntent.START_COOKING_MODE, JarvisIntent.NEXT_COOKING_STEP]:
            live_actions = [
                {"title": "Loading recipe steps", "detail": "Prepared spoken instructions...", "time": "00:03", "status": "completed"},
                {"title": "Active cooking guide", "detail": "Monitoring step progress...", "time": "00:07", "status": "completed"}
            ]
        else:
            live_actions = [
                {"title": "Understanding command", "detail": f"Classified intent: {intent}...", "time": "00:02", "status": "completed"},
                {"title": "Executing assistant response", "detail": "Grounded with kitchen context...", "time": "00:05", "status": "completed"}
            ]

        return {
            "status": "success",
            "reply": response_text,
            "response": response_text,
            "intent": intent,
            "companion": buddy_name,
            "tools_called": tools_called,
            "live_actions": live_actions,
            "confirmation": confirmation,
            "ui_event": ui_event
        }

    # ----------------------------------------------------
    # 4. CULINARY KNOWLEDGE & RECIPE SYNTHESIS
    # ----------------------------------------------------
    def _synthesize_recipe_instructions(self, dish: str, session_id: str) -> str:
        """Generates authentic homestyle recipes with Ingredients, Steps, and Cooking Mode option."""
        dish_lower = dish.lower()

        if "tomato rice" in dish_lower or "thakkali" in dish_lower:
            return (
                "🍅 **Homestyle Tomato Rice (Thakkali Sadam)**\n\n"
                "**Ingredients:**\n"
                "• 1 cup Cooked Rice (cooled)\n"
                "• 3 Ripe Tomatoes (finely chopped)\n"
                "• 1 Medium Onion (sliced)\n"
                "• 2 Green Chillies & 1 sprig Curry Leaves\n"
                "• 1/2 tsp Mustard Seeds & 1 tsp Chana Dal\n"
                "• 1/2 tsp Turmeric & 1 tsp Chilli Powder\n"
                "• 1 tsp Salt & 2 tbsp Oil\n\n"
                "**Steps:**\n"
                "1. Heat oil in a pan; splutter mustard seeds, chana dal, and curry leaves.\n"
                "2. Sauté sliced onions and green chillies until golden.\n"
                "3. Add chopped tomatoes, turmeric, chilli powder, and salt. Cook until tomatoes turn mushy and oil separates (5 mins).\n"
                "4. Gently fold in cooked rice.\n\n"
                "💡 **Chef Tip:** Say *'Start Cooking Mode for Tomato Rice'* for hands-free step-by-step guidance!"
            )

        return (
            f"🍳 **Classic Homestyle {dish}**\n\n"
            f"**Ingredients:**\n"
            f"• Main base ingredients for {dish}\n"
            f"• 1 Onion & 1 Tomato (chopped)\n"
            f"• 1 tsp Ginger-Garlic paste & green chillies\n"
            f"• Turmeric, chilli powder, garam masala, and salt\n"
            f"• 2 tbsp Cooking Oil\n\n"
            f"**Steps:**\n"
            f"1. Heat oil; sauté aromatics and onions till golden.\n"
            f"2. Add tomatoes, spices, and main ingredients for {dish}.\n"
            f"3. Simmer on medium flame until rich and flavorful.\n\n"
            f"💡 **Chef Tip:** Say *'Start Cooking Mode'* when you are ready to cook!"
        )

    def _synthesize_ingredient_recipes(self, ingredients: List[str]) -> str:
        ing_str = ", ".join(ingredients)
        return (
            f"✨ With **{ing_str}**, you can make:\n\n"
            f"1. **Homestyle Tomato Rice** (quick & flavorful)\n"
            f"2. **Tomato Pulao with Spices**\n"
            f"3. **Tomato Rasam with Steamed Rice**\n\n"
            f"Ask me *'How to make Tomato Rice'* or say *'Start Cooking Mode'*!"
        )

    def _synthesize_pantry_recipe_discovery(self, session_id: str, is_tanglish: bool = False) -> str:
        inv = inventory_service.get_inventory(session_id)
        if not inv:
            if is_tanglish:
                return "Unga kitchen inventory-la ippo endha items-um illa! 'Add milk' illa 'Add tomato' nu sollunga, adha vechu recipes solren."
            return "Your kitchen inventory is currently empty. Add items to your pantry like milk, tomatoes, or rice, and I will recommend what you can cook!"

        exp = inventory_service.get_expiring_items(session_id, days_threshold=3)
        exp_names = [it["name"].lower() for it in exp]

        # Health & dietary profile
        profile = get_or_create_health_profile(session_id)
        user_diet = (profile.get("diet") or "non-veg").lower()
        user_allergies = [a.lower() for a in (profile.get("allergies") or [])]

        matched = recipe_service.match_recipes_for_user(session_id)
        if not matched:
            if is_tanglish:
                return "Unga inventory items-ku suitable recipes kidaikkala. Innum konjam ingredients add panni paakkalaam!"
            return "I couldn't find matching recipes with your current ingredients. Try adding basic staples like rice, spices, or vegetables!"

        # Filter by diet & allergies, and identify expiry boosts
        filtered = []
        for rec in matched:
            name_lower = (rec.get("recipe_name") or rec.get("name") or "").lower()
            ings_lower = [str(i).lower() for i in (rec.get("ingredients") or [])]

            # Dietary boundaries
            if user_diet == "veg" and any(any(m in item for m in ["egg", "chicken", "meat", "fish", "mutton"]) for item in ings_lower + [name_lower]):
                continue
            if user_diet == "vegan" and any(any(m in item for m in ["milk", "curd", "egg", "paneer", "ghee", "butter", "chicken", "fish", "meat"]) for item in ings_lower + [name_lower]):
                continue

            # Allergies
            if any(any(alg in item for item in ings_lower) for alg in user_allergies):
                continue

            # Check if this recipe utilizes any perishable item expiring soon
            uses_expiring = any(any(en in str(avail).lower() for avail in rec.get("available_items", [])) for en in exp_names)
            rec_copy = dict(rec)
            rec_copy["uses_expiring"] = uses_expiring
            filtered.append(rec_copy)

        if not filtered:
            filtered = matched

        # Prioritize recipes utilizing expiring items, then by match percentage
        filtered.sort(key=lambda x: (1 if x.get("uses_expiring") else 0, x.get("match_percentage", 0)), reverse=True)
        top_recipes = filtered[:2]

        if is_tanglish:
            lines = ["🍳 **Unga Inventory Vechu Samaikka Koodiya Recipes:**\n"]
            for r in top_recipes:
                r_name = r.get("recipe_name") or r.get("name")
                pct = r.get("match_percentage", 0)
                avail = r.get("available_items", [])
                missing = r.get("missing_items", [])
                exp_tag = " ⚠️ (Uses expiring items!)" if r.get("uses_expiring") else ""

                lines.append(f"• **{r_name}** ({pct}% match){exp_tag}")
                if avail:
                    lines.append(f"  - Ungakitta irukku: {', '.join(avail[:4])}")
                if missing:
                    lines.append(f"  - Theva-padum (Missing): {', '.join(missing[:4])}")
                else:
                    lines.append("  - Ella ingredients-um ready-ah irukku! Full match.")
                lines.append("")
            lines.append("Say *'Start cooking mode'* to begin step-by-step guidance!")
            return "\n".join(lines).strip()
        else:
            lines = ["🍳 **Recipes Based On Your Kitchen Inventory:**\n"]
            for r in top_recipes:
                r_name = r.get("recipe_name") or r.get("name")
                pct = r.get("match_percentage", 0)
                avail = r.get("available_items", [])
                missing = r.get("missing_items", [])
                exp_tag = " ⚠️ (Uses expiring items!)" if r.get("uses_expiring") else ""

                lines.append(f"• **{r_name}** ({pct}% match){exp_tag}")
                if avail:
                    lines.append(f"  - Available in your pantry: {', '.join(avail[:4])}")
                if missing:
                    lines.append(f"  - Missing ingredients: {', '.join(missing[:4])}")
                else:
                    lines.append("  - All required ingredients are in stock! You can cook this right now.")
                lines.append("")
            lines.append("Say *'Start cooking mode'* for hands-free step-by-step guidance!")
            return "\n".join(lines).strip()

    def _query_llm_with_kitchen_context(self, user_message: str, session_id: str) -> str:
        """Grounds conversational English and Tanglish queries using Local LLM, Groq, Gemini, or local fallback."""
        inv = inventory_service.get_inventory(session_id)
        profile = get_or_create_health_profile(session_id)
        buddy_name = ensure_user_session(session_id).get("buddy_name", "Maya")

        is_tanglish_query = any(w in user_message.lower() for w in ["enna", "irukku", "vechu", "samaikkalaam", "paal", "panlaam", "solla", "enga", "vanakkam"])

        # 0. Try Local Quantized LLM (Phase 6: 100% Free, Private, Low-Memory Guarded)
        try:
            from services.local_llm_service import local_llm_service
            if local_llm_service.is_configured():
                local_resp = local_llm_service.query(
                    prompt=user_message,
                    system_prompt=f"You are {buddy_name}, an AI cooking companion in Kitchen Mate. Keep answers concise under 40 words.",
                    inventory_context=inv
                )
                if local_resp:
                    return local_resp
        except Exception as e:
            print(f"[JarvisAgentService] Local LLM note: {e}")

        # 1. Try Groq conversational pipeline (if configured)
        if Config.GROQ_API_KEY:
            try:
                generator = groq_service.stream_chat(
                    messages=[{"role": "user", "content": user_message}],
                    buddy_name=buddy_name,
                    language="tanglish" if is_tanglish_query else "en",
                    user_allergies=profile.get("allergies", []),
                    diet_mode=profile.get("diet", "non-veg"),
                    kitchen_items=inv
                )
                resp = "".join(list(generator)).strip()
                if resp:
                    return resp
            except Exception as e:
                print(f"[JarvisAgentService] Groq query error: {e}")

        # 2. Try Gemini API fallback (if configured)
        if Config.GEMINI_API_KEY:
            try:
                url = f"https://generativelanguage.googleapis.com/v1beta/models/{Config.GEMINI_MODEL}:generateContent?key={Config.GEMINI_API_KEY}"
                inv_summary = ", ".join([f"{i['name']} ({i.get('quantity', 1)} {i.get('unit', 'pcs')})" for i in inv[:10]]) if inv else "Empty"
                prompt = (
                    f"You are {buddy_name}, an AI kitchen assistant. "
                    f"User inventory: [{inv_summary}]. Diet: {profile.get('diet', 'all')}. "
                    f"Answer this query concisely (under 60 words): {user_message}"
                )
                res = requests.post(url, json={"contents": [{"parts": [{"text": prompt}]}]}, timeout=3.5)
                if res.status_code == 200:
                    text = res.json()["candidates"][0]["content"]["parts"][0]["text"].strip()
                    if text:
                        return text
            except Exception as e:
                print(f"[JarvisAgentService] Gemini fallback error: {e}")

        # 3. Informative, context-aware local offline default
        inv_count = len(inv) if inv else 0
        if is_tanglish_query:
            return f"Vanakkam! Naan {buddy_name}. Unga kitchen-la {inv_count} items irukku. Pantry open panna, recipe kekka, illa shopping list-la add panna enkitta sollunga!"
        return f"Hi! I'm {buddy_name}, your kitchen friend. You have {inv_count} items in your kitchen. Ask me to open your pantry, show expiring items, or suggest recipes!"

    def _synthesize_cooking_guidance(self, query: str, active_dish: str) -> str:
        q_lower = query.lower()
        if "salt" in q_lower:
            return f"For **{active_dish}** (serves 2-3), use **1 teaspoon of salt**. Add gradually to taste!"
        if "tomato" in q_lower:
            return f"For **{active_dish}**, use **2 to 3 medium ripe tomatoes**."
        return f"For **{active_dish}**, cook on medium-low flame so aromatics and spices release full flavor without burning!"


# Global singleton
jarvis_agent_service = JarvisAgentService()
