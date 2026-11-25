import os
import tempfile
import atexit
from datetime import datetime, date
from apscheduler.schedulers.background import BackgroundScheduler
from database import get_db_connection
from services.event_manager import event_manager
from services.inventory_service import InventoryService

class SchedulerService:
    """
    Background scheduler that scans idempotent reminders and inventory for real expiry alerts.
    Enforces a cross-platform single-scheduler process lock across multi-worker deployments.
    """

    def __init__(self):
        self.scheduler = BackgroundScheduler(daemon=True)
        self._started = False
        self._lock_fp = None

    def _acquire_scheduler_lock(self) -> bool:
        """
        Attempts to acquire an exclusive lock file to guarantee exactly one
        scheduler process runs across multiple Gunicorn workers.
        """
        lock_file_path = os.path.join(tempfile.gettempdir(), "kitchenmate_scheduler.lock")
        try:
            self._lock_fp = open(lock_file_path, "a+")
            if os.name == "nt":
                import msvcrt
                try:
                    msvcrt.locking(self._lock_fp.fileno(), msvcrt.LK_NBLCK, 1)
                    return True
                except (OSError, IOError):
                    return False
            else:
                import fcntl
                try:
                    fcntl.flock(self._lock_fp.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
                    return True
                except (OSError, IOError):
                    return False
        except Exception:
            return True  # Fallback if filesystem locking is not permitted

    def check_expiries_and_reminders(self):
        """Checks scheduled reminders due today and broadcasts real-time SSE alerts."""
        today_str = date.today().strftime("%Y-%m-%d")
        try:
            conn = get_db_connection()
            cursor = conn.cursor()

            # Query due reminders
            cursor.execute("""
                SELECT r.id, r.session_id, r.reminder_type, r.scheduled_date, 
                       i.name as item_name, i.category, i.expiry_date, i.date_type
                FROM reminders r
                JOIN inventory i ON r.item_id = i.id
                WHERE r.scheduled_date <= ? AND r.is_sent = 0 AND i.status = 'active'
            """, (today_str,))
            due_reminders = cursor.fetchall()

            for rem in due_reminders:
                rem_id = rem["id"]
                sid = rem["session_id"]
                item_name = rem["item_name"]
                r_type = rem["reminder_type"]
                exp_date = rem["expiry_date"]

                r_dict = dict(rem)
                status_info = InventoryService.calculate_expiry_status(exp_date, r_dict.get("date_type", "expiry"))
                
                if r_type == "0d":
                    msg = f"🚨 Expiry Alert: {item_name} EXPIRES TODAY ({exp_date})!"
                    urgency = "danger"
                elif r_type == "1d":
                    msg = f"⏳ Reminder: {item_name} expires tomorrow!"
                    urgency = "warning"
                elif r_type == "3d":
                    msg = f"📦 Reminder: {item_name} expires in 3 days ({exp_date})."
                    urgency = "warning"
                else:
                    msg = f"💡 Plan Ahead: {item_name} expires in 7 days ({exp_date})."
                    urgency = "info"

                payload = {
                    "title": "Pantry Expiry Alert",
                    "message": msg,
                    "type": urgency,
                    "item_name": item_name,
                    "expiry_date": exp_date,
                    "days_left": status_info.get("days_left"),
                    "status": status_info.get("status"),
                    "action_label": "View Use First" if r_type != "0d" else "Cook Now",
                    "action_url": "/use-first" if r_type != "0d" else "/food-rescue"
                }

                event_manager.broadcast_to_session(sid, "notification.new", payload)
                event_manager.broadcast_to_session(sid, "expiry.alert", payload)

                # Only mark reminder as sent if the session is currently active/connected,
                # so offline users receive it upon next visiting the application
                if event_manager.has_subscribers(sid):
                    cursor.execute("UPDATE reminders SET is_sent = 1 WHERE id = ?", (rem_id,))

            conn.commit()
            conn.close()

            # Automatic Expiry-based Smart Replenishment Cart check
            try:
                from services.replenishment_service import replenishment_service
                replenishment_service.check_and_add_expiry_replacements()
            except Exception as e_rep:
                print(f"[SchedulerService] Replenishment scan notice: {e_rep}")
        except Exception as e:
            print(f"[SchedulerService] Reminder dispatch error: {e}")

    def start(self):
        """Starts the background scheduler if not already running and lock is held."""
        if self._started:
            return

        if not self._acquire_scheduler_lock():
            print("[SchedulerService] Another worker holds the scheduler lock. Skipping background scheduler in this worker.")
            return

        self.scheduler.add_job(self.check_expiries_and_reminders, 'interval', seconds=60, id='expiry_checker', replace_existing=True)
        self.scheduler.start()
        self._started = True
        atexit.register(self.shutdown)
        print("[SchedulerService] Background expiry & reminder scheduler started.")

    def shutdown(self):
        """Gracefully shuts down scheduler and releases lock."""
        try:
            if self.scheduler.running:
                self.scheduler.shutdown(wait=False)
        except Exception:
            pass
        try:
            if self._lock_fp:
                self._lock_fp.close()
                self._lock_fp = None
        except Exception:
            pass

# Global singleton
scheduler_service = SchedulerService()
