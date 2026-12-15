import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { localProfile, localRequest, validateLocalProfile, localCredential, checkLocalAccess, saveLocalResult, PIXIE_APPLICATION } from '../src/local-access.mjs';
import { temp, config } from './fixtures.mjs';

function prepared(t, name = 'test') {
  const home = temp(t), profile = localProfile(name, home);
  mkdirSync(profile.dataDir, { recursive: true, mode: 0o700 });
  const cfg = { ...config(profile.dataDir), guildId: profile.guildId, applicationId: profile.applicationId, inventoryReviewed: false,
    allowPostingPermissions: true, deployment: { enabled: false } };
  writeFileSync(profile.configPath, JSON.stringify(cfg), { mode: 0o600 });
  return { home, profile, cfg };
}
test('local request fixes target and rejects config/token/profile overrides', () => {
  assert.deepEqual(localRequest(['--profile', 'test', 'pull', '--start', '2026-10-01T00:00:00Z']),
    { profile: 'test', command: 'pull', args: ['--start', '2026-10-01T00:00:00Z'] });
  assert.equal(localRequest(['check']).profile, 'pixie');
  for (const args of [['--profile', 'trueo', 'check'], ['check', '--token=FAKE'], ['pull', '--config', '/other'], ['pull', '--config=/other'], ['pull', '--profile=test'], ['purge']]) {
    assert.throws(() => localRequest(args), { code: 'USAGE' });
  }
});
test('local configuration enforces IDs, separate exact data paths and private modes', t => {
  const { profile, cfg } = prepared(t);
  assert.equal(validateLocalProfile(profile).guildId, profile.guildId);
  cfg.guildId = localProfile('pixie').guildId; writeFileSync(profile.configPath, JSON.stringify(cfg));
  assert.throws(() => validateLocalProfile(profile), { code: 'WRONG_TARGET' });
  cfg.guildId = profile.guildId; cfg.dataDir = temp(t); writeFileSync(profile.configPath, JSON.stringify(cfg));
  assert.throws(() => validateLocalProfile(profile), { code: 'WRONG_STORAGE' });
  chmodSync(profile.configPath, 0o644);
  assert.throws(() => validateLocalProfile(profile), { code: 'UNSAFE_LOCAL_STATE' });
});
test('reuses only protected Pixie credential without keychain call, duplication or changes', t => {
  const { home, profile } = prepared(t), path = join(profile.base, 'bot-token');
  writeFileSync(path, 'SYNTHETIC_PIXIE_SECRET', { mode: 0o600 });
  const before = statSync(path); let keychainCalls = 0;
  const credential = localCredential(home, { keychain: () => { keychainCalls++; throw new Error('Not expected'); } });
  assert.equal(credential.token, 'SYNTHETIC_PIXIE_SECRET'); assert.equal(credential.source, 'protected-pixie-file'); assert.equal(keychainCalls, 0);
  assert.equal(readFileSync(path, 'utf8'), 'SYNTHETIC_PIXIE_SECRET');
  assert.equal(statSync(path).mtimeMs, before.mtimeMs);
  assert.equal(existsSync(join(profile.base, 'data', 'bot-token')), false);
});
test('obsolete per-agent authorization options cannot reinstate the removed gate', t => {
  const { home, profile } = prepared(t);
  writeFileSync(join(profile.base, 'bot-token'), 'SYNTHETIC_PIXIE_SECRET', { mode: 0o600 });
  for (const authorized of [undefined, false, true]) {
    const c = localCredential(home, { authorized, keychain: () => assert.fail('Existing protected file must be reused') });
    assert.equal(c.source, 'protected-pixie-file'); assert.equal(c.token, 'SYNTHETIC_PIXIE_SECRET');
  }
});
test('credential symlinks and permissive files fail closed, never use another source', t => {
  const { home, profile } = prepared(t), path = join(profile.base, 'bot-token');
  const other = join(home, 'synthetic-secret'); writeFileSync(other, 'SYNTHETIC', { mode: 0o600 });
  let calls = 0; const options = { keychain: () => { calls++; return 'NOT_SELECTED'; } };
  symlinkSync(other, path); assert.throws(() => localCredential(home, options), { code: 'UNSAFE_LOCAL_STATE' });
  unlinkSync(path); writeFileSync(path, 'SYNTHETIC', { mode: 0o644 });
  assert.throws(() => localCredential(home, options), { code: 'UNSAFE_LOCAL_STATE' }); assert.equal(calls, 0);
});
test('explicit dedicated-keychain fallback only when existing credential is absent', t => {
  const { home } = prepared(t); let calls = 0;
  const c = localCredential(home, { keychain: () => { calls++; return 'SYNTHETIC_KEYCHAIN'; } });
  assert.equal(c.source, 'pixie-macos-keychain'); assert.equal(c.token, 'SYNTHETIC_KEYCHAIN'); assert.equal(calls, 1);
  assert.throws(() => localCredential(home, { keychain: () => 'INVALID WHITESPACE' }), { code: 'TOKEN_REQUIRED' });
});
test('check rejects wrong application before bot/server/channel requests', async t => {
  const { profile, cfg } = prepared(t); const calls = [];
  const api = { application: async () => { calls.push('application'); return { id: '1566997217254973550' }; }, identity: async () => { calls.push('identity'); } };
  await assert.rejects(checkLocalAccess(api, cfg, profile), { code: 'WRONG_APPLICATION' }); assert.deepEqual(calls, ['application']);
});
test('metadata check labels warnings/readability, never fetches messages or claims canary', async t => {
  const { profile, cfg } = prepared(t); const calls = [];
  const call = (name, value) => async () => { calls.push(name); return value; };
  const api = { application: call('application', { id: PIXIE_APPLICATION, flags: 1 << 19 }), identity: call('identity', { id: PIXIE_APPLICATION, bot: true }),
    guild: call('guild', { id: profile.guildId, owner_id: '9' }), channels: call('channels', [{ id: '100', type: 0 }]),
    roles: call('roles', [{ id: profile.guildId, permissions: String(66560 + 2048) }]), ownMember: call('ownMember', { roles: [] }),
    message: () => assert.fail('No message reads'), history: () => assert.fail('No message reads') };
  const r = await checkLocalAccess(api, cfg, profile);
  assert.deepEqual(calls, ['application', 'identity', 'guild', 'channels', 'roles', 'ownMember']);
  assert.equal(r.counts.readableEligible, 1); assert.equal(r.counts.acceptedPostingWarnings, 1);
  assert.equal(r.messageAccessVerified, false); assert.equal(r.messageBodiesRead, 0); assert.equal(r.checkpointChanges, false); assert.equal(r.deploymentEnabled, false);
  cfg.allowPostingPermissions = false; const strict = await checkLocalAccess(api, cfg, profile); assert.equal(strict.counts.unsafePermissions, 1);
});
test('safe atomic private reports omit extra secrets/body fields and sanitize errors', t => {
  const { profile } = prepared(t);
  const r = saveLocalResult(profile, { status: 'failed', token: 'SYNTHETIC_TOKEN', message: { content: 'SYNTHETIC_BODY' }, error: new Error('SYNTHETIC_TOKEN') }, 'test-fixture');
  assert.equal(r.error.code, 'INTERNAL_ERROR'); assert.equal(statSync(profile.resultPath).mode & 0o777, 0o600);
  const saved = readFileSync(profile.resultPath, 'utf8'); assert.ok(!saved.includes('SYNTHETIC_TOKEN') && !saved.includes('SYNTHETIC_BODY'));
});
test('launcher doctor is offline with fake HOME, and normal live gates stay disabled', t => {
  const { home, profile } = prepared(t);
  const cli = resolve('scripts/pixie-local.mjs');
  const run = args => spawnSync(process.execPath, [cli, '--profile', 'test', ...args], { cwd: '/private/tmp', encoding: 'utf8', env: { ...process.env, HOME: home, DISCORD_BOT_TOKEN: 'SYNTHETIC_INHERITED_MUST_IGNORE' } });
  const doctor = run(['doctor']); assert.equal(doctor.status, 2, doctor.stderr); assert.equal(JSON.parse(doctor.stdout).deploymentApproved, false);
  const inv = run(['inventory']); assert.equal(inv.status, 1); assert.equal(JSON.parse(inv.stderr).error.code, 'LIVE_NOT_APPROVED');
  const credentialProfile = localProfile('test', home);
  writeFileSync(join(credentialProfile.base, 'bot-token'), '', { mode: 0o600 });
  const check = run(['check']); assert.equal(check.status, 1); assert.equal(JSON.parse(check.stderr).error.code, 'TOKEN_REQUIRED');
  assert.equal(readFileSync(join(profile.base, 'bot-token'), 'utf8'), '');
  const refused = run(['pull', '--config=/other']); assert.equal(refused.status, 1); assert.equal(JSON.parse(refused.stderr).error.code, 'USAGE');
  assert.ok(![doctor.stdout, doctor.stderr, inv.stderr, check.stderr, refused.stderr].join('').includes('SYNTHETIC_INHERITED_MUST_IGNORE'));
});
