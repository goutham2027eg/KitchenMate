import pytest
import os
import json
import io
from unittest.mock import patch, MagicMock
from app import create_app
from database import init_db, get_db_connection, get_user_voice_settings, update_user_voice_settings
from services.voice_prompt_service import build_voice_personality, build_system_prompt
from services.tts_service import TTSAdapter, CartesiaProvider, GoogleCloudTTSProvider, GeminiLiveProvider, GeminiTTSProvider, tts_service

@pytest.fixture(autouse=True)
def app():
    app = create_app()
    app.config["TESTING"] = True
    with app.app_context():
        init_db()
        conn = get_db_connection()
        conn.execute("DELETE FROM tts_cache")
        conn.commit()
        conn.close()
    yield app

@pytest.fixture
def client(app):
    return app.test_client()

# 1. test_build_voice_personality_maya — contains "20-year-old Indian girl"
def test_build_voice_personality_maya():
    prompt = build_voice_personality("maya")
    assert "20-year-old Indian girl" in prompt
    assert "Chennai" in prompt
    assert "Tanglish" in prompt

# 2. test_build_voice_personality_ravi — contains "20-year-old Indian boy"
def test_build_voice_personality_ravi():
    prompt = build_voice_personality("ravi")
    assert "20-year-old Indian boy" in prompt
    assert "Bangalore" in prompt
    assert "Tanglish" in prompt

# 3. test_tts_adapter_cartesia_available — health check returns True (mocked)
def test_tts_adapter_cartesia_available():
    cartesia = CartesiaProvider(api_key="cartesia_test_key_12345")
    assert cartesia.is_available() is True
    
    empty_cartesia = CartesiaProvider(api_key="")
    assert empty_cartesia.is_available() is False

# 4. test_tts_fallback_to_google — Cartesia fails → Google used
def test_tts_fallback_to_google():
    adapter = TTSAdapter()
    random_text = f"Testing fallback scenario {os.urandom(4).hex()}"
    
    # Mock Cartesia to fail, Google to succeed
    with patch.object(adapter.cartesia, "is_available", return_value=True), \
         patch.object(adapter.cartesia, "synthesize", side_effect=Exception("Cartesia API Down")), \
         patch.object(adapter.google, "is_available", return_value=True), \
         patch.object(adapter.google, "synthesize", return_value=(b"google_audio_bytes_123", "audio/mp3")):
        
        audio, mime, provider = adapter.synthesize_bytes(
            text=random_text,
            preset_key="maya_young",
            speed=1.0,
            pitch="mid",
            session_id="test_fallback_session_google"
        )
        assert provider == "google"
        assert audio == b"google_audio_bytes_123"

# 5. test_tts_fallback_to_gemini — both fail → Gemini live used
def test_tts_fallback_to_gemini():
    adapter = TTSAdapter()
    
    with patch.object(adapter.cartesia, "is_available", return_value=True), \
         patch.object(adapter.cartesia, "synthesize", side_effect=Exception("Cartesia Failed")), \
         patch.object(adapter.google, "is_available", return_value=True), \
         patch.object(adapter.google, "synthesize", side_effect=Exception("Google Failed")), \
         patch.object(adapter.gemini, "is_available", return_value=True), \
         patch.object(adapter.gemini, "synthesize", return_value=(b"gemini_safety_audio", "audio/mp3")):
        
        audio, mime, provider = adapter.synthesize_bytes(
            text="Testing double fallback scenario",
            preset_key="maya_young",
            speed=1.0,
            pitch="mid",
            session_id="test_fallback_session_gemini"
        )
        assert provider == "gemini"
        assert audio == b"gemini_safety_audio"

# 6. test_synthesize_caches_result — second call hits cache
def test_synthesize_caches_result():
    adapter = TTSAdapter()
    unique_text = f"Unique cached greeting text {os.urandom(4).hex()}"
    
    with patch.object(adapter.cartesia, "is_available", return_value=True), \
         patch.object(adapter.cartesia, "synthesize", return_value=(b"cached_audio_sample_bytes", "audio/mp3")):
        
        # First call: computes and saves to DB cache
        audio1, mime1, provider1 = adapter.synthesize_bytes(
            text=unique_text,
            preset_key="maya_young",
            speed=1.0,
            pitch="mid"
        )
        assert provider1 == "cartesia"
        assert audio1 == b"cached_audio_sample_bytes"
        
        # Second call: hits persistent SQLite cache
        audio2, mime2, provider2 = adapter.synthesize_bytes(
            text=unique_text,
            preset_key="maya_young",
            speed=1.0,
            pitch="mid"
        )
        assert provider2 == "cache"
        assert audio2 == b"cached_audio_sample_bytes"

# 7. test_preview_endpoint — POST returns audio bytes
def test_preview_endpoint(client):
    with patch.object(tts_service, "synthesize_bytes", return_value=(b"mock_preview_audio_stream", "audio/mp3", "cartesia")):
        res = client.post("/api/voice/preview", json={
            "text": "Vanakkam! Test sentence.",
            "preset": "maya_young",
            "speed": 1.05,
            "pitch": "mid"
        })
        assert res.status_code == 200
        assert res.data == b"mock_preview_audio_stream"
        assert res.headers.get("Content-Type") == "audio/mp3"
        assert res.headers.get("X-TTS-Provider") == "cartesia"

# 8. test_voice_preset_persisted — settings save → DB row updated
def test_voice_preset_persisted(client):
    session_id = f"test_user_session_{os.urandom(4).hex()}"
    with client.session_transaction() as sess:
        sess["session_id"] = session_id
        
    res = client.post("/api/voice/settings", json={
        "voice_preset": "ravi_young",
        "voice_speed": 1.15,
        "voice_pitch": "high",
        "voice_provider": "cartesia"
    })
    assert res.status_code == 200
    data = res.get_json()
    assert data["status"] == "updated"
    assert data["settings"]["voice_preset"] == "ravi_young"
    assert data["settings"]["voice_speed"] == 1.15
    assert data["settings"]["voice_pitch"] == "high"

    # Verify directly from DB
    saved = get_user_voice_settings(session_id)
    assert saved["voice_preset"] == "ravi_young"
    assert saved["voice_speed"] == 1.15
    assert saved["voice_pitch"] == "high"

# 9. test_default_preset_maya_young — new session gets 'maya_young'
def test_default_preset_maya_young():
    fresh_session_id = f"fresh_user_{os.urandom(6).hex()}"
    settings = get_user_voice_settings(fresh_session_id)
    assert settings["voice_preset"] == "maya_young"
    assert settings["voice_speed"] == 1.0
    assert settings["voice_pitch"] == "mid"

# 10. test_speed_pitch_applied — synthesize called with correct params
def test_speed_pitch_applied():
    adapter = TTSAdapter()
    text = f"Speed pitch accuracy test phrase {os.urandom(4).hex()}"
    
    mock_synth = MagicMock(return_value=(b"audio_with_custom_speed_pitch", "audio/mp3"))
    with patch.object(adapter.cartesia, "is_available", return_value=True), \
         patch.object(adapter.cartesia, "synthesize", mock_synth):
        
        adapter.synthesize_bytes(
            text=text,
            preset_key="ravi_young",
            speed=1.2,
            pitch="high",
            session_id="test_speed_pitch_session"
        )
        assert mock_synth.called
        call_args = mock_synth.call_args
        assert call_args[0][0] == text
        # check kwargs or args
        assert (call_args[1].get("speed") == 1.2 or (len(call_args[0]) >= 3 and call_args[0][2] == 1.2))
        assert (call_args[1].get("pitch") == "high" or (len(call_args[0]) >= 4 and call_args[0][3] == "high"))

# 11. test_streaming_yields_chunks — synthesize_stream yields >1 chunk
def test_streaming_yields_chunks():
    adapter = TTSAdapter()
    large_audio_payload = b"X" * 12000 # > 4096 bytes chunk size
    
    with patch.object(adapter, "synthesize_bytes", return_value=(large_audio_payload, "audio/mp3", "cartesia")):
        chunks = list(adapter.synthesize_stream(
            text="Streaming chunk verification",
            preset_key="maya_young",
            speed=1.0,
            pitch="mid"
        ))
        assert len(chunks) > 1
        reconstructed = b"".join(chunks)
        assert reconstructed == large_audio_payload

# 12. test_barge_in_cancels_stream — cancel() stops generator
def test_barge_in_cancels_stream():
    adapter = TTSAdapter()
    large_audio_payload = b"A" * 20000
    test_session = "barge_in_test_session_123"
    
    with patch.object(adapter, "synthesize_bytes", return_value=(large_audio_payload, "audio/mp3", "cartesia")):
        gen = adapter.synthesize_stream(
            text="Long response to interrupt",
            preset_key="maya_young",
            speed=1.0,
            pitch="mid",
            session_id=test_session
        )
        
        # Read first chunk
        first_chunk = next(gen)
        assert len(first_chunk) > 0
        
        # User interrupts / barge-in happens
        adapter.cancel_stream(test_session)
        
        # Next read should terminate stream cleanly
        remaining_chunks = list(gen)
        assert len(remaining_chunks) == 0

# 13. test_gemini_tts_provider_synthesize_success — Gemini API returns WAV
def test_gemini_tts_provider_synthesize_success():
    import base64
    fake_wav_bytes = b"RIFF\x24\x00\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00\x80>\x00\x00\x00}\x00\x00\x02\x00\x10\x00data\x00\x00\x00\x00"
    fake_b64 = base64.b64encode(fake_wav_bytes).decode("utf-8")
    mock_resp = MagicMock()
    mock_resp.status_code = 200
    mock_resp.json.return_value = {
        "candidates": [{
            "content": {
                "parts": [{
                    "inlineData": {
                        "mimeType": "audio/wav",
                        "data": fake_b64
                    }
                }]
            }
        }]
    }

    provider = GeminiTTSProvider(api_key="test_gemini_key_12345")
    assert provider.is_available() is True

    with patch("requests.post", return_value=mock_resp):
        audio, mime = provider.synthesize("Hello from Maya!", voice_id="Aoede")
        assert mime == "audio/wav"
        assert audio.startswith(b"RIFF")
        assert len(audio) > 0

# 14. test_gemini_tts_provider_raw_pcm_adds_wav_header — Headerless PCM wrapped in WAV
def test_gemini_tts_provider_raw_pcm_adds_wav_header():
    import base64
    raw_pcm = b"\x00\x00" * 1000
    fake_b64 = base64.b64encode(raw_pcm).decode("utf-8")
    mock_resp = MagicMock()
    mock_resp.status_code = 200
    mock_resp.json.return_value = {
        "candidates": [{
            "content": {
                "parts": [{
                    "inlineData": {
                        "mimeType": "audio/pcm;rate=24000",
                        "data": fake_b64
                    }
                }]
            }
        }]
    }

    provider = GeminiTTSProvider(api_key="test_gemini_key_12345")
    with patch("requests.post", return_value=mock_resp):
        audio, mime = provider.synthesize("Testing PCM conversion", voice_id="Aoede")
        assert mime == "audio/wav"
        assert audio.startswith(b"RIFF")
        assert b"WAVE" in audio[:16]

# 15. test_gemini_tts_quota_429_handling — 429 quota exhaustion falls back gracefully
def test_gemini_tts_quota_429_handling():
    mock_resp = MagicMock()
    mock_resp.status_code = 429
    mock_resp.text = "Quota exceeded (HTTP 429)"

    adapter = TTSAdapter()
    with patch.object(adapter.cartesia, "is_available", return_value=False), \
         patch.object(adapter.google, "is_available", return_value=False), \
         patch("requests.post", return_value=mock_resp):
        
        audio, mime, prov = adapter.synthesize_bytes(
            text=f"Quota scenario test {os.urandom(4).hex()}",
            preset_key="maya_gemini"
        )
        assert prov == "fallback_browser"
        assert audio == b""

# 16. test_synthesize_endpoint_success — POST /api/voice/synthesize returns audio/wav
def test_synthesize_endpoint_success(client):
    fake_audio = b"RIFF_test_synthesize_audio_data"
    with patch.object(tts_service, "synthesize_bytes", return_value=(fake_audio, "audio/wav", "gemini")):
        res = client.post("/api/voice/synthesize", json={
            "text": "Hello, your food is ready!",
            "preset": "maya_gemini",
            "speed": 1.0,
            "pitch": "mid"
        })
        assert res.status_code == 200
        assert res.data == fake_audio
        assert res.headers.get("Content-Type") == "audio/wav"
        assert res.headers.get("X-TTS-Provider") == "gemini"

# 17. test_synthesize_endpoint_fallback_on_quota — Returns fallback_to_browser: True
def test_synthesize_endpoint_fallback_on_quota(client):
    with patch.object(tts_service, "synthesize_bytes", return_value=(b"", "audio/wav", "fallback_browser")):
        res = client.post("/api/voice/synthesize", json={
            "text": "Hello, testing fallback on quota!",
            "preset": "maya_gemini"
        })
        assert res.status_code == 200
        data = res.get_json()
        assert data.get("fallback_to_browser") is True
        assert data.get("text") == "Hello, testing fallback on quota!"

# 18. test_gemini_tts_voice_selection_aoede_for_maya_puck_for_ravi
def test_gemini_tts_voice_selection_aoede_for_maya_puck_for_ravi():
    provider = GeminiTTSProvider(api_key="test_gemini_key_12345")
    
    captured_payloads = []
    def mock_post(url, json=None, **kwargs):
        captured_payloads.append(json)
        resp = MagicMock()
        resp.status_code = 200
        import base64
        resp.json.return_value = {
            "candidates": [{
                "content": {
                    "parts": [{"inlineData": {"mimeType": "audio/wav", "data": base64.b64encode(b"RIFFmock").decode()}}]
                }
            }]
        }
        return resp

    with patch("requests.post", side_effect=mock_post):
        # Maya should route to Aoede
        provider.synthesize("Maya cooking tips", voice_id="maya_young")
        assert captured_payloads[-1]["generationConfig"]["speechConfig"]["voiceConfig"]["prebuiltVoiceConfig"]["voiceName"] == "Aoede"

        # Ravi should route to Puck
        provider.synthesize("Ravi quick meal", voice_id="ravi_young")
        assert captured_payloads[-1]["generationConfig"]["speechConfig"]["voiceConfig"]["prebuiltVoiceConfig"]["voiceName"] == "Puck"

# 19. test_gemini_tts_supports_tamil_and_tanglish — Sanitizes and preserves language
def test_gemini_tts_supports_tamil_and_tanglish():
    provider = GeminiTTSProvider(api_key="test_gemini_key_12345")
    
    captured_texts = []
    def mock_post(url, json=None, **kwargs):
        text = json["contents"][0]["parts"][0]["text"]
        captured_texts.append(text)
        resp = MagicMock()
        resp.status_code = 200
        import base64
        resp.json.return_value = {
            "candidates": [{
                "content": {
                    "parts": [{"inlineData": {"mimeType": "audio/wav", "data": base64.b64encode(b"RIFFmock").decode()}}]
                }
            }]
        }
        return resp

    with patch("requests.post", side_effect=mock_post):
        # Native Tamil script
        provider.synthesize("**வணக்கம்!** நான் மாயா, உங்கள் சமையல் தோழி.", voice_id="Aoede")
        assert "வணக்கம்!" in captured_texts[-1]
        assert "**" not in captured_texts[-1]  # Bold markdown stripped

        # Tanglish
        provider.synthesize("Vanakkam! Kitchen-la thakkali and arisi irukku.", voice_id="Aoede")
        assert "Vanakkam! Kitchen-la thakkali and arisi irukku." in captured_texts[-1]
