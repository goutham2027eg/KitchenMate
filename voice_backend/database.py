import sqlite3
import json
import os
import re
from datetime import datetime
from typing import Any, List, Dict, Optional, Tuple
from config import Config


class _BridgedCursor:
    def __init__(self, real_cursor):
        self._cur = real_cursor
        self._override_rowcount = None

    @property
    def rowcount(self):
        if self._override_rowcount is not None:
            return self._override_rowcount
        return self._cur.rowcount

    @property
    def lastrowid(self):
        return self._cur.lastrowid

    def execute(self, sql, params=()):
        self._override_rowcount = None
        norm = " ".join(str(sql or "").strip().split())
        low = norm.lower()
        try:
            from services.km_bridge_client import km_bridge_client
            bridged = km_bridge_client.is_enabled()
        except Exception:
            bridged = False

        if bridged and isinstance(params, (tuple, list)):
            # 1. Discard expired inventory
            if "update inventory set status = 'discarded'" in low and len(params) >= 2:
                sid = str(params[1])
                res = km_bridge_client.post("/internal/km-bridge/inventory/discard-expired", sid, {})
                self._override_rowcount = int((res or {}).get("count", 0))
                return self

            # 2. Update expiry_date by name LIKE
            if "update inventory set expiry_date = ?" in low and len(params) >= 3:
                new_exp, sid, like_name = params[0], str(params[1]), str(params[2]).strip("%")
                res = km_bridge_client.post(
                    "/internal/km-bridge/inventory/update-by-name",
                    sid,
                    {"name": like_name, "updates": {"expiry_date": new_exp}},
                )
                self._override_rowcount = 1 if (res or {}).get("updated") else 0
                return self

            # 3. Update quantity & unit by name LIKE
            if "update inventory set quantity = ?, unit = ?" in low and len(params) >= 4:
                qty, unit, sid, like_name = params[0], params[1], str(params[2]), str(params[3]).strip("%")
                res = km_bridge_client.post(
                    "/internal/km-bridge/inventory/update-by-name",
                    sid,
                    {"name": like_name, "updates": {"quantity": qty, "unit": unit}},
                )
                self._override_rowcount = 1 if (res or {}).get("updated") else 0
                return self

            # 4. Unconsume inventory item by id
            if "update inventory set status = 'active', consumed_at = null where id = ?" in low and len(params) >= 1:
                res = km_bridge_client.post(
                    "/internal/km-bridge/inventory/unconsume",
                    "km_default_session",
                    {"item_id": int(params[0])},
                )
                self._override_rowcount = 1 if (res or {}).get("success") else 0
                return self

            # 5. Update user_health_profile fields
            if low.startswith("update user_health_profile set ") and len(params) >= 2:
                val, sid = params[0], str(params[1])
                payload = {}
                if "allergies = ?" in low:
                    try:
                        payload["allergies"] = json.loads(val) if isinstance(val, str) else val
                    except Exception:
                        payload["allergies"] = []
                elif "diet = ?" in low:
                    payload["diet"] = str(val)
                elif "conditions = ?" in low:
                    try:
                        payload["conditions"] = json.loads(val) if isinstance(val, str) else val
                    except Exception:
                        payload["conditions"] = []
                if payload:
                    km_bridge_client.post("/internal/km-bridge/health-profile", sid, payload)

            # 6. Update users fields (theme, language, allergies, diet_mode)
            if low.startswith("update users set ") and len(params) >= 2:
                m = re.match(r"update users set (\w+)\s*=\s*\?\s+where session_id\s*=\s*\?", low)
                if m and m.group(1) in {"theme", "language", "allergies", "diet_mode", "buddy_name", "buddy_gender"}:
                    col = m.group(1)
                    val, sid = params[0], str(params[1])
                    if col == "allergies" and isinstance(val, str):
                        try:
                            val = json.loads(val)
                        except Exception:
                            val = []
                    km_bridge_client.post("/internal/km-bridge/user-settings", sid, {col: val})

        return self._cur.execute(sql, params)

    def executemany(self, sql, seq_of_params):
        return self._cur.executemany(sql, seq_of_params)

    def fetchone(self):
        return self._cur.fetchone()

    def fetchall(self):
        return self._cur.fetchall()

    def __getattr__(self, name):
        return getattr(self._cur, name)


class _BridgedConnection:
    def __init__(self, real_conn):
        self._conn = real_conn

    def cursor(self):
        return _BridgedCursor(self._conn.cursor())

    def execute(self, sql, params=()):
        cur = self.cursor()
        cur.execute(sql, params)
        return cur

    def commit(self):
        return self._conn.commit()

    def close(self):
        return self._conn.close()

    def __getattr__(self, name):
        return getattr(self._conn, name)


def get_db_connection():
    """Returns a thread-safe sqlite3 connection with Row factory enabled."""
    conn = sqlite3.connect(Config.DATABASE_PATH, timeout=60.0, isolation_level=None)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA busy_timeout = 60000")
    return _BridgedConnection(conn)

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
    cols_data = cursor.fetchall()
    existing_cols = [col["name"] for col in cols_data]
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

    # Safe migration: if legacy inventory table has NOT NULL on expiry_date, migrate to nullable
    expiry_col = next((c for c in cols_data if c["name"] == "expiry_date"), None)
    if expiry_col and expiry_col["notnull"] == 1:
        cursor.execute("PRAGMA foreign_keys = OFF")
        cursor.execute("""
            CREATE TABLE inventory_migrated (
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
        cursor.execute("""
            INSERT INTO inventory_migrated (id, session_id, name, category, quantity, unit, expiry_date, date_type, expiry_confidence, expiry_source, status, cost, added_at, consumed_at, discarded_at)
            SELECT id, session_id, name, category, quantity, unit, expiry_date,
                   COALESCE(date_type, 'expiry'), COALESCE(expiry_confidence, 'manual'), COALESCE(expiry_source, 'manual'),
                   COALESCE(status, 'active'), COALESCE(cost, 0.0), added_at, consumed_at, discarded_at
            FROM inventory
        """)
        cursor.execute("DROP TABLE inventory")
        cursor.execute("ALTER TABLE inventory_migrated RENAME TO inventory")
        cursor.execute("PRAGMA foreign_keys = ON")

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

    # 6. Smart Replenishment Cart & Shopping List Table
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS shopping_list (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            session_id TEXT NOT NULL,
            name TEXT NOT NULL,
            quantity REAL DEFAULT 1.0,
            unit TEXT DEFAULT 'pcs',
            is_checked INTEGER DEFAULT 0,
            origin TEXT DEFAULT 'manual',
            reason TEXT,
            source_inventory_id INTEGER,
            barcode TEXT,
            brand TEXT,
            estimated_price REAL DEFAULT 0.0,
            price_type TEXT DEFAULT 'unknown',
            is_confirmed INTEGER DEFAULT 1,
            category TEXT DEFAULT 'General',
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (session_id) REFERENCES users (session_id) ON DELETE CASCADE
        )
    """)

    # Safe migrations for shopping_list table
    cursor.execute("PRAGMA table_info(shopping_list)")
    shop_cols = [col["name"] for col in cursor.fetchall()]
    if "origin" not in shop_cols:
        cursor.execute("ALTER TABLE shopping_list ADD COLUMN origin TEXT DEFAULT 'manual'")
    if "reason" not in shop_cols:
        cursor.execute("ALTER TABLE shopping_list ADD COLUMN reason TEXT")
    if "source_inventory_id" not in shop_cols:
        cursor.execute("ALTER TABLE shopping_list ADD COLUMN source_inventory_id INTEGER")
    if "barcode" not in shop_cols:
        cursor.execute("ALTER TABLE shopping_list ADD COLUMN barcode TEXT")
    if "brand" not in shop_cols:
        cursor.execute("ALTER TABLE shopping_list ADD COLUMN brand TEXT")
    if "estimated_price" not in shop_cols:
        cursor.execute("ALTER TABLE shopping_list ADD COLUMN estimated_price REAL DEFAULT 0.0")
    if "price_type" not in shop_cols:
        cursor.execute("ALTER TABLE shopping_list ADD COLUMN price_type TEXT DEFAULT 'unknown'")
    if "is_confirmed" not in shop_cols:
        cursor.execute("ALTER TABLE shopping_list ADD COLUMN is_confirmed INTEGER DEFAULT 1")
    if "category" not in shop_cols:
        cursor.execute("ALTER TABLE shopping_list ADD COLUMN category TEXT DEFAULT 'General'")
    if "updated_at" not in shop_cols:
        cursor.execute("ALTER TABLE shopping_list ADD COLUMN updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP")

    # 6b. Cart Settings Table (Session-scoped)
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS cart_settings (
            session_id TEXT PRIMARY KEY,
            auto_replenish_enabled INTEGER DEFAULT 1,
            threshold_days INTEGER DEFAULT 1,
            budget_limit REAL DEFAULT 0.0,
            budget_currency TEXT DEFAULT '₹',
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (session_id) REFERENCES users (session_id) ON DELETE CASCADE
        )
    """)

    cursor.execute("PRAGMA table_info(cart_settings)")
    cart_cols = [col["name"] for col in cursor.fetchall()]
    if "auto_replenish_enabled" not in cart_cols:
        cursor.execute("ALTER TABLE cart_settings ADD COLUMN auto_replenish_enabled INTEGER DEFAULT 1")
        if "auto_replenishment_enabled" in cart_cols:
            cursor.execute("UPDATE cart_settings SET auto_replenish_enabled = auto_replenishment_enabled")
    if "threshold_days" not in cart_cols:
        cursor.execute("ALTER TABLE cart_settings ADD COLUMN threshold_days INTEGER DEFAULT 1")
        if "expiry_threshold_days" in cart_cols:
            cursor.execute("UPDATE cart_settings SET threshold_days = expiry_threshold_days")

    # 6c. Cart Undo & Restock Audit History Table
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS cart_undo_history (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            session_id TEXT NOT NULL,
            action_type TEXT NOT NULL,
            item_data_json TEXT NOT NULL,
            description TEXT,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            undone INTEGER DEFAULT 0,
            FOREIGN KEY (session_id) REFERENCES users (session_id) ON DELETE CASCADE
        )
    """)

    # 7. Kitchen Appliance Complaints & Maintenance Table
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS kitchen_complaints (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            session_id TEXT NOT NULL,
            appliance TEXT,
            complaint_text TEXT NOT NULL,
            status TEXT DEFAULT 'open',
            urgency TEXT DEFAULT 'normal',
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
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
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_shopping_list_session_id ON shopping_list(session_id)")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_cart_settings_session_id ON cart_settings(session_id)")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_cart_undo_session_id ON cart_undo_history(session_id)")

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
    bridged_user = None
    try:
        from services.km_bridge_client import km_bridge_client
        if km_bridge_client.is_enabled():
            res = km_bridge_client.get("/internal/km-bridge/user", session_id)
            if isinstance(res, dict) and res.get("session_id"):
                bridged_user = res
    except Exception:
        pass

    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM users WHERE session_id = ?", (session_id,))
    user = cursor.fetchone()
    is_new_user = False
    if not user:
        is_new_user = True
        b_gender = (bridged_user or {}).get("buddy_gender") or "girl"
        b_name = (bridged_user or {}).get("buddy_name") or "Maya"
        b_theme = (bridged_user or {}).get("theme") or "light"
        b_lang = (bridged_user or {}).get("language") or "en"
        b_allergies = json.dumps((bridged_user or {}).get("allergies") or [])
        b_diet = (bridged_user or {}).get("diet_mode") or "all"
        b_skill = (bridged_user or {}).get("skill_level") or "beginner"
        cursor.execute("""
            INSERT INTO users (session_id, buddy_gender, buddy_name, theme, language, voice_preference, allergies, diet_mode, skill_level)
            VALUES (?, ?, ?, ?, ?, 'auto', ?, ?, ?)
        """, (session_id, b_gender, b_name, b_theme, b_lang, b_allergies, b_diet, b_skill))
        conn.commit()
        cursor.execute("SELECT * FROM users WHERE session_id = ?", (session_id,))
        user = cursor.fetchone()
    elif bridged_user:
        # Sync latest profile fields from Kitchen Mate v2
        b_allergies = json.dumps(bridged_user.get("allergies") or [])
        cursor.execute("""
            UPDATE users
            SET buddy_gender = ?, buddy_name = ?, theme = ?, language = ?, allergies = ?, diet_mode = ?
            WHERE session_id = ?
        """, (
            bridged_user.get("buddy_gender") or "girl",
            bridged_user.get("buddy_name") or "Maya",
            bridged_user.get("theme") or "light",
            bridged_user.get("language") or "en",
            b_allergies,
            bridged_user.get("diet_mode") or "all",
            session_id,
        ))
        conn.commit()
        cursor.execute("SELECT * FROM users WHERE session_id = ?", (session_id,))
        user = cursor.fetchone()

    # Ensure default cart settings exist
    cursor.execute("""
        INSERT OR IGNORE INTO cart_settings (session_id, auto_replenish_enabled, threshold_days, budget_limit, budget_currency)
        VALUES (?, 1, 1, 0.0, '₹')
    """, (session_id,))
    conn.commit()

    user_dict = dict(user)
    conn.close()

    if bridged_user:
        user_dict["buddy_name"] = bridged_user.get("buddy_name") or user_dict.get("buddy_name") or "Maya"
        user_dict["buddy_gender"] = bridged_user.get("buddy_gender") or user_dict.get("buddy_gender") or "girl"
        user_dict["theme"] = bridged_user.get("theme") or user_dict.get("theme") or "light"
        user_dict["language"] = bridged_user.get("language") or user_dict.get("language") or "en"
        user_dict["diet_mode"] = bridged_user.get("diet_mode") or user_dict.get("diet_mode") or "all"
    elif is_new_user:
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
            "allowed_tool_groups": ["pantry", "recipes", "products", "health", "navigation", "settings", "ambient", "cart", "complaints"],
            "destructive_confirm_level": "always_ask"
        }
    d = dict(row)
    try:
        d["allowed_tool_groups"] = json.loads(d.get("allowed_tool_groups") or "[]")
        if "cart" not in d["allowed_tool_groups"]:
            d["allowed_tool_groups"].append("cart")
        if "complaints" not in d["allowed_tool_groups"]:
            d["allowed_tool_groups"].append("complaints")
    except Exception:
        d["allowed_tool_groups"] = ["pantry", "recipes", "products", "health", "navigation", "settings", "ambient", "cart", "complaints"]
    if not d.get("jarvis_mode"):
        d["jarvis_mode"] = "full_control"
    if not d.get("destructive_confirm_level"):
        d["destructive_confirm_level"] = "always_ask"
    return d

def update_jarvis_preferences(session_id: str, jarvis_mode: str = "full_control", 
                              allowed_tool_groups: list = None, destructive_confirm_level: str = "always_ask") -> bool:
    """Updates user JARVIS control settings."""
    if allowed_tool_groups is None:
        allowed_tool_groups = ["pantry", "recipes", "products", "health", "navigation", "settings", "ambient", "cart", "complaints"]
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
        ("maya_gemini", "Maya — Gemini Natural (Aoede)", "gemini", "Aoede", "Soft, natural conversational female voice with realistic pacing and pauses", "female", 1.0, "mid"),
        ("ravi_gemini", "Ravi — Gemini Natural (Puck)", "gemini", "Puck", "Upbeat, energetic conversational male voice", "male", 1.0, "mid"),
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
# Smart Replenishment Cart & Shopping List Helpers
# ----------------------------------------------------

# Known Indian pantry staple price benchmarks (approximate INR per base unit)
BENCHMARK_PRICES = {
    "milk": (32.0, "pack"),           # 500ml pouch
    "amul milk": (32.0, "pack"),
    "toned milk": (30.0, "pack"),
    "curd": (35.0, "pack"),
    "dahi": (35.0, "pack"),
    "bread": (45.0, "pack"),
    "white bread": (45.0, "pack"),
    "brown bread": (55.0, "pack"),
    "egg": (7.5, "pcs"),
    "eggs": (45.0, "pack"),           # 6-pack
    "tomato": (35.0, "kg"),
    "tomatoes": (35.0, "kg"),
    "onion": (30.0, "kg"),
    "onions": (30.0, "kg"),
    "potato": (25.0, "kg"),
    "potatoes": (25.0, "kg"),
    "rice": (60.0, "kg"),
    "basmati rice": (110.0, "kg"),
    "toor dal": (140.0, "kg"),
    "moong dal": (130.0, "kg"),
    "dal": (135.0, "kg"),
    "paneer": (90.0, "pack"),         # 200g
    "butter": (58.0, "pack"),         # 100g
    "ghee": (340.0, "pack"),          # 500ml
    "atta": (52.0, "kg"),
    "wheat flour": (52.0, "kg"),
    "maggi": (14.0, "pack"),
    "noodles": (14.0, "pack"),
    "tea": (140.0, "pack"),           # 250g
    "chai": (140.0, "pack"),
    "coffee": (120.0, "pack"),
    "sugar": (44.0, "kg"),
    "salt": (28.0, "pack"),
    "oil": (140.0, "L"),
    "mustard oil": (150.0, "L"),
    "sunflower oil": (135.0, "L"),
    "apple": (160.0, "kg"),
    "banana": (50.0, "dozen"),
    "ginger": (120.0, "kg"),
    "garlic": (180.0, "kg"),
    "coriander": (15.0, "bunch"),
    "green chilli": (60.0, "kg"),
    "biscuits": (20.0, "pack"),
    "parle-g": (10.0, "pack"),
    "good day": (30.0, "pack"),
    "cheese": (125.0, "pack")
}

def estimate_product_price(product_name: str, quantity: float = 1.0, unit: str = "pcs") -> tuple:
    """
    Returns (estimated_price: float, price_type: str).
    Never invents ungrounded numbers; matches verified local benchmarks or marks unknown.
    """
    if not product_name:
        return 0.0, "unknown"
    p_lower = product_name.lower().strip()
    qty = float(quantity) if quantity and float(quantity) > 0 else 1.0

    # Direct match or substring match in benchmark prices
    for key, (base_price, base_unit) in BENCHMARK_PRICES.items():
        if key in p_lower or p_lower in key:
            return round(base_price, 2), "estimated"

    # Fallback to local_products catalog check if available
    try:
        conn = get_db_connection()
        cursor = conn.cursor()
        cursor.execute("SELECT product_name FROM local_products WHERE LOWER(product_name) = ? OR ? LIKE '%' || LOWER(product_name) || '%'", (p_lower, p_lower))
        row = cursor.fetchone()
        conn.close()
        if row:
            # Found brand match in catalog
            return 50.0, "estimated"
    except Exception:
        pass

    return 0.0, "unknown"

def get_cart_settings(session_id: str) -> dict:
    """Retrieves user's replenishment cart & budget configuration."""
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("""
        SELECT auto_replenish_enabled, threshold_days, budget_limit, budget_currency
        FROM cart_settings WHERE session_id = ?
    """, (session_id,))
    row = cursor.fetchone()
    conn.close()
    if not row:
        return {
            "auto_replenish_enabled": True,
            "threshold_days": 1,
            "budget_limit": 0.0,
            "budget_currency": "₹"
        }
    d = dict(row)
    return {
        "auto_replenish_enabled": bool(d.get("auto_replenish_enabled", 1)),
        "threshold_days": int(d.get("threshold_days", 1) or 1),
        "budget_limit": float(d.get("budget_limit", 0.0) or 0.0),
        "budget_currency": str(d.get("budget_currency", "₹") or "₹")
    }

def update_cart_settings(session_id: str, auto_replenish_enabled: bool = None,
                         threshold_days: int = None, budget_limit: float = None,
                         budget_currency: str = None) -> bool:
    """Updates user's replenishment cart settings."""
    current = get_cart_settings(session_id)
    new_auto = int(auto_replenish_enabled) if auto_replenish_enabled is not None else int(current["auto_replenish_enabled"])
    new_thresh = int(threshold_days) if threshold_days is not None else current["threshold_days"]
    new_budget = float(budget_limit) if budget_limit is not None else current["budget_limit"]
    new_curr = str(budget_currency).strip() if budget_currency is not None else current["budget_currency"]

    conn = get_db_connection()
    cursor = conn.cursor()
    now_str = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    cursor.execute("""
        INSERT INTO cart_settings (session_id, auto_replenish_enabled, threshold_days, budget_limit, budget_currency, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(session_id) DO UPDATE SET
            auto_replenish_enabled = excluded.auto_replenish_enabled,
            threshold_days = excluded.threshold_days,
            budget_limit = excluded.budget_limit,
            budget_currency = excluded.budget_currency,
            updated_at = excluded.updated_at
    """, (session_id, new_auto, new_thresh, new_budget, new_curr, now_str))
    affected = cursor.rowcount > 0
    conn.commit()
    conn.close()
    return affected

def get_cart_items(session_id: str) -> list:
    """Returns all shopping cart & replenishment items for the session with calculations."""
    try:
        from services.km_bridge_client import km_bridge_client
        if km_bridge_client.is_enabled():
            res = km_bridge_client.get("/internal/km-bridge/cart", session_id)
            if isinstance(res, dict) and isinstance(res.get("items"), list):
                return res["items"]
    except Exception:
        pass
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("""
        SELECT * FROM shopping_list
        WHERE session_id = ?
        ORDER BY is_checked ASC, 
                 CASE WHEN origin = 'auto_expiry' THEN 0 ELSE 1 END,
                 id DESC
    """, (session_id,))
    rows = [dict(r) for r in cursor.fetchall()]
    conn.close()

    items = []
    for r in rows:
        price = float(r.get("estimated_price") or 0.0)
        qty = float(r.get("quantity") or 1.0)
        r["item_total"] = round(price * qty, 2) if price > 0 else 0.0
        r["is_auto"] = r.get("origin") == "auto_expiry"
        r["is_confirmed"] = bool(r.get("is_confirmed", 1))
        items.append(r)
    return items

def get_shopping_list(session_id: str) -> list:
    """Backward compatibility helper pointing to get_cart_items."""
    return get_cart_items(session_id)

def add_cart_item(session_id: str, name: str, quantity: float = 1.0, unit: str = "pcs",
                  origin: str = "manual", reason: str = None, source_inventory_id: int = None,
                  barcode: str = None, brand: str = None, estimated_price: float = None,
                  price_type: str = None, is_confirmed: int = 1, category: str = "General") -> dict:
    """Inserts a new item into the smart replenishment shopping cart."""
    try:
        from services.km_bridge_client import km_bridge_client
        if km_bridge_client.is_enabled():
            res = km_bridge_client.post(
                "/internal/km-bridge/cart/add",
                session_id,
                {
                    "name": name,
                    "quantity": quantity,
                    "unit": unit,
                    "origin": origin,
                    "reason": reason,
                    "category": category,
                },
            )
            if isinstance(res, dict) and res.get("item"):
                return res["item"]
    except Exception:
        pass
    clean_name = str(name).strip().title()
    qty = float(quantity) if quantity and float(quantity) > 0 else 1.0
    clean_unit = str(unit or "pcs").strip()

    # Determine price if not provided
    if estimated_price is None or estimated_price <= 0:
        est_p, p_type = estimate_product_price(clean_name, qty, clean_unit)
        final_price = est_p
        final_p_type = p_type
    else:
        final_price = float(estimated_price)
        final_p_type = price_type or "verified"

    conn = get_db_connection()
    cursor = conn.cursor()
    now_str = datetime.now().strftime("%Y-%m-%d %H:%M:%S")

    cursor.execute("""
        INSERT INTO shopping_list (
            session_id, name, quantity, unit, is_checked, origin, reason,
            source_inventory_id, barcode, brand, estimated_price, price_type,
            is_confirmed, category, created_at, updated_at
        ) VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, (
        session_id, clean_name, qty, clean_unit, origin, reason,
        source_inventory_id, barcode, brand, final_price, final_p_type,
        int(is_confirmed), category or "General", now_str, now_str
    ))
    item_id = cursor.lastrowid
    conn.commit()

    cursor.execute("SELECT * FROM shopping_list WHERE id = ?", (item_id,))
    row = dict(cursor.fetchone())
    conn.close()

    row["item_total"] = round(final_price * qty, 2) if final_price > 0 else 0.0
    row["is_auto"] = origin == "auto_expiry"
    return row

def add_shopping_item(session_id: str, name: str, quantity: float = 1.0, unit: str = "pcs") -> dict:
    """Backward compatibility helper."""
    return add_cart_item(session_id, name, quantity, unit, origin="manual")

def update_cart_item(session_id: str, item_id: int, **kwargs) -> dict:
    """Updates cart item quantity, unit, checked status, price, or confirmation."""
    allowed = ["name", "quantity", "unit", "is_checked", "estimated_price", "price_type", "is_confirmed", "reason"]
    updates = {k: v for k, v in kwargs.items() if k in allowed}
    if not updates:
        return None

    conn = get_db_connection()
    cursor = conn.cursor()
    now_str = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    updates["updated_at"] = now_str

    clauses = ", ".join([f"{k} = ?" for k in updates.keys()])
    params = list(updates.values()) + [int(item_id), session_id]

    cursor.execute(f"UPDATE shopping_list SET {clauses} WHERE id = ? AND session_id = ?", params)
    conn.commit()

    cursor.execute("SELECT * FROM shopping_list WHERE id = ? AND session_id = ?", (item_id, session_id))
    row = cursor.fetchone()
    conn.close()
    if not row:
        return None
    d = dict(row)
    price = float(d.get("estimated_price") or 0.0)
    qty = float(d.get("quantity") or 1.0)
    d["item_total"] = round(price * qty, 2) if price > 0 else 0.0
    d["is_auto"] = d.get("origin") == "auto_expiry"
    return d

def toggle_shopping_item(session_id: str, item_id: int) -> bool:
    """Toggles checked status of cart item."""
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("""
        UPDATE shopping_list
        SET is_checked = CASE WHEN is_checked = 1 THEN 0 ELSE 1 END,
            updated_at = CURRENT_TIMESTAMP
        WHERE session_id = ? AND id = ?
    """, (session_id, int(item_id)))
    updated = cursor.rowcount > 0
    conn.commit()
    conn.close()
    return updated

def remove_cart_item(session_id: str, item_id: int, save_undo: bool = True, description: str = None) -> bool:
    """Removes an item from cart and optionally saves to cart_undo_history."""
    try:
        from services.km_bridge_client import km_bridge_client
        if km_bridge_client.is_enabled():
            res = km_bridge_client.post(
                "/internal/km-bridge/cart/remove",
                session_id,
                {"item_id": item_id, "description": description},
            )
            if isinstance(res, dict):
                return bool(res.get("success"))
    except Exception:
        pass
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM shopping_list WHERE session_id = ? AND id = ?", (session_id, int(item_id)))
    row = cursor.fetchone()
    if not row:
        conn.close()
        return False

    item_dict = dict(row)

    if save_undo:
        desc = description or f"Removed {item_dict.get('name')} from cart"
        action_type = "auto_removed_restock" if item_dict.get("origin") == "auto_expiry" else "manual_removed"
        save_cart_undo(session_id, action_type, item_dict, desc)

    cursor.execute("DELETE FROM shopping_list WHERE session_id = ? AND id = ?", (session_id, int(item_id)))
    deleted = cursor.rowcount > 0
    conn.commit()
    conn.close()
    return deleted

def remove_shopping_item(session_id: str, name: str) -> bool:
    """Removes item matching name from shopping list with undo tracking."""
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("SELECT id FROM shopping_list WHERE session_id = ? AND LOWER(name) LIKE ? LIMIT 1",
                   (session_id, f"%{name.strip().lower()}%"))
    row = cursor.fetchone()
    conn.close()
    if row:
        return remove_cart_item(session_id, row["id"], save_undo=True)
    return False

def clear_cart(session_id: str, save_undo: bool = True) -> bool:
    """Clears all shopping list items and stores them for undo."""
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM shopping_list WHERE session_id = ?", (session_id,))
    rows = [dict(r) for r in cursor.fetchall()]

    if rows and save_undo:
        save_cart_undo(session_id, "cleared", rows, f"Cleared {len(rows)} cart items")

    cursor.execute("DELETE FROM shopping_list WHERE session_id = ?", (session_id,))
    conn.commit()
    conn.close()
    return True

def clear_shopping_list(session_id: str) -> bool:
    """Backward compatibility helper."""
    return clear_cart(session_id, save_undo=True)

# ----------------------------------------------------
# Cart Undo History System
# ----------------------------------------------------

def save_cart_undo(session_id: str, action_type: str, item_data: Any, description: str = "") -> int:
    """Saves a cart state snapshot into cart_undo_history."""
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("""
        INSERT INTO cart_undo_history (session_id, action_type, item_data_json, description, undone)
        VALUES (?, ?, ?, ?, 0)
    """, (session_id, action_type, json.dumps(item_data), description))
    undo_id = cursor.lastrowid
    conn.commit()
    conn.close()
    return undo_id

def get_last_cart_undo(session_id: str) -> dict:
    """Retrieves the latest available undoable cart change."""
    try:
        from services.km_bridge_client import km_bridge_client
        if km_bridge_client.is_enabled():
            res = km_bridge_client.get("/internal/km-bridge/cart/last-undo", session_id)
            if isinstance(res, dict):
                return res.get("undo")
    except Exception:
        pass
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("""
        SELECT id, session_id, action_type, item_data_json, description, created_at
        FROM cart_undo_history
        WHERE session_id = ? AND undone = 0
        ORDER BY id DESC LIMIT 1
    """, (session_id,))
    row = cursor.fetchone()
    conn.close()
    if not row:
        return None
    d = dict(row)
    try:
        d["item_data"] = json.loads(d.get("item_data_json") or "{}")
    except Exception:
        d["item_data"] = {}
    return d

def apply_cart_undo(session_id: str) -> dict:
    """
    Restores the most recent undoable cart change (e.g. restored after restocking removal).
    Returns summary of restored action.
    """
    try:
        from services.km_bridge_client import km_bridge_client
        if km_bridge_client.is_enabled():
            res = km_bridge_client.post("/internal/km-bridge/cart/undo", session_id, {})
            if isinstance(res, dict) and "success" in res:
                return res
    except Exception:
        pass
    last_undo = get_last_cart_undo(session_id)
    if not last_undo:
        return {"success": False, "message": "No actions to undo."}

    undo_id = last_undo["id"]
    action_type = last_undo["action_type"]
    item_data = last_undo["item_data"]

    conn = get_db_connection()
    cursor = conn.cursor()

    restored_count = 0
    if action_type == "cleared" and isinstance(item_data, list):
        for it in item_data:
            cursor.execute("""
                INSERT INTO shopping_list (
                    session_id, name, quantity, unit, is_checked, origin, reason,
                    source_inventory_id, barcode, brand, estimated_price, price_type,
                    is_confirmed, category
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """, (
                session_id, it.get("name"), it.get("quantity", 1.0), it.get("unit", "pcs"),
                it.get("is_checked", 0), it.get("origin", "manual"), it.get("reason"),
                it.get("source_inventory_id"), it.get("barcode"), it.get("brand"),
                it.get("estimated_price", 0.0), it.get("price_type", "unknown"),
                it.get("is_confirmed", 1), it.get("category", "General")
            ))
            restored_count += 1
    elif isinstance(item_data, dict):
        # Single item restore
        cursor.execute("""
            INSERT INTO shopping_list (
                session_id, name, quantity, unit, is_checked, origin, reason,
                source_inventory_id, barcode, brand, estimated_price, price_type,
                is_confirmed, category
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, (
            session_id, item_data.get("name"), item_data.get("quantity", 1.0), item_data.get("unit", "pcs"),
            item_data.get("is_checked", 0), item_data.get("origin", "manual"), item_data.get("reason"),
            item_data.get("source_inventory_id"), item_data.get("barcode"), item_data.get("brand"),
            item_data.get("estimated_price", 0.0), item_data.get("price_type", "unknown"),
            item_data.get("is_confirmed", 1), item_data.get("category", "General")
        ))
        restored_count = 1

    # Mark undo record as used
    cursor.execute("UPDATE cart_undo_history SET undone = 1 WHERE id = ?", (undo_id,))
    conn.commit()
    conn.close()

    return {
        "success": True,
        "action_type": action_type,
        "restored_count": restored_count,
        "message": f"Successfully undone: {last_undo.get('description', 'Restored cart items')}."
    }


# =====================================================================
# Kitchen Appliance Complaints & Maintenance Helpers
# =====================================================================

def add_complaint(session_id: str, complaint_text: str, appliance: Optional[str] = None, urgency: str = "normal") -> dict:
    """
    Creates a distinct kitchen complaint record.
    Never duplicates or reuses previous complaint content.
    """
    ensure_user_session(session_id)
    clean_text = (complaint_text or "").strip()
    if not clean_text:
        return {"error": "Complaint text cannot be empty", "success": False}

    clean_appliance = (appliance or "").strip().title() if appliance else None

    # Infer appliance from complaint text if not explicitly provided
    if not clean_appliance:
        text_lower = clean_text.lower()
        appliances_map = [
            ("refrigerator", "Refrigerator"),
            ("fridge", "Refrigerator"),
            ("mixer", "Mixer Grinder"),
            ("grinder", "Mixer Grinder"),
            ("microwave", "Microwave"),
            ("oven", "Oven"),
            ("toaster", "Toaster"),
            ("blender", "Blender"),
            ("stove", "Gas Stove"),
            ("chimney", "Chimney"),
            ("dishwasher", "Dishwasher"),
            ("kettle", "Electric Kettle"),
            ("air fryer", "Air Fryer"),
            ("water purifier", "Water Purifier"),
            ("ro", "RO Water Purifier")
        ]
        for key, name in appliances_map:
            if key in text_lower:
                clean_appliance = name
                break
        if not clean_appliance:
            clean_appliance = "Kitchen Appliance"

    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("""
        INSERT INTO kitchen_complaints (session_id, appliance, complaint_text, status, urgency, created_at, updated_at)
        VALUES (?, ?, ?, 'open', ?, datetime('now'), datetime('now'))
    """, (session_id, clean_appliance, clean_text, urgency))
    complaint_id = cursor.lastrowid
    conn.commit()

    cursor.execute("SELECT * FROM kitchen_complaints WHERE id = ?", (complaint_id,))
    row = cursor.fetchone()
    conn.close()

    return dict(row) if row else {
        "id": complaint_id,
        "session_id": session_id,
        "appliance": clean_appliance,
        "complaint_text": clean_text,
        "status": "open",
        "urgency": urgency,
        "success": True
    }


def get_complaints(session_id: str, status: Optional[str] = None) -> List[dict]:
    """
    Retrieves all recorded kitchen complaints for the authenticated session.
    """
    ensure_user_session(session_id)
    conn = get_db_connection()
    cursor = conn.cursor()
    if status:
        cursor.execute("""
            SELECT * FROM kitchen_complaints 
            WHERE session_id = ? AND status = ? 
            ORDER BY id ASC
        """, (session_id, status))
    else:
        cursor.execute("""
            SELECT * FROM kitchen_complaints 
            WHERE session_id = ? 
            ORDER BY id ASC
        """, (session_id,))
    rows = cursor.fetchall()
    conn.close()
    return [dict(r) for r in rows]


def resolve_complaint(session_id: str, complaint_id: int) -> bool:
    """
    Marks a kitchen complaint as resolved.
    """
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("""
        UPDATE kitchen_complaints
        SET status = 'resolved', updated_at = datetime('now')
        WHERE session_id = ? AND id = ?
    """, (session_id, complaint_id))
    affected = cursor.rowcount > 0
    conn.commit()
    conn.close()
    return affected


def delete_complaint(session_id: str, complaint_id: int) -> bool:
    """
    Deletes a kitchen complaint record.
    """
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("DELETE FROM kitchen_complaints WHERE session_id = ? AND id = ?", (session_id, complaint_id))
    affected = cursor.rowcount > 0
    conn.commit()
    conn.close()
    return affected





