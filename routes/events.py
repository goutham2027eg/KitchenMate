import time
import json
from flask import Blueprint, Response, session, stream_with_context, jsonify
from services.event_manager import event_manager
from services.inventory_service import inventory_service

events_bp = Blueprint("events_bp", __name__)

@events_bp.route("/api/events")
def sse_stream():
    """
    Server-Sent Events endpoint for real-time multi-tab synchronization,
    instant inventory updates, notifications, and expiry alerts.
    """
    session_id = session.get("session_id")
    if not session_id:
        return Response("Session required", status=400)

    def event_generator():
        client_queue = event_manager.subscribe(session_id)
        # Send initial connected handshake event
        init_payload = {
            "event": "connected",
            "data": {"session_id": session_id, "status": "active"},
            "timestamp": int(time.time())
        }
        yield f"event: connected\ndata: {json.dumps(init_payload)}\n\n"

        # Check and yield active expiry alert immediately on connect (top alert only to prevent burst spam)
        try:
            alerts = inventory_service.get_active_expiry_alerts(session_id)
            if alerts:
                alert_payload = {
                    "event": "expiry.alert",
                    "data": alerts[0],
                    "timestamp": int(time.time())
                }
                yield f"event: expiry.alert\ndata: {json.dumps(alert_payload)}\n\n"
        except Exception as e:
            print(f"[SSE] Initial expiry alert notice: {e}")

        try:
            while True:
                try:
                    # Wait up to 15 seconds for a message
                    msg = client_queue.get(timeout=15.0)
                    yield msg
                except Exception:
                    # Heartbeat comment to keep connection alive
                    yield f": heartbeat {int(time.time())}\n\n"
        except GeneratorExit:
            event_manager.unsubscribe(session_id, client_queue)
        except Exception as e:
            print(f"[SSE] Stream exception for session {session_id}: {e}")
            event_manager.unsubscribe(session_id, client_queue)

    response = Response(stream_with_context(event_generator()), mimetype="text/event-stream")
    response.headers["Cache-Control"] = "no-cache, no-transform"
    response.headers["X-Accel-Buffering"] = "no"
    response.headers["Connection"] = "keep-alive"
    return response

@events_bp.route("/api/expiry/alerts", methods=["GET"])
def get_active_expiry_alerts_api():
    """Returns active expiry alerts for the current session."""
    session_id = session.get("session_id")
    if not session_id:
        return jsonify([])
    alerts = inventory_service.get_active_expiry_alerts(session_id)
    return jsonify(alerts)

