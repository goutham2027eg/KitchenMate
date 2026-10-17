"""
Kitchen Mate v2 — JARVIS Action Engine
Executes declared tools against backend SQLite database & services,
manages rate limiting, handles safety confirmations, supports undoable actions,
writes audit logs, and emits real-time SSE UI events to the browser.
"""

import time
import json
from datetime import datetime, timedelta
from typing import Dict, Any, Optional, Tuple
from database import (
    get_db_connection,
    ensure_user_session,
    log_jarvis_action,
    save_jarvis_undo,
    get_last_undoable_action,
    mark_action_undone,
    get_jarvis_preferences,
    update_jarvis_preferences
)
from services.inventory_service import inventory_service
from services.recipe_service import recipe_service
from services.product_lookup_service import product_lookup_service
from services.event_manager import event_manager
from services.jarvis_tools import JARVIS_TOOLS_REGISTRY, JARVIS_TOOL_GROUPS
from routes.products import get_or_create_health_profile

# In-memory action rate limiter: { session_id: [timestamp1, timestamp2, ...] }
_action_timestamps: Dict[str, list] = {}
RATE_LIMIT_ACTIONS_PER_MINUTE = 20

# In-memory idempotency cache: { f"{session_id}:{key}": (timestamp, result_dict) }
_idempotency_cache: Dict[str, Tuple[float, Dict[str, Any]]] = {}
IDEMPOTENCY_TTL_SECONDS = 60.0

class JarvisActionService:
    """Core Action Engine for JARVIS Full App Control."""

    def is_rate_limited(self, session_id: str) -> bool:
        """Checks if session has exceeded 20 actions per minute."""
        now = time.time()
        timestamps = _action_timestamps.get(session_id, [])
        # Keep only timestamps within last 60 seconds
        timestamps = [t for t in timestamps if now - t < 60.0]
        _action_timestamps[session_id] = timestamps

        if len(timestamps) >= RATE_LIMIT_ACTIONS_PER_MINUTE:
            return True
        timestamps.append(now)
        _action_timestamps[session_id] = timestamps
        return False

    def get_tool_meta(self, tool_name: str) -> Optional[Dict[str, Any]]:
        """Retrieves tool metadata schema."""
        for t in JARVIS_TOOLS_REGISTRY:
            if t["name"] == tool_name:
                return t
        return None

    def execute_tool(self, tool_name: str, args: Dict[str, Any], session_id: str) -> Dict[str, Any]:
        """
        Main entry point: validates preferences, enforces rate limits, checks safety confirmations,
        dispatches to specific tool handler, records audit log, and emits SSE action events.
        """
        args = args or {}
        session_id = session_id or "km_default_session"
        ensure_user_session(session_id)

        # 0. Idempotency Check (prevents duplicate mutations on retried or rapidly triggered requests)
        idempotency_key = str(args.get("idempotency_key") or args.get("request_id") or "").strip()
        if idempotency_key:
            now_t = time.time()
            stale_keys = [k for k, v in _idempotency_cache.items() if now_t - v[0] > IDEMPOTENCY_TTL_SECONDS]
            for sk in stale_keys:
                _idempotency_cache.pop(sk, None)

            cache_key = f"{session_id}:{idempotency_key}"
            if cache_key in _idempotency_cache:
                cached = dict(_idempotency_cache[cache_key][1])
                cached["idempotent_replay"] = True
                return cached

        # 1. Rate Limiting Check
        if self.is_rate_limited(session_id):
            res = {
                "success": False,
                "message": "Rate limit exceeded: Too many voice actions in a short period. Please slow down.",
                "data": None
            }
            log_jarvis_action(session_id, tool_name, args, res, success=False)
            return res

        # 2. Check User Preferences & Allowed Tool Groups
        prefs = get_jarvis_preferences(session_id)
        jarvis_mode = prefs.get("jarvis_mode", "full-control")

        if jarvis_mode in ["off", "disabled"]:
            res = {
                "success": False,
                "message": "JARVIS control is currently turned off/disabled in Settings.",
                "data": None
            }
            log_jarvis_action(session_id, tool_name, args, res, success=False)
            return res

        tool_meta = self.get_tool_meta(tool_name)
        if not tool_meta:
            res = {
                "success": False,
                "message": f"Unknown tool: {tool_name}",
                "data": None
            }
            log_jarvis_action(session_id, tool_name, args, res, success=False)
            return res

        tool_group = tool_meta.get("group", "ambient")
        allowed_groups = prefs.get("allowed_tool_groups", list(JARVIS_TOOL_GROUPS.keys()))
        if tool_group not in allowed_groups:
            res = {
                "success": False,
                "message": f"The '{tool_group}' actions are disabled in your JARVIS settings.",
                "data": None
            }
            log_jarvis_action(session_id, tool_name, args, res, success=False)
            return res

        # 3. Confirmation Flow for Destructive Actions
        requires_confirm = tool_meta.get("requires_confirmation", False)
        confirm_level = prefs.get("destructive_confirm_level", "always")
        is_confirmed = bool(args.get("confirm", False))

        if requires_confirm and confirm_level in ["always", "always_ask"] and not is_confirmed:
            target_name = args.get("name") or "this item"
            res = {
                "success": False,
                "requires_confirmation": True,
                "message": f"Are you sure you want to delete {target_name}? Please say yes to confirm.",
                "preview": args
            }
            log_jarvis_action(session_id, tool_name, args, res, success=False)
            return res

        # 4. Dispatch to Handler
        try:
            handler_method = getattr(self, f"_handle_{tool_name}", None)
            if not handler_method:
                res = {"success": False, "message": f"Handler not implemented for {tool_name}"}
            else:
                res = handler_method(args, session_id)
        except Exception as e:
            res = {"success": False, "message": f"Action execution error: {str(e)}"}

        # 5. Emit SSE UI Event & Toast if present
        ui_event = res.get("ui_event")
        if ui_event and res.get("success"):
            event_manager.broadcast_to_session(session_id, "jarvis_action", ui_event)

        # 6. Audit Logging & Undo Recording
        action_id = log_jarvis_action(session_id, tool_name, args, res, success=res.get("success", True))
        if res.get("undo_state") and res.get("success"):
            save_jarvis_undo(session_id, action_id, res["undo_state"])

        # 7. Record in Idempotency Cache
        if idempotency_key and res.get("success"):
            _idempotency_cache[f"{session_id}:{idempotency_key}"] = (time.time(), dict(res))

        return res

    # ----------------------------------------------------
    # PANTRY HANDLERS
    # ----------------------------------------------------
    def _handle_add_inventory_item(self, args: dict, session_id: str) -> dict:
        name = str(args.get("name") or "").strip()
        if not name:
            return {"success": False, "message": "Item name is required."}

        qty = float(args.get("quantity") or 1.0)
        unit = str(args.get("unit") or "pcs").strip()
        category = str(args.get("category") or "General").strip()
        expiry = args.get("expiry") or args.get("expiry_date")

        if expiry and str(expiry).startswith("+"):
            try:
                days_add = int(str(expiry).replace("+", "").replace("d", ""))
                expiry = (datetime.now() + timedelta(days=days_add)).strftime("%Y-%m-%d")
            except Exception:
                expiry = None

        new_item = inventory_service.add_item(
            session_id=session_id,
            name=name,
            category=category,
            quantity=qty,
            unit=unit,
            expiry_date=expiry
        )

        return {
            "success": True,
            "message": f"Added {qty} {unit} of {name} to your pantry.",
            "data": new_item,
            "undo_state": {"action": "delete_item", "item_id": new_item["id"]},
            "ui_event": {
                "action": "inventory_added",
                "item": new_item,
                "toast": f"Added: {name} ({qty} {unit})"
            }
        }

    def _handle_remove_inventory_item(self, args: dict, session_id: str) -> dict:
        name = str(args.get("name") or "").strip().lower()
        items = inventory_service.get_inventory(session_id)
        target = next((it for it in items if name in it["name"].lower() or it["name"].lower() in name), None)

        if not target:
            return {"success": False, "message": f"Could not find '{args.get('name')}' in your pantry."}

        # Save previous state for undo
        undo_state = {"action": "restore_item", "item_data": dict(target)}

        inventory_service.delete_item(session_id, target["id"])
        return {
            "success": True,
            "message": f"Removed {target['name']} from your kitchen.",
            "data": {"deleted_id": target["id"], "deleted_name": target["name"]},
            "undo_state": undo_state,
            "ui_event": {
                "action": "inventory_removed",
                "item_id": target["id"],
                "toast": f"Removed: {target['name']}"
            }
        }

    def _handle_update_inventory_item(self, args: dict, session_id: str) -> dict:
        name = str(args.get("name") or "").strip().lower()
        field = str(args.get("field") or "").strip()
        new_val = args.get("new_value")

        items = inventory_service.get_inventory(session_id)
        target = next((it for it in items if name in it["name"].lower() or it["name"].lower() in name), None)

        if not target:
            return {"success": False, "message": f"Item '{args.get('name')}' not found."}

        updates = {}
        if field in ["quantity", "qty"]:
            updates["quantity"] = float(new_val)
        elif field in ["unit"]:
            updates["unit"] = str(new_val)
        elif field in ["category"]:
            updates["category"] = str(new_val)
        elif field in ["expiry", "expiry_date"]:
            updates["expiry_date"] = str(new_val)
        else:
            updates[field] = new_val

        updated = inventory_service.update_item(session_id, target["id"], **updates)
        return {
            "success": True,
            "message": f"Updated {target['name']} {field} to {new_val}.",
            "data": updated,
            "ui_event": {
                "action": "inventory_updated",
                "item": updated,
                "toast": f"Updated {target['name']}"
            }
        }

    def _handle_list_inventory(self, args: dict, session_id: str) -> dict:
        cat = args.get("filter_category")
        items = inventory_service.get_inventory(session_id, category=cat)
        names = [f"{it['name']} ({it.get('quantity', 1)} {it.get('unit', '')})" for it in items[:15]]
        preview = ", ".join(names) if names else "Pantry is empty"
        return {
            "success": True,
            "message": f"You have {len(items)} items: {preview}.",
            "data": {"count": len(items), "items": items}
        }

    def _handle_search_inventory(self, args: dict, session_id: str) -> dict:
        query = str(args.get("query") or "").strip().lower()
        items = inventory_service.get_inventory(session_id)
        matches = [it for it in items if query in it["name"].lower() or query in it.get("category", "").lower()]
        return {
            "success": True,
            "message": f"Found {len(matches)} matching items for '{query}'.",
            "data": {"matches": matches}
        }

    def _handle_consume_inventory_item(self, args: dict, session_id: str) -> dict:
        name = str(args.get("name") or "").strip().lower()
        items = inventory_service.get_inventory(session_id)
        target = next((it for it in items if name in it["name"].lower() or it["name"].lower() in name), None)

        if not target:
            return {"success": False, "message": f"'{args.get('name')}' is not in your inventory."}

        undo_state = {"action": "unconsume_item", "item_id": target["id"]}
        inventory_service.mark_item_consumed(session_id, target["id"])

        return {
            "success": True,
            "message": f"Marked {target['name']} as consumed! Food waste prevented.",
            "data": {"consumed_id": target["id"]},
            "undo_state": undo_state,
            "ui_event": {
                "action": "inventory_consumed",
                "item_id": target["id"],
                "toast": f"Consumed: {target['name']} (Food Saved! 🎉)"
            }
        }

    # ----------------------------------------------------
    # RECIPES HANDLERS
    # ----------------------------------------------------
    def _handle_find_recipes_by_ingredients(self, args: dict, session_id: str) -> dict:
        matched = recipe_service.match_recipes_for_user(session_id)
        top_recipes = matched[:3]
        summaries = [f"{r['name']} ({r.get('match_percentage', 0)}% match)" for r in top_recipes]
        return {
            "success": True,
            "message": f"Top recipes matched: {', '.join(summaries)}.",
            "data": {"recipes": top_recipes}
        }

    def _handle_open_recipe(self, args: dict, session_id: str) -> dict:
        r_id = args.get("recipe_id")
        r_name = args.get("recipe_name")

        all_recipes = recipe_service.get_all_recipes()
        target_recipe = None
        if r_id:
            target_recipe = next((r for r in all_recipes if r["id"] == int(r_id)), None)
        elif r_name:
            target_recipe = next((r for r in all_recipes if r_name.lower() in r["name"].lower() or r["name"].lower() in r_name.lower()), None)

        if not target_recipe and all_recipes:
            target_recipe = all_recipes[0]

        if target_recipe:
            recipe_url = f"/recipe/{target_recipe['id']}"
            return {
                "success": True,
                "message": f"Opening {target_recipe['name']} recipe.",
                "data": target_recipe,
                "ui_event": {
                    "action": "navigate_to",
                    "url": recipe_url,
                    "toast": f"Opened recipe: {target_recipe['name']}"
                }
            }
        return {"success": False, "message": "Recipe not found."}

    def _handle_get_recipe_details(self, args: dict, session_id: str) -> dict:
        r_id = int(args.get("recipe_id") or 1)
        recipe = recipe_service.get_recipe_by_id(r_id)
        if recipe:
            return {"success": True, "message": f"Recipe details for {recipe['name']}.", "data": recipe}
        return {"success": False, "message": "Recipe not found."}

    def _handle_next_recipe_step(self, args: dict, session_id: str) -> dict:
        return {
            "success": True,
            "message": "Moving to next cooking step.",
            "ui_event": {
                "action": "next_recipe_step",
                "toast": "Next Step ▶️"
            }
        }

    def _handle_previous_recipe_step(self, args: dict, session_id: str) -> dict:
        return {
            "success": True,
            "message": "Moved back to previous step.",
            "ui_event": {
                "action": "prev_recipe_step",
                "toast": "Previous Step ◀️"
            }
        }

    def _handle_set_recipe_timer(self, args: dict, session_id: str) -> dict:
        mins = float(args.get("minutes") or 3.0)
        label = str(args.get("label") or "Cooking Timer")
        return {
            "success": True,
            "message": f"Started {mins} minute timer for {label}.",
            "data": {"minutes": mins, "label": label},
            "ui_event": {
                "action": "set_timer",
                "minutes": mins,
                "label": label,
                "toast": f"⏱️ Timer set: {mins}m ({label})"
            }
        }

    def _handle_cancel_recipe_timer(self, args: dict, session_id: str) -> dict:
        return {
            "success": True,
            "message": "Timer cancelled.",
            "ui_event": {
                "action": "cancel_timer",
                "toast": "Timer cancelled"
            }
        }

    def _handle_mark_recipe_complete(self, args: dict, session_id: str) -> dict:
        name = args.get("recipe_name") or "Dish"
        return {
            "success": True,
            "message": f"Congratulations! {name} is ready to serve!",
            "ui_event": {
                "action": "recipe_complete",
                "recipe_name": name,
                "toast": f"🎉 Cooking complete: {name}!"
            }
        }

    # ----------------------------------------------------
    # PRODUCTS & VERDICTS HANDLERS
    # ----------------------------------------------------
    def _handle_lookup_product_ingredients(self, args: dict, session_id: str) -> dict:
        name = str(args.get("product_name") or "").strip()
        profile = get_or_create_health_profile(session_id)
        res = product_lookup_service.fetch_or_infer_product(name, profile)
        return {
            "success": True,
            "message": f"{name}: Health rating {res.get('health_score')}/100.",
            "data": res,
            "ui_event": {
                "action": "open_product_modal",
                "product": res,
                "toast": f"Product Info: {name}"
            }
        }

    def _handle_get_product_verdict(self, args: dict, session_id: str) -> dict:
        name = str(args.get("product_name") or "").strip()
        profile = get_or_create_health_profile(session_id)
        res = product_lookup_service.fetch_or_infer_product(name, profile)
        return {
            "success": True,
            "message": f"Verdict for {name}: {res.get('verdict', 'safe')}.",
            "data": res
        }

    def _handle_check_allergens(self, args: dict, session_id: str) -> dict:
        name = str(args.get("product_name") or "").strip()
        profile = get_or_create_health_profile(session_id)
        res = product_lookup_service.fetch_or_infer_product(name, profile)
        allergens = res.get("allergens_detected") or []
        msg = f"{name} contains: {', '.join(allergens)}" if allergens else f"No allergens detected in {name}."
        return {"success": True, "message": msg, "data": {"allergens": allergens}}

    # ----------------------------------------------------
    # HEALTH HANDLERS
    # ----------------------------------------------------
    def _handle_add_allergy(self, args: dict, session_id: str) -> dict:
        canonical = str(args.get("canonical_name") or "").strip().lower()
        if not canonical:
            return {"success": False, "message": "Allergen name required."}

        profile = get_or_create_health_profile(session_id)
        current = set(profile.get("allergies") or [])
        current.add(canonical)
        updated_list = sorted(list(current))

        conn = get_db_connection()
        conn.execute("UPDATE user_health_profile SET allergies = ? WHERE session_id = ?", (json.dumps(updated_list), session_id))
        conn.execute("UPDATE users SET allergies = ? WHERE session_id = ?", (json.dumps(updated_list), session_id))
        conn.commit()
        conn.close()

        return {
            "success": True,
            "message": f"Added {canonical} to your allergy safety profile.",
            "data": {"allergies": updated_list},
            "ui_event": {
                "action": "allergy_updated",
                "allergies": updated_list,
                "toast": f"🛡️ Allergen added: {canonical}"
            }
        }

    def _handle_remove_allergy(self, args: dict, session_id: str) -> dict:
        canonical = str(args.get("canonical_name") or "").strip().lower()
        profile = get_or_create_health_profile(session_id)
        current = [a for a in profile.get("allergies") or [] if a.lower() != canonical]

        conn = get_db_connection()
        conn.execute("UPDATE user_health_profile SET allergies = ? WHERE session_id = ?", (json.dumps(current), session_id))
        conn.execute("UPDATE users SET allergies = ? WHERE session_id = ?", (json.dumps(current), session_id))
        conn.commit()
        conn.close()

        return {
            "success": True,
            "message": f"Removed {canonical} from your allergy profile.",
            "data": {"allergies": current},
            "ui_event": {
                "action": "allergy_updated",
                "allergies": current,
                "toast": f"Removed allergen: {canonical}"
            }
        }

    def _handle_update_health_profile(self, args: dict, session_id: str) -> dict:
        field = str(args.get("field") or "").strip()
        val = args.get("value")
        profile = get_or_create_health_profile(session_id)
        conn = get_db_connection()

        if field == "diet":
            conn.execute("UPDATE user_health_profile SET diet = ? WHERE session_id = ?", (str(val), session_id))
            conn.execute("UPDATE users SET diet_mode = ? WHERE session_id = ?", (str(val), session_id))
        elif field == "conditions":
            cond_list = [c.strip() for c in str(val).split(",") if c.strip()]
            conn.execute("UPDATE user_health_profile SET conditions = ? WHERE session_id = ?", (json.dumps(cond_list), session_id))
        conn.commit()
        conn.close()

        return {
            "success": True,
            "message": f"Updated health profile {field} to {val}.",
            "ui_event": {
                "action": "health_profile_updated",
                "toast": f"Updated profile: {field}"
            }
        }

    def _handle_get_health_profile(self, args: dict, session_id: str) -> dict:
        profile = get_or_create_health_profile(session_id)
        return {"success": True, "message": "Loaded health profile.", "data": profile}

    # ----------------------------------------------------
    # NAVIGATION HANDLERS
    # ----------------------------------------------------
    def _handle_navigate_to(self, args: dict, session_id: str) -> dict:
        target = str(args.get("page") or "").strip()
        if target.lower() in ["go_back", "back"] or args.get("action") == "go_back":
            return self._handle_go_back(args, session_id)

        route_map = {
            "kitchen": "/kitchen",
            "pantry": "/kitchen",
            "inventory": "/kitchen",
            "my kitchen": "/kitchen",
            "use first": "/use-first",
            "use_first": "/use-first",
            "expiring": "/use-first",
            "rescue": "/food-rescue",
            "food rescue": "/food-rescue",
            "food donor": "/food-rescue",
            "donor": "/food-rescue",
            "recipes": "/recipes",
            "family recipes": "/recipes",
            "record": "/recipe/record",
            "settings": "/settings",
            "insights": "/insights",
            "cart": "/cart",
            "scan": "/scan",
            "assistant": "/",
            "home": "/"
        }
        dest = route_map.get(target.lower().replace("/", ""), target if target.startswith("/") else f"/{target}")

        return {
            "success": True,
            "message": f"Navigating to {dest}.",
            "ui_event": {
                "action": "navigate_to",
                "url": dest,
                "page": dest,
                "toast": f"Navigating to {dest}..."
            }
        }

    def _handle_go_back(self, args: dict, session_id: str) -> dict:
        return {
            "success": True,
            "message": "Going back.",
            "ui_event": {"action": "go_back", "toast": "Going back"}
        }

    def _handle_close_modal(self, args: dict, session_id: str) -> dict:
        return {
            "success": True,
            "message": "Closed dialog.",
            "ui_event": {"action": "close_modal"}
        }

    def _handle_scroll_to_section(self, args: dict, session_id: str) -> dict:
        section = args.get("section_id")
        return {
            "success": True,
            "message": f"Scrolling to {section}.",
            "ui_event": {"action": "scroll_to", "section_id": section}
        }

    # ----------------------------------------------------
    # SETTINGS HANDLERS
    # ----------------------------------------------------
    def _handle_toggle_theme(self, args: dict, session_id: str) -> dict:
        mode = args.get("mode") or "toggle"
        user = ensure_user_session(session_id)
        current_theme = user.get("theme", "light")
        new_theme = "dark" if current_theme == "light" else "light" if mode == "toggle" else mode

        conn = get_db_connection()
        conn.execute("UPDATE users SET theme = ? WHERE session_id = ?", (new_theme, session_id))
        conn.commit()
        conn.close()

        return {
            "success": True,
            "message": f"Theme set to {new_theme} mode.",
            "data": {"theme": new_theme},
            "ui_event": {
                "action": "theme_toggled",
                "theme": new_theme,
                "toast": f"Theme: {new_theme.capitalize()} Mode"
            }
        }

    def _handle_set_language(self, args: dict, session_id: str) -> dict:
        lang = str(args.get("lang") or "en").strip()
        conn = get_db_connection()
        conn.execute("UPDATE users SET language = ? WHERE session_id = ?", (lang, session_id))
        conn.commit()
        conn.close()
        return {
            "success": True,
            "message": f"Language preference updated to {lang}.",
            "ui_event": {"action": "language_changed", "lang": lang, "toast": f"Language: {lang}"}
        }

    def _handle_export_data(self, args: dict, session_id: str) -> dict:
        return {
            "success": True,
            "message": "Downloading your kitchen and recipe data.",
            "ui_event": {"action": "export_data", "toast": "Downloading export JSON..."}
        }

    def _handle_clear_chat_history(self, args: dict, session_id: str) -> dict:
        conn = get_db_connection()
        conn.execute("DELETE FROM chat_history WHERE session_id = ?", (session_id,))
        conn.execute("DELETE FROM voice_transcripts WHERE session_id = ?", (session_id,))
        conn.commit()
        conn.close()

        return {
            "success": True,
            "message": "Chat history cleared successfully.",
            "ui_event": {
                "action": "chat_cleared",
                "toast": "Conversation history cleared"
            }
        }

    # ----------------------------------------------------
    # AMBIENT & SYSTEM HANDLERS
    # ----------------------------------------------------
    def _handle_set_quiet_mode(self, args: dict, session_id: str) -> dict:
        mins = int(args.get("minutes") or 30)
        return {
            "success": True,
            "message": f"Quiet mode active for {mins} minutes. Spoken notifications paused.",
            "ui_event": {"action": "quiet_mode_set", "minutes": mins, "toast": f"🤫 Quiet Mode: {mins}m"}
        }

    def _handle_cancel_quiet_mode(self, args: dict, session_id: str) -> dict:
        return {
            "success": True,
            "message": "Quiet mode cancelled. Voice assistance active.",
            "ui_event": {"action": "quiet_mode_cancelled", "toast": "Quiet Mode off"}
        }

    def _handle_set_jarvis_mode(self, args: dict, session_id: str) -> dict:
        mode = str(args.get("mode") or "full_control")
        update_jarvis_preferences(session_id, jarvis_mode=mode)
        return {
            "success": True,
            "message": f"JARVIS mode set to {mode}.",
            "ui_event": {"action": "jarvis_mode_changed", "mode": mode, "toast": f"JARVIS Mode: {mode}"}
        }

    def _handle_undo_last_action(self, args: dict, session_id: str) -> dict:
        last_action = get_last_undoable_action(session_id)
        if not last_action:
            from database import apply_cart_undo
            cart_undo = apply_cart_undo(session_id)
            if cart_undo and cart_undo.get("success"):
                return {
                    "success": True,
                    "message": cart_undo.get("message") or "Undid last cart change.",
                    "ui_event": {
                        "action": "refresh_shopping",
                        "toast": "Undone: Cart change ↩️"
                    }
                }
            return {"success": False, "message": "No recent actions to undo."}

        action_id = last_action["action_id"]
        prev_state = last_action["previous_state"]
        action_type = prev_state.get("action")

        if action_type == "delete_item":
            item_id = prev_state.get("item_id")
            if item_id:
                inventory_service.delete_item(session_id, item_id)
        elif action_type == "restore_item":
            item_data = prev_state.get("item_data")
            if item_data:
                inventory_service.add_item(
                    session_id=session_id,
                    name=item_data["name"],
                    category=item_data.get("category", "General"),
                    quantity=item_data.get("quantity", 1),
                    unit=item_data.get("unit", "pcs"),
                    expiry_date=item_data.get("expiry_date")
                )
        elif action_type == "unconsume_item":
            item_id = prev_state.get("item_id")
            if item_id:
                conn = get_db_connection()
                conn.execute("UPDATE inventory SET status = 'active', consumed_at = NULL WHERE id = ?", (item_id,))
                conn.commit()
                conn.close()

        mark_action_undone(action_id)

        return {
            "success": True,
            "message": "Sari pa, undo panniten! The action has been reverted.",
            "ui_event": {
                "action": "undo_completed",
                "reverted_action": last_action["tool_name"],
                "toast": f"↩️ Undone: {last_action['tool_name']}"
            }
        }

    # ----------------------------------------------------
    # SMART REPLENISHMENT CART HANDLERS
    # ----------------------------------------------------
    def _handle_get_replenishment_cart(self, args: dict, session_id: str) -> dict:
        from database import get_cart_items
        from services.replenishment_service import replenishment_service

        items = get_cart_items(session_id)
        budget = replenishment_service.get_budget_summary(session_id)

        if not items:
            return {
                "success": True,
                "message": "Your shopping cart is currently empty. Would you like me to check for items expiring soon?",
                "data": {"items": [], "budget": budget},
                "ui_event": {"action": "navigate_to", "url": "/cart", "toast": "Cart is empty 🛒"}
            }

        names = [f"{it['name']} ({it['quantity']} {it['unit']})" for it in items[:5]]
        auto_cnt = budget.get("auto_items_count", 0)
        tot_cost = budget.get("total_cost", 0.0)
        curr = budget.get("budget_currency", "₹")

        msg = f"Your cart has {len(items)} item(s) (estimated {curr}{tot_cost:.2f}): {', '.join(names)}."
        if auto_cnt > 0:
            msg += f" {auto_cnt} item(s) were automatically suggested for replenishment."

        return {
            "success": True,
            "message": msg,
            "data": {"items": items, "budget": budget},
            "ui_event": {"action": "navigate_to", "url": "/cart", "toast": f"Cart: {len(items)} items ({curr}{tot_cost:.2f})"}
        }

    def _handle_add_to_replenishment_cart(self, args: dict, session_id: str) -> dict:
        name = str(args.get("name") or "").strip()
        if not name:
            return {"success": False, "message": "Item name is required."}

        qty = float(args.get("quantity") or 1.0)
        unit = str(args.get("unit") or "pcs").strip()
        force = bool(args.get("force", False))

        from database import add_cart_item
        from services.replenishment_service import replenishment_service

        if not force:
            awareness = replenishment_service.check_pantry_awareness(session_id, name)
            if awareness.get("has_usable_stock"):
                return {
                    "success": True,
                    "pantry_warning": True,
                    "message": awareness["warning_message"],
                    "data": awareness,
                    "ui_event": {
                        "action": "pantry_awareness_warning",
                        "awareness": awareness,
                        "toast": f"⚠️ Already in kitchen: {name}"
                    }
                }

        new_item = add_cart_item(session_id, name, qty, unit, origin="manual")
        budget = replenishment_service.get_budget_summary(session_id)

        return {
            "success": True,
            "message": f"Added {qty} {unit} of {name} to your cart.",
            "data": new_item,
            "ui_event": {
                "action": "cart_updated",
                "item": new_item,
                "toast": f"Added {name} to Cart 🛒"
            }
        }

    def _handle_remove_from_cart(self, args: dict, session_id: str) -> dict:
        name = str(args.get("name") or "").strip().lower()
        from database import get_cart_items, remove_cart_item

        items = get_cart_items(session_id)
        target = next((it for it in items if name in it["name"].lower() or it["name"].lower() in name), None)

        if not target:
            return {"success": False, "message": f"Could not find '{args.get('name')}' in your cart."}

        remove_cart_item(session_id, target["id"], save_undo=True, description=f"Removed {target['name']} via voice")
        return {
            "success": True,
            "message": f"Removed {target['name']} from your cart. You can say 'undo' if that was a mistake.",
            "data": {"removed_id": target["id"], "removed_name": target["name"]},
            "ui_event": {
                "action": "cart_updated",
                "toast": f"Removed {target['name']} from Cart 🛒"
            }
        }

    def _handle_explain_cart_replacements(self, args: dict, session_id: str) -> dict:
        from database import get_cart_items

        items = get_cart_items(session_id)
        auto_items = [it for it in items if it.get("origin") == "auto_expiry"]

        if not auto_items:
            return {
                "success": True,
                "message": "You don't have any automatic replacement suggestions in your cart right now. All items are fresh!",
                "data": {"auto_items": []}
            }

        target_name = (args.get("item_name") or "").strip().lower()
        if target_name:
            matching = [it for it in auto_items if target_name in it["name"].lower()]
            if matching:
                it = matching[0]
                reason = it.get("reason") or "approaching expiry"
                return {
                    "success": True,
                    "message": f"I suggested replacing {it['name']} ({it['quantity']} {it['unit']}) because {reason}.",
                    "data": {"item": it}
                }

        explanations = [f"{it['name']} ({it.get('reason', 'expires soon')})" for it in auto_items[:4]]
        return {
            "success": True,
            "message": f"I suggested replacing {len(auto_items)} item(s) due to expiry: {'; '.join(explanations)}.",
            "data": {"auto_items": auto_items}
        }

    def _handle_explain_restock_removals(self, args: dict, session_id: str) -> dict:
        from database import get_last_cart_undo

        last_undo = get_last_cart_undo(session_id)
        if last_undo and "restock" in (last_undo.get("action_type") or ""):
            desc = last_undo.get("description", "A replacement was removed after restocking.")
            return {
                "success": True,
                "message": f"Yes! {desc}. If you want to put it back in your cart, just say 'undo'.",
                "data": last_undo
            }

        return {
            "success": True,
            "message": "No replacement suggestions have been removed recently from restocking.",
            "data": None
        }

    def _handle_get_cart_budget_status(self, args: dict, session_id: str) -> dict:
        from services.replenishment_service import replenishment_service

        budget = replenishment_service.get_budget_summary(session_id)
        return {
            "success": True,
            "message": budget.get("status_message"),
            "data": budget,
            "ui_event": {
                "action": "navigate_to",
                "url": "/cart",
                "toast": f"Budget: {budget.get('status_message')}"
            }
        }

    def _handle_undo_cart_change(self, args: dict, session_id: str) -> dict:
        from database import apply_cart_undo

        res = apply_cart_undo(session_id)
        if not res.get("success"):
            return {"success": False, "message": "Nothing to undo in your cart."}

        return {
            "success": True,
            "message": res.get("message"),
            "data": res,
            "ui_event": {
                "action": "cart_updated",
                "toast": f"↩️ Cart change restored!"
            }
        }

    # ----------------------------------------------------
    # KITCHEN APPLIANCE COMPLAINTS & MAINTENANCE HANDLERS
    # ----------------------------------------------------
    def _handle_add_complaint(self, args: dict, session_id: str) -> dict:
        from database import add_complaint
        text = str(args.get("complaint_text") or args.get("text") or "").strip()
        if not text:
            return {"success": False, "message": "Please provide the complaint or issue details."}

        appliance = args.get("appliance")
        urgency = args.get("urgency", "normal")
        rec = add_complaint(session_id, text, appliance=appliance, urgency=urgency)

        app_name = rec.get("appliance") or "Kitchen Appliance"
        return {
            "success": True,
            "message": f"Recorded complaint #{rec['id']} for {app_name}: '{text}'.",
            "data": rec,
            "ui_event": {
                "action": "complaint_added",
                "complaint": rec,
                "toast": f"⚠️ Logged Complaint: {app_name}"
            }
        }

    def _handle_get_complaints(self, args: dict, session_id: str) -> dict:
        from database import get_complaints
        status = args.get("status")
        complaints = get_complaints(session_id, status=status)
        if not complaints:
            return {
                "success": True,
                "message": "You have no active kitchen appliance complaints.",
                "data": {"complaints": [], "count": 0}
            }

        summaries = [f"#{c['id']} {c.get('appliance', 'Appliance')}: {c['complaint_text']} ({c.get('status', 'open')})" for c in complaints]
        return {
            "success": True,
            "message": f"You have {len(complaints)} recorded complaint(s): {'; '.join(summaries)}.",
            "data": {"complaints": complaints, "count": len(complaints)}
        }

    def _handle_resolve_complaint(self, args: dict, session_id: str) -> dict:
        from database import resolve_complaint
        c_id = args.get("complaint_id") or args.get("id")
        if not c_id:
            return {"success": False, "message": "Complaint ID is required."}

        ok = resolve_complaint(session_id, int(c_id))
        if ok:
            return {
                "success": True,
                "message": f"Complaint #{c_id} has been resolved.",
                "ui_event": {"action": "complaint_resolved", "id": int(c_id), "toast": f"Resolved complaint #{c_id} ✅"}
            }
        return {"success": False, "message": f"Could not find complaint #{c_id} to resolve."}

    # ----------------------------------------------------
    # EXTENDED KITCHEN HANDLERS (JARVIS UPGRADE)
    # ----------------------------------------------------
    def _handle_check_pantry_expiry(self, args: dict, session_id: str) -> dict:
        days = int(args.get("days") or args.get("days_threshold") or 3)
        use_first = inventory_service.get_use_first_items(session_id)
        urgent = use_first.get("urgent", [])
        expired = use_first.get("expired", [])
        upcoming = use_first.get("upcoming", [])

        items_summary = []
        for it in urgent:
            rem = it.get("days_left", 0)
            items_summary.append(f"{it['name']} ({rem} day{'s' if rem != 1 else ''} left)")

        msg = f"You have {len(urgent)} urgent item(s) expiring within {days} days"
        if items_summary:
            msg += f": {', '.join(items_summary)}."
        else:
            msg += ". All your pantry items are fresh!"

        if expired:
            msg += f" Note: {len(expired)} item(s) already expired."

        return {
            "success": True,
            "message": msg,
            "data": {
                "urgent_items": urgent,
                "urgent_count": len(urgent),
                "expired_items": expired,
                "expired_count": len(expired),
                "upcoming_items": upcoming,
                "expiring_soon": urgent
            },
            "ui_event": {
                "action": "pantry_expiry_checked",
                "urgent_count": len(urgent),
                "toast": f"Expiry check: {len(urgent)} expiring soon"
            }
        }

    def _handle_get_kitchen_insights(self, args: dict, session_id: str) -> dict:
        stats = inventory_service.get_stats(session_id)
        use_first = inventory_service.get_use_first_items(session_id)
        urgent = use_first.get("urgent", [])
        expired = use_first.get("expired", [])
        total_items = stats.get("total_items", 0)
        at_risk = len(urgent) + len(expired)
        fresh_pct = 100 if total_items == 0 else max(10, int(((total_items - at_risk) / max(1, total_items)) * 100))

        from services.recipe_service import recipe_service
        matched_recipes = recipe_service.match_recipes_for_user(session_id)
        possible_meals = sum(1 for r in matched_recipes if r.get("can_cook_now") or r.get("match_percentage", 0) >= 50)

        waste_risk = "Low" if len(urgent) <= 2 else ("Medium" if len(urgent) <= 4 else "High")
        msg = f"Kitchen Status: {total_items} items in pantry, {fresh_pct}% freshness score. {len(urgent)} expiring soon, {possible_meals} meals possible. Food waste risk is {waste_risk}."

        return {
            "success": True,
            "message": msg,
            "data": {
                "total_items": total_items,
                "health_score": fresh_pct,
                "freshness_pct": fresh_pct,
                "urgent_count": len(urgent),
                "expiring_count": len(urgent),
                "expired_count": len(expired),
                "possible_meals": possible_meals,
                "waste_risk": waste_risk
            },
            "ui_event": {
                "action": "kitchen_insights_summary",
                "freshness_pct": fresh_pct,
                "toast": f"Insights: {fresh_pct}% Freshness"
            }
        }

    def _handle_filter_recipes_diet_allergies(self, args: dict, session_id: str) -> dict:
        profile = get_or_create_health_profile(session_id)
        diet_mode = (args.get("diet_mode") or args.get("dietary_preference") or profile.get("diet") or "vegetarian").lower()
        allergens = [a.lower() for a in (args.get("allergens") or args.get("exclude_allergens") or profile.get("allergies") or [])]

        all_matched = recipe_service.match_recipes_for_user(session_id)
        filtered = []

        meat_keywords = ["chicken", "mutton", "fish", "meat", "pork", "beef", "egg", "shrimp", "prawn", "seafood"]

        for r in all_matched:
            r_ings = [ing.get("name", "").lower() if isinstance(ing, dict) else str(ing).lower() for ing in (r.get("ingredients") or [])]
            r_name = r.get("name", "").lower()
            combined_text = " ".join(r_ings) + " " + r_name

            # Check diet compatibility
            if diet_mode in ["vegetarian", "veg"]:
                if any(k in combined_text for k in meat_keywords):
                    continue
            elif diet_mode in ["vegan"]:
                if any(k in combined_text for k in meat_keywords + ["milk", "curd", "paneer", "ghee", "butter", "cheese", "dairy"]):
                    continue

            # Check allergen conflicts
            has_allergen = False
            for alg in allergens:
                if alg in combined_text:
                    has_allergen = True
                    break
            if has_allergen:
                continue

            r_copy = dict(r)
            r_copy["diet"] = diet_mode
            filtered.append(r_copy)

        top_names = [f"{r['name']} ({r.get('match_percentage', 0)}%)" for r in filtered[:3]]
        msg = f"Found {len(filtered)} recipe(s) matching your {diet_mode} preference with zero allergen conflicts: {', '.join(top_names)}."

        return {
            "success": True,
            "message": msg,
            "data": {
                "recipes": filtered,
                "count": len(filtered),
                "diet_mode": diet_mode,
                "allergens_checked": allergens
            },
            "ui_event": {
                "action": "recipes_filtered",
                "count": len(filtered),
                "toast": f"Filtered: {len(filtered)} safe recipes"
            }
        }

    def _handle_calculate_ingredient_quantities(self, args: dict, session_id: str) -> dict:
        r_id = args.get("recipe_id")
        r_name = str(args.get("recipe_name") or "").strip().lower()
        target_servings = float(args.get("target_servings") or 4.0)
        base_servings = float(args.get("base_servings") or 2.0)
        input_ingredients = args.get("ingredients")

        if input_ingredients and isinstance(input_ingredients, list):
            scale_ratio = target_servings / max(1.0, base_servings)
            scaled = []
            for ing in input_ingredients:
                raw_qty = float(ing.get("quantity") or 1.0)
                scaled.append({
                    "name": ing.get("name"),
                    "quantity": raw_qty * scale_ratio,
                    "unit": ing.get("unit", "")
                })
            return {
                "success": True,
                "message": f"Scaled ingredients for {int(target_servings)} servings by {scale_ratio}x.",
                "data": {
                    "scale_factor": scale_ratio,
                    "scale_ratio": scale_ratio,
                    "target_servings": target_servings,
                    "base_servings": base_servings,
                    "scaled_ingredients": scaled
                }
            }

        all_recipes = recipe_service.get_all_recipes(family_id=session_id)
        target_recipe = None
        if r_id:
            target_recipe = next((r for r in all_recipes if r["id"] == int(r_id)), None)
        elif r_name:
            target_recipe = next((r for r in all_recipes if r_name in r["name"].lower() or r["name"].lower() in r_name), None)

        if not target_recipe and all_recipes:
            target_recipe = all_recipes[0]

        if not target_recipe:
            return {"success": False, "message": "Recipe not found to calculate quantities."}

        base_servings = float(target_recipe.get("serves") or base_servings or 4.0)
        scale_ratio = target_servings / max(1.0, base_servings)

        scaled_ingredients = []
        for ing in (target_recipe.get("ingredients") or []):
            ing_dict = dict(ing) if isinstance(ing, dict) else {"name": str(ing), "quantity": "1"}
            raw_qty = str(ing_dict.get("quantity") or "1")
            
            # Simple numeric scaling if starts with number
            import re
            m = re.match(r"^(\d+(?:\.\d+)?)\s*(.*)$", raw_qty.strip())
            if m:
                num = float(m.group(1)) * scale_ratio
                unit_part = m.group(2)
                display_qty = f"{round(num, 1) if num != int(num) else int(num)} {unit_part}".strip()
            else:
                display_qty = f"{raw_qty} (scaled for {target_servings} serves)"
            ing_dict["scaled_quantity"] = display_qty
            scaled_ingredients.append(ing_dict)

        msg = f"Scaled {target_recipe['name']} from {int(base_servings)} to {int(target_servings)} servings."

        return {
            "success": True,
            "message": msg,
            "data": {
                "recipe_name": target_recipe["name"],
                "scale_factor": scale_ratio,
                "scale_ratio": scale_ratio,
                "target_servings": target_servings,
                "base_servings": base_servings,
                "scaled_ingredients": scaled_ingredients
            },
            "ui_event": {
                "action": "quantities_scaled",
                "recipe_name": target_recipe["name"],
                "servings": target_servings,
                "toast": f"Scaled {target_recipe['name']} to {int(target_servings)} serves"
            }
        }

    def _handle_manage_family_recipes(self, args: dict, session_id: str) -> dict:
        action = (args.get("action") or "list").lower()
        query = str(args.get("query") or "").strip().lower()
        source_person = str(args.get("source_person") or "").strip()

        from database import get_family_recipes
        recipes = get_family_recipes(session_id)

        if source_person:
            recipes = [r for r in recipes if source_person.lower() in (r.get("source_person") or "").lower()]

        if query:
            recipes = [r for r in recipes if query in (r.get("recipe_name") or r.get("title") or "").lower()]

        summaries = [f"{r.get('recipe_name', r.get('title'))} (by {r.get('source_person', 'Amma')})" for r in recipes[:5]]
        msg = f"Found {len(recipes)} family recipe(s)" + (f": {', '.join(summaries)}." if summaries else ".")

        return {
            "success": True,
            "message": msg,
            "data": {"recipes": recipes, "count": len(recipes)},
            "ui_event": {
                "action": "navigate_to",
                "url": "/recipes",
                "toast": f"Family Recipes: {len(recipes)} found"
            }
        }

    def _handle_recommend_food_rescue(self, args: dict, session_id: str) -> dict:
        target_ing = args.get("ingredient") or args.get("ingredient_name")
        user_items = inventory_service.get_inventory(session_id)
        focus_id = None
        if target_ing and user_items:
            for it in user_items:
                if target_ing.lower() in it["name"].lower():
                    focus_id = it["id"]
                    break

        try:
            rescued = recipe_service.generate_pantry_rescue_recipe(session_id, focus_item_id=focus_id)
            r_name = rescued.get("name") or rescued.get("recipe_name") or f"Rescue {target_ing or 'Pantry'}"
            suggestions = [rescued]
            recipe_id = rescued.get("id", 1)
        except Exception:
            r_name = f"Quick Stir-Fry with {target_ing or 'Pantry Items'}"
            recipe_id = 999
            suggestions = [{
                "id": recipe_id,
                "name": r_name,
                "recipe_name": r_name,
                "description": f"Zero-waste recipe using {target_ing or 'expiring ingredients'}.",
                "servings": 2,
                "cooking_time_minutes": 15
            }]

        msg = f"Here is an instant food rescue recipe: {r_name} to use up items before expiry!"

        return {
            "success": True,
            "message": msg,
            "data": {
                "recipe": suggestions[0],
                "suggestions": suggestions,
                "ingredient": target_ing
            },
            "ui_event": {
                "action": "navigate_to",
                "url": f"/recipe/{recipe_id}",
                "toast": f"🌱 Food Rescue: {r_name}"
            }
        }

# Global singleton
jarvis_action_service = JarvisActionService()

