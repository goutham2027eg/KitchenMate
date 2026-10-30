from flask import Blueprint, jsonify, request, session
from services.recipe_service import recipe_service
from database import delete_recipe

recipes_bp = Blueprint("recipes_bp", __name__)


@recipes_bp.route("/api/food-rescue", methods=["GET"])
def food_rescue():
    """Matches pantry items with recipes for immediate food rescue."""
    session_id = session.get("session_id")
    if not session_id:
        return jsonify([])
    matches = recipe_service.match_recipes_for_user(session_id)
    return jsonify(matches)

@recipes_bp.route("/api/food-rescue/generate", methods=["POST"])
def generate_rescue_recipe():
    """Dynamically creates a tailored AI Food Rescue recipe using the user's pantry items."""
    session_id = session.get("session_id")
    data = request.get_json(silent=True) or {}
    if not session_id:
        session_id = data.get("session_id")
    if not session_id:
        return jsonify({"error": "No active session found"}), 400

    item_id = data.get("item_id")
    try:
        recipe = recipe_service.generate_pantry_rescue_recipe(session_id, focus_item_id=item_id)
        return jsonify({"status": "ok", "recipe": recipe}), 201
    except ValueError as e:
        return jsonify({"error": str(e)}), 400
    except Exception as e:
        return jsonify({"error": f"Failed to generate food rescue recipe: {str(e)}"}), 500


