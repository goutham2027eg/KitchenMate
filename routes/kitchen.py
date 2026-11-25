from datetime import datetime
from flask import Blueprint, request, jsonify, session
from services.inventory_service import inventory_service
from database import get_db_connection

kitchen_bp = Blueprint("kitchen_bp", __name__)

def validate_date_format(d_str: str) -> bool:
    """Validates YYYY-MM-DD date format safely."""
    if not d_str or str(d_str).strip().lower() in ["none", "null", "", "undefined"]:
        return True
    try:
        datetime.strptime(str(d_str).strip(), "%Y-%m-%d")
        return True
    except (ValueError, TypeError):
        return False

@kitchen_bp.route("/api/inventory", methods=["GET"])
def list_inventory():
    session_id = session.get("session_id")
    if not session_id:
        return jsonify([])
    category = request.args.get("category")
    status = request.args.get("status", "active")
    # Proactively check replenishment for items reaching threshold
    try:
        from services.replenishment_service import replenishment_service
        replenishment_service.check_and_add_expiry_replacements(session_id)
    except Exception:
        pass
    items = inventory_service.get_inventory(session_id, category=category, status=status)
    return jsonify(items)

@kitchen_bp.route("/api/inventory", methods=["POST"])
def add_inventory_item():
    session_id = session.get("session_id")
    if not session_id:
        return jsonify({"error": "Session missing"}), 400

    data = request.get_json(silent=True) or {}
    name = str(data.get("name", "")).strip()
    category = str(data.get("category", "General")).strip()[:50]
    unit = str(data.get("unit", "pcs")).strip()[:20]
    expiry_date = data.get("expiry_date")
    date_type = str(data.get("date_type", "expiry")).strip()
    expiry_confidence = str(data.get("expiry_confidence", "manual")).strip()
    expiry_source = str(data.get("expiry_source", "manual")).strip()
    purchase_date = data.get("purchase_date")
    store_name = str(data.get("store_name", "")).strip()[:100] if data.get("store_name") else None

    if not name or len(name) > 150:
        return jsonify({"error": "Product name is required (max 150 characters)"}), 400

    try:
        quantity = float(data.get("quantity", 1.0) if data.get("quantity") is not None else 1.0)
    except (ValueError, TypeError):
        return jsonify({"error": "Quantity must be a valid number"}), 400

    if quantity <= 0 or quantity > 100000:
        return jsonify({"error": "Quantity must be greater than zero and within reasonable limits"}), 400

    try:
        cost = float(data.get("cost", 0.0) if data.get("cost") is not None else 0.0)
    except (ValueError, TypeError):
        return jsonify({"error": "Cost must be a valid number"}), 400

    if cost < 0 or cost > 1000000:
        return jsonify({"error": "Cost cannot be negative or exceed reasonable limits"}), 400

    if expiry_date and not validate_date_format(expiry_date):
        return jsonify({"error": "Expiry date must be in YYYY-MM-DD format"}), 400

    if purchase_date and not validate_date_format(purchase_date):
        return jsonify({"error": "Purchase date must be in YYYY-MM-DD format"}), 400

    new_item = inventory_service.add_item(
        session_id=session_id,
        name=name,
        category=category,
        quantity=quantity,
        unit=unit,
        expiry_date=expiry_date,
        date_type=date_type,
        expiry_confidence=expiry_confidence,
        expiry_source=expiry_source,
        cost=cost,
        purchase_date=purchase_date,
        store_name=store_name
    )
    return jsonify(new_item), 201

@kitchen_bp.route("/api/inventory/<int:item_id>", methods=["PUT"])
def update_inventory_item(item_id):
    session_id = session.get("session_id")
    if not session_id:
        return jsonify({"error": "Session missing"}), 400

    data = request.get_json(silent=True) or {}

    if "name" in data:
        val_name = str(data["name"]).strip()
        if not val_name or len(val_name) > 150:
            return jsonify({"error": "Product name cannot be empty (max 150 chars)"}), 400
        data["name"] = val_name

    if "quantity" in data and data["quantity"] is not None:
        try:
            val_qty = float(data["quantity"])
            if val_qty <= 0 or val_qty > 100000:
                return jsonify({"error": "Quantity must be greater than zero"}), 400
            data["quantity"] = val_qty
        except (ValueError, TypeError):
            return jsonify({"error": "Quantity must be a valid number"}), 400

    if "cost" in data and data["cost"] is not None:
        try:
            val_cost = float(data["cost"])
            if val_cost < 0 or val_cost > 1000000:
                return jsonify({"error": "Cost cannot be negative"}), 400
            data["cost"] = val_cost
        except (ValueError, TypeError):
            return jsonify({"error": "Cost must be a valid number"}), 400

    if "expiry_date" in data and data["expiry_date"]:
        if not validate_date_format(data["expiry_date"]):
            return jsonify({"error": "Expiry date must be in YYYY-MM-DD format"}), 400

    if "purchase_date" in data and data["purchase_date"]:
        if not validate_date_format(data["purchase_date"]):
            return jsonify({"error": "Purchase date must be in YYYY-MM-DD format"}), 400

    updated = inventory_service.update_item(session_id, item_id, **data)
    if not updated:
        return jsonify({"error": "Item not found or update failed"}), 404
    return jsonify(updated)

@kitchen_bp.route("/api/inventory/<int:item_id>", methods=["DELETE"])
def delete_inventory_item(item_id):
    session_id = session.get("session_id")
    if not session_id:
        return jsonify({"error": "Session missing"}), 400

    success = inventory_service.delete_item(session_id, item_id)
    if not success:
        return jsonify({"error": "Item not found"}), 404
    return jsonify({"success": True, "id": item_id})

@kitchen_bp.route("/api/inventory/<int:item_id>/consume", methods=["POST"])
def consume_inventory_item(item_id):
    """Marks an item as consumed (Food Saved)."""
    session_id = session.get("session_id")
    if not session_id:
        return jsonify({"error": "Session missing"}), 400

    success = inventory_service.mark_item_consumed(session_id, item_id)
    if not success:
        return jsonify({"error": "Item not found"}), 404
    return jsonify({"success": True, "message": "Marked as consumed! Food saved."})

@kitchen_bp.route("/api/inventory/<int:item_id>/discard", methods=["POST"])
def discard_inventory_item(item_id):
    """Marks an item as discarded and logs to food waste history."""
    session_id = session.get("session_id")
    if not session_id:
        return jsonify({"error": "Session missing"}), 400

    data = request.get_json(silent=True) or {}
    reason = str(data.get("reason", "expired")).strip()
    cost = float(data.get("cost", 0.0) or 0.0)

    success = inventory_service.mark_item_discarded(session_id, item_id, reason=reason, cost=cost)
    if not success:
        return jsonify({"error": "Item not found"}), 404
    return jsonify({"success": True, "message": "Item marked as discarded and recorded in waste tracker."})

@kitchen_bp.route("/api/stats", methods=["GET"])
def get_stats():
    session_id = session.get("session_id")
    if not session_id:
        return jsonify({"total_items": 0, "expiring_soon": 0, "expired_items": 0, "food_saved": 0})
    stats = inventory_service.get_stats(session_id)
    return jsonify(stats)

@kitchen_bp.route("/api/stats/waste", methods=["GET"])
def get_waste_stats():
    """Phase 16: Returns food waste intelligence and frequently wasted items."""
    session_id = session.get("session_id")
    if not session_id:
        return jsonify([])

    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("""
        SELECT category, COUNT(*) as wasted_count, COALESCE(SUM(cost), 0.0) as total_loss
        FROM food_waste
        WHERE session_id = ?
        GROUP BY category
        ORDER BY wasted_count DESC
    """, (session_id,))
    category_summary = [dict(r) for r in cursor.fetchall()]

    cursor.execute("""
        SELECT item_name, category, quantity, unit, reason, cost, wasted_at
        FROM food_waste
        WHERE session_id = ?
        ORDER BY id DESC LIMIT 20
    """, (session_id,))
    recent_waste = [dict(r) for r in cursor.fetchall()]

    conn.close()
    return jsonify({
        "category_summary": category_summary,
        "recent_waste": recent_waste
    })

@kitchen_bp.route("/api/use-first", methods=["GET"])
def get_use_first():
    session_id = session.get("session_id")
    if not session_id:
        return jsonify({"urgent": [], "expired": [], "upcoming": [], "unknown": []})
    result = inventory_service.get_use_first_items(session_id)
    return jsonify(result)

@kitchen_bp.route("/api/kitchen/sidebar-data", methods=["GET"])
def get_kitchen_sidebar_data():
    """Phase 4: Returns structured data for My Kitchen right sidebar."""
    session_id = session.get("session_id")
    if not session_id:
        return jsonify({
            "summary": {"expiring_count": 0, "total_items": 0, "recipes_possible": 0, "freshness_score": 100},
            "suggestions": [],
            "recent_activity": [],
            "category_counts": {}
        })

    active_items = inventory_service.get_inventory(session_id, status="active")
    stats = inventory_service.get_stats(session_id)
    
    # Calculate recipes possible
    from services.recipe_service import recipe_service
    matched_recipes = recipe_service.match_recipes_for_user(session_id)
    recipes_possible = sum(1 for r in matched_recipes if r.get("can_cook_now") or r.get("match_percentage", 0) >= 50)
    
    # Freshness score (100 - % expiring/expired)
    total_active = len(active_items)
    expiring = stats.get("expiring_soon", 0) + stats.get("expired_items", 0)
    freshness_score = 100 if total_active == 0 else max(10, int(((total_active - expiring) / total_active) * 100))

    # Category counts
    category_counts = {}
    for it in active_items:
        cat = it.get("category") or "General"
        category_counts[cat] = category_counts.get(cat, 0) + 1

    # Smart AI suggestions based on current inventory items
    suggestions = []
    item_names_lower = [it["name"].lower() for it in active_items]
    
    if any("milk" in n for n in item_names_lower) and any("rice" in n for n in item_names_lower):
        suggestions.append({"icon": "🥣", "title": "Creamy Kheer / Payasam", "desc": "You have Milk + Rice in pantry. Perfect for a cozy dessert!"})
    if any("onion" in n for n in item_names_lower) and any("tomato" in n for n in item_names_lower):
        suggestions.append({"icon": "🍲", "title": "Homestyle Thakkali Kulambu", "desc": "You have Onion + Tomato. Cook a quick 15-min aromatic curry."})
    if any("bread" in n for n in item_names_lower) and any("egg" in n for n in item_names_lower):
        suggestions.append({"icon": "🍳", "title": "Spiced Egg Toast", "desc": "You have Eggs + Bread. Great for high-protein breakfast."})
    if any("potato" in n for n in item_names_lower):
        suggestions.append({"icon": "🥔", "title": "Crispy Aloo Roast", "desc": "Toss potatoes with mustard seeds and chilli for quick comfort food."})
    
    # Default tips if few specific combos
    if len(suggestions) < 3:
        if stats.get("expiring_soon", 0) > 0:
            suggestions.append({"icon": "⏳", "title": "Zero Waste Alert", "desc": f"You have {stats.get('expiring_soon')} item(s) expiring soon. Check Use First page!"})
        suggestions.append({"icon": "✨", "title": "Smart Pantry Tip", "desc": "Store fresh leafy greens wrapped in dry kitchen paper to double shelf life."})

    # Recent activity (from inventory consumed, discarded, or created)
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("""
        SELECT 'consumed' as act_type, name as item_name, 'Food Saved' as note, consumed_at as act_time
        FROM inventory WHERE session_id = ? AND status = 'consumed' AND consumed_at IS NOT NULL
        UNION ALL
        SELECT 'discarded' as act_type, item_name, reason as note, wasted_at as act_time
        FROM food_waste WHERE session_id = ?
        UNION ALL
        SELECT 'added' as act_type, name as item_name, category as note, added_at as act_time
        FROM inventory WHERE session_id = ?
        ORDER BY act_time DESC LIMIT 5
    """, (session_id, session_id, session_id))
    recent_rows = cursor.fetchall()
    conn.close()

    recent_activity = []
    for r in recent_rows:
        act = dict(r)
        icon_map = {"consumed": "✅", "discarded": "⚠️", "added": "➕"}
        act["icon"] = icon_map.get(act.get("act_type"), "🍱")
        recent_activity.append(act)

    return jsonify({
        "summary": {
            "expiring_count": stats.get("expiring_soon", 0),
            "total_items": total_active,
            "recipes_possible": recipes_possible,
            "freshness_score": freshness_score
        },
        "suggestions": suggestions[:3],
        "recent_activity": recent_activity,
        "category_counts": category_counts
    })

@kitchen_bp.route("/api/categories/counts", methods=["GET"])
def get_category_counts():
    """Returns count of active items per category for pills display."""
    session_id = session.get("session_id")
    if not session_id:
        return jsonify({})
    active_items = inventory_service.get_inventory(session_id, status="active")
    counts = {}
    for it in active_items:
        cat = it.get("category") or "General"
        counts[cat] = counts.get(cat, 0) + 1
    return jsonify(counts)
