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
    DASHBOARD_QUERY = "DASHBOARD_QUERY"
    CONFIRMATION_YES = "CONFIRMATION_YES"
    CONFIRMATION_NO = "CONFIRMATION_NO"
    HELP = "HELP"
    GENERAL_COOKING_QUESTION = "GENERAL_COOKING_QUESTION"
    UNKNOWN = "UNKNOWN"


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

        # Confirmations
        if any(re.match(p, text_lower) for p in [r"^yes\b", r"^confirm\b", r"^sure\b", r"^do it\b", r"^ok\b", r"^okay\b", r"^yeah\b", r"^yep\b", r"^save\b", r"^add it\b", r"^delete it\b"]):
            if pending_action or (pending_slot and pending_slot.get("stage") == "confirm"):
                return JarvisIntent.CONFIRMATION_YES, entities

        if any(re.match(p, text_lower) for p in [r"^no\b", r"^cancel\b", r"^don't\b", r"^stop\b", r"^nevermind\b", r"^abort\b"]):
            if pending_action or pending_slot:
                return JarvisIntent.CONFIRMATION_NO, entities

        # 1. Cooking Step Navigation
        if text_lower in ["next", "next step", "next please", "go forward", "move to next"]:
            return JarvisIntent.NEXT_COOKING_STEP, entities
        if text_lower in ["previous", "go back", "prev", "previous step", "back step", "last step"]:
            return JarvisIntent.PREVIOUS_COOKING_STEP, entities
        if text_lower in ["repeat", "repeat step", "what is this step", "say again", "again"]:
            return JarvisIntent.REPEAT_COOKING_STEP, entities

        # 2. Start Cooking Mode
        cook_mode_match = re.search(r"(?:start|enter|open|begin)\s+cooking\s+mode(?:\s+(?:for|with)\s+(.+))?", text_lower)
        if cook_mode_match:
            entities["dish"] = (cook_mode_match.group(1) or s_state.get("active_dish") or "Tomato Rice").strip().title()
            return JarvisIntent.START_COOKING_MODE, entities

        # 3. Navigation
        nav_patterns = [
            (r"(?:open|go\s+to|show|navigate\s+to)\s+(?:the\s+)?(?:inventory|pantry|kitchen|my\s+kitchen|stock)", "/kitchen"),
            (r"(?:open|go\s+to|show|navigate\s+to)\s+(?:the\s+)?(?:expired|expiring|use\s+first|perishables)", "/use-first"),
            (r"(?:open|go\s+to|show|navigate\s+to)\s+(?:the\s+)?(?:dashboard|home|assistant)", "/assistant"),
            (r"(?:open|go\s+to|show|navigate\s+to)\s+(?:the\s+)?(?:shopping\s+list|shopping)", "/kitchen#shopping"),
            (r"(?:open|go\s+to|show|navigate\s+to)\s+(?:the\s+)?(?:food\s+rescue|rescue)", "/food-rescue"),
            (r"(?:open|go\s+to|show|navigate\s+to)\s+(?:the\s+)?(?:recipes|cookbook|family\s+recipes)", "/recipes"),
            (r"(?:open|go\s+to|show|navigate\s+to)\s+(?:the\s+)?(?:settings|preferences)", "/settings")
        ]
        for pat, page in nav_patterns:
            if re.search(pat, text_lower):
                entities["page"] = page
                return JarvisIntent.NAVIGATION, entities

        # 4. Dashboard Intelligence Query ("How is my kitchen?")
        if any(re.search(p, text_lower) for p in [
            r"how\s+is\s+my\s+kitchen",
            r"kitchen\s+(?:status|summary|overview|health|report)",
            r"how\s+(?:much|many)\s+items\s+do\s+i\s+have",
            r"overview\s+of\s+my\s+kitchen"
        ]):
            return JarvisIntent.DASHBOARD_QUERY, entities

        # 5. Timers
        timer_start_match = re.search(r"(?:start|set|create|begin)\s+(?:a\s+)?(\d+(?:\.\d+)?)\s*(?:min|minute|minutes|sec|second|seconds)?\s*timer(?:\s+for\s+(.+))?", text_lower)
        if timer_start_match:
            entities["minutes"] = float(timer_start_match.group(1))
            entities["label"] = (timer_start_match.group(2) or "Cooking Timer").strip().title()
            return JarvisIntent.TIMER_START, entities

        if any(re.search(p, text_lower) for p in [r"stop\s+(?:the\s+)?timer", r"cancel\s+(?:the\s+)?timer", r"clear\s+timer"]):
            return JarvisIntent.TIMER_STOP, entities

        if any(re.search(p, text_lower) for p in [r"how\s+much\s+time\s+is\s+left", r"timer\s+status", r"check\s+timer"]):
            return JarvisIntent.TIMER_QUERY, entities

        # 6. Shopping List
        shop_add_match = re.search(r"^add\s+(.+?)\s+to\s+(?:my\s+)?shopping(?:\s+list)?$", text_lower)
        if shop_add_match:
            parsed = self._parse_item_entities(shop_add_match.group(1))
            entities.update(parsed)
            return JarvisIntent.SHOPPING_ADD, entities

        shop_rem_match = re.search(r"^remove\s+(.+?)\s+from\s+(?:my\s+)?shopping(?:\s+list)?$", text_lower)
        if shop_rem_match:
            entities["name"] = shop_rem_match.group(1).strip().title()
            return JarvisIntent.SHOPPING_REMOVE, entities

        if any(re.search(p, text_lower) for p in [r"what(?:'s|\s+is)\s+on\s+my\s+shopping\s+list", r"show\s+(?:my\s+)?shopping\s+list", r"shopping\s+list"]):
            return JarvisIntent.SHOPPING_QUERY, entities

        # 7. Update Expiry directly (e.g. "Maya, milk expires on October 25th", "Change tomato expiry to Oct 20")
        exp_update_match = re.search(r"(?:change|update|set)?\s*([\w\s]+?)\s+(?:expiry|expires)(?:\s+(?:to|on))?\s+(.+)", text_lower)
        if exp_update_match and not any(w in text_lower for w in ["what", "when", "how"]):
            target_item = exp_update_match.group(1).strip()
            date_str = exp_update_match.group(2).strip()
            parsed_date = self._parse_natural_date(date_str)
            if parsed_date:
                entities["name"] = target_item.title()
                entities["expiry_date"] = parsed_date
                return JarvisIntent.UPDATE_EXPIRY, entities

        # 8. Update Quantity (e.g. "Change tomato quantity to 3 kg")
        qty_update_match = re.search(r"(?:change|update|set)\s+([\w\s]+?)\s+quantity\s+(?:to\s+)?(\d+(?:\.\d+)?)\s*(kg|g|l|ml|pcs|packets?|boxes?|cups?)?", text_lower)
        if qty_update_match:
            entities["name"] = qty_update_match.group(1).strip().title()
            entities["quantity"] = float(qty_update_match.group(2))
            entities["unit"] = (qty_update_match.group(3) or "pcs").lower()
            return JarvisIntent.UPDATE_INVENTORY, entities

        # 9. Add Inventory (e.g. "Maya, add 2 kg tomato, expiry October 20 2026", "Add 2 packets of milk")
        add_match = re.search(r"^add\s+(.+?)(?:\s+to\s+(?:my\s+)?(?:pantry|kitchen|inventory|stock))?$", text_lower)
        if add_match and not any(w in text_lower for w in ["recipe", "step", "timer", "salt", "sugar", "shopping"]):
            raw_str = add_match.group(1).strip()
            parsed = self._parse_item_entities(raw_str)
            entities.update(parsed)
            return JarvisIntent.ADD_INVENTORY, entities

        # 10. Delete / Remove Inventory (e.g. "Maya, remove milk", "Delete all expired items")
        if re.search(r"delete\s+(?:all\s+)?expired(?:\s+items)?", text_lower):
            entities["target"] = "expired"
            return JarvisIntent.DELETE_INVENTORY, entities

        del_match = re.search(r"^(?:remove|delete|discard|finish|used|mark\s+as\s+consumed)\s+([\w\s\d\.\-]+?)(?:\s+from\s+(?:my\s+)?(?:pantry|kitchen|inventory))?$", text_lower)
        if del_match and not any(w in text_lower for w in ["recipe", "step", "timer", "shopping"]):
            entities["name"] = del_match.group(1).strip().title()
            return JarvisIntent.DELETE_INVENTORY, entities

        # 11. Expiry Queries
        if any(re.search(p, text_lower) for p in [r"what\s+(?:is|are)\s+expiring", r"what\s+expires\s+this\s+week", r"what\s+expires\s+tomorrow", r"what\s+expires", r"show\s+expired", r"use\s+first"]):
            return JarvisIntent.QUERY_EXPIRY, entities

        # 12. Inventory Queries
        if any(re.search(p, text_lower) for p in [r"what\s+(?:do\s+i\s+have|is\s+in\s+my\s+inventory|is\s+in\s+my\s+pantry)", r"show\s+(?:my\s+)?inventory", r"list\s+(?:my\s+)?(?:inventory|pantry|items)"]):
            return JarvisIntent.QUERY_INVENTORY, entities

        # 13. Specific Recipe Instructions (e.g. "How do I make tomato rice?")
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

        # 14. General Recipe Discovery ("What can I cook?", "What can I cook with what I have?")
        if any(re.search(p, text_lower) for p in [
            r"what\s+can\s+i\s+(?:make|cook|prepare)\s+with\s+what\s+i\s+have",
            r"what\s+can\s+i\s+cook\s+with\s+what\s+i\s+have",
            r"what\s+can\s+i\s+cook",
            r"what\s+should\s+i\s+cook",
            r"suggest\s+a\s+recipe"
        ]):
            return JarvisIntent.RECIPE_SEARCH, entities

        # 15. Ingredient Discovery ("What can I cook with tomato and rice?")
        ing_disc = re.search(r"(?:what\s+can\s+i\s+(?:make|cook|prepare)\s+with|recipes?\s+(?:using|with))\s+([\w\s,]+)", text_lower)
        if ing_disc:
            parts = re.split(r",|\s+and\s+|\s+&\s+", ing_disc.group(1).strip())
            clean_ings = [p.strip().title() for p in parts if p.strip() and p.strip() not in ["what", "my", "the", "what i have"]]
            if clean_ings:
                entities["ingredients"] = clean_ings
                return JarvisIntent.INGREDIENT_RECIPE_DISCOVERY, entities

        # 16. In-Recipe / Cooking Guidance Questions
        if any(re.search(p, text_lower) for p in [r"how\s+much\s+", r"how\s+many\s+", r"how\s+long\s+", r"what\s+temperature", r"substitute\s+for"]):
            entities["active_dish"] = s_state.get("active_dish")
            return JarvisIntent.GENERAL_COOKING_QUESTION, entities

        # If user is in multi-turn slot filling, treat text as slot response
        if pending_slot:
            return JarvisIntent.ADD_INVENTORY, entities

        return JarvisIntent.UNKNOWN, entities

    # ----------------------------------------------------
    # 2. ENTITY & DATE PARSING HELPERS
    # ----------------------------------------------------
    def _parse_item_entities(self, text: str) -> Dict[str, Any]:
        """Parses item phrase into name, quantity, unit, and expiry date."""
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

        # Extract quantity and unit at start
        qty_match = re.search(r"^(\d+(?:\.\d+)?|two|three|four|five|six|half|one)\s*(kg|kilos?|g|grams?|l|liters?|litres?|ml|pcs|packets?|packets|boxes?|cups?|bunch|dozen)?(?:\s+(?:of\s+)?(.+))?$", clean, re.IGNORECASE)
        word_num_map = {"half": 0.5, "one": 1.0, "two": 2.0, "three": 3.0, "four": 4.0, "five": 5.0, "six": 6.0}

        if qty_match:
            raw_q = qty_match.group(1).lower()
            qty = word_num_map.get(raw_q, float(raw_q) if raw_q.replace('.', '', 1).isdigit() else 1.0)
            raw_u = qty_match.group(2)
            unit = self._normalize_unit(raw_u, clean)
            name = (qty_match.group(3) or "").strip()
        else:
            name = clean
            unit = self._normalize_unit(None, clean)

        name = re.sub(r"^(?:a\s+|an\s+|some\s+|the\s+)", "", name, flags=re.IGNORECASE).strip()
        return {
            "name": name.title() if name else "",
            "quantity": qty,
            "unit": unit,
            "expiry_date": expiry_date
        }

    def _normalize_unit(self, raw_unit: Optional[str], full_str: str) -> str:
        if not raw_unit:
            return "L" if "milk" in full_str.lower() else "pcs"
        u = raw_unit.lower()
        if "kg" in u or "kilo" in u: return "kg"
        if "g" in u or "gram" in u: return "g"
        if "l" in u or "liter" in u or "litre" in u: return "L"
        if "packet" in u: return "packets"
        if "box" in u: return "boxes"
        if "cup" in u: return "cups"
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
                        conn.execute("UPDATE inventory SET status = 'discarded', is_deleted = 1 WHERE session_id = ? AND status = 'expired'", (session_id,))
                        conn.commit()
                        conn.close()
                        tools_called.append("delete_expired_items")
                        response_text = "Cleaned up all expired items from your pantry."
                        ui_event = {"action": "refresh_inventory", "toast": "Expired Items Cleared 🗑️"}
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
                s_state["pending_slot"] = None
                s_state["pending_action"] = None
                response_text = "Cancelled. What else can I help with?"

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
                    expiry_date = entities.get("expiry_date")

                    # If all slots present, add immediately
                    if name and qty and expiry_date:
                        args = {"name": name, "quantity": qty, "unit": unit, "expiry_date": expiry_date}
                        act = jarvis_action_service.execute_tool("add_inventory_item", args, session_id)
                        tools_called.append("add_inventory_item")
                        response_text = f"Added {qty} {unit} {name} expiring on {expiry_date} to your kitchen."
                        ui_event = act.get("ui_event")
                    elif name and not qty:
                        # Missing quantity -> initiate multi-turn
                        s_state["pending_slot"] = {"name": name, "stage": "quantity"}
                        response_text = f"How much {name} would you like to add?"
                    elif name and qty and not expiry_date:
                        # Missing expiry -> ask expiry
                        s_state["pending_slot"] = {"name": name, "quantity": qty, "unit": unit, "stage": "expiry"}
                        response_text = f"What is the expiry date for {name}?"
                    else:
                        args = {"name": name, "quantity": qty or 1.0, "unit": unit}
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
                    act = jarvis_action_service.execute_tool("remove_inventory_item", {"name": name, "confirm": True}, session_id)
                    tools_called.append("remove_inventory_item")
                    response_text = f"Removed {name} from your pantry."
                    ui_event = act.get("ui_event")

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
            # G. SMART SHOPPING LIST
            # ─────────────────────────────────────────────────────────────
            elif intent == JarvisIntent.SHOPPING_ADD:
                name = entities.get("name", "Item")
                qty = entities.get("quantity", 1.0)
                unit = entities.get("unit", "pcs")
                add_shopping_item(session_id, name, qty, unit)
                tools_called.append("add_shopping_item")
                response_text = f"Added {qty} {unit} {name} to your shopping list."
                ui_event = {"action": "refresh_shopping", "toast": f"Added {name} to Shopping 🛒"}

            elif intent == JarvisIntent.SHOPPING_REMOVE:
                name = entities.get("name", "Item")
                remove_shopping_item(session_id, name)
                tools_called.append("remove_shopping_item")
                response_text = f"Removed {name} from your shopping list."
                ui_event = {"action": "refresh_shopping", "toast": f"Removed {name} 🛒"}

            elif intent == JarvisIntent.SHOPPING_QUERY:
                items = get_shopping_list(session_id)
                tools_called.append("get_shopping_list")
                if items:
                    names = ", ".join([f"{it['name']} ({it['quantity']} {it['unit']})" for it in items[:6]])
                    response_text = f"Your shopping list has {len(items)} items: {names}."
                else:
                    response_text = "Your shopping list is currently empty!"
                ui_event = {"action": "open_shopping_list"}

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
            # I. NAVIGATION & QUERIES
            # ─────────────────────────────────────────────────────────────
            elif intent == JarvisIntent.NAVIGATION:
                page = entities.get("page", "/assistant")
                act = jarvis_action_service.execute_tool("navigate_to", {"page": page}, session_id)
                tools_called.append("navigate_to")
                response_text = f"Opening {page.replace('/', '').title() or 'Dashboard'}."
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
                response_text = self._synthesize_pantry_recipe_discovery(session_id)
                tools_called.append("suggest_recipes")

            elif intent == JarvisIntent.GENERAL_COOKING_QUESTION:
                active_dish = s_state.get("active_dish", "your recipe")
                response_text = self._synthesize_cooking_guidance(raw_message, active_dish)

            else:
                response_text = f"Vanakkam! I'm {buddy_name}, your kitchen operating companion. Ask me to open inventory, add food, start cooking mode, or set a timer!"

        except Exception as err:
            try:
                print(f"[MAYA Error]: {err}")
            except Exception:
                pass
            response_text = "I encountered an issue processing that action. Your kitchen data is safe."

        save_voice_transcript(session_id, "assistant", response_text)

        return {
            "status": "success",
            "reply": response_text,
            "response": response_text,
            "intent": intent,
            "companion": buddy_name,
            "tools_called": tools_called,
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

    def _synthesize_pantry_recipe_discovery(self, session_id: str) -> str:
        inv = inventory_service.get_inventory(session_id)
        exp = inventory_service.get_expiring_items(session_id)
        if exp:
            names = ", ".join([it["name"] for it in exp[:3]])
            return f"🍲 Based on your expiring items (**{names}**), I recommend making a quick vegetable stir-fry or tomato rice!"
        return "🥘 You can make Homestyle Dal Rice, Tomato Rice, or Aloo Jeera Fry. What would you like to cook?"

    def _synthesize_cooking_guidance(self, query: str, active_dish: str) -> str:
        q_lower = query.lower()
        if "salt" in q_lower:
            return f"For **{active_dish}** (serves 2-3), use **1 teaspoon of salt**. Add gradually to taste!"
        if "tomato" in q_lower:
            return f"For **{active_dish}**, use **2 to 3 medium ripe tomatoes**."
        return f"For **{active_dish}**, cook on medium-low flame so aromatics and spices release full flavor without burning!"


# Global singleton
jarvis_agent_service = JarvisAgentService()
