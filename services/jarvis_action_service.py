"""
Kitchen Mate v2 — JARVIS Action Engine
Executes declared tools against backend SQLite database & services,
manages rate limiting, handles safety confirmations, supports undoable actions,
writes audit logs, and emits real-time SSE UI events to the browser.
"""

import time
import json
from datetime import datetime, timedelta
from typing import Dict, Any, Optional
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
        route_map = {
            "kitchen": "/kitchen",
            "pantry": "/kitchen",
            "use first": "/use-first",
            "use_first": "/use-first",
            "expiring": "/use-first",
            "rescue": "/food-rescue",
            "food rescue": "/food-rescue",
            "recipes": "/recipes",
            "family recipes": "/recipes",
            "record": "/recipe/record",
            "settings": "/settings",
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

# Global singleton
jarvis_action_service = JarvisActionService()
