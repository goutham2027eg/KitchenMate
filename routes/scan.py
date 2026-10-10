import json
from flask import Blueprint, request, jsonify, session
from database import get_db_connection, ensure_user_session
from services.vision_service import vision_service
from services.ingredient_service import ingredient_service
from services.inventory_service import inventory_service
from services.event_manager import event_manager

scan_bp = Blueprint("scan_bp", __name__)


@scan_bp.route("/api/scan/package", methods=["POST"])
def scan_package():
    """
    Phase 4 & 5: Extracts product name, printed dates, batch, and label text from package photo.
    CRITICAL: Never invents an expiry date. If not found, returns expiry_date = None.
    """
    session_id = session.get("session_id")
    if not session_id:
        return jsonify({"error": "Session missing"}), 400

    data = request.get_json(silent=True) or {}
    image_data = data.get("image", "")
    if not image_data:
        return jsonify({"error": "Image data is required"}), 400

    result = vision_service.scan_package_expiry(image_data)
    return jsonify(result)

@scan_bp.route("/api/scan/report-wrong-data", methods=["POST"])
def report_wrong_data():
    """Allows user to report inaccurate product data."""
    session_id = session.get("session_id")
    data = request.get_json(silent=True) or {}
    barcode = data.get("barcode", "")
    product_name = data.get("product_name", "")
    correction = data.get("correction", "")
    print(f"[REPORT] Wrong data reported for barcode {barcode} ('{product_name}'): correction='{correction}' (session: {session_id})")
    return jsonify({"success": True, "message": "Thank you! Our catalog will be updated."})

@scan_bp.route("/api/scan/analyze-ingredients", methods=["POST"])
def analyze_custom_ingredients():
    """Analyzes raw ingredients text manually entered or scanned from physical package."""
    session_id = session.get("session_id")
    if not session_id:
        return jsonify({"error": "Session missing"}), 400

    data = request.get_json(silent=True) or {}
    product_name = str(data.get("product_name", "Packaged Food")).strip()
    ingredients_text = str(data.get("ingredients_text", "")).strip()
    if not ingredients_text:
        return jsonify({"error": "Ingredients text is required"}), 400

    user_info = ensure_user_session(session_id)
    allergies = json.loads(user_info.get("allergies") or "[]")
    diet_mode = user_info.get("diet_mode", "all")

    product_data = {
        "product_name": product_name,
        "brand": data.get("brand", "Custom Item"),
        "category": data.get("category", "General"),
        "ingredients_text": ingredients_text,
        "ingredients_status": "manual_input",
        "nutriments": data.get("nutriments", {}),
        "source": "Physical Package Text"
    }

    analysis = ingredient_service.analyze_product_full(product_data, allergies, diet_mode)
    return jsonify(analysis)

@scan_bp.route("/api/scan/bill", methods=["POST"])
def scan_bill():
    """
    Phase 3: Extracts grocery items from supermarket receipt.
    CRITICAL: Does NOT invent expiry dates. Sets expiry_date = None.
    """
    session_id = session.get("session_id")
    if not session_id:
        return jsonify({"error": "Session missing"}), 400

    data = request.get_json(silent=True) or {}
    image_data = data.get("image", "")
    if not image_data:
        return jsonify({"error": "Bill image is required"}), 400

    items = vision_service.scan_grocery_bill(image_data)
    return jsonify({"items": items})

@scan_bp.route("/api/scan/bill/confirm", methods=["POST"])
def confirm_bill_items():
    """Bulk adds confirmed receipt items to user's pantry."""
    session_id = session.get("session_id")
    if not session_id:
        return jsonify({"error": "Session missing"}), 400

    data = request.get_json(silent=True) or {}
    items = data.get("items", [])
    added = []
    for it in items:
        name = it.get("name", "").strip()
        cat = it.get("category", "General").strip()
        qty = float(it.get("quantity", 1.0) or 1.0)
        unit = it.get("unit", "pcs").strip()
        exp = it.get("expiry_date")
        if name:
            new_item = inventory_service.add_item(
                session_id=session_id,
                name=name,
                category=cat,
                quantity=qty,
                unit=unit,
                expiry_date=exp,
                date_type=it.get("date_type", "unknown" if not exp else "expiry"),
                expiry_source="receipt_pending" if not exp else "manual"
            )
            added.append(new_item)

    event_manager.broadcast_to_session(session_id, "notification.new", {
        "title": "Grocery Items Added",
        "message": f"Successfully added {len(added)} items from your receipt to your pantry.",
        "type": "success"
    })
    return jsonify({"added_count": len(added), "items": added}), 201

@scan_bp.route("/api/scan/history", methods=["GET"])
def get_scan_history():
    """Returns past scanned products and safety analyses for this user."""
    session_id = session.get("session_id")
    if not session_id:
        return jsonify([])

    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("""
        SELECT id, barcode, product_name, brand, health_score, verdict, analysis_json, scanned_at 
        FROM product_scans 
        WHERE session_id = ? 
        ORDER BY id DESC LIMIT 20
    """, (session_id,))
    rows = cursor.fetchall()
    conn.close()

    history = []
    for r in rows:
        item = dict(r)
        if item.get("analysis_json"):
            try:
                item["analysis"] = json.loads(item["analysis_json"])
            except Exception:
                item["analysis"] = None
        history.append(item)
    return jsonify(history)
