"""
Maya AI 3.0 — Comprehensive Test & Verification Suite
Validates:
1. Status and Language configuration (English, Tamil).
2. Wake-word integration and UI asset linkages.
3. My Kitchen, Use First, Food Rescue, Smart Cart, and Price Intelligence voice commands.
4. Input parameter boundary validation & missing field prompts.
5. Action safety & explicit confirmation flow (Yes / No).
6. Multi-turn contextual dialogue with pronoun and recipe ingredient resolution.
7. User session boundary isolation.
"""

import os
import json
import pytest
from app import create_app
from database import get_db_connection, ensure_user_session, get_cart_items
from services.inventory_service import inventory_service
from services.maya_context_service import maya_context_service


@pytest.fixture
def client():
    app = create_app()
    app.config["TESTING"] = True
    app.config["WTF_CSRF_ENABLED"] = False
    with app.test_client() as client:
        with client.session_transaction() as sess:
            sess["session_id"] = "test_maya_suite_user"
        yield client


def test_01_maya_status_and_metadata(client):
    """Verify assistant metadata, status, version 3.0, and priority languages."""
    res = client.get("/api/maya/status")
    assert res.status_code == 200
    data = res.get_json()
    assert data["name"] == "Maya AI 3.0"
    assert data["version"] == "3.0.0"
    assert data["wake_word"] == "Hey Maya"
    lang_codes = [l["code"] for l in data["languages"]]
    assert "en" in lang_codes
    assert "ta" in lang_codes


def test_02_maya_language_detection_and_greetings(client):
    """Test bilingual greetings in English and Tamil."""
    # 1. English
    res_en = client.post("/api/maya/chat", json={"text": "Hello Maya", "language": "en"})
    assert res_en.status_code == 200
    assert "Maya" in res_en.get_json()["spoken_text"]

    # 2. Tamil script
    res_ta = client.post("/api/maya/chat", json={"text": "வணக்கம்", "language": "ta"})
    assert res_ta.status_code == 200
    assert "மாயா" in res_ta.get_json()["spoken_text"] or "வணக்கம்" in res_ta.get_json()["spoken_text"]


def test_03_inventory_queries_and_stats(client):
    """Test inventory listing and quantity queries."""
    session_id = "test_maya_inv_user"
    ensure_user_session(session_id)

    # Clean existing rows for test session
    conn = get_db_connection()
    conn.execute("DELETE FROM inventory WHERE session_id = ?", (session_id,))
    conn.commit()
    conn.close()

    inventory_service.add_item(session_id, "Whole Milk", "Dairy", 2.0, "L", cost=120.0)

    with client.session_transaction() as sess:
        sess["session_id"] = session_id

    # 1. General list
    res_list = client.post("/api/maya/chat", json={"text": "What products do I have?", "language": "en"})
    assert res_list.status_code == 200
    assert "Whole Milk" in res_list.get_json()["spoken_text"]

    # 2. Specific quantity query
    res_qty = client.post("/api/maya/chat", json={"text": "How much milk is available?", "language": "en"})
    assert res_qty.status_code == 200
    assert "2.0 L" in res_qty.get_json()["spoken_text"]


def test_04_inventory_add_validation_missing_details(client):
    """Verify that adding without quantity asks for missing details rather than inventing values."""
    session_id = "test_maya_add_val_user"
    ensure_user_session(session_id)
    with client.session_transaction() as sess:
        sess["session_id"] = session_id

    # Omit quantity -> Maya must ask for quantity & unit
    res_missing = client.post("/api/maya/chat", json={"text": "Add Complan to my kitchen", "language": "en"})
    assert res_missing.status_code == 200
    spoken = res_missing.get_json()["spoken_text"].lower()
    assert "how much" in spoken and "specify" in spoken

    # Add with quantity -> Success
    res_ok = client.post("/api/maya/chat", json={"text": "Add 500 g Complan to kitchen", "language": "en"})
    assert res_ok.status_code == 200
    assert "successfully added" in res_ok.get_json()["spoken_text"].lower()


def test_05_destructive_action_confirmation_cancellation(client):
    """Verify that sensitive actions require confirmation, and saying 'no' cancels safely."""
    session_id = "test_maya_confirm_cancel_user"
    ensure_user_session(session_id)
    item = inventory_service.add_item(session_id, "Danger Item", "Pantry", 1.0, "kg")

    with client.session_transaction() as sess:
        sess["session_id"] = session_id

    # 1. Request delete -> Maya must ask for confirmation
    res_del = client.post("/api/maya/chat", json={"text": "Delete Danger Item", "language": "en"})
    assert res_del.status_code == 200
    assert res_del.get_json().get("requires_confirmation") is True

    # 2. Say No / Cancel
    res_cancel = client.post("/api/maya/chat", json={"text": "No, cancel", "language": "en"})
    assert res_cancel.status_code == 200
    assert "cancelled" in res_cancel.get_json()["spoken_text"].lower()

    # Item must still exist in database
    pantry = inventory_service.get_inventory(session_id)
    assert any(i["id"] == item["id"] for i in pantry)


def test_06_destructive_action_confirmation_execution(client):
    """Verify that confirming 'yes' executes the pending sensitive deletion."""
    session_id = "test_maya_confirm_exec_user"
    ensure_user_session(session_id)
    item = inventory_service.add_item(session_id, "Obsolescent Oats", "Pantry", 1.0, "pack")

    with client.session_transaction() as sess:
        sess["session_id"] = session_id

    # 1. Request delete
    res_del = client.post("/api/maya/chat", json={"text": "Delete Obsolescent Oats", "language": "en"})
    assert res_del.status_code == 200
    assert res_del.get_json().get("requires_confirmation") is True

    # 2. Confirm with 'yes'
    res_confirm = client.post("/api/maya/chat", json={"text": "Yes, confirm", "language": "en"})
    assert res_confirm.status_code == 200
    assert "removed" in res_confirm.get_json()["spoken_text"].lower()

    # Item must be deleted from database
    pantry = inventory_service.get_inventory(session_id)
    assert not any(i["id"] == item["id"] for i in pantry)


def test_07_contextual_recipe_to_cart_dialogue(client):
    """Test multi-turn flow: Ask recipe -> Add ingredients to cart -> Confirmation -> Added."""
    session_id = "test_maya_recipe_cart_user"
    ensure_user_session(session_id)
    with client.session_transaction() as sess:
        sess["session_id"] = session_id

    # Turn 1: Recipe recommendation
    res1 = client.post("/api/maya/chat", json={"text": "What can I cook today?", "language": "en"})
    assert res1.status_code == 200
    assert "recipe" in res1.get_json() or "make" in res1.get_json()["spoken_text"]

    # Turn 2: Add ingredients to cart -> prompts confirmation
    res2 = client.post("/api/maya/chat", json={"text": "Add the ingredients to my cart", "language": "en"})
    assert res2.status_code == 200
    assert res2.get_json().get("requires_confirmation") is True

    # Turn 3: Confirm
    res3 = client.post("/api/maya/chat", json={"text": "yes", "language": "en"})
    assert res3.status_code == 200
    assert "added" in res3.get_json()["spoken_text"].lower()

    # Verify items exist in shopping cart
    cart_items = get_cart_items(session_id)
    assert len(cart_items) > 0


def test_08_use_first_and_expiry_queries(client):
    """Verify Use First queries for expiring and expired products."""
    session_id = "test_maya_expiry_user"
    ensure_user_session(session_id)
    inventory_service.add_item(session_id, "Curd", "Dairy", 1.0, "L", expiry_date="2026-11-24")

    with client.session_transaction() as sess:
        sess["session_id"] = session_id

    # Expiring today
    res = client.post("/api/maya/chat", json={"text": "What expires today?", "language": "en"})
    assert res.status_code == 200
    assert "curd" in res.get_json()["spoken_text"].lower() or "expiring" in res.get_json()["spoken_text"].lower()


def test_09_spending_and_insights_queries(client):
    """Verify monthly spend and kitchen summary queries."""
    session_id = "test_maya_insights_user"
    ensure_user_session(session_id)
    with client.session_transaction() as sess:
        sess["session_id"] = session_id

    res_spend = client.post("/api/maya/chat", json={"text": "How much did I spend this month?", "language": "en"})
    assert res_spend.status_code == 200
    assert "spent" in res_spend.get_json()["spoken_text"].lower()

    res_summary = client.post("/api/maya/chat", json={"text": "Give me my kitchen summary", "language": "en"})
    assert res_summary.status_code == 200
    assert "summary" in res_summary.get_json()["spoken_text"].lower()


def test_10_tamil_voice_workflow(client):
    """Verify core commands in Tamil."""
    session_id = "test_maya_tamil_user"
    ensure_user_session(session_id)
    inventory_service.add_item(session_id, "அரிசி (Rice)", "Pantry", 5.0, "kg")

    with client.session_transaction() as sess:
        sess["session_id"] = session_id

    # 1. Pantry items in Tamil
    r1 = client.post("/api/maya/chat", json={"text": "பொருட்கள் என்ன இருக்கு", "language": "ta"})
    assert r1.status_code == 200
    assert "சமையலறையில்" in r1.get_json()["spoken_text"] or "பொருட்கள்" in r1.get_json()["spoken_text"]

    # 2. Recipe in Tamil
    r2 = client.post("/api/maya/chat", json={"text": "என்ன சமைக்கலாம்", "language": "ta"})
    assert r2.status_code == 200
    assert "சமைக்கலாம்" in r2.get_json()["spoken_text"]


def test_11_session_isolation_security(client):
    """Verify strict session isolation between User A and User B."""
    session_a = "maya_user_a_private"
    session_b = "maya_user_b_private"
    ensure_user_session(session_a)
    ensure_user_session(session_b)

    inventory_service.add_item(session_a, "Top Secret Saffron", "Spices", 1.0, "g")

    # User B asks for items
    with client.session_transaction() as sess:
        sess["session_id"] = session_b

    r = client.post("/api/maya/chat", json={"text": "What products do I have?", "language": "en"})
    assert r.status_code == 200
    # Must NOT leak User A's saffron
    assert "Saffron" not in r.get_json()["spoken_text"]


def test_12_frontend_assets_integrity():
    """Verify that all Maya AI 3.0 static assets exist and are linked in base.html."""
    base_dir = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
    assert os.path.exists(os.path.join(base_dir, "static", "css", "maya.css"))
    assert os.path.exists(os.path.join(base_dir, "static", "js", "maya_audio.js"))
    assert os.path.exists(os.path.join(base_dir, "static", "js", "maya_wakeword.js"))
    assert os.path.exists(os.path.join(base_dir, "static", "js", "maya.js"))

    base_html = open(os.path.join(base_dir, "templates", "base.html"), encoding="utf-8").read()
    assert "maya.css" in base_html
    assert "maya_audio.js" in base_html
    assert "maya_wakeword.js" in base_html
    assert "maya.js" in base_html
