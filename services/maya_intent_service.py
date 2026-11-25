"""
Maya AI 3.0 — Multilingual Intent Classification & Parameter Extraction Service
Supports English, Tamil (Tamil script), and Tanglish (Tamil in Latin script).
Deterministic, zero-latency, offline-capable intent parser with conversational pronoun resolution.
"""

import re
from typing import Dict, Any, List, Optional
from services.maya_context_service import maya_context_service


class MayaIntentService:
    """Classifies user intent and extracts kitchen domain entities across English and Tamil."""

    # Numbers mapping (English & Tamil)
    NUM_WORDS = {
        "one": 1.0, "two": 2.0, "three": 3.0, "four": 4.0, "five": 5.0,
        "half": 0.5, "quarter": 0.25,
        "ஒன்று": 1.0, "இரண்டு": 2.0, "ரெண்டு": 2.0, "மூன்று": 3.0, "நான்கு": 4.0, "ஐந்து": 5.0,
        "அரை": 0.5, "கால்": 0.25,
        "onnu": 1.0, "rendu": 2.0, "moonu": 3.0, "naalu": 4.0, "anju": 5.0,
        "arai": 0.5, "kaal": 0.25
    }

    # Units normalization
    UNITS_PATTERN = r"(?:kg|kilogram|kilograms|g|gram|grams|l|liter|liters|litre|litres|ml|milliliter|packets|packet|pack|packs|bottle|bottles|pcs|pieces|cup|cups|கிலோ|கிராம்|லிட்டர்|மில்லி|பாக்கெட்|டப்பா|kilo|gram|packet)"

    def __init__(self):
        pass

    def detect_language(self, text: str) -> str:
        """Determines if the utterance contains Tamil unicode characters."""
        if any('\u0B80' <= char <= '\u0BFF' for char in text):
            return "ta"
        return "en"

    def parse_intent(self, session_id: str, text: str, requested_lang: Optional[str] = None) -> Dict[str, Any]:
        """Parses speech text into a structured intent with parameters."""
        raw_text = (text or "").strip()
        clean = raw_text.lower()
        lang = requested_lang or self.detect_language(raw_text)

        # Check for wake word prefix and strip it
        clean = re.sub(r"^(?:hey\s+maya|maya|ஹே\s*மாயா|மாயா)\s*[,:\-]?\s*", "", clean).strip()

        # Check pronoun references ("them", "those", "அவற்றை")
        context_entities = maya_context_service.get_last_entities(session_id)
        has_pronoun_reference = bool(re.search(r"\b(?:them|those|these|it|அவற்றை|அதை|idha|adhellam)\b", clean))

        # 1. CONFIRMATION (YES / NO)
        if re.search(r"(?:^|\s)(?:yes|yep|sure|confirm|proceed|ok|okay|do it|ஆம்|சரி|ஆமாம்|kandippa|sari|aam)(?:$|\s|[.,!?])", clean):
            return {"intent": "CONFIRMATION_YES", "language": lang, "raw": raw_text}

        if re.search(r"(?:^|\s)(?:no|nope|cancel|stop|nevermind|don't|dont|இல்லை|வேண்டாம்|vendaam|illai|venam)(?:$|\s|[.,!?])", clean):
            return {"intent": "CONFIRMATION_NO", "language": lang, "raw": raw_text}

        # 2. GREETING & HELP
        if re.search(r"(?:^|\s)(?:hi|hello|hey|vanakkam|வணக்கம்|காலை வணக்கம்)(?:$|\s|[.,!?])", clean):
            return {"intent": "GREETING", "language": lang, "raw": raw_text}

        if any(w in clean for w in ["help", "what can you do", "commands", "options", "உதவி", "என்ன செய்ய முடியும்", "enna panna mudiyum"]):
            return {"intent": "HELP", "language": lang, "raw": raw_text}

        # 3. RESET DATA (High sensitivity)
        if any(w in clean for w in ["reset data", "reset all data", "wipe everything", "delete all data", "எல்லாவற்றையும் அழி", "data reset"]):
            return {"intent": "RESET_DATA", "language": lang, "raw": raw_text}

        # 4. PRICE INTELLIGENCE: SPENDING & LAST PURCHASE (Check before general "how much" queries)
        if any(w in clean for w in ["how much did i spend", "spending this month", "monthly spend", "grocery spending", "மாத செலவு", "evlo spend pannen", "total spent"]):
            return {"intent": "PRICE_SPENDING", "language": lang, "raw": raw_text}

        if any(w in clean for w in ["last purchase price", "recent grocery purchases", "recent purchases", "last price of", "கடைசி வாங்கிய விலை", "last price enna"]):
            item_match = re.search(r"\b(?:of|for)\s+([a-zA-Z\s]+)", clean)
            target_name = item_match.group(1).strip() if item_match else None
            return {
                "intent": "PRICE_LAST_PURCHASE",
                "name": target_name,
                "language": lang,
                "raw": raw_text
            }

        # 5. KITCHEN INSIGHTS: SUMMARY & WASTE
        if any(w in clean for w in ["kitchen summary", "how much food did i waste", "food waste", "how much have i saved", "insights summary", "சமையலறை சுருக்கம்", "waste evlo"]):
            return {"intent": "INSIGHTS_SUMMARY", "language": lang, "raw": raw_text}

        # 6. SMART CART: TOTAL / BUDGET
        if any(w in clean for w in ["cart total", "estimated cart total", "cart budget", "how much is my cart", "கார்ட் மொத்தம்", "cart evlo aagum"]):
            return {"intent": "CART_TOTAL", "language": lang, "raw": raw_text}

        # 7. SMART CART: CLEAR CART (Requires confirmation)
        if any(w in clean for w in ["clear cart", "empty cart", "clear shopping list", "empty shopping list", "கார்ட்டை அழி", "cart clear pannu"]):
            return {"intent": "CART_CLEAR", "language": lang, "raw": raw_text}

        # 8. SMART CART: LIST
        if any(w in clean for w in ["show my shopping list", "show shopping list", "what is in my cart", "show cart", "what should i buy", "கார்ட் காட்டு", "shopping list kaatu"]):
            return {"intent": "CART_LIST", "language": lang, "raw": raw_text}

        # 8b. SMART CART: ADD INGREDIENTS FROM RECIPE
        if any(w in clean for w in ["add the ingredients", "add ingredients to my cart", "add missing ingredients", "கார்ட்டில் பொருட்களை சேர்", "ingredients add pannu"]):
            return {"intent": "CART_ADD_RECIPE_INGREDIENTS", "language": lang, "raw": raw_text}

        # 9. SMART CART: ADD TO CART
        cart_add_match = re.search(r"\b(?:add|buy)\s+(.+?)\s+(?:to\s+(?:my\s+)?(?:cart|shopping\s*list))\b", clean)
        if not cart_add_match and re.search(r"\b(?:to\s+(?:cart|shopping\s*list))\b", clean):
            cart_add_match = re.search(r"\badd\s+(.+?)\s+to\s+cart\b", clean)
        if not cart_add_match:
            cart_add_match = re.search(r"(.+?)\s+(?:cart\s*la\s*podu|கார்ட்டில்\s*சேர்|வாங்கணும்)\b", clean)

        if cart_add_match:
            item_expr = cart_add_match.group(1).strip()
            if has_pronoun_reference and context_entities:
                return {
                    "intent": "CART_ADD_MULTIPLE",
                    "names": context_entities,
                    "language": lang,
                    "raw": raw_text
                }
            qty, unit, name = self._extract_quantity_unit_name(item_expr)
            return {
                "intent": "CART_ADD",
                "name": name,
                "quantity": qty or 1.0,
                "unit": unit or "pcs",
                "language": lang,
                "raw": raw_text
            }

        # 10. USE FIRST (EXPIRING & EXPIRED)
        if any(w in clean for w in ["what has expired", "show expired", "expired items", "expired products", "காலாவதியானவை", "காலாவதியான பொருட்கள்", "expired aana"]):
            return {"intent": "USE_FIRST_EXPIRED", "language": lang, "raw": raw_text}

        if any(w in clean for w in ["what expires", "expiring", "expire today", "expire tomorrow", "what should i use first", "use first", "எது காலாவதியாகிறது", "முதலில் பயன்படுத்த", "seekiram expire aagum"]):
            return {"intent": "USE_FIRST_EXPIRING", "language": lang, "raw": raw_text}

        # 11. FOOD RESCUE / RECIPES
        if any(w in clean for w in ["what can i cook", "suggest recipes", "find recipes", "recipe ideas", "cook today", "dinner ideas", "என்ன சமைக்கலாம்", "சமையல் குறிப்பு", "enna samaikalam", "recipe sollu"]):
            entities = context_entities if has_pronoun_reference else []
            return {"intent": "FOOD_RESCUE_RECIPES", "entities": entities, "language": lang, "raw": raw_text}

        # 12. INVENTORY: LOW STOCK
        if any(w in clean for w in ["running low", "low stock", "what is low", "running out", "தீர்ந்து போகிறது", "mudiyira mari"]):
            return {"intent": "INVENTORY_LOW_STOCK", "language": lang, "raw": raw_text}

        # 13. INVENTORY: GENERAL LIST
        if any(w in clean for w in ["what products do i have", "what is in my kitchen", "list my pantry", "show pantry", "show inventory", "what ingredients do i have", "பொருட்கள் என்ன இருக்கு", "சமையலறையில் என்ன இருக்கு", "kitchen la enna irukku"]):
            return {"intent": "INVENTORY_LIST", "language": lang, "raw": raw_text}

        # 14. INVENTORY: ADD PRODUCT
        add_match = re.search(r"\b(?:add|put)\s+(.+?)\s+(?:to\s+(?:my\s+)?(?:kitchen|pantry|fridge))\b", clean)
        if not add_match:
            add_match = re.search(r"(.+?)\s+(?:add\s*pannu|ser|சேர்|சேர்க்கவும்)\b", clean)
            if not add_match:
                if re.match(r"^add\s+", clean) and not re.search(r"\b(?:to\s+cart|to\s+shopping\s+list)\b", clean):
                    add_match = re.search(r"^add\s+(.+)$", clean)

        if add_match:
            item_expr = add_match.group(1).strip()
            qty, unit, name = self._extract_quantity_unit_name(item_expr)
            return {
                "intent": "INVENTORY_ADD",
                "name": name,
                "quantity": qty,
                "unit": unit,
                "language": lang,
                "raw": raw_text
            }

        # 15. INVENTORY: DELETE PRODUCT (Requires confirmation)
        del_match = re.search(r"\b(?:delete|remove)\s+(.+?)\s+(?:from\s+(?:kitchen|pantry))\b", clean)
        if not del_match:
            del_match = re.search(r"^delete\s+(.+)$", clean)
            if not del_match:
                del_match = re.search(r"(.+?)\s+(?:delete\s*pannu|remove\s*pannu|நீக்கு|அழி)\b", clean)

        if del_match:
            target_name = del_match.group(1).strip()
            return {
                "intent": "INVENTORY_DELETE",
                "name": target_name,
                "language": lang,
                "raw": raw_text
            }

        # 16. INVENTORY: SPECIFIC ITEM QUANTITY QUERY
        # "How much rice is available?" / "Milk evlo irukku?" / "Check milk quantity"
        qty_match = re.search(r"\b(?:how much|check|quantity of|available)\s+([a-zA-Z\u0B80-\u0BFF\s]+?)(?:\s+(?:is available|do i have|left|in kitchen))?\b", clean)
        if not qty_match:
            qty_match = re.search(r"([a-zA-Z\u0B80-\u0BFF\s]+?)\s+(?:evlo irukku|evvalavu irukku|எவ்வளவு இருக்கு|இருக்கா)\b", clean)

        if qty_match and not any(w in clean for w in ["spend", "spent", "waste", "saved", "cart", "cook"]):
            item_candidate = qty_match.group(1).strip()
            item_candidate = re.sub(r"\b(?:the|is|my|food|product|item)\b", "", item_candidate).strip()
            if item_candidate and not any(kw in item_candidate for kw in ["cook", "spend", "waste", "cart", "product", "did"]):
                return {
                    "intent": "INVENTORY_ITEM_QUERY",
                    "name": item_candidate,
                    "language": lang,
                    "raw": raw_text
                }

        # 18. NATURAL LANGUAGE CONVERSATIONAL FALLBACK
        return {
            "intent": "CONVERSATIONAL",
            "language": lang,
            "raw": raw_text
        }

    def _extract_quantity_unit_name(self, text: str):
        """Extracts (quantity, unit, clean_name) from user string."""
        qty = None
        unit = "pcs"
        clean = text.strip()

        # Try to find numeric token at start
        tokens = clean.split()
        if tokens:
            first_tok = tokens[0]
            if first_tok in self.NUM_WORDS:
                qty = self.NUM_WORDS[first_tok]
                clean = " ".join(tokens[1:])
            else:
                try:
                    qty = float(first_tok)
                    clean = " ".join(tokens[1:])
                except ValueError:
                    pass

        # Try to find unit token
        unit_match = re.search(r"\b(" + self.UNITS_PATTERN + r")\b", clean, re.IGNORECASE)
        if unit_match:
            raw_unit = unit_match.group(1).lower()
            if raw_unit in ["kg", "kilogram", "kilograms", "கிலோ", "kilo"]:
                unit = "kg"
            elif raw_unit in ["g", "gram", "grams", "கிராம்"]:
                unit = "g"
            elif raw_unit in ["l", "liter", "liters", "litre", "litres", "லிட்டர்"]:
                unit = "L"
            elif raw_unit in ["ml", "milliliter", "மில்லி"]:
                unit = "ml"
            elif raw_unit in ["packet", "packets", "pack", "packs", "பாக்கெட்"]:
                unit = "pack"
            elif raw_unit in ["bottle", "bottles", "டப்பா"]:
                unit = "bottle"
            clean = re.sub(r"\b" + re.escape(unit_match.group(1)) + r"\b", "", clean, count=1).strip()

        # Clean filler words
        clean = re.sub(r"\b(?:of|a|an|the|to|my)\b", "", clean, flags=re.IGNORECASE).strip()
        clean = re.sub(r"\s+", " ", clean)

        return qty, unit, clean


# Singleton instance
maya_intent_service = MayaIntentService()
