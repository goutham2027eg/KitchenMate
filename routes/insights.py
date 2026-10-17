from flask import Blueprint, jsonify, request, session, render_template
from database import ensure_user_session
from services.insights_service import insights_service

insights_bp = Blueprint("insights_bp", __name__)

@insights_bp.route("/insights")
def insights_view():
    """Renders the central Kitchen Insights analytics dashboard."""
    session_id = session.get("session_id")
    user = ensure_user_session(session_id)
    return render_template("insights.html", active_page="insights", user=user)

@insights_bp.route("/api/insights/data", methods=["GET"])
def get_insights_data():
    """
    Returns real cross-module analytics:
    - date_range: '7d', '30d', or 'all' (default: 'all')
    - category: optional category filter
    """
    session_id = session.get("session_id")
    if not session_id:
        return jsonify({"error": "Session missing"}), 400

    date_range = request.args.get("date_range") or request.args.get("range", "all")
    category = request.args.get("category", "all")

    data = insights_service.get_insights(session_id, date_range=date_range, category_filter=category)
    return jsonify(data)
