"""
Kitchen Mate v2 — Advanced 3-Layer TTS Audio Service
Layer 1 (Primary): Cartesia Sonic (90ms latency, youthful 20yo Indian voices, streaming PCM/MP3)
Layer 2 (Fallback): Google Cloud TTS (Neural2 / Wavenet Indian voices)
Layer 3 (Final Fallback): Gemini Live / Local Web Speech Audio
Includes persistent audio caching in SQLite, streaming chunk synthesis, and barge-in cancellation.
"""

import os
import io
import time
import json
import hashlib
import requests
from typing import Generator, Dict, Any, Optional, Tuple, List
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
                yield data[i:i+chunk_size]


class CartesiaProvider(BaseTTSProvider):
    """
    Ultra-low latency (~90ms) expressive streaming voice model provider.
    Tailored for natural Tanglish cadence, youthful 20yo Indian female/male voices.
    """
    def __init__(self, api_key: str = None):
        super().__init__()
        self.provider_name = "cartesia"
        self.api_key = api_key or Config.CARTESIA_API_KEY
        self.api_url = "https://api.cartesia.ai/tts/bytes"
        self.model_id = "sonic-multilingual"

    def is_available(self) -> bool:
        return bool(self.api_key and len(self.api_key.strip()) > 5)

    def synthesize(self, text: str, voice_id: str, speed: float = 1.0, pitch: str = "mid") -> Tuple[bytes, str]:
        if not self.is_available():
            raise RuntimeError("Cartesia API key not configured")

        headers = {
            "X-API-Key": self.api_key,
            "Cartesia-Version": "2024-06-10",
            "Content-Type": "application/json"
        }

        # Speed mapping
        spd = max(0.7, min(1.5, float(speed or 1.0)))

        payload = {
            "model_id": self.model_id,
            "transcript": text.strip(),
            "voice": {
                "mode": "id",
                "id": voice_id or "79a125e8-cd45-4c13-8a67-188112f4dd22"
            },
            "output_format": {
                "container": "mp3",
                "sample_rate": 44100,
                "bit_rate": 128000
            },
            "language": "en"
        }

        resp = requests.post(self.api_url, headers=headers, json=payload, timeout=8.0)
        if resp.status_code == 200:
            return resp.content, "audio/mp3"
        else:
            raise RuntimeError(f"Cartesia synthesis error {resp.status_code}: {resp.text}")

    def synthesize_stream(self, text: str, voice_id: str, speed: float = 1.0, pitch: str = "mid") -> Generator[bytes, None, None]:
        if not self.is_available():
            raise RuntimeError("Cartesia API key not configured")

        headers = {
            "X-API-Key": self.api_key,
            "Cartesia-Version": "2024-06-10",
            "Content-Type": "application/json"
        }

        payload = {
            "model_id": self.model_id,
            "transcript": text.strip(),
            "voice": {
                "mode": "id",
                "id": voice_id or "79a125e8-cd45-4c13-8a67-188112f4dd22"
            },
            "output_format": {
                "container": "mp3",
                "sample_rate": 44100,
                "bit_rate": 128000
            },
            "language": "en"
        }

        resp = requests.post(self.api_url, headers=headers, json=payload, stream=True, timeout=8.0)
        if resp.status_code == 200:
            for chunk in resp.iter_content(chunk_size=4096):
                if chunk:
                    yield chunk
        else:
            raise RuntimeError(f"Cartesia streaming error {resp.status_code}: {resp.text}")


class GoogleCloudTTSProvider(BaseTTSProvider):
    """
    High-fidelity Google Cloud Text-to-Speech fallback using Indian English WaveNet/Neural2.
    """
    def __init__(self, api_key: str = None):
        super().__init__()
        self.provider_name = "google"
        self.api_key = api_key or Config.GOOGLE_TTS_API_KEY or Config.GEMINI_API_KEY
        self.api_url = f"https://texttospeech.googleapis.com/v1/text:synthesize?key={self.api_key}"

    def is_available(self) -> bool:
        return bool(self.api_key and len(self.api_key.strip()) > 5)

    def synthesize(self, text: str, voice_id: str = "en-IN-Wavenet-D", speed: float = 1.0, pitch: str = "mid") -> Tuple[bytes, str]:
        if not self.is_available():
            raise RuntimeError("Google Cloud TTS API key not configured")

        # Pitch mapping: low (-2.0), mid (0.0), high (+2.5)
        pitch_semitones = 0.0
        if pitch == "low": pitch_semitones = -2.0
        elif pitch == "high": pitch_semitones = 2.5

        # Speed mapping: 0.8 - 1.2
        speaking_rate = max(0.8, min(1.3, float(speed or 1.0)))

        # Voice selection
        vid = voice_id or "en-IN-Wavenet-D"
        ssml_gender = "FEMALE" if ("-D" in vid or "-A" in vid or "female" in vid.lower()) else "MALE"

        payload = {
            "input": {"text": text.strip()},
            "voice": {
                "languageCode": "en-IN",
                "name": vid,
                "ssmlGender": ssml_gender
            },
            "audioConfig": {
                "audioEncoding": "MP3",
                "speakingRate": speaking_rate,
                "pitch": pitch_semitones,
                "sampleRateHertz": 24000
            }
        }

        resp = requests.post(self.api_url, json=payload, headers={"Content-Type": "application/json"}, timeout=8.0)
        if resp.status_code == 200:
            import base64
            audio_b64 = resp.json().get("audioContent", "")
            return base64.b64decode(audio_b64), "audio/mp3"
        else:
            raise RuntimeError(f"Google TTS error {resp.status_code}: {resp.text}")


import re
import wave

class GeminiTTSProvider(BaseTTSProvider):
    """
    Google Gemini Text-to-Speech Provider using native Generative Language API.
    Supported models:
      - gemini-3.8-flash-lite-tts (ultra-fast, zero-cost free-tier capacity)
      - gemini-3.8-flash-tts (studio-grade high-fidelity recitation)
    Supported voice options:
      - Aoede (Maya: soft, natural, conversational female with realistic pacing and pauses)
      - Kore (firm, clear female)
      - Puck (Ravi: upbeat, energetic male)
      - Charon (calm, clear male)
    Outputs standard playable RIFF WAV (audio/wav).
    """
    def __init__(self, api_key: str = None, model: str = None):
        super().__init__()
        self.provider_name = "gemini"
        self.api_key = api_key or Config.GEMINI_API_KEY
        self.model = model or getattr(Config, "GEMINI_TTS_MODEL", "gemini-3.8-flash-lite-tts")

    def is_available(self) -> bool:
        return bool(self.api_key and len(self.api_key.strip()) > 5)

    def _normalize_text_for_speech(self, text: str) -> str:
        """Sanitizes markdown, asterisks, URLs, and excess symbols while preserving natural pauses and punctuation."""
        if not text:
            return ""
        clean = text
        # Remove URLs & HTML
        clean = re.sub(r'https?://\S+', '', clean)
        clean = re.sub(r'<[^>]*>', ' ', clean)
        # Remove Markdown formatting
        clean = re.sub(r'#{1,6}\s+', '', clean)
        clean = re.sub(r'\*\*([^*]+)\*\*', r'\1', clean)
        clean = re.sub(r'\*([^*]+)\*', r'\1', clean)
        clean = re.sub(r'_([^_]+)_', r'\1', clean)
        clean = re.sub(r'`([^`]+)`', r'\1', clean)
        clean = re.sub(r'^[•\-\*]\s+', '', clean, flags=re.MULTILINE)
        # Remove emojis
        clean = re.sub(r'[\U00010000-\U0010ffff]', '', clean)
        # Normalize whitespace while keeping commas/periods for realistic pacing
        clean = re.sub(r'\s+', ' ', clean).strip()
        return clean

    def synthesize(self, text: str, voice_id: str = "Aoede", speed: float = 1.0, pitch: str = "mid") -> Tuple[bytes, str]:
        if not self.is_available():
            raise RuntimeError("Gemini API key not configured")

        clean_text = self._normalize_text_for_speech(text)
        if not clean_text:
            return b"", "audio/wav"

        # Voice selection: Maya -> Aoede (soft, conversational female), Ravi -> Puck (upbeat male)
        vid = voice_id or "Aoede"
        vid_lower = str(vid).lower()
        if any(w in vid_lower for w in ["maya", "female", "wavenet-d", "neural2-a"]):
            vid = "Aoede"
        elif any(w in vid_lower for w in ["ravi", "male", "wavenet-b", "neural2-b"]):
            vid = "Puck"
        elif vid not in ["Aoede", "Kore", "Puck", "Charon", "Fenrir", "Phoebe", "Callirrhoe"]:
            vid = "Aoede"

        # Attempt primary model first, fallback to standard gemini-1.5-flash if needed
        models_to_try = [self.model]
        if self.model != "gemini-1.5-flash":
            models_to_try.append("gemini-1.5-flash")

        last_error = None
        for mod in models_to_try:
            url = f"https://generativelanguage.googleapis.com/v1beta/models/{mod}:generateContent?key={self.api_key}"
            payload = {
                "contents": [{"parts": [{"text": clean_text}]}],
                "generationConfig": {
                    "responseModalities": ["AUDIO"],
                    "speechConfig": {
                        "voiceConfig": {
                            "prebuiltVoiceConfig": {
                                "voiceName": vid
                            }
                        }
                    }
                }
            }

            try:
                resp = requests.post(url, json=payload, headers={"Content-Type": "application/json"}, timeout=12.0)
                if resp.status_code == 200:
                    data = resp.json()
                    candidates = data.get("candidates") or []
                    if candidates and "content" in candidates[0]:
                        parts = candidates[0]["content"].get("parts") or []
                        for part in parts:
                            inline = part.get("inlineData")
                            if inline and "data" in inline:
                                import base64
                                audio_raw = base64.b64decode(inline["data"])
                                mime_type = inline.get("mimeType", "audio/wav")

                                # Prepend standard WAV header if raw PCM
                                if not audio_raw.startswith(b"RIFF"):
                                    wav_buf = io.BytesIO()
                                    with wave.open(wav_buf, "wb") as wf:
                                        wf.setnchannels(1)
                                        wf.setsampwidth(2)
                                        wf.setframerate(24000)
                                        wf.writeframes(audio_raw)
                                    audio_raw = wav_buf.getvalue()
                                    mime_type = "audio/wav"

                                return audio_raw, mime_type
                    raise RuntimeError("No audio returned in Gemini TTS response")
                elif resp.status_code == 429:
                    last_error = RuntimeError(f"Gemini TTS quota exceeded (HTTP 429): {resp.text}")
                    continue
                else:
                    last_error = RuntimeError(f"Gemini TTS error {resp.status_code}: {resp.text}")
            except Exception as e:
                last_error = e

        raise last_error or RuntimeError("Gemini TTS synthesis failed")


# Backward compatibility alias
GeminiLiveProvider = GeminiTTSProvider


class TTSAdapter:
    """
    Smart 3-Tier TTS Orchestrator:
    1. Check SQLite tts_cache (instant response < 10ms)
    2. Primary: Gemini TTS (Natural conversational Aoede voice) or configured preset
    3. Fallback: Cartesia Sonic / Google Cloud TTS
    4. Ultimate Fallback: Browser Web Speech API
    """
    def __init__(self):
        self.cartesia = CartesiaProvider()
        self.google = GoogleCloudTTSProvider()
        self.gemini = GeminiTTSProvider()
        self.cancelled_sessions = set()

    def get_provider(self, name: str) -> BaseTTSProvider:
        if name == "cartesia":
            return self.cartesia
        elif name == "google":
            return self.google
        return self.gemini

    def cancel_stream(self, session_id: str):
        """Signals active streaming to halt immediately on user barge-in."""
        if session_id:
            self.cancelled_sessions.add(session_id)

    def compute_cache_key(self, text: str, preset_key: str, speed: float, pitch: str) -> str:
        raw = f"{text.strip()}|{preset_key}|{speed:.2f}|{pitch}"
        return hashlib.sha256(raw.encode("utf-8")).hexdigest()

    def synthesize_bytes(self, text: str, preset_key: str = "maya_young", 
                         speed: float = 1.0, pitch: str = "mid", 
                         session_id: str = None) -> Tuple[bytes, str, str]:
        """
        Synthesizes speech audio bytes with automatic caching & 3-tier fallback.
        Returns: (audio_bytes, mime_type, provider_used)
        """
        text = str(text or "").strip()
        if not text:
            return b"", "audio/wav", "empty"

        cache_key = self.compute_cache_key(text, preset_key, speed, pitch)
        
        # 1. Check persistent SQLite cache
        cached = get_tts_cached_audio(cache_key)
        if cached and cached.get("audio_blob"):
            return cached["audio_blob"], cached.get("mime_type", "audio/wav"), "cache"

        # Resolve preset configuration
        preset_info = Config.VOICE_PRESETS.get(preset_key) or Config.VOICE_PRESETS.get("maya_local") or Config.VOICE_PRESETS.get("maya_young")
        preferred_provider = preset_info.get("provider", "browser")
        voice_id = preset_info.get("voice_id")
        fallback_provider = preset_info.get("fallback_provider", "browser")
        fallback_voice_id = preset_info.get("fallback_voice_id", "auto")

        # Fast local return: if provider is browser, or if no remote API keys are configured
        if preferred_provider == "browser" or not (self.cartesia.is_available() or self.google.is_available() or self.gemini.is_available()):
            return b"", "audio/wav", "fallback_browser"

        # 2a. If preferred is Cartesia and available (or mocked)
        if preferred_provider == "cartesia" and self.cartesia.is_available():
            try:
                audio_bytes, mime = self.cartesia.synthesize(text, voice_id, speed, pitch)
                save_tts_cached_audio(cache_key, audio_bytes, mime)
                return audio_bytes, mime, "cartesia"
            except Exception as e:
                print(f"[TTSAdapter] Cartesia failed, falling back: {e}")

        # 2b. If preferred is Gemini and available
        if preferred_provider == "gemini" and self.gemini.is_available():
            try:
                audio_bytes, mime = self.gemini.synthesize(text, voice_id, speed, pitch)
                save_tts_cached_audio(cache_key, audio_bytes, mime)
                return audio_bytes, mime, "gemini"
            except Exception as e:
                print(f"[TTSAdapter] Gemini TTS failed, falling back: {e}")

        # 3. Try Google Cloud TTS fallback if available
        if self.google.is_available():
            try:
                audio_bytes, mime = self.google.synthesize(text, fallback_voice_id, speed, pitch)
                save_tts_cached_audio(cache_key, audio_bytes, mime)
                return audio_bytes, mime, "google"
            except Exception as e:
                print(f"[TTSAdapter] Google TTS failed, falling back: {e}")

        # 4. Try Gemini if not already attempted and available
        if preferred_provider != "gemini" and self.gemini.is_available():
            try:
                g_voice = "Aoede" if "maya" in preset_key.lower() else "Puck"
                audio_bytes, mime = self.gemini.synthesize(text, g_voice, speed, pitch)
                save_tts_cached_audio(cache_key, audio_bytes, mime)
                return audio_bytes, mime, "gemini"
            except Exception as e:
                print(f"[TTSAdapter] Gemini fallback failed: {e}")

        # 5. Fallback indicator when all providers fail or quota exhausted
        return b"", "audio/wav", "fallback_browser"

    def synthesize_stream(self, text: str, preset_key: str = "maya_young", 
                          speed: float = 1.0, pitch: str = "mid", 
                          session_id: str = None) -> Generator[bytes, None, None]:
        """
        Yields streaming audio chunks with barge-in interruption checks.
        """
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
            yield audio_bytes[i:i+chunk_size]

    def list_voices(self) -> List[Dict[str, Any]]:
        """Returns catalog of all configured voice presets with metadata."""
        db_presets = get_voice_presets()
        if db_presets:
            return db_presets
        return [
            {"key": k, **v} for k, v in Config.VOICE_PRESETS.items()
        ]


# Global singleton instance
tts_service = TTSAdapter()
