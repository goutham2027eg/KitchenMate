import json
import time
import asyncio
import threading
from datetime import datetime
from typing import Dict, Any, List
from flask import Blueprint, request, jsonify, session, Response
from config import Config
from database import (
    get_db_connection, 
    ensure_user_session, 
    save_voice_session, 
    save_voice_transcript, 
    get_voice_transcripts, 
    get_voice_sessions,
    get_jarvis_preferences,
    update_jarvis_preferences,
    get_user_voice_settings,
    update_user_voice_settings,
    get_voice_presets
)
from services.jarvis_action_service import jarvis_action_service
from services.jarvis_tools import JARVIS_TOOLS_REGISTRY, get_jarvis_declarations
from services.inventory_service import inventory_service
from services.recipe_service import recipe_service
from services.product_lookup_service import product_lookup_service
from services.ingredient_service import ingredient_service
from services.voice_prompt_service import build_system_prompt, get_function_declarations
from services.tts_service import tts_service
from routes.products import get_or_create_health_profile

voice_bp = Blueprint("voice_bp", __name__)

def execute_voice_tool(session_id: str, func_name: str, args: Dict[str, Any]) -> Dict[str, Any]:
    """
    Dispatches tool calls requested by the Gemini Live voice assistant to the JARVIS Action Service.
    """
    return jarvis_action_service.execute_tool(func_name, args, session_id)

# ----------------------------------------------------
# JARVIS Preferences & Context Endpoints
# ----------------------------------------------------

@voice_bp.route("/api/jarvis/preferences", methods=["GET", "POST"])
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

@voice_bp.route("/api/jarvis/page-context", methods=["POST"])
def update_page_context():
    """Updates the active UI page in the session so JARVIS knows where the user is."""
    data = request.get_json(silent=True) or {}
    page = data.get("page", "/assistant")
    session["current_page"] = page
    return jsonify({"status": "ok", "current_page": page})

@voice_bp.route("/api/jarvis/action", methods=["POST"])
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

@voice_bp.route("/api/jarvis/undo", methods=["POST"])
def execute_jarvis_undo():
    """Reverts the last undoable action."""
    session_id = session.get("session_id") or "km_default_session"
    result = jarvis_action_service.execute_tool("undo_last_action", {}, session_id)
    return jsonify(result)

# ----------------------------------------------------
# Voice Personality & TTS API Endpoints
# ----------------------------------------------------

@voice_bp.route("/api/voice/presets", methods=["GET"])
def get_voice_presets_route():
    """Returns all available voice personality presets."""
    presets = tts_service.list_voices()
    return jsonify({
        "status": "ok",
        "presets": presets
    })

@voice_bp.route("/api/voice/settings", methods=["GET", "POST"])
def voice_settings_route():
    """Gets or updates the user's voice personality settings."""
    session_id = session.get("session_id") or "km_default_session"
    if request.method == "POST":
        data = request.get_json(silent=True) or {}
        preset = data.get("voice_preset", "maya_young")
        speed = float(data.get("voice_speed", 1.0))
        pitch = data.get("voice_pitch", "mid")
        provider = data.get("voice_provider", "cartesia")
        update_user_voice_settings(session_id, preset, speed, pitch, provider)
        return jsonify({
            "status": "updated",
            "settings": get_user_voice_settings(session_id)
        })

    return jsonify({
        "status": "ok",
        "settings": get_user_voice_settings(session_id)
    })

@voice_bp.route("/api/voice/preview", methods=["POST"])
def voice_preview():
    """
    Synthesizes and returns audio bytes for settings preview or voice testing.
    Uses Gemini TTS -> Cartesia -> Google Cloud fallback with SQLite caching.
    """
    data = request.get_json(silent=True) or {}
    text = data.get("text") or "Vanakkam! I am your kitchen assistant, ready to help you cook delicious food!"
    preset = data.get("preset") or data.get("voice_preset") or "maya_young"
    speed = float(data.get("speed") or data.get("voice_speed") or 1.0)
    pitch = data.get("pitch") or data.get("voice_pitch") or "mid"
    session_id = session.get("session_id") or "km_default_session"

    audio_bytes, mime_type, provider = tts_service.synthesize_bytes(
        text=text,
        preset_key=preset,
        speed=speed,
        pitch=pitch,
        session_id=session_id
    )

    if not audio_bytes or provider == "fallback_browser":
        return jsonify({
            "fallback_to_browser": True,
            "text": text,
            "reason": "provider_unavailable"
        }), 200

    return Response(
        audio_bytes,
        mimetype=mime_type or "audio/wav",
        headers={
            "X-TTS-Provider": provider,
            "Cache-Control": "public, max-age=3600",
            "Content-Length": str(len(audio_bytes))
        }
    )

@voice_bp.route("/api/voice/synthesize", methods=["POST"])
def voice_synthesize():
    """
    Synthesizes speech audio using Gemini TTS (with SQLite caching & 3-tier fallback).
    Returns audio/wav bytes, or JSON instructing frontend to use browser speech fallback on quota/error.
    """
    data = request.get_json(silent=True) or {}
    text = str(data.get("text") or "").strip()
    if not text:
        return jsonify({"error": "Text is required"}), 400

    session_id = session.get("session_id") or data.get("session_id", "km_default_session")
    user_settings = get_user_voice_settings(session_id)
    preset = data.get("preset") or user_settings.get("voice_preset", "maya_young")
    speed = float(data.get("speed") or user_settings.get("voice_speed", 1.0))
    pitch = data.get("pitch") or user_settings.get("voice_pitch", "mid")

    try:
        audio_bytes, mime_type, provider = tts_service.synthesize_bytes(
            text=text,
            preset_key=preset,
            speed=speed,
            pitch=pitch,
            session_id=session_id
        )

        if not audio_bytes or provider == "fallback_browser":
            return jsonify({
                "fallback_to_browser": True,
                "text": text,
                "reason": "provider_unavailable"
            }), 200

        return Response(
            audio_bytes,
            mimetype=mime_type or "audio/wav",
            headers={
                "X-TTS-Provider": provider,
                "Cache-Control": "public, max-age=3600",
                "Content-Length": str(len(audio_bytes))
            }
        )
    except Exception as e:
        print(f"[VoiceAPI] Synthesis exception, advising browser fallback: {e}")
        return jsonify({
            "fallback_to_browser": True,
            "text": text,
            "reason": str(e)
        }), 200

@voice_bp.route("/api/voice/session", methods=["POST"])
def create_voice_session():
    """
    Initializes a real-time voice session configuration for Maya.
    Returns session metadata, tool definitions, and websocket route without leaking API keys.
    """
    session_id = session.get("session_id") or "km_default_session"
    user_info = ensure_user_session(session_id)
    system_prompt = build_system_prompt(session_id)
    tools = get_function_declarations()

    return jsonify({
        "status": "success",
        "session_id": session_id,
        "token": "maya_local_session",
        "ws_url": "/ws/voice",
        "model": Config.GEMINI_MODEL,
        "companion_name": user_info.get("buddy_name", "Maya"),
        "companion_gender": user_info.get("buddy_gender", "girl"),
        "system_prompt": system_prompt,
        "tools": tools,
        "sample_rate_input": 16000,
        "sample_rate_output": 24000
    })

@voice_bp.route("/api/voice/context", methods=["GET"])
def get_voice_context():
    """
    Returns the complete live kitchen snapshot for assistant context grounding.
    """
    session_id = session.get("session_id") or request.args.get("session_id", "km_default_session")
    user_info = ensure_user_session(session_id)
    health_profile = get_or_create_health_profile(session_id)
    
    pantry_items = inventory_service.get_inventory(session_id)
    expiring_soon = inventory_service.get_expiring_items(session_id, days_threshold=3)

    return jsonify({
        "session_id": session_id,
        "companion_name": user_info.get("buddy_name", "Maya"),
        "companion_gender": user_info.get("buddy_gender", "girl"),
        "user_profile": {
            "name": user_info.get("buddy_name"),
            "language": user_info.get("language", "en"),
            "theme": user_info.get("theme", "light")
        },
        "diet": health_profile.get("diet", "non-veg"),
        "allergies": health_profile.get("allergies", []),
        "conditions": health_profile.get("conditions", []),
        "pantry_items": pantry_items,
        "expiring_soon": expiring_soon,
        "total_pantry_count": len(pantry_items)
    })

@voice_bp.route("/api/voice/health", methods=["GET"])
def voice_health():
    """
    Health check endpoint for voice subsystem diagnostics.
    """
    return jsonify({
        "status": "ok",
        "mode": "hybrid-offline-first",
        "engine": "Kitchen Mate Maya Unified Voice Assistant",
        "low_memory_mode": getattr(Config, "LOW_MEMORY_MODE", True),
        "local_llm_enabled": getattr(Config, "LOCAL_LLM_ENABLED", False),
        "gemini_api_key_configured": bool(Config.GEMINI_API_KEY),
        "supported_tools": [
            "get_inventory_items",
            "get_expiring_items",
            "search_recipes_by_ingredients",
            "lookup_product_ingredients",
            "add_allergy",
            "get_nutrition"
        ]
    })

@voice_bp.route("/api/voice/interact", methods=["POST"])
def voice_interact():
    """
    Handles real-time spoken voice and text assistant turn processing.
    Routes raw user message through the Master JARVIS Agent Intelligence Pipeline:
    Intent Router -> Context Manager -> Smart Tool / AI Synthesis -> Real Database Grounding.
    """
    session_id = session.get("session_id") or "km_default_session"
    data = request.get_json(silent=True) or {}

    spoken_text = str(data.get("message") or data.get("transcript") or data.get("query") or "").strip()
    if not spoken_text:
        return jsonify({"error": "Empty spoken audio input"}), 400

    current_page = data.get("current_page") or "/assistant"

    from services.jarvis_agent_service import jarvis_agent_service
    result = jarvis_agent_service.process_message(
        user_message=spoken_text,
        session_id=session_id,
        current_page=current_page
    )

    return jsonify(result)


@voice_bp.route("/api/voice/tool-call", methods=["POST"])
def direct_tool_call():
    """
    Direct endpoint for executing tool calls from browser or backend bridge.
    """
    session_id = session.get("session_id") or "km_default_session"
    data = request.get_json(silent=True) or {}

    func_name = data.get("name")
    args = data.get("args") or {}

    if not func_name:
        return jsonify({"error": "Function name is required"}), 400

    result = execute_voice_tool(session_id, func_name, args)
    return jsonify({
        "name": func_name,
        "response": result
    })

@voice_bp.route("/api/voice/session/save", methods=["POST"])
def persist_session():
    """
    Saves completed voice session and individual conversation turns to SQLite.
    """
    session_id = session.get("session_id")
    data = request.get_json(silent=True) or {}
    if not session_id:
        session_id = data.get("session_id", "km_default_session")

    companion = data.get("companion", "Maya")
    started_at = data.get("started_at")
    ended_at = data.get("ended_at")
    total_turns = int(data.get("total_turns", 0))
    duration_seconds = float(data.get("duration_seconds", 0.0))
    transcripts = data.get("transcripts") or []

    session_row_id = save_voice_session(
        session_id=session_id,
        companion=companion,
        started_at=started_at,
        ended_at=ended_at,
        total_turns=total_turns,
        duration_seconds=duration_seconds
    )

    for item in transcripts:
        role = item.get("role", "user")
        text = item.get("text", "")
        if text:
            save_voice_transcript(session_id, role, text)

    return jsonify({
        "status": "saved",
        "session_row_id": session_row_id,
        "saved_transcripts_count": len(transcripts)
    })

@voice_bp.route("/api/voice/transcripts", methods=["GET"])
def get_transcripts_history():
    """
    Retrieves stored voice transcripts for the active session.
    """
    session_id = session.get("session_id") or request.args.get("session_id", "km_default_session")
    transcripts = get_voice_transcripts(session_id)
    return jsonify({
        "session_id": session_id,
        "transcripts": transcripts,
        "count": len(transcripts)
    })

# ----------------------------------------------------
# Kitchen Appliance Complaints & Maintenance REST APIs
# ----------------------------------------------------

@voice_bp.route("/api/complaints", methods=["GET"])
def list_complaints_api():
    session_id = session.get("session_id") or request.args.get("session_id", "km_default_session")
    status = request.args.get("status")
    from database import get_complaints
    complaints = get_complaints(session_id, status=status)
    return jsonify({"success": True, "complaints": complaints, "count": len(complaints)})

@voice_bp.route("/api/complaints", methods=["POST"])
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

@voice_bp.route("/api/complaints/<int:complaint_id>/resolve", methods=["POST"])
def resolve_complaint_api(complaint_id):
    session_id = session.get("session_id") or "km_default_session"
    from database import resolve_complaint
    ok = resolve_complaint(session_id, complaint_id)
    return jsonify({"success": ok, "complaint_id": complaint_id})

# ----------------------------------------------------
# System Diagnostics & Local AI Model Management
# ----------------------------------------------------

@voice_bp.route("/api/system/health", methods=["GET"])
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

@voice_bp.route("/api/ai/select-model", methods=["POST"])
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

@voice_bp.route("/api/voice/action-confirm", methods=["POST"])
def handle_action_confirm():
    """
    Processes interactive confirmation actions from the Live Actions panel.
    """
    session_id = session.get("session_id") or "km_default_session"
    data = request.get_json(silent=True) or {}
    action_type = data.get("action")
    choice = data.get("choice", "yes")

    from services.jarvis_agent_service import jarvis_agent_service, _session_states
    s_state = _session_states.get(session_id, {})

    if choice == "yes":
        if action_type in ["curd_alternative", "find_alternative", "substitute_ingredient"]:
            # Search alternative recipes excluding curd / dairy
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


# ----------------------------------------------------
# WebSocket Bridge Handler (/ws/voice)
# ----------------------------------------------------

def register_voice_websocket(sock):
    """
    Registers the /ws/voice WebSocket route on the Flask-Sock instance.
    Bridges duplex audio & JSON messages between client browser and Gemini Live.
    """
    @sock.route("/ws/voice")
    def voice_ws_route(ws):
        session_id = request.args.get("session_id") or "km_default_session"
        user_info = ensure_user_session(session_id)
        companion_name = user_info.get("buddy_name", "Maya")
        session_start_time = time.time()
        turns_count = 0

        # Send welcome / connection ready signal to browser
        try:
            ws.send(json.dumps({
                "type": "connection_ready",
                "session_id": session_id,
                "companion_name": companion_name,
                "message": f"Connected to {companion_name}'s live voice channel."
            }))
        except Exception:
            return

        # Upstream WebSocket connection to Gemini Live if key configured
        gemini_api_key = Config.GEMINI_API_KEY
        upstream_ws = None
        upstream_loop = None
        upstream_task = None
        running = True

        async def run_upstream_gemini():
            nonlocal upstream_ws, running, turns_count
            if not gemini_api_key:
                return

            import websockets
            api_url = f"wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1alpha.GenerativeService.BidiGenerateContent?key={gemini_api_key}"
            
            try:
                async with websockets.connect(api_url) as gws:
                    upstream_ws = gws
                    
                    # Send initial setup packet to Gemini Live
                    system_prompt = build_system_prompt(session_id)
                    tool_decls = get_function_declarations()
                    
                    user_voice = get_user_voice_settings(session_id)
                    voice_preset = user_voice.get("voice_preset", "maya_young")
                    voice_speed = float(user_voice.get("voice_speed", 1.0))
                    voice_pitch = user_voice.get("voice_pitch", "mid")

                    setup_msg = {
                        "setup": {
                            "model": "models/gemini-2.0-flash-exp",
                            "generationConfig": {
                                "responseModalities": ["TEXT"],
                                "speechConfig": {
                                    "voiceConfig": {
                                        "prebuiltVoiceConfig": {
                                            "voiceName": "Aoede" if user_info.get("buddy_gender") == "girl" else "Puck"
                                        }
                                    }
                                }
                            },
                            "systemInstruction": {
                                "parts": [{"text": system_prompt}]
                            },
                            "tools": [{"functionDeclarations": tool_decls}]
                        }
                    }
                    await gws.send(json.dumps(setup_msg))

                    # Read loop from Gemini Live
                    while running:
                        try:
                            msg_str = await gws.recv()
                            msg_json = json.loads(msg_str)

                            # Check for tool call from Gemini
                            tool_call = msg_json.get("toolCall")
                            if tool_call:
                                function_calls = tool_call.get("functionCalls") or []
                                function_responses = []
                                for fc in function_calls:
                                    f_name = fc.get("name")
                                    f_args = fc.get("args") or {}
                                    f_id = fc.get("id")
                                    
                                    # Execute local tool
                                    tool_result = execute_voice_tool(session_id, f_name, f_args)
                                    function_responses.append({
                                        "name": f_name,
                                        "response": {"output": tool_result},
                                        "id": f_id
                                    })
                                
                                # Send response back to Gemini
                                tool_response_msg = {
                                    "toolResponse": {
                                        "functionResponses": function_responses
                                    }
                                }
                                await gws.send(json.dumps(tool_response_msg))
                                
                                # Notify browser about tool execution
                                ws.send(json.dumps({
                                    "type": "tool_executed",
                                    "calls": function_calls,
                                    "responses": function_responses
                                }))
                                continue

                            # Forward Gemini server content (audio + text) to browser
                            server_content = msg_json.get("serverContent")
                            if server_content:
                                model_turn = server_content.get("modelTurn")
                                if model_turn:
                                    parts = model_turn.get("parts") or []
                                    for part in parts:
                                        # Audio chunk (PCM 24kHz)
                                        if "inlineData" in part:
                                            ws.send(json.dumps({
                                                "type": "audio",
                                                "data": part["inlineData"]["data"],
                                                "mime_type": part["inlineData"].get("mimeType", "audio/pcm;rate=24000")
                                            }))
                                        # Text transcription token
                                        if "text" in part and part["text"]:
                                            spoken_text = part["text"]
                                            ws.send(json.dumps({
                                                "type": "transcript",
                                                "role": "assistant",
                                                "text": spoken_text
                                            }))

                                            # Stream synthesized audio chunks to frontend
                                            import base64
                                            try:
                                                for audio_chunk in tts_service.synthesize_stream(
                                                    text=spoken_text,
                                                    preset_key=voice_preset,
                                                    speed=voice_speed,
                                                    pitch=voice_pitch,
                                                    session_id=session_id
                                                ):
                                                    if not running:
                                                        break
                                                    ws.send(json.dumps({
                                                        "type": "audio",
                                                        "data": base64.b64encode(audio_chunk).decode("utf-8"),
                                                        "mime_type": "audio/mp3"
                                                    }))
                                            except Exception as synth_err:
                                                print(f"[VoiceWS] TTS Stream error: {synth_err}")

                                if server_content.get("turnComplete"):
                                    turns_count += 1
                                    ws.send(json.dumps({"type": "turn_complete"}))

                                if server_content.get("interrupted"):
                                    tts_service.cancel_stream(session_id)
                                    ws.send(json.dumps({"type": "interrupted"}))

                        except Exception as loop_err:
                            break
            except Exception as conn_err:
                print(f"[VoiceWS] Upstream Gemini Live connection note: {conn_err}")

        # Start upstream async loop in background thread if websockets is available
        def start_upstream_thread():
            nonlocal upstream_loop
            upstream_loop = asyncio.new_event_loop()
            asyncio.set_event_loop(upstream_loop)
            upstream_loop.run_until_complete(run_upstream_gemini())

        upstream_thread = threading.Thread(target=start_upstream_thread, daemon=True)
        upstream_thread.start()

        # Browser client receive loop
        try:
            while True:
                raw_data = ws.receive()
                if raw_data is None:
                    break

                try:
                    payload = json.loads(raw_data) if isinstance(raw_data, str) else {}
                except Exception:
                    payload = {}

                msg_type = payload.get("type", "realtime_input")

                # 1. Handle Real-Time Audio Chunk from Browser Mic
                if msg_type == "audio_chunk" or "realtime_input" in payload:
                    audio_b64 = payload.get("data") or payload.get("realtime_input", {}).get("media_chunks", [{}])[0].get("data")
                    if audio_b64 and upstream_ws and upstream_loop:
                        gemini_audio_msg = {
                            "realtimeInput": {
                                "mediaChunks": [{
                                    "mimeType": "audio/pcm;rate=16000",
                                    "data": audio_b64
                                }]
                            }
                        }
                        asyncio.run_coroutine_threadsafe(
                            upstream_ws.send(json.dumps(gemini_audio_msg)),
                            upstream_loop
                        )

                # 2. User Barge-in / Interruption Event
                elif msg_type == "activity_start" or msg_type == "barge_in":
                    tts_service.cancel_stream(session_id)
                    if upstream_ws and upstream_loop:
                        asyncio.run_coroutine_threadsafe(
                            upstream_ws.send(json.dumps({"clientContent": {"turnComplete": False}})),
                            upstream_loop
                        )

                # 3. Direct Tool Execution Request from Browser
                elif msg_type == "tool_call":
                    func_name = payload.get("name")
                    args = payload.get("args") or {}
                    result = execute_voice_tool(session_id, func_name, args)
                    ws.send(json.dumps({
                        "type": "tool_result",
                        "name": func_name,
                        "result": result
                    }))

                # 4. Save Transcript Turn
                elif msg_type == "save_turn":
                    role = payload.get("role", "user")
                    text = payload.get("text", "")
                    if text:
                        save_voice_transcript(session_id, role, text)

                # 5. End Session Signal
                elif msg_type == "end_session":
                    break

        except Exception as ws_err:
            print(f"[VoiceWS] Client disconnect/exception: {ws_err}")
        finally:
            running = False
            duration = max(1.0, time.time() - session_start_time)
            save_voice_session(
                session_id=session_id,
                companion=companion_name,
                total_turns=turns_count,
                duration_seconds=round(duration, 1)
            )
            if upstream_ws and upstream_loop:
                try:
                    asyncio.run_coroutine_threadsafe(upstream_ws.close(), upstream_loop)
                except Exception:
                    pass
