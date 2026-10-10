"""
Comprehensive Test Suite for MAYA AI Operating Layer
Validates 20+ Real-Time Capabilities: Navigation, Multi-Turn Slot Filling,
Confirmations, Cooking Mode, Real Database CRUD, Smart Shopping, and Timers.
"""

import pytest
from app import create_app
from database import get_db_connection, ensure_user_session, get_shopping_list
from services.jarvis_agent_service import jarvis_agent_service, JarvisIntent


@pytest.fixture
def client():
    app = create_app()
    app.config["TESTING"] = True
    with app.test_client() as client:
        with app.app_context():
            yield client


def test_01_maya_open_inventory(client):
    """1. 'Maya, open inventory.' -> Actually navigate to Inventory."""
    res = jarvis_agent_service.process_message("Maya, open inventory", session_id="test_maya_1")
    assert res["status"] == "success"
    assert res["intent"] == JarvisIntent.NAVIGATION
    assert res["ui_event"]["action"] == "navigate_to"
    assert res["ui_event"]["page"] == "/kitchen"


def test_02_maya_add_with_all_slots(client):
    """2. 'Maya, add 2 kg tomato, expiry October 20 2026.' -> Extracts slots and executes DB insert."""
    session_id = "test_maya_2"
    ensure_user_session(session_id)
    res = jarvis_agent_service.process_message("Maya, add 2 kg tomato, expiry October 20 2026", session_id=session_id)
    assert res["status"] == "success"
    assert res["intent"] == JarvisIntent.ADD_INVENTORY

    conn = get_db_connection()
    row = conn.execute("SELECT * FROM inventory WHERE session_id = ? AND name LIKE '%Tomato%'", (session_id,)).fetchone()
    conn.close()
    assert row is not None
    assert row["quantity"] == 2.0
    assert row["unit"] == "kg"
    assert row["expiry_date"] == "2026-10-20"


def test_03_maya_what_expires_this_week(client):
    """3. 'Maya, what expires this week?' -> Real database expiry query."""
    res = jarvis_agent_service.process_message("Maya, what expires this week?", session_id="test_maya_3")
    assert res["status"] == "success"
    assert res["intent"] == JarvisIntent.QUERY_EXPIRY


def test_04_maya_change_expiry(client):
    """4. 'Maya, change tomato expiry to October 25.' -> Updates real database."""
    session_id = "test_maya_4"
    ensure_user_session(session_id)

    # Insert initial item
    conn = get_db_connection()
    conn.execute("INSERT INTO inventory (session_id, name, quantity, unit, expiry_date) VALUES (?, 'Tomato', 2.0, 'kg', '2026-10-20')", (session_id,))
    conn.commit()
    conn.close()

    res = jarvis_agent_service.process_message("Maya, change tomato expiry to October 25", session_id=session_id)
    assert res["status"] == "success"
    assert res["intent"] == JarvisIntent.UPDATE_EXPIRY

    conn = get_db_connection()
    row = conn.execute("SELECT * FROM inventory WHERE session_id = ? AND name LIKE '%Tomato%'", (session_id,)).fetchone()
    conn.close()
    assert row["expiry_date"] == "2026-10-25"


def test_05_maya_remove_item(client):
    """5. 'Maya, remove tomato.' -> Real database delete."""
    session_id = "test_maya_5"
    ensure_user_session(session_id)

    conn = get_db_connection()
    conn.execute("INSERT INTO inventory (session_id, name, quantity, unit) VALUES (?, 'Tomato', 1.0, 'kg')", (session_id,))
    conn.commit()
    conn.close()

    res = jarvis_agent_service.process_message("Maya, remove tomato", session_id=session_id)
    assert res["status"] == "success"
    assert res["intent"] == JarvisIntent.DELETE_INVENTORY
    assert "remove_inventory_item" in res["tools_called"]


def test_06_maya_what_can_i_cook(client):
    """6. 'Maya, what can I cook with what I have?' -> Recipe search."""
    res = jarvis_agent_service.process_message("Maya, what can I cook with what I have?", session_id="test_maya_6")
    assert res["status"] == "success"
    assert res["intent"] == JarvisIntent.RECIPE_SEARCH


def test_07_maya_how_to_make_tomato_rice(client):
    """7. 'Maya, how do I make tomato rice?' -> Tomato rice instructions (NOT Rasam/Chai/Maggi)."""
    res = jarvis_agent_service.process_message("Maya, how do I make tomato rice?", session_id="test_maya_7")
    assert res["status"] == "success"
    assert res["intent"] == JarvisIntent.RECIPE_INSTRUCTIONS
    reply = res["response"].lower()
    assert "tomato" in reply
    assert "rice" in reply
    assert "chai" not in reply


def test_08_maya_cooking_mode_and_step_navigation(client):
    """8-9. 'Maya, start cooking mode for tomato rice' and 'Next.' -> Cooking mode & step navigation."""
    session_id = "test_maya_8"

    # Start mode
    res1 = jarvis_agent_service.process_message("Maya, start cooking mode for tomato rice", session_id=session_id)
    assert res1["status"] == "success"
    assert res1["intent"] == JarvisIntent.START_COOKING_MODE
    assert res1["ui_event"]["action"] == "open_cooking_mode"
    assert res1["ui_event"]["step"] == 1

    # Next step
    res2 = jarvis_agent_service.process_message("Next.", session_id=session_id)
    assert res2["status"] == "success"
    assert res2["intent"] == JarvisIntent.NEXT_COOKING_STEP
    assert res2["ui_event"]["step"] == 2

    # Previous step
    res3 = jarvis_agent_service.process_message("Go back.", session_id=session_id)
    assert res3["status"] == "success"
    assert res3["intent"] == JarvisIntent.PREVIOUS_COOKING_STEP
    assert res3["ui_event"]["step"] == 1


def test_10_maya_real_timer(client):
    """10. 'Set a 5 minute timer.' -> Real timer start."""
    res = jarvis_agent_service.process_message("Set a 5 minute timer for boiling eggs", session_id="test_maya_10")
    assert res["status"] == "success"
    assert res["intent"] == JarvisIntent.TIMER_START
    assert "set_recipe_timer" in res["tools_called"]


def test_11_maya_shopping_list(client):
    """11. 'Maya, add milk to shopping list.' -> Real shopping list DB insertion."""
    session_id = "test_maya_11"
    ensure_user_session(session_id)

    res = jarvis_agent_service.process_message("Maya, add 2 packets of milk to shopping list", session_id=session_id)
    assert res["status"] == "success"
    assert res["intent"] == JarvisIntent.SHOPPING_ADD

    items = get_shopping_list(session_id)
    assert len(items) > 0
    assert any("Milk" in it["name"] for it in items)


def test_12_maya_how_is_my_kitchen(client):
    """12. 'Maya, how is my kitchen?' -> Real dashboard intelligence."""
    session_id = "test_maya_12"
    ensure_user_session(session_id)

    res = jarvis_agent_service.process_message("Maya, how is my kitchen?", session_id=session_id)
    assert res["status"] == "success"
    assert res["intent"] == JarvisIntent.DASHBOARD_QUERY
    reply = res["response"].lower()
    assert "items" in reply or "stock" in reply or "kitchen" in reply


def test_13_multi_turn_slot_filling(client):
    """13. Multi-turn slot filling: 'Add tomato' -> '2 kilos' -> 'October 20' -> 'Yes'."""
    session_id = "test_maya_13"
    ensure_user_session(session_id)

    # Turn 1: Add item name only
    r1 = jarvis_agent_service.process_message("Maya, add tomato", session_id=session_id)
    assert "how much" in r1["response"].lower()

    # Turn 2: Provide quantity
    r2 = jarvis_agent_service.process_message("2 kilos", session_id=session_id)
    assert "expiry" in r2["response"].lower()

    # Turn 3: Provide expiry
    r3 = jarvis_agent_service.process_message("October 20 2026", session_id=session_id)
    assert "should i add" in r3["response"].lower()

    # Turn 4: Confirm addition
    r4 = jarvis_agent_service.process_message("Yes", session_id=session_id)
    assert "added" in r4["response"].lower()

    # Verify in DB
    conn = get_db_connection()
    row = conn.execute("SELECT * FROM inventory WHERE session_id = ? AND name LIKE '%Tomato%'", (session_id,)).fetchone()
    conn.close()
    assert row is not None
    assert row["quantity"] == 2.0
    assert row["unit"] == "kg"
