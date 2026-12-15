import test from 'node:test';
import assert from 'node:assert/strict';
import { Budget, validateConfig, PIXIE_APPLICATION_ID as APP, PIXIE_COLLECTION_MODE as MODE } from '../src/core.mjs';
import { DiscordReader, guardRoute, guardTransport } from '../src/discord.mjs';
import { discover } from '../src/sources.mjs';
import { config, FixtureAPI, GUILD, temp } from './fixtures.mjs';

function setup(t) {
  const cfg = validateConfig({ ...config(temp(t)), applicationId: APP, collectionMode: MODE });
  const api = new FixtureAPI([], [{ id: '100', type: 0 }]);
  api.application = async () => ({ id: APP, bot: { id: APP } });
  api.identity = async () => ({ id: APP, bot: true });
  api.roles = async () => [{ id: GUILD, permissions: String(66560n | (1n << 34n)) }];
  return { cfg, api };
}

test('Pixie discovers unjoined active and renamed tickets through channel search without joining', async t => {
  const { cfg, api } = setup(t), offsets = [];
  api.active = { threads: [] };
  api.threadSearch = async (parent, options) => {
    assert.equal(parent, '100'); assert.equal(options.archived, false); offsets.push(options.offset);
    return { threads: [{ id: options.offset ? '202' : '201', parent_id: '100', guild_id: GUILD,
      type: 12, name: options.offset ? 'ticket-9001-renamed' : 'ticket-9002' }], has_more: !options.offset, total_results: 2 };
  };
  const result = await discover(api, cfg);
  assert.deepEqual(offsets, [0, 25]);
  assert.ok(result.sources.some(s => s.id === '201' && s.selection === 'included'));
  assert.ok(result.sources.some(s => s.id === '202' && s.selection === 'included'));
  assert.deepEqual(result.issues, []);
  assert.ok(!api.calls.some(c => ['history', 'message'].includes(c.kind)));
});

test('thread-search wrong parent, wrong server and stalled pagination become explicit coverage issues', async t => {
  for (const variant of ['parent', 'guild', 'duplicate', 'empty']) {
    const { cfg, api } = setup(t);
    api.threadSearch = async () => ({ threads: variant === 'empty' ? [] : [{ id: '201', type: 12,
      parent_id: variant === 'parent' ? '999' : '100', guild_id: variant === 'guild' ? '999' : GUILD }],
      has_more: ['duplicate', 'empty'].includes(variant), total_results: 1 });
    const inv = await discover(api, cfg);
    const issue = inv.issues.find(i => i.area === 'active-thread-search');
    assert.equal(issue.code, variant === 'parent' ? 'WRONG_PARENT' : variant === 'guild' ? 'WRONG_SERVER' : 'CURSOR_STALLED');
    if (['parent', 'guild'].includes(variant)) assert.ok(!api.approved.includes('201'));
  }
});

test('channel-scoped search respects excluded ancestors and existing private thread permissions', async t => {
  const { cfg, api } = setup(t); let calls = 0;
  api.threadSearch = async () => { calls++; return { threads: [], has_more: false, total_results: 0 }; };
  api.roles = async () => [{ id: GUILD, permissions: '66560' }];
  await discover(api, cfg); assert.equal(calls, 0);
  api.roles = async () => [{ id: GUILD, permissions: String(66560n | (1n << 34n)) }];
  cfg.excludedSourceIds = ['100'];
  await discover(api, cfg); assert.equal(calls, 0);
});

test('thread-search transport is GET-only, approved-parent scoped and drops first-message bodies', async () => {
  const routes = [], sleeps = [];
  const budget = new Budget(); budget.wait = async ms => { sleeps.push(ms); };
  const api = new DiscordReader({ guildId: GUILD, budget, rest: { get: async (route, options) => {
    routes.push([route, options.query.toString()]);
    return routes.length === 1 ? { code: 110000, retry_after: 0 } :
      { threads: [], has_more: false, total_results: 0, first_messages: [{ content: 'SYNTHETIC PRIVATE BODY' }] };
  } } });
  api.approve(['100']);
  const result = await api.threadSearch('100');
  assert.equal(sleeps[0], 1000);
  assert.equal(routes[0][0], '/channels/100/threads/search');
  assert.ok(routes[0][1].includes('archived=false'));
  assert.deepEqual(result, { threads: [], has_more: false, total_results: 0 });
  await assert.rejects(api.threadSearch('999'), { code: 'ROUTE_DENIED' });
  await assert.rejects(api.threadSearch('100', { offset: 10000 }), { code: 'INVALID_QUERY' });
  assert.throws(() => guardTransport('https://discord.com/api/v10/channels/100/threads/search', 'POST'), { code: 'ROUTE_DENIED' });
  assert.throws(() => guardRoute('/channels/999/threads/search', GUILD, new Set(['100'])), { code: 'ROUTE_DENIED' });
});

test('thread search pauses on an unavailable index rather than looping or claiming coverage', async () => {
  const budget = new Budget(); budget.wait = async () => {};
  let calls = 0;
  const api = new DiscordReader({ guildId: GUILD, budget, rest: { get: async () => { calls++; return { code: 110000, retry_after: 0 }; } } });
  api.approve(['100']);
  await assert.rejects(api.threadSearch('100'), { code: 'THREAD_INDEX_NOT_READY' });
  assert.equal(calls, 4);
});
