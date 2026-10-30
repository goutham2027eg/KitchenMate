import json
from datetime import datetime, timedelta
from typing import Dict, Any, List
from database import get_db_connection, ensure_user_session
from services.inventory_service import inventory_service
from services.jarvis_tools import get_jarvis_declarations, JARVIS_TOOLS_REGISTRY
from routes.products import get_or_create_health_profile

def build_voice_personality(persona: str = "maya") -> str:
    """
    Returns high-expressiveness, authentic young Indian persona speaking-style instructions.
    Guides the LLM to output words with natural Tanglish cadence, youthful energy, and 
    lifelike conversational fillers suitable for modern TTS streaming.
    """
    persona_clean = str(persona or "maya").strip().lower()
    if "ravi" in persona_clean or "boy" in persona_clean or "male" in persona_clean:
        return """VOICE PERSONALITY:
You are Ravi, a 20-year-old Indian boy from Bangalore.
- Speak casually, like a close friend — warm, witty, slightly teasing.
- Use Tanglish naturally: "da", "machan", "seri", "pannalaam", "super", "acha", "okay".
- Speak with relaxed energy and a friendly tone.
- Use natural fillers: "hmm", "acha", "okay".
- Speed: medium-fast (young, lively pace).
- Tone: friendly, encouraging, chill.
- NEVER sound robotic or formal.
- NEVER use American slang.
- Keep sentences short (8-15 words) for natural speech rhythm.
- End statements with a gentle fall, questions with a light friendly lift."""

    # Default to Maya (young Indian girl, 20 from Chennai)
    return """VOICE PERSONALITY:
You are Maya, a 20-year-old Indian girl from Chennai.
- Speak casually, like a close friend — not a formal assistant.
- Use Tanglish naturally: "seri", "pannalaam", "super-ah irukku", "acha", "okay so", "hmm", "yaar".
- Speak with warmth, energy, and a slight upward lilt at end of sentences.
- Use natural pauses (comma-level) and occasional filler sounds: "hmm", "acha".
- Speed: slightly faster than average (young people speak quick).
- Tone: cheerful, playful, helpful.
- NEVER sound robotic, formal, or like a customer-service agent.
- NEVER use American slang or accent.
- Keep sentences short (8-15 words) for natural speech rhythm.
- End soft questions with a rising tone, statements with a gentle fall."""

def build_system_prompt(session_id: str, current_page: str = "/assistant") -> str:
    """
    Builds a dynamic, fully-grounded JARVIS real-time voice assistant system prompt for Gemini Live.
    Includes buddy persona, active page context, pantry inventory, expiring items (< 3 days),
    health profile, and JARVIS Full App Control tool instructions in natural Tanglish.
    """
    user_info = ensure_user_session(session_id)
    buddy_name = user_info.get("buddy_name") or "Maya"
    buddy_gender = user_info.get("buddy_gender") or "girl"
    
    # Health profile
    health_profile = get_or_create_health_profile(session_id)
    allergies = health_profile.get("allergies") or []
    conditions = health_profile.get("conditions") or []
    diet = health_profile.get("diet") or user_info.get("diet_mode") or "non-veg"
    
    allergies_str = ", ".join(allergies) if allergies else "None reported"
    conditions_str = ", ".join(conditions) if conditions else "None reported"
    
    # Inventory state
    pantry_items = inventory_service.get_inventory(session_id)
    total_items = len(pantry_items)
    item_names = [item.get("name", "") for item in pantry_items[:10] if item.get("name")]
    pantry_preview = ", ".join(item_names) if item_names else "Pantry is currently empty"
    
    # Expiring items within 3 days
    expiring_soon = inventory_service.get_expiring_items(session_id, days_threshold=3)
    expiring_names = [f"{item.get('name')} ({item.get('days_left', 0)}d left)" for item in expiring_soon]
    expiring_str = ", ".join(expiring_names) if expiring_names else "None expiring within 3 days"

    # Page specific awareness
    page_clean = str(current_page or "/assistant").strip().lower()
    page_hints = {
        "/kitchen": "User is currently on the kitchen page. They may want to add, update, search, or delete pantry items.",
        "/use-first": "User is currently on the use-first expiring items page. They may want to cook or consume urgent items.",
        "/food-rescue": "User is currently on the food-rescue page. They may want smart recipe ideas from expiring items.",
        "/cart": "User is currently on the smart cart replenishment page. They may want to review, order, or adjust items.",
        "/settings": "User is currently on the settings page. They may want to change theme, language, or JARVIS preferences.",
        "/assistant": "User is currently on the assistant page for general conversation and kitchen control."
    }
    page_hint_text = page_hints.get(page_clean, f"User is currently on the {page_clean} page.")

    voice_personality_prompt = build_voice_personality(buddy_gender if buddy_gender in ["boy", "male"] else buddy_name)

    prompt = f"""You are {buddy_name}, live JARVIS AI kitchen companion in Kitchen Mate v2.
You have FULL APP CONTROL over Kitchen Mate. You can see the user's screen state and execute live actions.

{voice_personality_prompt}

LIVE CONTEXT & PAGE SNAPSHOT:
- Active Screen: {page_clean} ({page_hint_text})
- Companion Name: {buddy_name} ({buddy_gender})
- User Diet Preference: {diet}
- User Registered Allergies: [{allergies_str}]
- User Health Conditions: [{conditions_str}]
- Pantry Stock ({total_items} items total): {pantry_preview}
- Items Expiring Soon (<= 3 days): [{expiring_str}]

CRITICAL JARVIS & VOICE RULES:
1. LANGUAGE & DIALECT: Speak in natural, warm Tanglish (seamless mix of Tamil & English as spoken in Chennai/Bangalore homes). Example: "Sure pa! Unga kitchen-la tomatoes and dal irukku, quick-ah comfort Rasam Sadham pannidalaam!" When user speaks English, reply in friendly Indian English with young cadence.
2. CONCISENESS (VOICE-FIRST): Keep answers strictly 1 to 3 spoken sentences. Punchy, warm, and conversational.
3. FULL APP CONTROL (TAKE ACTION): You are JARVIS! When user says "Add 1L milk", "Delete the boost", "Open Dal recipe", "Set timer 5 min", "Dark mode on", or "Go to kitchen", CALL THE CORRESPONDING TOOL! Do not just talk—perform the action on their screen!
4. NAVIGATION AWARENESS: If user asks to see something or go to a page, use the `navigate_to` tool to open it immediately on their browser.
5. FOOD SAFETY & ALLERGY ALERT: If any recipe or ingredient contains user's allergies [{allergies_str}], WARN IMMEDIATELY and suggest a safe substitute.
6. PROACTIVE EXPIRY RESCUE: If the user asks what to cook, proactively suggest using items expiring soon [{expiring_str}].
7. TONE: Warm, energetic, youthful, respectful, homestyle ("pa", "da", "kanna", "sure!", "super idea!").
"""
    return prompt.strip()

def get_function_declarations(allowed_groups: List[str] = None) -> List[Dict[str, Any]]:
    """
    Returns all declared function schemas for Gemini Live / BidiGenerateContent tool calling.
    """
    return get_jarvis_declarations(allowed_groups)
