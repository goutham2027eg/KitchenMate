import os
import sys
import pytest
import json

# Ensure project root is in sys.path
sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from app import create_app
from database import get_db_connection, init_db, record_product_purchase, get_product_purchases
from services.price_service import price_service
from services.inventory_service import inventory_service
from services.replenishment_service import replenishment_service

@pytest.fixture
def app():
    application = create_app()
    application.config["TESTING"] = True
    application.config["ENABLE_CSRF"] = False
    return application

@pytest.fixture
def client(app):
    return app.test_client()

@pytest.fixture
def auth_session(client):
    with client.session_transaction() as sess:
        sess["session_id"] = "test_price_user_1"
        sess["csrf_token"] = "test_csrf_token"
    return "test_price_user_1"


def test_01_purchase_price_validation_and_storage(auth_session):
    """Verifies non-negative validation, decimal support, and database persistence."""
    session_id = auth_session
    conn = get_db_connection()
    conn.execute("DELETE FROM product_purchases WHERE session_id = ?", (session_id,))
    conn.commit()
    conn.close()

    # 1. Valid purchase with decimal and store
    rec = price_service.record_purchase(
        session_id=session_id,
        product_name="Basmati Rice",
        quantity=5.0,
        unit="kg",
        purchase_price=350.50,
        purchase_date="2026-11-01",
        store_name="DMart Supermarket",
        category="Pantry"
    )
    assert rec is not None
    assert rec["product_name"] == "Basmati Rice"
    assert rec["purchase_price"] == 350.50
    assert rec["unit_price"] == round(350.50 / 5.0, 2)
    assert rec["store_name"] == "DMart Supermarket"
    assert rec["currency"] == "INR"

    # 2. Negative price raises ValueError
    with pytest.raises(ValueError):
        price_service.record_purchase(
            session_id=session_id,
            product_name="Basmati Rice",
            quantity=1.0,
            unit="kg",
            purchase_price=-50.0
        )

    # 3. Zero price is ignored (not a financial transaction)
    zero_rec = price_service.record_purchase(
        session_id=session_id,
        product_name="Water",
        quantity=1.0,
        unit="L",
        purchase_price=0.0
    )
    assert zero_rec is None


def test_02_multi_point_price_history_and_inflation_telemetry(auth_session):
    """Verifies chronological tracking of multiple purchases and trend calculations."""
    session_id = "test_price_history_user"

    # Clean previous records for test session
    conn = get_db_connection()
    conn.execute("DELETE FROM product_purchases WHERE session_id = ?", (session_id,))
    conn.commit()
    conn.close()

    # Purchase 1: 01 Oct 2026, 5kg @ ₹320 (unit price: 64.0)
    price_service.record_purchase(
        session_id=session_id,
        product_name="Sona Masoori Rice",
        quantity=5.0,
        unit="kg",
        purchase_price=320.0,
        purchase_date="2026-10-01",
        store_name="Local Kirana"
    )

    # Purchase 2: 20 Oct 2026, 5kg @ ₹340 (unit price: 68.0)
    price_service.record_purchase(
        session_id=session_id,
        product_name="Sona Masoori Rice",
        quantity=5.0,
        unit="kg",
        purchase_price=340.0,
        purchase_date="2026-10-20",
        store_name="Local Kirana"
    )

    # Purchase 3: 05 Nov 2026, 5kg @ ₹350 (unit price: 70.0)
    price_service.record_purchase(
        session_id=session_id,
        product_name="Sona Masoori Rice",
        quantity=5.0,
        unit="kg",
        purchase_price=350.0,
        purchase_date="2026-11-05",
        store_name="DMart"
    )

    history = price_service.get_product_price_history(session_id, "Sona Masoori Rice")

    assert history["has_history"] is True
    assert history["records_count"] == 3
    assert len(history["history"]) == 3

    # Latest vs Previous unit price
    assert history["latest_unit_price"] == 70.0
    assert history["previous_unit_price"] == 68.0
    assert history["price_diff"] == 2.0  # 70 - 68
    assert history["percentage_change"] == round(((70.0 - 68.0) / 68.0) * 100, 1)
    assert history["trend"] == "increased"

    # Averages
    expected_avg = round((64.0 + 68.0 + 70.0) / 3, 2)
    assert history["average_unit_price"] == expected_avg
    assert history["min_unit_price"] == 64.0
    assert history["max_unit_price"] == 70.0


def test_03_proportional_pantry_value_calculation(auth_session):
    """Verifies that inventory valuation accounts for partially consumed items accurately."""
    session_id = "test_pantry_val_user"
    from database import ensure_user_session
    ensure_user_session(session_id)

    # Clean previous inventory
    conn = get_db_connection()
    conn.execute("DELETE FROM inventory WHERE session_id = ?", (session_id,))
    conn.commit()
    conn.close()

    # Item 1: Full stock (5kg Rice, cost ₹350)
    inventory_service.add_item(
        session_id=session_id,
        name="Rice",
        category="Pantry",
        quantity=5.0,
        unit="kg",
        cost=350.0
    )

    # Item 2: Partially consumed (2L Oil, cost ₹300, remaining 1L)
    oil_item = inventory_service.add_item(
        session_id=session_id,
        name="Sunflower Oil",
        category="Pantry",
        quantity=2.0,
        unit="L",
        cost=300.0
    )
    # Simulate partial consumption: quantity updated to 1.0 (initial_quantity remains 2.0)
    inventory_service.update_item(session_id, oil_item["id"], quantity=1.0)

    # Item 3: Sugar (2kg Sugar, cost ₹100, full stock)
    inventory_service.add_item(
        session_id=session_id,
        name="Sugar",
        category="Pantry",
        quantity=2.0,
        unit="kg",
        cost=100.0
    )

    # Item 4: Unpriced Salt (1kg, cost ₹0)
    inventory_service.add_item(
        session_id=session_id,
        name="Table Salt",
        category="Pantry",
        quantity=1.0,
        unit="kg",
        cost=0.0
    )

    pantry_val = price_service.calculate_pantry_value(session_id)

    # Calculations:
    # Rice: 5/5 * 350 = 350
    # Oil: 1/2 * 300 = 150
    # Sugar: 2/2 * 100 = 100
    # Expected total = 350 + 150 + 100 = 600 (not 750!)
    assert pantry_val["total_pantry_value"] == 600.0
    assert pantry_val["total_items_count"] == 4
    assert pantry_val["priced_items_count"] == 3
    assert pantry_val["unpriced_items_count"] == 1
    assert pantry_val["category_values"].get("Pantry") == 600.0


def test_04_smart_cart_personal_price_integration(auth_session):
    """Verifies that Smart Cart prioritizes personal purchase history over static benchmarks."""
    session_id = "test_cart_price_user"
    conn = get_db_connection()
    conn.execute("DELETE FROM product_purchases WHERE session_id = ?", (session_id,))
    conn.commit()
    conn.close()

    # Record purchase: Organic Milk @ ₹75 per L
    price_service.record_purchase(
        session_id=session_id,
        product_name="Organic Milk",
        quantity=1.0,
        unit="L",
        purchase_price=75.0,
        purchase_date="2026-11-01"
    )

    # Query benchmark for Organic Milk
    bench_price, price_type, meta = price_service.get_benchmark_for_product(
        session_id=session_id,
        product_name="Organic Milk",
        quantity=2.0,
        unit="L"
    )

    # Should use personal unit price (75.0 * 2 = 150.0) and flag verified_history
    assert bench_price == 150.0
    assert price_type == "verified_history"
    assert meta["source"] == "personal_purchase_history"

    # Query unknown custom product not in personal history
    unknown_price, unk_type, unk_meta = price_service.get_benchmark_for_product(
        session_id=session_id,
        product_name="Rare Himalayan Mushroom",
        quantity=1.0,
        unit="kg"
    )
    assert unk_type in ["estimated", "unknown"]


def test_05_price_intelligence_api_routes(client, auth_session):
    """Tests all REST endpoints in routes/price_intelligence.py."""
    # 1. Summary Endpoint
    res = client.get("/api/price-intelligence/summary")
    assert res.status_code == 200
    data = res.get_json()
    assert "pantry_value" in data
    assert "spending" in data
    assert "rising_products" in data

    # 2. Record Purchase via POST
    post_res = client.post(
        "/api/price-intelligence/purchases",
        data=json.dumps({
            "product_name": "Turmeric Powder",
            "quantity": 0.5,
            "unit": "kg",
            "purchase_price": 120.0,
            "purchase_date": "2026-11-04",
            "store_name": "Apollo Pharmacy",
            "category": "Spices"
        }),
        content_type="application/json"
    )
    assert post_res.status_code == 201
    purch = post_res.get_json()["purchase"]
    purch_id = purch["id"]
    assert purch["product_name"] == "Turmeric Powder"
    assert purch["purchase_price"] == 120.0

    # 3. Product History Endpoint
    hist_res = client.get("/api/price-intelligence/history?product=Turmeric+Powder")
    assert hist_res.status_code == 200
    hist_data = hist_res.get_json()
    assert hist_data["has_history"] is True
    assert hist_data["latest_price"] == 120.0

    # 4. Benchmark Endpoint
    bench_res = client.get("/api/price-intelligence/benchmark/Turmeric%20Powder?quantity=1.0")
    assert bench_res.status_code == 200
    bench_data = bench_res.get_json()
    assert bench_data["price_type"] == "verified_history"

    # 5. Spending Analytics Endpoint
    spend_res = client.get("/api/price-intelligence/spending")
    assert spend_res.status_code == 200
    spend_data = spend_res.get_json()
    assert "monthly_series" in spend_data
    assert "category_spending" in spend_data

    # 6. Delete Purchase Endpoint
    del_res = client.delete(f"/api/price-intelligence/purchases/{purch_id}")
    assert del_res.status_code == 200
    assert del_res.get_json()["success"] is True

    # 7. Frontend Page Renders 200
    page_res = client.get("/price-intelligence")
    assert page_res.status_code == 200
    assert b"Product Price Intelligence" in page_res.data


def test_06_session_isolation_security(client):
    """Verifies that user A cannot see or delete user B's purchase history."""
    # User A records purchase
    with client.session_transaction() as sess:
        sess["session_id"] = "user_alpha"
    res_a = client.post(
        "/api/price-intelligence/purchases",
        data=json.dumps({
            "product_name": "Secret Ingredient",
            "quantity": 1.0,
            "unit": "kg",
            "purchase_price": 500.0
        }),
        content_type="application/json"
    )
    assert res_a.status_code == 201
    purch_id = res_a.get_json()["purchase"]["id"]

    # User B tries to view User A's history
    with client.session_transaction() as sess:
        sess["session_id"] = "user_beta"
    hist_b = client.get("/api/price-intelligence/history?product=Secret+Ingredient")
    assert hist_b.status_code == 200
    assert hist_b.get_json()["has_history"] is False

    # User B attempts to delete User A's purchase record -> must fail
    del_b = client.delete(f"/api/price-intelligence/purchases/{purch_id}")
    assert del_b.status_code == 404
