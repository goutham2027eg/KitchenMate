from datetime import datetime, date, timedelta
from typing import List, Dict, Any, Optional
from database import get_db_connection, ensure_user_session
from services.event_manager import event_manager

# Standard kitchen food categories with emojis
CATEGORY_EMOJIS = {
    "Produce": "🥦",
    "Vegetables": "🥕",
    "Fruits": "🍎",
    "Dairy": "🥛",
    "Bakery": "🍞",
    "Pantry": "🍚",
    "Spices": "🌶️",
    "Snacks": "🍿",
    "Beverages": "☕",
    "Frozen": "🧊",
    "Meat & Eggs": "🥚",
    "General": "📦"
}

def get_item_emoji(name: str, category: str) -> str:
    """Assigns an appropriate vibrant emoji to a food item based on name or category."""
    name_lower = name.lower()
    if "milk" in name_lower: return "🥛"
    if "egg" in name_lower: return "🥚"
    if "bread" in name_lower or "toast" in name_lower: return "🍞"
    if "tomato" in name_lower: return "🍅"
    if "onion" in name_lower: return "🧅"
    if "potato" in name_lower: return "🥔"
    if "rice" in name_lower: return "🍚"
    if "dal" in name_lower or "lentil" in name_lower: return "🍲"
    if "tea" in name_lower or "chai" in name_lower: return "☕"
    if "curd" in name_lower or "yogurt" in name_lower: return "🥣"
    if "maggi" in name_lower or "noodle" in name_lower: return "🍜"
    if "cheese" in name_lower or "paneer" in name_lower: return "🧀"
    if "apple" in name_lower: return "🍎"
    if "banana" in name_lower: return "🍌"
    if "butter" in name_lower or "ghee" in name_lower: return "🧈"
    if "garlic" in name_lower: return "🧄"
    if "chilli" in name_lower or "pepper" in name_lower: return "🌶️"
    if "lemon" in name_lower or "lime" in name_lower: return "🍋"
    if "chicken" in name_lower: return "🍗"
    if "fish" in name_lower: return "🐟"
    return CATEGORY_EMOJIS.get(category, "📦")

class InventoryService:
    """
    Manages kitchen pantry, actual expiry tracking, idempotent reminder scheduling,
    and food waste intelligence tracking.
    """

    @staticmethod
    def calculate_expiry_status(expiry_str: Optional[str], date_type: str = "expiry") -> dict:
        """
        Phase 14 & 15: Calculates status strictly from actual stored expiry date.
        Never fabricates dates.
        """
        if not expiry_str or str(expiry_str).strip().lower() in ["none", "null", "", "unknown"]:
            return {
                "status": "unknown",
                "days_left": None,
                "badge_text": "Expiry Unknown",
                "urgency": "neutral",
                "action_needed": True,
                "message": "Scan or enter physical package expiry"
            }

        try:
            exp_date = datetime.strptime(str(expiry_str).strip(), "%Y-%m-%d").date()
        except ValueError:
            return {
                "status": "unknown",
                "days_left": None,
                "badge_text": "Invalid Date",
                "urgency": "neutral",
                "action_needed": True,
                "message": "Please re-verify date format (YYYY-MM-DD)"
            }

        today = date.today()
        days_left = (exp_date - today).days

        prefix = "Best before: " if date_type == "best_before" else ("Use by: " if date_type == "use_by" else "")

        if days_left < 0:
            return {
                "status": "expired",
                "days_left": days_left,
                "badge_text": f"Expired {abs(days_left)}d ago",
                "urgency": "danger",
                "action_needed": False,
                "message": f"{prefix}Expired on {exp_date.strftime('%d %b %Y')}"
            }
        elif days_left == 0:
            return {
                "status": "today",
                "days_left": 0,
                "badge_text": "Expires Today!",
                "urgency": "danger",
                "action_needed": False,
                "message": f"{prefix}Expires today ({exp_date.strftime('%d %b %Y')})"
            }
        elif days_left <= 3:
            return {
                "status": "soon",
                "days_left": days_left,
                "badge_text": f"{days_left}d left (Use Soon)",
                "urgency": "warning",
                "action_needed": False,
                "message": f"{prefix}Expires in {days_left} days ({exp_date.strftime('%d %b %Y')})"
            }
        else:
            return {
                "status": "safe",
                "days_left": days_left,
                "badge_text": f"{days_left}d left",
                "urgency": "safe",
                "action_needed": False,
                "message": f"{prefix}Good until {exp_date.strftime('%d %b %Y')}"
            }

    @classmethod
    def schedule_idempotent_reminders(cls, session_id: str, item_id: int, expiry_str: Optional[str]):
        """
        Phase 14: Creates or updates idempotent expiry reminders for 7d, 3d, 1d, and 0d before expiry.
        """
        if not expiry_str or str(expiry_str).strip().lower() in ["none", "null", ""]:
            # Delete any existing reminders if expiry is removed
            try:
                conn = get_db_connection()
                cursor = conn.cursor()
                cursor.execute("DELETE FROM reminders WHERE session_id = ? AND item_id = ?", (session_id, item_id))
                conn.commit()
                conn.close()
            except Exception:
                pass
            return

        try:
            exp_date = datetime.strptime(str(expiry_str).strip(), "%Y-%m-%d").date()
        except ValueError:
            return

        conn = get_db_connection()
        cursor = conn.cursor()

        reminder_offsets = [
            ("7d", 7),
            ("3d", 3),
            ("1d", 1),
            ("0d", 0)
        ]

        now_str = datetime.now().strftime("%Y-%m-%d %H:%M:%S")

        for r_type, offset_days in reminder_offsets:
            sched_date = (exp_date - timedelta(days=offset_days)).strftime("%Y-%m-%d")
            cursor.execute("""
                INSERT INTO reminders (session_id, item_id, reminder_type, scheduled_date, is_sent, created_at, updated_at)
                VALUES (?, ?, ?, ?, 0, ?, ?)
                ON CONFLICT(session_id, item_id, reminder_type) DO UPDATE SET
                    scheduled_date = excluded.scheduled_date,
                    is_sent = 0,
                    updated_at = excluded.updated_at
            """, (session_id, item_id, r_type, sched_date, now_str, now_str))

        conn.commit()
        conn.close()

    @classmethod
    def get_inventory(cls, session_id: str, category: Optional[str] = None, 
                      status: str = "active") -> List[Dict[str, Any]]:
        """Retrieves and enriches all inventory items for the user session."""
        conn = get_db_connection()
        cursor = conn.cursor()
        
        query = "SELECT * FROM inventory WHERE session_id = ? AND status = ?"
        params = [session_id, status]
        if category and category != "All":
            query += " AND category = ?"
            params.append(category)

        query += " ORDER BY CASE WHEN expiry_date IS NULL OR expiry_date = '' THEN 1 ELSE 0 END, expiry_date ASC"

        cursor.execute(query, params)
        rows = cursor.fetchall()

        # Query active cart items for this session to flag items already in cart
        cursor.execute("""
            SELECT id, name, source_inventory_id, origin, is_checked 
            FROM shopping_list 
            WHERE session_id = ? AND is_checked = 0
        """, (session_id,))
        cart_rows = [dict(r) for r in cursor.fetchall()]
        conn.close()

        from services.replenishment_service import normalize_food_name

        items = []
        for row in rows:
            item = dict(row)
            status_info = cls.calculate_expiry_status(item.get("expiry_date"), item.get("date_type", "expiry"))
            item.update(status_info)
            item["emoji"] = get_item_emoji(item["name"], item["category"])

            # Proportional pantry valuation
            qty = float(item.get("quantity") or 0.0)
            cost = float(item.get("cost") or 0.0)
            init_qty = float(item.get("initial_quantity") or qty)
            if init_qty <= 0:
                init_qty = qty if qty > 0 else 1.0
            if cost > 0 and qty > 0:
                ratio = min(qty / init_qty, 1.0)
                item["current_value"] = round(cost * ratio, 2)
                item["unit_price"] = round(cost / init_qty, 2)
                item["is_partially_consumed"] = qty < init_qty
            else:
                item["current_value"] = 0.0
                item["unit_price"] = 0.0
                item["is_partially_consumed"] = False

            # Check if this item is in the smart cart
            item_norm = normalize_food_name(item["name"])
            in_cart = False
            for c_row in cart_rows:
                if c_row.get("source_inventory_id") == item["id"]:
                    in_cart = True
                    break
                if normalize_food_name(c_row.get("name")) == item_norm:
                    in_cart = True
                    break
            item["in_cart"] = in_cart

            items.append(item)
        return items

    @classmethod
    def add_item(cls, session_id: str, name: str, category: str = "General", 
                 quantity: float = 1.0, unit: str = "pcs", 
                 expiry_date: Optional[str] = None, date_type: str = "expiry",
                 expiry_confidence: str = "manual", expiry_source: str = "manual",
                 cost: float = 0.0, purchase_date: Optional[str] = None,
                 store_name: Optional[str] = None) -> Dict[str, Any]:
        """Inserts an inventory item, schedules reminders, records price intelligence, and broadcasts real-time SSE event."""
        clean_exp = str(expiry_date).strip() if expiry_date else None
        if clean_exp in ["", "none", "null", "undefined"]:
            clean_exp = None

        ensure_user_session(session_id)
        init_qty = float(quantity) if quantity else 1.0

        conn = get_db_connection()
        cursor = conn.cursor()
        cursor.execute("""
            INSERT INTO inventory (
                session_id, name, category, quantity, unit, expiry_date,
                date_type, expiry_confidence, expiry_source, status, cost,
                purchase_date, store_name, initial_quantity
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)
        """, (
            session_id,
            name.strip(),
            category.strip() or "General",
            init_qty,
            unit.strip() or "pcs",
            clean_exp,
            date_type,
            expiry_confidence,
            expiry_source,
            float(cost) if cost else 0.0,
            purchase_date,
            store_name,
            init_qty
        ))
        item_id = cursor.lastrowid
        conn.commit()

        cursor.execute("SELECT * FROM inventory WHERE id = ? AND session_id = ?", (item_id, session_id))
        new_row = dict(cursor.fetchone())
        conn.close()

        # Record purchase in Price Intelligence History if cost is provided
        if cost and float(cost) > 0:
            try:
                from services.price_service import price_service
                price_service.record_purchase(
                    session_id=session_id,
                    product_name=name.strip(),
                    quantity=init_qty,
                    unit=unit.strip() or "pcs",
                    purchase_price=float(cost),
                    purchase_date=purchase_date,
                    store_name=store_name,
                    category=category.strip() or "General",
                    inventory_id=item_id
                )
            except Exception as e_price:
                print(f"[InventoryService] Price record notice: {e_price}")

        # Schedule idempotent reminders
        if clean_exp:
            cls.schedule_idempotent_reminders(session_id, item_id, clean_exp)

        status_info = cls.calculate_expiry_status(new_row.get("expiry_date"), new_row.get("date_type", "expiry"))
        new_row.update(status_info)
        new_row["emoji"] = get_item_emoji(new_row["name"], new_row["category"])

        # Broadcast SSE to all user tabs
        event_manager.broadcast_to_session(session_id, "inventory.added", new_row)

        # Proactively broadcast expiry alert if item expires today or soon
        if status_info.get("status") in ["today", "expired", "soon"]:
            cls._broadcast_expiry_alert(session_id, new_row, status_info)

        # Smart Replenishment Cart: Synchronize and remove matching auto-replacements
        try:
            from services.replenishment_service import replenishment_service
            sync_result = replenishment_service.sync_cart_on_restock(session_id, new_row)
            if sync_result.get("matched"):
                new_row["restock_sync"] = sync_result
        except Exception as e_sync:
            print(f"[InventoryService] Cart restocking sync notice: {e_sync}")

        return new_row

    @classmethod
    def _broadcast_expiry_alert(cls, session_id: str, item_dict: dict, status_info: dict):
        """Helper to broadcast unified expiry alert and toast across user sessions."""
        st = status_info.get("status")
        name = item_dict.get("name", "Item")
        exp_date = item_dict.get("expiry_date")
        days_left = status_info.get("days_left", 0)

        if st == "today":
            msg = f"🚨 Expiry Alert: {name} EXPIRES TODAY ({exp_date})! Cook it now."
            urgency = "danger"
            act_label = "Cook Now"
            act_url = "/food-rescue"
        elif st == "expired":
            msg = f"🚨 Expiry Alert: {name} expired {abs(days_left)}d ago ({exp_date})!"
            urgency = "danger"
            act_label = "Cook Now"
            act_url = "/food-rescue"
        else:
            msg = f"⏳ Expiry Warning: {name} expires in {days_left} day(s) ({exp_date})."
            urgency = "warning"
            act_label = "View Use First"
            act_url = "/use-first"

        payload = {
            "title": "Pantry Expiry Alert",
            "message": msg,
            "type": urgency,
            "item_id": item_dict.get("id"),
            "item_name": name,
            "expiry_date": exp_date,
            "days_left": days_left,
            "status": st,
            "action_label": act_label,
            "action_url": act_url
        }
        event_manager.broadcast_to_session(session_id, "expiry.alert", payload)
        event_manager.broadcast_to_session(session_id, "notification.new", payload)

    @classmethod
    def update_item(cls, session_id: str, item_id: int, **kwargs) -> Optional[Dict[str, Any]]:
        """Updates an inventory item, updates reminders, and broadcasts real-time SSE event."""
        allowed_fields = [
            "name", "category", "quantity", "unit", "expiry_date", "date_type",
            "expiry_confidence", "expiry_source", "cost", "purchase_date",
            "store_name", "initial_quantity"
        ]
        updates = {k: v for k, v in kwargs.items() if k in allowed_fields}
        if not updates:
            return None

        # Clean expiry_date
        if "expiry_date" in updates:
            val = str(updates["expiry_date"]).strip() if updates["expiry_date"] else None
            updates["expiry_date"] = None if val in ["", "none", "null", "undefined"] else val

        conn = get_db_connection()
        cursor = conn.cursor()
        set_clauses = ", ".join([f"{k} = ?" for k in updates.keys()])
        params = list(updates.values()) + [item_id, session_id]

        cursor.execute(f"UPDATE inventory SET {set_clauses} WHERE id = ? AND session_id = ?", params)
        if cursor.rowcount == 0:
            conn.close()
            return None
        conn.commit()

        cursor.execute("SELECT * FROM inventory WHERE id = ? AND session_id = ?", (item_id, session_id))
        updated_row = cursor.fetchone()
        conn.close()

        if updated_row:
            item_dict = dict(updated_row)
            # If cost or purchase details were updated with a valid price, ensure recorded in price intelligence
            if ("cost" in updates or "store_name" in updates or "purchase_date" in updates) and float(item_dict.get("cost") or 0.0) > 0:
                try:
                    from services.price_service import price_service
                    price_service.record_purchase(
                        session_id=session_id,
                        product_name=item_dict.get("name", ""),
                        quantity=float(item_dict.get("quantity") or 1.0),
                        unit=item_dict.get("unit", "pcs"),
                        purchase_price=float(item_dict["cost"]),
                        purchase_date=item_dict.get("purchase_date"),
                        store_name=item_dict.get("store_name"),
                        category=item_dict.get("category", "General"),
                        inventory_id=item_id
                    )
                except Exception as e_pr:
                    print(f"[InventoryService] Update price record notice: {e_pr}")

            # Update reminders if expiry changed
            if "expiry_date" in updates:
                cls.schedule_idempotent_reminders(session_id, item_id, item_dict.get("expiry_date"))

            status_info = cls.calculate_expiry_status(item_dict.get("expiry_date"), item_dict.get("date_type", "expiry"))
            item_dict.update(status_info)
            item_dict["emoji"] = get_item_emoji(item_dict["name"], item_dict["category"])
            event_manager.broadcast_to_session(session_id, "inventory.updated", item_dict)

            # Proactively broadcast expiry alert if updated item expires today or soon
            if status_info.get("status") in ["today", "expired", "soon"]:
                cls._broadcast_expiry_alert(session_id, item_dict, status_info)

            return item_dict
        return None

    @classmethod
    def mark_item_consumed(cls, session_id: str, item_id: int) -> bool:
        """Marks item as consumed (Food Saved)."""
        conn = get_db_connection()
        cursor = conn.cursor()
        now_str = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        cursor.execute("""
            UPDATE inventory SET status = 'consumed', consumed_at = ?
            WHERE id = ? AND session_id = ?
        """, (now_str, item_id, session_id))
        affected = cursor.rowcount > 0
        
        # Delete reminders
        cursor.execute("DELETE FROM reminders WHERE session_id = ? AND item_id = ?", (session_id, item_id))
        conn.commit()
        conn.close()

        if affected:
            event_manager.broadcast_to_session(session_id, "inventory.consumed", {"id": item_id})
        return affected

    @classmethod
    def mark_item_discarded(cls, session_id: str, item_id: int, reason: str = "expired", cost: float = 0.0) -> bool:
        """Marks item as discarded and logs to food_waste tracking."""
        conn = get_db_connection()
        cursor = conn.cursor()
        cursor.execute("SELECT * FROM inventory WHERE id = ? AND session_id = ?", (item_id, session_id))
        row = cursor.fetchone()
        if not row:
            conn.close()
            return False

        item = dict(row)
        now_str = datetime.now().strftime("%Y-%m-%d %H:%M:%S")

        # Update inventory status
        cursor.execute("""
            UPDATE inventory SET status = 'discarded', discarded_at = ?
            WHERE id = ? AND session_id = ?
        """, (now_str, item_id, session_id))

        # Insert food waste entry
        cursor.execute("""
            INSERT INTO food_waste (session_id, item_id, item_name, category, quantity, unit, reason, cost, wasted_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, (session_id, item_id, item["name"], item["category"], item["quantity"], item["unit"], reason, float(cost or item.get("cost", 0.0)), now_str))

        # Delete reminders
        cursor.execute("DELETE FROM reminders WHERE session_id = ? AND item_id = ?", (session_id, item_id))
        conn.commit()
        conn.close()

        event_manager.broadcast_to_session(session_id, "inventory.discarded", {"id": item_id, "reason": reason})
        return True

    @classmethod
    def delete_item(cls, session_id: str, item_id: int) -> bool:
        """Permanently removes an inventory item."""
        conn = get_db_connection()
        cursor = conn.cursor()
        cursor.execute("DELETE FROM reminders WHERE session_id = ? AND item_id = ?", (session_id, item_id))
        cursor.execute("DELETE FROM inventory WHERE id = ? AND session_id = ?", (item_id, session_id))
        deleted = cursor.rowcount > 0
        conn.commit()
        conn.close()

        if deleted:
            event_manager.broadcast_to_session(session_id, "inventory.removed", {"id": item_id})
        return deleted

    @classmethod
    def get_stats(cls, session_id: str) -> Dict[str, Any]:
        """Calculates live pantry & food waste counters."""
        active_items = cls.get_inventory(session_id, status="active")
        total_active = len(active_items)
        expiring_soon = sum(1 for it in active_items if it["status"] in ["soon", "today"])
        expired_active = sum(1 for it in active_items if it["status"] == "expired")
        unknown_expiry = sum(1 for it in active_items if it["status"] == "unknown")

        conn = get_db_connection()
        cursor = conn.cursor()
        
        # Consumed count
        cursor.execute("SELECT COUNT(*) as cnt FROM inventory WHERE session_id = ? AND status = 'consumed'", (session_id,))
        consumed_count = cursor.fetchone()["cnt"]

        # Wasted count & cost
        cursor.execute("SELECT COUNT(*) as cnt, COALESCE(SUM(cost), 0.0) as total_cost FROM food_waste WHERE session_id = ?", (session_id,))
        waste_row = cursor.fetchone()
        wasted_count = waste_row["cnt"]
        wasted_cost = waste_row["total_cost"]

        conn.close()

        # Pantry valuation
        try:
            from services.price_service import price_service
            pantry_val = price_service.calculate_pantry_value(session_id)
            total_pantry_value = pantry_val.get("total_pantry_value", 0.0)
            priced_items_count = pantry_val.get("priced_items_count", 0)
            unpriced_items_count = pantry_val.get("unpriced_items_count", 0)
        except Exception:
            total_pantry_value = 0.0
            priced_items_count = 0
            unpriced_items_count = total_active

        return {
            "total_items": total_active,
            "expiring_soon": expiring_soon,
            "expired_items": expired_active,
            "unknown_expiry": unknown_expiry,
            "consumed_count": consumed_count,
            "wasted_count": wasted_count,
            "wasted_cost": round(wasted_cost, 2),
            "food_saved": consumed_count,
            "total_pantry_value": round(total_pantry_value, 2),
            "priced_items_count": priced_items_count,
            "unpriced_items_count": unpriced_items_count
        }

    @classmethod
    def get_use_first_items(cls, session_id: str) -> Dict[str, List[Dict[str, Any]]]:
        """
        Phase 15: Returns items organized by actual expiry urgency.
        - 'urgent': Today & expiring within 3 days
        - 'expired': Already expired items
        - 'upcoming': Safe items sorted by date
        - 'unknown': Items needing expiry verification
        """
        items = cls.get_inventory(session_id, status="active")
        
        urgent = []
        expired = []
        upcoming = []
        unknown = []

        for it in items:
            st = it["status"]
            if st == "unknown":
                unknown.append(it)
            elif st == "expired":
                expired.append(it)
            elif st in ["today", "soon"]:
                urgent.append(it)
            else:
                upcoming.append(it)

        # Sort urgent and upcoming by days_left ascending
        urgent.sort(key=lambda x: x["days_left"] if x["days_left"] is not None else 999)
        upcoming.sort(key=lambda x: x["days_left"] if x["days_left"] is not None else 999)
        expired.sort(key=lambda x: x["days_left"] if x["days_left"] is not None else -999, reverse=True)

        return {
            "urgent": urgent,
            "expired": expired,
            "upcoming": upcoming,
            "unknown": unknown,
            "all_sorted": urgent + expired + upcoming + unknown
        }

    @classmethod
    def get_expiring_items(cls, session_id: str, days_threshold: int = 3) -> List[Dict[str, Any]]:
        """Returns active pantry items expiring on or before days_threshold days from today."""
        items = cls.get_inventory(session_id, status="active")
        expiring = []
        for it in items:
            days_left = it.get("days_left")
            if days_left is not None and days_left <= days_threshold:
                expiring.append(it)
        return sorted(expiring, key=lambda x: x.get("days_left", 999))

    @classmethod
    def get_expiring(cls, session_id: str, days: int = 3) -> List[Dict[str, Any]]:
        """Alias for get_expiring_items."""
        return cls.get_expiring_items(session_id, days_threshold=days)

    @classmethod
    def get_active_expiry_alerts(cls, session_id: str) -> List[Dict[str, Any]]:
        """
        Returns actionable expiry alerts for the session:
        - Critical: expired or expiring today
        - Warning: expiring in 1-3 days
        """
        items = cls.get_inventory(session_id, status="active")
        alerts = []
        for it in items:
            days_left = it.get("days_left")
            if days_left is None:
                continue
            name = it.get("name", "Item")
            exp_date = it.get("expiry_date")
            st = it.get("status")

            if days_left < 0:
                alerts.append({
                    "item_id": it["id"],
                    "item_name": name,
                    "category": it.get("category", "General"),
                    "expiry_date": exp_date,
                    "days_left": days_left,
                    "status": "expired",
                    "type": "danger",
                    "title": "Expired Item Alert",
                    "message": f"🚨 Expiry Alert: {name} expired {abs(days_left)} day(s) ago ({exp_date})!",
                    "action_label": "Cook Now",
                    "action_url": "/food-rescue"
                })
            elif days_left == 0:
                alerts.append({
                    "item_id": it["id"],
                    "item_name": name,
                    "category": it.get("category", "General"),
                    "expiry_date": exp_date,
                    "days_left": 0,
                    "status": "today",
                    "type": "danger",
                    "title": "Expires Today!",
                    "message": f"🚨 Expiry Alert: {name} EXPIRES TODAY ({exp_date})! Cook it now.",
                    "action_label": "Cook Now",
                    "action_url": "/food-rescue"
                })
            elif days_left <= 3:
                alerts.append({
                    "item_id": it["id"],
                    "item_name": name,
                    "category": it.get("category", "General"),
                    "expiry_date": exp_date,
                    "days_left": days_left,
                    "status": "soon",
                    "type": "warning",
                    "title": "Expiring Soon",
                    "message": f"⏳ Reminder: {name} expires in {days_left} day(s) ({exp_date}).",
                    "action_label": "View Use First",
                    "action_url": "/use-first"
                })

        # Sort so today/expired come first
        alerts.sort(key=lambda x: (x["days_left"] if x["days_left"] >= 0 else -100 + x["days_left"]))
        return alerts

    @classmethod
    def seed_demo_pantry_items(cls, session_id: str):
        """Seeds starter pantry items with dynamic relative dates so expiry features work immediately."""
        today = date.today()
        starter_items = [
            {
                "name": "Fresh Dairy Milk",
                "category": "Dairy",
                "quantity": 1.0,
                "unit": "L",
                "expiry_date": today.strftime("%Y-%m-%d"),
                "date_type": "use_by"
            },
            {
                "name": "Whole Wheat Bread",
                "category": "Bakery",
                "quantity": 1.0,
                "unit": "pack",
                "expiry_date": (today + timedelta(days=1)).strftime("%Y-%m-%d"),
                "date_type": "best_before"
            },
            {
                "name": "Country Tomatoes",
                "category": "Vegetables",
                "quantity": 1.0,
                "unit": "kg",
                "expiry_date": (today + timedelta(days=2)).strftime("%Y-%m-%d"),
                "date_type": "expiry"
            },
            {
                "name": "Basmati Rice",
                "category": "Pantry",
                "quantity": 5.0,
                "unit": "kg",
                "expiry_date": (today + timedelta(days=60)).strftime("%Y-%m-%d"),
                "date_type": "best_before"
            },
            {
                "name": "Toor Dal",
                "category": "Pantry",
                "quantity": 1.0,
                "unit": "kg",
                "expiry_date": (today + timedelta(days=90)).strftime("%Y-%m-%d"),
                "date_type": "best_before"
            }
        ]
        for it in starter_items:
            cls.add_item(
                session_id=session_id,
                name=it["name"],
                category=it["category"],
                quantity=it["quantity"],
                unit=it["unit"],
                expiry_date=it["expiry_date"],
                date_type=it.get("date_type", "expiry"),
                expiry_confidence="verified",
                expiry_source="starter"
            )

# Global singleton
inventory_service = InventoryService()

