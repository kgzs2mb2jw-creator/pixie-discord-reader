import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { config, temp } from './fixtures.mjs';
function cli(args, env = {}) { return spawnSync(process.execPath, ['src/cli.mjs', ...args], { encoding: 'utf8', env: { ...process.env, DISCORD_BOT_TOKEN: '', ...env } }); }
test('CLI help/doctor work without network, live command fails closed, token arguments never echoed', t => {
  const help = cli(['--help']); assert.equal(help.status, 0); assert.ok(help.stdout.includes('pull                     On demand')); 
  const cfg = config(temp(t)), file = join(temp(t), 'config.json'); writeFileSync(file, JSON.stringify(cfg));
  const doctor = cli(['doctor', '--config', file]); assert.equal(doctor.status, 2); assert.equal(JSON.parse(doctor.stdout).journalMode, 'wal');
  const live = cli(['inventory', '--config', file]); assert.equal(live.status, 1); assert.equal(JSON.parse(live.stderr).error.code, 'LIVE_NOT_APPROVED');
  const unknown = cli(['inventory', '--config', file, '--token', 'FAKE_SECRET_MUST_NOT_ECHO']); assert.equal(unknown.status, 1); assert.ok(!unknown.stderr.includes('FAKE_SECRET_MUST_NOT_ECHO'));
});
test('offline CLI status/search/export/backup/purge use synthetic saved data, respect new exclusions', async t => {
  const { Store } = await import('../src/store.mjs'); const { collect } = await import('../src/collect.mjs');
  const { FixtureAPI, msg, START } = await import('./fixtures.mjs');
  const dir = temp(t), cfg = config(dir), file = join(temp(t), 'config.json');
  cfg.deployment = { enabled: true, persistentLocalDiskVerified: true, encryptionAtRestVerified: true, privacyApproved: true, accessApproved: true, privacyUrl: 'https://example.invalid/privacy', deletionContact: 'synthetic test contact', retentionDays: 30 };
  writeFileSync(file, JSON.stringify(cfg));
  const store = new Store(dir, { minFreeBytes: 1 }); const r = await collect(new FixtureAPI([msg(1)]), store, cfg, { start: START, end: START + 1000, incremental: true }); store.close();
  const invalidPull = cli(['pull', '--config', file, '--past-hour']); assert.equal(invalidPull.status, 1); assert.equal(JSON.parse(invalidPull.stderr).error.code, 'INVALID_RANGE');
  const status = cli(['status', '--config', file, '--run', r.runId]); assert.equal(status.status, 0); assert.equal(JSON.parse(status.stdout).status, 'complete');
  const search = cli(['search', '--config', file, '--query', 'message', '--start', new Date(START).toISOString(), '--end', new Date(START + 1000).toISOString()]); assert.equal(search.status, 2); assert.equal(JSON.parse(search.stdout).scanned, 1);
  const exported = cli(['export', '--config', file, '--run', r.runId, '--out', join(dir, 'snapshot.jsonl')]); assert.equal(exported.status, 0); assert.equal(JSON.parse(exported.stdout).records, 1);
  const backed = cli(['backup', '--config', file, '--out', join(dir, 'backup.sqlite')]); assert.equal(backed.status, 0); assert.equal(JSON.parse(backed.stdout).integrity, 'ok');
  cfg.excludedSourceIds = ['100']; writeFileSync(file, JSON.stringify(cfg));
  const denied = cli(['export', '--config', file, '--run', r.runId, '--out', join(dir, 'excluded.jsonl')]); assert.equal(denied.status, 1); assert.equal(JSON.parse(denied.stderr).error.code, 'NO_SOURCES');
  const purged = cli(['purge', '--config', file, '--author', '400', '--confirm', 'DELETE', '--copies-acknowledged']); assert.equal(purged.status, 0); assert.equal(JSON.parse(purged.stdout).deleted, 1);
});
