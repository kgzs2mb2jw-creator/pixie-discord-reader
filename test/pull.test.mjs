import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.mjs';
import { collect } from '../src/collect.mjs';
import { pullRequest } from '../src/pull.mjs';
import { GUILD, FixtureAPI, config, msg, temp } from './fixtures.mjs';
const DAY = 86_400_000, FIRST = Date.parse('2026-10-01T00:00:00Z');
function setup(t) { const dir = temp(t), cfg = config(dir), store = new Store(dir, { minFreeBytes: 1 }); t.after(() => store.close()); return { cfg, store }; }
test('first pull requires an explicit history start, never silently picks one hour', t => {
  const { cfg, store } = setup(t);
  store.createRun({ guildId: GUILD, start: FIRST, end: FIRST + 3600000, incremental: false }, { sources: [] });
  assert.throws(() => pullRequest(store, cfg, {}, FIRST + 7 * DAY), { code: 'INITIAL_START_REQUIRED' });
  const initial = pullRequest(store, cfg, { start: new Date(FIRST).toISOString() }, FIRST + 7 * DAY);
  assert.equal(initial.start, FIRST); assert.equal(initial.end, FIRST + 7 * DAY); assert.equal(initial.incremental, true);
});
test('on-demand pulls remember initial start and catch all messages after a six-day gap', async t => {
  const { cfg, store } = setup(t);
  const messages = [msg(1, '100', FIRST + 1000), msg(2, '100', FIRST + 3 * DAY), msg(3, '100', FIRST + 6 * DAY)];
  const api = new FixtureAPI(messages);
  const first = await collect(api, store, cfg, pullRequest(store, cfg, { start: new Date(FIRST).toISOString() }, FIRST + DAY));
  assert.equal(first.status, 'complete'); assert.equal(store.checkpoint(GUILD, '100'), FIRST + DAY);
  const secondRequest = pullRequest(store, cfg, {}, FIRST + 7 * DAY);
  assert.equal(secondRequest.start, FIRST); assert.equal(secondRequest.end, FIRST + 7 * DAY);
  const second = await collect(api, store, cfg, secondRequest);
  assert.equal(second.status, 'complete'); assert.equal(store.counts().messages, 3); assert.equal(store.checkpoint(GUILD, '100'), FIRST + 7 * DAY);
  assert.ok(store.range(second.runId, '100').lower_bound < FIRST + 2 * DAY);
});
test('configured bootstrap start, explicit end and source filter preserve on-demand semantics', t => {
  const { cfg, store } = setup(t); cfg.initialBackfillStart = new Date(FIRST).toISOString();
  const request = pullRequest(store, cfg, { end: new Date(FIRST + DAY).toISOString(), sources: ['100'] }, FIRST + 7 * DAY);
  assert.equal(request.start, FIRST); assert.equal(request.end, FIRST + DAY); assert.deepEqual(request.sources, ['100']);
  assert.throws(() => pullRequest(store, cfg, { pastHour: true }, FIRST + DAY), { code: 'INVALID_RANGE' });
});
test('new sources backfill from remembered initial start, not last-hour or another source checkpoint', async t => {
  const { cfg, store } = setup(t); const api = new FixtureAPI([msg(1, '100', FIRST + 1000), msg(2, '101', FIRST + 2 * DAY)]);
  await collect(api, store, cfg, pullRequest(store, cfg, { start: new Date(FIRST).toISOString() }, FIRST + DAY));
  api.channelList.push({ id: '101', type: 0, name: 'newly-visible' });
  const next = await collect(api, store, cfg, pullRequest(store, cfg, {}, FIRST + 7 * DAY));
  assert.equal(next.status, 'complete'); assert.equal(store.counts().messages, 2); assert.equal(store.range(next.runId, '101').lower_bound, FIRST);
});
test('overlap refreshes old records but incremental exports include only newly collected interval', async t => {
  const { cfg, store } = setup(t);
  const old = msg(1, '100', FIRST + 1000), fresh = msg(2, '100', FIRST + 2000);
  const api = new FixtureAPI([old, fresh]);
  await collect(api, store, cfg, pullRequest(store, cfg, { start: new Date(FIRST).toISOString() }, FIRST + 1500));
  old.content = 'refreshed old observation';
  const next = await collect(api, store, cfg, pullRequest(store, cfg, {}, FIRST + 3000));
  const delta = [...store.records({ guild: GUILD, start: FIRST, end: FIRST + 3000, run: next.runId })];
  assert.equal(delta.length, 1); assert.equal(delta[0].message.id, fresh.id);
  assert.equal(store.counts().messages, 2);
  assert.equal([...store.records({ guild: GUILD, start: FIRST, end: FIRST + 1500 })][0].message.content, old.content);
});
