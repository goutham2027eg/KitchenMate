import json
from datetime import datetime
from flask import Blueprint, request, jsonify, session
from database import (
    get_db_connection, ensure_user_session,
    get_cart_items, get_cart_settings, get_product_purchases
)
from services.event_manager import event_manager
from services.inventory_service import inventory_service

settings_bp = Blueprint("settings_bp", __name__)

@settings_bp.route("/api/settings", methods=["GET"])
def get_settings():
    session_id = session.get("session_id")
    if not session_id:
        return jsonify({"error": "Session missing"}), 400

    user_info = ensure_user_session(session_id)
    user_info["allergies"] = json.loads(user_info.get("allergies") or "[]")
    return jsonify(user_info)

@settings_bp.route("/api/settings", methods=["POST"])
def update_settings():
    session_id = session.get("session_id")
    if not session_id:
        return jsonify({"error": "Session missing"}), 400

    data = request.get_json(silent=True) or {}
    allowed_keys = ["theme", "language", "allergies", "diet_mode", "skill_level"]
    
    updates = {}
    for k in allowed_keys:
        if k in data:
            if k == "allergies" and isinstance(data[k], list):
                updates[k] = json.dumps(data[k])
            else:
                updates[k] = str(data[k]).strip()

    if updates:
        conn = get_db_connection()
        cursor = conn.cursor()
        set_clauses = ", ".join([f"{k} = ?" for k in updates.keys()])
        params = list(updates.values()) + [session_id]
        cursor.execute(f"UPDATE users SET {set_clauses} WHERE session_id = ?", params)
        conn.commit()
        conn.close()

    updated_user = ensure_user_session(session_id)
    updated_user["allergies"] = json.loads(updated_user.get("allergies") or "[]")

    # Broadcast settings update to other active tabs
    event_manager.broadcast_to_session(session_id, "settings.updated", updated_user)
    return jsonify(updated_user)

@settings_bp.route("/api/settings/reset", methods=["POST"])
def reset_all_data():
    session_id = session.get("session_id")
    if not session_id:
        return jsonify({"error": "Session missing"}), 400

    conn = get_db_connection()
    try:
        with conn:
            cursor = conn.cursor()

            # Helper for tables that may or may not exist across schema variants
            def delete_if_exists(table_name):
                cursor.execute("SELECT name FROM sqlite_master WHERE type='table' AND name=?", (table_name,))
                if cursor.fetchone():
                    cursor.execute(f"DELETE FROM {table_name} WHERE session_id = ?", (session_id,))

            # 1. Pantry & inventory
            delete_if_exists("inventory")
            # 2. Shopping cart & history
            delete_if_exists("shopping_list")
            delete_if_exists("cart_undo_history")
            delete_if_exists("cart_audit_log")

            cursor.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='cart_settings'")
            if cursor.fetchone():
                cursor.execute("""
                    UPDATE cart_settings
                    SET budget_limit = 0.0,
                        auto_replenish_enabled = 1,
                        threshold_days = 1,
                        updated_at = CURRENT_TIMESTAMP
                    WHERE session_id = ?
                """, (session_id,))

            # 3. Product purchases & price history
            delete_if_exists("product_purchases")
            # 4. Food waste tracking
            delete_if_exists("food_waste")
            # 5. Scheduled reminders
            delete_if_exists("reminders")
            # 6. Scans & user reports
            delete_if_exists("product_scans")
            delete_if_exists("user_scans")
            delete_if_exists("wrong_data_reports")
            # 7. Health profile
            delete_if_exists("user_health_profile")
            # 8. Legacy rows if any
            delete_if_exists("chat_history")
            delete_if_exists("voice_sessions")
            delete_if_exists("voice_transcripts")
            delete_if_exists("jarvis_actions")
            delete_if_exists("jarvis_undo")

            # 9. User settings to defaults
            cursor.execute("""
                UPDATE users SET theme = 'light',
                language = 'en', allergies = '[]', diet_mode = 'all', skill_level = 'beginner'
                WHERE session_id = ?
            """, (session_id,))
    except Exception as e:
        conn.close()
        return jsonify({"error": f"Failed to reset data: {str(e)}"}), 500
    finally:
        try:
            conn.close()
        except Exception:
            pass

    event_manager.broadcast_to_session(session_id, "data.reset", {"reset": True})
    return jsonify({"success": True, "message": "All session data has been reset to defaults"})

@settings_bp.route("/api/settings/export", methods=["GET"])
def export_data():
    session_id = session.get("session_id")
    if not session_id:
        return jsonify({"error": "Session missing"}), 400

    user_info = ensure_user_session(session_id)
    inventory = inventory_service.get_inventory(session_id)
    cart_items = get_cart_items(session_id)
    cart_settings = get_cart_settings(session_id)
    purchases = get_product_purchases(session_id, limit=500)

    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("SELECT barcode, product_name, health_score, verdict, scanned_at FROM product_scans WHERE session_id = ?", (session_id,))
    scans = [dict(r) for r in cursor.fetchall()]

    cursor.execute("SELECT item_name, category, quantity, unit, reason, cost, wasted_at FROM food_waste WHERE session_id = ?", (session_id,))
    waste = [dict(r) for r in cursor.fetchall()]

    cursor.execute("SELECT reminder_type, scheduled_date, is_sent FROM reminders WHERE session_id = ?", (session_id,))
    reminders = [dict(r) for r in cursor.fetchall()]

    cursor.execute("SELECT conditions, diet, allergies FROM user_health_profile WHERE session_id = ?", (session_id,))
    health_row = cursor.fetchone()
    health_profile = dict(health_row) if health_row else {}
    conn.close()

    export_payload = {
        "version": "2.0",
        "exported_at": datetime.now().isoformat(),
        "user_profile": user_info,
        "kitchen_inventory": inventory,
        "shopping_cart": cart_items,
        "cart_settings": cart_settings,
        "product_purchases": purchases,
        "food_waste": waste,
        "reminders": reminders,
        "product_scans": scans,
        "health_profile": health_profile
    }
    return jsonify(export_payload)
