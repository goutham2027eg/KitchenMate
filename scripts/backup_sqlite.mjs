#!/usr/bin/env node
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { DatabaseSync } from 'node:sqlite';

function parseArgs(argv) {
  const command = argv[0] || 'backup';
  const flags = {};
  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--confirm') {
      flags.confirm = true;
    } else if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const val = argv[i + 1];
      if (val !== undefined && !val.startsWith('--')) {
        flags[key] = val;
        i += 1;
      } else {
        flags[key] = true;
      }
    }
  }
  return { command, flags };
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(1024 * 1024);
    let bytesRead = 0;
    while ((bytesRead = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(buf.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function verifyDatabaseFile(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const row = db.prepare('PRAGMA integrity_check;').get();
    const status = row ? String(Object.values(row)[0] || '').trim() : '';
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name ASC")
      .all()
      .map((r) => String(r.name));
    const counts = {};
    for (const t of tables) {
      const safeName = t.replace(/"/g, '""');
      const cnt = db.prepare(`SELECT COUNT(*) AS cnt FROM "${safeName}"`).get();
      counts[t] = Number(cnt?.cnt || 0);
    }
    return { ok: status.toLowerCase() === 'ok', status, tables: tables.length, counts };
  } finally {
    db.close();
  }
}

function safeChmod600(filePath) {
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // Windows NTFS ACLs govern permissions outside POSIX chmod
  }
}

function isInsideStaticOrPublic(targetPath) {
  const norm = path.resolve(targetPath).toLowerCase().replace(/\\/g, '/');
  return (
    norm.includes('/static/') ||
    norm.includes('/public/') ||
    norm.endsWith('/static') ||
    norm.endsWith('/public')
  );
}

function sqlStringLiteral(filePath) {
  return `'${path.resolve(filePath).replace(/'/g, "''")}'`;
}

function runBackup(flags) {
  const defaultDb = process.env.DATABASE_PATH?.trim()
    ? path.resolve(process.env.DATABASE_PATH.trim())
    : path.resolve(process.cwd(), 'kitchenmate.db');
  const sourceDb = flags.db ? path.resolve(String(flags.db)) : defaultDb;
  if (!fs.existsSync(sourceDb)) {
    throw new Error(`Source database not found: ${sourceDb}`);
  }

  const defaultOutDir = process.env.BACKUP_DIR?.trim()
    ? path.resolve(process.env.BACKUP_DIR.trim())
    : path.resolve(process.cwd(), '..', 'backups');
  const outDir = flags.out ? path.resolve(String(flags.out)) : defaultOutDir;

  if (isInsideStaticOrPublic(outDir)) {
    throw new Error('Refusing to store backups inside a static or public web directory.');
  }

  fs.mkdirSync(outDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const baseName = path.basename(sourceDb, path.extname(sourceDb));
  const backupPath = path.join(outDir, `${baseName}_${stamp}.db`);

  const db = new DatabaseSync(sourceDb);
  try {
    db.exec('PRAGMA busy_timeout = 5000;');
    db.exec(`VACUUM INTO ${sqlStringLiteral(backupPath)};`);
  } finally {
    db.close();
  }

  safeChmod600(backupPath);
  const check = verifyDatabaseFile(backupPath);
  if (!check.ok) {
    throw new Error(`Backup integrity check failed: ${check.status}`);
  }

  const digest = sha256File(backupPath);
  const stat = fs.statSync(backupPath);
  const manifest = {
    source_db: path.basename(sourceDb),
    backup_file: path.basename(backupPath),
    created_at: new Date().toISOString(),
    size_bytes: stat.size,
    sha256: digest,
    integrity_check: check.status,
    table_count: check.tables,
    total_rows: Object.values(check.counts).reduce((a, b) => a + b, 0),
  };
  const manifestPath = `${backupPath}.manifest.json`;
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf-8');
  safeChmod600(manifestPath);

  console.log(JSON.stringify({ ok: true, action: 'backup', backup_path: backupPath, manifest_path: manifestPath, manifest }, null, 2));
}

function runRestore(flags) {
  const fromPath = flags.from ? path.resolve(String(flags.from)) : '';
  const toPath = flags.to ? path.resolve(String(flags.to)) : '';
  if (!fromPath || !toPath) {
    throw new Error('Usage: node scripts/backup_sqlite.mjs restore --from <backup.db> --to <target.db> --confirm');
  }
  if (!fs.existsSync(fromPath)) {
    throw new Error(`Backup file not found: ${fromPath}`);
  }
  if (fs.existsSync(toPath) && !flags.confirm) {
    throw new Error('Target database already exists. Pass --confirm to create a safety backup and overwrite.');
  }

  const srcCheck = verifyDatabaseFile(fromPath);
  if (!srcCheck.ok) {
    throw new Error(`Refusing restore: source backup failed integrity_check (${srcCheck.status})`);
  }

  fs.mkdirSync(path.dirname(toPath), { recursive: true });
  let preRestoreBackup = null;
  if (fs.existsSync(toPath)) {
    const safetyDir = path.resolve(process.cwd(), '..', 'backups');
    fs.mkdirSync(safetyDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    preRestoreBackup = path.join(safetyDir, `pre_restore_${path.basename(toPath, '.db')}_${stamp}.db`);
    const curDb = new DatabaseSync(toPath);
    try {
      curDb.exec('PRAGMA busy_timeout = 5000;');
      curDb.exec(`VACUUM INTO ${sqlStringLiteral(preRestoreBackup)};`);
    } finally {
      curDb.close();
    }
    safeChmod600(preRestoreBackup);
  }

  for (const suffix of ['-wal', '-shm']) {
    const sidecar = `${toPath}${suffix}`;
    if (fs.existsSync(sidecar)) {
      fs.unlinkSync(sidecar);
    }
  }

  fs.copyFileSync(fromPath, toPath);
  safeChmod600(toPath);
  const targetCheck = verifyDatabaseFile(toPath);
  if (!targetCheck.ok) {
    throw new Error(`Restored database failed integrity_check (${targetCheck.status})`);
  }

  console.log(JSON.stringify({
    ok: true,
    action: 'restore',
    restored_to: toPath,
    pre_restore_backup: preRestoreBackup,
    integrity_check: targetCheck.status,
    table_count: targetCheck.tables,
    total_rows: Object.values(targetCheck.counts).reduce((a, b) => a + b, 0),
  }, null, 2));
}

try {
  const { command, flags } = parseArgs(process.argv.slice(2));
  if (command === 'backup') {
    runBackup(flags);
  } else if (command === 'restore') {
    runRestore(flags);
  } else if (command === 'verify') {
    const target = flags.db ? path.resolve(String(flags.db)) : '';
    if (!target || !fs.existsSync(target)) throw new Error('Usage: node scripts/backup_sqlite.mjs verify --db <file.db>');
    const res = verifyDatabaseFile(target);
    console.log(JSON.stringify({ ...res, db_path: target }, null, 2));
    if (!res.ok) process.exit(1);
  } else {
    throw new Error(`Unknown command: ${command}. Expected backup | restore | verify.`);
  }
} catch (err) {
  console.error(`[backup_sqlite] ERROR: ${err?.message || err}`);
  process.exit(1);
}
