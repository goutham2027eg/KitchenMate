import os
import secrets
import logging
from pathlib import Path
from dotenv import load_dotenv

# Load environment variables from .env if present
BASE_DIR = Path(__file__).resolve().parent
load_dotenv(BASE_DIR / ".env")

logger = logging.getLogger(__name__)

class Config:
    FLASK_ENV = os.environ.get("FLASK_ENV", "development")
    DEBUG = FLASK_ENV == "development"

    # Secret key with production validation
    _env_secret = os.environ.get("SECRET_KEY")
    if _env_secret:
        SECRET_KEY = _env_secret
    elif FLASK_ENV == "production":
        logger.warning("[Security] SECRET_KEY not configured in production environment. Generating ephemeral key.")
        SECRET_KEY = secrets.token_hex(32)
    else:
        SECRET_KEY = "kitchen-mate-v2-development-secret-key"

    DATABASE_PATH = os.environ.get("DATABASE_PATH", str(BASE_DIR / "kitchenmate.db"))

    # Cookie & Session security
    SESSION_COOKIE_NAME = "kitchen_mate_session"
    SESSION_COOKIE_HTTPONLY = True
    SESSION_COOKIE_SAMESITE = "Lax"
    SESSION_COOKIE_SECURE = FLASK_ENV == "production"
    PERMANENT_SESSION_LIFETIME = 60 * 60 * 24 * 365  # 1 year session lifetime

    # Low-Memory Mode (Optimized for resource-constrained environments)
    LOW_MEMORY_MODE = os.environ.get("LOW_MEMORY_MODE", "true").lower() in ("true", "1", "yes")

    # Remote AI APIs (Optional heuristics provide 100% offline functionality if omitted)
    GROQ_API_KEY = os.environ.get("GROQ_API_KEY", "").strip()
    GROQ_MODEL = os.environ.get("GROQ_MODEL", "llama-3.3-70b-versatile")

    GEMINI_API_KEY = os.environ.get("GEMINI_API_KEY", "").strip()
    GEMINI_MODEL = os.environ.get("GEMINI_MODEL", "gemini-1.5-flash")

    # Rate Limits
    SCAN_RATE_LIMIT = "20 per hour"
