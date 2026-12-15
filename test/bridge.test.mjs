import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync, symlinkSync, mkdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { packBundle } from '../src/pack.mjs';
import { collect, readMessage } from '../src/collect.mjs';
import { Store, acquireLock } from '../src/store.mjs';
import { normalize } from '../src/records.mjs';
import { validateConfig } from '../src/core.mjs';
import { Budget } from '../src/core.mjs';
import { DiscordReader } from '../src/discord.mjs';
import { main, options } from '../src/cli.mjs';
import { localProfile, needsCredential } from '../src/local-access.mjs';
import { config, temp, FixtureAPI, msg, START } from './fixtures.mjs';

const deployment = { enabled: true, persistentLocalDiskVerified: true, encryptionAtRestVerified: true, accessApproved: true,
  privacyApproved: true, privacyUrl: 'https://example.invalid/privacy', deletionContact: 'synthetic fixture', retentionDays: 30 };
async function setup(t, messages = [msg(1)]) {
  const c = { ...config(temp(t)), preserveRawMessages: true, deployment };
  const store = new Store(c.dataDir, c.limits); t.after(() => store.close());
  const result = await collect(new FixtureAPI(messages), store, c, { start: START, end: START + 1000, incremental: true });
  assert.equal(result.status, 'complete');
  return { c, store, result, inventory: store.run(result.runId).inventory };
}
test('bridge: raw collection packs exact message text and unknown fields with verified hashes and private files', async t => {
  const m = { ...msg(1), content: 'raw\n🧡\t=unchanged', new_api_field: { keep: true } };
  const { c, store, result, inventory } = await setup(t, [m]);
  const out = join(c.dataDir, 'archive'), packed = await packBundle(store, c, inventory, result.runId, out);
  assert.equal(packed.messages, 1);
  const manifest = JSON.parse(readFileSync(join(out, 'manifest.json'))), f = manifest.files[0];
  const compressed = readFileSync(join(out, f.path)), raw = gunzipSync(compressed);
  assert.deepEqual(JSON.parse(raw).message, m); assert.equal(manifest.mediaDownloaded, false);
  assert.equal(createHash('sha256').update(compressed).digest('hex'), f.sha256);
  assert.equal(createHash('sha256').update(raw).digest('hex'), f.uncompressedSha256);
  assert.equal(f.verifiedGzipReadback, true); assert.equal(manifest.partitionTimezone, 'UTC');
  assert.equal(statSync(out).mode & 0o777, 0o700); assert.equal(statSync(join(out, f.path)).mode & 0o777, 0o600);
  await assert.rejects(packBundle(store, c, inventory, result.runId, out), { code: 'OUTPUT_EXISTS' });
  await assert.rejects(packBundle(store, c, inventory, result.runId, join(c.dataDir, '..', 'outside')), { code: 'UNSAFE_STORAGE' });
  const elsewhere = temp(t); symlinkSync(elsewhere, join(c.dataDir, 'escape'));
  await assert.rejects(packBundle(store, c, inventory, result.runId, join(c.dataDir, 'escape', 'out')), { code: 'UNSAFE_STORAGE' });
});
test('bridge: archive rejects changed scope, incomplete/purged run, wrong server, missing raw fidelity', async t => {
  const { c, store, result, inventory } = await setup(t); const out = () => join(c.dataDir, 'rejected');
  await assert.rejects(packBundle(store, c, { sources: [] }, result.runId, out()), { code: 'NO_SOURCES' });
  await assert.rejects(packBundle(store, { ...c, guildId: '2' }, inventory, result.runId, out()), { code: 'WRONG_SERVER' });
  for (const status of ['partial', 'data-purged']) {
    store.setRunStatus(result.runId, status);
    await assert.rejects(packBundle(store, c, inventory, result.runId, out()), { code: 'INCOMPLETE_RUN' });
  }
  store.setRunStatus(result.runId, 'complete');
  const r = [...store.records({ guild: c.guildId, start: START, end: START + 1000 })][0]; delete r.rawMessagePreserved;
  store.transaction(() => store.putRecords([r]));
  await assert.rejects(packBundle(store, c, inventory, result.runId, out()), { code: 'RAW_FIDELITY' });
  assert.equal(existsSync(join(out(), 'manifest.json')), false);
});
test('bridge: incremental archives contain new interval members, not overlap duplicates', async t => {
  const { c, store } = await setup(t, [msg(1)]);
  const result = await collect(new FixtureAPI([msg(1), msg(2, '100', START + 1500)]), store, c, { start: START, end: START + 2000, incremental: true });
  const packed = await packBundle(store, c, store.run(result.runId).inventory, result.runId, join(c.dataDir, 'delta'));
  assert.equal(packed.messages, 1); assert.equal(store.counts().messages, 2);
});
test('bridge: raw quoted bodies and forwarded snapshots cannot bypass source boundaries', () => {
  const m = { ...msg(1), referenced_message: { ...msg(2), referenced_message: { ...msg(3, '999'), content: 'SECRET_CROSS_SOURCE' } },
    message_snapshots: [{ message: { content: 'SECRET_FORWARD' } }] };
  const r = normalize(m, { id: '100' }, '200', undefined, { preserveRaw: true });
  assert.equal(r.omittedReferenceBody, true); assert.equal(r.omittedMessageSnapshots, true);
  assert.ok(!JSON.stringify(r).includes('SECRET_')); assert.equal(r.message.referenced_message.id, msg(2).id);
  const normal = normalize(m, { id: '100' }, '200'); assert.equal(normal.message.message_snapshots, undefined);
});
test('bridge: direct read with raw enabled does not downgrade archive member fidelity', async t => {
  const { c, store, inventory } = await setup(t); const m = { ...msg(1), new_field: true };
  await readMessage(new FixtureAPI([m]), store, c, inventory, '100', m.id);
  const r = [...store.records({ guild: c.guildId, start: START, end: START + 1000 })][0];
  assert.equal(r.rawMessagePreserved, true); assert.equal(r.message.new_field, true);
});
test('bridge: validated configs default to 1s pacing and reject invalid raw/pacing options', t => {
  const c = config(temp(t)); assert.equal(validateConfig(c).limits.minRequestIntervalMs, 1000);
  assert.throws(() => validateConfig({ ...c, preserveRawMessages: 'true' }), { code: 'INVALID_CONFIG' });
  assert.throws(() => validateConfig({ ...c, limits: { ...c.limits, minRequestIntervalMs: -1 } }), { code: 'INVALID_CONFIG' });
});
test('bridge: storage accounting includes WAL/SHM without changing legacy bytes meaning', async t => {
  const { store } = await setup(t); const counts = store.counts();
  assert.equal(counts.bytes, counts.mainBytes); assert.equal(counts.walBytes, statSync(`${store.path}-wal`).size);
  assert.equal(counts.totalSqliteBytes, counts.mainBytes + counts.walBytes + counts.shmBytes);
});
test('bridge: narrow guild/time queries use the new index even after reopening an old database', async t => {
  const { store } = await setup(t);
  store.db.exec('DROP INDEX message_time');
  const reopened = new Store(store.dir, { minFreeBytes: 1 });
  try {
    const plan = reopened.db.prepare('EXPLAIN QUERY PLAN SELECT payload FROM messages m WHERE guild=? AND created>=? AND created<? ORDER BY created,id_key').all('1', START, START + 1000);
    assert.ok(plan.some(p => p.detail.includes('message_time'))); assert.ok(!plan.some(p => p.detail.includes('TEMP B-TREE')));
  } finally { reopened.close(); }
});
test('bridge: concurrent REST buckets keep separate paced start slots', async t => {
  const original = globalThis.fetch; t.after(() => { globalThis.fetch = original; });
  let now = 10000; const times = [];
  globalThis.fetch = async () => { times.push(now); return new Response(JSON.stringify([]), { headers: { 'content-type': 'application/json' } }); };
  const budget = new Budget({ maxRequests: 10, maxSeconds: 30, minRequestIntervalMs: 100 }, { now: () => now });
  budget.wait = async ms => { now += ms; };
  const api = new DiscordReader({ token: 'SYNTHETIC_ONLY', guildId: '200', budget });
  await Promise.all([api.guild(), api.roles(), api.channels()]);
  assert.equal(times.length, 3); assert.ok(times[1] - times[0] >= 100); assert.ok(times[2] - times[1] >= 100);
});
test('bridge: repeated busy lock failures do not leak signal listeners', async t => {
  const c = config(temp(t)), file = join(temp(t), 'config.json'); writeFileSync(file, JSON.stringify(c));
  const release = acquireLock(c.dataDir); t.after(release);
  const before = ['SIGINT', 'SIGTERM'].map(s => process.listenerCount(s));
  for (let i = 0; i < 3; i++) await assert.rejects(main(['doctor', '--config', file]), { code: 'BUSY' });
  assert.deepEqual(['SIGINT', 'SIGTERM'].map(s => process.listenerCount(s)), before);
});
test('bridge: scoped launcher searches approved local cache without credential access; native requires a valid dedicated credential', t => {
  const home = temp(t), profile = localProfile('test', home); mkdirSync(profile.dataDir, { recursive: true, mode: 0o700 });
  const c = { ...config(profile.dataDir), applicationId: profile.applicationId, guildId: profile.guildId, codexCredentialUseApproved: false, deployment };
  writeFileSync(profile.configPath, JSON.stringify(c), { mode: 0o600 });
  const store = new Store(profile.dataDir, c.limits), source = { id: '100', type: 0, selection: 'included', access: { readable: true, unsafe: false, bits: '66560' } };
  store.recordInventory({ sources: [source] }); store.transaction(() => store.putRecords([normalize(msg(1), source, c.guildId)])); store.close();
  const run = extra => spawnSync(process.execPath, [resolve('scripts/pixie-local.mjs'), '--profile', 'test', 'search', ...extra,
    '--query', 'message', '--start', new Date(START).toISOString(), '--end', new Date(START + 1000).toISOString()],
    { encoding: 'utf8', cwd: '/private/tmp', env: { ...process.env, HOME: home, DISCORD_BOT_TOKEN: '' } });
  for (const args of [[], ['--backend=local'], ['--backend', 'local']]) {
    const child = run(args); assert.equal(child.status, 2, child.stderr); assert.equal(JSON.parse(child.stdout).returned, 1);
  }
  writeFileSync(join(profile.base, 'bot-token'), '', { mode: 0o600 });
  for (const backend of ['auto', 'native']) {
    const child = run(['--backend', backend]); assert.equal(child.status, 1); assert.equal(JSON.parse(child.stderr).error.code, 'TOKEN_REQUIRED');
  }
  for (const backend of ['local', 'auto', 'native']) assert.equal(needsCredential({ command: 'search' }, options(['search', '--backend', backend]).values), backend !== 'local');
});
