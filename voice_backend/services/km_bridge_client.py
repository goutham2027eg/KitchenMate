"""
External integration adapter connecting the preserved Python Maya Voice Engine
to the Kitchen Mate v2 Node.js Express core (/internal/km-bridge/*).
"""

import os
from typing import Any, Dict, Optional
import requests
from requests.adapters import HTTPAdapter
from config import Config


class KMBridgeClient:
    """Thread-safe HTTP bridge to the Node.js Kitchen Mate v2 application."""

    def __init__(self):
        self._session = requests.Session()
        adapter = HTTPAdapter(pool_connections=16, pool_maxsize=16, max_retries=1)
        self._session.mount("http://", adapter)
        self._session.mount("https://", adapter)

    def _base_url(self) -> str:
        return (os.environ.get("KM_BRIDGE_URL") or getattr(Config, "KM_BRIDGE_URL", "") or "").strip().rstrip("/")

    def _secret(self) -> str:
        return (os.environ.get("KM_INTERNAL_SECRET") or getattr(Config, "KM_INTERNAL_SECRET", "") or "").strip()

    def is_enabled(self) -> bool:
        return bool(self._base_url())

    def _headers(self, session_id: Optional[str] = None) -> Dict[str, str]:
        headers = {"Content-Type": "application/json"}
        secret = self._secret()
        if secret:
            headers["X-KM-Internal-Secret"] = secret
        if session_id:
            headers["X-KM-Session-Id"] = str(session_id)
        return headers

    def get(self, path: str, session_id: str, params: Optional[Dict[str, Any]] = None, timeout: float = 4.0) -> Optional[Any]:
        base = self._base_url()
        if not base:
            return None
        try:
            resp = self._session.get(
                f"{base}{path}",
                headers=self._headers(session_id),
                params=params or {},
                timeout=timeout,
            )
            if resp.status_code < 400:
                return resp.json()
        except Exception as err:
            print(f"[KMBridge] GET {path} error: {err}")
        return None

    def post(self, path: str, session_id: str, payload: Optional[Dict[str, Any]] = None, timeout: float = 5.0) -> Optional[Any]:
        base = self._base_url()
        if not base:
            return None
        try:
            resp = self._session.post(
                f"{base}{path}",
                headers=self._headers(session_id),
                json=payload or {},
                timeout=timeout,
            )
            if resp.status_code < 400:
                return resp.json()
        except Exception as err:
            print(f"[KMBridge] POST {path} error: {err}")
        return None


km_bridge_client = KMBridgeClient()
