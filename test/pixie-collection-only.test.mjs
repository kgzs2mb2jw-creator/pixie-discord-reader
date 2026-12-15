import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { main } from '../src/cli.mjs';
import { assertLive, Budget, loadConfig, PIXIE_APPLICATION_ID as APP, PIXIE_COLLECTION_MODE as MODE, validateConfig } from '../src/core.mjs';
import { discover, verifyContent } from '../src/sources.mjs';
import { DiscordReader, guardRoute, guardTransport } from '../src/discord.mjs';
import { localCredential } from '../src/local-access.mjs';
import { Store } from '../src/store.mjs';
import { collect } from '../src/collect.mjs';
import { config, FixtureAPI, GUILD, msg, START, temp } from './fixtures.mjs';

function setup(t, messages = [msg(1)], channels) {
  const cfg = validateConfig({ ...config(temp(t)), applicationId: APP, collectionMode: MODE, inventoryReviewed: false,
    expectedSourceIds: ['999'], ticketRules: { reviewed: false, categoryIds: ['9'], threadParentIds: ['100'], transcriptIds: ['200'] },
    deployment: { enabled: true, persistentLocalDiskVerified: true, encryptionAtRestVerified: true, accessApproved: false, privacyApproved: false } });
  const api = new FixtureAPI(messages, channels);
  api.application = async () => { api.call('application'); return { id: APP, bot: { id: APP }, flags: 1 << 19 }; };
  api.identity = async () => { api.call('identity'); return { id: APP, bot: true }; };
  return { cfg, api };
}

test('Pixie explicit collection mode waives policy/review fields without turning booleans true', t => {
  const { cfg } = setup(t), before = structuredClone(cfg);
  assert.doesNotThrow(() => assertLive(cfg, { content: true }));
  assert.deepEqual(cfg, before);
  assert.equal(cfg.deployment.privacyApproved, false);
  assert.equal(cfg.deployment.accessApproved, false);
  assert.equal(cfg.ticketRules.reviewed, false);
  assert.equal(cfg.inventoryReviewed, false);
  for (const key of ['enabled', 'persistentLocalDiskVerified', 'encryptionAtRestVerified']) {
    assert.throws(() => assertLive({ ...cfg, deployment: { ...cfg.deployment, [key]: false } }), { code: 'LIVE_NOT_APPROVED' });
  }
  const { collectionMode: _, ...legacy } = cfg;
  assert.throws(() => assertLive(legacy, { content: true }), { code: 'LIVE_NOT_APPROVED' });
});

test('mode cannot be selected for another app, guild, test server or unknown mode', t => {
  const { cfg } = setup(t);
  for (const override of [{ applicationId: '99' }, { guildId: '99' }, { guildId: '1480800659451154554' }]) {
    assert.throws(() => validateConfig({ ...cfg, ...override }), { code: 'WRONG_TARGET' });
    assert.throws(() => assertLive({ ...cfg, ...override }), { code: 'WRONG_TARGET' });
  }
  assert.throws(() => validateConfig({ ...cfg, collectionMode: 'collection-only' }), { code: 'INVALID_CONFIG' });
});

test('fresh inventory includes readable tickets, threads and forum posts without review/open-only/canary setup', async t => {
  const { cfg, api } = setup(t, [], [{ id: '9', type: 4 }, { id: '100', type: 0, parent_id: '9' }, { id: '300', type: 15 },
    { id: '400', type: 0, permission_overwrites: [{ id: GUILD, type: 0, deny: '65536', allow: '0' }] }, { id: '500', type: 2 }]);
  api.active = { threads: [{ id: '200', type: 12, parent_id: '100' }, { id: '301', type: 11, parent_id: '300' }] };
  api.archive = async (_, kind) => ({ threads: kind === 'joined-private' ? [{ id: '201', type: 12, parent_id: '100', thread_metadata: { archived: true } }] : [], has_more: false });
  const inv = await discover(api, cfg);
  assert.deepEqual(inv.sources.filter(s => s.selection === 'included').map(s => s.id).sort(), ['100', '200', '201', '301']);
  assert.ok(inv.sources.every(s => s.ticketState === null));
  assert.equal(inv.sources.find(s => s.id === '400').selection, 'inaccessible');
  assert.ok(inv.unavailableSources.some(s => s.id === '500' && s.status === 'unsupported'));
  assert.deepEqual(inv.issues, []);
  assert.ok(!api.approved.includes('400'));
  cfg.excludedSourceIds = ['9'];
  const excluded = await discover(api, cfg);
  assert.equal(excluded.sources.find(s => s.id === '200').selection, 'excluded');
  assert.ok(!api.calls.slice(api.calls.findLastIndex(c => c.kind === 'application')).some(c => c.kind === 'archive' && c.channel === '100'));
});

test('wrong app/bot/server and cross-server metadata fail before content requests', async t => {
  for (const variant of ['app', 'bot', 'server', 'channel']) {
    const { cfg, api } = setup(t);
    if (variant === 'app') api.application = async () => ({ id: '999' });
    if (variant === 'bot') api.identity = async () => ({ id: '999', bot: true });
    if (variant === 'server') api.guild = async () => ({ id: '999' });
    if (variant === 'channel') api.channelList[0].guild_id = '999';
    await assert.rejects(discover(api, cfg), { code: variant === 'app' ? 'WRONG_APPLICATION' : variant === 'bot' ? 'WRONG_BOT' : 'WRONG_SERVER' });
    assert.ok(!api.calls.some(c => ['message', 'history', 'archive'].includes(c.kind)));
  }
});

test('Pixie accepts existing elevated powers with warnings; legacy management/Admin/owner denial remains', async t => {
  const { cfg, api } = setup(t);
  api.roles = async () => [{ id: GUILD, permissions: String(66560n | 2048n | (1n << 38n)) }];
  assert.equal((await discover(api, cfg)).sources[0].selection, 'included');
  for (const bit of [1, 2, 3, 4, 5, 13, 22, 23, 24, 27, 28, 29, 30, 33, 34, 40, 43, 44, 48, 51]) {
    api.roles = async () => [{ id: GUILD, permissions: String(66560n | (1n << BigInt(bit))) }];
    const inv = await discover(api, cfg);
    assert.equal(inv.sources[0].selection, 'included', `bit ${bit}`);
    assert.ok(api.approved.includes('100'));
    assert.ok(inv.warnings.some(w => w.code === 'ELEVATED_PERMISSIONS_ACCEPTED'));
    assert.equal((await verifyContent(api, cfg, inv)).verified, true);
    const { collectionMode: _, ...legacy } = cfg;
    assert.equal((await discover(api, legacy)).sources[0].selection, 'unsafe-permissions');
  }
  api.guild = async () => ({ id: GUILD, owner_id: APP });
  assert.equal((await discover(api, cfg)).sources[0].selection, 'included');
  const { collectionMode: _, ...legacy } = cfg;
  assert.equal((await discover(api, legacy)).sources[0].selection, 'unsafe-permissions');
  api.guild = async () => ({ id: GUILD, owner_id: '999' });
  api.roles = async () => [{ id: GUILD, permissions: String(1n << 34n) }];
  assert.equal((await discover(api, cfg)).sources[0].selection, 'inaccessible');
});

test('Pixie enumerates unjoined private archives using timestamp pagination only with effective elevated access', async t => {
  for (const elevated of ['manage', 'admin', 'owner', 'none']) {
    const { cfg, api } = setup(t);
    api.roles = async () => [{ id: GUILD, permissions: String(66560n | (elevated === 'manage' ? 1n << 34n : elevated === 'admin' ? 8n : 0n)) }];
    if (elevated === 'owner') api.guild = async () => ({ id: GUILD, owner_id: APP });
    api.archive = async (_, kind, before) => kind === 'private' ? {
      threads: [{ id: before ? '201' : '202', type: 12, parent_id: '100', name: 'ticket-unjoined',
        thread_metadata: { archived: true, archive_timestamp: before ? '2026-01-01T00:00:00Z' : '2026-02-01T00:00:00Z' } }], has_more: !before,
    } : { threads: [], has_more: false };
    const inv = await discover(api, cfg);
    if (elevated === 'none') {
      assert.ok(!api.calls.some(c => c.archiveKind === 'private'));
      assert.ok(api.calls.some(c => c.archiveKind === 'joined-private'));
    } else {
      assert.ok(inv.sources.some(s => s.id === '201' && s.selection === 'included'));
      assert.ok(api.calls.some(c => c.archiveKind === 'private' && c.before === '2026-02-01T00:00:00Z'));
      assert.ok(!api.calls.some(c => c.archiveKind === 'joined-private'));
    }
  }
  const routes = [];
  const api = new DiscordReader({ guildId: GUILD, rest: { get: async (route, options) => { routes.push([route, options.query.get('before')]); return { threads: [], has_more: false }; } } });
  api.approve(['100']);
  await api.archived('100', 'private', '2026-02-01T00:00:00Z');
  assert.deepEqual(routes, [['/channels/100/threads/archived/private', '2026-02-01T00:00:00Z']]);
  await assert.rejects(api.archived('999', 'private'), { code: 'ROUTE_DENIED' });
});

test('automatic check verifies ordinary unmentioned user text without storing a canary/body', async t => {
  const m = msg(1); delete m.author.bot; // Discord may omit false bot flags.
  const { cfg, api } = setup(t, [m]);
  const inv = await discover(api, cfg), before = structuredClone(cfg);
  const result = await verifyContent(api, cfg, inv);
  assert.equal(result.verified, true); assert.equal(result.method, 'bounded-ordinary-message-readback');
  assert.equal(result.sourceId, '100'); assert.deepEqual(cfg, before);
  assert.ok(!JSON.stringify(result).includes(m.content));
  assert.deepEqual(api.calls.filter(c => c.kind === 'history').map(c => c.limit), [20]);
  assert.equal(api.calls.filter(c => c.kind === 'message').length, 1);
});

test('empty, bot, webhook, mention and system samples cannot assert content access', async t => {
  for (const change of [m => ({ ...m, content: '' }), m => ({ ...m, author: { ...m.author, bot: true } }), m => ({ ...m, webhook_id: '22' }),
    m => ({ ...m, mentions: [{ id: APP }] }), m => ({ ...m, type: 6 })]) {
    const { cfg, api } = setup(t, [change(msg(1))]);
    await assert.rejects(verifyContent(api, cfg, await discover(api, cfg)), { code: 'CONTENT_UNVERIFIED' });
    assert.ok(!api.calls.some(c => c.kind === 'message'));
  }
  const { cfg, api } = setup(t);
  api.application = async () => ({ id: APP, flags: 0 });
  const inv = await discover(api, cfg);
  await assert.rejects(verifyContent(api, cfg, inv), { code: 'CONTENT_UNVERIFIED' });
  assert.ok(!api.calls.some(c => c.kind === 'history'));
});

test('automatic check is bounded and rejects wrong-source and changed readback content', async t => {
  const { cfg, api } = setup(t, [], Array.from({ length: 8 }, (_, n) => ({ id: String(100 + n), type: 0 })));
  const inv = await discover(api, cfg);
  await assert.rejects(verifyContent(api, cfg, inv), { code: 'CONTENT_UNVERIFIED' });
  assert.equal(api.calls.filter(c => c.kind === 'history').length, 5);
  api.history = async () => [msg(1, '999')];
  await assert.rejects(verifyContent(api, cfg, inv), { code: 'CONTENT_UNVERIFIED' });
  api.history = async () => [msg(1)]; api.message = async () => ({ ...msg(1), content: 'changed' });
  await assert.rejects(verifyContent(api, cfg, inv), { code: 'CONTENT_UNVERIFIED' });
});

test('synthetic incremental collection uses new inventory and leaves unreadable source checkpoint untouched', async t => {
  const { cfg, api } = setup(t);
  const store = new Store(cfg.dataDir, { minFreeBytes: 1 }); t.after(() => store.close());
  let inv = await discover(api, cfg); await verifyContent(api, cfg, inv);
  let report = await collect(api, store, cfg, { start: START, end: START + 500, incremental: true }, { inventory: inv });
  assert.equal(report.status, 'complete'); assert.equal(store.counts().messages, 1);
  assert.equal(store.checkpoint(GUILD, '100'), START + 500);
  api.channelList[0].permission_overwrites = [{ id: GUILD, type: 0, deny: '65536', allow: '0' }];
  report = await collect(api, store, cfg, { start: START, end: START + 1000, incremental: true });
  assert.equal(report.status, 'partial'); assert.equal(report.sources[0].status, 'inaccessible');
  assert.equal(store.checkpoint(GUILD, '100'), START + 500);
});

test('Pixie mode retains repository/Vault/Trueo/private-file/disk/credential protections', async t => {
  const { cfg } = setup(t);
  for (const dir of [join(process.cwd(), 'data'), join(process.env.HOME, 'Vault/pixie'), join(process.env.HOME, 'Library/Application Support/Trueo Reader/data')]) {
    assert.throws(() => validateConfig({ ...cfg, dataDir: dir }), { code: 'UNSAFE_STORAGE' });
  }
  const link = join(temp(t), 'data'); symlinkSync(cfg.dataDir, link);
  assert.throws(() => validateConfig({ ...cfg, dataDir: link }), { code: 'UNSAFE_STORAGE' });
  const file = join(temp(t), 'config.json'); writeFileSync(file, JSON.stringify(cfg), { mode: 0o644 });
  assert.throws(() => loadConfig(file), { code: 'UNSAFE_STORAGE' });
  chmodSync(file, 0o600); assert.equal(loadConfig(file).collectionMode, MODE);
  chmodSync(cfg.dataDir, 0o755); assert.throws(() => new Store(cfg.dataDir), { code: 'UNSAFE_STORAGE' }); chmodSync(cfg.dataDir, 0o700);
  let keychainCalls = 0;
  assert.equal(localCredential(temp(t), { keychain: () => { keychainCalls++; return 'SYNTHETIC_ONLY'; } }).token, 'SYNTHETIC_ONLY');
  assert.equal(keychainCalls, 1);
  await assert.rejects(main(['inventory', '--config', file]), { code: 'TOKEN_REQUIRED' });
});

test('transport remains fixed-origin GET-only and rejects inaccessible channels and rate-limit violations', async t => {
  for (const method of ['POST', 'PATCH', 'PUT', 'DELETE', 'HEAD']) assert.throws(() => guardTransport('https://discord.com/api/v10/channels/100/messages', method), { code: 'ROUTE_DENIED' });
  for (const url of ['https://evil.invalid/api/v10/users/@me', 'http://discord.com/api/v10/users/@me', 'https://discord.com/other', 'https://user@discord.com/api/v10/users/@me']) assert.throws(() => guardTransport(url, 'GET'), { code: 'ROUTE_DENIED' });
  assert.throws(() => guardRoute('/channels/999/messages', GUILD, new Set(['100'])), { code: 'ROUTE_DENIED' });
  const { cfg } = setup(t);
  assert.throws(() => validateConfig({ ...cfg, limits: { ...cfg.limits, minRequestIntervalMs: 999 } }), { code: 'INVALID_CONFIG' });
  assert.throws(() => validateConfig({ ...cfg, limits: { ...cfg.limits, maxRequests: 0 } }), { code: 'INVALID_CONFIG' });
  const budget = new Budget({ maxRequests: 1, maxSeconds: 1 }); let calls = 0;
  const api = new DiscordReader({ guildId: GUILD, budget, rest: { get: async () => { calls++; throw { status: 429, retryAfter: 60000 }; } } });
  await assert.rejects(api.channels(), { code: 'RATE_LIMIT_PAUSE' }); assert.equal(calls, 1);
  await assert.rejects(api.channels(), { code: 'BUDGET_EXHAUSTED' }); assert.equal(calls, 1);
});

test('CLI Pixie collection succeeds without manual gates; legacy source filters still allow a separate canary', async t => {
  const { cfg } = setup(t); cfg.limits.maxSeconds = 60;
  cfg.ticketRules.snapshotFile = '/intentionally-not-readable/legacy-snapshot';
  const file = join(temp(t), 'config.json'); writeFileSync(file, JSON.stringify(cfg), { mode: 0o600 });
  const originalFetch = globalThis.fetch, originalToken = process.env.DISCORD_BOT_TOKEN, originalWrite = process.stdout.write;
  const requests = [], output = []; let now = 10000;
  // Avoid real-time pacing during the offline transport test, while retaining
  // the production pacing code path and a valid 1000ms config.
  const originalWait = Budget.prototype.wait;
  Budget.prototype.wait = async function(ms) { this.deadline += ms; now += ms; };
  const originalDateNow = Date.now;
  Date.now = () => START + 100000 + now;
  process.env.DISCORD_BOT_TOKEN = 'SYNTHETIC_OFFLINE_ONLY';
  process.stdout.write = function(chunk) { output.push(String(chunk)); return true; };
  globalThis.fetch = async (url, init) => {
    guardTransport(url, init.method); assert.equal(init.redirect, 'error');
    const u = new URL(url), route = u.pathname; requests.push(route);
    const data = route.endsWith('/oauth2/applications/@me') ? { id: APP, bot: { id: APP }, flags: 1 << 19 }
      : route.endsWith('/users/@me') ? { id: APP, bot: true }
      : route.endsWith('/roles') ? [{ id: GUILD, permissions: String(66560 + 2048) }]
      : route.includes('/members/') ? { roles: [] }
      : route.endsWith('/channels') ? [{ id: '100', type: 0 }, { id: '200', type: 0 }]
      : route.endsWith('/threads/active') ? { threads: [] }
      : route.includes('/threads/archived/') ? { threads: [], has_more: false }
      : route.endsWith('/messages') ? (u.searchParams.get('before') && BigInt(u.searchParams.get('before')) <= BigInt(msg(1).id) ? [] : [msg(1)])
      : route.includes('/messages/') ? msg(1, route.includes('/channels/200/') ? '200' : '100') : { id: GUILD, owner_id: '999' };
    return new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } });
  };
  try {
    const code = await main(['collect', '--config', file, '--source', '100', '--start', new Date(START).toISOString(), '--end', new Date(START + 1000).toISOString()]);
    assert.equal(code, 0);
    const result = JSON.parse(output.join(''));
    assert.equal(result.contentAccess.verified, true); assert.equal(result.sources[0].messages, 1);
    assert.equal(requests[0], '/api/v10/oauth2/applications/@me');
    assert.ok(!JSON.stringify(result).includes(msg(1).content));
    assert.deepEqual(JSON.parse(readFileSync(file)), cfg); // No approvals/config written.
    assert.ok(existsSync(result.report));
    assert.ok(!requests.some(r => r === '/api/v10/channels/200/messages'));
    const legacy = { ...cfg, inventoryReviewed: true, expectedSourceIds: [], ticketRules: { reviewed: true },
      contentCanary: { channelId: '200', messageId: msg(1, '200').id, expectedText: msg(1, '200').content },
      deployment: { ...cfg.deployment, accessApproved: true, privacyApproved: true, privacyUrl: 'https://example.invalid/privacy', deletionContact: 'SYNTHETIC_TEST_CONTACT', retentionDays: 30 } };
    delete legacy.collectionMode;
    writeFileSync(file, JSON.stringify(legacy)); output.length = 0;
    assert.equal(await main(['verify-content', '--config', file, '--source', '100']), 0);
    assert.equal(JSON.parse(output.join('')).messageContentVerified, true);
    assert.ok(requests.includes(`/api/v10/channels/200/messages/${msg(1, '200').id}`));
  } finally {
    globalThis.fetch = originalFetch; process.stdout.write = originalWrite; Date.now = originalDateNow; Budget.prototype.wait = originalWait;
    if (originalToken === undefined) delete process.env.DISCORD_BOT_TOKEN; else process.env.DISCORD_BOT_TOKEN = originalToken;
  }
});
