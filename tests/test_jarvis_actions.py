import os
import sys
import json
import pytest
from unittest.mock import patch, MagicMock

# 1. Set test database environment BEFORE importing any app modules
test_db_path = os.path.abspath("test_jarvis.db")
os.environ["DATABASE_PATH"] = test_db_path
os.environ["FLASK_ENV"] = "testing"

# Ensure project root is in sys.path
sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from config import Config
Config.DATABASE_PATH = test_db_path

from app import create_app
from database import init_db, get_db_connection, ensure_user_session
from services.jarvis_action_service import jarvis_action_service
from services.voice_prompt_service import build_system_prompt

@pytest.fixture(autouse=True)
def client():
    app = create_app()
    app.config["TESTING"] = True
    app.config["WTF_CSRF_ENABLED"] = False
    
    with app.app_context():
        init_db()
        # Reset action rate limiter
        jarvis_action_service.action_rate_limiter = {}
        # Ensure test sessions exist with full-control
        ensure_user_session("test_session")
        ensure_user_session("test_undo_session")
        ensure_user_session("audit_test_session")
        ensure_user_session("rate_limit_test_session")
        ensure_user_session("recipe_flow_session")
        
        conn = get_db_connection()
        conn.execute("UPDATE users SET jarvis_mode = 'full-control', allowed_tool_groups = '[\"pantry\", \"recipes\", \"navigation\", \"health\", \"products\", \"settings\", \"ambient\"]', destructive_confirm_level = 'always'")
        conn.commit()
        conn.close()

    with app.test_client() as c:
        yield c

    if os.path.exists(test_db_path):
        try:
            os.remove(test_db_path)
        except Exception:
            pass

def test_1_add_inventory_via_tool(client):
    """1. test_add_inventory_via_tool — execute add_inventory_item -> DB row exists"""
    result = jarvis_action_service.execute_tool(
        tool_name="add_inventory_item",
        args={"name": "Amul Fresh Milk", "quantity": "1", "unit": "L", "category": "Dairy"},
        session_id="test_session"
    )
    assert result["success"] is True
    assert "Amul Fresh Milk" in result["message"]

    conn = get_db_connection()
    row = conn.execute("SELECT * FROM inventory WHERE name LIKE '%Amul Fresh Milk%' AND session_id = 'test_session'").fetchone()
    conn.close()
    assert row is not None

def test_2_remove_inventory_via_tool(client):
    """2. test_remove_inventory_via_tool — row deleted when confirmed"""
    conn = get_db_connection()
    conn.execute("INSERT OR IGNORE INTO inventory (session_id, name, quantity, unit, category) VALUES ('test_session', 'Boost Powder', 1, 'pack', 'Beverages')")
    conn.commit()
    conn.close()

    result = jarvis_action_service.execute_tool(
        tool_name="remove_inventory_item",
        args={"name": "Boost Powder", "confirm": True},
        session_id="test_session"
    )
    assert result["success"] is True

    conn = get_db_connection()
    row = conn.execute("SELECT * FROM inventory WHERE name = 'Boost Powder' AND session_id = 'test_session' AND status = 'active'").fetchone()
    conn.close()
    assert row is None

def test_3_navigate_tool_emits_sse(client):
    """3. test_navigate_tool_emits_sse — navigate_to('/kitchen') returns UI event"""
    result = jarvis_action_service.execute_tool(
        tool_name="navigate_to",
        args={"page": "/kitchen"},
        session_id="test_session"
    )
    assert result["success"] is True
    assert result["ui_event"] is not None
    assert result["ui_event"]["action"] == "navigate_to"
    assert result["ui_event"]["url"] == "/kitchen"

def test_4_rate_limit_enforced(client):
    """4. test_rate_limit_enforced — 21 actions in 1 min -> 21st fails"""
    session = "rate_limit_test_session"
    for i in range(20):
        res = jarvis_action_service.execute_tool("list_inventory", {}, session_id=session)
        assert res["success"] is True

    # 21st should fail rate limit
    res21 = jarvis_action_service.execute_tool("list_inventory", {}, session_id=session)
    assert res21["success"] is False
    assert "Rate limit" in res21["message"]

def test_5_destructive_requires_confirm(client):
    """5. test_destructive_requires_confirm — remove without confirm -> requires_confirmation true"""
    conn = get_db_connection()
    conn.execute("INSERT OR IGNORE INTO inventory (session_id, name, quantity, unit, category) VALUES ('test_session', 'Fresh Paneer Block', 200, 'g', 'Dairy')")
    conn.commit()
    conn.close()

    result = jarvis_action_service.execute_tool(
        tool_name="remove_inventory_item",
        args={"name": "Fresh Paneer Block"},
        session_id="test_session"
    )
    assert result["success"] is False
    assert result.get("requires_confirmation") is True
    assert "Are you sure" in result["message"]

def test_6_destructive_with_confirm(client):
    """6. test_destructive_with_confirm — with confirm -> succeeds"""
    conn = get_db_connection()
    conn.execute("INSERT OR IGNORE INTO inventory (session_id, name, quantity, unit, category) VALUES ('test_session', 'Fresh Paneer Block', 200, 'g', 'Dairy')")
    conn.commit()
    conn.close()

    result = jarvis_action_service.execute_tool(
        tool_name="remove_inventory_item",
        args={"name": "Fresh Paneer Block", "confirm": True},
        session_id="test_session"
    )
    assert result["success"] is True

def test_7_undo_reverses_delete(client):
    """7. test_undo_reverses_delete — delete then undo -> item back"""
    conn = get_db_connection()
    conn.execute("INSERT OR IGNORE INTO inventory (session_id, name, quantity, unit, category) VALUES ('test_undo_session', 'Curd Cup', 1, 'cup', 'Dairy')")
    conn.commit()
    conn.close()

    # Delete with confirm
    del_res = jarvis_action_service.execute_tool(
        tool_name="remove_inventory_item",
        args={"name": "Curd Cup", "confirm": True},
        session_id="test_undo_session"
    )
    assert del_res["success"] is True

    # Verify item is removed
    conn = get_db_connection()
    row = conn.execute("SELECT * FROM inventory WHERE name = 'Curd Cup' AND session_id = 'test_undo_session' AND status = 'active'").fetchone()
    conn.close()
    assert row is None

    # Undo
    undo_res = jarvis_action_service.execute_tool(
        tool_name="undo_last_action",
        args={},
        session_id="test_undo_session"
    )
    assert undo_res["success"] is True
    assert "undo panniten" in undo_res["message"].lower() or "reverted" in undo_res["message"].lower()

    # Verify item restored
    conn = get_db_connection()
    restored = conn.execute("SELECT * FROM inventory WHERE name = 'Curd Cup' AND session_id = 'test_undo_session' AND status = 'active'").fetchone()
    conn.close()
    assert restored is not None

def test_8_audit_log_written(client):
    """8. test_audit_log_written — jarvis_actions row exists after call"""
    jarvis_action_service.execute_tool(
        tool_name="list_inventory",
        args={},
        session_id="audit_test_session"
    )

    conn = get_db_connection()
    row = conn.execute("SELECT * FROM jarvis_actions WHERE session_id = 'audit_test_session' AND tool_name = 'list_inventory'").fetchone()
    conn.close()
    assert row is not None
    assert row["success"] == 1

def test_9_page_context_injected(client):
    """9. test_page_context_injected — build_system_prompt with page='/kitchen' contains 'kitchen'"""
    prompt = build_system_prompt(session_id="test_session", current_page="/kitchen")
    assert "/kitchen" in prompt
    assert "kitchen page" in prompt.lower()

def test_10_tool_groups_respected(client):
    """10. test_tool_groups_respected — with pantry disabled, add_inventory fails"""
    conn = get_db_connection()
    conn.execute("UPDATE users SET allowed_tool_groups = '[\"recipes\", \"navigation\"]' WHERE session_id = 'test_session'")
    conn.commit()
    conn.close()

    result = jarvis_action_service.execute_tool(
        tool_name="add_inventory_item",
        args={"name": "Butter", "quantity": "100", "unit": "g"},
        session_id="test_session"
    )
    assert result["success"] is False
    assert "disabled" in result["message"]

def test_11_jarvis_off_mode_blocks_all(client):
    """11. test_jarvis_off_mode_blocks_all — mode=off -> all tools rejected"""
    conn = get_db_connection()
    conn.execute("UPDATE users SET jarvis_mode = 'off' WHERE session_id = 'test_session'")
    conn.commit()
    conn.close()

    result = jarvis_action_service.execute_tool(
        tool_name="list_inventory",
        args={},
        session_id="test_session"
    )
    assert result["success"] is False
    assert "disabled" in result["message"]

def test_12_full_control_mode_allows_read(client):
    """12. test_full_control_mode_allows_read — list_inventory works in full-control"""
    conn = get_db_connection()
    conn.execute("UPDATE users SET jarvis_mode = 'full-control', allowed_tool_groups = '[\"pantry\"]' WHERE session_id = 'test_session'")
    conn.commit()
    conn.close()

    result = jarvis_action_service.execute_tool(
        tool_name="list_inventory",
        args={},
        session_id="test_session"
    )
    assert result["success"] is True

def test_13_voice_orb_removed_from_pages(client):
    """13. test_voice_orb_removed_from_pages — base.html has removed voice orb div"""
    res = client.get('/kitchen')
    assert res.status_code == 200
    html = res.get_data(as_text=True)
    assert 'id="jarvis-orb-container"' not in html
    assert 'id="jarvis-orb-btn"' not in html

def test_14_action_toast_shown(client):
    """14. test_action_toast_shown — API action returns valid ui_event and toast level"""
    res = client.post('/api/jarvis/action', json={
        "tool_name": "toggle_theme",
        "args": {"mode": "dark"}
    })
    assert res.status_code == 200
    data = res.get_json()
    assert data["success"] is True
    assert data["ui_event"]["action"] == "theme_toggled"

def test_15_recipe_flow_end_to_end(client):
    """15. test_recipe_flow_end_to_end — find -> open -> next step -> timer -> complete"""
    session = "recipe_flow_session"

    # Step 1: Find recipes
    find_res = jarvis_action_service.execute_tool(
        "find_recipes_by_ingredients",
        {"ingredients": ["paneer", "palak"]},
        session_id=session
    )
    assert find_res["success"] is True

    # Step 2: Open recipe
    open_res = jarvis_action_service.execute_tool(
        "open_recipe",
        {"recipe_id": 1, "recipe_name": "Palak Paneer"},
        session_id=session
    )
    assert open_res["success"] is True
    assert open_res["ui_event"]["action"] == "navigate_to"

    # Step 3: Next recipe step
    step_res = jarvis_action_service.execute_tool(
        "next_recipe_step",
        {},
        session_id=session
    )
    assert step_res["success"] is True

    # Step 4: Set timer
    timer_res = jarvis_action_service.execute_tool(
        "set_recipe_timer",
        {"minutes": 3, "label": "Blanching Palak"},
        session_id=session
    )
    assert timer_res["success"] is True
    assert timer_res["ui_event"]["action"] == "set_timer"

    # Step 5: Mark complete
    done_res = jarvis_action_service.execute_tool(
        "mark_recipe_complete",
        {"recipe_name": "Palak Paneer"},
        session_id=session
    )
    assert done_res["success"] is True
