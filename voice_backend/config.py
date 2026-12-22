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

    # Remote AI API (Optional — Zero API keys required for local offline features)
    GEMINI_API_KEY = os.environ.get("GEMINI_API_KEY", "").strip()
    GEMINI_MODEL = os.environ.get("GEMINI_MODEL", "gemini-2.5-flash")

    # OmniVoice Studio API (Local/Self-hosted TTS + Whisper STT; falls back to free Browser Web Speech API)
    OMNIVOICE_API_URL = os.environ.get("OMNIVOICE_API_URL", "").strip().rstrip("/")
    OMNIVOICE_MODEL = os.environ.get("OMNIVOICE_MODEL", "omnivoice").strip() or "omnivoice"
    OMNIVOICE_VOICE_ID = os.environ.get("OMNIVOICE_VOICE_ID", "").strip()
    OMNIVOICE_ASR_MODEL = os.environ.get("OMNIVOICE_ASR_MODEL", "whisper-1").strip() or "whisper-1"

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
        "maya_young": {
            "display_name": "Maya — Young (20, Chennai)",
            "provider": "omnivoice",
            "voice_id": "maya_young",
            "fallback_provider": "browser",
            "fallback_voice_id": "auto",
            "gender": "female",
            "pitch": "mid",
            "speed": 1.0,
            "sample_rate": 24000,
        },
        "ananya_warm": {
            "display_name": "Ananya — Soft Melodic Female",
            "provider": "omnivoice",
            "voice_id": "ananya_warm",
            "fallback_provider": "browser",
            "fallback_voice_id": "auto",
            "gender": "female",
            "pitch": "mid",
            "speed": 0.96,
            "sample_rate": 24000,
        },
        "maya_warm": {
            "display_name": "Maya — Warm & Gentle",
            "provider": "omnivoice",
            "voice_id": "maya_warm",
            "fallback_provider": "browser",
            "fallback_voice_id": "auto",
            "gender": "female",
            "pitch": "mid",
            "speed": 1.0,
            "sample_rate": 24000,
        },
        "ravi_young": {
            "display_name": "Ravi — Young (20, Bangalore)",
            "provider": "omnivoice",
            "voice_id": "ravi_young",
            "fallback_provider": "browser",
            "fallback_voice_id": "auto",
            "gender": "male",
            "pitch": "mid",
            "speed": 1.0,
            "sample_rate": 24000,
        },
        "ravi_casual": {
            "display_name": "Ravi — Casual & Chill",
            "provider": "omnivoice",
            "voice_id": "ravi_casual",
            "fallback_provider": "browser",
            "fallback_voice_id": "auto",
            "gender": "male",
            "pitch": "mid",
            "speed": 1.0,
            "sample_rate": 24000,
        },
    }

    CHAT_RATE_LIMIT = "30 per hour"
    SCAN_RATE_LIMIT = "20 per hour"
