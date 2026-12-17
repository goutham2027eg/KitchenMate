import json
import re
from typing import Dict, Any, List, Optional
from database import get_db_connection

# Standard allergen dictionary mapping aliases to canonical allergens
ALLERGEN_MAP = {
    "peanut": ["peanut", "peanuts", "groundnut", "groundnuts", "arachis", "monkey nut"],
    "milk": ["milk", "dairy", "butter", "cheese", "paneer", "ghee", "curd", "yogurt", "cream", "whey", "casein", "lactose", "milk solids", "milk fat", "skimmed milk"],
    "egg": ["egg", "eggs", "albumin", "ovalbumin", "egg powder", "egg yolk", "egg white"],
    "soy": ["soy", "soya", "soybean", "soybeans", "soy lecithin", "soya flour", "hydrolysed vegetable protein"],
    "gluten": ["gluten", "wheat", "maida", "atta", "barley", "rye", "malt", "malted", "semolina", "rava", "spelt", "triticale", "wheat flour", "wheat gluten"],
    "tree nuts": ["tree nut", "tree nuts", "almond", "almonds", "cashew", "cashews", "walnut", "walnuts", "pistachio", "pistachios", "hazelnut", "hazelnuts", "pecan", "macadamia"],
    "fish": ["fish", "salmon", "tuna", "cod", "anchovy", "gelatin"],
    "shellfish": ["shellfish", "crustacean", "crustaceans", "shrimp", "prawn", "prawns", "crab", "lobster", "mussel", "oyster"],
    "mustard": ["mustard", "mustard oil", "mustard seeds", "sarson", "rai"],
    "sesame": ["sesame", "sesame oil", "sesame seeds", "til", "tahini"],
    "sulphites": ["sulphite", "sulfite", "sulphites", "sulfites", "sulfur dioxide", "e220", "e221", "e222", "e223", "e224", "e228", "ins 220", "ins 223"]
}

NON_VEG_KEYWORDS = [
    "chicken", "mutton", "beef", "pork", "meat", "fish", "prawn", "crab",
    "gelatin", "animal fat", "rennet", "tallow", "bone char", "lard", "shellac"
]

NON_VEGAN_KEYWORDS = NON_VEG_KEYWORDS + [
    "milk", "dairy", "butter", "cheese", "paneer", "ghee", "curd", "yogurt",
    "cream", "whey", "casein", "lactose", "milk solids", "egg", "eggs", "honey",
    "beeswax"
]

class IngredientService:
    """
    Personalized food safety, additive risk classification & nutrition score engine.
    """

    def compute_deterministic_nutrition_score(self, nutriments: dict, nutriscore_grade: str = None, 
                                             nova_group: int = None, additive_count: int = 0) -> tuple[Optional[float], str, List[str]]:
        """
        Phase 11: Deterministic Product Nutrition Score (0.0 to 10.0 scale).
        Does NOT pretend to be scientific if critical nutrition data is missing.
        """
        if not nutriments:
            return None, "unavailable", ["Nutrition facts missing from product database."]

        sugar = nutriments.get("sugar_100g", 0.0)
        fat = nutriments.get("fat_100g", 0.0)
        sat_fat = nutriments.get("saturated_fat_100g", 0.0)
        sodium = nutriments.get("sodium_100g", 0.0)
        protein = nutriments.get("protein_100g", 0.0)
        fiber = nutriments.get("fiber_100g", 0.0)

        # Check if all fields are zeros (data unavailable)
        if sugar == 0.0 and fat == 0.0 and protein == 0.0 and sodium == 0.0:
            return None, "unavailable", ["Nutrition facts missing from product database."]

        # Base score 10.0
        score = 10.0
        factors = []

        # Sugar penalties
        if sugar > 22.5:
            score -= 3.0
            factors.append(f"High sugar content ({sugar:.1f}g/100g, -3.0)")
        elif sugar > 10.0:
            score -= 1.5
            factors.append(f"Moderate sugar ({sugar:.1f}g/100g, -1.5)")
        elif sugar <= 4.0:
            score += 0.5
            factors.append("Low sugar (+0.5)")

        # Saturated Fat penalties
        if sat_fat > 5.0 or fat > 20.0:
            score -= 2.0
            factors.append(f"High fat / sat fat ({fat:.1f}g/100g, -2.0)")
        elif sat_fat > 2.0 or fat > 10.0:
            score -= 1.0
            factors.append("Moderate fat (-1.0)")

        # Sodium / Salt penalties
        if sodium > 0.6:  # > 1.5g salt
            score -= 2.0
            factors.append(f"High sodium ({sodium:.2f}g/100g, -2.0)")
        elif sodium > 0.3:
            score -= 1.0
            factors.append("Moderate sodium (-1.0)")

        # Protein bonus
        if protein >= 10.0:
            score += 1.5
            factors.append(f"High protein source ({protein:.1f}g/100g, +1.5)")
        elif protein >= 5.0:
            score += 0.5
            factors.append(f"Good protein content ({protein:.1f}g/100g, +0.5)")

        # Fiber bonus
        if fiber >= 3.0:
            score += 1.0
            factors.append(f"Good dietary fiber ({fiber:.1f}g/100g, +1.0)")

        # Additives penalty
        if additive_count >= 5:
            score -= 2.0
            factors.append(f"{additive_count} food additives detected (-2.0)")
        elif additive_count >= 2:
            score -= 1.0
            factors.append(f"{additive_count} food additives detected (-1.0)")

        # Clamp between 1.0 and 10.0
        final_score = round(max(1.0, min(10.0, score)), 1)
        rating_label = "Good" if final_score >= 7.5 else ("Moderate" if final_score >= 5.0 else "Low")
        return final_score, rating_label, factors

    def analyze_personal_safety(self, ingredients_text: Optional[str], allergens_tags: List[str] = None, 
                                traces_tags: List[str] = None, allergens_text: str = "", 
                                traces_text: str = "", user_allergies: List[str] = None, 
                                user_diet: str = "all") -> Dict[str, Any]:
        """
        Phase 8, 9, 10: Evaluates Personal Safety (Allergens & Traces) and Diet Compatibility separately.
        Distinguishes: CONTAINS, MAY CONTAIN / TRACES, NOT DETECTED, UNKNOWN.
        """
        user_allergies = user_allergies or []
        allergens_tags = allergens_tags or []
        traces_tags = traces_tags or []

        has_data = bool(ingredients_text or allergens_tags or traces_tags or allergens_text)
        
        contains_allergens = []
        may_contain_allergens = []
        allergen_details = []

        ing_raw = (ingredients_text or "").lower()
        ing_lower = ing_raw
        allergens_blob = (allergens_text + " " + " ".join(allergens_tags)).lower()
        traces_blob = (traces_text + " " + " ".join(traces_tags)).lower()

        # Extract trace warnings from ingredients text to prevent false positives in CONTAINS
        trace_pattern = r'(?:may contain|traces of|processed in a facility that (?:also )?handles|allergen (?:info|advice):?\s*may contain)\s*[^.;\n]*'
        trace_matches = re.findall(trace_pattern, ing_raw)
        traces_combined = " ".join([traces_blob] + trace_matches)
        
        # Main ingredients without the trace warnings
        clean_ing_text = re.sub(trace_pattern, '', ing_raw)

        # Normalize non-dairy butters and non-dairy milks to avoid false positive dairy triggers
        dairy_exclusions = [
            (r'\b(?:cocoa|peanut|shea|apple|almond|cashew)\s+butter\b', 'plant_fat'),
            (r'\b(?:coconut|soy|soya|almond|oat|rice|cashew|hemp|flax)\s+milk\b', 'plant_drink')
        ]
        norm_clean_ing = clean_ing_text
        norm_traces = traces_combined
        for pat, repl in dairy_exclusions:
            norm_clean_ing = re.sub(pat, repl, norm_clean_ing)
            norm_traces = re.sub(pat, repl, norm_traces)

        for user_allergen in user_allergies:
            canonical = user_allergen.strip().lower()
            keywords = ALLERGEN_MAP.get(canonical, [canonical])

            # 1. Check CONTAINS in allergens tag or clean ingredients text
            found_contains = False
            for kw in keywords:
                if kw in allergens_blob:
                    found_contains = True
                    break
                # If checking milk allergen, use normalized text without cocoa butter
                check_text = norm_clean_ing if canonical == "milk" else clean_ing_text
                if re.search(r'\b' + re.escape(kw) + r'\b', check_text):
                    found_contains = True
                    break

            if found_contains:
                contains_allergens.append(user_allergen)
                allergen_details.append({
                    "allergen": user_allergen,
                    "level": "CONTAINS",
                    "severity": "danger",
                    "message": f"🔴 Contains {user_allergen} (Definitive allergen match)"
                })
                continue

            # 2. Check MAY CONTAIN / TRACES
            found_traces = False
            for kw in keywords:
                if kw in traces_blob:
                    found_traces = True
                    break
                check_trace_text = norm_traces if canonical == "milk" else traces_combined
                if re.search(r'\b' + re.escape(kw) + r'\b', check_trace_text):
                    found_traces = True
                    break

            if found_traces:
                may_contain_allergens.append(user_allergen)
                allergen_details.append({
                    "allergen": user_allergen,
                    "level": "MAY_CONTAIN",
                    "severity": "warning",
                    "message": f"🟡 May contain traces of {user_allergen} (Cross-contamination warning)"
                })

        # Determine overall Personal Safety Status
        if not has_data:
            safety_status = "INCOMPLETE"
            safety_message = "⚪ Allergen information incomplete — please check the physical package label."
            safety_badge = "UNVERIFIED"
        elif contains_allergens:
            safety_status = "DANGER"
            safety_message = f"🚨 WARNING: Contains {', '.join(contains_allergens)} (Matches your registered allergy)!"
            safety_badge = "UNSAFE"
        elif may_contain_allergens:
            safety_status = "WARNING"
            safety_message = f"⚠️ Caution: May contain traces of {', '.join(may_contain_allergens)}."
            safety_badge = "CAUTION"
        else:
            safety_status = "NOT_DETECTED"
            safety_message = "🟢 No registered allergens detected in available product data."
            safety_badge = "SAFE"

        # Diet Compatibility Check (Phase 8)
        diet_compatibility = []
        is_diet_compatible = True
        diet_reasons = []

        if user_diet in ["veg", "vegetarian"]:
            # Check non-veg keywords
            non_veg_matches = [kw for kw in NON_VEG_KEYWORDS if re.search(r'\b' + re.escape(kw) + r'\b', ing_lower)]
            if non_veg_matches:
                is_diet_compatible = False
                diet_reasons.append(f"Not Vegetarian: contains {', '.join(non_veg_matches)}")
            else:
                diet_reasons.append("🟢 Compatible with Vegetarian diet")

        elif user_diet in ["vegan"]:
            non_vegan_matches = [kw for kw in NON_VEGAN_KEYWORDS if re.search(r'\b' + re.escape(kw) + r'\b', ing_lower)]
            if non_vegan_matches:
                is_diet_compatible = False
                diet_reasons.append(f"Not Vegan: contains {', '.join(non_vegan_matches)}")
            else:
                diet_reasons.append("🟢 Compatible with Vegan diet")

        elif user_diet in ["gluten_free"]:
            gluten_kws = ALLERGEN_MAP["gluten"]
            if any(re.search(r'\b' + re.escape(kw) + r'\b', ing_lower) for kw in gluten_kws):
                is_diet_compatible = False
                diet_reasons.append("Not Gluten-Free: contains gluten grain sources")
            else:
                diet_reasons.append("🟢 Compatible with Gluten-Free preference")

        elif user_diet in ["lactose_free"]:
            milk_kws = ALLERGEN_MAP["milk"]
            if any(re.search(r'\b' + re.escape(kw) + r'\b', ing_lower) for kw in milk_kws):
                is_diet_compatible = False
                diet_reasons.append("Not Lactose-Free: contains dairy/milk solids")
            else:
                diet_reasons.append("🟢 Compatible with Lactose-Free preference")

        return {
            "safety_status": safety_status,
            "safety_badge": safety_badge,
            "safety_message": safety_message,
            "contains": contains_allergens,
            "may_contain": may_contain_allergens,
            "details": allergen_details,
            "has_data": has_data,
            "diet_compatibility": {
                "compatible": is_diet_compatible,
                "reasons": diet_reasons
            }
        }

    def parse_additives_and_ingredients(self, ingredients_text: Optional[str]) -> tuple[List[Dict[str, Any]], int, int]:
        """
        Extracts and classifies ingredients and additives without hallucinating.
        """
        if not ingredients_text:
            return [], 0, 0

        classified = []
        raw_parts = re.split(r'[,;]\s*', ingredients_text)
        natural_count = 0
        additive_count = 0

        for part in raw_parts:
            p_clean = part.strip().rstrip('.')
            if not p_clean: continue

            # Additive check (INS / E-numbers or known food tech words)
            if re.search(r'\b(?:INS|E)\s*[-]?\s*\d{3,4}[a-z]?(?:\([a-z0-9]+\))?\b|flavour|colour|preservative|enhancer|conditioner|emulsifier|stabilizer|antioxidant', p_clean, re.IGNORECASE):
                additive_count += 1
                if any(x in p_clean for x in ["322", "500", "503", "330", "300", "citric", "calcium", "curcumin"]):
                    risk = "safe_additive"
                    reason = "Regulated safe food stabilizer, leavening agent, or natural antioxidant"
                elif any(x in p_clean for x in ["635", "627", "631", "211", "223", "benzoate", "metabisulphite"]):
                    risk = "caution"
                    reason = "Flavor enhancer or chemical preservative (consume in moderation)"
                else:
                    risk = "avoid"
                    reason = "Synthetic food additive or artificial colorant"

                classified.append({
                    "ingredient": p_clean,
                    "type": "additive",
                    "risk": risk,
                    "reason": reason
                })
            elif any(s in p_clean.lower() for s in ["sugar", "syrup", "dextrose", "sucrose", "glucose", "invert sugar"]):
                classified.append({
                    "ingredient": p_clean,
                    "type": "sweetener",
                    "risk": "caution",
                    "reason": "Refined sweetening carbohydrate"
                })
            else:
                natural_count += 1
                classified.append({
                    "ingredient": p_clean,
                    "type": "natural",
                    "risk": "safe",
                    "reason": "Whole natural dietary ingredient"
                })

        return classified, natural_count, additive_count

    def analyze_product_full(self, product_data: Dict[str, Any], user_allergies: List[str] = None, 
                             user_diet: str = "all") -> Dict[str, Any]:
        """
        Phase 12: Generates complete structured product analysis report organized into:
        1. PRODUCT
        2. PERSONAL SAFETY
        3. NUTRITION
        4. INGREDIENTS & ADDITIVES
        5. EXPIRY (if provided)
        6. ALTERNATIVES
        """
        ing_text = product_data.get("ingredients_text")
        nutriments = product_data.get("nutriments") or {}

        # 1. Parse Additives & Ingredients
        classified_ingredients, natural_count, additive_count = self.parse_additives_and_ingredients(ing_text)

        # 2. Personal Safety & Allergen Analysis (Phase 8, 9, 10)
        safety_analysis = self.analyze_personal_safety(
            ingredients_text=ing_text,
            allergens_tags=product_data.get("allergens_tags"),
            traces_tags=product_data.get("traces_tags"),
            allergens_text=product_data.get("allergens_text", ""),
            traces_text=product_data.get("traces_text", ""),
            user_allergies=user_allergies,
            user_diet=user_diet
        )

        # 3. Deterministic Nutrition Score (Phase 10 & 11)
        score, score_label, score_factors = self.compute_deterministic_nutrition_score(
            nutriments=nutriments,
            nutriscore_grade=product_data.get("nutriscore_grade"),
            nova_group=product_data.get("nova_group"),
            additive_count=additive_count
        )

        # 4. Grounded Alternatives (Only when category is known and data is reliable)
        alternatives = []
        category = product_data.get("category", "General")
        if category in ["Snacks", "Biscuits", "Chips"]:
            alternatives.append({
                "name": "Roasted Fox Nuts (Makhana) & Roasted Chana",
                "why": "Alternative selected: 0 artificial additives, zero refined sugar, and high natural plant protein."
            })
        elif category in ["Beverages", "Health Drinks"]:
            alternatives.append({
                "name": "Traditional Ragi / Sattu Malt Drink",
                "why": "Alternative selected: Whole grain base with zero added industrial stabilizers."
            })

        return {
            "product_name": product_data.get("product_name") or "Food Product",
            "brand": product_data.get("brand") or "Generic Brand",
            "category": category,
            "barcode": product_data.get("barcode", ""),
            "source": product_data.get("source", "OpenFoodFacts"),
            "confidence": product_data.get("confidence", "medium"),
            "needs_verification": product_data.get("needs_verification", False),
            
            # Personal Safety (Separate from nutrition)
            "personal_safety": safety_analysis,
            
            # Nutrition Score (Deterministic, separate)
            "nutrition_score": score,
            "nutrition_score_label": score_label,
            "nutrition_factors": score_factors,
            "nutriments": nutriments,
            
            # Ingredients & Additives
            "ingredients_text": ing_text,
            "ingredients_status": product_data.get("ingredients_status", "unavailable"),
            "ingredients_analysis": classified_ingredients,
            "natural_count": natural_count,
            "additive_count": additive_count,
            
            # Alternatives
            "alternatives": alternatives,
            "disclaimer": "Physical package label is the primary source of truth for ingredients and allergens."
        }

# Global singleton
ingredient_service = IngredientService()
