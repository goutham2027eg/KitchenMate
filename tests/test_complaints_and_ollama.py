"""
Test Suite: Complaints Data Integrity, Safe Automation & Ollama Performance
Covers Unified Master Engineering Prompt Sections 8, 9, 10, 11, 13, 17.
"""

import os
import sys
import pytest

# Ensure project root is on PYTHONPATH
sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from app import app
from database import (
    get_db_connection,
    add_complaint,
    get_complaints,
    resolve_complaint,
    delete_complaint
)
from services.jarvis_agent_service import jarvis_agent_service, JarvisIntent
from services.local_llm_service import local_llm_service

# Disable CSRF for pytest client
app.config["TESTING"] = True
app.config["ENABLE_CSRF"] = False


@pytest.fixture
def test_session_id():
    """Isolated session ID for test repeatability."""
    return "test_master_suite_session_889"


@pytest.fixture
def clean_db(test_session_id):
    """Clean up test complaints before and after each test."""
    from database import init_db
    init_db()
    conn = get_db_connection()
    conn.execute("DELETE FROM kitchen_complaints WHERE session_id = ?", (test_session_id,))
    conn.commit()
    conn.close()
    yield test_session_id
    conn = get_db_connection()
    conn.execute("DELETE FROM kitchen_complaints WHERE session_id = ?", (test_session_id,))
    conn.commit()
    conn.close()


def test_section_10_test_1_add_first_complaint(clean_db):
    """
    Test 1 (Prompt Section 10):
    User: 'Add a complaint: the refrigerator is noisy.'
    Expected: Create exactly one complaint record containing the correct complaint text.
    """
    session_id = clean_db
    res = jarvis_agent_service.process_message(user_message="Add a complaint: the refrigerator is noisy.", session_id=session_id)
    
    assert res["status"] == "success"
    assert "refrigerator" in res["response"].lower() or "noisy" in res["response"].lower()
    
    # Verify in DB directly
    complaints = get_complaints(session_id)
    assert len(complaints) == 1
    assert "noisy" in complaints[0]["complaint_text"].lower()
    assert complaints[0]["appliance"].lower() == "refrigerator"
    assert complaints[0]["status"] == "open"


def test_section_10_test_2_add_second_complaint(clean_db):
    """
    Test 2 (Prompt Section 10):
    User: 'Add another complaint: the mixer is not working.'
    Expected: Create a second, distinct record with the new complaint text.
    """
    session_id = clean_db
    # Turn 1
    jarvis_agent_service.process_message(user_message="Add a complaint: the refrigerator is noisy.", session_id=session_id)
    # Turn 2
    res2 = jarvis_agent_service.process_message(user_message="Add another complaint: the mixer is not working.", session_id=session_id)
    
    assert res2["status"] == "success"
    assert "mixer" in res2["response"].lower() or "working" in res2["response"].lower()
    
    complaints = get_complaints(session_id)
    assert len(complaints) == 2
    appliances = [c["appliance"].lower() for c in complaints]
    assert any("refrigerator" in a for a in appliances)
    assert any("mixer" in a for a in appliances)


def test_section_10_test_3_show_both_complaints(clean_db):
    """
    Test 3 (Prompt Section 10):
    User: 'Show my complaints.'
    Expected: Retrieve both saved records exactly once.
    """
    session_id = clean_db
    jarvis_agent_service.process_message(user_message="Add a complaint: the refrigerator is noisy.", session_id=session_id)
    jarvis_agent_service.process_message(user_message="Add another complaint: the mixer is not working.", session_id=session_id)
    
    res = jarvis_agent_service.process_message(user_message="Show my complaints.", session_id=session_id)
    assert res["status"] == "success"
    assert "refrigerator" in res["response"].lower()
    assert "mixer" in res["response"].lower()


def test_section_10_test_4_clarification_no_stale_reuse(clean_db):
    """
    Test 4 (Prompt Section 10):
    User: 'Add another complaint.'
    Expected: Ask the user to provide the new complaint details. Do not reuse the previous complaint.
    """
    session_id = clean_db
    # First complaint
    jarvis_agent_service.process_message(user_message="Add a complaint: the refrigerator is noisy.", session_id=session_id)
    
    # Prompt without details
    res_blank = jarvis_agent_service.process_message(user_message="Add another complaint.", session_id=session_id)
    assert res_blank["status"] == "success"
    # Must prompt for details
    assert "what is the new complaint" in res_blank["response"].lower() or "issue" in res_blank["response"].lower()
    
    # Verify DB still has ONLY 1 record (did not duplicate previous complaint!)
    complaints = get_complaints(session_id)
    assert len(complaints) == 1
    
    # Multi-turn follow-up with details
    res_followup = jarvis_agent_service.process_message(user_message="the oven door gasket is loose", session_id=session_id)
    assert res_followup["status"] == "success"
    
    # Now there should be 2 records
    complaints_after = get_complaints(session_id)
    assert len(complaints_after) == 2
    assert any("oven" in c["complaint_text"].lower() or "gasket" in c["complaint_text"].lower() for c in complaints_after)


def test_section_11_ordinal_follow_up(clean_db):
    """
    Section 11 Follow-up understanding:
    User asks 'What about the second one?'
    Expected: Targets complaint #2 accurately.
    """
    session_id = clean_db
    jarvis_agent_service.process_message(user_message="Add a complaint: the refrigerator is noisy.", session_id=session_id)
    jarvis_agent_service.process_message(user_message="Add another complaint: the mixer is not working.", session_id=session_id)
    
    res = jarvis_agent_service.process_message(user_message="What about the second one?", session_id=session_id)
    assert res["status"] == "success"
    assert "mixer" in res["response"].lower()
    assert "refrigerator" not in res["response"].lower()


def test_resolve_complaint(clean_db):
    """
    Verify complaint resolution lifecycle.
    """
    session_id = clean_db
    rec = add_complaint(session_id, "the toaster is jammed", appliance="toaster")
    c_id = rec["id"]
    
    res = jarvis_agent_service.process_message(user_message=f"resolve complaint {c_id}", session_id=session_id)
    assert res["status"] == "success"
    assert "resolved" in res["response"].lower()
    
    # Check status
    complaints = get_complaints(session_id)
    resolved_item = next(c for c in complaints if c["id"] == c_id)
    assert resolved_item["status"] == "resolved"


def test_section_13_safe_desktop_time_and_timer():
    """
    Section 13 Safe Automation:
    - Current time query
    - Cooking timer set & cancel
    """
    from database import init_db, ensure_user_session
    init_db()
    session_id = "test_time_session"
    ensure_user_session(session_id)
    
    # Time query
    res_time = jarvis_agent_service.process_message(user_message="What time is it?", session_id=session_id)
    assert res_time["status"] == "success"
    assert any(m in res_time["response"].lower() for m in ["am", "pm", "time is"])
    
    # Timer query
    res_timer = jarvis_agent_service.process_message(user_message="Set a timer for 5 minutes for boiling pasta", session_id=session_id)
    assert res_timer["status"] == "success"
    assert "5" in res_timer["response"] or "timer" in res_timer["response"].lower()


def test_section_8_ollama_local_llm_service():
    """
    Section 8 Hardware-Aware Ollama Model:
    Verifies that local_llm_service communicates with the local Ollama instance (qwen2.5:3b).
    """
    resp = local_llm_service.query(
        prompt="Reply with exactly 'MAYA_ONLINE' and nothing else.",
        system_prompt="You are a strict test evaluator."
    )
    assert resp is not None
    assert len(resp.strip()) > 0
    assert "MAYA" in resp.upper() or "ONLINE" in resp.upper()


def test_rest_api_complaints_endpoints(clean_db):
    """
    Test Flask REST endpoints:
    - GET /api/complaints
    - POST /api/complaints
    - POST /api/complaints/<id>/resolve
    """
    session_id = clean_db
    with app.test_client() as client:
        with client.session_transaction() as sess:
            sess["session_id"] = session_id

        # 1. POST /api/complaints
        res = client.post("/api/complaints", json={
            "complaint_text": "dish washer water inlet leak",
            "appliance": "Dishwasher",
            "urgency": "urgent"
        })
        assert res.status_code == 200
        data = res.get_json()
        assert data["success"] is True
        c_id = data["complaint"]["id"]

        # 2. GET /api/complaints
        res_list = client.get(f"/api/complaints?session_id={session_id}")
        assert res_list.status_code == 200
        list_data = res_list.get_json()
        assert list_data["count"] >= 1
        assert any(c["id"] == c_id for c in list_data["complaints"])

        # 3. POST /api/complaints/<id>/resolve
        res_resolve = client.post(f"/api/complaints/{c_id}/resolve")
        assert res_resolve.status_code == 200
        resolve_data = res_resolve.get_json()
        assert resolve_data["success"] is True
