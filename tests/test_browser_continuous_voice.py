"""
End-to-End Real Browser Automation Test for Maya Continuous Conversational Voice Assistant
Runs in Microsoft Edge (Headless) against live Flask server at http://127.0.0.1:5000.
"""

import time
import sys
import pytest
sys.stdout.reconfigure(encoding='utf-8')
from selenium import webdriver
from selenium.webdriver.edge.options import Options as EdgeOptions
from selenium.webdriver.common.by import By
from selenium.webdriver.support.ui import WebDriverWait
from selenium.webdriver.support import expected_conditions as EC

def create_edge_driver():
    options = EdgeOptions()
    options.add_argument("--headless=new")
    options.add_argument("--disable-gpu")
    options.add_argument("--no-sandbox")
    options.add_argument("--disable-dev-shm-usage")
    options.add_argument("--use-fake-ui-for-media-stream")
    options.add_argument("--use-fake-device-for-media-stream")
    options.add_argument("--autoplay-policy=no-user-gesture-required")
    options.add_argument("--window-size=1280,900")
    
    driver = webdriver.Edge(options=options)
    driver.set_page_load_timeout(30)
    return driver

def test_continuous_conversational_voice_loop():
    import urllib.request
    try:
        urllib.request.urlopen("http://127.0.0.1:5000/assistant", timeout=2)
    except Exception:
        pytest.skip("Flask dev server not running on port 5000. Start server with 'python app.py' to run live Selenium tests.")

    driver = create_edge_driver()
    try:
        url = "http://127.0.0.1:5000/assistant"
        print(f"\n[Browser Test] Navigating to {url}...")
        driver.get(url)
        driver.execute_script("sessionStorage.clear();")
        driver.get(url)
        time.sleep(1)
        
        # Wait for page readiness and jarvisOrb initialization
        WebDriverWait(driver, 10).until(
            lambda d: d.execute_script("return typeof window.jarvisOrb !== 'undefined';")
        )
        WebDriverWait(driver, 10).until(
            EC.presence_of_element_located((By.ID, "jarvis-conv-label"))
        )
        print("[Browser Test] Page loaded. window.jarvisOrb is active.")

        # 1. Verify UI controls are present on 3D companion panel
        orb_toggle = driver.find_element(By.ID, "jarvis-conv-toggle")
        assert orb_toggle is not None
        orb_label_text = driver.find_element(By.ID, "jarvis-conv-label").get_attribute("textContent")
        assert "Start Hands-Free Conversation" in orb_label_text

        orb_badge_text = driver.find_element(By.ID, "jarvis-state-text").get_attribute("textContent").strip()
        assert orb_badge_text.upper() in ["READY", "IDLE", "WAKE WORD", "STANDBY"]

        # 2. Start Conversation Session
        print("[Browser Test] Clicking 'Start Hands-Free Conversation'...")
        driver.execute_script("window.jarvisOrb.startConversation();")
        
        WebDriverWait(driver, 5).until(
            lambda d: d.execute_script("return window.jarvisOrb.conversationState === 'listening';")
        )
        is_continuous = driver.execute_script("return window.jarvisOrb.isContinuous;")
        conv_state = driver.execute_script("return window.jarvisOrb.conversationState;")
        assert is_continuous is True, "isContinuous should be True after startConversation"
        assert conv_state == "listening", f"conversationState should be 'listening', got: {conv_state}"
        print(f"[Browser Test] Conversation started successfully! State: {conv_state}")

        # Verify button visual state updated
        orb_toggle_text = driver.find_element(By.ID, "jarvis-conv-label").get_attribute("textContent")
        assert "End Conversation" in orb_toggle_text

        pause_tools = driver.find_element(By.ID, "jarvis-active-conv-tools")
        assert "hidden" not in pause_tools.get_attribute("class")

        # 3. Simulate Turn 1 Spoken Command (Hands-Free)
        turn1_query = "How do I fix too much salt in curry?"
        print(f"\n[Browser Test] Turn 1: User speaks: '{turn1_query}'...")
        driver.execute_script("window.jarvisOrb.handleUserVoiceInput(arguments[0]);", turn1_query)

        # Check state transitions to 'processing' or 'speaking'
        processing_or_speaking = WebDriverWait(driver, 10).until(
            lambda d: d.execute_script("return ['processing', 'speaking'].includes(window.jarvisOrb.conversationState);")
        )
        assert processing_or_speaking is True
        print(f"[Browser Test] Turn 1 processing started. Current state: {driver.execute_script('return window.jarvisOrb.conversationState;')}")

        # Wait for speech synthesis and playback to complete and loop automatically back to 'listening'
        print("[Browser Test] Waiting for Maya to finish speaking and resume listening hands-free...")
        resumed_listening = WebDriverWait(driver, 40).until(
            lambda d: d.execute_script("return window.jarvisOrb.conversationState === 'listening' && window.jarvisOrb.turnCount >= 1;")
        )
        assert resumed_listening is True
        turn_count = driver.execute_script("return window.jarvisOrb.turnCount;")
        transcript = driver.execute_script("return window.jarvisOrb.transcriptText?.innerText || '';")
        print(f"[Browser Test] Turn 1 complete! Turns executed: {turn_count}")
        print(f"[Browser Test] Maya replied and hands-free listener auto-resumed: {driver.execute_script('return window.jarvisOrb.conversationState;')}")

        # 4. Simulate Turn 2 Spoken Command WITHOUT CLICKING ANY BUTTONS!
        turn2_query = "Give me a healthy high-protein vegetarian breakfast idea"
        print(f"\n[Browser Test] Turn 2: User speaks consecutive command hands-free: '{turn2_query}'...")
        driver.execute_script("window.jarvisOrb.handleUserVoiceInput(arguments[0]);", turn2_query)

        # Check state transitions
        processing2 = WebDriverWait(driver, 10).until(
            lambda d: d.execute_script("return ['processing', 'speaking'].includes(window.jarvisOrb.conversationState);")
        )
        assert processing2 is True

        # Wait for speech to complete and hands-free loop to auto-resume listening again
        print("[Browser Test] Waiting for Turn 2 speech output and automatic loop restart...")
        resumed_listening2 = WebDriverWait(driver, 40).until(
            lambda d: d.execute_script("return window.jarvisOrb.conversationState === 'listening' && window.jarvisOrb.turnCount >= 2;")
        )
        assert resumed_listening2 is True
        turn_count2 = driver.execute_script("return window.jarvisOrb.turnCount;")
        print(f"[Browser Test] Turn 2 complete hands-free! Total turns: {turn_count2}")
        print(f"[Browser Test] Hands-free listener resumed automatically for Turn 3: {driver.execute_script('return window.jarvisOrb.conversationState;')}")

        # 4.5. Simulate Turn 3 Spoken Command with Navigation to /use-first
        turn3_query = "What items are expiring soon?"
        print(f"\n[Browser Test] Turn 3: User speaks navigation command hands-free: '{turn3_query}'...")
        driver.execute_script("window.jarvisOrb.handleUserVoiceInput(arguments[0]);", turn3_query)

        print("[Browser Test] Waiting for Turn 3 speech output and navigation to /use-first...")
        WebDriverWait(driver, 45).until(
            lambda d: "/use-first" in d.current_url
        )
        print(f"[Browser Test] Successfully navigated! Current URL: {driver.current_url}")

        # Wait for jarvisOrb to initialize and restore listening state hands-free on the new page
        WebDriverWait(driver, 15).until(
            lambda d: d.execute_script("return typeof window.jarvisOrb !== 'undefined' && window.jarvisOrb.isContinuous === true && window.jarvisOrb.conversationState === 'listening';")
        )
        print(f"[Browser Test] Turn 3 hands-free session successfully restored across page navigation! State: {driver.execute_script('return window.jarvisOrb.conversationState;')}")

        # 5. Test Self-Echo Suppression Guard
        print("\n[Browser Test] Testing self-echo suppression guard...")
        # Artificially test: while speaking, does handleUserVoiceInput drop input?
        echo_dropped = driver.execute_script("""
            window.jarvisOrb.isSpeaking = true;
            const prevTurn = window.jarvisOrb.turnCount;
            window.jarvisOrb.handleUserVoiceInput('Maya repeating her own speech');
            window.jarvisOrb.isSpeaking = false;
            return window.jarvisOrb.turnCount === prevTurn;
        """)
        assert echo_dropped is True, "Self-echo was not suppressed while isSpeaking was true!"
        print("[Browser Test] Self-echo suppression verified: Maya will NOT transcribe her own voice.")

        # 6. Test Pause and Resume
        print("\n[Browser Test] Testing Pause and Resume controls...")
        driver.execute_script("window.jarvisOrb.pauseConversation();")
        WebDriverWait(driver, 5).until(
            lambda d: d.execute_script("return window.jarvisOrb.conversationState === 'paused' && window.jarvisOrb.isPaused === true;")
        )
        print("[Browser Test] Conversation paused successfully.")

        driver.execute_script("window.jarvisOrb.resumeConversation();")
        WebDriverWait(driver, 5).until(
            lambda d: d.execute_script("return window.jarvisOrb.conversationState === 'listening' && window.jarvisOrb.isPaused === false;")
        )
        print("[Browser Test] Conversation resumed successfully.")

        # 7. Test Language Selector Switch
        print("\n[Browser Test] Testing language selector...")
        driver.execute_script("window.jarvisOrb.setLanguage('ta-IN');")
        assert driver.execute_script("return window.jarvisOrb.selectedLang === 'ta-IN';")
        driver.execute_script("window.jarvisOrb.setLanguage('en-IN');")
        assert driver.execute_script("return window.jarvisOrb.selectedLang === 'en-IN';")
        print("[Browser Test] Bilingual language switching verified (en-IN and ta-IN).")

        # 8. Test End Conversation
        print("\n[Browser Test] Ending conversation session...")
        driver.execute_script("window.jarvisOrb.endConversation();")
        WebDriverWait(driver, 5).until(
            lambda d: d.execute_script("return window.jarvisOrb.isContinuous === false && window.jarvisOrb.conversationState === 'idle';")
        )
        
        # Verify UI reset on current page (floating panel has jarvis-conv-label)
        panel_label = driver.execute_script("return (document.getElementById('jarvis-conv-label')?.textContent || '').trim();")
        assert "Start" in panel_label and "Conversation" in panel_label, f"Expected 'Start Hands-Free Conversation', got: '{panel_label}'"
        print(f"[Browser Test] Conversation ended cleanly. State: idle. UI reset to start state ('{panel_label}').")

        # 9. Test "Hey Maya" Wake-Word Turns Voice Assistant ON from Standby/Idle
        print("\n[Browser Test] Testing 'Hey Maya' wake-word activation from standby/idle...")
        driver.execute_script("window.jarvisOrb.handleUserVoiceInput('Hey Maya');")
        WebDriverWait(driver, 10).until(
            lambda d: d.execute_script("return window.jarvisOrb.isContinuous === true;")
        )
        is_continuous_after_wake = driver.execute_script("return window.jarvisOrb.isContinuous;")
        assert is_continuous_after_wake is True, "Assistant should turn ON hands-free after saying 'Hey Maya'!"
        wake_label = driver.execute_script("return (document.getElementById('jarvis-conv-label')?.textContent || '').trim();")
        assert "End Conversation" in wake_label, f"Expected 'End Conversation', got '{wake_label}'"
        print("[Browser Test] 'Hey Maya' successfully turned the voice assistant ON hands-free!")

        print("\n=======================================================")
        print("ALL CONTINUOUS CONVERSATIONAL VOICE TESTS PASSED!")
        print("=======================================================")

    finally:
        driver.quit()

if __name__ == "__main__":
    test_continuous_conversational_voice_loop()
