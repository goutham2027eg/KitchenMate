import os
from pathlib import Path
from dotenv import load_dotenv

# Load environment variables from .env if present
BASE_DIR = Path(__file__).resolve().parent
load_dotenv(BASE_DIR / ".env")

class Config:
    SECRET_KEY = os.environ.get("SECRET_KEY", "kitchen-mate-v2-fallback-secret-2025")
    DATABASE_PATH = os.environ.get("DATABASE_PATH", str(BASE_DIR / "kitchenmate.db"))
    FLASK_ENV = os.environ.get("FLASK_ENV", "development")
    DEBUG = FLASK_ENV == "development"
    
    # Cookie & Session security
    SESSION_COOKIE_NAME = "kitchen_mate_session"
    SESSION_COOKIE_HTTPONLY = True
    SESSION_COOKIE_SAMESITE = "Lax"
    SESSION_COOKIE_SECURE = os.environ.get("FLASK_ENV") == "production"
    PERMANENT_SESSION_LIFETIME = 60 * 60 * 24 * 365  # 1 year session lifetime
    
    # AI APIs
    GROQ_API_KEY = os.environ.get("GROQ_API_KEY", "").strip()
    GROQ_MODEL = os.environ.get("GROQ_MODEL", "qwen/qwen3.8-27b")
    
    GEMINI_API_KEY = os.environ.get("GEMINI_API_KEY", "").strip()
    GEMINI_MODEL = os.environ.get("GEMINI_MODEL", "gemini-3.8-flash")
    
    # Ultra-Low Latency Natural TTS APIs (Cartesia Sonic + Google Cloud TTS fallback)
    CARTESIA_API_KEY = os.environ.get("CARTESIA_API_KEY", "").strip()
    GOOGLE_TTS_API_KEY = os.environ.get("GOOGLE_TTS_API_KEY", "").strip()
    
    VOICE_PRESETS = {
        "maya_young": {
            "display_name": "Maya — Young (20, Chennai)",
            "provider": "cartesia",
            "voice_id": "79a125e8-cd45-4c13-8a67-188112f4dd22",
            "fallback_provider": "google",
            "fallback_voice_id": "en-IN-Wavenet-D",
            "gender": "female",
            "pitch": "mid",
            "speed": 1.05,
            "sample_rate": 44100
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
            "sample_rate": 44100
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
            "sample_rate": 44100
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
            "sample_rate": 44100
        }
    }
    
    # Rate Limits
    CHAT_RATE_LIMIT = "30 per hour"
    SCAN_RATE_LIMIT = "20 per hour"
