import json
import requests
from flask import Blueprint, request, Response, session, jsonify, stream_with_context
from config import Config
from database import get_db_connection, ensure_user_session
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

    def generate_stream():
        # Stream out words smoothly
        words = final_text.split(" ")
        for i, w in enumerate(words):
            token = w + (" " if i < len(words) - 1 else "")
            yield f"data: {json.dumps({'token': token, 'done': False})}\n\n"
        yield f"data: {json.dumps({'token': '', 'done': True, 'full_text': final_text, 'intent': agent_res.get('intent')})}\n\n"

    return Response(stream_with_context(generate_stream()), mimetype="text/event-stream")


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

@chat_bp.route("/api/voice/transcribe", methods=["POST"])
def transcribe_voice():
    """
    Receives raw recorded audio blob from client browser MediaRecorder and
    transcribes it via configured OMNIVOICE_API_URL (/v1/audio/transcriptions).
    """
    if "audio" not in request.files:
        return jsonify({"error": "Audio file required", "text": ""}), 400

    audio_file = request.files["audio"]
    audio_bytes = audio_file.read()
    if not audio_bytes:
        return jsonify({"error": "Empty audio payload", "text": ""}), 400

    omni_url = getattr(Config, "OMNIVOICE_API_URL", "").strip().rstrip("/")
    if not omni_url:
        return jsonify({"error": "OMNIVOICE_API_URL not configured", "text": "", "success": False}), 503

    try:
        resp = requests.post(
            f"{omni_url}/v1/audio/transcriptions",
            data={"model": getattr(Config, "OMNIVOICE_ASR_MODEL", "whisper-1")},
            files={"file": (audio_file.filename or "audio.webm", audio_bytes, audio_file.mimetype or "audio/webm")},
            timeout=30.0,
        )
        if resp.ok:
            text = str((resp.json() or {}).get("text") or "").strip()
            return jsonify({"text": text, "success": bool(text), "provider": "omnivoice-whisper"})
        return jsonify({"error": f"OmniVoice STT error {resp.status_code}", "text": "", "success": False}), 502
    except Exception as e:
        return jsonify({"error": str(e), "text": "", "success": False}), 502

