import { DatabaseSync, backup } from 'node:sqlite';
import { mkdirSync, openSync, closeSync, unlinkSync, readFileSync, chmodSync, statSync, lstatSync, statfsSync, existsSync, writeSync, fsyncSync, linkSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fail, uuid } from './core.mjs';
import { searchable } from './records.mjs';

export function acquireLock(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (statSync(dir).mode & 0o077) fail('UNSAFE_STORAGE', 'Data directory must be private (mode 0700 or stricter).');
  const path = join(dir, 'collector.lock');
  let fd; try { fd = openSync(path, 'wx', 0o600); } catch { fail('BUSY', 'Collector lock exists. Verify no process is running before explicit stale-lock removal.'); }
  const token = `${process.pid}:${uuid()}`;
  // Synchronous descriptor writes make acquisition visible before any network work.
  returnLockWrite(fd, token);
  return () => { closeSync(fd); try { if (readFileSync(path, 'utf8') === token) unlinkSync(path); } catch { /* lock may have been deliberately removed */ } };
}
function returnLockWrite(fd, token) { writeSync(fd, token); }
export function assertSpace(dir, minimum) {
  const s = statfsSync(dir, { bigint: true }); if (s.bavail * s.bsize < BigInt(minimum)) fail('DISK_SPACE', 'Insufficient disk headroom; no new page will be checkpointed.');
}
export class Store {
  constructor(dir, { minFreeBytes = 268435456 } = {}) {
    mkdirSync(dir, { recursive: true, mode: 0o700 }); this.dir = dir; this.minFreeBytes = minFreeBytes;
    const directory = lstatSync(dir);
    if (!directory.isDirectory() || directory.isSymbolicLink() || (directory.mode & 0o077) || directory.uid !== process.getuid()) fail('UNSAFE_STORAGE', 'Database directory must be private, owned and non-symlink.');
    this.path = join(dir, 'reader.sqlite');
    let existing; try { existing = lstatSync(this.path); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (existing && (!existing.isFile() || existing.isSymbolicLink() || existing.uid !== process.getuid() || (existing.mode & 0o077))) fail('UNSAFE_STORAGE', 'Existing database must be a private owned regular file, not a symlink.');
    this.db = new DatabaseSync(this.path);
    chmodSync(this.path, 0o600);
    const version = this.db.prepare('PRAGMA user_version').get().user_version;
    if (version > 1) { this.db.close(); fail('SCHEMA_VERSION', 'Database was created by a newer reader; do not downgrade.'); }
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=2000; PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON;
      CREATE TABLE IF NOT EXISTS messages(guild TEXT NOT NULL, source TEXT NOT NULL, id TEXT NOT NULL, id_key TEXT NOT NULL, created INTEGER NOT NULL, author TEXT NOT NULL, search_text TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(guild,source,id)) STRICT;
      CREATE INDEX IF NOT EXISTS message_range ON messages(guild,source,created,id_key);
      CREATE INDEX IF NOT EXISTS message_time ON messages(guild,created,id_key);
      CREATE TABLE IF NOT EXISTS checkpoints(guild TEXT NOT NULL, source TEXT NOT NULL, boundary INTEGER NOT NULL, PRIMARY KEY(guild,source)) STRICT;
      CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY, spec TEXT NOT NULL, inventory TEXT NOT NULL, status TEXT NOT NULL, created TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS ranges(run TEXT NOT NULL REFERENCES runs(id), source TEXT NOT NULL, lower_bound INTEGER NOT NULL, upper_bound INTEGER NOT NULL, cursor TEXT NOT NULL, status TEXT NOT NULL, pages INTEGER NOT NULL DEFAULT 0, fetched INTEGER NOT NULL DEFAULT 0, error TEXT, PRIMARY KEY(run,source)) STRICT;
      CREATE TABLE IF NOT EXISTS run_items(run TEXT NOT NULL REFERENCES runs(id), source TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY(run,source,id)) STRICT;
      CREATE TABLE IF NOT EXISTS sources(id TEXT PRIMARY KEY, observation TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS run_reports(run TEXT PRIMARY KEY REFERENCES runs(id), body TEXT NOT NULL) STRICT;
      PRAGMA user_version=1;`);
  }
  close() { this.db.close(); }
  transaction(fn) { this.db.exec('BEGIN IMMEDIATE'); try { const r = fn(); this.db.exec('COMMIT'); return r; } catch (e) { this.db.exec('ROLLBACK'); throw e; } }
  recordInventory(inventory) {
    this.transaction(() => {
      const save = this.db.prepare('INSERT INTO sources VALUES(?,?) ON CONFLICT(id) DO UPDATE SET observation=excluded.observation');
      const present = new Set(inventory.sources.map(s => s.id));
      // Missing/inaccessible archives must not retain stale cached read approval.
      for (const row of this.db.prepare('SELECT id,observation FROM sources').all()) if (!present.has(row.id)) {
        const old = JSON.parse(row.observation);
        save.run(row.id, JSON.stringify({ ...old, selection: 'inaccessible', missingFromInventory: true, access: { ...old.access, readable: false } }));
      }
      for (const source of inventory.sources) save.run(source.id, JSON.stringify(source));
    });
  }
  createRun(spec, inventory) {
    const run = uuid(); this.db.prepare('INSERT INTO runs VALUES(?,?,?,?,?)').run(run, JSON.stringify(spec), JSON.stringify(inventory), 'partial', new Date().toISOString()); return run;
  }
  run(run) { const r = this.db.prepare('SELECT * FROM runs WHERE id=?').get(run); if (!r) fail('RUN_NOT_FOUND', 'Unknown run ID.'); return { ...r, spec: JSON.parse(r.spec), inventory: JSON.parse(r.inventory) }; }
  initialStart(guild) {
    return this.db.prepare("SELECT min(json_extract(spec,'$.start')) start FROM runs WHERE json_extract(spec,'$.guildId')=? AND json_extract(spec,'$.incremental')=1").get(guild).start ?? undefined;
  }
  checkpoint(guild, source) { return this.db.prepare('SELECT boundary FROM checkpoints WHERE guild=? AND source=?').get(guild, source)?.boundary; }
  range(run, source) { return this.db.prepare('SELECT * FROM ranges WHERE run=? AND source=?').get(run, source); }
  initRange(run, source, start, end, cursor) { this.db.prepare('INSERT OR IGNORE INTO ranges(run,source,lower_bound,upper_bound,cursor,status) VALUES(?,?,?,?,?,?)').run(run, source, start, end, cursor, 'partial'); }
  putRecords(records, run) {
    const q = this.db.prepare(`INSERT INTO messages VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(guild,source,id) DO UPDATE SET payload=excluded.payload,search_text=excluded.search_text,author=excluded.author`);
    const membership = run ? this.db.prepare('INSERT OR IGNORE INTO run_items VALUES(?,?,?)') : null;
    for (const r of records) {
      q.run(r.guildId, r.sourceId, r.message.id, r.message.id.padStart(20, '0'), Date.parse(r.message.timestamp), r.message.author.id, searchable(r), JSON.stringify(r));
      membership?.run(run, r.sourceId, r.message.id);
    }
  }
  savePage(run, source, records, cursor, fetched, membershipStart = -Infinity) {
    assertSpace(this.dir, this.minFreeBytes);
    this.transaction(() => {
      this.putRecords(records);
      const membership = this.db.prepare('INSERT OR IGNORE INTO run_items VALUES(?,?,?)');
      for (const record of records) if (Date.parse(record.message.timestamp) >= membershipStart) membership.run(run, source, record.message.id);
      this.db.prepare("UPDATE ranges SET cursor=?,pages=pages+1,fetched=fetched+?,error=NULL,status='partial' WHERE run=? AND source=?").run(cursor, fetched, run, source);
    });
  }
  completeRange(run, source) {
    this.db.prepare("UPDATE ranges SET status='complete',error=NULL WHERE run=? AND source=?").run(run, source);
  }
  promoteCheckpoint(run, source, { guild, boundary, initialStart }) {
    this.transaction(() => {
      const previous = this.checkpoint(guild, source); const range = this.range(run, source);
      if (!range || range.status !== 'complete') fail('CHECKPOINT_GAP', 'Cannot advance an incomplete source.');
      if ((previous === undefined && range.lower_bound === initialStart) || (previous !== undefined && range.lower_bound <= previous && boundary >= previous)) {
        this.db.prepare('INSERT INTO checkpoints VALUES(?,?,?) ON CONFLICT(guild,source) DO UPDATE SET boundary=max(boundary,excluded.boundary)').run(guild, source, boundary);
      } else fail('CHECKPOINT_GAP', 'Continuous checkpoint would skip an uncollected interval.');
    });
  }
  resetRange(run, source, cursor, error) {
    this.transaction(() => {
      this.db.prepare("UPDATE ranges SET cursor=?,status='partial',error=?,pages=0,fetched=0 WHERE run=? AND source=?").run(cursor, JSON.stringify(error), run, source);
      this.db.prepare('DELETE FROM run_items WHERE run=? AND source=?').run(run, source);
    });
  }
  saveReport(run, report) { this.db.prepare('INSERT INTO run_reports VALUES(?,?) ON CONFLICT(run) DO UPDATE SET body=excluded.body').run(run, JSON.stringify(report)); }
  report(run) { const r = this.db.prepare('SELECT body FROM run_reports WHERE run=?').get(run); return r ? JSON.parse(r.body) : null; }
  rangeError(run, source, error) { this.db.prepare("UPDATE ranges SET status='partial',error=? WHERE run=? AND source=?").run(JSON.stringify(error), run, source); }
  ranges(run) { return this.db.prepare('SELECT * FROM ranges WHERE run=? ORDER BY source').all(run); }
  setRunStatus(run, status) { this.db.prepare('UPDATE runs SET status=? WHERE id=?').run(status, run); }
  *records({ guild, start, end, sources, run }) {
    const args = [guild, start, end]; let extra = '';
    if (sources?.length) { extra += ` AND m.source IN (${sources.map(() => '?').join(',')})`; args.push(...sources); }
    if (run) { extra += ' AND EXISTS(SELECT 1 FROM run_items r WHERE r.run=? AND r.source=m.source AND r.id=m.id)'; args.push(run); }
    for (const r of this.db.prepare(`SELECT payload FROM messages m WHERE m.guild=? AND m.created>=? AND m.created<?${extra} ORDER BY m.created,m.id_key`).iterate(...args)) yield JSON.parse(r.payload);
  }
  counts() {
    const size = path => { try { return statSync(path).size; } catch (e) { if (e.code === 'ENOENT') return 0; throw e; } };
    const mainBytes = size(this.path), walBytes = size(`${this.path}-wal`), shmBytes = size(`${this.path}-shm`);
    return { messages: this.db.prepare('SELECT count(*) n FROM messages').get().n, ranges: this.db.prepare('SELECT count(*) n FROM ranges').get().n,
      bytes: mainBytes, mainBytes, walBytes, shmBytes, totalSqliteBytes: mainBytes + walBytes + shmBytes };
  }
  async backupTo(target) {
    if (existsSync(target)) fail('OUTPUT_EXISTS', 'Backup destination already exists.');
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    const temporary = `${target}.${uuid()}.tmp`; const created = openSync(temporary, 'wx', 0o600); closeSync(created);
    try {
      await backup(this.db, temporary);
      const check = new DatabaseSync(temporary, { readOnly: true });
      try { if (check.prepare('PRAGMA integrity_check').all().some(r => r.integrity_check !== 'ok')) fail('BACKUP_INVALID', 'Backup failed integrity verification.'); }
      finally { check.close(); }
      const file = openSync(temporary, 'r'); try { fsyncSync(file); } finally { closeSync(file); }
      linkSync(temporary, target); unlinkSync(temporary);
      const dir = openSync(dirname(target), 'r'); try { fsyncSync(dir); } finally { closeSync(dir); }
    } finally { try { unlinkSync(temporary); } catch { /* published or failed before file creation */ } }
  }
}
