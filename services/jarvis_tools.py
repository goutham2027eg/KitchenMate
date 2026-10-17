"""
Kitchen Mate v2 — JARVIS Full App Control Tool Registry
Declares all 25+ tool definitions with schema, descriptions, side_effects,
confirmation requirements, and tool group categorizations for Gemini Live.
"""

from typing import List, Dict, Any

JARVIS_TOOL_GROUPS = {
    "pantry": [
        "add_inventory_item",
        "remove_inventory_item",
        "update_inventory_item",
        "list_inventory",
        "search_inventory",
        "consume_inventory_item",
        "check_pantry_expiry",
        "get_kitchen_insights"
    ],
    "recipes": [
        "find_recipes_by_ingredients",
        "open_recipe",
        "get_recipe_details",
        "next_recipe_step",
        "previous_recipe_step",
        "set_recipe_timer",
        "cancel_recipe_timer",
        "mark_recipe_complete",
        "filter_recipes_diet_allergies",
        "calculate_ingredient_quantities",
        "manage_family_recipes",
        "recommend_food_rescue"
    ],
    "products": [
        "lookup_product_ingredients",
        "get_product_verdict",
        "check_allergens"
    ],
    "health": [
        "add_allergy",
        "remove_allergy",
        "update_health_profile",
        "get_health_profile"
    ],
    "navigation": [
        "navigate_to",
        "go_back",
        "close_modal",
        "scroll_to_section"
    ],
    "settings": [
        "toggle_theme",
        "set_language",
        "export_data",
        "clear_chat_history"
    ],
    "ambient": [
        "set_quiet_mode",
        "cancel_quiet_mode",
        "set_jarvis_mode",
        "undo_last_action"
    ],
    "cart": [
        "get_replenishment_cart",
        "add_to_replenishment_cart",
        "remove_from_cart",
        "explain_cart_replacements",
        "explain_restock_removals",
        "get_cart_budget_status",
        "undo_cart_change"
    ],
    "complaints": [
        "add_complaint",
        "get_complaints",
        "resolve_complaint"
    ]
}

JARVIS_TOOLS_REGISTRY: List[Dict[str, Any]] = [
    # ----------------------------------------------------
    # PANTRY TOOLS
    # ----------------------------------------------------
    {
        "name": "add_inventory_item",
        "group": "pantry",
        "side_effects": "write",
        "requires_confirmation": False,
        "description": "Adds a food ingredient, grocery product, or vegetable to the pantry inventory with quantity, unit, category, and expiry date.",
        "parameters": {
            "type": "object",
            "properties": {
                "name": {"type": "string", "description": "Name of the ingredient or product (e.g. 'Amul Milk', 'Tomato', 'Paneer')."},
                "quantity": {"type": "number", "description": "Numeric quantity (e.g. 1, 2.5, 500). Default is 1.0."},
                "unit": {"type": "string", "description": "Measurement unit (e.g. 'L', 'kg', 'g', 'pcs', 'pack'). Default is 'pcs'."},
                "category": {"type": "string", "description": "Food category: Produce, Vegetables, Fruits, Dairy, Bakery, Pantry, Spices, Snacks, Beverages, Frozen, Meat & Eggs, General."},
                "expiry": {"type": "string", "description": "Expiry date in YYYY-MM-DD format (or relative days like '+3d'). Optional."}
            },
            "required": ["name"]
        }
    },
    {
        "name": "remove_inventory_item",
        "group": "pantry",
        "side_effects": "destructive",
        "requires_confirmation": True,
        "description": "Deletes an ingredient or product from the kitchen inventory. Destructive action requiring confirmation.",
        "parameters": {
            "type": "object",
            "properties": {
                "name": {"type": "string", "description": "Name of the item to delete."},
                "confirm": {"type": "boolean", "description": "Set to true when user explicitly confirms deletion."}
            },
            "required": ["name"]
        }
    },
    {
        "name": "update_inventory_item",
        "group": "pantry",
        "side_effects": "write",
        "requires_confirmation": False,
        "description": "Updates fields of an existing pantry item such as quantity, unit, category, or expiry date.",
        "parameters": {
            "type": "object",
            "properties": {
                "name": {"type": "string", "description": "Name of the pantry item to update."},
                "field": {"type": "string", "description": "Field to update: 'quantity', 'unit', 'category', 'expiry_date'."},
                "new_value": {"type": "string", "description": "The new value to assign to the field."}
            },
            "required": ["name", "field", "new_value"]
        }
    },
    {
        "name": "list_inventory",
        "group": "pantry",
        "side_effects": "read",
        "requires_confirmation": False,
        "description": "Lists all available items currently in the user's pantry/fridge with optional category filter.",
        "parameters": {
            "type": "object",
            "properties": {
                "filter_category": {"type": "string", "description": "Optional category filter (e.g. 'Dairy', 'Produce', 'All')."}
            },
            "required": []
        }
    },
    {
        "name": "search_inventory",
        "group": "pantry",
        "side_effects": "read",
        "requires_confirmation": False,
        "description": "Searches pantry inventory by item name or partial keyword.",
        "parameters": {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "Search keyword (e.g. 'milk', 'cheese', 'rice')."}
            },
            "required": ["query"]
        }
    },
    {
        "name": "consume_inventory_item",
        "group": "pantry",
        "side_effects": "write",
        "requires_confirmation": False,
        "description": "Marks an inventory item as cooked/eaten (Food Saved), updating waste & consumption stats.",
        "parameters": {
            "type": "object",
            "properties": {
                "name": {"type": "string", "description": "Name of the item consumed."}
            },
            "required": ["name"]
        }
    },

    # ----------------------------------------------------
    # RECIPES TOOLS
    # ----------------------------------------------------
    {
        "name": "find_recipes_by_ingredients",
        "group": "recipes",
        "side_effects": "read",
        "requires_confirmation": False,
        "description": "Finds recipes and dishes matched against current pantry ingredients or a provided list of ingredients.",
        "parameters": {
            "type": "object",
            "properties": {
                "ingredient_list": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "List of ingredient keywords (e.g. ['paneer', 'tomato', 'butter'])."
                }
            },
            "required": []
        }
    },
    {
        "name": "open_recipe",
        "group": "recipes",
        "side_effects": "write",
        "requires_confirmation": False,
        "description": "Navigates to and opens a specific recipe details page by recipe ID or recipe name.",
        "parameters": {
            "type": "object",
            "properties": {
                "recipe_id": {"type": "integer", "description": "The ID of the recipe to open (optional if recipe_name provided)."},
                "recipe_name": {"type": "string", "description": "Name of the recipe to search and open (e.g. 'Palak Paneer', 'Comfort Dal Rice')."}
            },
            "required": []
        }
    },
    {
        "name": "get_recipe_details",
        "group": "recipes",
        "side_effects": "read",
        "requires_confirmation": False,
        "description": "Retrieves ingredients list, cook time, and step-by-step instructions for a recipe.",
        "parameters": {
            "type": "object",
            "properties": {
                "recipe_id": {"type": "integer", "description": "The numeric ID of the recipe."}
            },
            "required": ["recipe_id"]
        }
    },
    {
        "name": "next_recipe_step",
        "group": "recipes",
        "side_effects": "write",
        "requires_confirmation": False,
        "description": "Advances the on-screen cooking guide to the next instruction step and reads it.",
        "parameters": {"type": "object", "properties": {}, "required": []}
    },
    {
        "name": "previous_recipe_step",
        "group": "recipes",
        "side_effects": "write",
        "requires_confirmation": False,
        "description": "Moves the on-screen cooking guide back to the previous instruction step.",
        "parameters": {"type": "object", "properties": {}, "required": []}
    },
    {
        "name": "set_recipe_timer",
        "group": "recipes",
        "side_effects": "write",
        "requires_confirmation": False,
        "description": "Starts an on-screen visual countdown timer with optional custom label for cooking steps.",
        "parameters": {
            "type": "object",
            "properties": {
                "minutes": {"type": "number", "description": "Countdown duration in minutes (e.g. 3, 5, 10, 0.5)."},
                "label": {"type": "string", "description": "Timer label (e.g. 'Boil Dal', 'Blanch Palak', 'Simmer Tea')."}
            },
            "required": ["minutes"]
        }
    },
    {
        "name": "cancel_recipe_timer",
        "group": "recipes",
        "side_effects": "write",
        "requires_confirmation": False,
        "description": "Cancels any active cooking countdown timers.",
        "parameters": {"type": "object", "properties": {}, "required": []}
    },
    {
        "name": "mark_recipe_complete",
        "group": "recipes",
        "side_effects": "write",
        "requires_confirmation": False,
        "description": "Marks the current recipe as finished cooking, celebrates, and prompts to consume ingredients.",
        "parameters": {
            "type": "object",
            "properties": {
                "recipe_name": {"type": "string", "description": "Name of the completed dish."}
            },
            "required": []
        }
    },

    # ----------------------------------------------------
    # PRODUCTS & VERDICT TOOLS
    # ----------------------------------------------------
    {
        "name": "lookup_product_ingredients",
        "group": "products",
        "side_effects": "read",
        "requires_confirmation": False,
        "description": "Fetches ingredients, additives, allergens, and nutritional score for packaged food products.",
        "parameters": {
            "type": "object",
            "properties": {
                "product_name": {"type": "string", "description": "Brand product name (e.g. 'Maggi Noodles', 'Bournvita', 'Amul Butter')."}
            },
            "required": ["product_name"]
        }
    },
    {
        "name": "get_product_verdict",
        "group": "products",
        "side_effects": "read",
        "requires_confirmation": False,
        "description": "Evaluates safe_for, limit_for, and avoid_for health verdict buckets for a product against user health profile.",
        "parameters": {
            "type": "object",
            "properties": {
                "product_name": {"type": "string", "description": "Name of the packaged product to evaluate."}
            },
            "required": ["product_name"]
        }
    },
    {
        "name": "check_allergens",
        "group": "products",
        "side_effects": "read",
        "requires_confirmation": False,
        "description": "Checks if a product contains or may contain any allergens registered in the user profile.",
        "parameters": {
            "type": "object",
            "properties": {
                "product_name": {"type": "string", "description": "The product or recipe name to verify."}
            },
            "required": ["product_name"]
        }
    },

    # ----------------------------------------------------
    # HEALTH PROFILE TOOLS
    # ----------------------------------------------------
    {
        "name": "add_allergy",
        "group": "health",
        "side_effects": "write",
        "requires_confirmation": False,
        "description": "Registers a new allergen to the user's health profile (e.g. milk, peanut, soy, gluten, egg, mustard, shellfish).",
        "parameters": {
            "type": "object",
            "properties": {
                "canonical_name": {"type": "string", "description": "Standard allergen name."}
            },
            "required": ["canonical_name"]
        }
    },
    {
        "name": "remove_allergy",
        "group": "health",
        "side_effects": "write",
        "requires_confirmation": False,
        "description": "Removes an allergen from the user's registered allergies list.",
        "parameters": {
            "type": "object",
            "properties": {
                "canonical_name": {"type": "string", "description": "The allergen name to remove."}
            },
            "required": ["canonical_name"]
        }
    },
    {
        "name": "update_health_profile",
        "group": "health",
        "side_effects": "write",
        "requires_confirmation": False,
        "description": "Updates health conditions (e.g. diabetes, hypertension) or diet mode (veg, non-veg, vegan).",
        "parameters": {
            "type": "object",
            "properties": {
                "field": {"type": "string", "description": "Field: 'diet', 'conditions', 'allergies'."},
                "value": {"type": "string", "description": "New value or comma-separated list of values."}
            },
            "required": ["field", "value"]
        }
    },
    {
        "name": "get_health_profile",
        "group": "health",
        "side_effects": "read",
        "requires_confirmation": False,
        "description": "Returns the active user health profile: registered allergies, health conditions, and diet mode.",
        "parameters": {"type": "object", "properties": {}, "required": []}
    },

    # ----------------------------------------------------
    # NAVIGATION TOOLS
    # ----------------------------------------------------
    {
        "name": "navigate_to",
        "group": "navigation",
        "side_effects": "write",
        "requires_confirmation": False,
        "description": "Navigates the web browser to any section of Kitchen Mate: /kitchen, /use-first, /food-rescue, /recipes, /settings, /assistant, /recipe/record.",
        "parameters": {
            "type": "object",
            "properties": {
                "page": {
                    "type": "string", 
                    "description": "Target page route or name: '/kitchen', '/use-first', '/food-rescue', '/recipes', '/settings', '/assistant', '/recipe/record'."
                }
            },
            "required": ["page"]
        }
    },
    {
        "name": "go_back",
        "group": "navigation",
        "side_effects": "write",
        "requires_confirmation": False,
        "description": "Navigates back to the previous screen or page.",
        "parameters": {"type": "object", "properties": {}, "required": []}
    },
    {
        "name": "close_modal",
        "group": "navigation",
        "side_effects": "write",
        "requires_confirmation": False,
        "description": "Closes any currently active on-screen modal or dialog popup.",
        "parameters": {"type": "object", "properties": {}, "required": []}
    },
    {
        "name": "scroll_to_section",
        "group": "navigation",
        "side_effects": "write",
        "requires_confirmation": False,
        "description": "Scrolls the page smoothly to a given section or element ID.",
        "parameters": {
            "type": "object",
            "properties": {
                "section_id": {"type": "string", "description": "ID of HTML element to scroll to."}
            },
            "required": ["section_id"]
        }
    },

    # ----------------------------------------------------
    # SETTINGS & DATA TOOLS
    # ----------------------------------------------------
    {
        "name": "toggle_theme",
        "group": "settings",
        "side_effects": "write",
        "requires_confirmation": False,
        "description": "Toggles or sets the visual theme: 'light', 'dark', or 'toggle'.",
        "parameters": {
            "type": "object",
            "properties": {
                "mode": {"type": "string", "description": "'light', 'dark', or 'toggle'."}
            },
            "required": []
        }
    },
    {
        "name": "set_language",
        "group": "settings",
        "side_effects": "write",
        "requires_confirmation": False,
        "description": "Changes the primary language preference (e.g. 'en', 'ta', 'hi').",
        "parameters": {
            "type": "object",
            "properties": {
                "lang": {"type": "string", "description": "'en' for English, 'ta' for Tamil, 'hi' for Hindi."}
            },
            "required": ["lang"]
        }
    },
    {
        "name": "export_data",
        "group": "settings",
        "side_effects": "write",
        "requires_confirmation": False,
        "description": "Exports and downloads the complete kitchen inventory, recipes, and health history as JSON.",
        "parameters": {"type": "object", "properties": {}, "required": []}
    },
    {
        "name": "clear_chat_history",
        "group": "settings",
        "side_effects": "destructive",
        "requires_confirmation": True,
        "description": "Clears conversation transcripts. Destructive action requiring user confirmation.",
        "parameters": {
            "type": "object",
            "properties": {
                "confirm": {"type": "boolean", "description": "Must be true to proceed with clearing chat history."}
            },
            "required": []
        }
    },

    # ----------------------------------------------------
    # AMBIENT & SYSTEM CONTROL TOOLS
    # ----------------------------------------------------
    {
        "name": "set_quiet_mode",
        "group": "ambient",
        "side_effects": "write",
        "requires_confirmation": False,
        "description": "Mutes proactive AI spoken notifications for a specified duration in minutes (e.g. 30, 60).",
        "parameters": {
            "type": "object",
            "properties": {
                "minutes": {"type": "integer", "description": "Quiet duration in minutes (default 30)."}
            },
            "required": []
        }
    },
    {
        "name": "cancel_quiet_mode",
        "group": "ambient",
        "side_effects": "write",
        "requires_confirmation": False,
        "description": "Cancels quiet mode, restoring regular proactive speech and reminders.",
        "parameters": {"type": "object", "properties": {}, "required": []}
    },
    {
        "name": "set_jarvis_mode",
        "group": "ambient",
        "side_effects": "write",
        "requires_confirmation": False,
        "description": "Sets the JARVIS control mode level: 'off', 'voice_only', or 'full_control'.",
        "parameters": {
            "type": "object",
            "properties": {
                "mode": {"type": "string", "description": "'off', 'voice_only', 'full_control'."}
            },
            "required": ["mode"]
        }
    },
    {
        "name": "undo_last_action",
        "group": "ambient",
        "side_effects": "write",
        "requires_confirmation": False,
        "description": "Reverts the last destructive or mutating action performed by the AI (such as an item delete or consume).",
        "parameters": {"type": "object", "properties": {}, "required": []}
    },
    # ----------------------------------------------------
    # SMART REPLENISHMENT CART TOOLS
    # ----------------------------------------------------
    {
        "name": "get_replenishment_cart",
        "group": "cart",
        "side_effects": "read",
        "requires_confirmation": False,
        "description": "Retrieves current items in the shopping cart, including auto-replacement suggestions, estimated total, and budget protector limit status.",
        "parameters": {"type": "object", "properties": {}, "required": []}
    },
    {
        "name": "add_to_replenishment_cart",
        "group": "cart",
        "side_effects": "write",
        "requires_confirmation": False,
        "description": "Adds an item to the shopping cart, verifying existing usable pantry inventory and warning if stock already exists.",
        "parameters": {
            "type": "object",
            "properties": {
                "name": {"type": "string", "description": "Name of grocery item to add (e.g. 'Tomatoes', 'Milk', 'Eggs')."},
                "quantity": {"type": "number", "description": "Numeric quantity. Default is 1.0."},
                "unit": {"type": "string", "description": "Unit of measurement (e.g. 'kg', 'pcs', 'L', 'pack'). Default is 'pcs'."},
                "force": {"type": "boolean", "description": "Set to true to bypass pantry stock warning if user insists on buying."}
            },
            "required": ["name"]
        }
    },
    {
        "name": "remove_from_cart",
        "group": "cart",
        "side_effects": "destructive",
        "requires_confirmation": False,
        "description": "Removes an item from the shopping cart with full undo tracking.",
        "parameters": {
            "type": "object",
            "properties": {
                "name": {"type": "string", "description": "Name of the cart item to remove."}
            },
            "required": ["name"]
        }
    },
    {
        "name": "explain_cart_replacements",
        "group": "cart",
        "side_effects": "read",
        "requires_confirmation": False,
        "description": "Explains why specific replacement items were automatically added to the cart based on confirmed expiry dates.",
        "parameters": {
            "type": "object",
            "properties": {
                "item_name": {"type": "string", "description": "Optional specific item to inquire about (e.g. 'Milk')."}
            },
            "required": []
        }
    },
    {
        "name": "explain_restock_removals",
        "group": "cart",
        "side_effects": "read",
        "requires_confirmation": False,
        "description": "Explains which replacement suggestions were removed or reduced from the cart after recent pantry restocking.",
        "parameters": {"type": "object", "properties": {}, "required": []}
    },
    {
        "name": "get_cart_budget_status",
        "group": "cart",
        "side_effects": "read",
        "requires_confirmation": False,
        "description": "Checks whether the current cart total is within or exceeds the user's grocery budget.",
        "parameters": {"type": "object", "properties": {}, "required": []}
    },
    {
        "name": "undo_cart_change",
        "group": "cart",
        "side_effects": "write",
        "requires_confirmation": False,
        "description": "Restores the most recently removed or modified cart item (such as an item removed automatically upon restocking).",
        "parameters": {"type": "object", "properties": {}, "required": []}
    },
    {
        "name": "navigate_to",
        "group": "navigation",
        "side_effects": "read",
        "requires_confirmation": False,
        "description": "Navigates to a specific screen in Kitchen Mate such as inventory, food rescue/donor, recipes, cart, insights, or settings.",
        "parameters": {
            "type": "object",
            "properties": {
                "page": {"type": "string", "description": "Target page URL or name: /kitchen, /food-rescue, /recipes, /cart, /use-first, /insights, /settings, /assistant"}
            },
            "required": ["page"]
        }
    },
    {
        "name": "go_back",
        "group": "navigation",
        "side_effects": "read",
        "requires_confirmation": False,
        "description": "Navigates back to the previous application screen using history.",
        "parameters": {"type": "object", "properties": {}, "required": []}
    },
    # ----------------------------------------------------
    # COMPLAINTS & APPLIANCE MAINTENANCE TOOLS
    # ----------------------------------------------------
    {
        "name": "add_complaint",
        "group": "complaints",
        "side_effects": "write",
        "requires_confirmation": False,
        "description": "Records a kitchen appliance complaint, broken equipment issue, or repair note.",
        "parameters": {
            "type": "object",
            "properties": {
                "complaint_text": {"type": "string", "description": "The exact issue or complaint description (e.g. 'the refrigerator is noisy', 'the mixer is not working')."},
                "appliance": {"type": "string", "description": "The target appliance or equipment name (e.g. 'Refrigerator', 'Mixer'). Optional."},
                "urgency": {"type": "string", "description": "Urgency level: 'normal', 'high', 'low'. Default is 'normal'."}
            },
            "required": ["complaint_text"]
        }
    },
    {
        "name": "get_complaints",
        "group": "complaints",
        "side_effects": "read",
        "requires_confirmation": False,
        "description": "Lists all recorded kitchen appliance complaints and maintenance notes.",
        "parameters": {
            "type": "object",
            "properties": {
                "status": {"type": "string", "description": "Filter by status: 'open', 'resolved', or null for all."}
            },
            "required": []
        }
    },
    {
        "name": "resolve_complaint",
        "group": "complaints",
        "side_effects": "write",
        "requires_confirmation": False,
        "description": "Marks a kitchen appliance complaint as fixed or resolved.",
        "parameters": {
            "type": "object",
            "properties": {
                "complaint_id": {"type": "integer", "description": "Numeric ID of the complaint to resolve."}
            },
            "required": ["complaint_id"]
        }
    },
    # ----------------------------------------------------
    # EXTENDED KITCHEN TOOLS (JARVIS UPGRADE)
    # ----------------------------------------------------
    {
        "name": "check_pantry_expiry",
        "group": "pantry",
        "side_effects": "read",
        "requires_confirmation": False,
        "description": "Checks pantry items nearing expiration (e.g. <= 3 days) or already expired to prioritize cooking.",
        "parameters": {
            "type": "object",
            "properties": {
                "days": {"type": "integer", "description": "Threshold days to evaluate (default 3)."}
            },
            "required": []
        }
    },
    {
        "name": "get_kitchen_insights",
        "group": "pantry",
        "side_effects": "read",
        "requires_confirmation": False,
        "description": "Returns kitchen health metrics: overall freshness percentage, items at risk, waste reduction index, and possible meals.",
        "parameters": {"type": "object", "properties": {}, "required": []}
    },
    {
        "name": "filter_recipes_diet_allergies",
        "group": "recipes",
        "side_effects": "read",
        "requires_confirmation": False,
        "description": "Filters recipes matching available pantry items against user dietary mode (veg, vegan, non-veg) and active registered allergens.",
        "parameters": {
            "type": "object",
            "properties": {
                "diet_mode": {"type": "string", "description": "Dietary mode: 'vegetarian', 'vegan', 'jain', 'non-veg'."},
                "allergens": {"type": "array", "items": {"type": "string"}, "description": "List of allergen names to exclude."}
            },
            "required": []
        }
    },
    {
        "name": "calculate_ingredient_quantities",
        "group": "recipes",
        "side_effects": "read",
        "requires_confirmation": False,
        "description": "Scales and recalculates ingredient quantities for a recipe based on target serving size (e.g. 2, 4, 6 persons).",
        "parameters": {
            "type": "object",
            "properties": {
                "recipe_id": {"type": "integer", "description": "Numeric ID of the recipe."},
                "recipe_name": {"type": "string", "description": "Recipe name if ID is not known."},
                "target_servings": {"type": "number", "description": "Desired number of servings (e.g. 2, 6, 8). Default is 4."}
            },
            "required": ["target_servings"]
        }
    },
    {
        "name": "manage_family_recipes",
        "group": "recipes",
        "side_effects": "read",
        "requires_confirmation": False,
        "description": "Lists or searches family heritage recipes recorded from Amma, Paati, or Appa.",
        "parameters": {
            "type": "object",
            "properties": {
                "action": {"type": "string", "description": "'list', 'search', 'get_details'."},
                "query": {"type": "string", "description": "Search keyword or dish name."},
                "source_person": {"type": "string", "description": "Filter by family elder (e.g. 'Amma', 'Paati', 'Appa')."}
            },
            "required": []
        }
    },
    {
        "name": "recommend_food_rescue",
        "group": "recipes",
        "side_effects": "read",
        "requires_confirmation": False,
        "description": "Provides instant zero-waste cooking suggestions, freezing hacks, or quick culinary transformations for expiring ingredients.",
        "parameters": {
            "type": "object",
            "properties": {
                "ingredient": {"type": "string", "description": "Specific ingredient to rescue (e.g. 'Spinach', 'Milk', 'Tomatoes')."}
            },
            "required": []
        }
    }
]

def get_jarvis_declarations(allowed_groups: List[str] = None) -> List[Dict[str, Any]]:
    """
    Returns filtered Gemini function calling schemas formatted for Gemini Live / BidiGenerateContent.
    """
    if allowed_groups is None:
        allowed_groups = list(JARVIS_TOOL_GROUPS.keys())

    declarations = []
    for tool in JARVIS_TOOLS_REGISTRY:
        if tool.get("group") in allowed_groups:
            declarations.append({
                "name": tool["name"],
                "description": tool["description"],
                "parameters": tool["parameters"]
            })
    return declarations
