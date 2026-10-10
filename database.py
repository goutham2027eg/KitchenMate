import sqlite3
import json
import os
from datetime import datetime
from config import Config

def get_db_connection():
    """Returns a thread-safe sqlite3 connection with Row factory enabled."""
    conn = sqlite3.connect(Config.DATABASE_PATH, timeout=60.0, isolation_level=None)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA busy_timeout = 60000")
    return conn

def init_db():
    """Initializes the SQLite database tables and inserts seed data if empty."""
    os.makedirs(os.path.dirname(os.path.abspath(Config.DATABASE_PATH)), exist_ok=True)
    conn = get_db_connection()
    try:
        conn.execute("PRAGMA journal_mode = WAL")
    except Exception:
        pass
    cursor = conn.cursor()

    # 1. Users table (session-scoped)
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS users (
            session_id TEXT PRIMARY KEY,
            buddy_gender TEXT DEFAULT 'girl',
            buddy_name TEXT DEFAULT 'Maya',
            theme TEXT DEFAULT 'light',
            language TEXT DEFAULT 'en',
            voice_preference TEXT DEFAULT 'auto',
            allergies TEXT DEFAULT '[]',
            diet_mode TEXT DEFAULT 'all',
            skill_level TEXT DEFAULT 'beginner',
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    """)

    # 2. Inventory table (supports nullable expiry_date when unknown, date semantics & lifecycle status)
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS inventory (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            session_id TEXT NOT NULL,
            name TEXT NOT NULL,
            category TEXT DEFAULT 'General',
            quantity REAL DEFAULT 1.0,
            unit TEXT DEFAULT 'pcs',
            expiry_date TEXT,
            date_type TEXT DEFAULT 'expiry',
            expiry_confidence TEXT DEFAULT 'manual',
            expiry_source TEXT DEFAULT 'manual',
            status TEXT DEFAULT 'active',
            cost REAL DEFAULT 0.0,
            added_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            consumed_at TIMESTAMP,
            discarded_at TIMESTAMP,
            FOREIGN KEY (session_id) REFERENCES users (session_id) ON DELETE CASCADE
        )
    """)

    # Safe migration for existing DBs if columns are missing in inventory
    cursor.execute("PRAGMA table_info(inventory)")
    existing_cols = [col["name"] for col in cursor.fetchall()]
    if "date_type" not in existing_cols:
        cursor.execute("ALTER TABLE inventory ADD COLUMN date_type TEXT DEFAULT 'expiry'")
    if "expiry_confidence" not in existing_cols:
        cursor.execute("ALTER TABLE inventory ADD COLUMN expiry_confidence TEXT DEFAULT 'manual'")
    if "expiry_source" not in existing_cols:
        cursor.execute("ALTER TABLE inventory ADD COLUMN expiry_source TEXT DEFAULT 'manual'")
    if "status" not in existing_cols:
        cursor.execute("ALTER TABLE inventory ADD COLUMN status TEXT DEFAULT 'active'")
    if "cost" not in existing_cols:
        cursor.execute("ALTER TABLE inventory ADD COLUMN cost REAL DEFAULT 0.0")
    if "consumed_at" not in existing_cols:
        cursor.execute("ALTER TABLE inventory ADD COLUMN consumed_at TIMESTAMP")
    if "discarded_at" not in existing_cols:
        cursor.execute("ALTER TABLE inventory ADD COLUMN discarded_at TIMESTAMP")

    # 3. Chat history table
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS chat_history (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            session_id TEXT NOT NULL,
            role TEXT NOT NULL,
            content TEXT NOT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (session_id) REFERENCES users (session_id) ON DELETE CASCADE
        )
    """)

    # 4. Product scans table
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS product_scans (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            session_id TEXT NOT NULL,
            barcode TEXT,
            product_name TEXT NOT NULL,
            brand TEXT,
            ingredients_text TEXT,
            nutrition_json TEXT,
            health_score INTEGER,
            verdict TEXT DEFAULT 'healthy',
            personal_safety_json TEXT,
            diet_compatibility_json TEXT,
            analysis_json TEXT,
            scanned_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (session_id) REFERENCES users (session_id) ON DELETE CASCADE
        )
    """)

    # Safe migration for existing product_scans table columns
    cursor.execute("PRAGMA table_info(product_scans)")
    scan_cols = [col["name"] for col in cursor.fetchall()]
    if "brand" not in scan_cols:
        cursor.execute("ALTER TABLE product_scans ADD COLUMN brand TEXT")
    if "nutrition_json" not in scan_cols:
        cursor.execute("ALTER TABLE product_scans ADD COLUMN nutrition_json TEXT")
    if "personal_safety_json" not in scan_cols:
        cursor.execute("ALTER TABLE product_scans ADD COLUMN personal_safety_json TEXT")
    if "diet_compatibility_json" not in scan_cols:
        cursor.execute("ALTER TABLE product_scans ADD COLUMN diet_compatibility_json TEXT")
    if "analysis_json" not in scan_cols:
        cursor.execute("ALTER TABLE product_scans ADD COLUMN analysis_json TEXT")

    # 4b. AI product ingredients cache table
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS product_ingredients (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            barcode TEXT,
            product_name TEXT NOT NULL,
            brand TEXT,
            ingredients_text TEXT,
            nutrition_json TEXT,
            source TEXT,
            confidence TEXT DEFAULT 'high',
            cached_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    """)

    # 4c. User scan history and data verification tracking table
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS user_scans (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            session_id TEXT NOT NULL,
            barcode TEXT,
            product_name TEXT NOT NULL,
            source TEXT,
            was_edited INTEGER DEFAULT 0,
            original_name TEXT,
            scanned_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (session_id) REFERENCES users (session_id) ON DELETE CASCADE
        )
    """)

    # 4d. Idempotent Expiry Reminders Table (Phase 14)
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS reminders (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            session_id TEXT NOT NULL,
            item_id INTEGER NOT NULL,
            reminder_type TEXT NOT NULL,
            scheduled_date TEXT NOT NULL,
            is_sent INTEGER DEFAULT 0,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (session_id) REFERENCES users (session_id) ON DELETE CASCADE,
            FOREIGN KEY (item_id) REFERENCES inventory (id) ON DELETE CASCADE,
            UNIQUE (session_id, item_id, reminder_type)
        )
    """)

    # 4e. Food Waste Intelligence Tracking Table (Phase 16)
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS food_waste (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            session_id TEXT NOT NULL,
            item_id INTEGER,
            item_name TEXT NOT NULL,
            category TEXT DEFAULT 'General',
            quantity REAL DEFAULT 1.0,
            unit TEXT DEFAULT 'pcs',
            reason TEXT DEFAULT 'expired',
            cost REAL DEFAULT 0.0,
            wasted_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (session_id) REFERENCES users (session_id) ON DELETE CASCADE
        )
    """)

    # 5. Recipes table (supports seed recipes + AI Chef Inheritance Family Recipes)
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS recipes (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            family_id TEXT,
            source_person TEXT DEFAULT 'Amma',
            recipe_name TEXT,
            title TEXT,
            description TEXT,
            category TEXT DEFAULT 'Indian',
            occasion TEXT DEFAULT 'Daily',
            ingredients_json TEXT NOT NULL,
            steps_json TEXT NOT NULL,
            cooking_time_minutes INTEGER DEFAULT 20,
            cook_time INTEGER DEFAULT 20,
            serves INTEGER DEFAULT 4,
            tips TEXT,
            difficulty TEXT DEFAULT 'Easy',
            audio_path TEXT,
            audio_segments_json TEXT,
            image_url TEXT,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    """)

    # Safe migration for existing recipes table
    cursor.execute("PRAGMA table_info(recipes)")
    recipe_cols = [col["name"] for col in cursor.fetchall()]
    if "family_id" not in recipe_cols:
        cursor.execute("ALTER TABLE recipes ADD COLUMN family_id TEXT")
    if "source_person" not in recipe_cols:
        cursor.execute("ALTER TABLE recipes ADD COLUMN source_person TEXT DEFAULT 'Amma'")
    if "recipe_name" not in recipe_cols:
        cursor.execute("ALTER TABLE recipes ADD COLUMN recipe_name TEXT")
    if "occasion" not in recipe_cols:
        cursor.execute("ALTER TABLE recipes ADD COLUMN occasion TEXT DEFAULT 'Daily'")
    if "cooking_time_minutes" not in recipe_cols:
        cursor.execute("ALTER TABLE recipes ADD COLUMN cooking_time_minutes INTEGER DEFAULT 20")
    if "serves" not in recipe_cols:
        cursor.execute("ALTER TABLE recipes ADD COLUMN serves INTEGER DEFAULT 4")
    if "tips" not in recipe_cols:
        cursor.execute("ALTER TABLE recipes ADD COLUMN tips TEXT")
    if "audio_path" not in recipe_cols:
        cursor.execute("ALTER TABLE recipes ADD COLUMN audio_path TEXT")
    if "audio_segments_json" not in recipe_cols:
        cursor.execute("ALTER TABLE recipes ADD COLUMN audio_segments_json TEXT")
    # Ensure recipe_name is populated for all existing rows
    cursor.execute("UPDATE recipes SET recipe_name = COALESCE(recipe_name, title, 'Family Recipe') WHERE recipe_name IS NULL")
    cursor.execute("UPDATE recipes SET source_person = COALESCE(source_person, 'Paati') WHERE source_person IS NULL")

    # 6. Shopping list table
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS shopping_list (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            session_id TEXT NOT NULL,
            name TEXT NOT NULL,
            quantity REAL DEFAULT 1.0,
            unit TEXT DEFAULT 'pcs',
            is_checked INTEGER DEFAULT 0,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (session_id) REFERENCES users (session_id) ON DELETE CASCADE
        )
    """)

    cursor.execute("SELECT COUNT(*) as count FROM recipes")
    row = cursor.fetchone()
    if not row or row["count"] == 0:
        seed_recipes = [
            {
                "title": "Comfort Dal Rice",
                "description": "Warm, comforting yellow lentil curry served over fluffy steamed rice with ghee and cumin.",
                "cook_time": 20,
                "difficulty": "Easy",
                "category": "Main Course",
                "ingredients_json": json.dumps([
                    {"name": "Toor Dal or Moong Dal", "qty": "1/2 cup"},
                    {"name": "Rice", "qty": "1 cup"},
                    {"name": "Turmeric Powder", "qty": "1/4 tsp"},
                    {"name": "Mustard Seeds & Cumin", "qty": "1/2 tsp each"},
                    {"name": "Ghee or Oil", "qty": "1 tbsp"},
                    {"name": "Salt", "qty": "to taste"},
                    {"name": "Garlic & Green Chilli", "qty": "2 cloves, 1 chilli"}
                ]),
                "steps_json": json.dumps([
                    "Wash rice and dal in water thoroughly.",
                    "Pressure cook dal with 1.5 cups water, turmeric, and pinch of salt for 3-4 whistles (or boil in a pot for 15 mins).",
                    "Cook rice separately with 2 cups water until fluffy.",
                    "In a small pan, heat ghee. Add mustard seeds, cumin, crushed garlic, and sliced green chilli. Let it splutter for 30 seconds (tadka).",
                    "Pour the sizzling tadka over the mashed hot dal, mix well, and serve steaming over warm rice!"
                ]),
                "image_url": "dal_rice"
            },
            {
                "title": "Homestyle Aloo Jeera Fry",
                "description": "Crispy golden potato cubes tossed with roasted cumin seeds, turmeric, and fresh coriander.",
                "cook_time": 15,
                "difficulty": "Easy",
                "category": "Side Dish",
                "ingredients_json": json.dumps([
                    {"name": "Potatoes", "qty": "3 medium"},
                    {"name": "Cumin Seeds (Jeera)", "qty": "1 tsp"},
                    {"name": "Turmeric & Red Chilli Powder", "qty": "1/2 tsp each"},
                    {"name": "Oil", "qty": "1.5 tbsp"},
                    {"name": "Salt", "qty": "to taste"},
                    {"name": "Fresh Coriander", "qty": "for garnish"}
                ]),
                "steps_json": json.dumps([
                    "Boil or dice potatoes into 1-inch bite-sized cubes.",
                    "Heat oil in a heavy-bottomed kadai. Add cumin seeds and let them sizzle until fragrant.",
                    "Add diced potatoes, turmeric, red chilli powder, and salt. Stir gently to coat every potato cube evenly.",
                    "Roast on medium flame uncovered for 8-10 minutes until edges turn delightfully crisp and golden.",
                    "Garnish with freshly chopped green coriander. Serve hot with rotis or dal!"
                ]),
                "image_url": "aloo_jeera"
            },
            {
                "title": "Quick Vegetable Poha",
                "description": "Fluffy flattened rice tempered with mustard seeds, crunchy peanuts, onions, and curry leaves.",
                "cook_time": 12,
                "difficulty": "Easy",
                "category": "Breakfast",
                "ingredients_json": json.dumps([
                    {"name": "Poha (Flattened Rice)", "qty": "1.5 cups"},
                    {"name": "Onion", "qty": "1 finely chopped"},
                    {"name": "Green Chillies & Curry Leaves", "qty": "2 chillies, 6-8 leaves"},
                    {"name": "Peanuts", "qty": "2 tbsp"},
                    {"name": "Mustard Seeds & Turmeric", "qty": "1/2 tsp each"},
                    {"name": "Oil", "qty": "1 tbsp"},
                    {"name": "Lemon Juice & Salt", "qty": "1/2 lemon, salt to taste"}
                ]),
                "steps_json": json.dumps([
                    "Rinse poha in a colander under running water for 30 seconds. Drain completely and set aside for 5 mins to soften.",
                    "Heat oil in a pan. Fry peanuts until crunchy, then set aside.",
                    "In the same pan, splutter mustard seeds, curry leaves, and green chillies. Add chopped onions and sauté until translucent.",
                    "Stir in turmeric powder and salt, then gently fold in softened poha and roasted peanuts. Cover and steam on low heat for 2 minutes.",
                    "Turn off flame, drizzle fresh lemon juice, toss gently, and serve warm!"
                ]),
                "image_url": "poha"
            },
            {
                "title": "Simple Tomato Rasam",
                "description": "Aromatic, tangy, and soothing South Indian tomato-pepper broth made with freshly crushed spices.",
                "cook_time": 15,
                "difficulty": "Easy",
                "category": "Soup",
                "ingredients_json": json.dumps([
                    {"name": "Tomatoes", "qty": "2 ripe mashed"},
                    {"name": "Tamarind Paste", "qty": "1 tsp (or 1 extra tomato)"},
                    {"name": "Black Pepper & Cumin", "qty": "1 tsp each crushed"},
                    {"name": "Garlic", "qty": "3 cloves crushed"},
                    {"name": "Turmeric & Asafoetida (Hing)", "qty": "1/4 tsp each"},
                    {"name": "Ghee / Mustard Seeds", "qty": "1 tsp each for tadka"},
                    {"name": "Coriander & Curry Leaves", "qty": "a handful"}
                ]),
                "steps_json": json.dumps([
                    "In a pot, combine chopped tomatoes, tamarind water, turmeric, salt, and 2 cups water. Boil for 7 minutes until tomatoes soften.",
                    "Coarsely crush black pepper, cumin seeds, and garlic in a mortar pestle. Add this aromatic spice mix to the boiling broth.",
                    "Let it simmer for 2 minutes until frothy (do not over-boil rasam).",
                    "In a small ladle, heat ghee. Splutter mustard seeds, hing, and curry leaves. Pour sizzling tadka into the pot.",
                    "Top with plenty of fresh coriander leaves. Enjoy as a comforting soup or mix with hot rice!"
                ]),
                "image_url": "rasam"
            },
            {
                "title": "Classic Masala Chai",
                "description": "Authentic Indian milk tea brewed with fresh crushed ginger, cardamom, and black tea leaves.",
                "cook_time": 8,
                "difficulty": "Easy",
                "category": "Beverage",
                "ingredients_json": json.dumps([
                    {"name": "Water", "qty": "1 cup"},
                    {"name": "Milk", "qty": "1/2 cup"},
                    {"name": "Black Tea Powder / Leaves", "qty": "1.5 tsp"},
                    {"name": "Fresh Ginger", "qty": "1/2 inch crushed"},
                    {"name": "Cardamom Pod", "qty": "1 crushed"},
                    {"name": "Sugar or Jaggery", "qty": "1-2 tsp"}
                ]),
                "steps_json": json.dumps([
                    "In a tea saucepan, add 1 cup water, crushed ginger, and crushed cardamom. Bring to a rapid boil for 1 minute so aromas release.",
                    "Add 1.5 tsp black tea powder and sugar. Simmer for 1 minute until deep amber colour.",
                    "Pour in 1/2 cup milk. Bring to a vigorous boil, then lower flame and let it rise twice for a rich body.",
                    "Strain hot chai through a fine mesh strainer directly into your favourite cup. Sip warm!"
                ]),
                "image_url": "chai"
            }
        ]

        for recipe in seed_recipes:
            cursor.execute("""
                INSERT INTO recipes (title, description, cook_time, difficulty, category, ingredients_json, steps_json, image_url)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """, (
                recipe["title"],
                recipe["description"],
                recipe["cook_time"],
                recipe["difficulty"],
                recipe["category"],
                recipe["ingredients_json"],
                recipe["steps_json"],
                recipe["image_url"]
            ))

    # 6. User Health Profile table (Phase 2)
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS user_health_profile (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            session_id TEXT UNIQUE NOT NULL,
            allergies TEXT DEFAULT '[]',
            conditions TEXT DEFAULT '[]',
            diet TEXT DEFAULT 'non-veg',
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    """)

    # 7. Product Cache table (Phase 2)
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS product_cache (
            product_name TEXT PRIMARY KEY,
            ingredients_json TEXT,
            nutrition_json TEXT,
            classification_json TEXT,
            confidence TEXT,
            source TEXT,
            cached_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    """)

    # 8. Local Products Catalog table (Phase 2)
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS local_products (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            product_name TEXT NOT NULL,
            brand TEXT,
            category TEXT,
            common_allergens TEXT DEFAULT '[]'
        )
    """)

    # 9. Voice sessions table (Phase 4)
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS voice_sessions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            session_id TEXT NOT NULL,
            companion TEXT DEFAULT 'Maya',
            started_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            ended_at TIMESTAMP,
            total_turns INTEGER DEFAULT 0,
            duration_seconds REAL DEFAULT 0.0,
            FOREIGN KEY (session_id) REFERENCES users (session_id) ON DELETE CASCADE
        )
    """)

    # 10. Voice transcripts table (Phase 4)
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS voice_transcripts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            session_id TEXT NOT NULL,
            role TEXT NOT NULL,
            text TEXT NOT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (session_id) REFERENCES users (session_id) ON DELETE CASCADE
        )
    """)

    # 11. JARVIS Actions Audit Log Table (Full App Control)
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS jarvis_actions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            session_id TEXT NOT NULL,
            tool_name TEXT NOT NULL,
            args_json TEXT NOT NULL,
            result_json TEXT NOT NULL,
            success INTEGER DEFAULT 1,
            undone INTEGER DEFAULT 0,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (session_id) REFERENCES users (session_id) ON DELETE CASCADE
        )
    """)

    # 12. JARVIS Undo State Table
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS jarvis_undo (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            session_id TEXT NOT NULL,
            action_id INTEGER NOT NULL,
            previous_state_json TEXT NOT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (session_id) REFERENCES users (session_id) ON DELETE CASCADE,
            FOREIGN KEY (action_id) REFERENCES jarvis_actions (id) ON DELETE CASCADE
        )
    """)

    # 13. Voice Presets Table (Phase 5)
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS voice_presets (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            key TEXT UNIQUE NOT NULL,
            display_name TEXT NOT NULL,
            provider TEXT NOT NULL,
            voice_id TEXT NOT NULL,
            description TEXT,
            gender TEXT DEFAULT 'female',
            speed REAL DEFAULT 1.0,
            pitch TEXT DEFAULT 'mid',
            preview_url TEXT,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    """)

    # 14. TTS Audio Cache Table (Phase 6)
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS tts_cache (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            cache_key TEXT UNIQUE NOT NULL,
            audio_blob BLOB NOT NULL,
            mime_type TEXT DEFAULT 'audio/mp3',
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    """)

    # Safe migration for user preferences (JARVIS mode & Voice Personality)
    cursor.execute("PRAGMA table_info(users)")
    user_cols = [col["name"] for col in cursor.fetchall()]
    if "jarvis_mode" not in user_cols:
        cursor.execute("ALTER TABLE users ADD COLUMN jarvis_mode TEXT DEFAULT 'full_control'")
    if "allowed_tool_groups" not in user_cols:
        cursor.execute("ALTER TABLE users ADD COLUMN allowed_tool_groups TEXT DEFAULT '[\"pantry\",\"recipes\",\"products\",\"health\",\"navigation\",\"settings\",\"ambient\"]'")
    if "destructive_confirm_level" not in user_cols:
        cursor.execute("ALTER TABLE users ADD COLUMN destructive_confirm_level TEXT DEFAULT 'always_ask'")
    if "voice_preset" not in user_cols:
        cursor.execute("ALTER TABLE users ADD COLUMN voice_preset TEXT DEFAULT 'maya_young'")
    if "voice_speed" not in user_cols:
        cursor.execute("ALTER TABLE users ADD COLUMN voice_speed REAL DEFAULT 1.0")
    if "voice_pitch" not in user_cols:
        cursor.execute("ALTER TABLE users ADD COLUMN voice_pitch TEXT DEFAULT 'mid'")
    if "voice_provider" not in user_cols:
        cursor.execute("ALTER TABLE users ADD COLUMN voice_provider TEXT DEFAULT 'cartesia'")

    # Indexes on session_id and cache_key for fast lookup
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_voice_sessions_session_id ON voice_sessions(session_id)")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_voice_transcripts_session_id ON voice_transcripts(session_id)")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_jarvis_actions_session_id ON jarvis_actions(session_id)")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_jarvis_undo_session_id ON jarvis_undo(session_id)")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_tts_cache_key ON tts_cache(cache_key)")

    # Seed Voice Presets if empty
    cursor.execute("SELECT COUNT(*) as cnt FROM voice_presets")
    vp_row = cursor.fetchone()
    if not vp_row or vp_row["cnt"] == 0:
        seed_default_voice_presets(cursor)

    # Seed 100+ Indian Local Products if catalog is empty
    cursor.execute("SELECT COUNT(*) as cnt FROM local_products")
    row = cursor.fetchone()
    if not row or row["cnt"] == 0:
        seed_local_products(cursor)
    conn.commit()
    conn.close()

def seed_local_products(cursor):
    """Populates local_products catalog with 100+ Indian packaged food brand entries."""
    products = [
        # Health Drinks & Nutritional Beverages
        ("Complan Nutrition", "Complan", "Beverages", '["milk","soy"]'),
        ("Complan Chocolate", "Complan", "Beverages", '["milk","soy"]'),
        ("Complan Kesar Badam", "Complan", "Beverages", '["milk","tree nuts","soy"]'),
        ("Complan Creamy Classic", "Complan", "Beverages", '["milk","peanuts","soy"]'),
        ("Horlicks Classic", "Horlicks", "Beverages", '["milk","gluten"]'),
        ("Horlicks Chocolate", "Horlicks", "Beverages", '["milk","gluten"]'),
        ("Horlicks Women", "Horlicks", "Beverages", '["milk","gluten"]'),
        ("Horlicks Mother\'s", "Horlicks", "Beverages", '["milk","gluten"]'),
        ("Horlicks Junior", "Horlicks", "Beverages", '["milk","gluten"]'),
        ("Bournvita", "Cadbury", "Beverages", '["milk","gluten","soy"]'),
        ("Bournvita 5 Star", "Cadbury", "Beverages", '["milk","gluten","soy"]'),
        ("Bournvita Lil Champs", "Cadbury", "Beverages", '["milk","gluten","soy"]'),
        ("Boost Health Drink", "Boost", "Beverages", '["milk","gluten"]'),
        ("Milo Energy Drink", "Nestle", "Beverages", '["milk","gluten","soy"]'),

        # Instant Noodles & Pasta
        ("Maggi 2-Minute Masala Noodles", "Maggi", "Noodles", '["gluten","soy"]'),
        ("Maggi Special Masala Noodles", "Maggi", "Noodles", '["gluten","soy"]'),
        ("Maggi Chicken Noodles", "Maggi", "Noodles", '["gluten","egg","soy"]'),
        ("Maggi Atta Noodles", "Maggi", "Noodles", '["gluten","soy"]'),
        ("Maggi Oats Noodles", "Maggi", "Noodles", '["gluten","soy"]'),
        ("Yippee Magic Masala Noodles", "Sunfeast", "Noodles", '["gluten","soy"]'),
        ("Yippee Mood Masala", "Sunfeast", "Noodles", '["gluten","soy"]'),
        ("Top Ramen Curry Veg Noodles", "Nissin", "Noodles", '["gluten","soy"]'),
        ("Top Ramen Fiery Chilli", "Nissin", "Noodles", '["gluten","soy"]'),
        ("Knorr Soupy Noodles Mast Masala", "Knorr", "Noodles", '["gluten","soy"]'),
        ("Ching\'s Secret Schezwan Instant Noodles", "Ching\'s Secret", "Noodles", '["gluten","soy"]'),
        ("Ching\'s Secret Hot Garlic Noodles", "Ching\'s Secret", "Noodles", '["gluten","soy"]'),

        # Dairy & Cheese (Amul, Mother Dairy)
        ("Amul Milk (Toned)", "Amul", "Dairy", '["milk"]'),
        ("Amul Milk (Full Cream)", "Amul", "Dairy", '["milk"]'),
        ("Amul Milk (Double Toned)", "Amul", "Dairy", '["milk"]'),
        ("Amul Taaza Toned Milk", "Amul", "Dairy", '["milk"]'),
        ("Amul Gold Full Cream Milk", "Amul", "Dairy", '["milk"]'),
        ("Amul Cow Milk", "Amul", "Dairy", '["milk"]'),
        ("Amul Butter", "Amul", "Dairy", '["milk"]'),
        ("Amul Cheese", "Amul", "Dairy", '["milk"]'),
        ("Amul Cheese Slices", "Amul", "Dairy", '["milk"]'),
        ("Amul Mozzarella Pizza Cheese", "Amul", "Dairy", '["milk"]'),
        ("Amul Malai Fresh Paneer", "Amul", "Dairy", '["milk"]'),
        ("Amul Masti Dahi", "Amul", "Dairy", '["milk"]'),
        ("Amul Fresh Cream", "Amul", "Dairy", '["milk"]'),
        ("Amul Pure Ghee", "Amul", "Dairy", '["milk"]'),
        ("Amul Kool Flavoured Milk (Kesar)", "Amul", "Dairy", '["milk","tree nuts"]'),
        ("Mother Dairy Toned Milk", "Mother Dairy", "Dairy", '["milk"]'),
        ("Mother Dairy Full Cream Milk", "Mother Dairy", "Dairy", '["milk"]'),
        ("Mother Dairy Curd", "Mother Dairy", "Dairy", '["milk"]'),
        ("Mother Dairy Paneer", "Mother Dairy", "Dairy", '["milk"]'),
        ("Mother Dairy Cow Ghee", "Mother Dairy", "Dairy", '["milk"]'),
        ("Mother Dairy Butter", "Mother Dairy", "Dairy", '["milk"]'),

        # Staples, Tea & Spices
        ("Tata Tea", "Tata", "Beverages", '[]'),
        ("Tata Tea Premium", "Tata", "Beverages", '[]'),
        ("Tata Tea Gold", "Tata", "Beverages", '[]'),
        ("Tata Salt", "Tata", "Staples", '[]'),
        ("Tata Salt Lite Low Sodium", "Tata", "Staples", '[]'),
        ("Tata Salt Rock Salt", "Tata", "Staples", '[]'),
        ("Tata Sampann Dal", "Tata Sampann", "Staples", '[]'),
        ("Tata Sampann Unpolished Toor Dal", "Tata Sampann", "Staples", '[]'),
        ("Tata Sampann Moong Dal", "Tata Sampann", "Staples", '[]'),
        ("Tata Sampann Chana Dal", "Tata Sampann", "Staples", '[]'),
        ("Tata Sampann Garam Masala", "Tata Sampann", "Spices", '[]'),
        ("Tata Sampann Turmeric Powder", "Tata Sampann", "Spices", '[]'),
        ("Patanjali Atta", "Patanjali", "Staples", '["gluten"]'),
        ("Patanjali Honey", "Patanjali", "Pantry", '[]'),
        ("Patanjali Cow Ghee", "Patanjali", "Dairy", '["milk"]'),
        ("Patanjali Bandhani Hing", "Patanjali", "Spices", '["gluten"]'),
        ("Patanjali Mustard Oil", "Patanjali", "Pantry", '["mustard"]'),
        ("Aashirvaad Shudh Chakki Atta", "Aashirvaad", "Staples", '["gluten"]'),
        ("Aashirvaad Select Sharbati Atta", "Aashirvaad", "Staples", '["gluten"]'),
        ("Aashirvaad Multigrains Atta", "Aashirvaad", "Staples", '["gluten","soy"]'),
        ("Aashirvaad Svasti Pure Cow Ghee", "Aashirvaad", "Dairy", '["milk"]'),
        ("Aashirvaad Iodised Salt", "Aashirvaad", "Staples", '[]'),

        # Biscuits & Cookies
        ("Britannia Good Day", "Britannia", "Biscuits", '["milk","gluten","tree nuts","soy"]'),
        ("Britannia Good Day Butter", "Britannia", "Biscuits", '["milk","gluten","soy"]'),
        ("Britannia Good Day Cashew", "Britannia", "Biscuits", '["milk","gluten","tree nuts","soy"]'),
        ("Britannia Marie", "Britannia", "Biscuits", '["gluten","milk","soy"]'),
        ("Britannia Marie Gold", "Britannia", "Biscuits", '["gluten","milk","soy"]'),
        ("Britannia Bourbon", "Britannia", "Biscuits", '["gluten","milk","soy"]'),
        ("Britannia NutriChoice Digestive", "Britannia", "Biscuits", '["gluten","milk","soy"]'),
        ("Britannia Milk Bikis", "Britannia", "Biscuits", '["gluten","milk","soy"]'),
        ("Britannia Little Hearts", "Britannia", "Biscuits", '["gluten","milk","soy"]'),
        ("Britannia 50-50 Maska Chaska", "Britannia", "Biscuits", '["gluten","milk","soy"]'),
        ("Britannia Treat Jim Jam", "Britannia", "Biscuits", '["gluten","milk","soy"]'),
        ("Parle-G", "Parle", "Biscuits", '["gluten","milk","soy"]'),
        ("Parle-G Original Glucose", "Parle", "Biscuits", '["gluten","milk","soy"]'),
        ("Parle Monaco", "Parle", "Biscuits", '["gluten","milk","soy"]'),
        ("Parle Krackjack", "Parle", "Biscuits", '["gluten","milk","soy"]'),
        ("Parle Hide & Seek", "Parle", "Biscuits", '["gluten","soy"]'),
        ("Parle 20-20 Butter Cookies", "Parle", "Biscuits", '["gluten","milk","soy"]'),

        # Namkeen & Traditional Snacks
        ("Haldiram\'s Bhujia", "Haldiram\'s", "Snacks", '["peanuts"]'),
        ("Haldiram\'s Nagpur Aloo Bhujia", "Haldiram\'s", "Snacks", '["peanuts"]'),
        ("Haldiram\'s Moong Dal", "Haldiram\'s", "Snacks", '[]'),
        ("Haldiram\'s Khatta Meetha", "Haldiram\'s", "Snacks", '["peanuts","tree nuts"]'),
        ("Haldiram\'s Soan Papdi", "Haldiram\'s", "Sweets", '["gluten","tree nuts","milk"]'),
        ("Haldiram\'s Gulab Jamun", "Haldiram\'s", "Sweets", '["milk","gluten"]'),
        ("Haldiram\'s Rasgulla", "Haldiram\'s", "Sweets", '["milk"]'),
        ("Bikaji Bhujia Asli Bikaneri", "Bikaji", "Snacks", '["peanuts"]'),
        ("Bikaji All in One Mixture", "Bikaji", "Snacks", '["peanuts","tree nuts"]'),

        # Chocolates & Confectionery
        ("Cadbury Dairy Milk", "Cadbury", "Chocolates", '["milk","soy"]'),
        ("Cadbury Dairy Milk Silk", "Cadbury", "Chocolates", '["milk","soy"]'),
        ("Cadbury Dairy Milk Fruit & Nut", "Cadbury", "Chocolates", '["milk","tree nuts","soy"]'),
        ("Cadbury Dairy Milk Roast Almond", "Cadbury", "Chocolates", '["milk","tree nuts","soy"]'),
        ("Cadbury 5 Star", "Cadbury", "Chocolates", '["milk","soy","peanuts"]'),
        ("Cadbury Perk", "Cadbury", "Chocolates", '["gluten","milk","soy"]'),
        ("Cadbury Fuse", "Cadbury", "Chocolates", '["peanuts","milk","soy"]'),
        ("Nestle KitKat", "Nestle", "Chocolates", '["gluten","milk","soy"]'),
        ("Nestle Munch", "Nestle", "Chocolates", '["gluten","milk","soy"]'),
        ("Nestle BarOne", "Nestle", "Chocolates", '["milk","soy"]'),
        ("Nestle Everyday Dairy Whitener", "Nestle", "Dairy", '["milk","soy"]'),
        ("Nestle Milkmaid", "Nestle", "Dairy", '["milk"]'),

        # Chips & Savory Snacks
        ("Lays Classic", "Lays", "Snacks", '[]'),
        ("Lays Magic Masala", "Lays", "Snacks", '[]'),
        ("Lays Spanish Tomato Tango", "Lays", "Snacks", '[]'),
        ("Lays American Style Cream & Onion", "Lays", "Snacks", '["milk"]'),
        ("Kurkure", "Kurkure", "Snacks", '[]'),
        ("Kurkure Masala Munch", "Kurkure", "Snacks", '[]'),
        ("Kurkure Green Chutney Style", "Kurkure", "Snacks", '[]'),
        ("Kurkure Solid Masti", "Kurkure", "Snacks", '[]'),
        ("Bingo", "Bingo", "Snacks", '[]'),
        ("Bingo Mad Angles Achaari Masti", "Bingo", "Snacks", '[]'),
        ("Bingo Tedhe Medhe Masala Tadka", "Bingo", "Snacks", '[]'),

        # Juices & Beverages
        ("Real Juice", "Real", "Beverages", '[]'),
        ("Real Fruit Power Mixed Fruit", "Real", "Beverages", '[]'),
        ("Real Fruit Power Mango", "Real", "Beverages", '[]'),
        ("Real Fruit Power Guava", "Real", "Beverages", '[]'),
        ("Real Fruit Power Orange", "Real", "Beverages", '[]'),
        ("Tropicana", "Tropicana", "Beverages", '[]'),
        ("Tropicana 100% Orange Juice", "Tropicana", "Beverages", '[]'),
        ("Tropicana 100% Mixed Fruit Juice", "Tropicana", "Beverages", '[]'),
        ("Dabur Honey", "Dabur", "Pantry", '[]'),
        ("Dabur Real", "Dabur", "Beverages", '[]'),
        ("Dabur Chyawanprash", "Dabur", "Pantry", '[]'),
        ("Dabur Hommade Ginger Garlic Paste", "Dabur", "Pantry", '[]'),

        # Breakfast Cereals & Oats
        ("Saffola Oats", "Saffola", "Breakfast Cereals", '["gluten"]'),
        ("Saffola Masala Oats Classic Masala", "Saffola", "Breakfast Cereals", '["gluten"]'),
        ("Saffola Masala Oats Veggie Twist", "Saffola", "Breakfast Cereals", '["gluten"]'),
        ("Quaker Oats", "Quaker", "Breakfast Cereals", '["gluten"]'),
        ("Quaker Masala Oats", "Quaker", "Breakfast Cereals", '["gluten"]'),
        ("Kelloggs Corn Flakes", "Kelloggs", "Breakfast Cereals", '["gluten"]'),
        ("Kelloggs Chocos", "Kelloggs", "Breakfast Cereals", '["gluten","milk","soy"]'),
        ("Kelloggs All-Bran Wheat Flakes", "Kelloggs", "Breakfast Cereals", '["gluten"]'),
        ("Kelloggs Muesli Fruit & Nut", "Kelloggs", "Breakfast Cereals", '["gluten","tree nuts","soy"]'),

        # Spreads & Condiments
        ("Kissan Fresh Tomato Ketchup", "Kissan", "Condiments", '[]'),
        ("Kissan Mixed Fruit Jam", "Kissan", "Condiments", '[]'),
        ("Maggi Rich Tomato Ketchup", "Maggi", "Condiments", '[]'),
        ("Nutella Hazelnut Cocoa Spread", "Nutella", "Spreads", '["tree nuts","milk","soy"]'),
        ("Sundrop Peanut Butter Crunchy", "Sundrop", "Spreads", '["peanuts"]'),
        ("Pintola All Natural Peanut Butter", "Pintola", "Spreads", '["peanuts"]')
    ]

    cursor.executemany("""
        INSERT INTO local_products (product_name, brand, category, common_allergens)
        VALUES (?, ?, ?, ?)
    """, products)

def ensure_user_session(session_id):
    """Ensures a user record exists for the given session ID, returning user dict."""
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM users WHERE session_id = ?", (session_id,))
    user = cursor.fetchone()
    if not user:
        cursor.execute("""
            INSERT INTO users (session_id, buddy_gender, buddy_name, theme, language, voice_preference, allergies, diet_mode, skill_level)
            VALUES (?, 'girl', 'Maya', 'light', 'en', 'auto', '[]', 'all', 'beginner')
        """, (session_id,))
        conn.commit()
        cursor.execute("SELECT * FROM users WHERE session_id = ?", (session_id,))
        user = cursor.fetchone()

    # Check if this session has any inventory items (active, consumed, or discarded)
    cursor.execute("SELECT COUNT(*) as count FROM inventory WHERE session_id = ?", (session_id,))
    count_row = cursor.fetchone()
    has_items = count_row and count_row["count"] > 0
    user_dict = dict(user)
    conn.close()

    if not has_items:
        try:
            from services.inventory_service import inventory_service
            inventory_service.seed_demo_pantry_items(session_id)
        except Exception as e:
            print(f"[ensure_user_session] Notice seeding starter inventory: {e}")

    return user_dict

# ═══════════════════════════════════════════════════════
# AI Chef Inheritance — Family Recipes CRUD
# ═══════════════════════════════════════════════════════

def create_family_recipe(data):
    """Inserts a new structured family recipe into the database."""
    conn = get_db_connection()
    cursor = conn.cursor()

    family_id = data.get("family_id", "default_family")
    source_person = data.get("source_person", "Amma")
    recipe_name = data.get("recipe_name", "Family Heritage Dish")
    category = data.get("category", "Indian")
    occasion = data.get("occasion", "Daily")
    
    ingredients_json = data.get("ingredients_json")
    if isinstance(ingredients_json, (list, dict)):
        ingredients_json = json.dumps(ingredients_json)
    elif not ingredients_json:
        ingredients_json = "[]"

    steps_json = data.get("steps_json")
    if isinstance(steps_json, (list, dict)):
        steps_json = json.dumps(steps_json)
    elif not steps_json:
        steps_json = "[]"

    cooking_time_minutes = int(data.get("cooking_time_minutes") or data.get("cook_time") or 20)
    serves = int(data.get("serves") or 4)
    
    tips = data.get("tips")
    if isinstance(tips, list):
        tips = json.dumps(tips)
    elif not tips:
        tips = "[]"

    difficulty = data.get("difficulty", "Easy")
    audio_path = data.get("audio_path")
    
    audio_segments_json = data.get("audio_segments_json")
    if isinstance(audio_segments_json, (list, dict)):
        audio_segments_json = json.dumps(audio_segments_json)
    elif not audio_segments_json:
        audio_segments_json = "[]"

    image_url = data.get("image_url", "curry")
    now_str = datetime.now().strftime("%Y-%m-%d %H:%M:%S")

    cursor.execute("""
        INSERT INTO recipes (
            family_id, source_person, recipe_name, title, description,
            category, occasion, ingredients_json, steps_json,
            cooking_time_minutes, cook_time, serves, tips, difficulty,
            audio_path, audio_segments_json, image_url, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, (
        family_id, source_person, recipe_name, recipe_name, f"Preserved by {source_person}",
        category, occasion, ingredients_json, steps_json,
        cooking_time_minutes, cooking_time_minutes, serves, tips, difficulty,
        audio_path, audio_segments_json, image_url, now_str
    ))
    conn.commit()
    recipe_id = cursor.lastrowid
    conn.close()
    return recipe_id

def get_family_recipes(family_id=None, source_person=None, category=None, search=None):
    """Retrieves list of family recipes with optional filtering."""
    conn = get_db_connection()
    cursor = conn.cursor()

    query = "SELECT * FROM recipes WHERE 1=1"
    params = []

    if family_id:
        query += " AND (family_id = ? OR family_id IS NULL)"
        params.append(family_id)
    if source_person and source_person.lower() != "all":
        query += " AND LOWER(source_person) = LOWER(?)"
        params.append(source_person)
    if category and category.lower() != "all":
        query += " AND (LOWER(category) LIKE LOWER(?) OR LOWER(occasion) LIKE LOWER(?))"
        params.extend([f"%{category}%", f"%{category}%"])
    if search:
        query += " AND (LOWER(recipe_name) LIKE LOWER(?) OR LOWER(title) LIKE LOWER(?) OR LOWER(ingredients_json) LIKE LOWER(?))"
        params.extend([f"%{search}%", f"%{search}%", f"%{search}%"])

    query += " ORDER BY id DESC"
    cursor.execute(query, params)
    rows = cursor.fetchall()
    
    recipes = []
    for r in rows:
        d = dict(r)
        d["name"] = d.get("recipe_name") or d.get("title") or "Family Recipe"
        d["cook_time"] = d.get("cooking_time_minutes") or d.get("cook_time") or 20
        # Parse JSON fields safely
        try:
            d["ingredients"] = json.loads(d["ingredients_json"]) if d.get("ingredients_json") else []
        except Exception:
            d["ingredients"] = []
        try:
            d["steps"] = json.loads(d["steps_json"]) if d.get("steps_json") else []
        except Exception:
            d["steps"] = []
        try:
            d["tips_list"] = json.loads(d["tips"]) if (d.get("tips") and d["tips"].startswith("[")) else [d["tips"]] if d.get("tips") else []
        except Exception:
            d["tips_list"] = [d["tips"]] if d.get("tips") else []
        recipes.append(d)

    conn.close()
    return recipes

def get_recipe_by_id(recipe_id):
    """Retrieves a single recipe with parsed structures."""
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM recipes WHERE id = ?", (recipe_id,))
    row = cursor.fetchone()
    conn.close()
    if not row:
        return None

    d = dict(row)
    d["name"] = d.get("recipe_name") or d.get("title") or "Family Recipe"
    d["cook_time"] = d.get("cooking_time_minutes") or d.get("cook_time") or 20
    try:
        d["ingredients"] = json.loads(d["ingredients_json"]) if d.get("ingredients_json") else []
    except Exception:
        d["ingredients"] = []
    try:
        d["steps"] = json.loads(d["steps_json"]) if d.get("steps_json") else []
    except Exception:
        d["steps"] = []
    try:
        d["tips_list"] = json.loads(d["tips"]) if (d.get("tips") and d["tips"].startswith("[")) else [d["tips"]] if d.get("tips") else []
    except Exception:
        d["tips_list"] = [d["tips"]] if d.get("tips") else []
    try:
        d["audio_segments"] = json.loads(d["audio_segments_json"]) if d.get("audio_segments_json") else []
    except Exception:
        d["audio_segments"] = []
    return d

def delete_recipe(recipe_id):
    """Deletes a recipe by ID."""
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("DELETE FROM recipes WHERE id = ?", (recipe_id,))
    conn.commit()
    conn.close()
    return True

# ----------------------------------------------------
# Voice Assistant Helpers (Phase 4)
# ----------------------------------------------------

def save_voice_session(session_id: str, companion: str = "Maya", started_at: str = None, 
                       ended_at: str = None, total_turns: int = 0, duration_seconds: float = 0.0) -> int:
    """Inserts a completed or active real-time voice assistant session record."""
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("""
        INSERT INTO voice_sessions (session_id, companion, started_at, ended_at, total_turns, duration_seconds)
        VALUES (?, ?, COALESCE(?, CURRENT_TIMESTAMP), COALESCE(?, CURRENT_TIMESTAMP), ?, ?)
    """, (session_id, companion, started_at, ended_at, total_turns, duration_seconds))
    session_row_id = cursor.lastrowid
    conn.commit()
    conn.close()
    return session_row_id

def save_voice_transcript(session_id: str, role: str, text: str) -> int:
    """Persists a single voice transcript line (user or assistant)."""
    if not text or not text.strip():
        return 0
    ensure_user_session(session_id)
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("""
        INSERT INTO voice_transcripts (session_id, role, text)
        VALUES (?, ?, ?)
    """, (session_id, role, text.strip()))
    transcript_id = cursor.lastrowid
    conn.commit()
    conn.close()
    return transcript_id

def get_voice_transcripts(session_id: str, limit: int = 50) -> list:
    """Returns chronologically ordered voice transcripts for a session."""
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("""
        SELECT * FROM voice_transcripts 
        WHERE session_id = ? 
        ORDER BY id ASC LIMIT ?
    """, (session_id, limit))
    rows = [dict(r) for r in cursor.fetchall()]
    conn.close()
    return rows

def get_voice_sessions(session_id: str, limit: int = 20) -> list:
    """Returns historical voice session summaries for a session."""
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("""
        SELECT * FROM voice_sessions 
        WHERE session_id = ? 
        ORDER BY id DESC LIMIT ?
    """, (session_id, limit))
    rows = [dict(r) for r in cursor.fetchall()]
    conn.close()
    return rows

# ----------------------------------------------------
# JARVIS Full App Control Helpers (Audit & Undo)
# ----------------------------------------------------

def log_jarvis_action(session_id: str, tool_name: str, args: dict, result: dict, 
                      success: bool = True, undone: int = 0) -> int:
    """Records an AI-executed tool action in the jarvis_actions audit log."""
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("""
        INSERT INTO jarvis_actions (session_id, tool_name, args_json, result_json, success, undone)
        VALUES (?, ?, ?, ?, ?, ?)
    """, (
        session_id,
        tool_name,
        json.dumps(args or {}),
        json.dumps(result or {}),
        1 if success else 0,
        undone
    ))
    action_id = cursor.lastrowid
    conn.commit()
    conn.close()
    return action_id

def save_jarvis_undo(session_id: str, action_id: int, previous_state: dict) -> int:
    """Saves the previous state for undoing a destructive action."""
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("""
        INSERT INTO jarvis_undo (session_id, action_id, previous_state_json)
        VALUES (?, ?, ?)
    """, (session_id, action_id, json.dumps(previous_state or {})))
    undo_id = cursor.lastrowid
    conn.commit()
    conn.close()
    return undo_id

def get_last_undoable_action(session_id: str) -> dict:
    """Retrieves the most recent undoable action and its saved state."""
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("""
        SELECT a.id as action_id, a.tool_name, a.args_json, a.result_json, u.id as undo_id, u.previous_state_json
        FROM jarvis_actions a
        JOIN jarvis_undo u ON a.id = u.action_id
        WHERE a.session_id = ? AND a.undone = 0 AND a.success = 1
        ORDER BY a.id DESC LIMIT 1
    """, (session_id,))
    row = cursor.fetchone()
    conn.close()
    if not row:
        return None
    d = dict(row)
    try:
        d["args"] = json.loads(d["args_json"])
    except Exception:
        d["args"] = {}
    try:
        d["previous_state"] = json.loads(d["previous_state_json"])
    except Exception:
        d["previous_state"] = {}
    return d

def mark_action_undone(action_id: int) -> bool:
    """Marks a jarvis_actions record as undone."""
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("UPDATE jarvis_actions SET undone = 1 WHERE id = ?", (action_id,))
    affected = cursor.rowcount > 0
    conn.commit()
    conn.close()
    return affected

def get_jarvis_preferences(session_id: str) -> dict:
    """Fetches user JARVIS control mode preferences."""
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("""
        SELECT jarvis_mode, allowed_tool_groups, destructive_confirm_level 
        FROM users WHERE session_id = ?
    """, (session_id,))
    row = cursor.fetchone()
    conn.close()
    if not row:
        return {
            "jarvis_mode": "full_control",
            "allowed_tool_groups": ["pantry", "recipes", "products", "health", "navigation", "settings", "ambient"],
            "destructive_confirm_level": "always_ask"
        }
    d = dict(row)
    try:
        d["allowed_tool_groups"] = json.loads(d.get("allowed_tool_groups") or "[]")
    except Exception:
        d["allowed_tool_groups"] = ["pantry", "recipes", "products", "health", "navigation", "settings", "ambient"]
    if not d.get("jarvis_mode"):
        d["jarvis_mode"] = "full_control"
    if not d.get("destructive_confirm_level"):
        d["destructive_confirm_level"] = "always_ask"
    return d

def update_jarvis_preferences(session_id: str, jarvis_mode: str = "full_control", 
                              allowed_tool_groups: list = None, destructive_confirm_level: str = "always_ask") -> bool:
    """Updates user JARVIS control settings."""
    if allowed_tool_groups is None:
        allowed_tool_groups = ["pantry", "recipes", "products", "health", "navigation", "settings", "ambient"]
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("""
        UPDATE users SET 
            jarvis_mode = ?, 
            allowed_tool_groups = ?, 
            destructive_confirm_level = ?
        WHERE session_id = ?
    """, (jarvis_mode, json.dumps(allowed_tool_groups), destructive_confirm_level, session_id))
    affected = cursor.rowcount > 0
    conn.close()
    return affected

def seed_default_voice_presets(cursor):
    """Populates voice_presets table with default 20-year-old expressive Indian voice models."""
    presets = [
        ("maya_young", "Maya — Young (20, Chennai)", "cartesia", "79a125e8-cd45-4c13-8a67-188112f4dd22", "Lively 20yo Chennai girl with natural Tanglish energy, warm upward cadence", "female", 1.05, "mid"),
        ("maya_warm", "Maya — Warm & Gentle", "cartesia", "a0e99841-438c-4a64-b679-ae501e7d6091", "Soft, sweet and caring elder sister friend tone", "female", 1.0, "mid"),
        ("ravi_young", "Ravi — Young (20, Bangalore)", "cartesia", "69267136-1bdc-410f-ad71-7840d8282402", "Enthusiastic 20yo Bangalore boy, witty, relaxed homestyle bro vibes", "male", 1.05, "mid"),
        ("ravi_casual", "Ravi — Casual & Chill", "cartesia", "829ccd10-f8b3-43cd-a8c0-96aa3e1e45b7", "Relaxed, humorous cooking companion tone", "male", 1.0, "mid"),
        ("maya_google_fallback", "Maya — Google Neural2 (Fallback)", "google", "en-IN-Wavenet-D", "Indian English female voice fallback", "female", 1.0, "mid"),
        ("ravi_google_fallback", "Ravi — Google Neural2 (Fallback)", "google", "en-IN-Wavenet-B", "Indian English male voice fallback", "male", 1.0, "mid"),
    ]
    for key, name, provider, vid, desc, gender, spd, ptch in presets:
        cursor.execute("""
            INSERT OR IGNORE INTO voice_presets (key, display_name, provider, voice_id, description, gender, speed, pitch)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """, (key, name, provider, vid, desc, gender, spd, ptch))

def get_tts_cached_audio(cache_key: str) -> dict:
    """Retrieves cached TTS audio blob for instant playback (<10ms)."""
    try:
        conn = get_db_connection()
        cursor = conn.cursor()
        cursor.execute("SELECT audio_blob, mime_type FROM tts_cache WHERE cache_key = ?", (cache_key,))
        row = cursor.fetchone()
        conn.close()
        if not row:
            return None
        return {"audio_blob": row["audio_blob"], "mime_type": row["mime_type"]}
    except Exception:
        return None

def save_tts_cached_audio(cache_key: str, audio_blob: bytes, mime_type: str = "audio/mp3") -> int:
    """Stores generated TTS audio in tts_cache."""
    if not audio_blob or not cache_key:
        return 0
    try:
        conn = get_db_connection()
        cursor = conn.cursor()
        cursor.execute("""
            INSERT INTO tts_cache (cache_key, audio_blob, mime_type)
            VALUES (?, ?, ?)
            ON CONFLICT(cache_key) DO UPDATE SET audio_blob = excluded.audio_blob
        """, (cache_key, audio_blob, mime_type))
        cid = cursor.lastrowid
        conn.close()
        return cid
    except Exception:
        return 0

def get_user_voice_settings(session_id: str) -> dict:
    """Returns user's selected voice preset, speed, pitch, and provider."""
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("""
        SELECT voice_preset, voice_speed, voice_pitch, voice_provider, buddy_name, buddy_gender
        FROM users WHERE session_id = ?
    """, (session_id,))
    row = cursor.fetchone()
    conn.close()
    if not row:
        return {
            "voice_preset": "maya_young",
            "voice_speed": 1.0,
            "voice_pitch": "mid",
            "voice_provider": "cartesia",
            "buddy_name": "Maya",
            "buddy_gender": "girl"
        }
    d = dict(row)
    if not d.get("voice_preset"):
        d["voice_preset"] = "maya_young"
    if d.get("voice_speed") is None:
        d["voice_speed"] = 1.0
    if not d.get("voice_pitch"):
        d["voice_pitch"] = "mid"
    if not d.get("voice_provider"):
        d["voice_provider"] = "cartesia"
    return d

def update_user_voice_settings(session_id: str, voice_preset: str = None, 
                               voice_speed: float = None, voice_pitch: str = None, 
                               voice_provider: str = None) -> bool:
    """Updates user's voice preset and synthesis parameters."""
    conn = get_db_connection()
    cursor = conn.cursor()
    current = get_user_voice_settings(session_id)
    new_preset = voice_preset or current["voice_preset"]
    new_speed = float(voice_speed) if voice_speed is not None else current["voice_speed"]
    new_pitch = voice_pitch or current["voice_pitch"]
    new_provider = voice_provider or current["voice_provider"]

    cursor.execute("""
        UPDATE users SET
            voice_preset = ?,
            voice_speed = ?,
            voice_pitch = ?,
            voice_provider = ?
        WHERE session_id = ?
    """, (new_preset, new_speed, new_pitch, new_provider, session_id))
    affected = cursor.rowcount > 0
    conn.close()
    return affected

def get_voice_presets() -> list:
    """Lists all available voice presets configured in the system."""
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM voice_presets ORDER BY id ASC")
    rows = [dict(r) for r in cursor.fetchall()]
    conn.close()
    return rows

# ----------------------------------------------------
# Shopping List Helpers
# ----------------------------------------------------
def get_shopping_list(session_id: str) -> list:
    """Returns all shopping list items for session."""
    conn = get_db_connection()
    rows = conn.execute("""
        SELECT * FROM shopping_list 
        WHERE session_id = ? 
        ORDER BY is_checked ASC, id DESC
    """, (session_id,)).fetchall()
    conn.close()
    return [dict(r) for r in rows]

def add_shopping_item(session_id: str, name: str, quantity: float = 1.0, unit: str = "pcs") -> dict:
    """Adds a new item to the user's shopping list."""
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("""
        INSERT INTO shopping_list (session_id, name, quantity, unit)
        VALUES (?, ?, ?, ?)
    """, (session_id, name.strip().title(), float(quantity), unit.strip()))
    item_id = cursor.lastrowid
    conn.commit()
    conn.close()
    return {"id": item_id, "name": name.strip().title(), "quantity": float(quantity), "unit": unit.strip()}

def remove_shopping_item(session_id: str, name: str) -> bool:
    """Removes an item matching name from the shopping list."""
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("DELETE FROM shopping_list WHERE session_id = ? AND name LIKE ?", (session_id, f"%{name.strip()}%"))
    deleted = cursor.rowcount > 0
    conn.commit()
    conn.close()
    return deleted

def toggle_shopping_item(session_id: str, item_id: int) -> bool:
    """Toggles checked status of a shopping list item."""
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("""
        UPDATE shopping_list 
        SET is_checked = CASE WHEN is_checked = 1 THEN 0 ELSE 1 END
        WHERE session_id = ? AND id = ?
    """, (session_id, int(item_id)))
    updated = cursor.rowcount > 0
    conn.commit()
    conn.close()
    return updated

def clear_shopping_list(session_id: str) -> bool:
    """Clears all shopping list items for the session."""
    conn = get_db_connection()
    conn.execute("DELETE FROM shopping_list WHERE session_id = ?", (session_id,))
    conn.commit()
    conn.close()
    return True



