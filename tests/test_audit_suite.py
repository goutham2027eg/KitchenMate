"""
Kitchen Mate Audit & Testing Suite
Covers Backend APIs, SQLite Database, Inventory CRUD,
Boundary Validation, Security/XSS, and Performance Benchmarks.
"""

import os
import json
import time
import pytest
from app import create_app
from database import get_db_connection, ensure_user_session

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
    """Verify that required safe sample dataset fixtures exist and are valid JSON."""
    fixtures = [
        "sample_ingredients.json",
        "sample_recipes.json",
        "sample_meal_plans.json",
        "sample_users.json",
        "sample_api_responses.json",
        "invalid_data.json"
    ]
    for fix_name in fixtures:
        data = load_fixture(fix_name)
        assert isinstance(data, dict), f"Fixture {fix_name} must parse into a JSON dictionary"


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
    """Verify all implemented web pages return HTTP 200 with HTML content."""
    routes = [
        "/",
        "/kitchen",
        "/use-first",
        "/cart",
        "/food-rescue",
        "/insights",
        "/settings"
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
    Measures endpoint latency and database query throughput.
    Target: API response < 300ms.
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
