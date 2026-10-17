import pytest
from app import create_app

@pytest.fixture
def client():
    app = create_app()
    app.config["TESTING"] = True
    with app.test_client() as client:
        with client.session_transaction() as sess:
            sess["session_id"] = "test_single_assistant_session"
        yield client

def test_1_no_duplicate_center_assistant_elements(client):
    """Verify that all duplicate central voice assistant elements have been removed from the assistant view."""
    res = client.get('/assistant')
    assert res.status_code == 200
    html = res.get_data(as_text=True)

    # 1. No central animated voice orb or rings
    assert 'id="mayaVoiceOrbContainer"' not in html
    assert 'class="maya-voice-orb-container' not in html

    # 2. No center assistant mic or hang-up buttons
    assert 'id="mayaCenterMicBtn"' not in html
    assert 'id="mayaCenterEndBtn"' not in html

    # 3. No duplicate central waveform canvas or listening pill
    assert 'id="mayaLiveWaveformCanvas"' not in html
    assert 'id="mayaHeaderStatusPill"' not in html

    # 4. No duplicate speech cards or fullscreen overlay with second orb
    assert 'id="mayaSpokenUserQuery"' not in html
    assert 'id="mayaSpokenAssistantCard"' not in html
    assert 'id="mayaFullscreenOverlay"' not in html

    # 5. No developer telemetry or local mode pills on front page
    assert 'LOCAL MODE • READY' not in html
    assert 'Offline AI • No Internet Required' not in html
    assert 'NVIDIA RTX 3050' not in html
    assert 'id="topActiveModelLabel"' not in html

def test_2_single_right_side_assistant_retained(client):
    """Verify that the right-side floating Maya panel is retained as the single assistant interface."""
    res = client.get('/assistant')
    assert res.status_code == 200
    html = res.get_data(as_text=True)

    # Retained floating companion container and panel
    assert 'id="jarvis-orb-container"' in html
    assert 'id="jarvis-panel"' in html
    assert 'id="jarvis-orb-btn"' in html

    # Hands-free conversational controls
    assert 'id="jarvis-conv-toggle"' in html
    assert 'id="jarvis-conv-pause"' in html

    # Push-to-talk mic and typed commands form
    assert 'id="jarvis-mic-toggle"' in html
    assert 'id="jarvis-text-form"' in html
    assert 'id="jarvis-text-input"' in html

    # Language selection
    assert 'id="jarvis-lang-select"' in html

def test_3_redesigned_contextual_kitchen_dashboard(client):
    """Verify that the front page top hero banner and kitchen dashboard cards render properly."""
    res = client.get('/assistant')
    assert res.status_code == 200
    html = res.get_data(as_text=True)

    # Top Hero Banner elements matching screenshot
    assert "AI Kitchen Intelligence" in html
    assert "Hi! I&#39;m" in html or "Hi! I'm" in html
    assert "Pantry Connected" in html
    assert "Voice Ready" in html

    # Existing dashboard cards preserved
    assert "Freshness Alert" in html
    assert "Your Pantry" in html
    assert "TOP PICK" in html
    assert "Kitchen at a glance" in html
    # Maya's Live Actions panel removed as requested
    assert "Maya's Live Actions" not in html

def test_4_equatorial_audio_waveform_integrated_with_existing_orb(client):
    """Verify that the existing 3D orb is preserved and the real-time equatorial waveform canvas is integrated within it."""
    res = client.get('/assistant')
    assert res.status_code == 200
    html = res.get_data(as_text=True)

    # 1. Exact existing 3D orb canvas and components preserved
    assert 'id="jarvis3dCanvas"' in html
    assert 'class="jarvis-3d-canvas-wrap"' in html
    assert 'id="jarvis-orb-btn"' in html

    # 2. Equatorial audio waveform canvas integrated inside jarvis-orb-btn
    assert 'id="jarvisOrbWaveformCanvas"' in html
    assert 'class="jarvis-orb-waveform-canvas"' in html
    assert 'class="jarvis-orb-waveform-wrap"' in html

    # 3. No replacement or duplicate center orb
    assert 'id="mayaVoiceOrbContainer"' not in html


