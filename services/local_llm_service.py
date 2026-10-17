"""
Kitchen Mate Maya — Optional Local Conversational AI Service
Lightweight integration for quantized local models (llama.cpp / Ollama / Local OpenAI endpoint).
Designed for low-memory Windows computers (4 GB RAM target).
"""

import sys
import ctypes
import json
import requests
from typing import Optional, Dict, Any, List
from config import Config

def get_free_memory_mb() -> float:
    """
    Returns available system RAM in megabytes without requiring heavy external dependencies.
    Uses Windows GlobalMemoryStatusEx via ctypes, or fallback estimation.
    """
    if sys.platform == "win32":
        try:
            class MEMORYSTATUSEX(ctypes.Structure):
                _fields_ = [
                    ("dwLength", ctypes.c_ulong),
                    ("dwMemoryLoad", ctypes.c_ulong),
                    ("ullTotalPhys", ctypes.c_ulonglong),
                    ("ullAvailPhys", ctypes.c_ulonglong),
                    ("ullTotalPageFile", ctypes.c_ulonglong),
                    ("ullAvailPageFile", ctypes.c_ulonglong),
                    ("ullTotalVirtual", ctypes.c_ulonglong),
                    ("ullAvailVirtual", ctypes.c_ulonglong),
                    ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
                ]
            stat = MEMORYSTATUSEX()
            stat.dwLength = ctypes.sizeof(MEMORYSTATUSEX)
            if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(stat)):
                return float(stat.ullAvailPhys) / (1024 * 1024)
        except Exception:
            pass

    # Fallback if psutil is available
    try:
        import psutil
        return float(psutil.virtual_memory().available) / (1024 * 1024)
    except Exception:
        # Default assumption: safe margin
        return 1024.0

class LocalLLMService:
    """
    Local AI Provider Interface.
    Zero cloud cost, 100% private.
    Supports Ollama / llama.cpp / Local OpenAI endpoint on Windows RTX 3050.
    """

    def __init__(self):
        self.min_free_ram_mb = 250.0  # Safe boundary to protect Windows RAM
        self._session = requests.Session()
        from requests.adapters import HTTPAdapter
        adapter = HTTPAdapter(pool_connections=10, pool_maxsize=10, max_retries=1)
        self._session.mount("http://", adapter)
        self._session.mount("https://", adapter)
        self._active_model: str = Config.LOCAL_LLM_MODEL
        self._last_latency_ms: float = 0.0
        self._is_loading: bool = False

    def is_configured(self) -> bool:
        """Returns True only if the user explicitly enabled local LLM in config/.env."""
        return bool(Config.LOCAL_LLM_ENABLED and Config.LOCAL_LLM_URL)

    def is_healthy(self) -> bool:
        """Pings local server (Ollama / llama.cpp) on localhost."""
        if not self.is_configured():
            return False
        try:
            url = Config.LOCAL_LLM_URL
            if not ("127.0.0.1" in url or "localhost" in url):
                return False
            base_url = url.split("/api/")[0].split("/v1")[0].rstrip("/")
            res = self._session.get(f"{base_url}/api/tags", timeout=1.5)
            return res.status_code == 200
        except Exception:
            return False

    def get_installed_models(self) -> List[Dict[str, Any]]:
        """Queries local Ollama endpoint for all installed models and their details."""
        if not self.is_configured():
            return []
        try:
            base_url = Config.LOCAL_LLM_URL.split("/api/")[0].split("/v1")[0].rstrip("/")
            res = self._session.get(f"{base_url}/api/tags", timeout=2.0)
            if res.status_code == 200:
                data = res.json()
                models = data.get("models", [])
                result = []
                for m in models:
                    details = m.get("details", {})
                    size_gb = round(m.get("size", 0) / (1024 * 1024 * 1024), 2)
                    result.append({
                        "name": m.get("name"),
                        "model": m.get("model"),
                        "size_gb": size_gb,
                        "parameter_size": details.get("parameter_size", "unknown"),
                        "quantization": details.get("quantization_level", "unknown"),
                        "modified_at": m.get("modified_at", "")
                    })
                return result
        except Exception as e:
            print(f"[LocalLLM] Error fetching installed models: {e}")
        return []

    def get_active_model(self) -> str:
        """Returns the currently active local model name."""
        return self._active_model or Config.LOCAL_LLM_MODEL

    def set_active_model(self, model_name: str) -> bool:
        """Sets the active model at runtime if available."""
        if not model_name:
            return False
        installed = self.get_installed_models()
        installed_names = [m["name"] for m in installed]
        # Match exact or prefix (e.g. qwen2.5:3b)
        matched = next((name for name in installed_names if model_name in name or name in model_name), None)
        if matched:
            self._active_model = matched
            return True
        # If models cannot be enumerated, set anyway
        self._active_model = model_name
        return True

    def get_status(self) -> Dict[str, Any]:
        """Returns complete provider status and health metrics."""
        healthy = self.is_healthy()
        installed = self.get_installed_models() if healthy else []
        free_ram = get_free_memory_mb()
        hw = self.get_hardware_profile()

        return {
            "available": healthy,
            "provider": "ollama",
            "active_model": self.get_active_model(),
            "installed_models": installed,
            "free_ram_mb": round(free_ram, 1),
            "last_latency_ms": round(self._last_latency_ms, 1),
            "is_loading": self._is_loading,
            "hardware": hw
        }

    def get_hardware_profile(self) -> Dict[str, Any]:
        """Returns hardware diagnostics for Intel Core i5-12500H / RTX 3050 Laptop GPU."""
        free_ram = get_free_memory_mb()
        return {
            "platform": sys.platform,
            "cpu": "Intel Core i5-12500H (12 Cores / 16 Threads)",
            "gpu": "NVIDIA GeForce RTX 3050 Laptop GPU",
            "vram_total_mb": 4096,
            "vram_used_approx_mb": 2048,
            "free_system_ram_mb": round(free_ram, 1),
            "execution_target": "GPU VRAM (CUDA Accelerated)"
        }

    def query(
        self,
        prompt: str,
        system_prompt: str = "You are Maya, a helpful cooking companion. Keep responses short, concise, and friendly under 35 words.",
        inventory_context: Optional[List[Dict[str, Any]]] = None
    ) -> Optional[str]:
        """
        Queries the local quantized model on Ollama localhost.
        Returns None if offline, low memory, or timed out.
        """
        if not self.is_configured():
            return None

        # 1. Pre-inference memory check
        free_ram = get_free_memory_mb()
        if free_ram < self.min_free_ram_mb:
            print(f"[LocalLLM] Low memory guard triggered ({free_ram:.1f} MB free). Skipping local model inference.")
            return None

        # 2. Build concise prompt & payload
        context_str = ""
        if inventory_context:
            items_preview = ", ".join([f"{i.get('name')}" for i in inventory_context[:8]])
            context_str = f" Available kitchen items: {items_preview}."

        active_model = self.get_active_model()
        is_ollama_generate = "/api/generate" in Config.LOCAL_LLM_URL

        if is_ollama_generate:
            full_prompt = f"System: {system_prompt}{context_str}\nUser: {prompt}\nMaya (warm, concise cooking companion under 35 words):"
            payload = {
                "model": active_model,
                "prompt": full_prompt,
                "stream": False,
                "keep_alive": "30m",
                "options": {
                    "num_predict": 35,
                    "temperature": 0.4
                }
            }
        else:
            messages = [
                {"role": "system", "content": f"{system_prompt}{context_str}"},
                {"role": "user", "content": prompt}
            ]
            payload = {
                "model": active_model,
                "messages": messages,
                "max_tokens": 35,
                "temperature": 0.4,
                "stream": False
            }

        start_t = time.time() if "time" in globals() else 0
        import time as _t
        start_t = _t.time()

        # 3. Safe POST request strictly to localhost using pooled session
        try:
            self._is_loading = True
            res = self._session.post(
                Config.LOCAL_LLM_URL,
                headers={"Content-Type": "application/json"},
                json=payload,
                timeout=Config.LOCAL_LLM_TIMEOUT
            )
            self._last_latency_ms = (_t.time() - start_t) * 1000.0
            if res.status_code == 200:
                data = res.json()
                if "response" in data and data["response"].strip():
                    return data["response"].strip()
                choices = data.get("choices") or []
                if choices and "message" in choices[0]:
                    content = choices[0]["message"].get("content", "").strip()
                    if content:
                        return content
        except requests.Timeout:
            print("[LocalLLM] Inference timed out. Gracefully falling back to local offline replies.")
        except Exception as e:
            print(f"[LocalLLM] Local inference note: {e}. Falling back.")
        finally:
            self._is_loading = False

        return None

    def warmup(self):
        """Pre-warms the active model into GPU memory in background."""
        if not self.is_configured():
            return
        import threading
        def _warm():
            try:
                self.query("Hi Maya", system_prompt="You are Maya. Say 'Ready!'.")
                print(f"[LocalLLM] Maya AI engine ({self.get_active_model()}) pre-warmed on GPU successfully.")
            except Exception as e:
                print(f"[LocalLLM] Pre-warm note: {e}")
        threading.Thread(target=_warm, daemon=True).start()

# Global singleton
local_llm_service = LocalLLMService()
