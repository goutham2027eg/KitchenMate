"""
Kitchen Mate v2 — Smart Replenishment Cart Service
Connects pantry inventory, expiry tracking, shopping cart, grocery budget,
and Maya into one unified, production-grade workflow.

Features:
- Configurable expiry threshold (default 1 day before expiry)
- Safe handling of missing/unknown expiry dates (never invents dates)
- Distinction between approaching expiry and already expired
- Quantity-aware replenishment and partial restocking synchronization
- Name normalization and barcode matching
- Preservation of manual shopping items
- Ambiguity detection and confirmation
- Pantry awareness & duplicate purchase warnings
- Budget Protector with verified vs estimated price distinction
- Full undo support for automatic cart modifications
"""

import re
from datetime import datetime, date, timedelta
from typing import List, Dict, Any, Optional, Tuple
from database import (
    get_db_connection,
    get_cart_settings,
    update_cart_settings,
    get_cart_items,
    add_cart_item,
    update_cart_item,
    remove_cart_item,
    save_cart_undo,
    get_last_cart_undo,
    apply_cart_undo,
    estimate_product_price
)
from services.event_manager import event_manager


def normalize_food_name(name: str) -> str:
    """
    Normalizes product name for robust matching:
    lowercased, stripped of common measurement/packaging tokens and punctuation.
    """
    if not name:
        return ""
    s = name.lower().strip()
    # Remove punctuation
    s = re.sub(r"[^\w\s]", " ", s)
    # Remove packaging / descriptor tokens
    noise_words = {
        "fresh", "organic", "pack", "packet", "packets", "box", "boxes",
        "bottle", "bottles", "pouch", "pouches", "pure", "premium", "toned",
        "full", "cream", "pasteurised", "pasteurized", "shudh", "chakki",
        "kg", "g", "gm", "gms", "l", "ltr", "ml", "pcs", "piece", "pieces"
    }
    tokens = [w for w in s.split() if w not in noise_words and not w.isdigit()]
    return " ".join(tokens) if tokens else s


def calculate_name_similarity(name1: str, name2: str) -> float:
    """
    Calculates token-based Jaccard / substring similarity between two product names.
    Returns score between 0.0 and 1.0.
    """
    n1 = normalize_food_name(name1)
    n2 = normalize_food_name(name2)
    if not n1 or not n2:
        return 0.0
    if n1 == n2:
        return 1.0
    if n1 in n2 or n2 in n1:
        return 0.9

    tokens1 = set(n1.split())
    tokens2 = set(n2.split())
    if not tokens1 or not tokens2:
        return 0.0

    intersection = tokens1.intersection(tokens2)
    union = tokens1.union(tokens2)
    jaccard = len(intersection) / len(union) if union else 0.0

    # Boost if primary token matches (e.g. 'milk' in both 'amul milk' and 'mother dairy milk')
    if intersection:
        return max(jaccard, 0.75)
    return jaccard


class ReplenishmentService:
    """Core business logic engine for Smart Replenishment Cart."""

    @classmethod
    def check_and_add_expiry_replacements(cls, session_id: Optional[str] = None) -> List[Dict[str, Any]]:
        """
        Scans inventory for active items reaching the user-configured expiry threshold.
        Idempotently adds eligible replacement suggestions to the smart replenishment cart.
        If session_id is None, processes all active user sessions.
        """
        conn = get_db_connection()
        cursor = conn.cursor()

        if session_id:
            sessions = [session_id]
        else:
            cursor.execute("SELECT DISTINCT session_id FROM users")
            sessions = [r["session_id"] for r in cursor.fetchall()]

        conn.close()

        all_added = []
        for sid in sessions:
            added = cls._process_session_expiry_replacements(sid)
            all_added.extend(added)

        return all_added

    @classmethod
    def _process_session_expiry_replacements(cls, session_id: str) -> List[Dict[str, Any]]:
        """Evaluates and adds replacements for a single user session."""
        settings = get_cart_settings(session_id)
        if not settings.get("auto_replenish_enabled", True):
            return []

        threshold_days = int(settings.get("threshold_days", 1))
        today = date.today()

        conn = get_db_connection()
        cursor = conn.cursor()

        # Query all active inventory items for this session
        cursor.execute("""
            SELECT id, session_id, name, category, quantity, unit, expiry_date, date_type, cost
            FROM inventory
            WHERE session_id = ? AND status = 'active'
        """, (session_id,))
        active_items = [dict(r) for r in cursor.fetchall()]

        # Query existing cart items to prevent duplicates
        cursor.execute("""
            SELECT id, name, origin, source_inventory_id, is_checked, quantity, unit
            FROM shopping_list
            WHERE session_id = ?
        """, (session_id,))
        existing_cart_items = [dict(r) for r in cursor.fetchall()]
        conn.close()

        added_for_session = []

        for item in active_items:
            exp_str = item.get("expiry_date")
            # 1. Never invent or guess missing/unknown expiry dates
            if not exp_str or str(exp_str).strip().lower() in ["none", "null", "", "unknown"]:
                continue

            try:
                exp_date = datetime.strptime(str(exp_str).strip(), "%Y-%m-%d").date()
            except ValueError:
                continue

            days_left = (exp_date - today).days

            # 2. Check threshold: if confirmed expiry is more than threshold days away, skip
            if days_left > threshold_days:
                continue

            # 3. Check for existing replacement in cart for this specific inventory item or same product
            item_norm = normalize_food_name(item["name"])
            already_in_cart = False
            for cart_it in existing_cart_items:
                # Check source_inventory_id match
                if cart_it.get("source_inventory_id") == item["id"] and cart_it.get("is_checked") == 0:
                    already_in_cart = True
                    break
                # Check name match if both are auto replacements
                if cart_it.get("origin") == "auto_expiry" and cart_it.get("is_checked") == 0:
                    if normalize_food_name(cart_it["name"]) == item_norm:
                        already_in_cart = True
                        break

            if already_in_cart:
                continue

            # 4. Formulate clear, honest explanation distinguishing approaching vs expired
            item_name = item["name"]
            qty = float(item.get("quantity") or 1.0)
            unit = item.get("unit") or "pcs"

            if days_left < 0:
                # Already expired: never recommend consuming expired stock
                reason = f"{item_name} expired {abs(days_left)}d ago — safe replacement suggested (do not consume expired stock)"
            elif days_left == 0:
                reason = f"{item_name} expires today ({exp_date.strftime('%d %b')}) — replacement suggested"
            elif days_left == 1:
                reason = f"{item_name} expires tomorrow ({exp_date.strftime('%d %b')}) — replacement suggested"
            else:
                reason = f"{item_name} expires in {days_left} days ({exp_date.strftime('%d %b')}) — replacement suggested"

            # 5. Price estimation
            cost_val = float(item.get("cost") or 0.0)
            if cost_val > 0:
                est_price = cost_val
                p_type = "verified"
            else:
                est_price, p_type = estimate_product_price(item_name, qty, unit)

            # 6. Add replacement item to cart with origin = 'auto_expiry'
            new_cart_row = add_cart_item(
                session_id=session_id,
                name=item_name,
                quantity=qty,
                unit=unit,
                origin="auto_expiry",
                reason=reason,
                source_inventory_id=item["id"],
                estimated_price=est_price,
                price_type=p_type,
                is_confirmed=1,
                category=item.get("category", "General")
            )

            existing_cart_items.append(new_cart_row)
            added_for_session.append(new_cart_row)

            # 7. Broadcast SSE real-time event to user's connected browsers
            event_manager.broadcast_to_session(session_id, "cart.item_added", {
                "item": new_cart_row,
                "reason": reason,
                "toast": f"🛒 Added replacement for {item_name} ({reason})"
            })

        return added_for_session

    @classmethod
    def sync_cart_on_restock(cls, session_id: str, new_inventory_item: Dict[str, Any]) -> Dict[str, Any]:
        """
        Synchronizes shopping cart when a newly purchased product is added to inventory.
        Matches only automatically generated replacement entries.
        Preserves manual items.
        Handles quantity-aware partial restocking and supports undo.
        """
        if not new_inventory_item or not session_id:
            return {"matched": False, "message": "No inventory item provided"}

        new_name = str(new_inventory_item.get("name") or "").strip()
        new_barcode = new_inventory_item.get("barcode")
        restock_qty = float(new_inventory_item.get("quantity") or 1.0)
        new_unit = new_inventory_item.get("unit") or "pcs"

        cart_items = get_cart_items(session_id)
        auto_replacements = [it for it in cart_items if it.get("origin") == "auto_expiry" and it.get("is_checked") == 0]

        if not auto_replacements:
            return {"matched": False, "message": "No auto-replacements in cart"}

        best_match = None
        best_score = 0.0
        ambiguous_matches = []

        # 1. Check exact barcode match first
        if new_barcode:
            for item in auto_replacements:
                if item.get("barcode") and str(item["barcode"]).strip() == str(new_barcode).strip():
                    best_match = item
                    best_score = 1.0
                    break

        # 2. Check name similarity if no barcode match
        if not best_match:
            for item in auto_replacements:
                score = calculate_name_similarity(new_name, item["name"])
                if score >= 0.75:
                    if score > best_score:
                        best_score = score
                        best_match = item
                elif 0.45 <= score < 0.75:
                    ambiguous_matches.append(item)

        # 3. Handle Ambiguous Match: Ask user to confirm rather than silently removing
        if not best_match and ambiguous_matches:
            target = ambiguous_matches[0]
            # Flag item as unconfirmed pending user review
            update_cart_item(session_id, target["id"], is_confirmed=0, reason=f"Restocked {new_name}? Confirm removal")
            msg = f"You added {new_name} to your pantry. Did you restock {target['name']}? Please confirm to remove it from your cart."
            event_manager.broadcast_to_session(session_id, "cart.ambiguity_detected", {
                "cart_item": target,
                "new_item": new_inventory_item,
                "message": msg
            })
            return {
                "matched": True,
                "ambiguous": True,
                "target_cart_item": target,
                "message": msg
            }

        if not best_match:
            return {"matched": False, "message": "No matching auto-replacement in cart"}

        cart_id = best_match["id"]
        cart_name = best_match["name"]
        cart_qty = float(best_match.get("quantity") or 1.0)
        cart_unit = best_match.get("unit") or "pcs"

        # 4. Quantity-aware synchronization
        if restock_qty >= cart_qty:
            # Full Restocking: satisfaction complete
            remove_cart_item(
                session_id=session_id,
                item_id=cart_id,
                save_undo=True,
                description=f"Auto-removed replacement for {cart_name} after restocking {new_name} (+{restock_qty} {new_unit})"
            )
            msg = f"{new_name} added to your pantry. Its replacement suggestion has been removed from your shopping cart."
            event_manager.broadcast_to_session(session_id, "cart.sync_restocked", {
                "action": "removed",
                "removed_item_id": cart_id,
                "item_name": cart_name,
                "can_undo": True,
                "message": msg
            })
            return {
                "matched": True,
                "action": "removed",
                "removed_item": best_match,
                "can_undo": True,
                "message": msg
            }
        else:
            # Partial Restocking: reduce remaining replacement quantity
            remaining_qty = round(cart_qty - restock_qty, 2)
            updated_reason = f"Partially restocked (+{restock_qty} {new_unit}). Remaining replacement needed: {remaining_qty} {cart_unit}."
            
            # Save undo state for partial reduction
            save_cart_undo(
                session_id=session_id,
                action_type="auto_quantity_reduced",
                item_data=dict(best_match),
                description=f"Reduced {cart_name} in cart from {cart_qty} to {remaining_qty}"
            )

            updated_row = update_cart_item(
                session_id=session_id,
                item_id=cart_id,
                quantity=remaining_qty,
                reason=updated_reason
            )

            msg = f"Partially restocked {new_name} (+{restock_qty} {new_unit}). Replacement in cart reduced to {remaining_qty} {cart_unit}."
            event_manager.broadcast_to_session(session_id, "cart.sync_restocked", {
                "action": "quantity_reduced",
                "item": updated_row,
                "can_undo": True,
                "message": msg
            })
            return {
                "matched": True,
                "action": "quantity_reduced",
                "remaining_quantity": remaining_qty,
                "item": updated_row,
                "can_undo": True,
                "message": msg
            }

    @classmethod
    def check_pantry_awareness(cls, session_id: str, item_name: str) -> Dict[str, Any]:
        """
        Smart Inventory and Purchase Awareness:
        Before adding an item to the shopping cart, checks if matching usable stock
        already exists in the pantry. Warns user if purchase may be redundant.
        """
        from services.km_bridge_client import km_bridge_client
        if km_bridge_client.is_enabled():
            res = km_bridge_client.post(
                "/internal/km-bridge/cart/pantry-awareness",
                session_id,
                {"item_name": item_name},
            )
            if isinstance(res, dict) and "has_usable_stock" in res:
                return res
        if not item_name or not session_id:
            return {"has_usable_stock": False}

        conn = get_db_connection()
        cursor = conn.cursor()
        cursor.execute("""
            SELECT id, name, category, quantity, unit, expiry_date, status
            FROM inventory
            WHERE session_id = ? AND status = 'active'
        """, (session_id,))
        active_items = [dict(r) for r in cursor.fetchall()]
        conn.close()

        target_norm = normalize_food_name(item_name)
        today = date.today()

        matching_usable = []
        for it in active_items:
            sim = calculate_name_similarity(item_name, it["name"])
            if sim >= 0.75:
                exp_str = it.get("expiry_date")
                days_left = None
                is_expired = False
                if exp_str and str(exp_str).strip().lower() not in ["none", "null", "", "unknown"]:
                    try:
                        exp_d = datetime.strptime(str(exp_str).strip(), "%Y-%m-%d").date()
                        days_left = (exp_d - today).days
                        if days_left < 0:
                            is_expired = True
                    except ValueError:
                        pass

                # If item is not expired, it is usable
                if not is_expired:
                    it["days_left"] = days_left
                    matching_usable.append(it)

        if matching_usable:
            total_qty = sum(float(it.get("quantity") or 1.0) for it in matching_usable)
            first = matching_usable[0]
            unit = first.get("unit") or "pcs"
            exp_text = f" (expires in {first['days_left']}d)" if first.get("days_left") is not None else ""
            msg = f"You already have {total_qty} {unit} of {first['name']} in your kitchen{exp_text}. Would you like to use your existing stock before buying more?"
            return {
                "has_usable_stock": True,
                "matching_items": matching_usable,
                "total_quantity": total_qty,
                "unit": unit,
                "warning_message": msg,
                "suggested_actions": ["Keep in Cart", "Remove Item", "View Pantry"]
            }

        return {"has_usable_stock": False}

    @classmethod
    def get_budget_summary(cls, session_id: str) -> Dict[str, Any]:
        """
        Budget Protector:
        Calculates item-level prices, verified vs estimated breakdown,
        budget status bar, and budget limit warnings.
        """
        from services.km_bridge_client import km_bridge_client
        if km_bridge_client.is_enabled():
            res = km_bridge_client.get("/internal/km-bridge/cart/budget", session_id)
            if isinstance(res, dict) and "total_cost" in res:
                return res
        settings = get_cart_settings(session_id)
        cart_items = get_cart_items(session_id)

        budget_limit = float(settings.get("budget_limit", 0.0) or 0.0)
        currency = settings.get("budget_currency", "₹")

        total_cost = 0.0
        verified_cost = 0.0
        estimated_cost = 0.0
        unpriced_count = 0
        total_items_count = len(cart_items)
        auto_items_count = sum(1 for it in cart_items if it.get("origin") == "auto_expiry")
        manual_items_count = total_items_count - auto_items_count

        for it in cart_items:
            price = float(it.get("estimated_price") or 0.0)
            qty = float(it.get("quantity") or 1.0)
            ptype = it.get("price_type") or "unknown"

            if price > 0:
                item_total = price * qty
                total_cost += item_total
                if ptype == "verified":
                    verified_cost += item_total
                else:
                    estimated_cost += item_total
            else:
                unpriced_count += 1

        total_cost = round(total_cost, 2)
        verified_cost = round(verified_cost, 2)
        estimated_cost = round(estimated_cost, 2)

        is_over_budget = False
        over_budget_amount = 0.0
        budget_used_pct = 0.0

        if budget_limit > 0:
            budget_used_pct = round((total_cost / budget_limit) * 100, 1)
            if total_cost > budget_limit:
                is_over_budget = True
                over_budget_amount = round(total_cost - budget_limit, 2)

        if is_over_budget:
            status_text = "over_budget"
            status_message = f"Cart total ({currency}{total_cost:.2f}) exceeds your budget limit of {currency}{budget_limit:.2f} by {currency}{over_budget_amount:.2f}."
        elif budget_limit > 0 and budget_used_pct >= 85:
            status_text = "near_budget"
            status_message = f"Approaching budget limit ({currency}{total_cost:.2f} of {currency}{budget_limit:.2f} used)."
        elif budget_limit > 0:
            status_text = "within_budget"
            remaining = round(budget_limit - total_cost, 2)
            status_message = f"{currency}{remaining:.2f} remaining within your {currency}{budget_limit:.2f} budget."
        else:
            status_text = "no_budget_set"
            status_message = f"Estimated total: {currency}{total_cost:.2f}. Set a monthly budget to track grocery spending."

        return {
            "total_cost": total_cost,
            "verified_cost": verified_cost,
            "estimated_cost": estimated_cost,
            "unpriced_items_count": unpriced_count,
            "total_items_count": total_items_count,
            "auto_items_count": auto_items_count,
            "manual_items_count": manual_items_count,
            "budget_limit": budget_limit,
            "budget_currency": currency,
            "budget_used_percentage": budget_used_pct,
            "is_over_budget": is_over_budget,
            "over_budget_amount": over_budget_amount,
            "status_text": status_text,
            "status_message": status_message
        }


# Global singleton instance
replenishment_service = ReplenishmentService()
