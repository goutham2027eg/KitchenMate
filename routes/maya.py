"""
Maya AI 3.0 — Flask REST API Routes
Provides endpoints for speech processing, state synchronization,
confirmation resolution, and conversation context management.
"""

from flask import Blueprint, request, jsonify, session
from services.maya_service import maya_service
from services.maya_context_service import maya_context_service

maya_bp = Blueprint("maya", __name__, url_prefix="/api/maya")


@maya_bp.route("/status", methods=["GET"])
def get_status():
    """Returns Maya AI engine status and supported language configuration."""
    session_id = session.get("session_id", "guest")
    pending = maya_context_service.get_pending_action(session_id)
    return jsonify({
        "status": "ready",
        "name": "Maya AI 3.0",
        "version": "3.0.0",
        "session_id": session_id,
        "languages": [
            {"code": "en", "name": "English", "locale": "en-US"},
            {"code": "ta", "name": "தமிழ் (Tamil)", "locale": "ta-IN"}
        ],
        "wake_word": "Hey Maya",
        "has_pending_confirmation": bool(pending),
        "pending_prompt": pending.get("prompt") if pending else None
    })


@maya_bp.route("/chat", methods=["POST"])
def chat():
    """Processes user voice transcript or text query."""
    session_id = session.get("session_id")
    if not session_id:
        return jsonify({"error": "Session missing"}), 400

    data = request.get_json(silent=True) or {}
    text = (data.get("text") or "").strip()
    language = data.get("language") or "en"

    if not text:
        return jsonify({"error": "Empty utterance"}), 400

    result = maya_service.process_query(session_id, text, language)
    return jsonify(result)


@maya_bp.route("/confirm", methods=["POST"])
def confirm_action():
    """Manual button confirmation for sensitive actions."""
    session_id = session.get("session_id")
    if not session_id:
        return jsonify({"error": "Session missing"}), 400

    data = request.get_json(silent=True) or {}
    decision = data.get("decision", "yes").lower()  # "yes" or "no"
    language = data.get("language") or "en"

    text = "yes" if decision in ["yes", "confirm", "true"] else "no"
    result = maya_service.process_query(session_id, text, language)
    return jsonify(result)


@maya_bp.route("/clear", methods=["POST"])
def clear_history():
    """Clears conversation context and pending actions for the active session."""
    session_id = session.get("session_id")
    if not session_id:
        return jsonify({"error": "Session missing"}), 400

    maya_context_service.clear_context(session_id)
    return jsonify({"success": True, "message": "Conversation context cleared"})


@maya_bp.route("/history", methods=["GET"])
def get_history():
    """Returns conversation history for the active session."""
    session_id = session.get("session_id")
    if not session_id:
        return jsonify({"history": []})

    history = maya_context_service.get_history(session_id)
    return jsonify({"history": history})
