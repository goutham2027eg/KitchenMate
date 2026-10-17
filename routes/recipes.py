from flask import Blueprint, jsonify, request, session
from services.recipe_service import recipe_service
from database import delete_recipe

recipes_bp = Blueprint("recipes_bp", __name__)

@recipes_bp.route("/api/recipe/record", methods=["POST"])
def record_family_recipe():
    """
    Accepts voice transcript and metadata, prompts AI to structure into JSON,
    and preserves the recipe and audio in the database.
    """
    data = request.get_json(silent=True) or {}
    transcript = (data.get("transcript") or "").strip()
    source_person = (data.get("source_person") or "Amma").strip()
    audio_url = data.get("audio_url")
    family_id = data.get("family_id") or session.get("session_id") or "default_family"

    if not transcript:
        return jsonify({"error": "Transcript is required to structure family recipe"}), 400

    result = recipe_service.structure_recipe_from_transcript(
        source_person=source_person,
        transcript=transcript,
        audio_url=audio_url,
        family_id=family_id
    )

    return jsonify({
        "status": "ok",
        "recipe_id": result["recipe_id"],
        "recipe": result["recipe"]
    }), 201

@recipes_bp.route("/api/recipes", methods=["GET"])
def list_recipes():
    """Returns list of family recipes with optional person/category/search filter."""
    family_id = request.args.get("family_id")
    source_person = request.args.get("source_person")
    category = request.args.get("category")
    search = request.args.get("search")

    recipes = recipe_service.get_all_recipes(
        family_id=family_id,
        source_person=source_person,
        category=category,
        search=search
    )
    return jsonify(recipes)

@recipes_bp.route("/api/recipe/<int:recipe_id>", methods=["GET"])
@recipes_bp.route("/api/recipes/<int:recipe_id>", methods=["GET"])
def get_recipe(recipe_id):
    """Returns full details of a specific family recipe."""
    recipe = recipe_service.get_recipe_by_id(recipe_id)
    if not recipe:
        return jsonify({"error": "Recipe not found"}), 404
    return jsonify(recipe)

@recipes_bp.route("/api/recipe/<int:recipe_id>", methods=["DELETE"])
def remove_recipe(recipe_id):
    """Deletes a family recipe."""
    success = delete_recipe(recipe_id)
    return jsonify({"status": "ok", "deleted": success})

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


