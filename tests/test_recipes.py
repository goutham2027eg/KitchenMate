import os
import sys
import json
import pytest
from unittest.mock import patch

# Ensure project root is in sys.path
sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from config import Config
from app import create_app
from database import init_db, get_db_connection, create_family_recipe, get_recipe_by_id
from services.recipe_service import recipe_service

@pytest.fixture(autouse=True)
def test_app():
    test_db_path = os.path.abspath("test_recipes_kitchenmate.db")
    Config.DATABASE_PATH = test_db_path
    os.environ["DATABASE_PATH"] = test_db_path
    os.environ["FLASK_ENV"] = "testing"
    
    app = create_app()
    app.config["TESTING"] = True
    app.config["ENABLE_CSRF"] = False
    
    with app.app_context():
        init_db()
    yield app
    
    # Cleanup test db
    if os.path.exists("test_recipes_kitchenmate.db"):
        try:
            os.remove("test_recipes_kitchenmate.db")
        except Exception:
            pass

@pytest.fixture
def client(test_app):
    return test_app.test_client()

def test_recipe_page_views(client):
    """Verifies that all 3 family recipe pages render successfully with HTTP 200."""
    res_list = client.get("/recipes")
    assert res_list.status_code == 200
    assert b"Family Recipes" in res_list.data

    res_record = client.get("/recipe/record")
    assert res_record.status_code == 200
    assert b"Preserve a Family Recipe" in res_record.data

    res_detail = client.get("/recipe/1")
    assert res_detail.status_code == 200
    assert b"Family Recipe Detail" in res_detail.data

def test_record_family_recipe_api(client):
    """Tests POST /api/recipe/record structures transcript and saves recipe."""
    mock_transcript = "Take 2 cups of toor dal, add one spoon turmeric, boil with 3 whistles. In a pan, add ghee, mustard seeds, curry leaves, and pour over dal."
    payload = {
        "source_person": "Amma",
        "transcript": mock_transcript,
        "audio_url": "audio_amma_sambar.mp3",
        "family_id": "test_family"
    }

    res = client.post("/api/recipe/record", json=payload)
    assert res.status_code == 201
    data = res.get_json()
    assert data["status"] == "ok"
    assert "recipe_id" in data
    assert data["recipe"]["source_person"] == "Amma"
    assert len(data["recipe"]["steps"]) > 0

def test_list_and_filter_recipes_api(client):
    """Tests GET /api/recipes with person and search filters."""
    # Insert 2 family recipes
    create_family_recipe({
        "family_id": "test_family",
        "source_person": "Paati",
        "recipe_name": "Paati's Heritage Vathal Kuzhambu",
        "category": "Curry",
        "occasion": "Daily",
        "ingredients_json": [{"name": "Tamarind", "quantity": "Lemon size"}],
        "steps_json": [{"step_number": 1, "instruction": "Boil tamarind water"}],
        "cooking_time_minutes": 25,
        "serves": 4,
        "tips": ["Use sesame oil for authentic aroma"],
        "difficulty": "Medium"
    })

    create_family_recipe({
        "family_id": "test_family",
        "source_person": "Amma",
        "recipe_name": "Amma's Coconut Chutney",
        "category": "Side Dish",
        "occasion": "Daily",
        "ingredients_json": [{"name": "Grated Coconut", "quantity": "1 cup"}],
        "steps_json": [{"step_number": 1, "instruction": "Grind with green chilli"}],
        "cooking_time_minutes": 10,
        "serves": 4,
        "tips": ["Add roasted chana dal for thickness"],
        "difficulty": "Easy"
    })

    # 1. Fetch all
    res_all = client.get("/api/recipes")
    assert res_all.status_code == 200
    all_recipes = res_all.get_json()
    assert len(all_recipes) >= 2

    # 2. Filter by Paati
    res_paati = client.get("/api/recipes?source_person=Paati")
    assert res_paati.status_code == 200
    paati_recipes = res_paati.get_json()
    assert all(r["source_person"].lower() == "paati" for r in paati_recipes)

    # 3. Search query
    res_search = client.get("/api/recipes?search=Chutney")
    assert res_search.status_code == 200
    search_recipes = res_search.get_json()
    assert any("Chutney" in r["recipe_name"] for r in search_recipes)

def test_get_and_delete_recipe_api(client):
    """Tests GET /api/recipe/<id> and DELETE /api/recipe/<id>."""
    recipe_id = create_family_recipe({
        "family_id": "test_family",
        "source_person": "Appa",
        "recipe_name": "Appa's Sunday Filter Coffee",
        "category": "Beverage",
        "occasion": "Daily",
        "ingredients_json": [{"name": "Coffee Decoction", "quantity": "50ml"}, {"name": "Hot Milk", "quantity": "150ml"}],
        "steps_json": [{"step_number": 1, "instruction": "Mix with sugar and froth with dabarah"}],
        "cooking_time_minutes": 5,
        "serves": 2,
        "tips": ["Pour from height for rich froth"],
        "difficulty": "Easy"
    })

    # Get by ID
    res_get = client.get(f"/api/recipe/{recipe_id}")
    assert res_get.status_code == 200
    rec = res_get.get_json()
    assert rec["source_person"] == "Appa"
    assert rec["recipe_name"] == "Appa's Sunday Filter Coffee"

    # Delete
    res_del = client.delete(f"/api/recipe/{recipe_id}")
    assert res_del.status_code == 200
    assert res_del.get_json()["status"] == "ok"

    # Verify deleted
    res_get_deleted = client.get(f"/api/recipe/{recipe_id}")
    assert res_get_deleted.status_code == 404
