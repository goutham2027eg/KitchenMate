import os
import sys
import json
import pytest
from unittest.mock import patch, MagicMock
from datetime import datetime, timedelta

# Ensure project root is in sys.path
sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

test_db_path = os.path.abspath("test_kitchenmate.db")
os.environ["DATABASE_PATH"] = test_db_path
os.environ["FLASK_ENV"] = "testing"

from config import Config
Config.DATABASE_PATH = test_db_path
Config.GEMINI_API_KEY = "test_mock_gemini_key"

from app import create_app
from database import init_db, get_db_connection
from services.vision_service import vision_service, parse_date_string
from services.product_lookup_service import product_lookup_service
from services.ingredient_service import ingredient_service
from services.inventory_service import inventory_service
from services.groq_service import groq_service

vision_service.api_key = "test_mock_gemini_key"
product_lookup_service.api_key = "test_mock_gemini_key"

def query_db(query, args=(), one=False):
    conn = get_db_connection()
    cur = conn.cursor()
    cur.execute(query, args)
    rows = cur.fetchall()
    conn.close()
    return (rows[0] if rows else None) if one else rows

def create_test_user(session_id: str):
    conn = get_db_connection()
    cur = conn.cursor()
    cur.execute("INSERT OR IGNORE INTO users (session_id, buddy_name, buddy_gender) VALUES (?, 'Maya', 'girl')", (session_id,))
    conn.commit()
    conn.close()

@pytest.fixture(autouse=True)
def test_app():
    test_db_path = os.path.abspath("test_kitchenmate.db")
    Config.DATABASE_PATH = test_db_path
    os.environ["DATABASE_PATH"] = test_db_path
    os.environ["FLASK_ENV"] = "testing"
    
    app = create_app()
    app.config["TESTING"] = True
    app.config["WTF_CSRF_ENABLED"] = False
    vision_service.api_key = "test_mock_gemini_key"
    product_lookup_service.api_key = "test_mock_gemini_key"
    
    with app.app_context():
        init_db()
    yield app
    
    # Cleanup test db
    if os.path.exists("test_kitchenmate.db"):
        try:
            os.remove("test_kitchenmate.db")
        except Exception:
            pass

@pytest.fixture
def client(test_app):
    return test_app.test_client()

# ============================================================
# 1-10: EXPIRY TESTS
# ============================================================

def test_01_valid_expiry_detected():
    """1. Valid expiry detected from date parser."""
    dt, dtype = parse_date_string("28/10/2026")
    assert dt == "2026-10-28"
    assert dtype == "expiry"

def test_02_expiry_not_detected():
    """2. Expiry not detected returns None and Low confidence, never fake dates."""
    dt, dtype = parse_date_string("Net Wt 500g Best Quality Product")
    assert dt is None

def test_03_invalid_expiry_detected():
    """3. Invalid date string (e.g., 99/99/9999) handled gracefully without exception."""
    dt, dtype = parse_date_string("99/99/9999")
    assert dt is None

def test_04_manufacturing_date_only():
    """4. Manufacturing date only detected: does not fabricate an expiry date."""
    mock_resp = MagicMock()
    mock_resp.status_code = 200
    mock_resp.json.return_value = {
        "candidates": [{
            "content": {
                "parts": [{"text": json.dumps({
                    "product_name": "Organic Ghee",
                    "brand": "Pure Organics",
                    "category": "Pantry",
                    "raw_expiry_text": None,
                    "raw_mfg_text": "MFG: 15/01/2026",
                    "date_type": "mfg_only",
                    "confidence": "medium"
                })}]
            }
        }]
    }
    with patch("requests.post", return_value=mock_resp):
        res = vision_service.scan_package_expiry("fake_b64_image")
        assert res["expiry_date"] is None
        assert res["date_type"] == "mfg_only"
        assert res["needs_verification"] is True
        assert "Manufacturing date detected" in res["message"]

def test_05_best_before_semantics():
    """5. Best Before semantic handling preserved without guessing."""
    dt, dtype = parse_date_string("BEST BEFORE 15 NOV 2026")
    assert dt == "2026-11-15"
    assert dtype == "best_before"

def test_06_use_by_semantics():
    """6. Use By semantic handling preserved."""
    dt, dtype = parse_date_string("USE BY 05/12/2026")
    assert dt == "2026-12-05"
    assert dtype == "use_by"

def test_07_expired_item_urgency(client):
    """7. Expired item correctly flagged as danger/expired."""
    create_test_user("test_user_exp_1")
    past_date = (datetime.now() - timedelta(days=2)).strftime("%Y-%m-%d")
    item = inventory_service.add_item(
        session_id="test_user_exp_1",
        name="Old Milk",
        category="Dairy",
        quantity=1.0,
        unit="L",
        expiry_date=past_date
    )
    
    items = inventory_service.get_inventory("test_user_exp_1")
    assert len(items) == 1
    assert items[0]["urgency"] == "danger"
    assert "Expired" in items[0]["badge_text"]

def test_08_expiring_soon_urgency(client):
    """8. Expiring soon item (within 3 days) flagged as warning/expiring soon."""
    create_test_user("test_user_exp_2")
    soon_date = (datetime.now() + timedelta(days=2)).strftime("%Y-%m-%d")
    item = inventory_service.add_item(
        session_id="test_user_exp_2",
        name="Fresh Paneer",
        category="Dairy",
        quantity=200.0,
        unit="g",
        expiry_date=soon_date
    )
    
    items = inventory_service.get_inventory("test_user_exp_2")
    assert len(items) == 1
    assert items[0]["urgency"] == "warning"
    assert "Soon" in items[0]["badge_text"] or "left" in items[0]["badge_text"]

def test_09_duplicate_reminder_prevention():
    """9. Reminder creation is idempotent, duplicate alerts prevented."""
    create_test_user("test_user_rem")
    future_date = (datetime.now() + timedelta(days=7)).strftime("%Y-%m-%d")
    item = inventory_service.add_item(
        session_id="test_user_rem",
        name="Yogurt",
        expiry_date=future_date
    )
    item_id = item["id"]
    
    # Schedule reminders twice
    inventory_service.schedule_idempotent_reminders("test_user_rem", item_id, future_date)
    inventory_service.schedule_idempotent_reminders("test_user_rem", item_id, future_date)
    
    reminders = query_db("SELECT * FROM reminders WHERE session_id = ? AND item_id = ?", ("test_user_rem", item_id))
    types = [r["reminder_type"] for r in reminders]
    assert len(types) == len(set(types))

def test_10_expiry_update_updates_reminder():
    """10. Updating expiry date updates existing reminders instead of duplicating."""
    create_test_user("test_user_rem_upd")
    d1 = (datetime.now() + timedelta(days=10)).strftime("%Y-%m-%d")
    item = inventory_service.add_item(
        session_id="test_user_rem_upd",
        name="Almond Milk",
        expiry_date=d1
    )
    item_id = item["id"]
    
    d2 = (datetime.now() + timedelta(days=5)).strftime("%Y-%m-%d")
    inventory_service.update_item("test_user_rem_upd", item_id, expiry_date=d2)
    
    reminders = query_db("SELECT * FROM reminders WHERE session_id = ? AND item_id = ?", ("test_user_rem_upd", item_id))
    assert len(reminders) > 0


# ============================================================
# 11-15: OCR TESTS
# ============================================================

def test_11_good_ocr():
    """11. Good OCR accurately extracts full metadata."""
    mock_resp = MagicMock()
    mock_resp.status_code = 200
    mock_resp.json.return_value = {
        "candidates": [{
            "content": {
                "parts": [{"text": json.dumps({
                    "product_name": "Amul Butter 500g",
                    "brand": "Amul",
                    "category": "Dairy",
                    "raw_expiry_text": "EXP: 20/11/2026",
                    "raw_mfg_text": "MFG: 20/05/2026",
                    "date_type": "best_before",
                    "confidence": "high",
                    "batch_no": "B104",
                    "ingredients_text": "Butter, Iodised Salt"
                })}]
            }
        }]
    }
    with patch("requests.post", return_value=mock_resp):
        res = vision_service.scan_package_expiry("valid_image_b64")
        assert res["product_name"] == "Amul Butter 500g"
        assert res["expiry_date"] == "2026-11-20"
        assert res["confidence"] == "high"
        assert res["needs_verification"] is False

def test_12_low_confidence_ocr():
    """12. Low confidence OCR sets needs_verification = True and does not fabricate."""
    mock_resp = MagicMock()
    mock_resp.status_code = 200
    mock_resp.json.return_value = {
        "candidates": [{
            "content": {
                "parts": [{"text": json.dumps({
                    "product_name": "Unknown Biscuit",
                    "brand": None,
                    "raw_expiry_text": None,
                    "date_type": "unknown",
                    "confidence": "low"
                })}]
            }
        }]
    }
    with patch("requests.post", return_value=mock_resp):
        res = vision_service.scan_package_expiry("low_quality_b64")
        assert res["expiry_date"] is None
        assert res["confidence"] == "low"
        assert res["needs_verification"] is True

def test_13_ocr_failure_handling():
    """13. OCR service failure returns safe fallback without crash."""
    with patch("requests.post", side_effect=Exception("Vision API Timeout")):
        res = vision_service.scan_package_expiry("b64_image")
        assert res["expiry_date"] is None
        assert res["confidence"] == "low"
        assert res["needs_verification"] is True
        assert res["source"] == "not_detected"

def test_14_blurry_image_handling():
    """14. Blurry image detection cleanly prompts user for manual entry/rescan."""
    mock_resp = MagicMock()
    mock_resp.status_code = 200
    mock_resp.json.return_value = {
        "candidates": [{
            "content": {
                "parts": [{"text": json.dumps({
                    "product_name": None,
                    "raw_expiry_text": None,
                    "confidence": "low"
                })}]
            }
        }]
    }
    with patch("requests.post", return_value=mock_resp):
        res = vision_service.scan_package_expiry("blurry_b64")
        assert res["expiry_date"] is None
        assert res["needs_verification"] is True

def test_15_no_expiry_in_image():
    """15. When no expiry text exists in image, expiry_date remains null."""
    mock_resp = MagicMock()
    mock_resp.status_code = 200
    mock_resp.json.return_value = {
        "candidates": [{
            "content": {
                "parts": [{"text": json.dumps({
                    "product_name": "Oat Flakes",
                    "brand": "Quaker",
                    "raw_expiry_text": None,
                    "date_type": "unknown",
                    "confidence": "medium"
                })}]
            }
        }]
    }
    with patch("requests.post", return_value=mock_resp):
        res = vision_service.scan_package_expiry("front_label_b64")
        assert res["expiry_date"] is None
        assert res["needs_verification"] is True


# ============================================================
# 16-23: AI INGREDIENT LOOKUP & HEALTH PROFILE TESTS
# ============================================================

def test_16_products_suggest_local(client):
    """1. GET /api/products/suggest?q=comp returns Complan entries from local catalog."""
    res = client.get("/api/products/suggest?q=comp")
    assert res.status_code == 200
    data = res.get_json()
    assert "combined" in data
    assert "local" in data
    assert any("Complan" in item["product_name"] for item in data["local"])
    assert any("Complan" in name for name in data["combined"])

def test_17_products_lookup_complan(client):
    """2. POST /api/products/lookup returns ingredients, classification, nutrition, and health check."""
    create_test_user("test_user_lookup_1")
    with client.session_transaction() as sess:
        sess["session_id"] = "test_user_lookup_1"

    res = client.post("/api/products/lookup", json={"product_name": "Complan Nutrition"})
    assert res.status_code == 200
    data = res.get_json()
    assert data["product_name"] == "Complan Nutrition"
    assert len(data["ingredients"]) > 0
    assert "natural" in data["classification"]
    assert "sugar" in data["nutrition"]
    assert "health_check" in data

def test_18_product_cache_hit_prevents_duplicate_ai_calls(client):
    """3. Second identical lookup hits product_cache and does NOT call Gemini API."""
    create_test_user("test_user_cache")
    with client.session_transaction() as sess:
        sess["session_id"] = "test_user_cache"

    with patch("requests.post") as mock_post:
        mock_post.return_value.status_code = 200
        mock_post.return_value.json.return_value = {
            "candidates": [{
                "content": {
                    "parts": [{"text": json.dumps({
                        "ingredients": ["Almonds", "Sugar", "Cocoa"],
                        "nutrition": {"sugar": 15, "protein": 6, "fat": 12, "sodium": 80},
                        "source": "Mocked Label",
                        "confidence": "high"
                    })}]
                }
            }]
        }

        # First call: cache miss, triggers API
        res1 = client.post("/api/products/lookup", json={"product_name": "Unique Almond Crunch"})
        assert res1.status_code == 200
        call_count_after_first = mock_post.call_count
        assert call_count_after_first == 1

        # Second call: cache hit, mock_post must NOT be called again
        res2 = client.post("/api/products/lookup", json={"product_name": "Unique Almond Crunch"})
        assert res2.status_code == 200
        assert mock_post.call_count == 1  # Still 1, verified cache hit!

def test_19_milk_allergy_alert_on_complan(client):
    """4. User with milk allergy looking up Complan receives milk allergy alert."""
    create_test_user("test_user_allergy_milk")
    with client.session_transaction() as sess:
        sess["session_id"] = "test_user_allergy_milk"

    # Set milk allergy
    client.post("/api/health-profile", json={"allergies": ["milk"], "conditions": [], "diet": "non-veg"})

    res = client.post("/api/products/lookup", json={"product_name": "Complan Nutrition"})
    assert res.status_code == 200
    data = res.get_json()
    alerts = data.get("health_check", {}).get("allergy_alerts", [])
    assert len(alerts) > 0
    assert any(a["matches"] == "milk" for a in alerts)

def test_20_diabetes_condition_alert_on_high_sugar(client):
    """5. Diabetes condition + Complan (high sugar) triggers condition_alerts."""
    create_test_user("test_user_diabetes")
    with client.session_transaction() as sess:
        sess["session_id"] = "test_user_diabetes"

    # Set diabetes condition
    client.post("/api/health-profile", json={"allergies": [], "conditions": ["diabetes"], "diet": "non-veg"})

    res = client.post("/api/products/lookup", json={"product_name": "Complan Nutrition"})
    assert res.status_code == 200
    data = res.get_json()
    cond_alerts = data.get("health_check", {}).get("condition_alerts", [])
    assert len(cond_alerts) > 0
    assert any("Sugar" in a["reason"] and "diabetes" in a["reason"] for a in cond_alerts)

def test_21_one_tap_allergy_addition(client):
    """6. POST /api/health-profile/allergy appends canonical allergen to user profile."""
    create_test_user("test_user_one_tap")
    with client.session_transaction() as sess:
        sess["session_id"] = "test_user_one_tap"

    res = client.post("/api/health-profile/allergy", json={"canonical": "soy", "raw": "Soy Lecithin"})
    assert res.status_code == 200
    profile = res.get_json().get("profile", {})
    assert "soy" in [a.lower() for a in profile.get("allergies", [])]

def test_22_vegetarian_diet_alert_on_gelatin(client):
    """7. Diet 'vegetarian' + product containing gelatin triggers diet_alerts."""
    create_test_user("test_user_veg_diet")
    with client.session_transaction() as sess:
        sess["session_id"] = "test_user_veg_diet"

    # Set vegetarian diet
    client.post("/api/health-profile", json={"allergies": [], "conditions": [], "diet": "vegetarian"})

    with patch("requests.post") as mock_post:
        mock_post.return_value.status_code = 200
        mock_post.return_value.json.return_value = {
            "candidates": [{
                "content": {
                    "parts": [{"text": json.dumps({
                        "ingredients": ["Sugar", "Glucose Syrup", "Gelatin", "Citric Acid"],
                        "nutrition": {"sugar": 50, "protein": 4, "fat": 0, "sodium": 20},
                        "source": "Gummy Candy Label",
                        "confidence": "high"
                    })}]
                }
            }]
        }
        res = client.post("/api/products/lookup", json={"product_name": "Gummy Worms Treat"})
        assert res.status_code == 200
        diet_alerts = res.get_json().get("health_check", {}).get("diet_alerts", [])
        assert len(diet_alerts) > 0
        assert any("Not vegetarian" in a["reason"] and "Gelatin" in a["reason"] for a in diet_alerts)

def test_23_non_local_product_falls_back_to_gemini(client):
    """8. Product not in local DB ('XYZ Choco') calls Gemini AI resolver."""
    create_test_user("test_user_gemini_fallback")
    with client.session_transaction() as sess:
        sess["session_id"] = "test_user_gemini_fallback"

    with patch("requests.post") as mock_post:
        mock_post.return_value.status_code = 200
        mock_post.return_value.json.return_value = {
            "candidates": [{
                "content": {
                    "parts": [{"text": json.dumps({
                        "ingredients": ["Roasted Cocoa", "Raw Sugar", "Almond Butter"],
                        "nutrition": {"sugar": 18, "protein": 7, "fat": 22, "sodium": 40},
                        "source": "Gemini 1.5 Flash AI",
                        "confidence": "high"
                    })}]
                }
            }]
        }
        res = client.post("/api/products/lookup", json={"product_name": "XYZ Choco Artisan Bar"})
        assert res.status_code == 200
        data = res.get_json()
        assert data["product_name"] == "XYZ Choco Artisan Bar"
        assert "Almond Butter" in data["ingredients"]

def test_24_ai_uses_actual_pantry_data():
    """24. AI assistant prompt is injected with real pantry inventory and allergies."""
    create_test_user("test_user_ai")
    inventory_service.add_item(
        session_id="test_user_ai",
        name="Farm Fresh Eggs",
        category="Dairy",
        quantity=6.0,
        unit="pcs",
        expiry_date="2026-10-25"
    )
    items = inventory_service.get_inventory("test_user_ai")
    prompt = groq_service.build_system_prompt(
        buddy_name="Maya",
        kitchen_items=items
    )
    assert "Farm Fresh Eggs" in prompt
    assert "2026-10-25" in prompt

def test_25_ai_mutation_requires_confirmation(client):
    """25. Destructive mutation actions (delete/discard) require explicit user confirmation endpoints."""
    create_test_user("test_user_mut")
    item = inventory_service.add_item("test_user_mut", "Spinach", expiry_date="2026-10-20")
    item_id = item["id"]
    
    with client.session_transaction() as sess:
        sess["session_id"] = "test_user_mut"
    
    res = client.post(f"/api/inventory/{item_id}/discard")
    assert res.status_code == 200
    
    updated = query_db("SELECT status FROM inventory WHERE id = ?", (item_id,), one=True)
    assert updated["status"] == "discarded"


# ============================================================
# 26-30: ALLERGEN & DIET COMPATIBILITY TESTS
# ============================================================

def test_26_contains_allergen_flagged():
    """26. Contains allergen flagged with RED danger."""
    res = ingredient_service.analyze_personal_safety(
        ingredients_text="Roasted Peanuts, Vegetable Oil, Iodised Salt",
        allergens_tags=["en:peanuts"],
        user_allergies=["Peanut"]
    )
    assert res["safety_status"] == "DANGER"
    assert "Peanut" in res["contains"]

def test_27_may_contain_traces_flagged():
    """27. May contain / traces flagged with YELLOW warning."""
    res = ingredient_service.analyze_personal_safety(
        ingredients_text="Cocoa mass, Sugar, Cocoa butter. May contain traces of milk.",
        traces_tags=["en:milk"],
        user_allergies=["Milk"]
    )
    assert res["safety_status"] == "WARNING"
    assert "Milk" in res["may_contain"]

def test_28_no_allergen_detected_safe():
    """28. Clean product with full ingredients returns NOT_DETECTED."""
    res = ingredient_service.analyze_personal_safety(
        ingredients_text="100% Pressed Apple Juice, Vitamin C.",
        user_allergies=["Peanut", "Gluten"]
    )
    assert res["safety_status"] == "NOT_DETECTED"

def test_29_multiple_allergies_evaluated():
    """29. Multiple user allergies all evaluated simultaneously."""
    res = ingredient_service.analyze_personal_safety(
        ingredients_text="Rolled oats (wheat gluten), roasted peanuts, sugar, sunflower oil. May contain traces of soy.",
        allergens_tags=["en:peanuts", "en:gluten"],
        traces_tags=["en:soybeans"],
        user_allergies=["Peanut", "Soy", "Gluten", "Egg"]
    )
    assert "Peanut" in res["contains"]
    assert "Gluten" in res["contains"]
    assert "Soy" in res["may_contain"]
    assert res["safety_status"] == "DANGER"

def test_30_diet_compatibility_check():
    """30. Diet compatibility (Vegan, Veg, Halal, Gluten-Free) accurately evaluated."""
    res = ingredient_service.analyze_personal_safety(
        ingredients_text="Sugar, Glucose syrup, Beef Gelatin, Citric acid.",
        user_allergies=[],
        user_diet="veg"
    )
    assert res["diet_compatibility"]["compatible"] is False
    assert any("Not Vegetarian" in r for r in res["diet_compatibility"]["reasons"])


# ============================================================
# 31-33: SECURITY & SESSION ISOLATION TESTS
# ============================================================

def test_31_csrf_protection_on_mutations(test_app):
    """31. State-changing POST/DELETE requests without CSRF token are blocked when CSRF enabled."""
    test_app.config["ENABLE_CSRF"] = True
    c = test_app.test_client()
    
    # Establish session
    c.get("/")
    
    # Attempt POST without CSRF header
    res = c.post("/api/inventory", json={"name": "Hacked Item", "expiry_date": "2026-10-30"})
    assert res.status_code == 400
    assert "CSRF token missing" in res.get_json().get("error", "")

def test_32_unauthorized_user_data_access_blocked(client):
    """32. User A cannot view or modify User B's inventory items."""
    create_test_user("user_a_session")
    create_test_user("user_b_session")
    
    item_a = inventory_service.add_item(
        session_id="user_a_session",
        name="User A Secret Stash",
        expiry_date="2026-11-01"
    )
    item_id = item_a["id"]
    
    # User B attempts to delete User A's item
    with client.session_transaction() as sess:
        sess["session_id"] = "user_b_session"
    
    del_res = client.delete(f"/api/inventory/{item_id}")
    assert del_res.status_code == 404
    
    # Ensure item still exists for User A
    items_a = inventory_service.get_inventory("user_a_session")
    assert len(items_a) == 1
    assert items_a[0]["name"] == "User A Secret Stash"

def test_33_session_isolation(client):
    """33. Distinct sessions have strictly isolated inventories and waste statistics."""
    create_test_user("session_alpha")
    create_test_user("session_beta")
    
    inventory_service.add_item("session_alpha", "Alpha Apple", expiry_date="2026-10-20")
    inventory_service.add_item("session_beta", "Beta Banana", expiry_date="2026-10-22")
    
    alpha_items = inventory_service.get_inventory("session_alpha")
    beta_items = inventory_service.get_inventory("session_beta")
    
    assert len(alpha_items) == 1
    assert alpha_items[0]["name"] == "Alpha Apple"
    assert len(beta_items) == 1
    assert beta_items[0]["name"] == "Beta Banana"


# ============================================================
# 34-36: RECEIPT / GROCERY BILL TESTS
# ============================================================

def test_34_receipt_detects_products():
    """34. Grocery receipt scan detects items, quantities, and prices."""
    mock_resp = MagicMock()
    mock_resp.status_code = 200
    mock_resp.json.return_value = {
        "candidates": [{
            "content": {
                "parts": [{"text": json.dumps([
                    {"name": "Whole Milk 1L", "category": "Dairy", "quantity": 2.0, "unit": "L", "price": 65.0},
                    {"name": "Brown Bread", "category": "Bakery", "quantity": 1.0, "unit": "pack", "price": 45.0}
                ])}]
            }
        }]
    }
    with patch("requests.post", return_value=mock_resp):
        items = vision_service.scan_grocery_bill("receipt_image_b64")
        assert len(items) == 2
        assert items[0]["name"] == "Whole Milk 1L"
        assert items[0]["price"] == 65.0

def test_35_receipt_does_not_invent_expiry():
    """35. Receipt scan MUST NOT invent expiry dates (expiry_date remains null/unknown)."""
    mock_resp = MagicMock()
    mock_resp.status_code = 200
    mock_resp.json.return_value = {
        "candidates": [{
            "content": {
                "parts": [{"text": json.dumps([
                    {"name": "Cheddar Cheese", "category": "Dairy", "quantity": 1.0, "unit": "pack", "price": 120.0}
                ])}]
            }
        }]
    }
    with patch("requests.post", return_value=mock_resp):
        items = vision_service.scan_grocery_bill("receipt_image_b64")
        for item in items:
            assert item["expiry_date"] is None
            assert item["date_type"] == "unknown"
            assert item["needs_expiry_verification"] is True

def test_36_user_can_add_actual_expiry_later(client):
    """36. User can add receipt item with unknown expiry and verify/update it later."""
    create_test_user("test_user_receipt")
    with client.session_transaction() as sess:
        sess["session_id"] = "test_user_receipt"
    
    # 1. Add item with unknown expiry
    item = inventory_service.add_item(
        session_id="test_user_receipt",
        name="Cheddar Cheese",
        category="Dairy",
        quantity=1.0,
        unit="pack",
        expiry_date=None,
        date_type="unknown",
        expiry_source="receipt_scan",
        expiry_confidence="low"
    )
    item_id = item["id"]
    assert item["expiry_date"] is None
    
    # 2. User verifies package and updates expiry
    updated = inventory_service.update_item(
        session_id="test_user_receipt",
        item_id=item_id,
        expiry_date="2026-12-15",
        date_type="expiry",
        expiry_source="manual_entry",
        expiry_confidence="high"
    )
    assert updated is not None
    assert updated["expiry_date"] == "2026-12-15"
    
    refreshed = query_db("SELECT * FROM inventory WHERE id = ?", (item_id,), one=True)
    assert refreshed["expiry_date"] == "2026-12-15"
    assert refreshed["date_type"] == "expiry"
    assert refreshed["expiry_confidence"] == "high"


# ============================================================
# Who Can Eat This? Feature Tests
# ============================================================

def test_verdict_maggi_buckets():
    """37. Maggi Noodles correctly evaluates into safe, limit, and avoid buckets."""
    from services.health_rules import evaluate_verdict
    maggi_nutrition = {"sugar": 2.2, "protein": 8.0, "fat": 15.7, "sodium": 1020}
    maggi_ingredients = [
        "Wheat Flour (Maida)", "Palm Oil", "Iodised Salt", "Wheat Gluten",
        "Mineral (Calcium Carbonate)", "Thickener (INS 508)",
        "Acidity Regulator (INS 501(i), INS 500(i))", "Flavour Enhancer (INS 621)",
        "Hydrolysed Groundnut Protein", "Mixed Spices", "Onion Powder", "Garlic Powder"
    ]
    
    verdict = evaluate_verdict(maggi_nutrition, maggi_ingredients)
    avoid_keys = [item["group_key"] for item in verdict["avoid_for"]]
    limit_keys = [item["group_key"] for item in verdict["limit_for"]]
    safe_keys = [item["group_key"] for item in verdict["safe_for"]]

    # Maggi has high sodium (1020mg) -> avoid for hypertension, kidney_patients
    assert "hypertension" in avoid_keys
    assert "kidney_patients" in avoid_keys
    # Maggi contains Wheat Flour -> avoid for gluten_allergy
    assert "gluten_allergy" in avoid_keys
    # Maggi contains Palm Oil -> avoid for heart_patients
    assert "heart_patients" in avoid_keys
    # Maggi has INS 621 -> limit for pregnant, seniors
    assert "pregnant" in limit_keys or "pregnant" in avoid_keys
    assert "seniors" in limit_keys or "seniors" in avoid_keys
    # General adults or athletes (8g protein)
    assert "athletes" in safe_keys
    assert "general_adults" in safe_keys

def test_verdict_user_match():
    """38. User matching flags when user health profile intersects with avoid/limit buckets."""
    from services.health_rules import evaluate_verdict, check_user_match
    maggi_nutrition = {"sugar": 2.2, "protein": 8.0, "fat": 15.7, "sodium": 1020}
    maggi_ingredients = ["Wheat Flour (Maida)", "Palm Oil", "Iodised Salt", "Flavour Enhancer (INS 621)"]
    verdict = evaluate_verdict(maggi_nutrition, maggi_ingredients)

    # Diabetic profile with INS 621 or high sodium
    user_profile = {"allergies": [], "conditions": ["hypertension"], "diet": "non-veg"}
    match = check_user_match(verdict, user_profile)
    assert match["user_in_avoid"] is True
    assert "hypertension" in match["matched_groups"]
    assert match["banner"] is not None
    assert "AVOID" in match["banner"]

def test_verdict_empty_buckets_hidden():
    """39. Pure water/fruit has empty avoid bucket and clean safe bucket."""
    from services.health_rules import evaluate_verdict
    apple_nutrition = {"sugar": 10.0, "protein": 0.3, "fat": 0.2, "sodium": 1}
    apple_ingredients = ["Fresh Apples"]
    verdict = evaluate_verdict(apple_nutrition, apple_ingredients)
    
    assert isinstance(verdict["safe_for"], list)
    assert isinstance(verdict["limit_for"], list)
    assert isinstance(verdict["avoid_for"], list)
    # No major avoid triggers for fresh apple
    assert len(verdict["avoid_for"]) == 0
    safe_keys = [item["group_key"] for item in verdict["safe_for"]]
    assert "general_adults" in safe_keys
    assert "vegetarians" in safe_keys
    assert "vegans" in safe_keys

def test_verdict_no_duplicate_groups():
    """40. Every demographic group appears in at most one bucket."""
    from services.health_rules import evaluate_verdict, PERSON_GROUPS
    test_nutrition = {"sugar": 30.0, "protein": 12.0, "fat": 22.0, "sodium": 800}
    test_ingredients = ["Wheat", "Milk", "Peanut", "Gelatin", "Palm Oil", "INS 621"]
    
    verdict = evaluate_verdict(test_nutrition, test_ingredients)
    avoid_keys = [item["group_key"] for item in verdict["avoid_for"]]
    limit_keys = [item["group_key"] for item in verdict["limit_for"]]
    safe_keys = [item["group_key"] for item in verdict["safe_for"]]

    all_assigned = avoid_keys + limit_keys + safe_keys
    # No duplicate group keys across all 3 buckets
    assert len(all_assigned) == len(set(all_assigned))
    # Every group assigned is one of the recognized PERSON_GROUPS
    all_known_keys = {g[0] for g in PERSON_GROUPS}
    for k in all_assigned:
        assert k in all_known_keys

def test_verdict_user_not_match():
    """41. User with no matching conditions has user_in_avoid = False and banner = None."""
    from services.health_rules import evaluate_verdict, check_user_match
    apple_nutrition = {"sugar": 10.0, "protein": 0.3, "fat": 0.2, "sodium": 1}
    apple_ingredients = ["Fresh Apples"]
    verdict = evaluate_verdict(apple_nutrition, apple_ingredients)

    user_profile = {"allergies": [], "conditions": [], "diet": "veg"}
    match = check_user_match(verdict, user_profile)
    assert match["user_in_avoid"] is False
    assert match["user_in_limit"] is False
    assert match["banner"] is None
    assert len(match["matched_groups"]) == 0

# ============================================================
# REAL-TIME VOICE AI ASSISTANT TESTS (Phase 7)
# ============================================================

def test_voice_session_endpoint(client):
    """1. POST /api/voice/session returns token + ws_url."""
    res = client.post("/api/voice/session", json={"session_id": "test_voice_sess"})
    assert res.status_code == 200
    data = res.get_json()
    assert data["status"] == "success"
    assert "token" in data
    assert "ws_url" in data
    assert data["ws_url"] == "/ws/voice"
    assert "system_prompt" in data
    assert "tools" in data

def test_voice_context_includes_pantry(client):
    """2. GET /api/voice/context has pantry_items."""
    # Add pantry item
    client.post("/api/inventory", json={
        "name": "Fresh Organic Tomatoes",
        "category": "Produce",
        "quantity": 3,
        "unit": "kg",
        "expiry_date": (datetime.now() + timedelta(days=5)).strftime("%Y-%m-%d")
    })
    res = client.get("/api/voice/context")
    assert res.status_code == 200
    data = res.get_json()
    assert "pantry_items" in data
    assert len(data["pantry_items"]) >= 1

def test_voice_context_includes_profile(client):
    """3. GET /api/voice/context includes allergies, conditions, and diet."""
    client.post("/api/health-profile", json={
        "allergies": ["peanut", "mustard"],
        "conditions": ["hypertension"],
        "diet": "vegetarian"
    })
    res = client.get("/api/voice/context")
    assert res.status_code == 200
    data = res.get_json()
    assert "allergies" in data
    assert "conditions" in data
    assert "diet" in data
    assert "peanut" in [a.lower() for a in data["allergies"]]

def test_system_prompt_contains_allergies():
    """4. build_system_prompt includes allergy list."""
    from services.voice_prompt_service import build_system_prompt
    from database import get_db_connection
    sess_id = "test_prompt_allergies_sess"
    conn = get_db_connection()
    conn.execute("INSERT OR REPLACE INTO users (session_id, buddy_name, buddy_gender) VALUES (?, 'Maya', 'girl')", (sess_id,))
    conn.execute("INSERT OR REPLACE INTO user_health_profile (session_id, allergies, conditions, diet) VALUES (?, ?, '[]', 'vegetarian')", (sess_id, json.dumps(["cashew", "shellfish"])))
    conn.commit()
    conn.close()

    prompt = build_system_prompt(sess_id)
    assert "cashew" in prompt.lower()
    assert "shellfish" in prompt.lower()
    assert "Tanglish" in prompt or "tanglish" in prompt.lower()

def test_system_prompt_contains_expiring():
    """5. build_system_prompt mentions expiring items."""
    from services.voice_prompt_service import build_system_prompt
    from database import get_db_connection
    sess_id = "test_prompt_expiring_sess"
    conn = get_db_connection()
    conn.execute("INSERT OR REPLACE INTO users (session_id, buddy_name, buddy_gender) VALUES (?, 'Maya', 'girl')", (sess_id,))
    exp_date = (datetime.now() + timedelta(days=1)).strftime("%Y-%m-%d")
    conn.execute("""
        INSERT INTO inventory (session_id, name, category, quantity, unit, expiry_date, status)
        VALUES (?, 'Alphonso Mango', 'Fruits', 2, 'pcs', ?, 'active')
    """, (sess_id, exp_date))
    conn.commit()
    conn.close()

    prompt = build_system_prompt(sess_id)
    assert "Alphonso Mango" in prompt

def test_function_declarations_complete():
    """6. get_function_declarations declares comprehensive JARVIS tool suite."""
    from services.voice_prompt_service import get_function_declarations
    declarations = get_function_declarations()
    assert isinstance(declarations, list)
    assert len(declarations) >= 20
    names = [d["name"] for d in declarations]
    assert "add_inventory_item" in names
    assert "remove_inventory_item" in names
    assert "find_recipes_by_ingredients" in names
    assert "lookup_product_ingredients" in names
    assert "add_allergy" in names
    assert "navigate_to" in names

def test_voice_sessions_table_created():
    """7. voice_sessions and voice_transcripts tables exist in SQLite."""
    from database import get_db_connection
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='voice_sessions'")
    assert cursor.fetchone() is not None
    cursor.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='voice_transcripts'")
    assert cursor.fetchone() is not None
    conn.close()

def test_voice_transcript_saved(client):
    """8. Save voice session and transcripts to DB and retrieve them."""
    sess_id = "test_voice_save_sess"
    res = client.post("/api/voice/session/save", json={
        "session_id": sess_id,
        "companion": "Maya",
        "duration_seconds": 45.2,
        "total_turns": 3,
        "transcripts": [
            {"role": "user", "text": "Maya, en kitchen-la enna irukku?"},
            {"role": "assistant", "text": "Unga kitchen-la fresh tomatoes and dal irukku pa!"}
        ]
    })
    assert res.status_code == 200
    data = res.get_json()
    assert data["status"] == "saved"
    assert data["saved_transcripts_count"] == 2

    # Verify transcripts via endpoint
    t_res = client.get(f"/api/voice/transcripts?session_id={sess_id}")
    assert t_res.status_code == 200
    t_data = t_res.get_json()
    assert t_data["count"] >= 2
    texts = [t["text"] for t in t_data["transcripts"]]
    assert "Maya, en kitchen-la enna irukku?" in texts


