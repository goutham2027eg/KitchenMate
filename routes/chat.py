import json
from flask import Blueprint, request, Response, session, jsonify, stream_with_context
from database import get_db_connection, ensure_user_session
from services.groq_service import groq_service
from services.inventory_service import inventory_service
from services.event_manager import event_manager

chat_bp = Blueprint("chat_bp", __name__)

@chat_bp.route("/api/chat", methods=["POST"])
def chat():
    """
    Handles streaming conversation with the AI cooking companion.
    Uses master JARVIS Agent Engine for intent routing, grounding, and real-time synthesis.
    """
    session_id = session.get("session_id")
    if not session_id:
        return jsonify({"error": "Session missing"}), 400

    data = request.get_json(silent=True) or {}
    user_message = data.get("message", "").strip()
    if not user_message:
        return jsonify({"error": "Message cannot be empty"}), 400

    from services.jarvis_agent_service import jarvis_agent_service

    # Process message through agent engine
    agent_res = jarvis_agent_service.process_message(
        user_message=user_message,
        session_id=session_id,
        current_page="/assistant"
    )
    final_text = agent_res.get("response") or "I'm right here with you in the kitchen!"

    # Save to chat_history
    conn = get_db_connection()
    conn.execute("""
        INSERT INTO chat_history (session_id, role, content)
        VALUES (?, 'user', ?)
    """, (session_id, user_message))
    conn.execute("""
        INSERT INTO chat_history (session_id, role, content)
        VALUES (?, 'assistant', ?)
    """, (session_id, final_text))
    conn.commit()
    conn.close()

    # Broadcast message completion event to other tabs
    event_manager.broadcast_to_session(session_id, "chat.message", {
        "role": "assistant",
        "content": final_text,
        "intent": agent_res.get("intent")
    })

    # If client requests streaming explicitly, return SSE stream; otherwise return JSON
    if request.headers.get("Accept") == "text/event-stream" or (data and data.get("stream")):
        def generate_stream():
            # Stream out words smoothly
            words = final_text.split(" ")
            for i, w in enumerate(words):
                token = w + (" " if i < len(words) - 1 else "")
                yield f"data: {json.dumps({'token': token, 'done': False})}\n\n"
            yield f"data: {json.dumps({'token': '', 'done': True, 'full_text': final_text, 'intent': agent_res.get('intent')})}\n\n"

        return Response(stream_with_context(generate_stream()), mimetype="text/event-stream")

    return jsonify({
        "status": "success",
        "response": final_text,
        "tools_called": agent_res.get("tools_called", []),
        "agent": agent_res
    })


@chat_bp.route("/api/chat/history", methods=["GET"])
def get_chat_history():
    """Returns saved conversation turns for the current user session."""
    session_id = session.get("session_id")
    if not session_id:
        return jsonify([])

    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("""
        SELECT id, role, content, created_at 
        FROM chat_history 
        WHERE session_id = ? 
        ORDER BY id ASC LIMIT 50
    """, (session_id,))
    rows = [dict(r) for r in cursor.fetchall()]
    conn.close()
    return jsonify(rows)

from database import (
    get_db_connection, 
    ensure_user_session,
    get_jarvis_preferences,
    update_jarvis_preferences
)
from services.jarvis_action_service import jarvis_action_service

@chat_bp.route("/api/jarvis/preferences", methods=["GET", "POST"])
def jarvis_preferences_route():
    """Gets or updates JARVIS control mode, allowed tool groups, and confirmation preferences."""
    session_id = session.get("session_id") or "km_default_session"
    if request.method == "POST":
        data = request.get_json(silent=True) or {}
        jarvis_mode = data.get("jarvis_mode", "full_control")
        allowed_groups = data.get("allowed_tool_groups")
        confirm_level = data.get("destructive_confirm_level", "always_ask")
        update_jarvis_preferences(session_id, jarvis_mode, allowed_groups, confirm_level)
        return jsonify({"status": "updated", "preferences": get_jarvis_preferences(session_id)})
    
    return jsonify({"status": "ok", "preferences": get_jarvis_preferences(session_id)})

@chat_bp.route("/api/jarvis/page-context", methods=["POST"])
def update_page_context():
    """Updates the active UI page in the session."""
    data = request.get_json(silent=True) or {}
    page = data.get("page", "/assistant")
    session["current_page"] = page
    return jsonify({"status": "ok", "current_page": page})

@chat_bp.route("/api/jarvis/action", methods=["POST"])
def execute_jarvis_action_direct():
    """Executes a declared JARVIS tool directly."""
    session_id = session.get("session_id") or "km_default_session"
    data = request.get_json(silent=True) or {}

    tool_name = data.get("tool_name") or data.get("name")
    args = data.get("args") or {}

    req_id = data.get("idempotency_key") or data.get("request_id")
    if req_id and "idempotency_key" not in args and "request_id" not in args:
        args["idempotency_key"] = req_id

    if not tool_name:
        return jsonify({"error": "tool_name is required"}), 400

    result = jarvis_action_service.execute_tool(tool_name, args, session_id)
    return jsonify(result)

@chat_bp.route("/api/jarvis/undo", methods=["POST"])
def execute_jarvis_undo():
    """Reverts the last undoable action."""
    session_id = session.get("session_id") or "km_default_session"
    result = jarvis_action_service.execute_tool("undo_last_action", {}, session_id)
    return jsonify(result)

# ----------------------------------------------------
# Kitchen Appliance Complaints & Maintenance REST APIs
# ----------------------------------------------------

@chat_bp.route("/api/complaints", methods=["GET"])
def list_complaints_api():
    session_id = session.get("session_id") or request.args.get("session_id", "km_default_session")
    status = request.args.get("status")
    from database import get_complaints
    complaints = get_complaints(session_id, status=status)
    return jsonify({"success": True, "complaints": complaints, "count": len(complaints)})

@chat_bp.route("/api/complaints", methods=["POST"])
def create_complaint_api():
    session_id = session.get("session_id") or "km_default_session"
    data = request.get_json(silent=True) or {}
    text = data.get("complaint_text") or data.get("text")
    if not text:
        return jsonify({"success": False, "error": "Complaint text required"}), 400
    appliance = data.get("appliance")
    urgency = data.get("urgency", "normal")
    from database import add_complaint
    rec = add_complaint(session_id, text, appliance=appliance, urgency=urgency)
    return jsonify({"success": True, "complaint": rec})

@chat_bp.route("/api/complaints/<int:complaint_id>/resolve", methods=["POST"])
def resolve_complaint_api(complaint_id):
    session_id = session.get("session_id") or "km_default_session"
    from database import resolve_complaint
    ok = resolve_complaint(session_id, complaint_id)
    return jsonify({"success": ok, "complaint_id": complaint_id})

# ----------------------------------------------------
# System Diagnostics & Local AI Model Management
# ----------------------------------------------------

@chat_bp.route("/api/system/health", methods=["GET"])
def system_health_api():
    """
    Returns verified hardware, memory, and local Ollama model diagnostics.
    """
    from services.local_llm_service import local_llm_service
    status = local_llm_service.get_status()
    session_id = session.get("session_id") or "km_default_session"
    prefs = get_jarvis_preferences(session_id)
    hw = status.get("hardware", {})
    installed = status.get("installed_models", [])
    installed_names = [m["name"] if isinstance(m, dict) else str(m) for m in installed]

    return jsonify({
        "status": "ok",
        "ai_engine": status,
        "ollama": {
            "online": status.get("available", False),
            "active_model": status.get("active_model"),
            "installed_models": installed_names,
            "free_ram_mb": status.get("free_ram_mb", 0)
        },
        "hardware": hw,
        "preferences": prefs
    })

@chat_bp.route("/api/ai/select-model", methods=["POST"])
def select_ai_model_api():
    """
    Selects or changes the active local AI model at runtime.
    """
    data = request.get_json(silent=True) or {}
    model_name = data.get("model") or data.get("model_name")
    if not model_name:
        return jsonify({"status": "error", "success": False, "error": "Model name is required"}), 400

    from services.local_llm_service import local_llm_service
    success = local_llm_service.set_active_model(model_name)
    return jsonify({
        "status": "ok" if success else "error",
        "success": success,
        "active_model": local_llm_service.get_active_model(),
        "model_status": local_llm_service.get_status()
    })

@chat_bp.route("/api/jarvis/action-confirm", methods=["POST"])
@chat_bp.route("/api/voice/action-confirm", methods=["POST"])
def handle_action_confirm():
    """
    Processes interactive confirmation actions from the Live Actions panel or assistant.
    """
    session_id = session.get("session_id") or "km_default_session"
    data = request.get_json(silent=True) or {}
    action_type = data.get("action")
    choice = data.get("choice", "yes")

    if choice == "yes":
        if action_type in ["curd_alternative", "find_alternative", "substitute_ingredient"]:
            res = jarvis_action_service.execute_tool(
                "filter_recipes_diet_allergies",
                {"diet_mode": "vegan", "allergens": ["curd", "yogurt"]},
                session_id
            )
            return jsonify({
                "status": "ok",
                "success": True,
                "message": "Found alternatives without curd: Vegetable Kurma (coconut milk base) & Mixed Veg Poriyal.",
                "action_result": res,
                "ui_event": {"action": "navigate_to", "url": "/recipes", "toast": "Alternative recipes loaded"}
            })
        elif action_type == "confirm_delete":
            item_name = data.get("name")
            res = jarvis_action_service.execute_tool(
                "remove_inventory_item",
                {"name": item_name, "confirm": True},
                session_id
            )
            return jsonify({
                "status": "ok",
                "success": True,
                "message": f"Deleted {item_name} from your pantry.",
                "action_result": res
            })
        else:
            return jsonify({
                "status": "ok",
                "success": True,
                "message": "Action confirmed.",
                "choice": choice
            })
    else:
        return jsonify({
            "status": "ok",
            "success": True,
            "message": "Kept current options. No changes made.",
            "choice": choice
        })


