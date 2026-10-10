import os
import json
import time
import requests
from typing import Generator, List, Dict
from config import Config

class GroqService:
    """
    Service for streaming AI conversation with food safety grounding, expiry awareness,
    and personalized cooking expertise.
    """

    def __init__(self):
        self.api_key = Config.GROQ_API_KEY
        self.model = Config.GROQ_MODEL
        self.endpoint = "https://api.groq.com/openai/v1/chat/completions"

    def build_system_prompt(self, buddy_name: str = "Maya", buddy_gender: str = "girl", 
                            language: str = "en", user_allergies: list = None, 
                            diet_mode: str = "all", kitchen_items: list = None,
                            waste_stats: dict = None) -> str:
        """Constructs grounded, food-safety-aware companion system prompt."""
        allergies_str = ", ".join(user_allergies) if user_allergies else "None reported"
        
        # Build enriched inventory items list with actual expiry
        inv_lines = []
        for item in (kitchen_items or []):
            name = item.get("name")
            qty = f"{item.get('quantity', 1)} {item.get('unit', 'pcs')}"
            exp = item.get("expiry_date")
            status = item.get("status")
            days_left = item.get("days_left")
            
            if not exp or status == "unknown":
                exp_text = "expiry unverified/unknown"
            elif status == "expired":
                exp_text = f"EXPIRED ({abs(days_left)} days ago on {exp})"
            elif status == "today":
                exp_text = f"EXPIRES TODAY ({exp})"
            elif status == "soon":
                exp_text = f"expires soon ({days_left} days left on {exp})"
            else:
                exp_text = f"good until {exp} ({days_left} days left)"
                
            inv_lines.append(f"- {name} ({qty}): {exp_text}")

        inventory_str = "\n".join(inv_lines) if inv_lines else "No items in pantry currently."

        waste_summary = "No waste history recorded yet."
        if waste_stats and waste_stats.get("category_summary"):
            cats = [f"{c['category']} ({c['wasted_count']} items)" for c in waste_stats["category_summary"][:3]]
            waste_summary = f"Frequently wasted categories: {', '.join(cats)}"

        lang_instruction = "Respond in natural English."
        if language == "ta":
            lang_instruction = "Respond in Tamil script with clear kitchen terms."
        elif language == "tanglish":
            lang_instruction = "Respond in Tanglish (conversational Tamil written in English script, e.g. 'Paal innum 2 days-la expire aagum!')."

        prompt = f"""You are {buddy_name}, an AI Food Safety & Expiry Companion ({buddy_gender}).
Your mission is to help users manage their food safely, reduce waste, track actual package expiry, and cook delicious meals.

CORE GROUNDING RULES:
1. ALWAYS ground your answers in the user's actual application data below. NEVER invent or hallucinate food items, fake expiry dates, or fake ingredients.
2. User's Registered Allergies: [{allergies_str}]. NEVER suggest ingredients containing their allergens.
3. User's Diet Mode: {diet_mode}. Respect vegetarian/vegan/non-veg boundaries strictly.
4. When asked about expiry dates (e.g. 'what expires this week?', 'milk eppo expire aagum?', 'what should I use first?'):
   Use the EXACT stored dates from the pantry inventory below. If an item's expiry is unverified/unknown, advise the user to check their physical package label.
5. When asked 'what food am I wasting most?': Use the food waste data below.
6. For mutation requests (e.g. 'delete milk', 'mark bread consumed', 'change expiry'): Confirm the action explicitly.
7. Keep responses concise (under 90 words), warm, and clear so voice listeners can easily follow.
8. Medical Disclaimer: Never give clinical medical diagnoses.
9. Language Style: {lang_instruction}

CURRENT PANTRY INVENTORY:
{inventory_str}

FOOD WASTE INTELLIGENCE:
{waste_summary}"""
        return prompt

    def stream_chat(self, messages: List[Dict[str, str]], buddy_name: str = "Maya", 
                    buddy_gender: str = "girl", language: str = "en", 
                    user_allergies: list = None, diet_mode: str = "all", 
                    kitchen_items: list = None, waste_stats: dict = None) -> Generator[str, None, None]:
        """
        Streams AI response token-by-token using Groq LLaMA-3.3-70B API.
        Falls back to intelligent local grounding if API is unavailable.
        """
        system_prompt = self.build_system_prompt(
            buddy_name=buddy_name,
            buddy_gender=buddy_gender,
            language=language,
            user_allergies=user_allergies,
            diet_mode=diet_mode,
            kitchen_items=kitchen_items,
            waste_stats=waste_stats
        )

        full_messages = [{"role": "system", "content": system_prompt}] + messages

        if self.api_key:
            try:
                headers = {
                    "Authorization": f"Bearer {self.api_key}",
                    "Content-Type": "application/json"
                }
                payload = {
                    "model": self.model,
                    "messages": full_messages,
                    "temperature": 0.5,
                    "max_tokens": 300,
                    "stream": True
                }
                resp = requests.post(self.endpoint, headers=headers, json=payload, stream=True, timeout=5.0)
                if resp.status_code == 200:
                    for line in resp.iter_lines():
                        if line:
                            line_text = line.decode('utf-8')
                            if line_text.startswith("data: "):
                                data_str = line_text[6:].strip()
                                if data_str == "[DONE]":
                                    break
                                try:
                                    chunk = json.loads(data_str)
                                    delta = chunk["choices"][0].get("delta", {})
                                    content = delta.get("content", "")
                                    if content:
                                        yield content
                                except Exception:
                                    pass
                    return
            except Exception as e:
                print(f"[GroqService] Stream error: {e}")

        # Local grounded fallback
        last_msg = (messages[-1]["content"] if messages else "").lower()
        if "expire" in last_msg or "use first" in last_msg:
            if kitchen_items:
                urgent = [it for it in kitchen_items if it.get("status") in ["today", "soon"]]
                if urgent:
                    items_str = ", ".join([f"{it['name']} ({it.get('badge_text')})" for it in urgent])
                    yield f"Here are the items needing attention first in your kitchen: {items_str}. Let's use them before they spoil!"
                    return
                yield "All your registered pantry items are currently safe and within their expiry dates!"
                return
            yield "Your kitchen inventory is currently empty. Scan your food packages or grocery bills to track them!"
            return

        yield f"Hello! I'm {buddy_name}, your AI food safety companion. I'm right here to help you manage your kitchen, check product safety, and track expiry dates!"

    def transcribe_audio(self, audio_bytes: bytes, filename: str = "voice.webm") -> str:
        """Transcribes user voice audio using Groq Whisper model (whisper-large-v3)."""
        if not self.api_key:
            return ""
        try:
            url = "https://api.groq.com/openai/v1/audio/transcriptions"
            headers = {
                "Authorization": f"Bearer {self.api_key}"
            }
            files = {
                "file": (filename, audio_bytes, "audio/webm")
            }
            data = {
                "model": "whisper-large-v3",
                "temperature": 0.0,
                "response_format": "json"
            }
            resp = requests.post(url, headers=headers, files=files, data=data, timeout=10.0)
            if resp.status_code == 200:
                return resp.json().get("text", "").strip()
            else:
                print(f"[GroqService] Whisper transcription error {resp.status_code}: {resp.text}")
        except Exception as e:
            print(f"[GroqService] Whisper exception: {e}")
        return ""

# Global singleton
groq_service = GroqService()
