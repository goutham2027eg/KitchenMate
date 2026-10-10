import json
from flask import Blueprint, request, jsonify, session
from database import get_db_connection, ensure_user_session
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
    allowed_keys = ["buddy_gender", "buddy_name", "theme", "language", "voice_preference", "allergies", "diet_mode", "skill_level"]
    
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

@settings_bp.route("/api/settings/clear-chat", methods=["POST"])
def clear_chat():
    session_id = session.get("session_id")
    if not session_id:
        return jsonify({"error": "Session missing"}), 400

    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("DELETE FROM chat_history WHERE session_id = ?", (session_id,))
    conn.commit()
    conn.close()

    event_manager.broadcast_to_session(session_id, "chat.cleared", {"cleared": True})
    return jsonify({"success": True, "message": "Chat history cleared"})

@settings_bp.route("/api/settings/reset", methods=["POST"])
def reset_all_data():
    session_id = session.get("session_id")
    if not session_id:
        return jsonify({"error": "Session missing"}), 400

    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("DELETE FROM inventory WHERE session_id = ?", (session_id,))
    cursor.execute("DELETE FROM chat_history WHERE session_id = ?", (session_id,))
    cursor.execute("DELETE FROM product_scans WHERE session_id = ?", (session_id,))
    cursor.execute("""
        UPDATE users SET buddy_gender = 'girl', buddy_name = 'Maya', theme = 'light',
        language = 'en', allergies = '[]', diet_mode = 'all', skill_level = 'beginner'
        WHERE session_id = ?
    """, (session_id,))
    conn.commit()
    conn.close()

    event_manager.broadcast_to_session(session_id, "data.reset", {"reset": True})
    return jsonify({"success": True, "message": "All session data has been reset to defaults"})

@settings_bp.route("/api/settings/export", methods=["GET"])
def export_data():
    session_id = session.get("session_id")
    if not session_id:
        return jsonify({"error": "Session missing"}), 400

    user_info = ensure_user_session(session_id)
    inventory = inventory_service.get_inventory(session_id)
    
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("SELECT role, content, created_at FROM chat_history WHERE session_id = ?", (session_id,))
    chat = [dict(r) for r in cursor.fetchall()]
    cursor.execute("SELECT barcode, product_name, health_score, verdict, scanned_at FROM product_scans WHERE session_id = ?", (session_id,))
    scans = [dict(r) for r in cursor.fetchall()]
    conn.close()

    export_payload = {
        "user_profile": user_info,
        "kitchen_inventory": inventory,
        "product_scans": scans,
        "chat_history": chat
    }
    return jsonify(export_payload)
