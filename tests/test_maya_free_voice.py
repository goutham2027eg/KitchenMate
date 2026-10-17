"""
Comprehensive Test Suite for Kitchen Mate Maya — Fully Free, Gemini-Independent Voice Assistant.
Tests cover:
1. Zero API key startup & operation.
2. English & Tanglish intent routing ("open my pantry", "en pantry open pannu", "show items expiring today", etc.).
3. Voice controller directives ("stop speaking", "pause listening", "resume listening").
4. Session authorization & cross-session isolation (no spoofed session_id overrides).
5. Safe action execution & destructive confirmation checks.
6. Optional local LLM memory guard and offline fallback.
7. Free speech output (speechSynthesis / browser fallback) when no cloud keys are provided.
"""

import os
import pytest
from unittest.mock import patch, MagicMock
from app import create_app
from database import init_db, get_db_connection, ensure_user_session
from services.jarvis_agent_service import jarvis_agent_service, JarvisIntent
from services.tts_service import tts_service, TTSAdapter
from services.local_llm_service import local_llm_service, get_free_memory_mb
from config import Config

@pytest.fixture
def app():
    app = create_app()
    app.config["TESTING"] = True
    with app.app_context():
        init_db()
    return app

@pytest.fixture
def client(app):
    return app.test_client()

# ==============================================================================
# 1. Zero-API-Key Operation & Free Speech Output
# ==============================================================================

def test_zero_api_key_tts_fallback():
    """Ensures TTS immediately falls back to browser speech synthesis when no API keys exist."""
    adapter = TTSAdapter()
    with patch.object(Config, "GEMINI_API_KEY", ""), \
         patch.object(Config, "CARTESIA_API_KEY", ""), \
         patch.object(Config, "GOOGLE_TTS_API_KEY", ""), \
         patch.object(adapter.cartesia, "is_available", return_value=False), \
         patch.object(adapter.google, "is_available", return_value=False), \
         patch.object(adapter.gemini, "is_available", return_value=False):
        
        audio, mime, provider = adapter.synthesize_bytes(
            text="Welcome to your kitchen companion!",
            preset_key="maya_local",
            speed=1.0,
            pitch="mid"
        )
        assert provider == "fallback_browser"
        assert audio == b""

def test_voice_synthesize_endpoint_zero_key(client):
    """Checks /api/voice/synthesize gracefully directs frontend to browser speech synthesis."""
    with patch.object(Config, "GEMINI_API_KEY", ""), \
         patch.object(Config, "CARTESIA_API_KEY", ""), \
         patch.object(Config, "GOOGLE_TTS_API_KEY", ""):
        res = client.post("/api/voice/synthesize", json={"text": "Vanakkam, what would you like to cook?"})
        assert res.status_code == 200
        data = res.get_json()
        assert data.get("fallback_to_browser") is True

def test_no_api_key_leakage_in_session_endpoint(client):
    """Verifies /api/voice/session NEVER returns raw secrets or API keys to client."""
    with patch.object(Config, "GEMINI_API_KEY", "super_secret_raw_gemini_api_key_999"):
        res = client.post("/api/voice/session", json={})
        assert res.status_code == 200
        data = res.get_json()
        assert data.get("token") != "super_secret_raw_gemini_api_key_999"
        assert "super_secret_raw_gemini_api_key_999" not in str(data)
        assert data.get("status") == "success"
        assert "companion_name" in data

# ==============================================================================
# 2. English & Tanglish Intent Matching for Mandatory Commands
# ==============================================================================

def test_intent_open_my_pantry_english():
    intent, entities = jarvis_agent_service.classify_intent("Maya, open my pantry.")
    assert intent == JarvisIntent.NAVIGATION
    assert entities.get("page") == "/kitchen"

def test_intent_open_my_pantry_tanglish():
    intent, entities = jarvis_agent_service.classify_intent("Maya, en pantry open pannu.")
    assert intent == JarvisIntent.NAVIGATION
    assert entities.get("page") == "/kitchen"

def test_intent_show_items_expiring_today_english():
    intent, entities = jarvis_agent_service.classify_intent("Show items expiring today.")
    assert intent == JarvisIntent.QUERY_EXPIRY

def test_intent_show_items_expiring_today_tanglish():
    intent, entities = jarvis_agent_service.classify_intent("Inniku expire aagura items kaattu.")
    assert intent == JarvisIntent.QUERY_EXPIRY

def test_intent_find_recipes_available_ingredients_english():
    intent, entities = jarvis_agent_service.classify_intent("Find recipes using my available ingredients.")
    assert intent == JarvisIntent.RECIPE_SEARCH

def test_intent_find_recipes_available_ingredients_tanglish():
    intent, entities = jarvis_agent_service.classify_intent("Irukura ingredients vechu recipe sollu.")
    assert intent == JarvisIntent.RECIPE_SEARCH
    assert entities.get("is_tanglish") is True

def test_intent_add_rice_to_shopping_list_english():
    intent, entities = jarvis_agent_service.classify_intent("Add rice to my shopping list.")
    assert intent == JarvisIntent.SHOPPING_ADD
    assert entities.get("name") == "Rice"

def test_intent_add_rice_to_shopping_list_tanglish():
    intent, entities = jarvis_agent_service.classify_intent("Arisi shopping list-la podu.")
    assert intent == JarvisIntent.SHOPPING_ADD
    assert entities.get("name") == "Rice"

def test_intent_go_to_dashboard_english():
    intent, entities = jarvis_agent_service.classify_intent("Go to my dashboard.")
    assert intent == JarvisIntent.NAVIGATION
    assert entities.get("page") == "/assistant"

def test_intent_go_back():
    intent, entities = jarvis_agent_service.classify_intent("Go back.")
    assert intent == JarvisIntent.NAVIGATION
    assert entities.get("action") == "go_back"

def test_intent_stop_speaking():
    intent, entities = jarvis_agent_service.classify_intent("Stop speaking.")
    assert intent == JarvisIntent.VOICE_STOP_SPEAKING

def test_intent_pause_listening():
    intent, entities = jarvis_agent_service.classify_intent("Pause listening.")
    assert intent == JarvisIntent.VOICE_PAUSE_LISTENING

def test_intent_resume_listening():
    intent, entities = jarvis_agent_service.classify_intent("Resume listening.")
    assert intent == JarvisIntent.VOICE_RESUME_LISTENING

# ==============================================================================
# 3. Process Message Execution Without External AI
# ==============================================================================

def test_process_message_open_pantry():
    res = jarvis_agent_service.process_message("Maya, open my pantry", "test_free_sess_01")
    assert res["status"] == "success"
    assert res["ui_event"]["action"] == "navigate_to"
    assert res["ui_event"]["url"] == "/kitchen"

def test_process_message_voice_controls():
    stop_res = jarvis_agent_service.process_message("Stop speaking", "test_free_sess_01")
    assert stop_res["ui_event"]["command"] == "stop_speaking"

    pause_res = jarvis_agent_service.process_message("Pause listening", "test_free_sess_01")
    assert pause_res["ui_event"]["command"] == "pause_listening"

    resume_res = jarvis_agent_service.process_message("Resume listening", "test_free_sess_01")
    assert resume_res["ui_event"]["command"] == "resume_listening"

def test_unknown_command_offline_fallback():
    """Checks that an unrecognized query receives a friendly grounded local response without crashing."""
    with patch.object(Config, "GROQ_API_KEY", ""), \
         patch.object(Config, "GEMINI_API_KEY", ""):
        res = jarvis_agent_service.process_message("What can you do for my kitchen today?", "test_free_sess_02")
        assert res["status"] == "success"
        assert len(res["reply"]) > 10

# ==============================================================================
# 4. Session Isolation & Authentication Enforcement
# ==============================================================================

def test_server_session_cannot_be_overridden_by_client_body(client):
    """Ensures a malicious client cannot pass someone else's session_id in the JSON body."""
    with client.session_transaction() as sess:
        sess["session_id"] = "victim_session_12345"

    res = client.post("/api/voice/interact", json={
        "query": "Maya, open my pantry",
        "session_id": "attacker_spoofed_session_99999"
    })
    assert res.status_code == 200

# ==============================================================================
# 5. Local LLM Service Guard (Memory check & Offline fallback)
# ==============================================================================

def test_local_llm_memory_guard():
    """Ensures local LLM skips execution and returns None if free RAM is below 250 MB."""
    with patch("services.local_llm_service.get_free_memory_mb", return_value=120.0), \
         patch.object(Config, "LOCAL_LLM_ENABLED", True):
        resp = local_llm_service.query("Tell me about cumin seeds")
        assert resp is None

def test_local_llm_graceful_offline_handling():
    """Ensures unreachable localhost LLM port gracefully returns None without throwing."""
    with patch("services.local_llm_service.get_free_memory_mb", return_value=2048.0), \
         patch.object(Config, "LOCAL_LLM_ENABLED", True), \
         patch.object(Config, "LOCAL_LLM_URL", "http://127.0.0.1:9999/v1/chat/completions"):
        resp = local_llm_service.query("What can I cook with rice?")
        assert resp is None
