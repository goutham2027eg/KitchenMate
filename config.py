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
    
    # Low-Memory Mode (Optimized for Windows 4 GB RAM)
    LOW_MEMORY_MODE = os.environ.get("LOW_MEMORY_MODE", "true").lower() in ("true", "1", "yes")

    # Optional Local Conversational AI (Zero-cost, local model via llama.cpp or Ollama)
    LOCAL_LLM_ENABLED = os.environ.get("LOCAL_LLM_ENABLED", "false").lower() in ("true", "1", "yes")
    LOCAL_LLM_URL = os.environ.get("LOCAL_LLM_URL", "http://127.0.0.1:11434/api/generate")
    LOCAL_LLM_MODEL = os.environ.get("LOCAL_LLM_MODEL", "qwen2.5:3b")
    LOCAL_LLM_TIMEOUT = float(os.environ.get("LOCAL_LLM_TIMEOUT", "5.5"))

    # Remote AI APIs (Optional — Zero API keys required for local offline features)
    GROQ_API_KEY = os.environ.get("GROQ_API_KEY", "").strip()
    GROQ_MODEL = os.environ.get("GROQ_MODEL", "llama-3.3-70b-versatile")
    
    GEMINI_API_KEY = os.environ.get("GEMINI_API_KEY", "").strip()
    GEMINI_MODEL = os.environ.get("GEMINI_MODEL", "gemini-1.5-flash")
    
    # Rate Limits
    SCAN_RATE_LIMIT = "20 per hour"
