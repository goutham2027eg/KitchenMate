import os
from pathlib import Path
from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent
PROJECT_DIR = BASE_DIR.parent

# Load environment variables from parent food project .env and optional local .env
if (PROJECT_DIR / ".env").exists():
    load_dotenv(PROJECT_DIR / ".env")
if (BASE_DIR / ".env").exists():
    load_dotenv(BASE_DIR / ".env", override=True)


class Config:
    SECRET_KEY = os.environ.get("SECRET_KEY", "kitchen-mate-v2-fallback-secret-2025")
    DATABASE_PATH = os.environ.get("VOICE_DB_PATH", str(BASE_DIR / "voice_maya.db"))
    FLASK_ENV = os.environ.get("FLASK_ENV", "development")
    DEBUG = FLASK_ENV == "development"

    # Internal Kitchen Mate v2 Bridge Configuration
    KM_BRIDGE_URL = os.environ.get("KM_BRIDGE_URL", "").strip().rstrip("/")
    KM_INTERNAL_SECRET = os.environ.get("KM_INTERNAL_SECRET", "").strip()

    # Cookie & Session security
    SESSION_COOKIE_NAME = "kitchen_mate_session"
    SESSION_COOKIE_HTTPONLY = True
    SESSION_COOKIE_SAMESITE = "Lax"
    SESSION_COOKIE_SECURE = os.environ.get("FLASK_ENV") == "production"
    PERMANENT_SESSION_LIFETIME = 60 * 60 * 24 * 365

    # Low-Memory Mode (Optimized for Windows 4 GB RAM)
    LOW_MEMORY_MODE = os.environ.get("LOW_MEMORY_MODE", "true").lower() in ("true", "1", "yes")

    # Optional Local Conversational AI (Zero-cost, local model via llama.cpp or Ollama)
    LOCAL_LLM_ENABLED = os.environ.get("LOCAL_LLM_ENABLED", "true").lower() in ("true", "1", "yes")
    LOCAL_LLM_URL = os.environ.get("LOCAL_LLM_URL", "http://127.0.0.1:11434/api/generate")
    LOCAL_LLM_MODEL = os.environ.get("LOCAL_LLM_MODEL", "qwen2.5:3b")
    LOCAL_LLM_TIMEOUT = float(os.environ.get("LOCAL_LLM_TIMEOUT", "20.0"))

    # Remote AI APIs (Optional — Zero API keys required for local offline features)
    GROQ_API_KEY = os.environ.get("GROQ_API_KEY", "").strip()
    GROQ_MODEL = os.environ.get("GROQ_MODEL", "llama-3.3-70b-versatile")

    GEMINI_API_KEY = os.environ.get("GEMINI_API_KEY", "").strip()
    GEMINI_MODEL = os.environ.get("GEMINI_MODEL", "gemini-1.5-flash")
    GEMINI_TTS_MODEL = os.environ.get("GEMINI_TTS_MODEL", "gemini-1.5-flash")

    # Ultra-Low Latency Natural TTS APIs (Cartesia Sonic + Google Cloud TTS fallback)
    CARTESIA_API_KEY = os.environ.get("CARTESIA_API_KEY", "").strip()
    GOOGLE_TTS_API_KEY = os.environ.get("GOOGLE_TTS_API_KEY", "").strip()

    VOICE_PRESETS = {
        "maya_local": {
            "display_name": "Maya — Free Local Voice (Offline / Windows Speech)",
            "provider": "browser",
            "voice_id": "auto_female_local",
            "fallback_provider": "browser",
            "fallback_voice_id": "auto",
            "gender": "female",
            "pitch": "mid",
            "speed": 1.0,
            "sample_rate": 22050,
        },
        "maya_gemini": {
            "display_name": "Maya — Natural Voice (Gemini Aoede)",
            "provider": "gemini",
            "voice_id": "Aoede",
            "fallback_provider": "google",
            "fallback_voice_id": "en-IN-Wavenet-D",
            "gender": "female",
            "pitch": "mid",
            "speed": 1.0,
            "sample_rate": 24000,
        },
        "maya_young": {
            "display_name": "Maya — Young (20, Chennai)",
            "provider": "cartesia",
            "voice_id": "79a125e8-cd45-4c13-8a67-188112f4dd22",
            "fallback_provider": "gemini",
            "fallback_voice_id": "Aoede",
            "gender": "female",
            "pitch": "mid",
            "speed": 1.05,
            "sample_rate": 44100,
        },
        "maya_warm": {
            "display_name": "Maya — Warm & Gentle",
            "provider": "cartesia",
            "voice_id": "a0e99841-438c-4a64-b679-ae501e7d6091",
            "fallback_provider": "google",
            "fallback_voice_id": "en-IN-Neural2-A",
            "gender": "female",
            "pitch": "mid",
            "speed": 1.0,
            "sample_rate": 44100,
        },
        "ravi_young": {
            "display_name": "Ravi — Young (20, Bangalore)",
            "provider": "cartesia",
            "voice_id": "69267136-1bdc-410f-ad71-7840d8282402",
            "fallback_provider": "google",
            "fallback_voice_id": "en-IN-Wavenet-B",
            "gender": "male",
            "pitch": "mid",
            "speed": 1.05,
            "sample_rate": 44100,
        },
        "ravi_casual": {
            "display_name": "Ravi — Casual & Chill",
            "provider": "cartesia",
            "voice_id": "829ccd10-f8b3-43cd-a8c0-96aa3e1e45b7",
            "fallback_provider": "google",
            "fallback_voice_id": "en-IN-Neural2-B",
            "gender": "male",
            "pitch": "mid",
            "speed": 1.0,
            "sample_rate": 44100,
        },
    }

    CHAT_RATE_LIMIT = "30 per hour"
    SCAN_RATE_LIMIT = "20 per hour"
