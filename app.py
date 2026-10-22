import os
import uuid
import hmac
from flask import Flask, render_template, session, jsonify, request, send_from_directory, redirect
from flask_sock import Sock
from config import Config
from database import init_db, ensure_user_session, get_db_connection, get_cart_items, get_cart_settings
from services.scheduler_service import scheduler_service

from routes.chat import chat_bp
from routes.voice import voice_bp
from routes.kitchen import kitchen_bp
from routes.recipes import recipes_bp
from routes.scan import scan_bp
from routes.events import events_bp
from routes.settings import settings_bp
from routes.products import products_bp
from routes.cart import cart_bp
from routes.insights import insights_bp

def create_app():
    """Application factory for Kitchen Mate v2."""
    app = Flask(__name__, template_folder="templates", static_folder="static")
    app.config.from_object(Config)

    # Initialize SQLite Database & Seed Data
    init_db()

    # Register API Blueprints
    app.register_blueprint(chat_bp)
    app.register_blueprint(voice_bp)
    app.register_blueprint(kitchen_bp)
    app.register_blueprint(recipes_bp)
    app.register_blueprint(scan_bp)
    app.register_blueprint(events_bp)
    app.register_blueprint(settings_bp)
    app.register_blueprint(products_bp)
    app.register_blueprint(cart_bp)
    app.register_blueprint(insights_bp)

    # Start background scheduler for expiry tracking
    scheduler_service.start()

    @app.before_request
    def check_and_assign_session():
        """Ensures every visitor has a unique, secure cookie-based session ID & CSRF token."""
        if "session_id" not in session:
            session["session_id"] = f"km_{uuid.uuid4().hex[:16]}"
            session.permanent = True
        if "csrf_token" not in session:
            session["csrf_token"] = uuid.uuid4().hex

        # Ensure user profile exists in database
        ensure_user_session(session["session_id"])

        # Phase 19: CSRF protection on state-changing requests
        if request.method in ["POST", "PUT", "PATCH", "DELETE"]:
            if request.path.startswith(("/api/jarvis", "/api/events", "/api/food-rescue")):
                return None
            csrf_required = (not app.config.get("TESTING")) or app.config.get("ENABLE_CSRF", False)
            if csrf_required:
                client_token = (
                    request.headers.get("X-CSRFToken") or 
                    request.headers.get("X-CSRF-Token") or 
                    request.form.get("csrf_token") or
                    (request.is_json and (request.get_json(silent=True) or {}).get("csrf_token"))
                )
                session_token = session.get("csrf_token")

                if client_token and session_token and hmac.compare_digest(str(client_token), str(session_token)):
                    pass  # Token valid
                else:
                    return jsonify({"error": "CSRF token missing or invalid"}), 400

    @app.context_processor
    def inject_global_data():
        session_id = session.get("session_id")
        cart_count = 0
        if session_id:
            try:
                conn = get_db_connection()
                cur = conn.cursor()
                cur.execute("SELECT COUNT(*) FROM shopping_list WHERE session_id = ? AND is_checked = 0", (session_id,))
                row = cur.fetchone()
                cart_count = row[0] if row else 0
                conn.close()
            except Exception:
                cart_count = 0
        return dict(
            csrf_token=session.get("csrf_token", ""),
            cart_count=cart_count
        )

    # Favicon Endpoint
    @app.route("/favicon.ico")
    def favicon():
        return send_from_directory(os.path.join(app.root_path, "static", "img"), "maya.svg", mimetype="image/svg+xml")

    # Health Check Endpoint
    @app.route("/health", methods=["GET"])
    def health_check():
        return jsonify({
            "status": "ok",
            "app": "Kitchen Mate v2",
            "version": "2.0.0",
            "tagline": "Smart Food Safety + Expiry Pantry Manager"
        })

    # Frontend Page Routes (Core Kitchen Sections)
    @app.route("/")
    @app.route("/kitchen")
    def kitchen_view():
        session_id = session.get("session_id")
        user = ensure_user_session(session_id)
        return render_template("kitchen.html", active_page="kitchen", user=user)

    @app.route("/assistant")
    def assistant_view():
        session_id = session.get("session_id")
        user = ensure_user_session(session_id)
        return render_template("assistant.html", active_page="assistant", user=user)

    @app.route("/use-first")
    def use_first_view():
        session_id = session.get("session_id")
        user = ensure_user_session(session_id)
        return render_template("use_first.html", active_page="use_first", user=user)

    @app.route("/food-rescue")
    def food_rescue_view():
        session_id = session.get("session_id")
        user = ensure_user_session(session_id)
        return render_template("food_rescue.html", active_page="food_rescue", user=user)

    @app.route("/cart")
    def cart_view():
        session_id = session.get("session_id")
        user = ensure_user_session(session_id)
        try:
            from services.replenishment_service import replenishment_service
            replenishment_service.check_and_add_expiry_replacements(session_id)
            items = get_cart_items(session_id)
            budget = replenishment_service.get_budget_summary(session_id)
            settings = get_cart_settings(session_id)
        except Exception:
            items, budget, settings = [], {}, {}
        return render_template(
            "cart.html",
            active_page="cart",
            user=user,
            cart_items=items,
            budget=budget,
            cart_settings=settings
        )

    @app.route("/settings")
    def settings_view():
        session_id = session.get("session_id")
        user = ensure_user_session(session_id)
        return render_template("settings.html", active_page="settings", user=user)

    # Family Recipe Vault Pages
    @app.route("/recipes")
    def recipes_view():
        session_id = session.get("session_id")
        user = ensure_user_session(session_id)
        return render_template("recipes.html", active_page="recipes", user=user)

    @app.route("/recipe/record")
    def recipe_record_view():
        session_id = session.get("session_id")
        user = ensure_user_session(session_id)
        return render_template("recipe_record.html", active_page="recipes", user=user)

    @app.route("/recipe/<int:recipe_id>")
    def recipe_detail_view(recipe_id):
        session_id = session.get("session_id")
        user = ensure_user_session(session_id)
        return render_template("recipe_detail.html", active_page="recipes", user=user, recipe_id=recipe_id)

    @app.errorhandler(404)
    def page_not_found(e):
        return render_template("kitchen.html", active_page="kitchen", user=ensure_user_session(session.get("session_id"))), 404

    return app

app = create_app()

if __name__ == "__main__":
    app.run(host="0.0.0.0", port=5000, debug=Config.DEBUG, threaded=True)
