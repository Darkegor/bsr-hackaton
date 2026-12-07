import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';

function protectWindows(value, operation) {
  const command = 'Add-Type -AssemblyName System.Security; ' +
    '$value=[Convert]::FromBase64String([Console]::ReadLine()); ' +
    `$result=[Security.Cryptography.ProtectedData]::${operation}($value,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); ` +
    '[Console]::WriteLine([Convert]::ToBase64String($result))';
  const exe = join(process.env.SystemRoot || 'C:/Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const result = execFileSync(exe, ['-NoProfile', '-NonInteractive', '-Command', command], {
    input: value.toString('base64') + '\n', encoding: 'utf8', windowsHide: true, timeout: 10000, stdio: ['pipe', 'pipe', 'pipe']
  });
  return Buffer.from(result.trim(), 'base64');
}

function dataKey(directory) {
  const keyFile = join(directory, 'secrets.key');
  const windows = process.platform === 'win32';
  let bytes;
  try { bytes = readFileSync(keyFile); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const raw = randomBytes(32);
    const material = windows ? protectWindows(raw, 'Protect') : raw;
    try { writeFileSync(keyFile, material, { flag: 'wx', mode: 0o600 }); return raw; }
    catch (creationError) {
      if (creationError.code !== 'EEXIST') throw creationError;
      bytes = readFileSync(keyFile);
    }
  }
  if (!windows) return bytes;
  if (bytes.length !== 32) return protectWindows(bytes, 'Unprotect');
  const temporary = keyFile + '.protected';
  writeFileSync(temporary, protectWindows(bytes, 'Protect'), { mode: 0o600 });
  renameSync(temporary, keyFile);
  return bytes;
}

export class Store {
  constructor(directory) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    this.key = dataKey(directory);
    this.db = new DatabaseSync(join(directory, 'guardian.sqlite'));
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS records (
        scope TEXT NOT NULL, category TEXT NOT NULL, id TEXT NOT NULL, value TEXT NOT NULL,
        PRIMARY KEY(scope, category, id)
      );
    `);
  }

  get(scope, category, id) {
    const row = this.db.prepare('SELECT value FROM records WHERE scope=? AND category=? AND id=?').get(scope, category, id);
    return row ? JSON.parse(row.value) : null;
  }

  list(scope, category) {
    return this.db.prepare('SELECT value FROM records WHERE scope=? AND category=? ORDER BY id')
      .all(scope, category).map(row => JSON.parse(row.value));
  }

  put(scope, category, id, value) {
    this.db.prepare('INSERT INTO records VALUES (?,?,?,?) ON CONFLICT(scope,category,id) DO UPDATE SET value=excluded.value')
      .run(scope, category, id, JSON.stringify(value));
    return value;
  }

  remove(scope, category, id) {
    this.db.prepare('DELETE FROM records WHERE scope=? AND category=? AND id=?').run(scope, category, id);
  }

  clear(scope, category) {
    this.db.prepare('DELETE FROM records WHERE scope=? AND category=?').run(scope, category);
  }

  transaction(run) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const value = run();
      this.db.exec('COMMIT');
      return value;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  settings() {
    const row = this.get('system', 'settings', 'active');
    if (!row) return null;
    const { secrets, ...config } = row;
    return { ...config, ...this.openSecret(secrets) };
  }

  openSecret(secrets) {
    const decipher = createDecipheriv('aes-256-gcm', this.key, Buffer.from(secrets.iv, 'hex'));
    decipher.setAuthTag(Buffer.from(secrets.tag, 'hex'));
    const plain = Buffer.concat([decipher.update(Buffer.from(secrets.data, 'hex')), decipher.final()]);
    return JSON.parse(plain.toString());
  }

  saveSettings(settings) {
    const { token, aiKey, ...config } = settings;
    this.put('system', 'settings', 'active', { ...config, secrets: this.sealSecret({ token, aiKey }) });
  }

  resetSettings() {
    this.transaction(() => {
      this.remove('system', 'settings', 'active');
      this.remove('system', 'service', 'job');
      this.remove('system', 'mail', 'connection');
      this.db.prepare("DELETE FROM records WHERE category = 'mail' AND id = 'policy'").run();
      this.db.prepare(`UPDATE records SET value = json_set(value, '$.status', 'skipped', '$.reason', ?)
        WHERE category = 'outbox' AND json_extract(value, '$.status') = 'queued'`).run('Настройки отправки сброшены.');
    });
  }

  sealSecret(value) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const data = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
    return { data: data.toString('hex'), iv: iv.toString('hex'), tag: cipher.getAuthTag().toString('hex') };
  }

  close() {
    this.db.close();
  }
}
