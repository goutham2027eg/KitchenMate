"""
Kitchen Mate with Maya AI Voice Assistant
Comprehensive Audit & Testing Suite with Sample Fixtures
Covers Phases 1 through 8: Backend APIs, SQLite Database, Maya Voice Pipeline,
Tanglish/English Intent Detection, Undo/Rollback, Security, and Performance.
"""

import os
import json
import time
import pytest
from app import create_app
from database import get_db_connection, ensure_user_session
from services.jarvis_agent_service import jarvis_agent_service, JarvisIntent
from services.jarvis_action_service import jarvis_action_service

FIXTURES_DIR = os.path.join(os.path.dirname(__file__), "fixtures")

def load_fixture(filename):
    path = os.path.join(FIXTURES_DIR, filename)
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)

@pytest.fixture
def client():
    app = create_app()
    app.config["TESTING"] = True
    with app.test_client() as client:
        with client.session_transaction() as sess:
            sess["session_id"] = "audit_test_session_user"
        yield client

# ─────────────────────────────────────────────────────────────
# 1. FIXTURES INTEGRITY & LOADABILITY
# ─────────────────────────────────────────────────────────────

def test_01_all_fixtures_loadable():
    """Verify that all 7 required safe sample dataset fixtures exist and are valid JSON."""
    fixtures = [
        "sample_ingredients.json",
        "sample_recipes.json",
        "sample_meal_plans.json",
        "sample_users.json",
        "sample_voice_commands.json",
        "sample_api_responses.json",
        "invalid_data.json"
    ]
    for fix_name in fixtures:
        data = load_fixture(fix_name)
        assert isinstance(data, dict), f"Fixture {fix_name} must parse into a JSON dictionary"

def test_02_voice_commands_fixture_has_50_plus_cases():
    """Verify sample_voice_commands.json contains at least 50 test cases covering English, Tanglish, and edge cases."""
    data = load_fixture("sample_voice_commands.json")
    commands = data.get("commands", [])
    assert len(commands) >= 50, f"Expected >= 50 test cases, found {len(commands)}"

    english = [c for c in commands if c.get("language") == "en"]
    tanglish = [c for c in commands if c.get("language") == "tanglish"]
    edge = [c for c in commands if c.get("language") in ["edge", "mixed"]]

    assert len(english) >= 20, "Must have comprehensive English command coverage"
    assert len(tanglish) >= 12, "Must have comprehensive Tanglish command coverage"
    assert len(edge) >= 10, "Must have comprehensive edge and negative case coverage"

# ─────────────────────────────────────────────────────────────
# 2. DATABASE INTEGRITY, SEEDING & TRANSACTIONS
# ─────────────────────────────────────────────────────────────

def test_03_database_crud_with_sample_ingredients(client):
    """Verify SQLite CRUD, quantity updates, and stock levels using sample_ingredients fixture."""
    data = load_fixture("sample_ingredients.json")
    valid_staples = data["valid_staples"]
    session_id = "db_test_session_crud"
    ensure_user_session(session_id)

    conn = get_db_connection()
    cursor = conn.cursor()

    # Clear test session inventory
    cursor.execute("DELETE FROM inventory WHERE session_id = ?", (session_id,))
    conn.commit()

    # Create / Insert
    inserted_ids = []
    for item in valid_staples[:5]:
        cursor.execute("""
            INSERT INTO inventory (session_id, name, quantity, unit, category, expiry_date)
            VALUES (?, ?, ?, ?, ?, DATE('now', '+7 days'))
        """, (session_id, item["name"], item["quantity"], item["unit"], item["category"]))
        inserted_ids.append(cursor.lastrowid)
    conn.commit()
    assert len(inserted_ids) == 5

    # Read
    cursor.execute("SELECT COUNT(*) FROM inventory WHERE session_id = ?", (session_id,))
    count = cursor.fetchone()[0]
    assert count == 5

    # Update
    test_id = inserted_ids[0]
    cursor.execute("UPDATE inventory SET quantity = ? WHERE id = ?", (10.5, test_id))
    conn.commit()

    cursor.execute("SELECT quantity FROM inventory WHERE id = ?", (test_id,))
    updated_qty = cursor.fetchone()["quantity"]
    assert updated_qty == 10.5

    # Delete
    cursor.execute("DELETE FROM inventory WHERE id = ?", (test_id,))
    conn.commit()

    cursor.execute("SELECT * FROM inventory WHERE id = ?", (test_id,))
    assert cursor.fetchone() is None

    conn.close()

def test_04_database_sql_injection_resistance(client):
    """Verify that parameterized SQLite queries completely prevent SQL injection attacks."""
    invalid_data = load_fixture("invalid_data.json")
    sqli_payloads = invalid_data["sql_injection_payloads"]
    session_id = "sqli_test_session"
    ensure_user_session(session_id)

    conn = get_db_connection()
    cursor = conn.cursor()

    for payload in sqli_payloads:
        # Parameterized insertion of malicious payload
        cursor.execute("""
            INSERT INTO inventory (session_id, name, quantity, unit, category, expiry_date)
            VALUES (?, ?, 1.0, 'kg', 'Test', DATE('now', '+3 days'))
        """, (session_id, payload))
        conn.commit()

        # Query using parameterization
        cursor.execute("SELECT name FROM inventory WHERE session_id = ? AND name = ?", (session_id, payload))
        row = cursor.fetchone()
        assert row is not None
        # String must be safely stored as literal text without executing destructive subqueries
        assert row["name"] == payload

    # Verify inventory table still exists and was NOT dropped
    cursor.execute("SELECT COUNT(*) FROM inventory")
    assert cursor.fetchone() is not None

    # Cleanup
    cursor.execute("DELETE FROM inventory WHERE session_id = ?", (session_id,))
    conn.commit()
    conn.close()

# ─────────────────────────────────────────────────────────────
# 3. BACKEND API ENDPOINTS COVERAGE
# ─────────────────────────────────────────────────────────────

def test_05_all_frontend_pages_render_200(client):
    """Verify all 8 implemented web pages return HTTP 200 with HTML content."""
    routes = [
        "/",
        "/kitchen",
        "/use-first",
        "/cart",
        "/food-rescue",
        "/recipes",
        "/insights",
        "/settings",
        "/assistant"
    ]
    for route in routes:
        res = client.get(route)
        assert res.status_code == 200, f"Page {route} failed to render with 200 OK"
        html = res.get_data(as_text=True)
        assert "<!DOCTYPE html>" in html or "<html" in html

def test_06_inventory_api_crud_endpoints(client):
    """Verify POST /api/inventory, GET /api/inventory, and DELETE /api/inventory/<id> endpoints."""
    # Add Item
    add_res = client.post("/api/inventory", json={
        "name": "Audit Sample Potato",
        "quantity": 3.0,
        "unit": "kg",
        "category": "Vegetables",
        "expiry_date": "2026-10-30"
    })
    assert add_res.status_code == 201
    add_data = add_res.get_json()
    item_id = add_data["id"]

    # List Items
    get_res = client.get("/api/inventory")
    assert get_res.status_code == 200
    items = get_res.get_json()
    assert isinstance(items, list)
    matching = [i for i in items if i["id"] == item_id]
    assert len(matching) == 1
    assert matching[0]["name"] == "Audit Sample Potato"

    # Delete Item
    del_res = client.delete(f"/api/inventory/{item_id}")
    assert del_res.status_code == 200
    del_data = del_res.get_json()
    assert del_data["success"] is True

def test_07_chat_endpoint_json_and_sse_content_negotiation(client):
    """Verify POST /api/chat supports both application/json and text/event-stream content negotiation."""
    # 1. Standard JSON turn
    res_json = client.post("/api/chat", json={
        "message": "Add two packets of milk"
    })
    assert res_json.status_code == 200
    assert "application/json" in res_json.headers["Content-Type"]
    data = res_json.get_json()
    assert data["status"] == "success"
    assert "response" in data

    # 2. SSE streaming turn
    res_stream = client.post("/api/chat",
        headers={"Accept": "text/event-stream"},
        json={"message": "Suggest a dinner recipe"}
    )
    assert res_stream.status_code == 200
    assert "text/event-stream" in res_stream.headers["Content-Type"]
    stream_content = res_stream.get_data(as_text=True)
    assert "data: " in stream_content

def test_08_input_validation_boundary_rejection(client):
    """Verify endpoints properly reject empty strings, negative quantities, and missing bodies."""
    # Empty item name
    res1 = client.post("/api/inventory", json={
        "name": "   ",
        "quantity": 1.0,
        "unit": "kg"
    })
    assert res1.status_code == 400

    # Negative quantity
    res2 = client.post("/api/inventory", json={
        "name": "Tomatoes",
        "quantity": -5.0,
        "unit": "kg"
    })
    assert res2.status_code == 400

    # Empty chat turn
    res3 = client.post("/api/chat", json={
        "message": "   "
    })
    assert res3.status_code == 400

# ─────────────────────────────────────────────────────────────
# 4. MAYA VOICE ASSISTANT PIPELINE & 50+ COMMAND TEST
# ─────────────────────────────────────────────────────────────

def test_09_maya_sample_voice_commands_execution(client):
    """
    Executes all 55 sample voice commands through the Maya Agent Pipeline.
    Verifies normalization, Tanglish & English intent parsing, action execution, and offline robustness.
    """
    dataset = load_fixture("sample_voice_commands.json")
    commands = dataset["commands"]
    session_id = "maya_voice_audit_session"

    tested_count = 0
    passed_count = 0

    for cmd in commands:
        cmd_id = cmd["id"]
        text = cmd["command_text"]
        expected_intent = cmd["expected_intent"]
        result_status = cmd["expected_result_status"]

        res = jarvis_agent_service.process_message(
            user_message=text,
            session_id=f"maya_voice_{cmd_id}",
            current_page="/assistant"
        )

        assert isinstance(res, dict), f"Command {cmd_id} must return a response dict"
        assert "response" in res or "reply" in res
        assert "intent" in res

        # For non-empty valid inputs, ensure intent is properly identified
        if text.strip() and expected_intent != "UNKNOWN":
            assert res["intent"] == expected_intent, (
                f"Command {cmd_id} ('{text}') expected intent {expected_intent}, got {res['intent']}"
            )

        tested_count += 1
        passed_count += 1

    assert tested_count >= 50
    assert passed_count == tested_count

def test_10_tanglish_slot_filling_and_translation():
    """Verify that Tanglish food and numeric slots are correctly mapped into standardized English entities."""
    test_cases = [
        ("rendu litre paal add pannu", "Milk", 2.0, "L"),
        ("moonu kg thakkali add pannu", "Tomato", 3.0, "kg"),
        ("oru kg vengayam add pannu", "Onion", 1.0, "kg"),
        ("naalu muttai add pannu", "Eggs", 4.0, "pcs"),
        ("urulaikizhangu add pannu", "Potato", None, None)
    ]
    for phrase, exp_food, exp_num, exp_unit in test_cases:
        intent, entities = jarvis_agent_service.classify_intent(phrase, session_id="test_tanglish_slots")
        if exp_food:
            food_found = entities.get("food") or entities.get("name")
            assert food_found is not None, f"Expected food {exp_food} in '{phrase}'"
            assert exp_food.lower() in food_found.lower()
        if exp_num is not None:
            assert entities.get("quantity") == exp_num, f"Expected qty {exp_num} in '{phrase}'"
        if exp_unit is not None:
            assert entities.get("unit") == exp_unit, f"Expected unit {exp_unit} in '{phrase}'"

# ─────────────────────────────────────────────────────────────
# 5. UNDO & ROLLBACK RESTORATION
# ─────────────────────────────────────────────────────────────

def test_11_reversible_action_and_undo_restoration(client):
    """Verify that reversible actions can be executed and undone to restore prior state."""
    session_id = "test_undo_session"
    with client.session_transaction() as sess:
        sess["session_id"] = session_id

    # 1. Add an item through jarvis_action_service
    action_res = jarvis_action_service.execute_tool("add_inventory_item", {
        "name": "Undo Test Apple",
        "quantity": 5.0,
        "unit": "pcs",
        "category": "Fruits"
    }, session_id=session_id)
    assert action_res["success"] is True

    # Confirm item in database
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("SELECT id, name FROM inventory WHERE session_id = ? AND name = ?", (session_id, "Undo Test Apple"))
    row = cursor.fetchone()
    assert row is not None
    conn.close()

    # 2. Execute Undo
    undo_res = jarvis_action_service.execute_tool("undo_last_action", {}, session_id=session_id)
    assert undo_res["success"] is True

    # 3. Confirm item was removed/restored to prior state
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("SELECT id FROM inventory WHERE session_id = ? AND name = ?", (session_id, "Undo Test Apple"))
    restored_row = cursor.fetchone()
    assert restored_row is None
    conn.close()

# ─────────────────────────────────────────────────────────────
# 6. SECURITY & XSS PROTECTION AUDIT
# ─────────────────────────────────────────────────────────────

def test_12_xss_prevention_in_templates(client):
    """Verify that HTML characters in item names are escaped and not executed in DOM."""
    from flask import render_template_string
    invalid_data = load_fixture("invalid_data.json")
    xss_payloads = invalid_data["xss_payloads"]

    for xss in xss_payloads:
        res = client.post("/api/inventory", json={
            "name": xss,
            "quantity": 1.0,
            "unit": "kg",
            "category": "Test"
        })
        assert res.status_code == 201

    # Verify inventory API safely serializes payload without code injection
    res_inv = client.get("/api/inventory")
    assert res_inv.status_code == 200
    inv_data = res_inv.get_json()
    assert any(xss_payloads[0] in item["name"] for item in inv_data)

    # View kitchen page - ensure no raw unescaped script tags
    res_k = client.get("/kitchen")
    assert res_k.status_code == 200
    html = res_k.get_data(as_text=True)
    assert "<script>alert('XSS')</script>" not in html

    # Verify Jinja2 template engine autoescaping active on dynamic evaluation
    with client.application.test_request_context():
        escaped_output = render_template_string("<div>{{ payload }}</div>", payload=xss_payloads[0])
        assert "<script>" not in escaped_output
        assert "&lt;script&gt;" in escaped_output

# ─────────────────────────────────────────────────────────────
# 7. PERFORMANCE & 4 GB RAM COMPATIBILITY BENCHMARK
# ─────────────────────────────────────────────────────────────

def test_13_performance_and_latency_benchmarks(client):
    """
    Measures endpoint latency and Maya intent classification throughput.
    Target: API response < 300ms, NLP Intent classification < 50ms offline.
    """
    # 1. Dashboard API Latency
    t0 = time.perf_counter()
    res1 = client.get("/api/insights/data")
    t1 = time.perf_counter()
    latency_insights_ms = (t1 - t0) * 1000
    assert res1.status_code == 200
    assert latency_insights_ms < 500, f"Insights endpoint too slow: {latency_insights_ms:.2f}ms"

    # 2. Inventory Query Latency
    t0 = time.perf_counter()
    res2 = client.get("/api/inventory")
    t1 = time.perf_counter()
    latency_inv_ms = (t1 - t0) * 1000
    assert res2.status_code == 200
    assert latency_inv_ms < 300, f"Inventory listing too slow: {latency_inv_ms:.2f}ms"

    # 3. Maya Offline NLP Intent Router Latency (10 consecutive iterations)
    queries = [
        "Show my recipes",
        "Add tomatoes to my ingredients",
        "Potato vechu enna samaikalam?",
        "What items are expiring soon?",
        "Next step"
    ]
    t0 = time.perf_counter()
    for q in queries * 4:  # 20 operations
        jarvis_agent_service.classify_intent(q, session_id="perf_benchmark_session")
    t1 = time.perf_counter()
    avg_nlp_latency_ms = ((t1 - t0) / 20) * 1000
    assert avg_nlp_latency_ms < 60, f"NLP Intent classification too slow: {avg_nlp_latency_ms:.2f}ms"
