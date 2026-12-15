import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

test('isolated analysis host, archive and broker synthetic regressions', () => {
  const cwd = fileURLToPath(new URL('../isolated-analysis/', import.meta.url));
  const result = spawnSync('python3', ['-B', '-m', 'unittest', 'discover', '-v', '-p', 'test_*.py'], {
    cwd, encoding: 'utf8', timeout: 30000,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, PYTHONDONTWRITEBYTECODE: '1' },
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
});
