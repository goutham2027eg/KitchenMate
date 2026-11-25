import re
from datetime import datetime, date
from typing import Dict, List, Any, Optional, Tuple
from database import (
    get_db_connection, ensure_user_session,
    record_product_purchase, get_product_purchases, delete_purchase_record,
    estimate_product_price
)

class PriceService:
    """
    Core Domain Service for Kitchen Mate Product Price Intelligence.
    Handles pantry valuation, purchase history tracking, inflation detection,
    and Smart Cart pricing integration.
    """

    DEFAULT_CURRENCY = "INR"
    CURRENCY_SYMBOL = "₹"

    UNIT_NORMALIZATION = {
        # Mass (normalized to kg)
        "kg": ("kg", 1.0),
        "kgs": ("kg", 1.0),
        "kilogram": ("kg", 1.0),
        "kilograms": ("kg", 1.0),
        "g": ("kg", 0.001),
        "gm": ("kg", 0.001),
        "gms": ("kg", 0.001),
        "gram": ("kg", 0.001),
        "grams": ("kg", 0.001),
        # Volume (normalized to L)
        "l": ("L", 1.0),
        "ltr": ("L", 1.0),
        "liter": ("L", 1.0),
        "liters": ("L", 1.0),
        "litre": ("L", 1.0),
        "litres": ("L", 1.0),
        "ml": ("L", 0.001),
        "milliliter": ("L", 0.001),
        "milliliters": ("L", 0.001),
    }

    @classmethod
    def normalize_unit_and_price(cls, quantity: float, unit: str, total_price: float) -> Tuple[float, str, float]:
        """
        Normalizes quantity, unit and price to standard base units for accurate historical comparisons.
        Returns (normalized_quantity, base_unit, normalized_unit_price).
        """
        u_clean = str(unit or "pcs").strip().lower()
        norm_info = cls.UNIT_NORMALIZATION.get(u_clean)
        if norm_info:
            base_unit, factor = norm_info
            norm_qty = quantity * factor
            if norm_qty > 0:
                norm_unit_price = total_price / norm_qty
                return norm_qty, base_unit, round(norm_unit_price, 2)
        qty = max(float(quantity or 1.0), 0.001)
        return qty, u_clean, round(total_price / qty, 2)

    @classmethod
    def normalize_store_name(cls, store: Optional[str]) -> Optional[str]:
        """Standardizes retailer names for coherent multi-store analytics without truncating descriptive names."""
        if not store:
            return None
        s = re.sub(r"\s+", " ", str(store).strip())
        if not s or s.lower() in ["none", "null", "undefined", "unknown", "not specified"]:
            return None
        
        words = s.split(" ")
        formatted = []
        for w in words:
            w_lower = w.lower()
            if w_lower in ["dmart", "d-mart"]:
                formatted.append("DMart")
            elif w_lower in ["bigbasket"]:
                formatted.append("BigBasket")
            elif w_lower in ["zepto"]:
                formatted.append("Zepto")
            elif w_lower in ["blinkit"]:
                formatted.append("Blinkit")
            else:
                formatted.append(w.capitalize())
        return " ".join(formatted)

    @classmethod
    def normalize_name(cls, name: str) -> str:
        """Normalizes product name for consistent price history matching."""
        if not name:
            return ""
        # Remove extra whitespace, lowercase
        cleaned = re.sub(r"\s+", " ", str(name).strip().lower())
        return cleaned

    @classmethod
    def record_purchase(cls, session_id: str, product_name: str, quantity: float,
                        unit: str, purchase_price: float, purchase_date: str = None,
                        store_name: str = None, category: str = "General",
                        inventory_id: int = None, currency: str = None) -> Optional[Dict[str, Any]]:
        """
        Records a new purchase event into history.
        Validates price server-side; ignores or rejects negative values.
        """
        if not product_name or not session_id:
            return None

        clean_name = str(product_name).strip()
        try:
            qty = max(float(quantity or 1.0), 0.001)
        except (ValueError, TypeError):
            qty = 1.0

        try:
            price = float(purchase_price) if purchase_price is not None else 0.0
        except (ValueError, TypeError):
            price = 0.0

        if price < 0:
            raise ValueError("Purchase price cannot be negative")

        # If zero or unpriced, do not record as a verified financial transaction
        if price == 0.0:
            return None

        # Validate purchase date
        p_date = str(purchase_date or "").strip()
        if not p_date or p_date.lower() in ["none", "null", "undefined"]:
            p_date = datetime.now().strftime("%Y-%m-%d")
        else:
            try:
                datetime.strptime(p_date, "%Y-%m-%d")
            except (ValueError, TypeError):
                p_date = datetime.now().strftime("%Y-%m-%d")

        clean_store = cls.normalize_store_name(store_name)

        return record_product_purchase(
            session_id=session_id,
            product_name=clean_name,
            quantity=qty,
            unit=unit or "pcs",
            purchase_price=round(price, 2),
            purchase_date=p_date,
            store_name=clean_store,
            category=category or "General",
            inventory_id=inventory_id,
            currency=currency or cls.DEFAULT_CURRENCY
        )

    @classmethod
    def calculate_pantry_value(cls, session_id: str) -> Dict[str, Any]:
        """
        Calculates the real current valuation of active pantry inventory.
        Handles partially consumed products using proportional remaining value:
          Current Value = (remaining_quantity / initial_quantity) * purchase_price
        Accurately distinguishes known-value inventory from unpriced items.
        """
        ensure_user_session(session_id)
        conn = get_db_connection()
        cursor = conn.cursor()
        cursor.execute("""
            SELECT id, name, category, quantity, unit, cost, initial_quantity, status
            FROM inventory
            WHERE session_id = ? AND status = 'active'
        """, (session_id,))
        rows = [dict(r) for r in cursor.fetchall()]
        conn.close()

        total_pantry_value = 0.0
        total_items_count = len(rows)
        priced_items_count = 0
        unpriced_items_count = 0
        unpriced_items = []
        category_values = {}
        category_counts = {}
        valued_items = []

        for item in rows:
            name = item.get("name") or "Unnamed"
            cat = item.get("category") or "General"
            qty = float(item.get("quantity") or 0.0)
            cost = float(item.get("cost") or 0.0)
            init_qty = float(item.get("initial_quantity") or qty)

            if init_qty <= 0:
                init_qty = qty if qty > 0 else 1.0

            if cost > 0 and qty > 0:
                # Proportional calculation for remaining quantity
                # If quantity equals or exceeds initial, value is full cost
                ratio = min(qty / init_qty, 1.0)
                item_current_val = round(cost * ratio, 2)

                total_pantry_value += item_current_val
                priced_items_count += 1
                category_values[cat] = round(category_values.get(cat, 0.0) + item_current_val, 2)

                unit_price = round(cost / init_qty, 2)
                valued_items.append({
                    "id": item["id"],
                    "name": name,
                    "category": cat,
                    "remaining_quantity": qty,
                    "initial_quantity": init_qty,
                    "unit": item.get("unit", "pcs"),
                    "original_cost": cost,
                    "current_value": item_current_val,
                    "unit_price": unit_price,
                    "is_partially_consumed": qty < init_qty
                })
            else:
                unpriced_items_count += 1
                unpriced_items.append({
                    "id": item["id"],
                    "name": name,
                    "category": cat,
                    "quantity": qty,
                    "unit": item.get("unit", "pcs")
                })

            category_counts[cat] = category_counts.get(cat, 0) + 1

        # Sort valued items descending by current value
        valued_items.sort(key=lambda x: x["current_value"], reverse=True)

        return {
            "currency": cls.DEFAULT_CURRENCY,
            "currency_symbol": cls.CURRENCY_SYMBOL,
            "total_pantry_value": round(total_pantry_value, 2),
            "total_items_count": total_items_count,
            "priced_items_count": priced_items_count,
            "unpriced_items_count": unpriced_items_count,
            "unpriced_items": unpriced_items[:20],
            "category_values": category_values,
            "category_counts": category_counts,
            "top_valued_items": valued_items[:10]
        }

    @classmethod
    def get_product_price_history(cls, session_id: str, product_name: str) -> Dict[str, Any]:
        """
        Retrieves complete chronological price history and calculates inflation/deflation telemetry:
        - Previous unit price
        - Latest unit price
        - Price difference and percentage change
        - Average, min, and max historical unit price
        - Price trend direction
        """
        ensure_user_session(session_id)
        purchases = get_product_purchases(session_id, product_name=product_name, limit=100)

        if not purchases:
            # Check if there is an active inventory item with a cost
            conn = get_db_connection()
            cursor = conn.cursor()
            cursor.execute("""
                SELECT id, name, category, quantity, unit, cost, purchase_date, store_name
                FROM inventory
                WHERE session_id = ? AND LOWER(TRIM(name)) = LOWER(TRIM(?)) AND cost > 0
                ORDER BY added_at DESC LIMIT 1
            """, (session_id, product_name))
            inv_row = cursor.fetchone()
            conn.close()

            if inv_row:
                qty = float(inv_row["quantity"] or 1.0)
                cost = float(inv_row["cost"] or 0.0)
                unit_p = round(cost / qty, 2) if qty > 0 else cost
                purchases = [{
                    "id": inv_row["id"],
                    "product_name": inv_row["name"],
                    "category": inv_row["category"],
                    "quantity": qty,
                    "unit": inv_row["unit"],
                    "purchase_price": cost,
                    "unit_price": unit_p,
                    "purchase_date": inv_row["purchase_date"] or datetime.now().strftime("%Y-%m-%d"),
                    "store_name": inv_row["store_name"]
                }]

        if not purchases:
            return {
                "product_name": product_name,
                "has_history": False,
                "records_count": 0,
                "history": [],
                "latest_price": 0.0,
                "latest_unit_price": 0.0,
                "previous_price": 0.0,
                "previous_unit_price": 0.0,
                "price_diff": 0.0,
                "percentage_change": 0.0,
                "average_unit_price": 0.0,
                "min_unit_price": 0.0,
                "max_unit_price": 0.0,
                "trend": "no_data"
            }

        # Sort chronological (oldest to newest)
        chrono = sorted(purchases, key=lambda x: (x.get("purchase_date") or "", x.get("id") or 0))

        latest = chrono[-1]
        _, latest_base_u, latest_norm_unit_p = cls.normalize_unit_and_price(
            float(latest.get("quantity") or 1.0),
            latest.get("unit") or "pcs",
            float(latest.get("purchase_price") or 0.0)
        )
        latest_p = float(latest.get("purchase_price") or 0.0)

        # Normalize all historical unit prices to standardized base units (kg, L, pcs)
        normalized_unit_prices = []
        for p in chrono:
            _, _, p_norm_unit_p = cls.normalize_unit_and_price(
                float(p.get("quantity") or 1.0),
                p.get("unit") or "pcs",
                float(p.get("purchase_price") or 0.0)
            )
            normalized_unit_prices.append(p_norm_unit_p)

        avg_unit_p = round(sum(normalized_unit_prices) / len(normalized_unit_prices), 2)
        min_unit_p = round(min(normalized_unit_prices), 2)
        max_unit_p = round(max(normalized_unit_prices), 2)

        if len(chrono) > 1:
            prev = chrono[-2]
            _, prev_base_u, prev_norm_unit_p = cls.normalize_unit_and_price(
                float(prev.get("quantity") or 1.0),
                prev.get("unit") or "pcs",
                float(prev.get("purchase_price") or 0.0)
            )
            prev_p = float(prev.get("purchase_price") or 0.0)

            # Prevent comparing unrelated units (e.g. pcs vs kg)
            if latest_base_u == prev_base_u:
                diff = round(latest_norm_unit_p - prev_norm_unit_p, 2)
                pct_change = round(((latest_norm_unit_p - prev_norm_unit_p) / prev_norm_unit_p) * 100, 1) if prev_norm_unit_p > 0 else 0.0

                if diff > 0.05:
                    trend = "increased"
                elif diff < -0.05:
                    trend = "decreased"
                else:
                    trend = "stable"
            else:
                diff = 0.0
                pct_change = 0.0
                trend = "unit_mismatch"
        else:
            prev_p = latest_p
            prev_norm_unit_p = latest_norm_unit_p
            diff = 0.0
            pct_change = 0.0
            trend = "single_purchase"

        formatted_history = []
        for p in reversed(chrono):  # newest first for table display
            _, p_base_u, p_norm_u_p = cls.normalize_unit_and_price(
                float(p.get("quantity") or 1.0),
                p.get("unit") or "pcs",
                float(p.get("purchase_price") or 0.0)
            )
            formatted_history.append({
                "id": p.get("id"),
                "date": p.get("purchase_date") or "Unknown",
                "quantity": float(p.get("quantity") or 1.0),
                "unit": p.get("unit") or "pcs",
                "base_unit": p_base_u,
                "purchase_price": round(float(p.get("purchase_price") or 0.0), 2),
                "unit_price": round(p_norm_u_p, 2),
                "store_name": p.get("store_name") or "Not specified",
                "category": p.get("category") or "General"
            })

        return {
            "product_name": product_name,
            "has_history": True,
            "records_count": len(chrono),
            "history": formatted_history,
            "latest_price": round(latest_p, 2),
            "latest_unit_price": round(latest_norm_unit_p, 2),
            "latest_unit": latest.get("unit", "pcs"),
            "base_unit": latest_base_u,
            "previous_price": round(prev_p, 2),
            "previous_unit_price": round(prev_norm_unit_p, 2),
            "price_diff": diff,
            "percentage_change": pct_change,
            "average_unit_price": avg_unit_p,
            "min_unit_price": min_unit_p,
            "max_unit_price": max_unit_p,
            "trend": trend,
            "currency_symbol": cls.CURRENCY_SYMBOL
        }

    @classmethod
    def get_spending_analytics(cls, session_id: str) -> Dict[str, Any]:
        """
        Calculates month-by-month grocery expenditure, category spending,
        and store-wise distribution from real purchase records.
        """
        ensure_user_session(session_id)
        conn = get_db_connection()
        cursor = conn.cursor()

        # All purchase records
        cursor.execute("""
            SELECT id, product_name, category, quantity, unit,
                   purchase_price, unit_price, purchase_date, store_name
            FROM product_purchases
            WHERE session_id = ?
            ORDER BY purchase_date ASC
        """, (session_id,))
        purchases = [dict(r) for r in cursor.fetchall()]

        # Also aggregate active inventory items with cost as historical purchases if table has few records
        cursor.execute("""
            SELECT id, name as product_name, category, quantity, unit,
                   cost as purchase_price, added_at, purchase_date, store_name
            FROM inventory
            WHERE session_id = ? AND cost > 0
        """, (session_id,))
        inventory_items = [dict(r) for r in cursor.fetchall()]
        conn.close()

        # Build unified monthly aggregates (YYYY-MM)
        monthly_map: Dict[str, float] = {}
        monthly_counts: Dict[str, int] = {}
        category_map: Dict[str, float] = {}
        store_map: Dict[str, float] = {}
        total_spent = 0.0

        all_records = list(purchases)
        # Avoid double-counting inventory if already in purchases
        purchase_inv_ids = {p["inventory_id"] for p in purchases if p.get("inventory_id")}
        for inv in inventory_items:
            if inv["id"] not in purchase_inv_ids:
                p_date = inv.get("purchase_date") or str(inv.get("added_at") or "")[:10]
                if not p_date:
                    p_date = datetime.now().strftime("%Y-%m-%d")
                all_records.append({
                    "product_name": inv["product_name"],
                    "category": inv["category"],
                    "purchase_price": float(inv["purchase_price"] or 0.0),
                    "purchase_date": p_date,
                    "store_name": inv.get("store_name") or "Standard Grocery"
                })

        for rec in all_records:
            price = float(rec.get("purchase_price") or 0.0)
            p_date = str(rec.get("purchase_date") or "")
            cat = str(rec.get("category") or "General")
            store = str(rec.get("store_name") or "General Store")

            month_key = p_date[:7] if len(p_date) >= 7 else datetime.now().strftime("%Y-%m")

            monthly_map[month_key] = round(monthly_map.get(month_key, 0.0) + price, 2)
            monthly_counts[month_key] = monthly_counts.get(month_key, 0) + 1
            category_map[cat] = round(category_map.get(cat, 0.0) + price, 2)
            store_map[store] = round(store_map.get(store, 0.0) + price, 2)
            total_spent += price

        # Sort months chronologically
        sorted_months = sorted(monthly_map.keys())
        monthly_series = [
            {
                "month": m,
                "label": datetime.strptime(m, "%Y-%m").strftime("%b %Y") if len(m) == 7 else m,
                "total_spent": monthly_map[m],
                "purchases_count": monthly_counts.get(m, 0)
            }
            for m in sorted_months[-12:]  # Last 12 recorded months
        ]

        # Current month spending
        now_month_key = datetime.now().strftime("%Y-%m")
        current_month_spent = monthly_map.get(now_month_key, 0.0)

        # Top product spenders
        product_spend_map: Dict[str, float] = {}
        for rec in all_records:
            p_name = rec.get("product_name") or "Unknown"
            product_spend_map[p_name] = round(product_spend_map.get(p_name, 0.0) + float(rec.get("purchase_price") or 0.0), 2)

        top_products = sorted(
            [{"name": k, "total_spent": v} for k, v in product_spend_map.items()],
            key=lambda x: x["total_spent"],
            reverse=True
        )[:8]

        return {
            "total_grocery_spending": round(total_spent, 2),
            "current_month_spending": round(current_month_spent, 2),
            "monthly_series": monthly_series,
            "category_spending": category_map,
            "store_spending": store_map,
            "top_products": top_products,
            "currency_symbol": cls.CURRENCY_SYMBOL
        }

    @classmethod
    def get_price_intelligence_summary(cls, session_id: str) -> Dict[str, Any]:
        """
        Generates the complete Price Intelligence KPI payload for dashboard:
        - Total pantry value
        - Total grocery purchase spending
        - Current month spending
        - Inflation alerts (rising prices)
        - Price drops
        - Most expensive pantry products
        """
        pantry_val = cls.calculate_pantry_value(session_id)
        spending = cls.get_spending_analytics(session_id)

        # Identify all distinct products recorded for inflation comparison
        conn = get_db_connection()
        cursor = conn.cursor()
        cursor.execute("""
            SELECT DISTINCT product_name FROM product_purchases
            WHERE session_id = ?
        """, (session_id,))
        distinct_products = [r["product_name"] for r in cursor.fetchall()]
        conn.close()

        rising_products = []
        dropping_products = []
        all_histories = []

        for p_name in distinct_products:
            hist = cls.get_product_price_history(session_id, p_name)
            if hist["has_history"]:
                all_histories.append(hist)
                if hist["trend"] == "increased":
                    rising_products.append({
                        "product_name": hist["product_name"],
                        "latest_price": hist["latest_price"],
                        "previous_price": hist["previous_price"],
                        "latest_unit_price": hist["latest_unit_price"],
                        "previous_unit_price": hist["previous_unit_price"],
                        "unit": hist["latest_unit"],
                        "price_diff": hist["price_diff"],
                        "percentage_change": hist["percentage_change"]
                    })
                elif hist["trend"] == "decreased":
                    dropping_products.append({
                        "product_name": hist["product_name"],
                        "latest_price": hist["latest_price"],
                        "previous_price": hist["previous_price"],
                        "latest_unit_price": hist["latest_unit_price"],
                        "previous_unit_price": hist["previous_unit_price"],
                        "unit": hist["latest_unit"],
                        "price_diff": hist["price_diff"],
                        "percentage_change": hist["percentage_change"]
                    })

        # Sort rising products descending by percentage increase
        rising_products.sort(key=lambda x: x["percentage_change"], reverse=True)
        dropping_products.sort(key=lambda x: abs(x["percentage_change"]), reverse=True)

        return {
            "pantry_value": pantry_val,
            "spending": spending,
            "rising_products": rising_products,
            "dropping_products": dropping_products,
            "tracked_products_count": len(distinct_products),
            "unpriced_items_count": pantry_val["unpriced_items_count"],
            "currency_symbol": cls.CURRENCY_SYMBOL
        }

    @classmethod
    def get_benchmark_for_product(cls, session_id: str, product_name: str,
                                 quantity: float = 1.0, unit: str = "pcs") -> Tuple[float, str, Optional[Dict[str, Any]]]:
        """
        Integrates with Smart Cart & Add Product inputs:
        1. Checks user's personal purchase history for the latest verified price.
        2. If found, scales by requested quantity and returns with 'verified_history'.
        3. If not found, falls back to static Indian pantry benchmark prices ('estimated').
        """
        clean_name = str(product_name or "").strip()
        hist = cls.get_product_price_history(session_id, clean_name)

        if hist.get("has_history") and hist.get("latest_unit_price", 0) > 0:
            unit_p = hist["latest_unit_price"]
            scaled_p = round(unit_p * max(float(quantity or 1.0), 0.001), 2)
            meta = {
                "source": "personal_purchase_history",
                "latest_unit_price": unit_p,
                "latest_unit": hist.get("latest_unit", unit),
                "trend": hist.get("trend"),
                "percentage_change": hist.get("percentage_change", 0.0),
                "last_purchased_date": hist.get("history", [{}])[0].get("date") if hist.get("history") else None
            }
            return scaled_p, "verified_history", meta

        # Fallback to existing benchmark prices in database.py
        est_p, p_type = estimate_product_price(clean_name, quantity, unit)
        return est_p, p_type, None


price_service = PriceService()

