"""
Kitchen Mate v2 — Smart Replenishment Cart Routes
Provides RESTful APIs for Smart Replenishment Cart, Budget Protector,
Pantry Awareness checks, settings, and undo actions.
"""

from flask import Blueprint, request, jsonify, session
from database import (
    get_cart_items,
    add_cart_item,
    update_cart_item,
    remove_cart_item,
    clear_cart,
    toggle_shopping_item,
    get_cart_settings,
    update_cart_settings,
    get_last_cart_undo,
    apply_cart_undo,
    ensure_user_session,
    get_db_connection
)
from services.replenishment_service import replenishment_service
from services.event_manager import event_manager

cart_bp = Blueprint("cart_bp", __name__)

@cart_bp.route("/api/cart", methods=["GET"])
def get_cart():
    """Returns complete smart replenishment cart, budget protector calculations, settings, and undo status."""
    session_id = session.get("session_id")
    if not session_id:
        return jsonify({"items": [], "budget": {}, "settings": {}, "can_undo": False})

    ensure_user_session(session_id)

    items = get_cart_items(session_id)
    budget = replenishment_service.get_budget_summary(session_id)
    settings = get_cart_settings(session_id)
    last_undo = get_last_cart_undo(session_id)

    return jsonify({
        "items": items,
        "budget": budget,
        "settings": settings,
        "can_undo": bool(last_undo),
        "last_undo_description": last_undo.get("description") if last_undo else None
    })

@cart_bp.route("/api/cart", methods=["POST"])
def add_to_cart():
    """
    Adds an item to the shopping cart.
    If usable matching stock exists in pantry and 'force' is not true,
    returns a pantry-awareness warning with suggested choices.
    """
    session_id = session.get("session_id")
    if not session_id:
        return jsonify({"error": "Session missing"}), 400

    ensure_user_session(session_id)
    data = request.get_json(silent=True) or {}

    name = str(data.get("name") or "").strip()
    if not name or len(name) > 150:
        return jsonify({"error": "Item name is required (max 150 characters)"}), 400

    try:
        quantity = float(data.get("quantity") if data.get("quantity") is not None else 1.0)
    except (ValueError, TypeError):
        return jsonify({"error": "Quantity must be a valid number"}), 400

    if quantity <= 0 or quantity > 100000:
        return jsonify({"error": "Quantity must be greater than zero and within reasonable limits"}), 400

    unit = str(data.get("unit") or "pcs").strip()[:20]
    
    price = None
    if data.get("price") is not None:
        try:
            p_val = float(data.get("price"))
            if p_val < 0 or p_val > 1000000:
                return jsonify({"error": "Price cannot be negative or exceed reasonable limits"}), 400
            price = p_val
        except (ValueError, TypeError):
            return jsonify({"error": "Price must be a valid number"}), 400

    price_type = "verified" if price and price > 0 else "unknown"
    force = bool(data.get("force", False))

    # Check pantry awareness before adding if not explicitly forced
    if not force:
        awareness = replenishment_service.check_pantry_awareness(session_id, name)
        if awareness.get("has_usable_stock"):
            return jsonify({
                "pantry_warning": True,
                "message": awareness["warning_message"],
                "awareness": awareness,
                "pending_item": {
                    "name": name,
                    "quantity": quantity,
                    "unit": unit,
                    "price": price
                }
            }), 200

    # Add item to cart
    new_item = add_cart_item(
        session_id=session_id,
        name=name,
        quantity=quantity,
        unit=unit,
        origin="manual",
        estimated_price=price,
        price_type=price_type
    )

    budget = replenishment_service.get_budget_summary(session_id)

    event_manager.broadcast_to_session(session_id, "cart.updated", {
        "action": "item_added",
        "item": new_item,
        "budget": budget
    })

    return jsonify({
        "success": True,
        "item": new_item,
        "budget": budget,
        "message": f"Added {quantity} {unit} of {name} to your cart."
    }), 201

@cart_bp.route("/api/cart/<int:item_id>", methods=["PUT"])
def update_cart(item_id):
    """Updates cart item quantity, unit, price, checked state, or confirmation."""
    session_id = session.get("session_id")
    if not session_id:
        return jsonify({"error": "Session missing"}), 400

    data = request.get_json(silent=True) or {}

    if "name" in data:
        n_val = str(data["name"]).strip()
        if not n_val or len(n_val) > 150:
            return jsonify({"error": "Item name cannot be empty"}), 400
        data["name"] = n_val

    if "quantity" in data and data["quantity"] is not None:
        try:
            q_val = float(data["quantity"])
            if q_val <= 0 or q_val > 100000:
                return jsonify({"error": "Quantity must be greater than zero"}), 400
            data["quantity"] = q_val
        except (ValueError, TypeError):
            return jsonify({"error": "Quantity must be a valid number"}), 400

    if "estimated_price" in data and data["estimated_price"] is not None:
        try:
            ep_val = float(data["estimated_price"])
            if ep_val < 0 or ep_val > 1000000:
                return jsonify({"error": "Price cannot be negative"}), 400
            data["estimated_price"] = ep_val
        except (ValueError, TypeError):
            return jsonify({"error": "Price must be a valid number"}), 400

    updated = update_cart_item(session_id, item_id, **data)
    if not updated:
        return jsonify({"error": "Item not found"}), 404

    budget = replenishment_service.get_budget_summary(session_id)

    event_manager.broadcast_to_session(session_id, "cart.updated", {
        "action": "item_updated",
        "item": updated,
        "budget": budget
    })

    return jsonify({"success": True, "item": updated, "budget": budget})

@cart_bp.route("/api/cart/<int:item_id>/toggle", methods=["POST"])
def toggle_cart_item(item_id):
    """Toggles item checked status."""
    session_id = session.get("session_id")
    if not session_id:
        return jsonify({"error": "Session missing"}), 400

    ok = toggle_shopping_item(session_id, item_id)
    if not ok:
        return jsonify({"error": "Item not found"}), 404

    return jsonify({"success": True})

@cart_bp.route("/api/cart/<int:item_id>", methods=["DELETE"])
def delete_cart_item(item_id):
    """Removes an item from cart with undo tracking."""
    session_id = session.get("session_id")
    if not session_id:
        return jsonify({"error": "Session missing"}), 400

    ok = remove_cart_item(session_id, item_id, save_undo=True)
    if not ok:
        return jsonify({"error": "Item not found"}), 404

    budget = replenishment_service.get_budget_summary(session_id)
    last_undo = get_last_cart_undo(session_id)

    event_manager.broadcast_to_session(session_id, "cart.updated", {
        "action": "item_deleted",
        "item_id": item_id,
        "budget": budget
    })

    return jsonify({
        "success": True,
        "id": item_id,
        "budget": budget,
        "can_undo": bool(last_undo),
        "message": "Item removed from cart."
    })

@cart_bp.route("/api/cart/clear", methods=["POST"])
def clear_all_cart():
    """Clears all shopping cart items with complete undo support."""
    session_id = session.get("session_id")
    if not session_id:
        return jsonify({"error": "Session missing"}), 400

    clear_cart(session_id, save_undo=True)
    budget = replenishment_service.get_budget_summary(session_id)

    event_manager.broadcast_to_session(session_id, "cart.updated", {
        "action": "cart_cleared",
        "budget": budget
    })

    return jsonify({"success": True, "can_undo": True, "message": "Cart cleared."})

@cart_bp.route("/api/cart/undo", methods=["POST"])
def undo_cart_action():
    """Restores the most recently removed or modified cart state."""
    session_id = session.get("session_id")
    if not session_id:
        return jsonify({"error": "Session missing"}), 400

    res = apply_cart_undo(session_id)
    if not res.get("success"):
        return jsonify(res), 400

    items = get_cart_items(session_id)
    budget = replenishment_service.get_budget_summary(session_id)

    event_manager.broadcast_to_session(session_id, "cart.updated", {
        "action": "undo_applied",
        "budget": budget
    })

    return jsonify({
        "success": True,
        "message": res.get("message"),
        "items": items,
        "budget": budget
    })

@cart_bp.route("/api/cart/settings", methods=["GET"])
def get_settings():
    """Retrieves user replenishment cart and budget preferences."""
    session_id = session.get("session_id")
    if not session_id:
        return jsonify({"auto_replenish_enabled": True, "threshold_days": 1, "budget_limit": 0.0, "budget_currency": "₹"})

    return jsonify(get_cart_settings(session_id))

@cart_bp.route("/api/cart/settings", methods=["PUT"])
def update_settings():
    """Updates user replenishment threshold, auto-replenish toggle, and budget limit."""
    session_id = session.get("session_id")
    if not session_id:
        return jsonify({"error": "Session missing"}), 400

    data = request.get_json(silent=True) or {}
    auto_rep = data.get("auto_replenish_enabled")
    thresh = data.get("threshold_days")
    budget = data.get("budget_limit")
    curr = data.get("budget_currency")

    update_cart_settings(
        session_id=session_id,
        auto_replenish_enabled=auto_rep,
        threshold_days=int(thresh) if thresh is not None else None,
        budget_limit=float(budget) if budget is not None else None,
        budget_currency=curr
    )

    updated_settings = get_cart_settings(session_id)
    budget_summary = replenishment_service.get_budget_summary(session_id)

    return jsonify({
        "success": True,
        "settings": updated_settings,
        "budget": budget_summary,
        "message": "Cart settings saved."
    })

@cart_bp.route("/api/cart/check-pantry", methods=["POST"])
def check_pantry_awareness_endpoint():
    """Explicitly checks if an ingredient already exists in usable quantity."""
    session_id = session.get("session_id")
    if not session_id:
        return jsonify({"has_usable_stock": False})

    data = request.get_json(silent=True) or {}
    name = str(data.get("name") or "").strip()
    return jsonify(replenishment_service.check_pantry_awareness(session_id, name))

@cart_bp.route("/api/cart/run-auto-replenish", methods=["POST"])
def run_auto_replenish():
    """Manually triggers an immediate scan for items meeting the replenishment threshold."""
    session_id = session.get("session_id")
    if not session_id:
        return jsonify({"added": [], "count": 0})

    added = replenishment_service.check_and_add_expiry_replacements(session_id)
    return jsonify({
        "success": True,
        "added": added,
        "count": len(added),
        "message": f"Evaluated pantry items. {len(added)} replacement(s) suggested."
    })

@cart_bp.route("/api/cart/count", methods=["GET"])
def get_cart_count():
    """Returns number of active unchecked items in shopping cart for navbar badge."""
    session_id = session.get("session_id")
    if not session_id:
        return jsonify({"count": 0})
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("SELECT COUNT(*) FROM shopping_list WHERE session_id = ? AND is_checked = 0", (session_id,))
    count = cursor.fetchone()[0] or 0
    conn.close()
    return jsonify({"count": count})

@cart_bp.route("/api/cart/quick-add", methods=["POST"])
def quick_add_to_cart():
    """Quickly adds an inventory item to the smart replenishment cart."""
    session_id = session.get("session_id")
    if not session_id:
        return jsonify({"error": "Session missing"}), 400

    ensure_user_session(session_id)
    data = request.get_json(silent=True) or {}
    name = str(data.get("name") or "").strip()
    if not name:
        return jsonify({"error": "Item name is required"}), 400

    inventory_id = data.get("inventory_id")
    qty = float(data.get("quantity") or 1.0)
    unit = str(data.get("unit") or "pcs").strip()
    category = str(data.get("category") or "General").strip()
    reason = str(data.get("reason") or f"Replenishment for {name}").strip()

    new_item = add_cart_item(
        session_id=session_id,
        name=name,
        quantity=qty,
        unit=unit,
        origin="auto_expiry",
        reason=reason,
        source_inventory_id=inventory_id,
        category=category
    )

    event_manager.broadcast_to_session(session_id, "cart.item_added", {
        "item": new_item,
        "reason": reason,
        "toast": f"🛒 Added {name} to Smart Cart"
    })

    return jsonify({"success": True, "item": new_item})
