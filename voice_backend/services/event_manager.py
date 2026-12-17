import queue
import json
import threading
import time
from typing import Dict, List

class EventManager:
    """
    Thread-safe SSE Event Manager.
    Maintains subscriber queues per session_id to enable multi-tab synchronization,
    live inventory updates, real-time voice/chat events, and automated expiry alerts.
    """
    def __init__(self):
        self._lock = threading.Lock()
        # session_id -> list of queue.Queue objects (one queue per active client connection/tab)
        self._subscribers: Dict[str, List[queue.Queue]] = {}

    def subscribe(self, session_id: str) -> queue.Queue:
        """Subscribes a new connection queue for the given session_id."""
        q = queue.Queue(maxsize=100)
        with self._lock:
            if session_id not in self._subscribers:
                self._subscribers[session_id] = []
            self._subscribers[session_id].append(q)
        return q

    def unsubscribe(self, session_id: str, q: queue.Queue):
        """Unsubscribes and removes a connection queue for the given session_id."""
        with self._lock:
            if session_id in self._subscribers:
                if q in self._subscribers[session_id]:
                    self._subscribers[session_id].remove(q)
                if not self._subscribers[session_id]:
                    del self._subscribers[session_id]

    def broadcast_to_session(self, session_id: str, event_type: str, data: dict):
        """Publishes an event to all active SSE connections for a specific user session."""
        payload = {
            "event": event_type,
            "data": data,
            "timestamp": int(time.time())
        }
        raw_msg = f"event: {event_type}\ndata: {json.dumps(payload)}\n\n"
        
        with self._lock:
            queues = list(self._subscribers.get(session_id, []))

        for q in queues:
            try:
                q.put_nowait(raw_msg)
            except queue.Full:
                pass  # Drop if consumer is stuck

        try:
            from services.km_bridge_client import km_bridge_client
            if km_bridge_client.is_enabled():
                km_bridge_client.post(
                    "/internal/km-bridge/emit-event",
                    session_id,
                    {"event_type": event_type, "data": data},
                    timeout=1.5,
                )
        except Exception:
            pass

    def broadcast_all(self, event_type: str, data: dict):
        """Publishes an event to all connected sessions globally."""
        with self._lock:
            sessions = list(self._subscribers.keys())
        for session_id in sessions:
            self.broadcast_to_session(session_id, event_type, data)

    def has_subscribers(self, session_id: str) -> bool:
        """Returns True if there is at least one active connection for the session."""
        with self._lock:
            return bool(self._subscribers.get(session_id))

    def active_connections_count(self) -> int:
        with self._lock:
            return sum(len(qs) for qs in self._subscribers.values())

# Global singleton instance
event_manager = EventManager()
