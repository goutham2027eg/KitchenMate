import path from 'path';
import { DatabaseSync } from 'node:sqlite';
import { migration001AiTables, Migration } from './migrations/001_ai_tables.js';
import { migration002AppPersistence } from './migrations/002_app_persistence.js';
import { migration003Notifications } from './migrations/003_notifications.js';
import { migration004VoiceSuperEngine } from './migrations/004_voice_super_engine.js';
import { migration005EmailInfrastructure } from './migrations/005_email_infrastructure.js';
import { migration006MayaVoiceV5 } from './migrations/006_maya_voice_v5.js';
import { migration007UnifiedNotificationsGmail } from './migrations/007_unified_notifications_gmail.js';
import { migration008PersonalizedNotificationInbox } from './migrations/008_personalized_notification_inbox.js';
import { migration009GmailApiOauth } from './migrations/009_gmail_api_oauth.js';
import { migration010ExpiryReminders } from './migrations/010_expiry_reminders.js';
import { migration011WebPushProduction } from './migrations/011_web_push_production.js';

const ALL_MIGRATIONS: Migration[] = [
  migration001AiTables,
  migration002AppPersistence,
  migration003Notifications,
  migration004VoiceSuperEngine,
  migration005EmailInfrastructure,
  migration006MayaVoiceV5,
  migration007UnifiedNotificationsGmail,
  migration008PersonalizedNotificationInbox,
  migration009GmailApiOauth,
  migration010ExpiryReminders,
  migration011WebPushProduction,
];

class SQLiteManager {
  private db: DatabaseSync | null = null;
  private activePath = '';

  private resolveDbPath(): string {
    if (process.env.KM_SQLITE_IN_MEMORY === '1') return ':memory:';
    if (process.env.KM_NO_LISTEN === '1' && process.env.KM_FORCE_DISK_DB !== '1') {
      return ':memory:';
    }
    const configured = process.env.DATABASE_PATH?.trim();
    if (configured) return path.resolve(configured);
    if (process.env.VERCEL) return path.join('/tmp', 'kitchenmate.db');
    return path.join(process.cwd(), 'kitchenmate.db');
  }

  getDb(): DatabaseSync {
    const target = this.resolveDbPath();
    if (this.db && this.activePath === target) {
      return this.db;
    }
    if (this.db) {
      try {
        this.db.close();
      } catch {
        // Ignore close error on re-init
      }
    }

    const db = new DatabaseSync(target);
    db.exec('PRAGMA busy_timeout = 5000;');
    db.exec('PRAGMA foreign_keys = ON;');
    if (target !== ':memory:') {
      try {
        db.exec('PRAGMA journal_mode = WAL;');
      } catch {
        // Safe ignore if filesystem restricts WAL
      }
    }
    this.db = db;
    this.activePath = target;
    this.runPendingMigrations(db);
    return db;
  }

  private ensureMigrationsTable(db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at TEXT NOT NULL
      );
    `);
  }

  runPendingMigrations(db?: DatabaseSync): number {
    const targetDb = db || this.db || this.getDb();
    this.ensureMigrationsTable(targetDb);
    const appliedRows = targetDb.prepare('SELECT version FROM schema_migrations').all() as Array<{ version: number }>;
    const appliedSet = new Set(appliedRows.map((r) => Number(r.version)));

    let count = 0;
    for (const mig of ALL_MIGRATIONS) {
      if (appliedSet.has(mig.version)) continue;
      this.withTransaction(targetDb, () => {
        mig.up(targetDb);
        targetDb.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(
          mig.version,
          mig.name,
          new Date().toISOString()
        );
      });
      count += 1;
    }
    return count;
  }

  rollbackLastMigration(): boolean {
    const db = this.getDb();
    this.ensureMigrationsTable(db);
    const last = db
      .prepare('SELECT version, name FROM schema_migrations ORDER BY version DESC LIMIT 1')
      .get() as { version: number; name: string } | undefined;
    if (!last) return false;

    const mig = ALL_MIGRATIONS.find((m) => m.version === Number(last.version));
    if (!mig) return false;

    this.withTransaction(db, () => {
      mig.down(db);
      db.prepare('DELETE FROM schema_migrations WHERE version = ?').run(mig.version);
    });
    return true;
  }

  getAppliedMigrations(): Array<{ version: number; name: string; applied_at: string }> {
    const db = this.getDb();
    this.ensureMigrationsTable(db);
    return db
      .prepare('SELECT version, name, applied_at FROM schema_migrations ORDER BY version ASC')
      .all() as Array<{ version: number; name: string; applied_at: string }>;
  }

  getActivePath(): string {
    return this.activePath || this.resolveDbPath();
  }

  verifyForeignKeysEnabled(): boolean {
    const db = this.getDb();
    const row = db.prepare('PRAGMA foreign_keys;').get() as { foreign_keys?: number } | undefined;
    return Number(row?.foreign_keys || 0) === 1;
  }

  checkIntegrity(): { ok: boolean; status: string } {
    const db = this.getDb();
    const row = db.prepare('PRAGMA integrity_check;').get() as Record<string, unknown> | undefined;
    const status = row ? String(Object.values(row)[0] || '').trim() : 'unknown';
    return { ok: status.toLowerCase() === 'ok', status };
  }

  runWithBusyRetry<T>(fn: () => T, maxRetries = 3): T {
    let attempt = 0;
    while (true) {
      try {
        return fn();
      } catch (err: any) {
        const msg = String(err?.message || '').toUpperCase();
        const code = String(err?.errcode || err?.code || '').toUpperCase();
        const isBusy =
          msg.includes('SQLITE_BUSY') ||
          msg.includes('DATABASE IS LOCKED') ||
          code.includes('SQLITE_BUSY');
        if (!isBusy || attempt >= maxRetries) {
          throw err;
        }
        attempt += 1;
        // Short synchronous jittered pause before retrying SQLITE_BUSY
        const pauseMs = 25 * attempt + Math.floor(Math.random() * 20);
        const end = Date.now() + pauseMs;
        while (Date.now() < end) {
          // intentional tiny sync wait inside sqlite busy retry
        }
      }
    }
  }

  close(): void {
    if (!this.db) return;
    try {
      if (this.activePath && this.activePath !== ':memory:') {
        try {
          this.db.exec('PRAGMA wal_checkpoint(PASSIVE);');
        } catch {
          // Best-effort checkpoint during close
        }
      }
      this.db.close();
    } catch {
      // Ignore close error on already-closed handle
    } finally {
      this.db = null;
      this.activePath = '';
    }
  }

  withTransaction<T>(db: DatabaseSync, fn: () => T): T {
    return this.runWithBusyRetry(() => {
      db.exec('BEGIN');
      try {
        const result = fn();
        db.exec('COMMIT');
        return result;
      } catch (err) {
        try {
          db.exec('ROLLBACK');
        } catch {
          // Ignore rollback errors
        }
        throw err;
      }
    });
  }
}

export const sqliteClient = new SQLiteManager();
