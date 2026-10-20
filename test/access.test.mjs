import test from 'node:test';
import assert from 'node:assert/strict';
import { permissions, classify, discover, verifyContent } from '../src/sources.mjs';
import { guardRoute, DiscordReader } from '../src/discord.mjs';
import { ReaderError, Budget, parseMessageLink, validateConfig, windowRange } from '../src/core.mjs';
import { GUILD, START, FixtureAPI, config, msg, temp } from './fixtures.mjs';
test('permission hierarchy includes role union and member override; admin/write inheritance unsafe', () => {
  const guild = { id: GUILD, owner_id: '999' }, roles = [{ id: GUILD, permissions: '66560' }, { id: '2', permissions: '2048' }], member = { roles: ['2'] };
  assert.equal(permissions({}, guild, roles, member, '3').unsafe, true);
  const overwrites = [{ id: '2', type: 0, deny: '2048', allow: '0' }];
  assert.equal(permissions({ permission_overwrites: overwrites }, guild, roles, member, '3').unsafe, false);
  overwrites.push({ id: '3', type: 1, deny: '65536', allow: '0' }); assert.equal(permissions({ permission_overwrites: overwrites }, guild, roles, member, '3').readable, false);
  assert.equal(permissions({}, guild, [{ id: GUILD, permissions: '8' }], member, '3').unsafe, true);
});
test('ticket categories, awaiting/overflow, explicit open/closed snapshot, stale unknown', t => {
  const cfg = config(temp(t)); cfg.ticketRules = { ...cfg.ticketRules, categoryIds: ['9', '8', '7'], threadParentIds: ['100'], categoriesContainOnlyOpenTickets: true };
  for (const parent of ['9', '8', '7']) assert.equal(classify({ id: '1', type: 0, parent_id: parent }, cfg).ticketState, 'open');
  const thread = { id: '5', type: 12, parent_id: '100', thread_metadata: { archived: true } };
  assert.equal(classify(thread, cfg).selection, 'unknown-ticket');
  assert.equal(classify(thread, cfg, { capturedAt: new Date().toISOString(), openSourceIds: ['5'] }).selection, 'included');
  assert.equal(classify(thread, cfg, { capturedAt: new Date().toISOString(), openSourceIds: [], closedSourceIds: ['5'] }).selection, 'excluded');
  assert.equal(classify(thread, cfg, { capturedAt: '2020-01-01T00:00:00Z', openSourceIds: ['5'] }).selection, 'unknown-ticket');
});
test('explicit posting opt-in allows ordinary writes with warning, never management/admin/owner', () => {
  const guild = { id: GUILD, owner_id: '999' }, member = { roles: [] };
  const posting = 64n | 2048n | (1n << 35n) | (1n << 36n) | (1n << 38n);
  const check = (extra, opt = true, self = '3') => permissions({}, guild, [{ id: GUILD, permissions: (66560n | extra).toString() }], member, self, { allowPostingPermissions: opt });
  assert.equal(check(posting, false).unsafe, true);
  assert.equal(check(posting).unsafe, false); assert.equal(check(posting).postingWarning, true);
  for (const bit of [1, 2, 3, 4, 5, 13, 28, 29, 34]) assert.equal(check(posting | (1n << BigInt(bit))).unsafe, true);
  assert.equal(check(0n, true, '999').unsafe, true);
});
test('discovery posting opt-in is per-config and records warnings without changing GET routes', async t => {
  const cfg = config(temp(t)), api = new FixtureAPI();
  api.roles = async () => [{ id: GUILD, permissions: String(66560 + 2048) }];
  assert.equal((await discover(api, cfg)).sources[0].selection, 'unsafe-permissions');
  cfg.allowPostingPermissions = true;
  const inv = await discover(api, cfg);
  assert.equal(inv.sources[0].selection, 'included');
  assert.equal(inv.warnings[0].code, 'POSTING_PERMISSIONS_ACCEPTED');
  assert.ok(api.approved.includes('100'));
  assert.throws(() => validateConfig({ ...cfg, allowPostingPermissions: 'true' }), { code: 'INVALID_CONFIG' });
});
test('thread discovery traverses archives with correct distinct cursor types and deduplicates active', async t => {
  const cfg = config(temp(t)), api = new FixtureAPI();
  const a = { id: '201', type: 11, parent_id: '100', thread_metadata: { archive_timestamp: '2026-10-19T02:00:00Z' } };
  const b = { id: '200', type: 12, parent_id: '100', thread_metadata: { archive_timestamp: '2026-10-19T01:00:00Z' } };
  api.active = { threads: [a] };
  api.archive = async (_, kind, cursor) => !cursor ? { threads: [kind === 'public' ? a : b], has_more: true } : { threads: [], has_more: false };
  const inv = await discover(api, cfg); assert.equal(inv.sources.length, 3); assert.equal(inv.issues.length, 0);
  assert.ok(api.calls.some(c => c.archiveKind === 'public' && c.before === '2026-10-19T02:00:00Z'));
  assert.ok(api.calls.some(c => c.archiveKind === 'joined-private' && c.before === '200'));
});
test('canary rejects bot/mentioned text, accepts known ordinary full text', async t => {
  const cfg = config(temp(t)), m = msg(1); cfg.contentCanary = { channelId: '100', messageId: m.id, expectedText: m.content };
  const api = new FixtureAPI([m]), inv = await discover(api, cfg);
  assert.equal((await verifyContent(api, cfg, inv)).verified, true);
  m.author.bot = true; await assert.rejects(verifyContent(api, cfg, inv), { code: 'CONTENT_UNVERIFIED' });
});
test('routes and links reject other servers, writes, arbitrary URLs, unapproved channels', () => {
  const channels = new Set(['100']);
  guardRoute('/channels/100/messages', GUILD, channels);
  for (const route of ['/channels/101/messages', '/channels/100/typing', '/guilds/99/channels', 'https://evil.example/', '/channels/100/messages/../typing']) assert.throws(() => guardRoute(route, GUILD, channels), { code: 'ROUTE_DENIED' });
  assert.throws(() => guardRoute(`/guilds/${GUILD}/messages/search`, GUILD, channels, {}), { code: 'ROUTE_DENIED' });
  assert.throws(() => parseMessageLink('https://discord.com/channels/99/100/1', GUILD));
  assert.deepEqual(parseMessageLink(`https://discord.com/channels/${GUILD}/100/1`, GUILD), { channelId: '100', messageId: '1' });
});
test('401 stops future requests; raw errors/token values are never surfaced', async () => {
  let calls = 0; const token = 'TEST_NOT_A_TOKEN_secret';
  const api = new DiscordReader({ token, guildId: GUILD, rest: { get: async () => { calls++; throw { status: 401, message: token, request: { authorization: token } }; } } });
  await assert.rejects(api.identity(), e => e.code === 'INVALID_TOKEN' && !e.message.includes(token));
  await assert.rejects(api.identity(), { code: 'INVALID_TOKEN' }); assert.equal(calls, 1);
});
test('403 is not retried and maps to inaccessible, not empty array', async () => {
  let calls = 0; const api = new DiscordReader({ guildId: GUILD, rest: { get: async () => { calls++; throw { status: 403 }; } } });
  await assert.rejects(api.channels(), { code: 'SOURCE_INACCESSIBLE' }); assert.equal(calls, 1);
});
test('long rate cooldown pauses without early retry; short cooldown honored fully', async () => {
  let calls = 0, waited;
  const rest = { get: async () => { calls++; if (calls === 1) throw { name: 'RateLimitError', timeToReset: 65000 }; return []; } };
  const api = new DiscordReader({ guildId: GUILD, budget: new Budget({ maxSeconds: 1 }), rest });
  await assert.rejects(api.channels(), { code: 'RATE_LIMIT_PAUSE' }); assert.equal(calls, 1);
  calls = 0; const budget = new Budget(); budget.wait = async ms => { waited = ms; };
  await new DiscordReader({ guildId: GUILD, budget, rest }).channels(); assert.equal(calls, 2); assert.equal(waited, 65050);
});
test('past-hour freezes one interval; unsafe config storage rejected', t => {
  assert.deepEqual(windowRange({ pastHour: true }, START + 3600000), { start: START, end: START + 3600000 });
  assert.throws(() => windowRange({ start: '2026-01-01', end: '2026-01-02' }), { code: 'INVALID_TIME' });
  assert.throws(() => validateConfig({ ...config(temp(t)), dataDir: process.cwd() + '/data' }), { code: 'UNSAFE_STORAGE' });
});
test('excluding a category excludes all descendant threads and ticket child threads inherit state', async t => {
  const cfg = config(temp(t)), api = new FixtureAPI([], [{ id: '9', type: 4 }, { id: '100', type: 0, parent_id: '9' }]);
  api.active = { threads: [{ id: '200', type: 12, parent_id: '100' }] };
  cfg.excludedSourceIds = ['9']; const excluded = await discover(api, cfg);
  assert.ok(excluded.sources.every(s => s.selection === 'excluded'));
  cfg.excludedSourceIds = []; cfg.ticketRules.categoryIds = ['9']; cfg.ticketRules.categoriesContainOnlyOpenTickets = true;
  const open = await discover(api, cfg); assert.ok(open.sources.every(s => s.ticketState === 'open'));
});
test('real pinned REST adapter sends only fixed-origin GET with Bot auth and redirects disabled', async () => {
  const original = globalThis.fetch; const requests = [];
  globalThis.fetch = async (url, init) => {
    requests.push({ url: String(url), method: init.method, redirect: init.redirect, authorization: new Headers(init.headers).get('authorization') });
    return new Response(JSON.stringify({ id: '300', bot: true }), { headers: { 'content-type': 'application/json' } });
  };
  try {
    const api = new DiscordReader({ token: 'OFFLINE_FIXTURE_NOT_A_TOKEN', guildId: GUILD });
    await api.identity(); assert.equal(requests.length, 1);
    assert.deepEqual(requests[0], { url: 'https://discord.com/api/v10/users/@me', method: 'GET', redirect: 'error', authorization: 'Bot OFFLINE_FIXTURE_NOT_A_TOKEN' });
  } finally { globalThis.fetch = original; }
});
test('cancelled budget stops before a request or wait', async () => {
  const controller = new AbortController(); controller.abort(); const budget = new Budget({}, { signal: controller.signal });
  assert.throws(() => budget.request(), { code: 'CANCELLED' }); await assert.rejects(budget.wait(1), { code: 'CANCELLED' }); assert.equal(budget.requests, 0);
});

test('configured application identity rejects a different bot token before reading the canary', async t => {
  const cfg = config(temp(t)); cfg.applicationId = '1561958581408899144';
  const api = new FixtureAPI([msg(1)]); const inv = await discover(api, cfg);
  api.application = async () => ({ id: '999', flags: 1 << 19 });
  await assert.rejects(verifyContent(api, cfg, inv), { code: 'WRONG_APPLICATION' });
  assert.equal(api.calls.filter(c => c.kind === 'message').length, 0);
});
