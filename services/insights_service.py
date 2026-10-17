"""
Kitchen Mate v2 — Central Kitchen Insights Service
Aggregates cross-module metrics, real database records, historical food waste vs savings,
smart cart budget analysis, and assistant activity with date-range & category filtering.
"""

from datetime import datetime, date, timedelta
from typing import Dict, Any, List, Optional
from database import get_db_connection, ensure_user_session, get_cart_settings
from services.inventory_service import inventory_service, get_item_emoji
from services.replenishment_service import replenishment_service

class InsightsService:
    """Provides high-performance, real data analytics across all Kitchen Mate modules."""

    @classmethod
    def get_insights(cls, session_id: str, date_range: str = "all", category_filter: Optional[str] = None) -> Dict[str, Any]:
        """
        Gathers comprehensive kitchen intelligence metrics.
        - date_range: '7d', '30d', or 'all'
        - category_filter: specific category or None/'all'
        """
        ensure_user_session(session_id)
        conn = get_db_connection()
        cursor = conn.cursor()

        now = datetime.now()
        today = date.today()

        cutoff_date = None
        if date_range == "7d":
            cutoff_date = (today - timedelta(days=7)).strftime("%Y-%m-%d")
        elif date_range == "30d":
            cutoff_date = (today - timedelta(days=30)).strftime("%Y-%m-%d")

        # ----------------------------------------------------
        # 1. Active Pantry & Expiry Distribution
        # ----------------------------------------------------
        active_items = inventory_service.get_inventory(session_id, status="active")
        if category_filter and category_filter.lower() != "all":
            active_items = [it for it in active_items if it.get("category", "").lower() == category_filter.lower()]

        total_active_stock = len(active_items)
        stock_by_category: Dict[str, int] = {}
        stock_value_by_category: Dict[str, float] = {}

        urgency_counts = {
            "safe": 0,
            "soon": 0,
            "today": 0,
            "expired": 0,
            "unknown": 0
        }

        total_pantry_cost = 0.0

        for it in active_items:
            cat = it.get("category") or "General"
            stock_by_category[cat] = stock_by_category.get(cat, 0) + 1

            cost = float(it.get("cost") or 0.0)
            stock_value_by_category[cat] = round(stock_value_by_category.get(cat, 0.0) + cost, 2)
            total_pantry_cost += cost

            st = it.get("status") or "unknown"
            if st in urgency_counts:
                urgency_counts[st] += 1
            else:
                urgency_counts["unknown"] += 1

        # Calculate Freshness Score: % of items that are safe (not expired, today, or soon)
        freshness_pct = 100
        if total_active_stock > 0:
            at_risk = urgency_counts["soon"] + urgency_counts["today"] + urgency_counts["expired"]
            freshness_pct = max(0, min(100, round(((total_active_stock - at_risk) / total_active_stock) * 100)))

        # ----------------------------------------------------
        # 2. Food Saved vs Food Waste Intelligence
        # ----------------------------------------------------
        # Food Saved (Consumed)
        consume_query = "SELECT COUNT(*) as count, COALESCE(SUM(cost), 0.0) as cost_saved FROM inventory WHERE session_id = ? AND status = 'consumed'"
        consume_params = [session_id]
        if cutoff_date:
            consume_query += " AND consumed_at >= ?"
            consume_params.append(cutoff_date)
        if category_filter and category_filter.lower() != "all":
            consume_query += " AND LOWER(category) = LOWER(?)"
            consume_params.append(category_filter)

        cursor.execute(consume_query, consume_params)
        consumed_row = cursor.fetchone()
        food_saved_count = consumed_row["count"] if consumed_row else 0
        food_saved_cost = round(consumed_row["cost_saved"] if consumed_row else 0.0, 2)

        # Food Waste (Discarded)
        waste_query = "SELECT COUNT(*) as count, COALESCE(SUM(cost), 0.0) as cost_lost FROM food_waste WHERE session_id = ?"
        waste_params = [session_id]
        if cutoff_date:
            waste_query += " AND wasted_at >= ?"
            waste_params.append(cutoff_date)
        if category_filter and category_filter.lower() != "all":
            waste_query += " AND LOWER(category) = LOWER(?)"
            waste_params.append(category_filter)

        cursor.execute(waste_query, waste_params)
        waste_row = cursor.fetchone()
        waste_count = waste_row["count"] if waste_row else 0
        waste_cost = round(waste_row["cost_lost"] if waste_row else 0.0, 2)

        # Waste by Category breakdown
        cat_waste_query = "SELECT category, COUNT(*) as count, COALESCE(SUM(cost), 0.0) as total_loss FROM food_waste WHERE session_id = ?"
        cat_waste_params = [session_id]
        if cutoff_date:
            cat_waste_query += " AND wasted_at >= ?"
            cat_waste_params.append(cutoff_date)
        cat_waste_query += " GROUP BY category ORDER BY total_loss DESC"
        cursor.execute(cat_waste_query, cat_waste_params)
        waste_by_category = [dict(r) for r in cursor.fetchall()]

        # ----------------------------------------------------
        # 3. Smart Replenishment Cart & Budget Analytics
        # ----------------------------------------------------
        budget_summary = replenishment_service.get_budget_summary(session_id)
        cart_settings = get_cart_settings(session_id)

        # Cart Spending Breakdown by Category
        cursor.execute("""
            SELECT category, COUNT(*) as count,
                   COALESCE(SUM(estimated_price * quantity), 0.0) as total_cost,
                   COALESCE(SUM(CASE WHEN price_type = 'verified' THEN estimated_price * quantity ELSE 0 END), 0.0) as verified_cost,
                   COALESCE(SUM(CASE WHEN price_type != 'verified' THEN estimated_price * quantity ELSE 0 END), 0.0) as estimated_cost
            FROM shopping_list
            WHERE session_id = ?
            GROUP BY category
            ORDER BY total_cost DESC
        """, (session_id,))
        cart_category_spending = [dict(r) for r in cursor.fetchall()]

        # ----------------------------------------------------
        # 4. Family Recipes & AI Vault Analytics
        # ----------------------------------------------------
        cursor.execute("""
            SELECT category, source_person, difficulty,
                   COALESCE(cooking_time_minutes, cook_time, 20) as cook_time
            FROM recipes
        """)
        recipe_rows = [dict(r) for r in cursor.fetchall()]
        total_recipes = len(recipe_rows)

        recipes_by_person: Dict[str, int] = {}
        recipes_by_difficulty: Dict[str, int] = {"Easy": 0, "Medium": 0, "Hard": 0}
        cook_time_brackets = {
            "Under 15 mins": 0,
            "15 - 30 mins": 0,
            "30+ mins": 0
        }

        for r in recipe_rows:
            p = r.get("source_person") or "Amma"
            recipes_by_person[p] = recipes_by_person.get(p, 0) + 1

            diff = (r.get("difficulty") or "Easy").capitalize()
            if diff in recipes_by_difficulty:
                recipes_by_difficulty[diff] += 1
            else:
                recipes_by_difficulty["Easy"] += 1

            ct = int(r.get("cook_time") or 20)
            if ct <= 15:
                cook_time_brackets["Under 15 mins"] += 1
            elif ct <= 30:
                cook_time_brackets["15 - 30 mins"] += 1
            else:
                cook_time_brackets["30+ mins"] += 1

        # ----------------------------------------------------
        # 5. Maya & JARVIS Assistant Activity
        # ----------------------------------------------------
        cursor.execute("""
            SELECT tool_name, COUNT(*) as count
            FROM jarvis_actions
            WHERE session_id = ?
            GROUP BY tool_name
            ORDER BY count DESC
            LIMIT 6
        """, (session_id,))
        assistant_tool_usage = [dict(r) for r in cursor.fetchall()]

        cursor.execute("""
            SELECT COUNT(*) as total_actions, COALESCE(SUM(undone), 0) as undone_actions
            FROM jarvis_actions
            WHERE session_id = ?
        """, (session_id,))
        act_summary = cursor.fetchone()
        total_jarvis_actions = act_summary["total_actions"] if act_summary else 0
        undone_actions = act_summary["undone_actions"] if act_summary else 0

        # Voice session turns
        cursor.execute("""
            SELECT COUNT(*) as sessions, COALESCE(SUM(total_turns), 0) as turns, COALESCE(SUM(duration_seconds), 0.0) as duration
            FROM voice_sessions
            WHERE session_id = ?
        """, (session_id,))
        voice_row = cursor.fetchone()
        total_voice_turns = voice_row["turns"] if voice_row else 0
        total_voice_duration = round(voice_row["duration"] if voice_row else 0.0, 1)

        # ----------------------------------------------------
        # 6. Unified Activity Stream & Calendar Heatmap Data
        # ----------------------------------------------------
        # Build day-by-day event intensity map (last 35 days)
        day_counts: Dict[str, int] = {}
        recent_events: List[Dict[str, Any]] = []

        # Add recent inventory additions
        cursor.execute("""
            SELECT name, category, quantity, unit, added_at
            FROM inventory
            WHERE session_id = ?
            ORDER BY id DESC LIMIT 15
        """, (session_id,))
        for row in cursor.fetchall():
            dt_str = str(row["added_at"] or "")
            if dt_str:
                d_key = dt_str[:10]
                day_counts[d_key] = day_counts.get(d_key, 0) + 1
                recent_events.append({
                    "title": f"Added {row['name']} ({row['quantity']} {row['unit']})",
                    "description": f"Category: {row['category']}",
                    "type": "insight",
                    "time": dt_str[:16].replace("T", " "),
                    "raw_time": dt_str
                })

        # Add recent waste logs
        cursor.execute("""
            SELECT item_name, category, cost, reason, wasted_at
            FROM food_waste
            WHERE session_id = ?
            ORDER BY id DESC LIMIT 10
        """, (session_id,))
        for row in cursor.fetchall():
            dt_str = str(row["wasted_at"] or "")
            if dt_str:
                d_key = dt_str[:10]
                day_counts[d_key] = day_counts.get(d_key, 0) + 1
                recent_events.append({
                    "title": f"Recorded Waste: {row['item_name']}",
                    "description": f"Cost: ₹{row['cost']} • Reason: {row['reason']}",
                    "type": "urgent",
                    "time": dt_str[:16].replace("T", " "),
                    "raw_time": dt_str
                })

        # Add recent consumed
        cursor.execute("""
            SELECT name, category, consumed_at
            FROM inventory
            WHERE session_id = ? AND status = 'consumed' AND consumed_at IS NOT NULL
            ORDER BY consumed_at DESC LIMIT 10
        """, (session_id,))
        for row in cursor.fetchall():
            dt_str = str(row["consumed_at"] or "")
            if dt_str:
                d_key = dt_str[:10]
                day_counts[d_key] = day_counts.get(d_key, 0) + 1
                recent_events.append({
                    "title": f"Food Saved: {row['name']}",
                    "description": "Marked consumed before expiry",
                    "type": "positive",
                    "time": dt_str[:16].replace("T", " "),
                    "raw_time": dt_str
                })

        # Sort recent events descending by raw_time
        recent_events.sort(key=lambda x: x.get("raw_time", ""), reverse=True)
        recent_events = recent_events[:12]

        conn.close()

        # Efficiency ratio: saved / (saved + wasted)
        saved_plus_wasted = food_saved_count + waste_count
        efficiency_pct = round((food_saved_count / saved_plus_wasted) * 100, 1) if saved_plus_wasted > 0 else 100.0

        return {
            "success": True,
            "filters": {
                "date_range": date_range,
                "category": category_filter or "all"
            },
            "kpis": {
                "total_active_stock": total_active_stock,
                "total_active_items": total_active_stock,
                "total_pantry_cost": round(total_pantry_cost, 2),
                "freshness_pct": freshness_pct,
                "freshness_score": freshness_pct,
                "urgent_count": urgency_counts["soon"] + urgency_counts["today"] + urgency_counts["expired"],
                "food_saved_count": food_saved_count,
                "food_saved_cost": food_saved_cost,
                "waste_count": waste_count,
                "waste_cost": waste_cost,
                "efficiency_pct": efficiency_pct,
                "total_recipes": total_recipes,
                "total_jarvis_actions": total_jarvis_actions,
                "total_voice_turns": total_voice_turns
            },
            "pantry_distribution": {
                "categories": list(stock_by_category.keys()),
                "counts": list(stock_by_category.values()),
                "values": list(stock_value_by_category.values())
            },
            "freshness_distribution": urgency_counts,
            "urgency_spectrum": urgency_counts,
            "waste_breakdown": waste_by_category,
            "waste_intelligence": {
                "by_category": waste_by_category,
                "total_waste_cost": waste_cost,
                "total_waste_count": waste_count
            },
            "cart_spending": cart_category_spending,
            "cart_budget": {
                "summary": budget_summary,
                "category_spending": cart_category_spending
            },
            "recipe_stats": recipes_by_person,
            "recipe_vault": {
                "by_person": recipes_by_person,
                "by_difficulty": recipes_by_difficulty,
                "by_time": cook_time_brackets
            },
            "maya_stats": assistant_tool_usage,
            "assistant_activity": {
                "tool_usage": assistant_tool_usage,
                "total_actions": total_jarvis_actions,
                "undone_actions": undone_actions,
                "voice_turns": total_voice_turns,
                "voice_duration": total_voice_duration
            },
            "activity_heatmap": day_counts,
            "timeline": recent_events,
            "recent_timeline": recent_events,
            "drilldown_items": active_items
        }

insights_service = InsightsService()
