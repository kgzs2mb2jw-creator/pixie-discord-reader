import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
for (const folder of ['src', 'test', 'scripts']) for (const file of readdirSync(folder).filter(f => f.endsWith('.mjs'))) {
  const r = spawnSync(process.execPath, ['--check', `${folder}/${file}`], { stdio: 'inherit' }); if (r.status) process.exit(r.status);
}
console.log('Syntax checks passed.');
