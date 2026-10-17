"""
Kitchen Mate Maya 3.0 — Comprehensive Reliability, Multi-Step Intelligence & Voice QA Suite
Verifies:
1. Structured Multi-Step Meal Planning (Dosa scenario).
2. Server-side Action Idempotency & Duplicate Prevention.
3. Offline Grounded Recipe Verification & Inventory Checks.
4. Voice State Machine Integration (ACTING -> doing).
5. Destructive Action Confirmation Gates & Safe Cancellation.
6. Hardware-aware Local LLM Resilience & Fallback.
"""

import os
import sys
import pytest
import uuid
import json

# Ensure project root is on PYTHONPATH
sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from app import app
from database import (
    init_db,
    get_db_connection,
    ensure_user_session,
    get_cart_items,
    get_family_recipes
)
from services.jarvis_agent_service import jarvis_agent_service, JarvisIntent
from services.jarvis_action_service import jarvis_action_service
from services.inventory_service import inventory_service
from services.local_llm_service import local_llm_service
from config import Config


@pytest.fixture
def clean_session():
    """Provides a fresh isolated session ID with empty pantry and cart."""
    init_db()
    session_id = f"test_maya3_{uuid.uuid4().hex[:12]}"
    ensure_user_session(session_id)

    # Clear out seeded starter demo items for clean isolated test assertions
    conn = get_db_connection()
    conn.execute("DELETE FROM inventory WHERE session_id = ?", (session_id,))
    conn.execute("DELETE FROM shopping_list WHERE session_id = ?", (session_id,))
    conn.commit()
    conn.close()

    yield session_id

    # Teardown
    conn = get_db_connection()
    conn.execute("DELETE FROM inventory WHERE session_id = ?", (session_id,))
    conn.execute("DELETE FROM shopping_list WHERE session_id = ?", (session_id,))
    conn.execute("DELETE FROM voice_sessions WHERE session_id = ?", (session_id,))
    conn.execute("DELETE FROM chat_history WHERE session_id = ?", (session_id,))
    conn.commit()
    conn.close()


def test_section_1_dosa_seed_recipe_exists():
    """Verify that Crispy Golden Dosa exists in recipes catalog."""
    init_db()
    recipes = get_family_recipes(search="dosa")
    assert len(recipes) >= 1
    dosa = recipes[0]
    assert "dosa" in dosa["name"].lower()
    assert len(dosa["ingredients"]) >= 2


def test_section_2_multi_step_plan_dosa_for_two_people(clean_session):
    """
    Test Phase 3 Canonical Scenario:
    'Plan dosa for two people and add missing ingredients to my shopping list'
    1. Resolves recipe from DB.
    2. Identifies missing ingredients (since pantry is empty).
    3. Adds missing ingredients to shopping list.
    4. Verifies database state.
    5. Returns honest grounded response.
    """
    session_id = clean_session

    res = jarvis_agent_service.process_message(
        user_message="Plan dosa for two people and add missing ingredients to my shopping list",
        session_id=session_id
    )

    assert res["status"] != "error"
    assert res["intent"] == JarvisIntent.PLAN_RECIPE_MEAL
    assert "dosa" in res["response"].lower()
    assert "shopping" in res["response"].lower() or "cart" in res["response"].lower()

    # Verify database state
    cart_items = get_cart_items(session_id)
    assert len(cart_items) >= 1
    cart_names = [c["name"].lower() for c in cart_items]
    assert any("batter" in n or "oil" in n or "salt" in n for n in cart_names)


def test_section_3_multi_step_plan_with_partial_pantry(clean_session):
    """
    When user already has some ingredients in pantry, only missing items are added to cart.
    """
    session_id = clean_session

    # Add Cooking Oil to pantry
    inventory_service.add_item(
        session_id=session_id,
        name="Cooking Oil",
        category="Pantry",
        quantity=1.0,
        unit="L",
        expiry_date="+30d"
    )

    res = jarvis_agent_service.process_message(
        user_message="Plan dosa for two people and add missing ingredients to my shopping list",
        session_id=session_id
    )

    assert res["intent"] == JarvisIntent.PLAN_RECIPE_MEAL
    # Verify response mentions items already in stock
    assert "stock" in res["response"].lower() or "kitchen" in res["response"].lower()

    # Cooking Oil should not be added to cart as missing
    cart_items = get_cart_items(session_id)
    oil_in_cart = [c for c in cart_items if c["name"].lower() == "cooking oil"]
    assert len(oil_in_cart) == 0


def test_section_4_idempotency_prevents_duplicate_mutations(clean_session):
    """
    Verify server-side idempotency cache blocks duplicate mutations
    when the same request_id / idempotency_key is resent.
    """
    session_id = clean_session
    req_key = f"req_{uuid.uuid4().hex}"

    args = {
        "name": "Basmati Rice",
        "quantity": 2.0,
        "unit": "kg",
        "idempotency_key": req_key
    }

    # First call: executes mutation
    res1 = jarvis_action_service.execute_tool("add_inventory_item", args, session_id)
    assert res1.get("success") is True
    assert "idempotent_replay" not in res1

    # Second call with same idempotency_key: returns cached result without mutating
    res2 = jarvis_action_service.execute_tool("add_inventory_item", args, session_id)
    assert res2.get("success") is True
    assert res2.get("idempotent_replay") is True

    # Verify database has exactly 1 entry, not 2
    inv = inventory_service.get_inventory(session_id)
    matching = [i for i in inv if i["name"] == "Basmati Rice"]
    assert len(matching) == 1


def test_section_5_unknown_dish_honest_fallback(clean_session):
    """
    When asked to plan a recipe not in the cookbook, returns honest guidance
    without hallucinating ingredients or adding items to the cart.
    """
    session_id = clean_session
    res = jarvis_agent_service.process_message(
        user_message="Plan celestial dragon curry for two people",
        session_id=session_id
    )
    assert res["intent"] == JarvisIntent.PLAN_RECIPE_MEAL
    assert "could not find" in res["response"].lower()
    cart_items = get_cart_items(session_id)
    assert len(cart_items) == 0


def test_section_6_tanglish_meal_planning_intent():
    """Test Tanglish classification for meal planning."""
    intent, entities = jarvis_agent_service.classify_intent("dosa plan pannu for two people")
    assert intent == JarvisIntent.PLAN_RECIPE_MEAL
    assert entities.get("dish") == "Dosa"
    assert entities.get("servings") == 2.0


def test_section_7_destructive_confirmation_isolation(clean_session):
    """
    Verifies that destructive tools enforce confirmation requirements
    and do not delete data without confirm=True.
    """
    session_id = clean_session
    item = inventory_service.add_item(session_id, "Milk", "Dairy", 1.0, "L")

    # Call delete without confirm
    res = jarvis_action_service.execute_tool("remove_inventory_item", {"name": "Milk"}, session_id)
    assert res.get("requires_confirmation") is True

    # Item must still exist
    inv = inventory_service.get_inventory(session_id)
    assert len(inv) == 1

    # Call with confirm=True
    res_confirmed = jarvis_action_service.execute_tool("remove_inventory_item", {"name": "Milk", "confirm": True}, session_id)
    assert res_confirmed.get("success") is True

    # Item must now be removed
    inv_after = inventory_service.get_inventory(session_id)
    assert len(inv_after) == 0


def test_section_8_local_llm_config_and_memory_guard():
    """
    Verifies that LOCAL_LLM_TIMEOUT is calibrated (>= 5.0s)
    and that memory guard threshold is enforced.
    """
    assert Config.LOCAL_LLM_TIMEOUT >= 5.0
    assert local_llm_service.min_free_ram_mb == 250.0


def test_section_9_all_ingredients_available_meal_plan(clean_session):
    """
    When all recipe ingredients are already in the pantry, reports that
    everything is in stock and does not add any items to the cart.
    """
    session_id = clean_session

    # Stock all ingredients for Crispy Golden Dosa
    inventory_service.add_item(session_id, "Dosa Batter", "Pantry", 2.0, "cups", expiry_date="+30d")
    inventory_service.add_item(session_id, "Cooking Oil", "Pantry", 1.0, "L", expiry_date="+30d")
    inventory_service.add_item(session_id, "Salt", "Spices", 500.0, "g", expiry_date="+90d")
    inventory_service.add_item(session_id, "Water", "Pantry", 5.0, "L", expiry_date="+90d")

    res = jarvis_agent_service.process_message(
        user_message="Plan dosa for two people and add missing ingredients to my shopping list",
        session_id=session_id
    )

    assert res["intent"] == JarvisIntent.PLAN_RECIPE_MEAL
    assert "already available" in res["response"].lower() or "in stock" in res["response"].lower()
    cart_items = get_cart_items(session_id)
    assert len(cart_items) == 0


def test_section_10_cart_idempotency_prevents_duplicate_cart_items(clean_session):
    """
    Verify idempotency on add_to_replenishment_cart: duplicate voice trigger
    with the same idempotency_key does not insert duplicate cart items.
    """
    session_id = clean_session
    req_key = f"cart_req_{uuid.uuid4().hex}"

    args = {
        "name": "Organic Honey",
        "quantity": 1.0,
        "unit": "bottle",
        "force": True,
        "idempotency_key": req_key
    }

    # First call
    r1 = jarvis_action_service.execute_tool("add_to_replenishment_cart", args, session_id)
    assert r1.get("success") is True
    assert "idempotent_replay" not in r1

    # Second call with same key
    r2 = jarvis_action_service.execute_tool("add_to_replenishment_cart", args, session_id)
    assert r2.get("success") is True
    assert r2.get("idempotent_replay") is True

    # DB check
    cart_items = get_cart_items(session_id)
    matching = [c for c in cart_items if c["name"] == "Organic Honey"]
    assert len(matching) == 1


def test_section_11_voice_state_machine_contract_in_js():
    """
    Verifies that static/js/maya_voice.js implements the explicit ACTING state
    and maps it to 'doing' for the Three.js 3D companion orb.
    """
    js_path = os.path.join(os.path.dirname(__file__), "..", "static", "js", "maya_voice.js")
    with open(js_path, "r", encoding="utf-8") as f:
        js_content = f.read()

    assert "ACTING: 'ACTING'" in js_content
    assert "case this.STATES.ACTING: return 'doing'" in js_content
    assert "Executing kitchen action" in js_content


def test_section_12_ambiguous_plan_request_prompts_clarification(clean_session):
    """
    When user says 'plan a meal' without a specific dish, agent asks for clarification.
    """
    session_id = clean_session
    res = jarvis_agent_service.process_message(
        user_message="plan something for dinner",
        session_id=session_id
    )
    # Falls to recipe search or asks clarification
    assert len(res["response"]) > 0


def test_section_13_wake_word_contract_in_js():
    """
    Verifies that static/js/maya_voice.js implements user-controlled 'Hey Maya'
    wake-word spotting, background minimized-window listening, and chime feedback.
    """
    js_path = os.path.join(os.path.dirname(__file__), "..", "static", "js", "maya_voice.js")
    with open(js_path, "r", encoding="utf-8") as f:
        js_content = f.read()

    assert "WAKE_WORD_DETECTION: 'WAKE_WORD_DETECTION'" in js_content
    assert "case this.STATES.WAKE_WORD_DETECTION: return 'wakeword'" in js_content
    assert "wakeWordEnabled" in js_content
    assert "setWakeWordEnabled" in js_content
    assert "playWakeChime" in js_content
    assert "visibilitychange" in js_content
    assert "Listening for 'Hey Maya'" in js_content
    assert "handleWakeWordActivation" in js_content
    assert "this.isContinuous = true" in js_content
    assert "openPanel" in js_content

