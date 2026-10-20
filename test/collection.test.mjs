import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.mjs';
import { collect, collectSource, readMessage } from '../src/collect.mjs';
import { ReaderError, snowflakeAt } from '../src/core.mjs';
import { discover } from '../src/sources.mjs';
import { GUILD, START, FixtureAPI, config, msg, temp } from './fixtures.mjs';
function storeFor(t) { const dir = temp(t); const store = new Store(dir, { minFreeBytes: 1 }); t.after(() => store.close()); return { store, cfg: config(dir) }; }
const bounds = { start: START, end: START + 1000, incremental: false };
test('exact eligible ID set over >3 pages, Unicode/forms, boundaries and duplicate text', async t => {
  const { store, cfg } = storeFor(t); const messages = Array.from({ length: 330 }, (_, i) => msg(i));
  messages.push(msg(990, '100', START - 1), msg(991, '100', START + 1000));
  messages[10].content = 'quoted "hello"\n🧚 café'; messages[10].embeds = [{ fields: [{ name: 'Issue', value: 'form answer' }] }];
  messages[11].content = messages[10].content;
  const api = new FixtureAPI(messages); const result = await collect(api, store, cfg, bounds);
  assert.equal(result.status, 'complete');
  const records = [...store.records({ guild: GUILD, start: START, end: START + 1000 })];
  assert.deepEqual(new Set(records.map(r => r.message.id)), new Set(messages.filter(m => Date.parse(m.timestamp) >= START && Date.parse(m.timestamp) < START + 1000).map(m => m.id)));
  assert.equal(records[10].message.content, messages[10].content); assert.deepEqual(records[10].message.embeds, messages[10].embeds);
  assert.ok(result.sources[0].pages >= 4); assert.equal(records[0].message.id, messages[0].id);
});
test('same-millisecond snowflakes keep exact integer identity and all messages', async t => {
  const { store, cfg } = storeFor(t); const messages = Array.from({ length: 260 }, (_, i) => msg(i, '100', START));
  const result = await collect(new FixtureAPI(messages), store, cfg, bounds);
  assert.equal(result.status, 'complete'); assert.equal(store.counts().messages, 260);
});
test('interrupted range resumes frozen cursor without duplicate data/checkpoint skip', async t => {
  const { store, cfg } = storeFor(t); const api = new FixtureAPI(Array.from({ length: 260 }, (_, i) => msg(i)));
  const original = api.history.bind(api); let calls = 0;
  api.history = async (...args) => { if (++calls === 2) throw new ReaderError('BUDGET_EXHAUSTED', 'test interruption'); return original(...args); };
  const first = await collect(api, store, cfg, { ...bounds, incremental: true });
  assert.equal(first.status, 'partial'); assert.equal(store.counts().messages, 100); assert.equal(store.checkpoint(GUILD, '100'), undefined);
  const cursor = store.ranges(first.runId)[0].cursor;
  api.history = original; api.calls = [];
  const resumed = await collect(api, store, cfg, {}, { runId: first.runId });
  assert.equal(resumed.status, 'complete'); assert.equal(store.counts().messages, 260); assert.equal(store.checkpoint(GUILD, '100'), bounds.end);
  assert.equal(api.calls.find(c => c.kind === 'history').before, cursor);
});
test('ad-hoc past window never advances continuous checkpoint; missed hours catch up', async t => {
  const { store, cfg } = storeFor(t); const api = new FixtureAPI([msg(10), msg(2010, '100', START + 2010)]);
  await collect(api, store, cfg, { ...bounds, incremental: true });
  await collect(api, store, cfg, { start: START + 2000, end: START + 3000, incremental: false });
  assert.equal(store.checkpoint(GUILD, '100'), START + 1000);
  const last = await collect(api, store, cfg, { start: START, end: START + 4000, incremental: true });
  assert.equal(last.status, 'complete'); assert.equal(store.checkpoint(GUILD, '100'), START + 4000); assert.equal(store.counts().messages, 2);
});
test('failed page transaction rolls back BOTH data and progress', async t => {
  const { store, cfg } = storeFor(t); const api = new FixtureAPI([msg(1)]); const inv = await discover(api, cfg);
  const spec = { ...bounds, guildId: GUILD, overlapMs: 60000 }; const run = store.createRun(spec, inv);
  store.db.exec("CREATE TRIGGER simulate_disk BEFORE UPDATE ON ranges BEGIN SELECT RAISE(ABORT,'simulated disk write failure'); END;");
  await assert.rejects(collectSource(api, store, run, inv.sources[0], spec));
  assert.equal(store.counts().messages, 0); assert.equal(store.range(run, '100').cursor, snowflakeAt(bounds.end)); assert.equal(store.checkpoint(GUILD, '100'), undefined);
});
test('forbidden source is partial, not empty success; other sources continue', async t => {
  const { store, cfg } = storeFor(t); const api = new FixtureAPI([msg(1, '101')], [{ id: '100', name: 'a', type: 0 }, { id: '101', name: 'b', type: 0 }]);
  const original = api.history.bind(api); api.history = async (channel, opts) => { if (channel === '100') throw new ReaderError('SOURCE_INACCESSIBLE', 'fixture'); return original(channel, opts); };
  const r = await collect(api, store, cfg, bounds); assert.equal(r.status, 'partial'); assert.equal(r.sources[0].status, 'partial'); assert.equal(r.sources[1].status, 'complete-with-records');
});
test('empty channel succeeds only with checked history access; missing expected source is partial', async t => {
  const { store, cfg } = storeFor(t); cfg.expectedSourceIds = ['999'];
  const r = await collect(new FixtureAPI(), store, cfg, bounds); assert.equal(r.status, 'partial'); assert.equal(r.sources[0].status, 'complete-empty'); assert.ok(r.issues.some(i => i.code === 'EXPECTED_SOURCE_MISSING'));
});
test('new source at end discovery prevents complete assertion', async t => {
  const { store, cfg } = storeFor(t); const api = new FixtureAPI([msg(1)]); let calls = 0;
  api.channels = async () => ++calls === 1 ? [{ id: '100', type: 0 }] : [{ id: '100', type: 0 }, { id: '101', type: 0 }];
  const r = await collect(api, store, cfg, bounds); assert.equal(r.status, 'partial'); assert.ok(r.issues.some(i => i.code === 'INVENTORY_CHANGED'));
});
test('malformed or repeated pagination is rejected without advancing checkpoint', async t => {
  const { store, cfg } = storeFor(t); const m = msg(1); const api = new FixtureAPI([m]); api.history = async () => [m, m];
  const r = await collect(api, store, cfg, { ...bounds, incremental: true }); assert.equal(r.status, 'partial'); assert.equal(store.counts().messages, 0); assert.equal(store.checkpoint(GUILD, '100'), undefined);
});
test('direct read stores exact record with labelled bounded context, no continuous checkpoint', async t => {
  const { store, cfg } = storeFor(t); const messages = [msg(1), msg(2)]; const api = new FixtureAPI(messages); const inventory = await discover(api, cfg);
  const r = await readMessage(api, store, cfg, inventory, '100', messages[0].id, { context: 1 });
  assert.equal(r.records[0].kind, 'requested'); assert.ok(r.records.some(r => r.kind === 'context')); assert.equal(store.checkpoint(GUILD, '100'), undefined);
});
test('ID-bounded requests are exclusive and never continuous checkpoint claims', async t => {
  const { store, cfg } = storeFor(t); const messages = Array.from({ length: 10 }, (_, i) => msg(i));
  const api = new FixtureAPI(messages);
  const r = await collect(api, store, cfg, { ...bounds, afterId: messages[2].id, beforeId: messages[6].id });
  assert.equal(r.status, 'complete'); assert.deepEqual([...store.records({ guild: GUILD, ...bounds })].map(r => r.message.id), messages.slice(3, 6).map(m => m.id));
  await assert.rejects(collect(api, store, cfg, { ...bounds, incremental: true, afterId: messages[2].id }), { code: 'INVALID_RANGE' });
});
test('unverified end discovery leaves continuous watermark unchanged; resume verifies then promotes', async t => {
  const { store, cfg } = storeFor(t); const api = new FixtureAPI([msg(1)]); let n = 0;
  const identity = api.identity.bind(api); api.identity = async () => { if (++n === 2) throw new ReaderError('BUDGET_EXHAUSTED', 'fixture'); return identity(); };
  const r = await collect(api, store, cfg, { ...bounds, incremental: true }); assert.equal(r.status, 'partial'); assert.equal(store.checkpoint(GUILD, '100'), undefined);
  api.identity = identity; const resumed = await collect(api, store, cfg, {}, { runId: r.runId }); assert.equal(resumed.status, 'complete'); assert.equal(store.checkpoint(GUILD, '100'), bounds.end);
});
