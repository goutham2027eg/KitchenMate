# Kitchen Mate - Intelligent Kitchen Management & Food Rescue System

> A production-ready, intelligent kitchen management web platform designed to eliminate household food waste, automate pantry inventory tracking, ensure dietary and allergen safety, and deliver algorithmic recipe matching based on available ingredients.

---

## Core Capabilities

- **Pantry Inventory Intelligence**: Track stock levels, categories, shelf life, and storage conditions with real-time updates.
- **Expiry Urgency Engine**: Multi-tiered classification (expired, expiring today, urgent within 3 days, safe) with automated waste prevention prioritization.
- **Computer Vision & Package OCR**: Capture food packaging photos to extract product titles, expiry dates, and batch information via Google Gemini Vision.
- **Barcode & Health Analysis**: OpenFoodFacts integration combined with additive risk classification, allergen detection, nutritional quality scores (0-100), and healthy Indian pantry substitutions.
- **Grocery Bill Bulk Ingestion**: Supermarket receipt parsing to ingest multiple pantry items in a single scan.
- **Algorithmic Food Rescue**: Dynamic recipe ranking based on ingredients currently in stock, prioritizing items nearing expiration.
- **Smart Cart Replenishment**: Automated shopping list generation predicting replenishment needs based on inventory thresholds and consumption velocity.
- **Kitchen Analytics & Waste Telemetry**: Visual telemetry tracking monthly money saved, food waste reduced (kg), pantry health score, and inventory trends.
- **Real-Time Synchronization (SSE)**: Cross-tab and multi-device state synchronization via Server-Sent Events.

---

## Technical Stack

| Layer | Technology |
|---|---|
| **Backend** | Python 3.12, Flask 3.0, SQLite (WAL mode) |
| **Frontend** | HTML5, Tailwind CSS, Vanilla JavaScript, Chart.js, Three.js |
| **Vision AI** | Google Gemini 1.5 Flash (`google-generativeai`) |
| **Real-time Engine** | Server-Sent Events (SSE) with Session Scoping |
| **Task Scheduling** | APScheduler (Automated Expiry Checks) |
| **Testing** | Pytest, Selenium Headless, SQLite Fixtures |
| **Deployment** | Gunicorn / Render.com (`Procfile`, `render.yaml`) |

---

## Directory Architecture

```
food project/
├── app.py                      # Flask application factory, routes and error handling
├── config.py                   # Central configuration and environment settings
├── database.py                 # SQLite schema, WAL connection pool, and seed data
├── wsgi.py                     # Production WSGI entry point
├── requirements.txt            # Python dependencies
├── Procfile                    # Deployment execution command
├── render.yaml                 # Infrastructure deployment configuration
├── .env.example                # Sample environment template
├── routes/
│   ├── kitchen.py              # /api/inventory CRUD, stock levels, and expiry status
│   ├── recipes.py              # /api/recipes, food rescue scoring, and cooking steps
│   ├── scan.py                 # OCR bill scanner and barcode nutrition safety
│   ├── events.py               # /api/events SSE stream and client broadcast
│   └── settings.py             # User profile, dietary constraints, allergens, and export
├── services/
│   ├── inventory_service.py    # Inventory calculations and stock state management
│   ├── recipe_service.py       # Pantry recipe matching and food rescue algorithms
│   ├── replenishment_service.py# Smart cart auto-replenishment calculations
│   ├── insights_service.py     # Waste metrics, cost savings, and telemetry aggregates
│   ├── ingredient_service.py   # Nutrition analysis and additive risk scoring
│   ├── vision_service.py       # Receipt OCR and package expiry detection
│   ├── event_manager.py        # SSE pub/sub queue management
│   └── scheduler_service.py    # Background task scheduler
├── templates/
│   ├── base.html               # Master layout with responsive sidebar and navigation
│   ├── kitchen.html            # Pantry management dashboard and item modal
│   ├── use_first.html          # Urgency prioritization board
│   ├── food_rescue.html        # Recipe suggestion and cooking guide
│   ├── scan_food.html          # Camera scanner, receipt OCR, and safety report
│   ├── cart.html               # Smart replenishment shopping cart
│   ├── insights.html           # Kitchen analytics and waste metrics dashboard
│   ├── onboarding.html         # Dietary preference and allergen setup wizard
│   └── settings.html           # Configuration, preferences, and data management
├── static/
│   ├── css/
│   │   ├── style.css           # Core styling and typography
│   │   ├── motion.css          # UI transitions and animation frames
│   │   └── premium.css         # Glassmorphism effects and surface tokens
│   ├── js/
│   │   ├── app.js              # Global modals, toasts, and onboarding controller
│   │   ├── kitchen_3d.js       # Three.js pantry visualization
│   │   ├── cart.js             # Cart interactions and replenishment triggers
│   │   ├── scan.js             # Camera OCR and barcode handler
│   │   └── sse.js              # Real-time event synchronization
│   └── img/
│       └── favicon.svg         # Application icon
└── tests/
    ├── fixtures/               # Seed data for repeatable test execution
    ├── test_app.py             # Core API endpoints and database integrity
    ├── test_audit_suite.py     # System audit and data consistency tests
    ├── test_motion.py          # UI routes and asset validation
    ├── test_smart_cart.py      # Cart logic and replenishment algorithms
    └── test_ui.py              # Template rendering and DOM element assertions
```

---

## Local Setup

### 1. Prerequisites and Installation
```bash
# Clone the repository
git clone https://github.com/your-username/kitchen-mate.git
cd "kitchen-mate/food project"

# Create and activate virtual environment
python -m venv venv
# On Windows:
venv\Scripts\activate
# On Linux/macOS:
source venv/bin/activate

# Install dependencies
pip install -r requirements.txt
```

### 2. Environment Configuration
Copy `.env.example` to `.env`:
```bash
cp .env.example .env
```
Configure your keys as needed. The platform includes offline heuristic fallbacks for receipt OCR and barcode lookup when external API keys are not supplied.

### 3. Start the Server
```bash
python app.py
```
Access the application at `http://localhost:5000`.

---

## Test Suite Execution

Run the complete automated test suite:
```bash
pytest tests -v
```

---

## Deployment

The application is configured for deployment on any standard WSGI platform:
1. Ensure `Procfile` and `render.yaml` are present at the root of the deployment directory.
2. Supply required environment variables (`SECRET_KEY`, `GEMINI_API_KEY`, etc.).
3. Deploy via your preferred hosting service (Render, Railway, or Linux VPS with Gunicorn).

---

## License
MIT License.
