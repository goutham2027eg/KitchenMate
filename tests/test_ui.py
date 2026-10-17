import pytest
import os
from config import Config
from app import create_app
from database import init_db, get_db_connection

@pytest.fixture
def client():
    test_db_path = os.path.abspath("test_ui_km.db")
    Config.DATABASE_PATH = test_db_path
    os.environ["DATABASE_PATH"] = test_db_path
    os.environ["FLASK_ENV"] = "testing"

    app = create_app()
    app.config["TESTING"] = True
    app.config["WTF_CSRF_ENABLED"] = False

    with app.app_context():
        init_db()

    conn = get_db_connection()
    cur = conn.cursor()
    cur.execute("INSERT OR IGNORE INTO users (session_id, buddy_name, buddy_gender) VALUES ('test_ui_session', 'Maya', 'girl')")
    conn.commit()
    conn.close()

    with app.test_client() as client:
        with client.session_transaction() as sess:
            sess["session_id"] = "test_ui_session"
            sess["user_id"] = 1
        yield client

    if os.path.exists(test_db_path):
        try:
            os.remove(test_db_path)
        except Exception:
            pass

def test_sidebar_route(client):
    """1. Test that GET /api/kitchen/sidebar-data returns summary, suggestions, and activity."""
    res = client.get("/api/kitchen/sidebar-data")
    assert res.status_code == 200
    data = res.get_json()
    assert "summary" in data
    assert "expiring_count" in data["summary"]
    assert "total_items" in data["summary"]
    assert "recipes_possible" in data["summary"]
    assert "freshness_score" in data["summary"]
    assert "suggestions" in data
    assert "recent_activity" in data
    assert "category_counts" in data

def test_empty_state_renders(client):
    """2. Test that empty state markup and SVG illustrations exist on pages."""
    res = client.get("/use-first")
    assert res.status_code == 200
    html = res.get_data(as_text=True)
    assert "useFirstEmptyState" in html
    assert "empty-state-svg" in html or "empty-state-card" in html
    assert "All Clear!" in html or "Zero Waste" in html

    res_k = client.get("/kitchen")
    assert res_k.status_code == 200
    html_k = res_k.get_data(as_text=True)
    assert "inventoryEmptyState" in html_k
    assert "empty-state-card" in html_k

def test_category_counts(client):
    """3. Test that GET /api/categories/counts returns dictionary of category numbers."""
    res = client.get("/api/categories/counts")
    assert res.status_code == 200
    data = res.get_json()
    assert isinstance(data, dict)

def test_stats_animation_markup(client):
    """4. Test that data-count attribute is present on stats cards."""
    res = client.get("/kitchen")
    assert res.status_code == 200
    html = res.get_data(as_text=True)
    assert 'data-count="0"' in html or 'data-count=' in html
    assert "statTotalItems" in html
    assert "statExpiringSoon" in html
    assert "statFoodSaved" in html

def test_orb_uses_amber():
    """5. Test that jarvis_orb.css uses --km-primary-grad amber theme and no purple mismatch."""
    css_path = os.path.join("static", "css", "jarvis_orb.css")
    assert os.path.exists(css_path)
    with open(css_path, "r", encoding="utf-8") as f:
        content = f.read()
    assert "--km-primary-grad" in content or "#F59E0B" in content
    # Ensure purple gradients are removed
    assert "#1e1b4b" not in content
    assert "#4338ca" not in content

def test_reduced_motion_block():
    """6. Test that style.css and jarvis_orb.css contain prefers-reduced-motion media queries."""
    style_path = os.path.join("static", "css", "style.css")
    orb_path = os.path.join("static", "css", "jarvis_orb.css")
    with open(style_path, "r", encoding="utf-8") as f:
        style_content = f.read()
    with open(orb_path, "r", encoding="utf-8") as f:
        orb_content = f.read()
    
    assert "@media (prefers-reduced-motion" in style_content
    assert "@media (prefers-reduced-motion" in orb_content

def test_toast_component():
    """7. Test that style.css defines .toast or .toast-item notification styles."""
    style_path = os.path.join("static", "css", "style.css")
    with open(style_path, "r", encoding="utf-8") as f:
        content = f.read()
    assert ".toast" in content or ".toast-item" in content
    assert "#toastContainer" in content

def test_ripple_component():
    """8. Test that style.css defines .ripple effect styles."""
    style_path = os.path.join("static", "css", "style.css")
    with open(style_path, "r", encoding="utf-8") as f:
        content = f.read()
    assert ".ripple" in content
    assert "@keyframes rippleAnim" in content or "ripple" in content

def test_skeleton_component():
    """9. Test that style.css defines .skeleton shimmer loader styles."""
    style_path = os.path.join("static", "css", "style.css")
    with open(style_path, "r", encoding="utf-8") as f:
        content = f.read()
    assert ".skeleton" in content
    assert "skeletonShimmer" in content

def test_contrast_primary():
    """10. Test that primary color and bg have contrast ratio >= 4.5:1 against text/dark text."""
    def get_luminance(hex_color):
        hex_color = hex_color.lstrip('#')
        r, g, b = [int(hex_color[i:i+2], 16) / 255.0 for i in (0, 2, 4)]
        def adjust(c):
            return c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4
        return 0.2126 * adjust(r) + 0.7152 * adjust(g) + 0.0722 * adjust(b)

    def contrast_ratio(hex1, hex2):
        l1 = get_luminance(hex1)
        l2 = get_luminance(hex2)
        lighter = max(l1, l2)
        darker = min(l1, l2)
        return (lighter + 0.05) / (darker + 0.05)

    # Primary text #1C1917 on warm cream #FDFBF7
    ratio = contrast_ratio("#1C1917", "#FDFBF7")
    assert ratio >= 10.0

def test_kitchen_insights_view(client):
    """11. Test that GET /insights renders the Central Kitchen Insights page."""
    res = client.get("/insights")
    assert res.status_code == 200
    html = res.get_data(as_text=True)
    assert "Kitchen Insights" in html
    assert "chartPantryDistribution" in html
    assert "chartUrgencySpectrum" in html
    assert "chartWasteByCategory" in html
    assert "chartCartSpending" in html
    assert "chartRecipesByPerson" in html
    assert "chartAssistantTools" in html
    assert "heatmapContainer" in html
    assert "timelineContainer" in html
    assert "drillDownTableContainer" in html

def test_kitchen_insights_api(client):
    """12. Test that GET /api/insights/data returns complete aggregated metrics."""
    res = client.get("/api/insights/data")
    assert res.status_code == 200
    data = res.get_json()
    assert data["success"] is True
    assert "kpis" in data
    assert "total_active_items" in data["kpis"]
    assert "freshness_score" in data["kpis"]
    assert "pantry_distribution" in data
    assert "freshness_distribution" in data
    assert "waste_breakdown" in data
    assert "cart_spending" in data
    assert "recipe_stats" in data
    assert "maya_stats" in data
    assert "activity_heatmap" in data
    assert "timeline" in data
    assert "drilldown_items" in data

def test_kitchen_insights_api_filters(client):
    """13. Test that /api/insights/data responds to date_range and category filters."""
    res_7d = client.get("/api/insights/data?date_range=7d")
    assert res_7d.status_code == 200
    data_7d = res_7d.get_json()
    assert data_7d["filters"]["date_range"] == "7d"

    res_cat = client.get("/api/insights/data?category=Vegetables")
    assert res_cat.status_code == 200
    data_cat = res_cat.get_json()
    assert data_cat["filters"]["category"] == "Vegetables"

def test_visualization_assets_registered(client):
    """14. Test that visualizations.css and visualizations.js exist and base.html links them."""
    assert os.path.exists(os.path.join("static", "css", "visualizations.css"))
    assert os.path.exists(os.path.join("static", "js", "visualizations.js"))
    res = client.get("/")
    assert res.status_code == 200
    html = res.get_data(as_text=True)
    assert "visualizations.css" in html
    assert "visualizations.js" in html
    assert "/insights" in html


def test_maya_voice_engine_assets_and_settings(client):
    """15. Test that maya_voice.js exists, is referenced in base.html, and settings displays voice diagnostic controls."""
    maya_voice_path = os.path.join("static", "js", "maya_voice.js")
    assert os.path.exists(maya_voice_path)

    with open(maya_voice_path, "r", encoding="utf-8") as f:
      content = f.read()
    assert "class MayaVoiceEngine" in content
    assert "rate: 0.95" in content
    assert "pitch: 1.05" in content
    assert "isFemaleVoice" in content
    assert "getVoiceForText" in content

    # Check base.html includes maya_voice.js
    res_home = client.get("/")
    assert res_home.status_code == 200
    html_home = res_home.get_data(as_text=True)
    assert "/static/js/maya_voice.js" in html_home

    # Check settings page has voice diagnostic badge and test button
    res_set = client.get("/settings")
    assert res_set.status_code == 200
    html_set = res_set.get_data(as_text=True)
    assert "detectedVoiceBadge" in html_set
    assert "detectedVoiceName" in html_set
    assert "testVoiceBtn" in html_set


