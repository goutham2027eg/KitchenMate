import os
import sys
import json
import pytest
from unittest.mock import patch, MagicMock

# 1. Set test database environment BEFORE importing any app modules
test_db_path = os.path.abspath("test_kitchen_tools.db")
os.environ["DATABASE_PATH"] = test_db_path
os.environ["FLASK_ENV"] = "testing"

# Ensure project root is in sys.path
sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from config import Config
Config.DATABASE_PATH = test_db_path

from app import create_app
from database import init_db, get_db_connection, ensure_user_session
from services.jarvis_action_service import jarvis_action_service
from services.local_llm_service import local_llm_service

@pytest.fixture(autouse=True)
def client():
    app = create_app()
    app.config["TESTING"] = True
    app.config["WTF_CSRF_ENABLED"] = False

    with app.app_context():
        init_db()
        jarvis_action_service.action_rate_limiter = {}
        ensure_user_session("test_kitchen_session")

        conn = get_db_connection()
        conn.execute(
            "UPDATE users SET jarvis_mode = 'full-control', "
            "allowed_tool_groups = '[\"pantry\", \"recipes\", \"navigation\", \"health\", \"products\", \"settings\", \"ambient\"]', "
            "destructive_confirm_level = 'always' WHERE session_id = 'test_kitchen_session'"
        )
        from datetime import datetime, timedelta
        exp_tomatoes = (datetime.now() + timedelta(days=2)).strftime("%Y-%m-%d")
        exp_spinach = (datetime.now() + timedelta(days=3)).strftime("%Y-%m-%d")
        exp_rice = (datetime.now() + timedelta(days=30)).strftime("%Y-%m-%d")

        # Add test inventory items
        conn.execute(
            "INSERT INTO inventory (session_id, name, quantity, unit, category, expiry_date, status) "
            "VALUES ('test_kitchen_session', 'Fresh Tomatoes', 500.0, 'g', 'Produce', ?, 'active')",
            (exp_tomatoes,)
        )
        conn.execute(
            "INSERT INTO inventory (session_id, name, quantity, unit, category, expiry_date, status) "
            "VALUES ('test_kitchen_session', 'Palak Spinach', 1.0, 'bunch', 'Produce', ?, 'active')",
            (exp_spinach,)
        )
        conn.execute(
            "INSERT INTO inventory (session_id, name, quantity, unit, category, expiry_date, status) "
            "VALUES ('test_kitchen_session', 'Basmati Rice', 2.0, 'kg', 'Grains', ?, 'active')",
            (exp_rice,)
        )
        conn.commit()
        conn.close()

    with app.test_client() as c:
        yield c

    if os.path.exists(test_db_path):
        try:
            os.remove(test_db_path)
        except Exception:
            pass


def test_1_check_pantry_expiry_tool():
    """Tool: check_pantry_expiry queries real database rows and categorizes urgency."""
    result = jarvis_action_service.execute_tool(
        tool_name="check_pantry_expiry",
        args={"days_threshold": 3},
        session_id="test_kitchen_session"
    )
    assert result["success"] is True
    data = result["data"]
    assert data["urgent_count"] >= 2
    assert any("Tomatoes" in item["name"] for item in data["urgent_items"])


def test_2_get_kitchen_insights_tool():
    """Tool: get_kitchen_insights computes health metrics and inventory summary."""
    result = jarvis_action_service.execute_tool(
        tool_name="get_kitchen_insights",
        args={},
        session_id="test_kitchen_session"
    )
    assert result["success"] is True
    data = result["data"]
    assert "total_items" in data
    assert data["total_items"] >= 3
    assert "health_score" in data


def test_3_filter_recipes_diet_allergies_tool():
    """Tool: filter_recipes_diet_allergies screens recipes against diet mode and allergens."""
    result = jarvis_action_service.execute_tool(
        tool_name="filter_recipes_diet_allergies",
        args={"dietary_preference": "vegetarian", "exclude_allergens": ["peanuts"]},
        session_id="test_kitchen_session"
    )
    assert result["success"] is True
    data = result["data"]
    assert "recipes" in data
    assert len(data["recipes"]) > 0
    for r in data["recipes"]:
        assert r.get("diet") in ["vegetarian", "veg", "vegan"]


def test_4_calculate_ingredient_quantities_tool():
    """Tool: calculate_ingredient_quantities scales ingredient amounts accurately."""
    result = jarvis_action_service.execute_tool(
        tool_name="calculate_ingredient_quantities",
        args={
            "recipe_name": "Vegetable Kurma",
            "target_servings": 4,
            "base_servings": 2,
            "ingredients": [
                {"name": "Tomatoes", "quantity": "2", "unit": "pieces"},
                {"name": "Coconut Milk", "quantity": "100", "unit": "ml"}
            ]
        },
        session_id="test_kitchen_session"
    )
    assert result["success"] is True
    data = result["data"]
    assert data["scale_factor"] == 2.0
    scaled = data["scaled_ingredients"]
    assert scaled[0]["quantity"] == 4.0
    assert scaled[1]["quantity"] == 200.0


def test_5_manage_family_recipes_tool():
    """Tool: manage_family_recipes lists family recipes from database."""
    result = jarvis_action_service.execute_tool(
        tool_name="manage_family_recipes",
        args={"action": "list"},
        session_id="test_kitchen_session"
    )
    assert result["success"] is True
    assert "recipes" in result["data"]


def test_6_recommend_food_rescue_tool():
    """Tool: recommend_food_rescue suggests creative dishes for items expiring soon."""
    result = jarvis_action_service.execute_tool(
        tool_name="recommend_food_rescue",
        args={"ingredient_name": "Fresh Tomatoes"},
        session_id="test_kitchen_session"
    )
    assert result["success"] is True
    data = result["data"]
    assert "suggestions" in data
    assert len(data["suggestions"]) > 0


def test_7_action_confirm_endpoint(client):
    """POST /api/voice/action-confirm processes interactive confirmation choices."""
    with client.session_transaction() as sess:
        sess["session_id"] = "test_kitchen_session"

    res = client.post(
        "/api/voice/action-confirm",
        data=json.dumps({"action": "curd_alternative", "choice": "yes"}),
        content_type="application/json"
    )
    assert res.status_code == 200
    data = res.get_json()
    assert data["status"] == "ok"
    assert "alternative" in data["message"].lower() or "noted" in data["message"].lower()


def test_8_system_health_endpoint(client):
    """GET /api/system/health returns Ollama status and hardware telemetry."""
    res = client.get("/api/system/health")
    assert res.status_code == 200
    data = res.get_json()
    assert data["status"] == "ok"
    assert "ollama" in data
    assert "hardware" in data
    assert "rtx 3050" in data["hardware"]["gpu"].lower()


def test_9_ai_select_model_endpoint(client):
    """POST /api/ai/select-model switches the active model at runtime."""
    with client.session_transaction() as sess:
        sess["session_id"] = "test_kitchen_session"

    res = client.post(
        "/api/ai/select-model",
        data=json.dumps({"model": "qwen2.5:3b"}),
        content_type="application/json"
    )
    assert res.status_code == 200
    data = res.get_json()
    assert data["status"] == "ok"
    assert data["active_model"] == "qwen2.5:3b"

    # Test missing model parameter
    bad_res = client.post(
        "/api/ai/select-model",
        data=json.dumps({}),
        content_type="application/json"
    )
    assert bad_res.status_code == 400
