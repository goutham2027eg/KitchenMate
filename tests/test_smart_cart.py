import os
import sys
import json
import pytest
from datetime import datetime, date, timedelta

# Ensure project root is in sys.path
sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

test_db_path = os.path.abspath("test_smart_cart.db")
os.environ["DATABASE_PATH"] = test_db_path
os.environ["FLASK_ENV"] = "testing"

from config import Config
Config.DATABASE_PATH = test_db_path

from app import create_app
from database import (
    init_db,
    get_db_connection,
    ensure_user_session,
    get_cart_items,
    add_cart_item,
    update_cart_item,
    remove_cart_item,
    clear_cart,
    get_cart_settings,
    update_cart_settings,
    apply_cart_undo
)
from services.inventory_service import inventory_service
from services.replenishment_service import replenishment_service
from services.jarvis_action_service import jarvis_action_service


def setup_clean_session(session_id: str):
    """Initializes user session and clears seeded items so tests run with isolated fixtures."""
    ensure_user_session(session_id)
    conn = get_db_connection()
    conn.execute("DELETE FROM inventory WHERE session_id = ?", (session_id,))
    conn.execute("DELETE FROM shopping_list WHERE session_id = ?", (session_id,))
    conn.execute("DELETE FROM cart_undo_history WHERE session_id = ?", (session_id,))
    conn.commit()
    conn.close()


@pytest.fixture(scope="module", autouse=True)
def test_app():
    test_db_path = os.path.abspath("test_smart_cart.db")
    Config.DATABASE_PATH = test_db_path
    os.environ["DATABASE_PATH"] = test_db_path
    os.environ["FLASK_ENV"] = "testing"

    app = create_app()
    app.config["TESTING"] = True
    app.config["WTF_CSRF_ENABLED"] = False

    with app.app_context():
        init_db()

    yield app

    # Cleanup test db
    if os.path.exists("test_smart_cart.db"):
        try:
            os.remove("test_smart_cart.db")
        except Exception:
            pass


@pytest.fixture
def client(test_app):
    return test_app.test_client()


# =========================================================================
# 1. EXPIRY THRESHOLD & REPLACEMENT CREATION TESTS
# =========================================================================

def test_expiry_threshold_one_day_before():
    """Item exactly 1 day before confirmed expiry triggers automatic replacement."""
    session_id = "test_user_exp_1d"
    setup_clean_session(session_id)

    tomorrow_str = (date.today() + timedelta(days=1)).strftime("%Y-%m-%d")

    # Add item expiring tomorrow
    inv_item = inventory_service.add_item(
        session_id=session_id,
        name="Amul Toned Milk",
        category="Dairy",
        quantity=2.0,
        unit="pack",
        expiry_date=tomorrow_str
    )

    # Run replenishment scan
    added = replenishment_service.check_and_add_expiry_replacements(session_id)
    assert len(added) == 1
    rep = added[0]
    assert rep["name"] == "Amul Toned Milk"
    assert rep["origin"] == "auto_expiry"
    assert rep["quantity"] == 2.0
    assert "tomorrow" in rep["reason"].lower() or "1 days" in rep["reason"].lower()


def test_expiry_threshold_more_than_one_day():
    """Item 4 days from expiry does NOT trigger replacement under default 1-day threshold."""
    session_id = "test_user_exp_4d"
    setup_clean_session(session_id)

    four_days_str = (date.today() + timedelta(days=4)).strftime("%Y-%m-%d")

    inventory_service.add_item(
        session_id=session_id,
        name="Fresh Bread",
        category="Bakery",
        quantity=1.0,
        unit="pack",
        expiry_date=four_days_str
    )

    added = replenishment_service.check_and_add_expiry_replacements(session_id)
    assert len(added) == 0

    cart_items = get_cart_items(session_id)
    assert len(cart_items) == 0


def test_expiry_already_expired_safe_replacement():
    """Already expired product triggers safe replacement notice and NEVER recommends consumption."""
    session_id = "test_user_exp_past"
    setup_clean_session(session_id)

    past_date_str = (date.today() - timedelta(days=2)).strftime("%Y-%m-%d")

    inventory_service.add_item(
        session_id=session_id,
        name="Greek Yogurt",
        category="Dairy",
        quantity=1.0,
        unit="pack",
        expiry_date=past_date_str
    )

    added = replenishment_service.check_and_add_expiry_replacements(session_id)
    assert len(added) == 1
    rep = added[0]
    assert "expired" in rep["reason"].lower()
    assert "safe replacement" in rep["reason"].lower()
    assert "do not consume" in rep["reason"].lower()


def test_expiry_unknown_date_never_added():
    """Item with unknown or missing expiry is NEVER automatically added based on expiry."""
    session_id = "test_user_exp_unknown"
    setup_clean_session(session_id)

    # Item with None expiry
    inventory_service.add_item(
        session_id=session_id,
        name="Basmati Rice",
        category="Pantry",
        quantity=5.0,
        unit="kg",
        expiry_date=None
    )

    # Item with "unknown" expiry
    inventory_service.add_item(
        session_id=session_id,
        name="Tata Salt",
        category="Pantry",
        quantity=1.0,
        unit="pack",
        expiry_date="unknown"
    )

    added = replenishment_service.check_and_add_expiry_replacements(session_id)
    assert len(added) == 0


def test_expiry_configurable_threshold():
    """Threshold configured to 3 days triggers items expiring within 3 days without code change."""
    session_id = "test_user_config_thresh"
    setup_clean_session(session_id)

    # Update threshold to 3 days
    update_cart_settings(session_id, threshold_days=3)

    three_days_str = (date.today() + timedelta(days=3)).strftime("%Y-%m-%d")
    inventory_service.add_item(
        session_id=session_id,
        name="Eggs",
        category="Dairy",
        quantity=6.0,
        unit="pcs",
        expiry_date=three_days_str
    )

    added = replenishment_service.check_and_add_expiry_replacements(session_id)
    assert len(added) == 1
    assert added[0]["name"] == "Eggs"


def test_expiry_multiple_batches_quantity_aware():
    """When pantry has multiple batches, only the batch expiring tomorrow is suggested, not entire pantry."""
    session_id = "test_user_batches"
    setup_clean_session(session_id)

    tomorrow_str = (date.today() + timedelta(days=1)).strftime("%Y-%m-%d")
    ten_days_str = (date.today() + timedelta(days=10)).strftime("%Y-%m-%d")

    # Batch 1: 1 packet expiring tomorrow
    inv1 = inventory_service.add_item(
        session_id=session_id,
        name="Milk",
        category="Dairy",
        quantity=1.0,
        unit="pack",
        expiry_date=tomorrow_str
    )

    # Batch 2: 3 packets fresh for 10 days
    inv2 = inventory_service.add_item(
        session_id=session_id,
        name="Milk",
        category="Dairy",
        quantity=3.0,
        unit="pack",
        expiry_date=ten_days_str
    )

    added = replenishment_service.check_and_add_expiry_replacements(session_id)
    assert len(added) == 1
    assert added[0]["quantity"] == 1.0  # Not 4.0!


# =========================================================================
# 2. CART SYNCHRONIZATION & RESTOCKING TESTS
# =========================================================================

def test_cart_idempotency_duplicate_prevention():
    """Repeated scheduler runs do not create duplicate replacement items."""
    session_id = "test_user_idempotent"
    setup_clean_session(session_id)

    tomorrow_str = (date.today() + timedelta(days=1)).strftime("%Y-%m-%d")
    inventory_service.add_item(
        session_id=session_id,
        name="Butter",
        category="Dairy",
        quantity=1.0,
        unit="pack",
        expiry_date=tomorrow_str
    )

    # First run
    added1 = replenishment_service.check_and_add_expiry_replacements(session_id)
    assert len(added1) == 1

    # Second run (simulating next scheduler cycle)
    added2 = replenishment_service.check_and_add_expiry_replacements(session_id)
    assert len(added2) == 0

    # Total cart items should still be exactly 1
    cart = get_cart_items(session_id)
    assert len(cart) == 1


def test_restock_removes_matching_auto_replacement():
    """Adding a restocked product to inventory removes the matching auto-replacement from the cart."""
    session_id = "test_user_restock"
    setup_clean_session(session_id)

    # Pre-add an auto replacement for Milk
    add_cart_item(
        session_id=session_id,
        name="Milk",
        quantity=1.0,
        unit="pack",
        origin="auto_expiry",
        reason="Milk expires tomorrow"
    )

    cart_before = get_cart_items(session_id)
    assert len(cart_before) == 1

    # User restocks 1 pack of Milk
    inventory_service.add_item(
        session_id=session_id,
        name="Milk",
        category="Dairy",
        quantity=1.0,
        unit="pack",
        expiry_date=(date.today() + timedelta(days=7)).strftime("%Y-%m-%d")
    )

    cart_after = get_cart_items(session_id)
    assert len(cart_after) == 0


def test_restock_preserves_manual_items():
    """Restocking pantry NEVER removes manually added shopping cart items."""
    session_id = "test_user_manual_preserve"
    setup_clean_session(session_id)

    # Manually added Tomatoes
    add_cart_item(
        session_id=session_id,
        name="Tomatoes",
        quantity=2.0,
        unit="kg",
        origin="manual"
    )

    # User adds Tomatoes to pantry
    inventory_service.add_item(
        session_id=session_id,
        name="Tomatoes",
        category="Vegetables",
        quantity=2.0,
        unit="kg"
    )

    cart_after = get_cart_items(session_id)
    assert len(cart_after) == 1
    assert cart_after[0]["name"] == "Tomatoes"
    assert cart_after[0]["origin"] == "manual"


def test_restock_preserves_unrelated_auto_items():
    """Restocking Bread does not delete an unrelated Milk auto-replacement."""
    session_id = "test_user_unrelated"
    setup_clean_session(session_id)

    add_cart_item(
        session_id=session_id,
        name="Milk",
        quantity=1.0,
        unit="pack",
        origin="auto_expiry",
        reason="Milk expires tomorrow"
    )

    # Restock Bread
    inventory_service.add_item(
        session_id=session_id,
        name="Bread",
        category="Bakery",
        quantity=1.0,
        unit="pack"
    )

    cart = get_cart_items(session_id)
    assert len(cart) == 1
    assert cart[0]["name"] == "Milk"


def test_restock_partial_quantity_awareness():
    """Partial restocking reduces the replacement quantity rather than prematurely deleting it."""
    session_id = "test_user_partial_restock"
    setup_clean_session(session_id)

    # Cart has replacement requirement for 3 packs
    add_cart_item(
        session_id=session_id,
        name="Eggs",
        quantity=3.0,
        unit="pack",
        origin="auto_expiry",
        reason="Eggs expire tomorrow"
    )

    # User purchases only 1 pack
    sync_res = replenishment_service.sync_cart_on_restock(session_id, {
        "name": "Eggs",
        "quantity": 1.0,
        "unit": "pack"
    })

    assert sync_res["matched"] is True
    assert sync_res["action"] == "quantity_reduced"
    assert sync_res["remaining_quantity"] == 2.0

    cart = get_cart_items(session_id)
    assert len(cart) == 1
    assert cart[0]["quantity"] == 2.0


def test_undo_restores_cart_item_after_restock():
    """Applying undo restores an auto-replacement that was removed upon restocking."""
    session_id = "test_user_undo"
    setup_clean_session(session_id)

    item = add_cart_item(
        session_id=session_id,
        name="Paneer",
        quantity=1.0,
        unit="pack",
        origin="auto_expiry",
        reason="Paneer expires tomorrow"
    )

    # Restock removes it
    replenishment_service.sync_cart_on_restock(session_id, {
        "name": "Paneer",
        "quantity": 1.0,
        "unit": "pack"
    })

    assert len(get_cart_items(session_id)) == 0

    # Apply Undo
    undo_res = apply_cart_undo(session_id)
    assert undo_res["success"] is True

    cart_restored = get_cart_items(session_id)
    assert len(cart_restored) == 1
    assert cart_restored[0]["name"] == "Paneer"


# =========================================================================
# 3. PANTRY AWARENESS & DUPLICATE PREVENTION TESTS
# =========================================================================

def test_pantry_awareness_usable_stock_warning():
    """Adding an item that already exists in usable stock triggers a warning with options."""
    session_id = "test_user_pantry_aware"
    setup_clean_session(session_id)

    # Pantry has 2 kg tomatoes with 5 days shelf life
    inventory_service.add_item(
        session_id=session_id,
        name="Tomatoes",
        category="Vegetables",
        quantity=2.0,
        unit="kg",
        expiry_date=(date.today() + timedelta(days=5)).strftime("%Y-%m-%d")
    )

    awareness = replenishment_service.check_pantry_awareness(session_id, "Tomatoes")
    assert awareness["has_usable_stock"] is True
    assert awareness["total_quantity"] == 2.0
    assert "already have" in awareness["warning_message"].lower()
    assert "Keep in Cart" in awareness["suggested_actions"]


def test_pantry_awareness_expired_stock_allows_purchase():
    """If existing pantry stock is expired, purchase is allowed without warning that usable stock exists."""
    session_id = "test_user_pantry_expired"
    setup_clean_session(session_id)

    inventory_service.add_item(
        session_id=session_id,
        name="Bread",
        category="Bakery",
        quantity=1.0,
        unit="pack",
        expiry_date=(date.today() - timedelta(days=2)).strftime("%Y-%m-%d")
    )

    awareness = replenishment_service.check_pantry_awareness(session_id, "Bread")
    assert awareness["has_usable_stock"] is False


# =========================================================================
# 4. BUDGET PROTECTOR TESTS
# =========================================================================

def test_budget_protector_totals_and_estimates():
    """Cart totals calculate item prices, distinguish verified from estimated, and count unpriced."""
    session_id = "test_user_budget_calc"
    setup_clean_session(session_id)

    # Item with verified unit price
    add_cart_item(session_id, "Ghee", quantity=1.0, unit="pack", estimated_price=350.0, price_type="verified")

    # Item with estimated unit price from benchmark (Milk = ₹32.0 unit price * 2 = ₹64.0)
    add_cart_item(session_id, "Milk", quantity=2.0, unit="pack")

    # Item with unknown price
    add_cart_item(session_id, "Exotic Dragonfruit", quantity=1.0, unit="pcs", estimated_price=0.0, price_type="unknown")

    summary = replenishment_service.get_budget_summary(session_id)
    assert summary["verified_cost"] == 350.0
    assert summary["estimated_cost"] == 64.0
    assert summary["total_cost"] == 414.0
    assert summary["unpriced_items_count"] == 1


def test_budget_protector_exceeded_warning():
    """When cart total exceeds configured budget, is_over_budget is True with overage amount."""
    session_id = "test_user_over_budget"
    setup_clean_session(session_id)

    update_cart_settings(session_id, budget_limit=300.0)

    # 2 kg Basmati Rice at ₹110/kg = ₹220
    add_cart_item(session_id, "Basmati Rice", quantity=2.0, unit="kg", estimated_price=110.0, price_type="verified")
    # 1 L Oil at ₹140/L = ₹140 -> Total = ₹360
    add_cart_item(session_id, "Oil", quantity=1.0, unit="L", estimated_price=140.0, price_type="verified")

    summary = replenishment_service.get_budget_summary(session_id)
    assert summary["total_cost"] == 360.0
    assert summary["is_over_budget"] is True
    assert summary["over_budget_amount"] == 60.0
    assert "exceeds your budget limit" in summary["status_message"].lower()


# =========================================================================
# 5. REST API & SESSION ISOLATION TESTS
# =========================================================================

def test_api_cart_endpoints(client):
    """API endpoints for cart GET, POST, PUT, DELETE work as expected."""
    with client.session_transaction() as sess:
        sess["session_id"] = "test_api_session"
    setup_clean_session("test_api_session")

    # GET empty cart
    res = client.get("/api/cart")
    assert res.status_code == 200
    data = res.get_json()
    assert data["items"] == []

    # POST add item
    res = client.post("/api/cart", json={"name": "Salt", "quantity": 1.0, "unit": "pack", "price": 28.0})
    assert res.status_code == 201
    item = res.get_json()["item"]
    item_id = item["id"]

    # PUT update quantity
    res = client.put(f"/api/cart/{item_id}", json={"quantity": 3.0})
    assert res.status_code == 200
    assert res.get_json()["item"]["quantity"] == 3.0

    # DELETE item
    res = client.delete(f"/api/cart/{item_id}")
    assert res.status_code == 200

    # Verify deleted
    res = client.get("/api/cart")
    assert len(res.get_json()["items"]) == 0


def test_cart_session_isolation(client):
    """User A cannot access or see User B's cart items or budget."""
    setup_clean_session("user_alpha")
    setup_clean_session("user_beta")

    with client.session_transaction() as sess:
        sess["session_id"] = "user_alpha"
    client.post("/api/cart", json={"name": "Alpha Item", "quantity": 1.0})

    # Switch to User B
    with client.session_transaction() as sess:
        sess["session_id"] = "user_beta"
    res = client.get("/api/cart")
    data = res.get_json()
    assert len(data["items"]) == 0
    assert not any(it["name"] == "Alpha Item" for it in data["items"])


# =========================================================================
# 6. MAYA AI ASSISTANT SMART CART INTEGRATION TESTS
# =========================================================================

def test_maya_explains_cart_replacements():
    """Maya explains why an auto replacement was added to the cart based on expiry."""
    session_id = "test_user_maya_explain"
    setup_clean_session(session_id)

    add_cart_item(
        session_id=session_id,
        name="Amul Milk",
        quantity=1.0,
        unit="pack",
        origin="auto_expiry",
        reason="Amul Milk expires tomorrow (11 Oct) — replacement suggested"
    )

    act = jarvis_action_service.execute_tool("explain_cart_replacements", {"item_name": "Amul Milk"}, session_id)
    assert act["success"] is True
    assert "expires tomorrow" in act["message"].lower()


def test_maya_reports_budget_status():
    """Maya retrieves and explains the user's budget protector status accurately."""
    session_id = "test_user_maya_budget"
    setup_clean_session(session_id)
    update_cart_settings(session_id, budget_limit=500.0)

    add_cart_item(session_id, "Butter", quantity=1.0, unit="pack", estimated_price=58.0, price_type="verified")

    act = jarvis_action_service.execute_tool("get_cart_budget_status", {}, session_id)
    assert act["success"] is True
    assert "remaining" in act["message"].lower() or "500" in act["message"]
