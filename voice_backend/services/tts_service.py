"""
Kitchen Mate — OmniVoice TTS Audio Service
Uses only OMNIVOICE_API_URL (/v1/audio/speech) with automatic fallback to Browser Web Speech API.
Includes persistent audio caching in SQLite and barge-in cancellation.
"""

import re
import hashlib
import requests
from typing import Generator, Dict, Any, Tuple, List
from config import Config
from database import get_tts_cached_audio, save_tts_cached_audio, get_voice_presets


class BaseTTSProvider:
    def __init__(self):
        self.provider_name = "base"

    def is_available(self) -> bool:
        return False

    def synthesize(self, text: str, voice_id: str, speed: float = 1.0, pitch: str = "mid") -> Tuple[bytes, str]:
        raise NotImplementedError

    def synthesize_stream(self, text: str, voice_id: str, speed: float = 1.0, pitch: str = "mid") -> Generator[bytes, None, None]:
        data, _ = self.synthesize(text, voice_id, speed, pitch)
        if data:
            chunk_size = 4096
            for i in range(0, len(data), chunk_size):
                yield data[i:i + chunk_size]


class OmniVoiceProvider(BaseTTSProvider):
    """
    Self-hosted OmniVoice Studio TTS Provider via OMNIVOICE_API_URL (/v1/audio/speech).
    """

    def __init__(self, api_url: str = None, model: str = None):
        super().__init__()
        self.provider_name = "omnivoice"
        self.api_url = (api_url if api_url is not None else getattr(Config, "OMNIVOICE_API_URL", "")).strip().rstrip("/")
        self.model = model or getattr(Config, "OMNIVOICE_MODEL", "omnivoice")

    def is_available(self) -> bool:
        return bool(self.api_url and (self.api_url.startswith("http://") or self.api_url.startswith("https://")))

    def _normalize_text_for_speech(self, text: str) -> str:
        if not text:
            return ""
        clean = str(text)
        clean = re.sub(r"https?://\S+", "", clean)
        clean = re.sub(r"<[^>]*>", " ", clean)
        clean = re.sub(r"#{1,6}\s+", "", clean)
        clean = re.sub(r"\*\*([^*]+)\*\*", r"\1", clean)
        clean = re.sub(r"\*([^*]+)\*", r"\1", clean)
        clean = re.sub(r"_([^_]+)_", r"\1", clean)
        clean = re.sub(r"`([^`]+)`", r"\1", clean)
        clean = re.sub(r"^[•\-\*]\s+", "", clean, flags=re.MULTILINE)
        clean = re.sub(r"[\U00010000-\U0010ffff]", "", clean)
        return re.sub(r"\s+", " ", clean).strip()

    def synthesize(self, text: str, voice_id: str = "", speed: float = 1.0, pitch: str = "mid") -> Tuple[bytes, str]:
        if not self.is_available():
            raise RuntimeError("OMNIVOICE_API_URL not configured")

        clean_text = self._normalize_text_for_speech(text)
        if not clean_text:
            return b"", "audio/wav"

        spd = max(0.7, min(1.5, float(speed or 1.0)))
        resolved_voice = getattr(Config, "OMNIVOICE_VOICE_ID", "").strip() or "default"
        has_tamil = any("\u0b80" <= ch <= "\u0bff" for ch in clean_text)
        pitch_label = "low pitch" if str(pitch).lower() == "low" else ("high pitch" if str(pitch).lower() == "high" else "moderate pitch")
        instruct = f"female, young adult, {pitch_label}" if has_tamil else f"female, young adult, {pitch_label}, indian accent"
        payload = {
            "model": self.model,
            "input": clean_text,
            "voice": resolved_voice,
            "language": "ta" if has_tamil else "en",
            "speed": spd,
            "response_format": "wav",
        }
        if self.model == "omnivoice":
            payload["instruct"] = instruct

        resp = requests.post(
            f"{self.api_url}/v1/audio/speech",
            json=payload,
            headers={"Content-Type": "application/json"},
            timeout=15.0,
        )
        if resp.status_code == 200 and resp.content:
            mime = resp.headers.get("Content-Type", "audio/wav").split(";")[0].strip() or "audio/wav"
            return resp.content, mime
        raise RuntimeError(f"OmniVoice synthesis error {resp.status_code}: {resp.text}")


class TTSAdapter:
    """
    2-Tier TTS Orchestrator:
    1. Check SQLite tts_cache
    2. Primary: OmniVoice (OMNIVOICE_API_URL)
    3. Ultimate Fallback: Browser Web Speech API
    """

    def __init__(self):
        self.omnivoice = OmniVoiceProvider()
        self.cancelled_sessions = set()

    def get_provider(self, name: str) -> BaseTTSProvider:
        return self.omnivoice

    def cancel_stream(self, session_id: str):
        if session_id:
            self.cancelled_sessions.add(session_id)

    def compute_cache_key(self, text: str, preset_key: str, speed: float, pitch: str) -> str:
        raw = f"{text.strip()}|{preset_key}|{speed:.2f}|{pitch}"
        return hashlib.sha256(raw.encode("utf-8")).hexdigest()

    def synthesize_bytes(
        self,
        text: str,
        preset_key: str = "maya_young",
        speed: float = 1.0,
        pitch: str = "mid",
        session_id: str = None,
    ) -> Tuple[bytes, str, str]:
        text = str(text or "").strip()
        if not text:
            return b"", "audio/wav", "empty"

        cache_key = self.compute_cache_key(text, preset_key, speed, pitch)
        cached = get_tts_cached_audio(cache_key)
        if cached and cached.get("audio_blob"):
            return cached["audio_blob"], cached.get("mime_type", "audio/wav"), "cache"

        preset_info = Config.VOICE_PRESETS.get(preset_key) or Config.VOICE_PRESETS.get("maya_local") or Config.VOICE_PRESETS.get("maya_young")
        preferred_provider = preset_info.get("provider", "browser")
        voice_id = preset_info.get("voice_id") or ""

        if preferred_provider == "browser" or not self.omnivoice.is_available():
            return b"", "audio/wav", "fallback_browser"

        try:
            audio_bytes, mime = self.omnivoice.synthesize(text, voice_id, speed, pitch)
            save_tts_cached_audio(cache_key, audio_bytes, mime)
            return audio_bytes, mime, "omnivoice"
        except Exception as e:
            print(f"[TTSAdapter] OmniVoice failed, falling back to browser: {e}")
            return b"", "audio/wav", "fallback_browser"

    def synthesize_stream(
        self,
        text: str,
        preset_key: str = "maya_young",
        speed: float = 1.0,
        pitch: str = "mid",
        session_id: str = None,
    ) -> Generator[bytes, None, None]:
        if session_id and session_id in self.cancelled_sessions:
            self.cancelled_sessions.discard(session_id)

        audio_bytes, _, _ = self.synthesize_bytes(text, preset_key, speed, pitch, session_id)
        if not audio_bytes:
            return

        chunk_size = 4096
        for i in range(0, len(audio_bytes), chunk_size):
            if session_id and session_id in self.cancelled_sessions:
                self.cancelled_sessions.discard(session_id)
                break
            yield audio_bytes[i:i + chunk_size]

    def list_voices(self) -> List[Dict[str, Any]]:
        db_presets = get_voice_presets()
        if db_presets:
            return db_presets
        return [{"key": k, **v} for k, v in Config.VOICE_PRESETS.items()]


tts_service = TTSAdapter()
