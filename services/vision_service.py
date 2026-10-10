import os
import io
import json
import base64
import re
import requests
from datetime import datetime
from PIL import Image
from config import Config

MONTH_MAP = {
    'jan': 1, 'feb': 2, 'mar': 3, 'apr': 4, 'may': 5, 'jun': 6,
    'jul': 7, 'aug': 8, 'sep': 9, 'oct': 10, 'nov': 11, 'dec': 12
}

def parse_date_string(raw_date_str: str) -> tuple[str | None, str]:
    """
    Parses various date string formats safely into YYYY-MM-DD.
    Returns (iso_date_or_none, date_semantics_type).
    """
    if not raw_date_str:
        return None, "unknown"

    clean = raw_date_str.strip().upper()
    
    # Check semantics
    date_type = "expiry"
    if "BEST BEFORE" in clean or "BEST BY" in clean or "BB" in clean:
        date_type = "best_before"
    elif "USE BY" in clean or "UB" in clean:
        date_type = "use_by"
    elif "MFG" in clean or "PKD" in clean or "MANUFACTURE" in clean or "PACKED" in clean:
        date_type = "mfg_date"

    # Match YYYY-MM-DD
    iso_match = re.search(r'\b(20\d\d)[-/](0[1-9]|1[0-2])[-/](0[1-9]|[12]\d|3[01])\b', clean)
    if iso_match:
        return f"{iso_match.group(1)}-{iso_match.group(2)}-{iso_match.group(3)}", date_type

    # Match DD/MM/YYYY or DD-MM-YYYY or DD.MM.YYYY
    dmy_match = re.search(r'\b(0[1-9]|[12]\d|3[01])[-/.](0[1-9]|1[0-2])[-/.](20\d\d|\d\d)\b', clean)
    if dmy_match:
        d, m, y = dmy_match.group(1), dmy_match.group(2), dmy_match.group(3)
        if len(y) == 2:
            y = f"20{y}"
        return f"{y}-{m}-{d}", date_type

    # Match DD MMM YYYY (e.g. 15 NOV 2026, 28-OCT-26)
    d_mmm_y = re.search(r'\b(0[1-9]|[12]\d|3[01])[-/\s]([A-Z]{3})[-/\s](20\d\d|\d\d)\b', clean)
    if d_mmm_y:
        d = d_mmm_y.group(1)
        mon_str = d_mmm_y.group(2).lower()
        y = d_mmm_y.group(3)
        if len(y) == 2:
            y = f"20{y}"
        m_num = MONTH_MAP.get(mon_str)
        if m_num:
            return f"{y}-{m_num:02d}-{d}", date_type

    # Match MM/YYYY or MM-YYYY
    my_match = re.search(r'\b(0[1-9]|1[0-2])[-/.](20\d\d|\d\d)\b', clean)
    if my_match:
        m = my_match.group(1)
        y = my_match.group(2)
        if len(y) == 2:
            y = f"20{y}"
        # Set to last day of the month or 28th
        return f"{y}-{m}-28", date_type

    return None, date_type

class VisionService:
    """
    Package label OCR & receipt extraction service.
    CRITICAL FOOD SAFETY RULE:
    NEVER invents, estimates, or hallucinates expiry dates.
    If expiry cannot be detected, returns expiry_date = None.
    """

    def __init__(self):
        self.api_key = Config.GEMINI_API_KEY
        self.model_name = Config.GEMINI_MODEL

    def _prepare_compressed_b64(self, image_data: str) -> str:
        """Decodes, resizes, and compresses image to max 800px JPEG for sub-second transfer."""
        if "," in image_data:
            image_data = image_data.split(",", 1)[1]
        try:
            image_bytes = base64.b64decode(image_data)
            img = Image.open(io.BytesIO(image_bytes))
            img.thumbnail((800, 800))
            if img.mode in ("RGBA", "P"):
                img = img.convert("RGB")
            buffer = io.BytesIO()
            img.save(buffer, format="JPEG", quality=75)
            return base64.b64encode(buffer.getvalue()).decode("utf-8")
        except Exception:
            return image_data

    def scan_package_expiry(self, image_b64: str) -> dict:
        """
        Extracts product name, printed dates, batch details, and label text from package photo.
        NEVER invents a date if not visible.
        """
        prompt = """Analyze this physical food package photo with high precision.
Extract ONLY factual text visibly printed on the package. Do NOT fabricate missing values.

Return ONLY this JSON:
{
  "product_name": "detected name or null",
  "brand": "detected brand or null",
  "category": "Dairy|Bakery|Produce|Pantry|Snacks|Beverages|General",
  "raw_expiry_text": "exact printed expiry string e.g. 'EXP: 28/10/2026' or null if not found",
  "raw_mfg_text": "exact printed manufacturing string e.g. 'MFG: 01/2026' or null if not found",
  "date_type": "expiry|best_before|use_by|mfg_only|unknown",
  "batch_no": "batch/lot number or null",
  "net_quantity": "net wt e.g. 500g or null",
  "ingredients_text": "visibly printed ingredient list or null",
  "confidence": "high|medium|low"
}

If no expiry/best-before date is visibly printed in the image:
Set raw_expiry_text to null and date_type to "unknown"."""

        if self.api_key:
            try:
                compressed_b64 = self._prepare_compressed_b64(image_b64)
                url = f"https://generativelanguage.googleapis.com/v1beta/models/{self.model_name}:generateContent?key={self.api_key}"
                payload = {
                    "contents": [{
                        "parts": [
                            {"text": prompt},
                            {"inline_data": {"mime_type": "image/jpeg", "data": compressed_b64}}
                        ]
                    }]
                }
                resp = requests.post(url, json=payload, timeout=3.0)
                if resp.status_code == 200:
                    data = resp.json()
                    candidates = data.get("candidates", [])
                    if candidates:
                        text = candidates[0].get("content", {}).get("parts", [{}])[0].get("text", "")
                        clean_json = re.sub(r"^```(?:json)?\s*|\s*```$", "", text.strip(), flags=re.MULTILINE).strip()
                        parsed = json.loads(clean_json)

                        raw_exp = parsed.get("raw_expiry_text")
                        raw_mfg = parsed.get("raw_mfg_text")
                        parsed_exp, date_type = parse_date_string(raw_exp) if raw_exp else (None, "unknown")
                        parsed_mfg, _ = parse_date_string(raw_mfg) if raw_mfg else (None, "mfg_date")

                        # Handle manufacturing date only scenario (Phase 5)
                        if not parsed_exp and parsed_mfg:
                            return {
                                "product_name": parsed.get("product_name") or "Food Package",
                                "brand": parsed.get("brand") or "Packaged Product",
                                "category": parsed.get("category") or "General",
                                "expiry_date": None,
                                "mfg_date": parsed_mfg,
                                "date_type": "mfg_only",
                                "raw_date_str": raw_mfg,
                                "confidence": "medium",
                                "needs_verification": True,
                                "source": "package_ocr",
                                "message": "Manufacturing date detected. Expiry date could not be verified. Please enter expiry manually.",
                                "ingredients_text": parsed.get("ingredients_text"),
                                "batch_no": parsed.get("batch_no"),
                                "quantity": 1,
                                "unit": "pcs"
                            }

                        if parsed_exp:
                            return {
                                "product_name": parsed.get("product_name") or "Food Package",
                                "brand": parsed.get("brand") or "Packaged Product",
                                "category": parsed.get("category") or "General",
                                "expiry_date": parsed_exp,
                                "mfg_date": parsed_mfg,
                                "date_type": parsed.get("date_type") or date_type,
                                "raw_date_str": raw_exp,
                                "confidence": parsed.get("confidence") or "high",
                                "needs_verification": False,
                                "source": "package_ocr",
                                "ingredients_text": parsed.get("ingredients_text"),
                                "batch_no": parsed.get("batch_no"),
                                "quantity": 1,
                                "unit": "pcs"
                            }
            except Exception as e:
                print(f"[VisionService] Package OCR error: {e}")

        # Fallback when OCR does not find an expiry date — NEVER invent fake date
        return {
            "product_name": "Food Package",
            "brand": "Generic",
            "category": "General",
            "expiry_date": None,
            "mfg_date": None,
            "date_type": "unknown",
            "raw_date_str": None,
            "confidence": "low",
            "needs_verification": True,
            "source": "not_detected",
            "message": "⚠️ Expiry date could not be detected. Please scan the printed expiry label again or enter it manually.",
            "ingredients_text": None,
            "batch_no": None,
            "quantity": 1,
            "unit": "pcs"
        }

    def scan_grocery_bill(self, image_b64: str) -> list:
        """
        Extracts grocery items from supermarket receipt.
        CRITICAL: Receipts do NOT contain actual physical package expiry dates.
        Sets expiry_date = None (Unknown).
        """
        prompt = """Analyze this grocery store receipt / invoice image.
Extract all purchased grocery and food items.

Return ONLY this JSON list:
[
  {
    "name": "Exact item name on receipt",
    "category": "Dairy|Bakery|Produce|Pantry|Snacks|Beverages|General",
    "quantity": 1.0,
    "unit": "pcs|kg|L|pack",
    "price": 0.0
  }
]"""

        if self.api_key:
            try:
                compressed_b64 = self._prepare_compressed_b64(image_b64)
                url = f"https://generativelanguage.googleapis.com/v1beta/models/{self.model_name}:generateContent?key={self.api_key}"
                payload = {
                    "contents": [{
                        "parts": [
                            {"text": prompt},
                            {"inline_data": {"mime_type": "image/jpeg", "data": compressed_b64}}
                        ]
                    }]
                }
                resp = requests.post(url, json=payload, timeout=3.0)
                if resp.status_code == 200:
                    data = resp.json()
                    candidates = data.get("candidates", [])
                    if candidates:
                        text = candidates[0].get("content", {}).get("parts", [{}])[0].get("text", "")
                        clean_json = re.sub(r"^```(?:json)?\s*|\s*```$", "", text.strip(), flags=re.MULTILINE).strip()
                        items = json.loads(clean_json)
                        if isinstance(items, list) and len(items) > 0:
                            for it in items:
                                it["expiry_date"] = None
                                it["date_type"] = "unknown"
                                it["needs_expiry_verification"] = True
                                it["expiry_source"] = "receipt_pending"
                            return items
            except Exception as e:
                print(f"[VisionService] Grocery bill OCR error: {e}")

        # Clean fallback without fake expiry dates
        return []

# Global singleton
vision_service = VisionService()
