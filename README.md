# 🍳 Kitchen Mate v2 — Your AI Cooking Friend

> A production-ready, voice-first AI smart kitchen assistant for beginners, students, bachelors, and home cooks. Complete with real-time streaming voice conversation, character personalization (Maya/Ravi), product ingredient safety analysis, and automated expiry tracking.

---

## 🌟 Key Highlights

- **🎙️ Real-Time Voice AI**: Natural cooking conversation with live Speech-to-Text transcript and gender-matched speech synthesis.
- **👩‍🍳 Character Personalization**: Choose between **Maya (Girl)** or **Ravi (Boy)** and name your companion.
- **📸 Gemini Vision Package OCR**: Take a photo of any food package to detect product title, expiry/best-before dates, and batch number.
- **🔍 Barcode & Ingredient Health Analysis**: OpenFoodFacts integration + Gemini AI additive risk classification, allergen warnings, health score (0–100), and cleaner Indian pantry alternatives.
- **🧾 Grocery Bill Bulk Add**: Upload a supermarket receipt to automatically extract and populate all pantry items in one tap.
- **⏳ Use First Prioritization**: Color-coded urgency alerts for items expiring today or within 3 days.
- **🍲 Food Rescue & Indian Seed Recipes**: Live recipe ranking based on existing kitchen ingredients (Comfort Dal Rice, Spicy Tomato Egg Toast, Curd Rice, Masala Maggi, Desi Chai).
- **⚡ Real-Time Multi-Tab Sync (SSE)**: Instant inventory and notification synchronization across tabs and devices.
- **🚀 Zero Login Friction**: Secure cookie session-based tracking.

---

## 🛠️ Tech Stack

| Layer | Technology |
|---|---|
| **Backend** | Python 3.12, Flask 3.0, SQLite (WAL mode) |
| **Frontend** | HTML5, Tailwind CSS (CDN), Vanilla JavaScript |
| **Design System** | Warm Amber & Emerald Palette, Plus Jakarta Sans, Chibi SVG Avatars |
| **Voice Engine** | Web Speech API (Recognition) + SpeechSynthesis (Output) |
| **Conversational AI** | Groq API (`llama-3.3-70b-versatile`) with Streaming |
| **Vision AI** | Google Gemini 1.5 Flash (`google-generativeai`) |
| **Real-time Engine** | Server-Sent Events (SSE) with Session Scoping |
| **Scheduler** | APScheduler (automated expiry alerts) |
| **Deployment** | Render.com / Gunicorn (`render.yaml`, `Procfile`) |

---

## 📂 Project Architecture

```
Kitchen-Mate-v2/
├── app.py                      # Flask Application Factory & Route Registration
├── config.py                   # Configuration & Environment Variables
├── database.py                 # SQLite Schema, WAL connection pool & 5 Seed Recipes
├── wsgi.py                     # Production Entrypoint
├── requirements.txt            # Python Dependencies
├── Procfile                    # Render / Gunicorn Execution Command
├── render.yaml                 # Render Infrastructure as Code (IaC)
├── .env.example                # Sample Environment Template
├── routes/
│   ├── chat.py                 # /api/chat Streaming SSE & Conversation History
│   ├── kitchen.py              # /api/inventory CRUD, Stats & Expiry Status
│   ├── recipes.py              # /api/recipes & Food Rescue Match Scoring
│   ├── scan.py                 # Package OCR, Barcode Health Score & Bill Scanner
│   ├── events.py               # /api/events Real-Time SSE Stream with Heartbeat
│   └── settings.py             # Companion Customization, Allergies, Data Export/Reset
├── services/
│   ├── groq_service.py         # Groq LLM Streaming Client + Persona Fallback
│   ├── vision_service.py       # Gemini Vision Package & Grocery Bill OCR
│   ├── ingredient_service.py   # OpenFoodFacts Lookup + Additives & Allergen Analysis
│   ├── inventory_service.py    # Inventory Business Logic & Expiry Calculations
│   ├── recipe_service.py       # Smart Pantry Recipe Matching Algorithm
│   ├── event_manager.py        # Thread-safe SSE Subscriber Queues
│   └── scheduler_service.py    # APScheduler Expiry Scanner
├── templates/
│   ├── base.html               # Responsive Shell (Desktop Sidebar + Mobile Bottom Nav)
│   ├── onboarding.html         # 3-Screen Companion Wizard Modal
│   ├── assistant.html          # Main Voice & Chat Assistant
│   ├── kitchen.html            # My Kitchen Inventory Grid & Add Modal
│   ├── use_first.html          # Urgent Expiry Prioritization
│   ├── food_rescue.html        # AI Recipe Matcher & Step-by-step Modal
│   ├── scan_food.html          # Camera Scanner & Ingredient Safety Report Modal
│   └── settings.html           # Companion Renaming, Voice, Theme & Allergies
├── static/
│   ├── css/
│   │   ├── style.css           # Micro-animations, Mic visual states, Waveform
│   │   └── themes.css          # Color tokens (Light/Dark mode) & Typography
│   ├── js/
│   │   ├── app.js              # Global Toasts, Theme Manager, Onboarding
│   │   ├── voice.js            # Web Speech API recognition & speech output
│   │   ├── chat.js             # AI Message Streaming & Bubble Rendering
│   │   ├── scan.js             # Camera viewfinder, OCR processing & Modals
│   │   └── sse.js              # Real-Time SSE listener & Connection Indicator
│   └── img/
│       ├── maya.svg            # Maya Chef Girl Vector Illustration
│       └── ravi.svg            # Ravi Chef Boy Vector Illustration
└── tests/
    └── test_app.py             # Automated Pytest Suite
```

---

## 🚀 Quick Start (Run Locally)

### 1. Clone & Install Dependencies
```bash
# Clone the repository
git clone https://github.com/your-username/kitchen-mate-v2.git
cd kitchen-mate-v2

# Create and activate a virtual environment
python -m venv venv
# On Windows:
venv\Scripts\activate
# On Linux/macOS:
source venv/bin/activate

# Install dependencies
pip install -r requirements.txt
```

### 2. Configure Environment Variables
Copy `.env.example` to `.env`:
```bash
cp .env.example .env
```
*(Optional: Add your `GROQ_API_KEY` and `GEMINI_API_KEY`. If left blank, smart simulated fallbacks allow 100% offline demonstration without crashing!)*

### 3. Run the App
```bash
python app.py
```
Open your browser at **`http://localhost:5000`**.

---

## 🧪 Running Tests
```bash
pytest tests/test_app.py -v
```

---

## ☁️ Deploy to Render.com

1. Create a new repository on GitHub and push your code.
2. In Render Dashboard, click **New +** → **Blueprint**.
3. Select your repository. Render will automatically detect `render.yaml`.
4. Add `GROQ_API_KEY` and `GEMINI_API_KEY` under Environment Variables.
5. Click **Apply**. Your app will deploy with a live HTTPS URL!

---

## 📄 License
MIT License. Built with passion for home cooks everywhere.
