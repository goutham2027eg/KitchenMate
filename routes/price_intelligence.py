"""
Kitchen Mate — Product Price Intelligence Blueprint
Provides RESTful APIs and UI routes for pantry valuation, purchase price tracking,
inflation detection, and price history visualizations.
"""

from flask import Blueprint, request, jsonify, session, render_template
from database import ensure_user_session, delete_purchase_record
from services.price_service import price_service

price_intelligence_bp = Blueprint("price_intelligence_bp", __name__)

@price_intelligence_bp.route("/price-intelligence")
def price_intelligence_view():
    """Renders the dedicated Product Price Intelligence dashboard."""
    session_id = session.get("session_id")
    user = ensure_user_session(session_id)
    summary = price_service.get_price_intelligence_summary(session_id)
    return render_template(
        "price_intelligence.html",
        active_page="price_intelligence",
        user=user,
        summary=summary
    )

@price_intelligence_bp.route("/api/price-intelligence/summary", methods=["GET"])
def get_summary():
    """Returns top-level KPIs, total pantry value, spending, and inflation alerts."""
    session_id = session.get("session_id")
    if not session_id:
        return jsonify({"error": "Session missing"}), 400
    summary = price_service.get_price_intelligence_summary(session_id)
    return jsonify(summary)

@price_intelligence_bp.route("/api/price-intelligence/pantry-value", methods=["GET"])
def get_pantry_value():
    """Returns real proportional pantry valuation and priced vs unpriced item counts."""
    session_id = session.get("session_id")
    if not session_id:
        return jsonify({"error": "Session missing"}), 400
    val = price_service.calculate_pantry_value(session_id)
    return jsonify(val)

@price_intelligence_bp.route("/api/price-intelligence/history", methods=["GET"])
def get_history():
    """Returns multi-point purchase price history and inflation trends for a product."""
    session_id = session.get("session_id")
    if not session_id:
        return jsonify({"error": "Session missing"}), 400
    product_name = request.args.get("product") or request.args.get("name", "")
    if not product_name:
        return jsonify({"error": "Product name is required"}), 400
    history = price_service.get_product_price_history(session_id, product_name)
    return jsonify(history)

@price_intelligence_bp.route("/api/price-intelligence/spending", methods=["GET"])
def get_spending():
    """Returns monthly expenditure series, category spending, and store-wise spending."""
    session_id = session.get("session_id")
    if not session_id:
        return jsonify({"error": "Session missing"}), 400
    spending = price_service.get_spending_analytics(session_id)
    return jsonify(spending)

@price_intelligence_bp.route("/api/price-intelligence/benchmark/<path:product_name>", methods=["GET"])
def get_benchmark(product_name):
    """
    Returns latest personal purchase unit price or estimated benchmark price for a product.
    Supports quantity and unit scaling.
    """
    session_id = session.get("session_id")
    if not session_id:
        return jsonify({"error": "Session missing"}), 400
    qty = float(request.args.get("quantity", 1.0) or 1.0)
    unit = str(request.args.get("unit", "pcs")).strip()
    price, price_type, meta = price_service.get_benchmark_for_product(session_id, product_name, quantity=qty, unit=unit)
    return jsonify({
        "product_name": product_name,
        "quantity": qty,
        "unit": unit,
        "price": price,
        "price_type": price_type,
        "meta": meta
    })

@price_intelligence_bp.route("/api/price-intelligence/purchases", methods=["POST"])
def add_purchase():
    """Records a new product purchase event into history."""
    session_id = session.get("session_id")
    if not session_id:
        return jsonify({"error": "Session missing"}), 400

    data = request.get_json(silent=True) or {}
    product_name = str(data.get("product_name") or data.get("name") or "").strip()
    if not product_name:
        return jsonify({"error": "Product name is required"}), 400

    try:
        qty = float(data.get("quantity", 1.0) or 1.0)
    except (ValueError, TypeError):
        qty = 1.0

    unit = str(data.get("unit", "pcs")).strip()

    try:
        price = float(data.get("purchase_price") if data.get("purchase_price") is not None else data.get("price", 0.0))
    except (ValueError, TypeError):
        price = 0.0

    if price < 0:
        return jsonify({"error": "Purchase price cannot be negative"}), 400

    purchase_date = data.get("purchase_date")
    store_name = data.get("store_name")
    category = str(data.get("category", "General")).strip()
    inventory_id = data.get("inventory_id")

    record = price_service.record_purchase(
        session_id=session_id,
        product_name=product_name,
        quantity=qty,
        unit=unit,
        purchase_price=price,
        purchase_date=purchase_date,
        store_name=store_name,
        category=category,
        inventory_id=inventory_id
    )

    if not record:
        return jsonify({"error": "Failed to record purchase or zero price specified"}), 400

    return jsonify({"success": True, "purchase": record}), 201

@price_intelligence_bp.route("/api/price-intelligence/purchases/<int:purchase_id>", methods=["DELETE"])
def delete_purchase(purchase_id):
    """Deletes a purchase record from history."""
    session_id = session.get("session_id")
    if not session_id:
        return jsonify({"error": "Session missing"}), 400

    success = delete_purchase_record(session_id, purchase_id)
    if not success:
        return jsonify({"error": "Record not found or already deleted"}), 404

    return jsonify({"success": True, "id": purchase_id})

