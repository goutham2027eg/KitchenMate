"""
Standalone Python Flask + Flask-Sock microservice for the preserved
OLD_PROJECT Maya Voice Assistant (JARVIS engine, 3-tier TTS, Groq Whisper,
Gemini Live WebSocket, local Ollama LLM, and SQLite voice/complaint state).
"""

import hmac
import os
import sys
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
if str(BASE_DIR) not in sys.path:
    sys.path.insert(0, str(BASE_DIR))

from flask import Flask, jsonify, request, session
from flask_sock import Sock

from config import Config
from database import ensure_user_session, init_db
from routes.chat import chat_bp
from routes.voice import register_voice_websocket, voice_bp


def create_voice_app() -> Flask:
    app = Flask(__name__)
    app.config.from_object(Config)

    sock = Sock(app)
    init_db()

    app.register_blueprint(chat_bp)
    app.register_blueprint(voice_bp)
    register_voice_websocket(sock)

    @app.before_request
    def attach_verified_km_session():
        # Trust X-KM-Session-Id from Node.js reverse proxy when internal secret matches (or when unset in local dev)
        expected_secret = Config.KM_INTERNAL_SECRET
        provided_secret = request.headers.get("X-KM-Internal-Secret", "")
        header_sid = request.headers.get("X-KM-Session-Id", "").strip()

        if header_sid:
            if expected_secret:
                if hmac.compare_digest(str(provided_secret), str(expected_secret)):
                    session["session_id"] = header_sid
                else:
                    return jsonify({"error": "Unauthorized internal bridge request"}), 403
            else:
                session["session_id"] = header_sid
        elif "session_id" not in session:
            session["session_id"] = "km_default_session"

        ensure_user_session(session["session_id"])
        return None

    @app.route("/health", methods=["GET"])
    def voice_service_health():
        return jsonify({
            "status": "ok",
            "service": "maya-voice-backend",
            "engine": "Kitchen Mate Maya Unified Voice Assistant",
        })

    return app


app = create_voice_app()


if __name__ == "__main__":
    host = os.environ.get("VOICE_BACKEND_HOST", "127.0.0.1")
    port = int(os.environ.get("VOICE_BACKEND_PORT", "5055"))
    print(f"[MayaVoiceBackend] Starting on http://{host}:{port} (bridge={Config.KM_BRIDGE_URL or 'standalone'})")
    app.run(host=host, port=port, debug=False, use_reloader=False, threaded=True)
