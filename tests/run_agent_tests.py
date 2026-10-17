"""
Standalone test runner for JARVIS Agent Test Suite
"""
import sys
from pathlib import Path
import traceback
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from app import create_app
from database import get_db_connection, ensure_user_session
from services.jarvis_agent_service import jarvis_agent_service, JarvisIntent


def run_all():
    app = create_app()
    app.config["TESTING"] = True
    passed = 0
    failed = 0

    with app.test_client() as client:
        with app.app_context():
            tests = [
                ("TEST 1: How do I make tomato rice?", test_01_recipe_instructions_tomato_rice),
                ("TEST 2: How much tomato should I use? (Context-aware)", test_02_context_aware_how_much_tomato),
                ("TEST 3: What can I cook with tomato and rice?", test_03_ingredient_recipe_discovery),
                ("TEST 4: What is expiring?", test_04_expiry_query_real_data),
                ("TEST 5: Add milk to my pantry", test_05_inventory_add_real_database),
                ("TEST 6: Remove milk", test_06_inventory_remove_real_database),
                ("TEST 7: How much salt should I add?", test_07_cooking_guidance_how_much_salt),
                ("TEST 8: Hello (General chat)", test_08_general_chat_hello),
                ("TEST 9: Start a 10 minute timer", test_09_timer_action),
                ("TEST 10: Random non-food question", test_10_random_question_not_forced_to_recipe),
                ("TEST 11: HTTP /api/voice/interact endpoint", test_11_http_api_voice_interact_endpoint),
            ]

            for name, fn in tests:
                try:
                    fn(client)
                    print(f"  [PASS]: {name}")
                    passed += 1
                except Exception as e:
                    print(f"  [FAIL]: {name} - {e}")
                    traceback.print_exc()
                    failed += 1

    print("\n" + "="*50)
    print(f"JARVIS AGENT TEST SUITE: {passed} PASSED, {failed} FAILED")
    print("="*50)
    if failed > 0:
        sys.exit(1)


def test_01_recipe_instructions_tomato_rice(client):
    session_id = "test_agent_session_1"
    res = jarvis_agent_service.process_message("How do I make tomato rice?", session_id=session_id)
    assert res["status"] == "success"
    assert res["intent"] == JarvisIntent.RECIPE_INSTRUCTIONS
    reply = res["response"].lower()
    assert "tomato" in reply
    assert "rice" in reply
    assert "chai" not in reply
    assert "maggi" not in reply


def test_02_context_aware_how_much_tomato(client):
    session_id = "test_agent_session_2"
    jarvis_agent_service.process_message("How to make tomato rice?", session_id=session_id)
    res2 = jarvis_agent_service.process_message("How much tomato should I use?", session_id=session_id)
    assert res2["status"] == "success"
    assert res2["intent"] == JarvisIntent.COOKING_GUIDANCE
    reply = res2["response"].lower()
    assert "tomato" in reply
    assert any(w in reply for w in ["2", "3", "medium", "gram", "ripe", "cups", "chopped"])


def test_03_ingredient_recipe_discovery(client):
    session_id = "test_agent_session_3"
    res = jarvis_agent_service.process_message("What can I make with tomato and rice?", session_id=session_id)
    assert res["status"] == "success"
    assert res["intent"] == JarvisIntent.INGREDIENT_RECIPE_DISCOVERY
    reply = res["response"].lower()
    assert "tomato" in reply
    assert "rice" in reply


def test_04_expiry_query_real_data(client):
    session_id = "test_agent_session_4"
    ensure_user_session(session_id)
    conn = get_db_connection()
    conn.execute("DELETE FROM inventory WHERE session_id = ?", (session_id,))
    conn.execute("""
        INSERT INTO inventory (session_id, name, quantity, unit, expiry_date, status)
        VALUES (?, 'Fresh Milk', 1.0, 'L', '2026-10-10', 'soon')
    """, (session_id,))
    conn.commit()
    conn.close()

    res = jarvis_agent_service.process_message("What is expiring?", session_id=session_id)
    assert res["status"] == "success"
    assert res["intent"] == JarvisIntent.EXPIRY_QUERY


def test_05_inventory_add_real_database(client):
    session_id = "test_agent_session_5"
    ensure_user_session(session_id)
    res = jarvis_agent_service.process_message("Add 1L milk to my pantry", session_id=session_id)
    assert res["status"] == "success"
    assert res["intent"] == JarvisIntent.INVENTORY_ADD
    assert "add_inventory_item" in res["tools_called"]

    conn = get_db_connection()
    row = conn.execute("SELECT * FROM inventory WHERE session_id = ? AND name LIKE '%Milk%'", (session_id,)).fetchone()
    conn.close()
    assert row is not None


def test_06_inventory_remove_real_database(client):
    session_id = "test_agent_session_6"
    ensure_user_session(session_id)
    conn = get_db_connection()
    conn.execute("""
        INSERT INTO inventory (session_id, name, quantity, unit)
        VALUES (?, 'Amul Milk', 1.0, 'L')
    """, (session_id,))
    conn.commit()
    conn.close()

    res = jarvis_agent_service.process_message("Remove milk", session_id=session_id)
    assert res["status"] == "success"
    assert res["intent"] == JarvisIntent.INVENTORY_REMOVE
    assert "remove_inventory_item" in res["tools_called"]


def test_07_cooking_guidance_how_much_salt(client):
    session_id = "test_agent_session_7"
    jarvis_agent_service.process_message("How to make Tomato Rice?", session_id=session_id)
    res = jarvis_agent_service.process_message("How much salt should I add?", session_id=session_id)
    assert res["status"] == "success"
    assert res["intent"] == JarvisIntent.COOKING_GUIDANCE
    reply = res["response"].lower()
    assert "salt" in reply
    assert "tsp" in reply or "teaspoon" in reply or "taste" in reply


def test_08_general_chat_hello(client):
    session_id = "test_agent_session_8"
    res = jarvis_agent_service.process_message("Hello", session_id=session_id)
    assert res["status"] == "success"
    assert res["intent"] == JarvisIntent.GENERAL_CHAT


def test_09_timer_action(client):
    session_id = "test_agent_session_9"
    res = jarvis_agent_service.process_message("Start a 10 minute timer for boiling rice", session_id=session_id)
    assert res["status"] == "success"
    assert res["intent"] == JarvisIntent.TIMER_ACTION
    assert "set_recipe_timer" in res["tools_called"]


def test_10_random_question_not_forced_to_recipe(client):
    session_id = "test_agent_session_10"
    res = jarvis_agent_service.process_message("Who are you?", session_id=session_id)
    assert res["status"] == "success"
    assert res["intent"] == JarvisIntent.GENERAL_CHAT


def test_11_http_api_voice_interact_endpoint(client):
    with client.session_transaction() as sess:
        sess["session_id"] = "test_http_agent_session"

    res = client.post("/api/voice/interact", json={
        "query": "How to make tomato rice?"
    })
    assert res.status_code == 200
    data = res.get_json()
    assert data["status"] == "success"
    assert "tomato" in data["response"].lower()
    assert data["intent"] == "RECIPE_INSTRUCTIONS"


if __name__ == "__main__":
    run_all()
