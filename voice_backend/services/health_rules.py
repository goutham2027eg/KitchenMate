"""
Declarative Rule-based Verdict Engine for 'Who Can Eat This?' feature.
Evaluates food products deterministically across 18 demographic, health, and dietary groups.
"""

import re
from typing import List, Dict, Any, Optional

PERSON_GROUPS = [
    # (key, display_name, emoji, category)
    ("general_adults",   "General adults",       "✅", "safe_default"),
    ("athletes",         "Athletes / Gym goers", "✅", "activity"),
    ("kids",             "Kids (occasionally)",  "✅", "age"),
    ("vegetarians",      "Vegetarians",          "✅", "diet"),
    ("vegans",           "Vegans",               "✅", "diet"),
    ("jain",             "Jain diet",            "✅", "diet"),
    ("pregnant",         "Pregnant women",       "⚠️", "condition"),
    ("seniors",          "Senior citizens",      "⚠️", "age"),
    ("weight_watchers",  "Weight watchers",      "⚠️", "goal"),
    ("diabetics",        "Diabetics",            "🚫", "condition"),
    ("hypertension",     "Hypertension",         "🚫", "condition"),
    ("heart_patients",   "Heart patients",       "🚫", "condition"),
    ("kidney_patients",  "Kidney patients",      "🚫", "condition"),
    ("gluten_allergy",   "Gluten allergy",       "🚫", "allergy"),
    ("lactose",          "Lactose intolerance",  "🚫", "allergy"),
    ("nut_allergy",      "Nut allergy",          "🚫", "allergy"),
    ("soy_allergy",      "Soy allergy",          "🚫", "allergy"),
    ("egg_allergy",      "Egg allergy",          "🚫", "allergy"),
]

RULES = {
    "diabetics": {
        "avoid_if": [
            {"field": "nutrition.sugar", "op": ">", "value": 25, "reason": "Sugar {value}g/100g HIGH"},
            {"field": "ingredients", "contains_any": ["INS 621", "refined sugar", "liquid glucose", "maltodextrin"], "reason": "INS 621 + refined"},
        ],
        "limit_if": [
            {"field": "nutrition.sugar", "op": ">", "value": 15, "reason": "Sugar {value}g/100g moderate"},
        ],
    },
    "hypertension": {
        "avoid_if": [
            {"field": "nutrition.sodium", "op": ">", "value": 600, "reason": "{value}mg sodium HIGH"},
        ],
        "limit_if": [
            {"field": "nutrition.sodium", "op": ">", "value": 300, "reason": "Sodium {value}mg/100g"},
        ],
    },
    "kidney_patients": {
        "avoid_if": [
            {"field": "nutrition.sodium", "op": ">", "value": 400, "reason": "High sodium load ({value}mg)"},
        ],
        "limit_if": [
            {"field": "nutrition.sodium", "op": ">", "value": 200, "reason": "Moderate sodium ({value}mg)"},
        ],
    },
    "heart_patients": {
        "avoid_if": [
            {"field": "ingredients", "contains_any": ["palm oil", "trans fat", "BHA", "BHT", "hydrogenated"], "reason": "Palm oil + trans fat"},
        ],
        "limit_if": [
            {"field": "nutrition.fat", "op": ">", "value": 15, "reason": "Fat {value}g/100g"},
        ],
    },
    "pregnant": {
        "limit_if": [
            {"field": "nutrition.sodium", "op": ">", "value": 300, "reason": "High sodium ({value}mg)"},
            {"field": "ingredients", "contains_any": ["INS 621", "artificial flavor", "flavour enhancer"], "reason": "Contains {match}"},
        ],
    },
    "seniors": {
        "limit_if": [
            {"field": "ingredients", "contains_any": ["palm oil", "INS 621", "INS 211"], "reason": "Palm oil + MSG"},
        ],
    },
    "weight_watchers": {
        "limit_if": [
            {"field": "nutrition.fat", "op": ">", "value": 15, "reason": "{value}g fat/100g"},
            {"field": "nutrition.sugar", "op": ">", "value": 15, "reason": "Sugar {value}g/100g"},
        ],
    },
    "athletes": {
        "safe_if": [
            {"field": "nutrition.protein", "op": ">=", "value": 8, "reason": "{value}g protein/100g"},
        ],
    },
    "kids": {
        "safe_if": [
            {"field": "nutrition.sugar", "op": "<", "value": 15, "reason": "Low sugar"},
        ],
        "limit_if": [
            {"field": "nutrition.sugar", "op": ">=", "value": 15, "reason": "High sugar for kids"},
        ],
    },
    "vegetarians": {
        "avoid_if": [
            {"field": "ingredients", "contains_any": ["gelatin", "meat", "chicken", "beef", "pork", "fish", "anchovy"], "reason": "Contains {match}"},
        ],
        "safe_if": [
            {"field": "always", "reason": "No meat"},
        ],
    },
    "vegans": {
        "avoid_if": [
            {"field": "ingredients", "contains_any": ["milk", "whey", "casein", "honey", "egg", "gelatin", "ghee", "butter", "cream", "paneer"], "reason": "Contains animal derivative: {match}"},
        ],
        "safe_if": [
            {"field": "always", "reason": "100% plant-based"},
        ],
    },
    "jain": {
        "avoid_if": [
            {"field": "ingredients", "contains_any": ["onion", "garlic", "potato", "carrot", "beetroot", "radish", "gelatin", "meat", "chicken", "fish", "egg"], "reason": "Contains root vegetable: {match}"},
        ],
        "safe_if": [
            {"field": "always", "reason": "Jain friendly"},
        ],
    },
    "gluten_allergy": {
        "avoid_if": [
            {"field": "ingredients", "contains_any": ["wheat", "barley", "rye", "maida", "gluten", "semolina", "atta"], "reason": "Contains wheat gluten"},
        ],
        "safe_if": [
            {"field": "always", "reason": "Gluten-free"},
        ],
    },
    "lactose": {
        "avoid_if": [
            {"field": "ingredients", "contains_any": ["milk", "whey", "casein", "lactose", "curd", "paneer", "butter", "ghee", "cream", "cheese"], "reason": "Contains dairy: {match}"},
        ],
        "safe_if": [
            {"field": "always", "reason": "Dairy-free"},
        ],
    },
    "nut_allergy": {
        "avoid_if": [
            {"field": "ingredients", "contains_any": ["peanut", "almond", "cashew", "walnut", "pistachio", "hazelnut", "groundnut"], "reason": "Contains nuts: {match}"},
        ],
        "safe_if": [
            {"field": "always", "reason": "Nut-free"},
        ],
    },
    "soy_allergy": {
        "avoid_if": [
            {"field": "ingredients", "contains_any": ["soy", "soya", "soybean", "lecithin"], "reason": "Contains soy: {match}"},
        ],
        "safe_if": [
            {"field": "always", "reason": "Soy-free"},
        ],
    },
    "egg_allergy": {
        "avoid_if": [
            {"field": "ingredients", "contains_any": ["egg", "albumin", "ovalbumin"], "reason": "Contains egg"},
        ],
        "safe_if": [
            {"field": "always", "reason": "Egg-free"},
        ],
    },
    "general_adults": {
        "safe_if": [
            {"field": "always", "reason": "No major issues"},
        ],
    },
}

def _evaluate_rule_condition(condition: dict, nutrition: dict, ingredients_text: str, ingredients_list: List[str]) -> Optional[str]:
    field = condition.get("field", "")
    reason_template = condition.get("reason", "")

    if field == "always":
        return reason_template

    if field.startswith("nutrition."):
        nut_key = field.split(".", 1)[1]
        val = float(nutrition.get(nut_key) or 0.0)
        op = condition.get("op", ">")
        target_val = float(condition.get("value", 0.0))

        matched = False
        if op == ">" and val > target_val:
            matched = True
        elif op == ">=" and val >= target_val:
            matched = True
        elif op == "<" and val < target_val:
            matched = True
        elif op == "<=" and val <= target_val:
            matched = True
        elif op == "==" and val == target_val:
            matched = True

        if matched:
            val_str = f"{int(val)}" if val.is_integer() else f"{val:.1f}"
            return reason_template.replace("{value}", val_str)

    if field == "ingredients":
        targets = condition.get("contains_any", [])
        lower_blob = (ingredients_text + " " + " ".join(ingredients_list)).lower()
        for t in targets:
            t_lower = t.lower()
            if re.search(r'\b' + re.escape(t_lower) + r'\b', lower_blob) or t_lower in lower_blob:
                return reason_template.replace("{match}", t)

    return None

def evaluate_verdict(nutrition: dict, ingredients: List[str], classification: dict = None) -> Dict[str, List[Dict[str, Any]]]:
    """
    Evaluates nutrition and ingredient data across all demographic groups.
    Precedence per group: avoid_if > limit_if > safe_if.
    Each group appears in at most one bucket.
    """
    nutrition = nutrition or {}
    ingredients = ingredients or []
    ingredients_text = " ".join(ingredients)

    safe_for = []
    limit_for = []
    avoid_for = []

    for group_key, group_name, _, _ in PERSON_GROUPS:
        rule_def = RULES.get(group_key, {})

        # 1. Check avoid_if
        avoid_reason = None
        for cond in rule_def.get("avoid_if", []):
            res = _evaluate_rule_condition(cond, nutrition, ingredients_text, ingredients)
            if res:
                avoid_reason = res
                break

        if avoid_reason:
            avoid_for.append({
                "group_key": group_key,
                "group": group_name,
                "emoji": "🚫",
                "reason": avoid_reason
            })
            continue

        # 2. Check limit_if
        limit_reason = None
        for cond in rule_def.get("limit_if", []):
            res = _evaluate_rule_condition(cond, nutrition, ingredients_text, ingredients)
            if res:
                limit_reason = res
                break

        if limit_reason:
            limit_for.append({
                "group_key": group_key,
                "group": group_name,
                "emoji": "⚠️",
                "reason": limit_reason
            })
            continue

        # 3. Check safe_if
        safe_reason = None
        for cond in rule_def.get("safe_if", []):
            res = _evaluate_rule_condition(cond, nutrition, ingredients_text, ingredients)
            if res:
                safe_reason = res
                break

        if safe_reason:
            safe_for.append({
                "group_key": group_key,
                "group": group_name,
                "emoji": "✅",
                "reason": safe_reason
            })

    return {
        "safe_for": safe_for,
        "limit_for": limit_for,
        "avoid_for": avoid_for
    }

def check_user_match(verdict: dict, user_profile: dict) -> dict:
    """
    Maps user profile (allergies, conditions, diet) to group keys and flags if user falls into AVOID or LIMIT bucket.
    """
    user_profile = user_profile or {}
    allergies = [str(a).strip().lower() for a in user_profile.get("allergies") or []]
    conditions = [str(c).strip().lower() for c in user_profile.get("conditions") or []]
    diet = str(user_profile.get("diet") or "non-veg").strip().lower()

    user_group_keys = set()

    # Allergy mapping
    for a in allergies:
        if any(x in a for x in ["milk", "dairy", "lactose"]):
            user_group_keys.add("lactose")
        if any(x in a for x in ["gluten", "wheat", "maida", "atta"]):
            user_group_keys.add("gluten_allergy")
        if any(x in a for x in ["nut", "peanut", "almond", "cashew", "walnut"]):
            user_group_keys.add("nut_allergy")
        if any(x in a for x in ["soy", "soya"]):
            user_group_keys.add("soy_allergy")
        if any(x in a for x in ["egg", "eggs"]):
            user_group_keys.add("egg_allergy")

    # Condition mapping
    for c in conditions:
        if any(x in c for x in ["diabetes", "diabetic", "prediabetes"]):
            user_group_keys.add("diabetics")
        if any(x in c for x in ["hypertension", "high blood pressure", "bp"]):
            user_group_keys.add("hypertension")
        if any(x in c for x in ["heart", "cardiac", "cholesterol"]):
            user_group_keys.add("heart_patients")
        if any(x in c for x in ["kidney"]):
            user_group_keys.add("kidney_patients")
        if any(x in c for x in ["pregnant", "lactating"]):
            user_group_keys.add("pregnant")

    # Diet mapping
    if diet in ["veg", "vegetarian"]:
        user_group_keys.add("vegetarians")
    elif diet == "vegan":
        user_group_keys.add("vegans")
    elif diet == "jain":
        user_group_keys.add("jain")

    avoid_keys = {item["group_key"] for item in verdict.get("avoid_for", [])}
    limit_keys = {item["group_key"] for item in verdict.get("limit_for", [])}

    matched_avoid = user_group_keys.intersection(avoid_keys)
    matched_limit = user_group_keys.intersection(limit_keys)

    user_in_avoid = len(matched_avoid) > 0
    user_in_limit = (not user_in_avoid) and (len(matched_limit) > 0)

    banner = None
    if user_in_avoid:
        banner = "🔴 YOU ARE IN 'AVOID' CATEGORY — Not recommended"
    elif user_in_limit:
        banner = "🟡 YOU ARE IN 'LIMIT' CATEGORY — Consume in moderation"

    matched_groups = list(matched_avoid if user_in_avoid else matched_limit)

    return {
        "user_in_avoid": user_in_avoid,
        "user_in_limit": user_in_limit,
        "matched_groups": matched_groups,
        "banner": banner
    }
