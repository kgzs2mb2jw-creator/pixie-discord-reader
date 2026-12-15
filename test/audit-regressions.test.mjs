import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeSync, writeFileSync, symlinkSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { Store } from '../src/store.mjs';
import { collectSource, readMessage } from '../src/collect.mjs';
import { discover, permissions, verifyContent } from '../src/sources.mjs';
import { pullRequest } from '../src/pull.mjs';
import { csv, atomicFile } from '../src/output.mjs';
import { localCredential } from '../src/local-access.mjs';
import { DiscordReader } from '../src/discord.mjs';
import { normalize } from '../src/records.mjs';
import { within, validateConfig } from '../src/core.mjs';
import { main } from '../src/cli.mjs';
import { GUILD, START, FixtureAPI, config, msg, temp } from './fixtures.mjs';

function setup(t) { const dir = temp(t), cfg = config(dir), store = new Store(dir, { minFreeBytes: 1 }); t.after(() => store.close()); return { dir, cfg, store }; }

test('audit: requested Pixie reuse needs no custom credential approval', t => {
  let called = false;
  const result = localCredential(temp(t), { keychain: () => { called = true; return 'SYNTHETIC_ONLY'; } });
  assert.equal(result.token, 'SYNTHETIC_ONLY'); assert.equal(called, true);
});
test('audit: Verified-role posting opt-in preserves real read access without management powers', async t => {
  const { cfg } = setup(t); cfg.allowPostingPermissions = true;
  const api = new FixtureAPI([], [{ id: '100', type: 0, permission_overwrites: [{ id: '123', type: 0, allow: '2048', deny: '0' }] }]);
  api.roles = async () => [{ id: GUILD, permissions: '66560' }, { id: '123', permissions: '0' }]; api.ownMember = async () => ({ roles: ['123'] });
  const inv = await discover(api, cfg); assert.equal(inv.sources[0].selection, 'included'); assert.equal(inv.sources[0].access.postingWarning, true);
});
test('audit: new management/moderation privileges remain blocked even with posting opt-in', () => {
  const guild = { id: GUILD, owner_id: '999' };
  for (const bit of [22, 23, 24, 27, 30, 33, 40, 43, 44, 48, 51]) {
    assert.equal(permissions({}, guild, [{ id: GUILD, permissions: (66560n | (1n << BigInt(bit))).toString() }], { roles: [] }, '300', { allowPostingPermissions: true }).unsafe, true, `permission bit ${bit}`);
  }
});
test('audit: direct read rejects a different returned message ID', async t => {
  const { cfg, store } = setup(t), wanted = msg(1), other = msg(2), api = new FixtureAPI([wanted]);
  const inv = await discover(api, cfg); api.message = async () => other;
  await assert.rejects(readMessage(api, store, cfg, inv, '100', wanted.id), { code: 'BAD_RESPONSE' });
  assert.equal(store.counts().messages, 0);
});
test('audit: canary rejects a matching body returned from the wrong source', async t => {
  const { cfg } = setup(t), m = msg(1), api = new FixtureAPI([m]);
  cfg.contentCanary = { channelId: '100', messageId: m.id, expectedText: m.content };
  const inv = await discover(api, cfg); api.message = async () => ({ ...m, channel_id: '101' });
  await assert.rejects(verifyContent(api, cfg, inv), { code: 'CONTENT_UNVERIFIED' });
});
test('audit: missing source invalidates its previously cached read approval', t => {
  const { store } = setup(t);
  store.recordInventory({ guildId: GUILD, sources: [{ id: '100', selection: 'included', access: { readable: true, unsafe: false } }] });
  store.recordInventory({ guildId: GUILD, sources: [] });
  const source = JSON.parse(store.db.prepare('SELECT observation FROM sources WHERE id=?').get('100').observation);
  assert.equal(source.access.readable, false); assert.equal(source.selection, 'inaccessible');
});
test('audit: earlier initial start is refused rather than silently omitting requested backfill', t => {
  const { store, cfg } = setup(t); store.createRun({ guildId: GUILD, start: START, end: START + 1000, incremental: true }, { sources: [] });
  assert.throws(() => pullRequest(store, cfg, { start: new Date(START - 1000).toISOString() }, START + 5000), { code: 'BACKFILL_REQUIRES_COLLECT' });
});
test('audit: incremental end behind checkpoint rejects before history/invalid range creation', async t => {
  const { store } = setup(t), api = new FixtureAPI([msg(1)]);
  store.db.prepare('INSERT INTO checkpoints VALUES(?,?,?)').run(GUILD, '100', START + 120000);
  const spec = { guildId: GUILD, start: START, end: START + 1000, incremental: true, overlapMs: 60000 };
  const run = store.createRun(spec, { sources: [] });
  await assert.rejects(collectSource(api, store, run, { id: '100' }, spec), { code: 'CHECKPOINT_GAP' });
  assert.equal(store.ranges(run).length, 0); assert.equal(api.calls.filter(c => c.kind === 'history').length, 0);
});
test('audit: excluded categories are not traversed for archived thread metadata', async t => {
  const { cfg } = setup(t); cfg.excludedSourceIds = ['9'];
  const api = new FixtureAPI([], [{ id: '9', type: 4 }, { id: '100', type: 0, parent_id: '9' }]);
  await discover(api, cfg); assert.equal(api.calls.filter(c => c.kind === 'archive').length, 0);
});
test('audit: explicitly expected unsupported channel type is not silent coverage success', async t => {
  const { cfg } = setup(t); cfg.expectedSourceIds = ['200'];
  const inv = await discover(new FixtureAPI([], [{ id: '200', type: 2 }]), cfg);
  assert.ok(inv.issues.some(i => i.sourceId === '200' && i.code === 'EXPECTED_SOURCE_UNSUPPORTED'));
});
test('audit: CSV neutralisation covers LF, full-width triggers and leading whitespace', () => {
  for (const v of ['\n=1+1', '＝1+1', '＋1', '－1', '＠cmd', ' =1+1', '\uFEFF=1+1']) {
    assert.ok(csv(v).startsWith('"\''), `Not neutralised: ${JSON.stringify(v)}`);
    assert.equal(csv(v, { raw: true }), `"${v}"`);
  }
});
test('audit: immutable file output handles short writes and hashes exact persisted bytes', t => {
  const dest = join(temp(t), 'partial-writes.jsonl'), text = 'Unicode 🧚 plus multiline\n'; let calls = 0;
  const hash = atomicFile(dest, [text], { write: (fd, buffer, offset, length) => { calls++; return writeSync(fd, buffer, offset, Math.min(length, 3)); } });
  assert.ok(calls > 1); assert.equal(readFileSync(dest, 'utf8'), text);
  assert.equal(hash, createHash('sha256').update(readFileSync(dest)).digest('hex'));
});
test('audit: common CLI inventory checks configured application before any guild request', async t => {
  const { cfg } = setup(t); cfg.applicationId = '1561958581408899144';
  cfg.deployment = { enabled: true, persistentLocalDiskVerified: true, encryptionAtRestVerified: true, privacyApproved: true, accessApproved: true,
    privacyUrl: 'https://example.invalid/privacy', deletionContact: 'synthetic contact', retentionDays: 1 };
  const path = join(temp(t), 'config.json'); (await import('node:fs')).writeFileSync(path, JSON.stringify(cfg));
  const originalFetch = globalThis.fetch, oldToken = process.env.DISCORD_BOT_TOKEN, requests = [];
  process.env.DISCORD_BOT_TOKEN = 'SYNTHETIC_AUDIT_ONLY';
  globalThis.fetch = async url => {
    const route = new URL(url).pathname; requests.push(route);
    let data = route.endsWith('/oauth2/applications/@me') ? { id: '999' }
      : route.endsWith('/users/@me') ? { id: '300', bot: true }
      : route.endsWith('/roles') ? [{ id: GUILD, permissions: '66560' }]
      : route.endsWith('/members/300') ? { roles: [] }
      : route.endsWith('/channels') ? [{ id: '100', type: 0 }]
      : route.endsWith('/threads/active') ? { threads: [] }
      : route.includes('/threads/archived/') ? { threads: [], has_more: false }
      : { id: GUILD, owner_id: '999' };
    return new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } });
  };
  try { await assert.rejects(main(['inventory', '--config', path]), { code: 'WRONG_APPLICATION' }); assert.deepEqual(requests, ['/api/v10/oauth2/applications/@me']); }
  finally { globalThis.fetch = originalFetch; if (oldToken === undefined) delete process.env.DISCORD_BOT_TOKEN; else process.env.DISCORD_BOT_TOKEN = oldToken; }
});
test('audit: cached observations cannot bypass a newly strict posting policy', async t => {
  const { cfg, store, dir } = setup(t); cfg.allowPostingPermissions = false;
  cfg.deployment = { enabled: true, persistentLocalDiskVerified: true, encryptionAtRestVerified: true, privacyApproved: true, accessApproved: true,
    privacyUrl: 'https://example.invalid/privacy', deletionContact: 'synthetic contact', retentionDays: 1 };
  store.recordInventory({ guildId: GUILD, sources: [{ id: '100', type: 0, access: { readable: true, unsafe: false, bits: String(66560 + 2048) } }] });
  store.transaction(() => store.putRecords([normalize(msg(1), { id: '100' }, GUILD)]));
  const path = join(temp(t), 'config.json'); writeFileSync(path, JSON.stringify(cfg));
  await assert.rejects(main(['export', '--config', path, '--start', new Date(START).toISOString(), '--end', new Date(START + 1000).toISOString(), '--out', join(dir, 'forbidden.jsonl')]), { code: 'NO_SOURCES' });
  assert.equal(existsSync(join(dir, 'forbidden.jsonl')), false);
});
test('audit: existing database symlink is rejected before opening its target', t => {
  const dir = temp(t), target = join(temp(t), 'outside.sqlite'); writeFileSync(target, 'UNCHANGED', { mode: 0o600 });
  symlinkSync(target, join(dir, 'reader.sqlite'));
  assert.throws(() => new Store(dir), { code: 'UNSAFE_STORAGE' }); assert.equal(readFileSync(target, 'utf8'), 'UNCHANGED');
});
test('audit: output stalled writes never publish a misleading immutable artifact', t => {
  const path = join(temp(t), 'stalled.jsonl');
  assert.throws(() => atomicFile(path, ['data'], { write: () => 0 }), { code: 'OUTPUT_WRITE_STALLED' }); assert.equal(existsSync(path), false);
});
test('audit: normal path names beginning with two dots are not directory traversal', () => {
  assert.equal(within('/private/data/..notes', '/private/data'), true);
  assert.equal(within('/private/data/../outside', '/private/data'), false);
});
test('audit: obsolete approval flag is ignored and config must be an object', t => {
  const cfg = config(temp(t));
  assert.throws(() => validateConfig(null), { code: 'INVALID_CONFIG' });
  for (const value of [false, true, 'obsolete', null]) assert.equal(validateConfig({ ...cfg, codexCredentialUseApproved: value }).guildId, cfg.guildId);
});
test('audit: application identity is cached only within one API client', async () => {
  let calls = 0; const api = new DiscordReader({ guildId: GUILD, rest: { get: async () => { calls++; return { id: '300', flags: 1 << 19 }; } } });
  await api.application(); await api.application(); assert.equal(calls, 1);
});
test('audit: out-of-window messages from another source cannot certify an empty range', async t => {
  const { store } = setup(t), api = new FixtureAPI();
  api.history = async () => [msg(1, '101', START - 1)];
  const spec = { guildId: GUILD, start: START, end: START + 1000, incremental: false, overlapMs: 60000 };
  const run = store.createRun(spec, { sources: [] });
  await assert.rejects(collectSource(api, store, run, { id: '100' }, spec), { code: 'BAD_RESPONSE' });
  assert.equal(store.range(run, '100').status, 'partial'); assert.equal(store.range(run, '100').fetched, 0);
});
test('audit: canary verification remains compatible with scoped minimal caller config', async t => {
  const { cfg } = setup(t), m = { ...msg(1), guild_id: GUILD }, api = new FixtureAPI([msg(1)]);
  const inv = await discover(api, cfg); api.message = async () => m;
  const { guildId: _omit, ...minimal } = { ...cfg, contentCanary: { channelId: '100', messageId: m.id, expectedText: m.content } };
  assert.equal((await verifyContent(api, minimal, inv)).verified, true);
});
