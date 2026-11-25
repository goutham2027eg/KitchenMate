"""
Maya AI 3.0 — Bounded Context & Action Confirmation Service
Maintains user-scoped conversation turns, entity tracking, and pending destructive action confirmations.
Strictly isolated by session_id with hard memory boundaries.
"""

import time
from typing import Dict, List, Optional, Any

# In-memory session context cache with bounds (maximum 10 turns per session)
_SESSION_CONTEXTS: Dict[str, Dict[str, Any]] = {}
MAX_TURNS_PER_SESSION = 10
ACTION_TIMEOUT_SECONDS = 120  # 2 minutes to confirm a pending action


class MayaContextService:
    """Manages conversational continuity, entity memory, and confirmation states."""

    def __init__(self, max_turns: int = MAX_TURNS_PER_SESSION):
        self.max_turns = max_turns

    def _get_or_create(self, session_id: str) -> Dict[str, Any]:
        now = time.time()
        if session_id not in _SESSION_CONTEXTS:
            _SESSION_CONTEXTS[session_id] = {
                "turns": [],
                "last_entities": [],
                "last_recipe": None,
                "pending_action": None,
                "created_at": now,
                "updated_at": now
            }
        # Check action timeout
        ctx = _SESSION_CONTEXTS[session_id]
        if ctx.get("pending_action"):
            if now - ctx["pending_action"].get("timestamp", 0) > ACTION_TIMEOUT_SECONDS:
                ctx["pending_action"] = None
        return ctx

    def set_last_recipe(self, session_id: str, recipe: Dict[str, Any]) -> None:
        if not session_id:
            return
        ctx = self._get_or_create(session_id)
        ctx["last_recipe"] = recipe
        ctx["updated_at"] = time.time()

    def get_last_recipe(self, session_id: str) -> Optional[Dict[str, Any]]:
        if not session_id or session_id not in _SESSION_CONTEXTS:
            return None
        return _SESSION_CONTEXTS[session_id].get("last_recipe")

    def add_turn(
        self,
        session_id: str,
        user_text: str,
        assistant_text: str,
        intent: Optional[str] = None,
        entities: Optional[List[str]] = None
    ) -> None:
        """Records a completed conversation turn with bounded capacity."""
        if not session_id:
            return
        ctx = self._get_or_create(session_id)
        now = time.time()
        turn = {
            "user": user_text,
            "assistant": assistant_text,
            "intent": intent,
            "entities": entities or [],
            "timestamp": now
        }
        ctx["turns"].append(turn)
        if len(ctx["turns"]) > self.max_turns:
            ctx["turns"] = ctx["turns"][-self.max_turns:]
        
        if entities:
            ctx["last_entities"] = entities
        ctx["updated_at"] = now

    def get_history(self, session_id: str) -> List[Dict[str, Any]]:
        """Returns recent conversation history for the session."""
        if not session_id or session_id not in _SESSION_CONTEXTS:
            return []
        return _SESSION_CONTEXTS[session_id].get("turns", [])

    def get_last_entities(self, session_id: str) -> List[str]:
        """Returns the most recently discussed entities (e.g. product names)."""
        if not session_id or session_id not in _SESSION_CONTEXTS:
            return []
        return _SESSION_CONTEXTS[session_id].get("last_entities", [])

    def set_last_entities(self, session_id: str, entities: List[str]) -> None:
        if not session_id:
            return
        ctx = self._get_or_create(session_id)
        ctx["last_entities"] = entities
        ctx["updated_at"] = time.time()

    def set_pending_action(
        self,
        session_id: str,
        action_type: str,
        params: Dict[str, Any],
        prompt: str,
        language: str = "en"
    ) -> None:
        """Sets a sensitive action requiring explicit user confirmation."""
        if not session_id:
            return
        ctx = self._get_or_create(session_id)
        ctx["pending_action"] = {
            "action_type": action_type,
            "params": params,
            "prompt": prompt,
            "language": language,
            "timestamp": time.time()
        }
        ctx["updated_at"] = time.time()

    def get_pending_action(self, session_id: str) -> Optional[Dict[str, Any]]:
        """Retrieves active pending action if not expired."""
        if not session_id or session_id not in _SESSION_CONTEXTS:
            return None
        ctx = _SESSION_CONTEXTS[session_id]
        pending = ctx.get("pending_action")
        if not pending:
            return None
        if time.time() - pending.get("timestamp", 0) > ACTION_TIMEOUT_SECONDS:
            ctx["pending_action"] = None
            return None
        return pending

    def clear_pending_action(self, session_id: str) -> None:
        """Clears the pending action for a session."""
        if session_id in _SESSION_CONTEXTS:
            _SESSION_CONTEXTS[session_id]["pending_action"] = None
            _SESSION_CONTEXTS[session_id]["updated_at"] = time.time()

    def clear_context(self, session_id: str) -> None:
        """Wipes all conversational context and entity memory for the session."""
        if session_id in _SESSION_CONTEXTS:
            _SESSION_CONTEXTS[session_id] = {
                "turns": [],
                "last_entities": [],
                "pending_action": None,
                "created_at": time.time(),
                "updated_at": time.time()
            }


# Singleton instance
maya_context_service = MayaContextService()
