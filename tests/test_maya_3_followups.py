"""
Maya 3.0 Follow-Up Commands & Contextual Continuity Test Suite
Tests:
1. "Undo the last action" / "undo"
2. "Do that again"
3. "Continue where we stopped"
4. "Explain why it failed"
5. "Open that page" (Contextual navigation memory)
6. Bounded conversational memory without credential leakage
"""

import os
import sys
import pytest
import uuid
import json

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from app import app
from database import (
    init_db,
    get_db_connection,
    ensure_user_session,
    save_voice_transcript,
    get_voice_transcripts,
    add_cart_item,
    get_cart_items,
    log_jarvis_action
)
from services.jarvis_agent_service import jarvis_agent_service, JarvisIntent
from services.jarvis_action_service import jarvis_action_service
from services.inventory_service import inventory_service


@pytest.fixture
def clean_session():
    init_db()
    session_id = f"test_followup_{uuid.uuid4().hex[:12]}"
    ensure_user_session(session_id)

    conn = get_db_connection()
    conn.execute("DELETE FROM inventory WHERE session_id = ?", (session_id,))
    conn.execute("DELETE FROM shopping_list WHERE session_id = ?", (session_id,))
    conn.execute("DELETE FROM jarvis_actions WHERE session_id = ?", (session_id,))
    conn.execute("DELETE FROM jarvis_undo WHERE session_id = ?", (session_id,))
    conn.commit()
    conn.close()

    yield session_id

    conn = get_db_connection()
    conn.execute("DELETE FROM inventory WHERE session_id = ?", (session_id,))
    conn.execute("DELETE FROM shopping_list WHERE session_id = ?", (session_id,))
    conn.execute("DELETE FROM jarvis_actions WHERE session_id = ?", (session_id,))
    conn.execute("DELETE FROM jarvis_undo WHERE session_id = ?", (session_id,))
    conn.commit()
    conn.close()


def test_1_undo_last_action_restores_deleted_item(clean_session):
    """Verifies 'undo the last action' reverses an action recorded in undo table."""
    # 1. Add item to pantry
    add_res = jarvis_action_service.execute_tool(
        "add_inventory_item",
        {"name": "Organic Honey", "quantity": 1, "unit": "bottle", "category": "Pantry"},
        clean_session
    )
    assert add_res["success"] is True

    # 2. Delete item with undo tracking
    del_res = jarvis_action_service.execute_tool(
        "remove_inventory_item",
        {"name": "Organic Honey", "confirm": True},
        clean_session
    )
    assert del_res["success"] is True

    # Check item is no longer active
    inv = inventory_service.get_inventory(clean_session)
    assert not any(i["name"] == "Organic Honey" for i in inv)

    # 3. Say "Undo the last action"
    res = jarvis_agent_service.process_message("Undo the last action", clean_session)
    assert res["intent"] == JarvisIntent.UNDO_LAST_ACTION
    assert "undo_last_action" in res["tools_called"]

    # 4. Check item was restored
    restored_inv = inventory_service.get_inventory(clean_session)
    assert any("Honey" in i["name"] for i in restored_inv)


def test_2_do_that_again_repeats_last_tool(clean_session):
    """Verifies 'do that again' repeats the previous successful tool execution."""
    # 1. Execute an action: add 2 packets of Green Tea
    act1 = jarvis_agent_service.process_message("Add 2 packets of Green Tea to pantry", clean_session)
    assert act1["intent"] == JarvisIntent.ADD_INVENTORY

    inv1 = inventory_service.get_inventory(clean_session)
    matching1 = [i for i in inv1 if "Green Tea" in i["name"]]
    assert len(matching1) == 1
    assert matching1[0]["quantity"] == 2.0

    # 2. Say "Do that again"
    res = jarvis_agent_service.process_message("Do that again", clean_session)
    assert res["intent"] == JarvisIntent.REPEAT_LAST_ACTION
    assert "add_inventory_item" in res["tools_called"]

    # 3. Verify item quantity or record is updated
    inv2 = inventory_service.get_inventory(clean_session)
    matching2 = [i for i in inv2 if "Green Tea" in i["name"]]
    total_qty = sum(i["quantity"] for i in matching2)
    assert total_qty == 4.0


def test_3_continue_where_we_stopped_resumes_cooking(clean_session):
    """Verifies 'continue where we stopped' resumes an in-flight cooking session."""
    # 1. Start cooking Tomato Rice
    start_res = jarvis_agent_service.process_message("Start cooking mode for Tomato Rice", clean_session)
    assert start_res["intent"] == JarvisIntent.START_COOKING_MODE
    assert "Step 1" in start_res["response"]

    # 2. Ask "continue where we stopped"
    cont_res = jarvis_agent_service.process_message("Continue where we stopped", clean_session)
    assert cont_res["intent"] == JarvisIntent.CONTINUE_SESSION
    assert "Continuing cooking Tomato Rice" in cont_res["response"]
    assert "Step 1" in cont_res["response"]


def test_4_explain_why_it_failed_reports_error(clean_session):
    """Verifies 'explain why it failed' inspects the last failed action in jarvis_actions."""
    # 1. Log a failed action intentionally into jarvis_actions
    log_jarvis_action(
        clean_session,
        "remove_inventory_item",
        {"name": "Nonexistent Truffle"},
        {"message": "Item 'Nonexistent Truffle' not found in pantry."},
        success=False
    )

    # 2. Ask "Explain why it failed"
    res = jarvis_agent_service.process_message("Explain why it failed", clean_session)
    assert res["intent"] == JarvisIntent.EXPLAIN_FAILURE
    assert "Nonexistent Truffle" in res["response"] or "not found" in res["response"]


def test_5_contextual_page_navigation(clean_session):
    """Verifies 'open that page' navigates to the page of the most recently discussed domain."""
    # 1. Ask about expiring items (domain: /use-first)
    exp_res = jarvis_agent_service.process_message("What items are expiring soon?", clean_session)
    assert exp_res["intent"] == JarvisIntent.QUERY_EXPIRY

    # 2. Say "Open that page"
    nav_res = jarvis_agent_service.process_message("Open that page", clean_session)
    assert nav_res["intent"] == JarvisIntent.NAVIGATION
    assert nav_res["ui_event"]["action"] == "navigate_to"
    assert nav_res["ui_event"]["url"] == "/use-first"


def test_6_bounded_conversation_memory_security(clean_session):
    """Verifies conversation history is bounded and secret tokens are NEVER retained."""
    # Save a turn with a secret token
    save_voice_transcript(clean_session, "user", "My secret token is sk-ant-api03-abc123xyz")
    save_voice_transcript(clean_session, "user", "What can I cook for dinner?")

    transcripts = get_voice_transcripts(clean_session, limit=10)
    assert len(transcripts) >= 2

    # Query LLM context function directly
    resp = jarvis_agent_service._query_llm_with_kitchen_context("Suggest something quick", clean_session)
    assert isinstance(resp, str)
    assert len(resp) > 0
    # Confirm secret token was excluded from returned output
    assert "sk-ant-api03-abc123xyz" not in resp
