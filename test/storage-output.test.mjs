import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, readFileSync, mkdirSync, symlinkSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { Store, acquireLock, assertSpace } from '../src/store.mjs';
import { collect } from '../src/collect.mjs';
import { exportBundle, localSearch, safeOutput } from '../src/output.mjs';
import { makeBackup, verifyDatabase, purge } from '../src/maintenance.mjs';
import { search } from '../src/search.mjs';
import { discover } from '../src/sources.mjs';
import { assertLive, Budget, ReaderError } from '../src/core.mjs';
import { GUILD, START, FixtureAPI, config, msg, temp } from './fixtures.mjs';
const range = { start: START, end: START + 1000, incremental: false };
async function setup(t) { const dir = temp(t), cfg = config(dir), store = new Store(dir, { minFreeBytes: 1 }); t.after(() => store.close()); const m = msg(1); m.content = 'line 1,"quoted"\n🧚'; m.embeds = [{ fields: [{ name: 'problem', value: 'lost skull' }] }]; const api = new FixtureAPI([m]); const run = await collect(api, store, cfg, range); return { dir, cfg, store, api, run, m }; }
function parseCSV(s) {
  const rows = []; let row = [], value = '', quoted = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]; if (c === '"') { if (quoted && s[i + 1] === '"') { value += '"'; i++; } else quoted = !quoted; }
    else if (c === ',' && !quoted) { row.push(value); value = ''; }
    else if (c === '\n' && !quoted) { row.push(value.replace(/\r$/, '')); rows.push(row); row = []; value = ''; }
    else value += c;
  } return rows;
}
test('JSONL/CSV round trip, integrity hash, immutable outputs and honest manifest', async t => {
  const { dir, store, run, m } = await setup(t);
  const file = join(dir, 'exports', 'a.jsonl'); const out = exportBundle(store, { guild: GUILD, runId: run.runId, destination: file });
  assert.equal(out.records, 1); assert.equal(JSON.parse(readFileSync(file, 'utf8')).message.content, m.content);
  assert.equal(out.sha256, createHash('sha256').update(readFileSync(file)).digest('hex'));
  assert.equal(JSON.parse(readFileSync(out.manifest)).collectionReport.status, 'complete');
  assert.throws(() => exportBundle(store, { guild: GUILD, runId: run.runId, destination: file }), { code: 'OUTPUT_EXISTS' });
  const csv = join(dir, 'exports', 'a.csv'); exportBundle(store, { guild: GUILD, runId: run.runId, destination: csv, format: 'csv' });
  const parsed = parseCSV(readFileSync(csv, 'utf8')); assert.deepEqual(parsed[0], ['ID', 'Author', 'Author ID', 'Content', 'Timestamp']); assert.equal(parsed[1][3], m.content);
  assert.equal(parsed[1][1], m.author.username, 'CSV Author must be username to match wiki raw/data schema');
  assert.match(parsed[1][4], /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/, 'CSV Timestamp must match wiki ISO Z millis');
});
test('streaming export timeout leaves no published complete file', async t => {
  const { dir, store, run } = await setup(t); const budget = new Budget(); budget.check = () => { throw new ReaderError('BUDGET_EXHAUSTED', 'fixture'); };
  const destination = join(dir, 'timed.jsonl'); assert.throws(() => exportBundle(store, { guild: GUILD, runId: run.runId, destination, budget }), { code: 'BUDGET_EXHAUSTED' }); assert.equal(existsSync(destination), false);
});
test('local search matches form text, reports actual scan count, bounded limit and scan budget', async t => {
  const { store } = await setup(t);
  const r = localSearch(store, { guild: GUILD, ...range, query: 'skull' }); assert.equal(r.scanned, 1); assert.equal(r.matched, 1); assert.equal(r.status, 'cached-unverified');
  const limited = localSearch(store, { guild: GUILD, ...range, query: 'skull', maxScan: 0 }); assert.equal(limited.scanned, 0); assert.equal(limited.status, 'partial');
});
test('native search scoped to approved channels and labels omitted reactions; fallback bounded', async t => {
  const { store, api, cfg, m } = await setup(t); const inventory = await discover(api, cfg);
  api.search = async params => { assert.deepEqual(params.channel_id, ['100']); return { messages: [[{ ...m, hit: true }]], total_results: 1 }; };
  const native = await search(api, store, cfg, inventory, { ...range, query: 'line', backend: 'native' }); assert.equal(native.returned, 1); assert.equal(native.reactionsAvailable, false);
  api.search = async () => { throw new ReaderError('SOURCE_INACCESSIBLE', 'unavailable'); };
  const fallback = await search(api, store, cfg, inventory, { ...range, query: 'skull', backend: 'auto' }); assert.equal(fallback.backend, 'local'); assert.equal(fallback.scanned, 1);
});
test('backup uses SQLite consistent backup, restore has records/checkpoints, purge requires consent', async t => {
  const { dir, store, api, cfg } = await setup(t); await collect(api, store, cfg, { ...range, incremental: true });
  const backup = join(dir, 'backups', 'backup.sqlite'); assert.equal((await makeBackup(store, backup)).integrity, 'ok'); assert.equal(verifyDatabase(backup).checkpoints, 1);
  const restoreDir = join(dir, 'restore'); mkdirSync(restoreDir, { mode: 0o700 }); copyFileSync(backup, join(restoreDir, 'reader.sqlite'));
  const restored = new Store(restoreDir, { minFreeBytes: 1 }); assert.equal(restored.counts().messages, 1); assert.equal(restored.checkpoint(GUILD, '100'), range.end); restored.close();
  assert.throws(() => purge(store, { guild: GUILD, authorId: '400' }), { code: 'CONFIRMATION_REQUIRED' });
  const result = purge(store, { guild: GUILD, authorId: '400', confirm: 'DELETE', copiesAcknowledged: true }); assert.equal(result.deleted, 1); assert.equal(store.counts().messages, 0);
});
test('lock is exclusive, does not auto-steal stale locks, rejects broad directory permissions', t => {
  const dir = temp(t); const release = acquireLock(dir); assert.throws(() => acquireLock(dir), { code: 'BUSY' }); release(); const again = acquireLock(dir); again();
  chmodSync(dir, 0o755); assert.throws(() => acquireLock(dir), { code: 'UNSAFE_STORAGE' }); chmodSync(dir, 0o700);
});
test('out-of-tree and symlink output escapes rejected; low disk fails before writes', t => {
  const dir = temp(t), other = temp(t); symlinkSync(other, join(dir, 'escape'));
  assert.throws(() => safeOutput(join(dir, 'escape', 'bad.jsonl'), dir), { code: 'UNSAFE_STORAGE' });
  assert.throws(() => safeOutput(join(other, 'bad.jsonl'), dir), { code: 'UNSAFE_STORAGE' });
  assert.throws(() => assertSpace(dir, Number.MAX_SAFE_INTEGER), { code: 'DISK_SPACE' });
});
test('deployment gates reject unapproved storage/content; no implicit activation', t => {
  const cfg = config(temp(t)); assert.throws(() => assertLive(cfg), { code: 'LIVE_NOT_APPROVED' });
  cfg.deployment = { enabled: true, persistentLocalDiskVerified: true, encryptionAtRestVerified: true, privacyApproved: true, accessApproved: true, privacyUrl: 'https://example.invalid/privacy', deletionContact: 'team contact', retentionDays: 30 };
  assert.doesNotThrow(() => assertLive(cfg)); cfg.ticketRules.reviewed = false; assert.throws(() => assertLive(cfg, { content: true }), { code: 'TICKET_RULES_UNVERIFIED' });
});
test('end permission change prevents continuous promotion and resets range for recollection', async t => {
  const { dir, store, cfg } = await setup(t); const api = new FixtureAPI([msg(1)]); let n = 0;
  api.channels = async () => [{ id: '100', type: 0, permission_overwrites: ++n === 1 ? [] : [{ id: GUILD, type: 0, deny: '65536', allow: '0' }] }];
  const r = await collect(api, store, cfg, { ...range, incremental: true }); assert.equal(r.status, 'partial'); assert.equal(store.checkpoint(GUILD, '100'), undefined); assert.equal(store.range(r.runId, '100').pages, 0);
});
