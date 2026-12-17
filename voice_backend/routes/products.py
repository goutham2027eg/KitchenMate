import json
from flask import Blueprint, request, jsonify, session
from database import get_db_connection, ensure_user_session
from services.product_lookup_service import product_lookup_service
from services.health_rules import check_user_match
from services.inventory_service import inventory_service
from services.event_manager import event_manager

products_bp = Blueprint("products_bp", __name__)

def get_or_create_health_profile(session_id: str) -> dict:
    """Helper to fetch or initialize user_health_profile record for a session."""
    try:
        from services.km_bridge_client import km_bridge_client
        if km_bridge_client.is_enabled():
            res = km_bridge_client.get("/internal/km-bridge/health-profile", session_id)
            if isinstance(res, dict) and "diet" in res:
                return res
    except Exception:
        pass
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM user_health_profile WHERE session_id = ?", (session_id,))
    row = cursor.fetchone()

    if not row:
        # Check if legacy user session has allergies or diet
        user = ensure_user_session(session_id)
        allergies = user.get("allergies") or "[]"
        diet = user.get("diet_mode") or "non-veg"
        if diet == "all":
            diet = "non-veg"

        cursor.execute("""
            INSERT INTO user_health_profile (session_id, allergies, conditions, diet)
            VALUES (?, ?, '[]', ?)
        """, (session_id, allergies, diet))
        conn.commit()

        cursor.execute("SELECT * FROM user_health_profile WHERE session_id = ?", (session_id,))
        row = cursor.fetchone()

    profile = dict(row)
    conn.close()

    try:
        profile["allergies"] = json.loads(profile.get("allergies") or "[]")
    except Exception:
        profile["allergies"] = []

    try:
        profile["conditions"] = json.loads(profile.get("conditions") or "[]")
    except Exception:
        profile["conditions"] = []

    return profile

@products_bp.route("/api/products/suggest", methods=["GET"])
def suggest_products():
    """
    Returns brand name suggestions from local catalog and AI generator.
    """
    query = str(request.args.get("q", "")).strip()
    if not query:
        return jsonify({"local": [], "ai": [], "combined": []})

    local_matches = product_lookup_service.search_products(query, limit=8)
    local_names = [p["product_name"] for p in local_matches]

    ai_names = []
    # If query has at least 3 characters and few local matches, query AI
    if len(query) >= 3 and len(local_matches) < 6:
        raw_ai = product_lookup_service.get_ai_suggestions(query)
        ai_names = [n for n in raw_ai if n.lower() not in [ln.lower() for ln in local_names]]

    combined = local_names + ai_names
    return jsonify({
        "local": local_matches,
        "ai": ai_names,
        "combined": combined[:12]
    })

@products_bp.route("/api/products/lookup", methods=["POST"])
def lookup_product():
    """
    Fetches ingredients, nutrition, additive classification, and health risk analysis for product.
    """
    session_id = session.get("session_id")
    if not session_id:
        return jsonify({"error": "Session missing"}), 400

    data = request.get_json(silent=True) or {}
    product_name = str(data.get("product_name", "")).strip()
    if not product_name:
        return jsonify({"error": "Product name is required"}), 400

    # 1. Fetch & classify ingredients
    product_info = product_lookup_service.fetch_ingredients(product_name)

    # 2. Retrieve user health profile
    profile = get_or_create_health_profile(session_id)

    # 3. Check health risks & allergies
    health_check = product_lookup_service.check_health_profile(
        classified=product_info.get("classification", {}),
        profile=profile,
        nutrition=product_info.get("nutrition", {})
    )

    # 4. Evaluate demographic & health verdict user matching
    verdict = product_info.get("verdict", {})
    user_match = check_user_match(verdict, profile)

    response_payload = {
        "product_name": product_info.get("product_name"),
        "ingredients": product_info.get("ingredients", []),
        "classification": product_info.get("classification", {}),
        "nutrition": product_info.get("nutrition", {}),
        "verdict": verdict,
        "user_match": user_match,
        "confidence": product_info.get("confidence", "high"),
        "source": product_info.get("source", "Gemini AI / Package Label"),
        "health_check": health_check
    }
    return jsonify(response_payload)

@products_bp.route("/api/products/save", methods=["POST"])
def save_product_to_inventory():
    """
    Saves looked-up product into the user's pantry inventory table.
    """
    session_id = session.get("session_id")
    if not session_id:
        return jsonify({"error": "Session missing"}), 400

    data = request.get_json(silent=True) or {}
    name = str(data.get("product_name", "")).strip()
    if not name:
        return jsonify({"error": "Product name is required"}), 400

    category = str(data.get("category", "Pantry")).strip()
    quantity = float(data.get("quantity", 1.0) or 1.0)
    unit = str(data.get("unit", "pcs")).strip()
    expiry_date = data.get("expiry_date")
    date_type = str(data.get("date_type", "expiry" if expiry_date else "unknown")).strip()
    cost = float(data.get("cost", 0.0) or 0.0)

    new_item = inventory_service.add_item(
        session_id=session_id,
        name=name,
        category=category,
        quantity=quantity,
        unit=unit,
        expiry_date=expiry_date,
        date_type=date_type,
        expiry_source="product_lookup" if expiry_date else "manual",
        cost=cost
    )

    event_manager.broadcast_to_session(session_id, "inventory.updated", {
        "action": "added",
        "item": new_item
    })

    return jsonify({"success": True, "item": new_item}), 201

@products_bp.route("/api/health-profile", methods=["GET"])
def get_health_profile():
    """Returns the user's health profile (allergies, conditions, diet)."""
    session_id = session.get("session_id")
    if not session_id:
        return jsonify({"error": "Session missing"}), 400

    profile = get_or_create_health_profile(session_id)
    return jsonify(profile)

@products_bp.route("/api/health-profile", methods=["POST"])
def update_health_profile():
    """Upserts the user's health profile."""
    session_id = session.get("session_id")
    if not session_id:
        return jsonify({"error": "Session missing"}), 400

    data = request.get_json(silent=True) or {}
    allergies = data.get("allergies")
    conditions = data.get("conditions")
    diet = data.get("diet")

    profile = get_or_create_health_profile(session_id)
    
    new_allergies = json.dumps(allergies) if isinstance(allergies, list) else json.dumps(profile["allergies"])
    new_conditions = json.dumps(conditions) if isinstance(conditions, list) else json.dumps(profile["conditions"])
    new_diet = str(diet).strip().lower() if diet else profile.get("diet", "non-veg")

    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("""
        UPDATE user_health_profile 
        SET allergies = ?, conditions = ?, diet = ?, updated_at = CURRENT_TIMESTAMP
        WHERE session_id = ?
    """, (new_allergies, new_conditions, new_diet, session_id))
    
    # Also sync allergies and diet_mode to users table for backward compatibility
    cursor.execute("""
        UPDATE users
        SET allergies = ?, diet_mode = ?
        WHERE session_id = ?
    """, (new_allergies, new_diet, session_id))

    conn.commit()
    conn.close()

    updated = get_or_create_health_profile(session_id)
    event_manager.broadcast_to_session(session_id, "health_profile.updated", updated)
    return jsonify(updated)

@products_bp.route("/api/health-profile/allergy", methods=["POST"])
def add_allergy_one_tap():
    """
    One-tap allergy addition: appends canonical allergen to user's allergies array.
    """
    session_id = session.get("session_id")
    if not session_id:
        return jsonify({"error": "Session missing"}), 400

    data = request.get_json(silent=True) or {}
    canonical = str(data.get("canonical", "")).strip().lower()
    raw = str(data.get("raw", "")).strip()

    target_allergen = canonical or raw.lower()
    if not target_allergen:
        return jsonify({"error": "Allergen identifier is required"}), 400

    profile = get_or_create_health_profile(session_id)
    current_allergies = profile.get("allergies", [])

    if target_allergen not in [a.lower() for a in current_allergies]:
        current_allergies.append(target_allergen)

    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("""
        UPDATE user_health_profile 
        SET allergies = ?, updated_at = CURRENT_TIMESTAMP
        WHERE session_id = ?
    """, (json.dumps(current_allergies), session_id))

    cursor.execute("UPDATE users SET allergies = ? WHERE session_id = ?", (json.dumps(current_allergies), session_id))
    conn.commit()
    conn.close()

    updated = get_or_create_health_profile(session_id)
    event_manager.broadcast_to_session(session_id, "health_profile.updated", updated)
    return jsonify({"success": True, "added": target_allergen, "profile": updated})
