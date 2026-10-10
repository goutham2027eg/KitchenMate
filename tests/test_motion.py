import pytest
import os
from config import Config
from app import create_app
from database import init_db

@pytest.fixture
def client():
    test_db_path = os.path.abspath("test_motion_km.db")
    Config.DATABASE_PATH = test_db_path
    os.environ["DATABASE_PATH"] = test_db_path
    os.environ["FLASK_ENV"] = "testing"

    app = create_app()
    app.config["TESTING"] = True
    app.config["WTF_CSRF_ENABLED"] = False

    with app.app_context():
        init_db()

    with app.test_client() as client:
        with client.session_transaction() as sess:
            sess["session_id"] = "test_motion_session"
            sess["user_id"] = 1
        yield client

    if os.path.exists(test_db_path):
        try:
            os.remove(test_db_path)
        except Exception:
            pass

def test_motion_css_exists_and_linked(client):
    """Verify motion.css is linked in base.html and present in static/css."""
    css_path = os.path.join("static", "css", "motion.css")
    assert os.path.exists(css_path)

    res = client.get("/")
    assert res.status_code == 200
    html = res.get_data(as_text=True)
    assert "/static/css/motion.css" in html
    assert "id=\"kmTopProgressBar\"" in html

def test_motion_tokens_in_css():
    """Verify standard motion tokens and easing curves are declared in motion.css."""
    css_path = os.path.join("static", "css", "motion.css")
    with open(css_path, "r", encoding="utf-8") as f:
        content = f.read()

    assert "--km-ease-out" in content
    assert "--km-ease-in-out" in content
    assert "--km-ease-spring" in content
    assert "--km-ease-bounce" in content

    assert "--km-dur-instant" in content
    assert "--km-dur-fast" in content
    assert "--km-dur-base" in content
    assert "--km-dur-slow" in content

    assert "--km-stagger-1" in content
    assert "--km-stagger-8" in content

def test_motion_keyframes_and_utilities():
    """Verify required keyframe animations and utility classes."""
    css_path = os.path.join("static", "css", "motion.css")
    with open(css_path, "r", encoding="utf-8") as f:
        content = f.read()

    assert "@keyframes kmFadeIn" in content
    assert "@keyframes kmFadeInUp" in content
    assert "@keyframes kmScaleIn" in content
    assert "@keyframes kmPopIn" in content
    assert "@keyframes kmShake" in content
    assert "@keyframes kmShimmer" in content
    assert "@keyframes kmBadgeBounce" in content
    assert "@keyframes kmItemEnter" in content
    assert "@keyframes kmItemExit" in content

    assert ".km-fade-in-up" in content
    assert ".km-scale-in" in content
    assert ".km-pop-in" in content
    assert ".km-shake" in content
    assert ".km-shimmer" in content

def test_app_js_motion_features():
    """Verify motionEngine, RAF countUp, modal physics, and debug HUD in static/js/app.js."""
    js_path = os.path.join("static", "js", "app.js")
    with open(js_path, "r", encoding="utf-8") as f:
        content = f.read()

    assert "window.motionEngine" in content
    assert "startProgressBar" in content
    assert "completeProgressBar" in content
    assert "window.countUp" in content
    assert "window.burstConfetti" in content
    assert "window.openModal" in content
    assert "window.closeModal" in content
    assert "modal-closing" in content
    assert "initDebugHUD" in content
    assert "kmMotionDebugHUD" in content

def test_reduced_motion_in_motion_css():
    """Verify prefers-reduced-motion media query in motion.css."""
    css_path = os.path.join("static", "css", "motion.css")
    with open(css_path, "r", encoding="utf-8") as f:
        content = f.read()

    assert "@media (prefers-reduced-motion: reduce)" in content
    assert "animation-duration: 0.001ms" in content

def test_all_pages_render_cleanly(client):
    """Test all main endpoints return 200 with motion stylesheet."""
    for url in ["/", "/kitchen", "/use-first", "/food-rescue", "/recipes", "/settings"]:
        res = client.get(url)
        assert res.status_code == 200
        html = res.get_data(as_text=True)
        assert "/static/css/motion.css" in html

def test_strict_animation_priority_system():
    """Verify strict priority hierarchy tokens (P0 - P6) and suppression in motion.css and app.js."""
    css_path = os.path.join("static", "css", "motion.css")
    js_path = os.path.join("static", "js", "app.js")

    with open(css_path, "r", encoding="utf-8") as f:
        css_content = f.read()

    with open(js_path, "r", encoding="utf-8") as f:
        js_content = f.read()

    # CSS Priority Rules
    assert 'html[data-active-priority="0"]' in css_content
    assert 'html[data-active-priority="1"]' in css_content
    assert "escalation-critical" in css_content
    assert "escalation-major" in css_content
    assert "escalation-minor" in css_content

    # JS Priority Manager
    assert "window.motionPriorityManager" in js_content
    assert "P0_CRITICAL" in js_content
    assert "P1_USER_ACTION" in js_content
    assert "P2_STATE_CHANGE" in js_content
    assert "P6_AMBIENT" in js_content
    assert "triggerP0Critical" in js_content
    assert "triggerP1Action" in js_content

def test_kitchen_3d_integration(client):
    """Verify Three.js and kitchen_3d.js files, scripts linking, and 3D hero container."""
    js_path = os.path.join("static", "js", "kitchen_3d.js")
    assert os.path.exists(js_path)

    with open(js_path, "r", encoding="utf-8") as f:
        js_content = f.read()

    assert "Kitchen3DExperience" in js_content
    assert "buildKitchenIntelligenceObjects" in js_content
    assert "aiCoreGroup" in js_content
    assert "dairyHalo" in js_content
    assert "checkHover" in js_content
    assert "isWebGLAvailable" in js_content

def test_global_duration_tokens():
    """Verify micro, short, medium, and long duration tokens are defined in motion.css."""
    css_path = os.path.join("static", "css", "motion.css")
    with open(css_path, "r", encoding="utf-8") as f:
        content = f.read()

    assert "--km-dur-micro" in content
    assert "--km-dur-short" in content
    assert "--km-dur-medium" in content
    assert "--km-dur-long" in content

def test_staggered_motion_utilities():
    """Verify staggered lists, staggered cards, and 12-step item delay classes."""
    css_path = os.path.join("static", "css", "motion.css")
    with open(css_path, "r", encoding="utf-8") as f:
        content = f.read()

    assert ".stagger-cards" in content
    assert ".stagger-list" in content
    assert ".stagger-item-1" in content
    assert ".stagger-item-12" in content

def test_maya_companion_state_machine_classes():
    """Verify full state machine classes (IDLE, LISTENING, PROCESSING, SPEAKING, INTERRUPTED, ERROR)."""
    orb_css = os.path.join("static", "css", "jarvis_orb.css")
    comp_js = os.path.join("static", "js", "jarvis_3d_companion.js")

    with open(orb_css, "r", encoding="utf-8") as f:
        css_content = f.read()
    with open(comp_js, "r", encoding="utf-8") as f:
        js_content = f.read()

    # CSS states
    assert "state-listening" in css_content
    assert "state-processing" in css_content
    assert "state-speaking" in css_content
    assert "state-interrupted" in css_content
    assert "state-error" in css_content

    # JS state colors and machine
    assert "processing" in js_content
    assert "interrupted" in js_content
    assert "listening" in js_content
    assert "speaking" in js_content

def test_page_transition_and_interactive_modifiers():
    """Verify page transition classes and interactive modifiers in motion.css."""
    css_path = os.path.join("static", "css", "motion.css")
    with open(css_path, "r", encoding="utf-8") as f:
        content = f.read()

    assert ".page-transition" in content
    assert ".km-interactive" in content
    assert ".km-card-interactive" in content
    assert ".km-btn-press" in content
    assert ".km-btn-pulse" in content



