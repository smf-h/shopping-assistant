import { readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

for (const directory of ['src', 'scripts', 'test', 'web']) {
  const root = fileURLToPath(new URL(`../${directory}/`, import.meta.url));
  for (const name of await readdir(root, { recursive: true })) {
    if (!name.endsWith('.mjs')) continue;
    const result = spawnSync(process.execPath, ['--check', path.join(root, name)], { stdio: 'inherit' });
    if (result.status !== 0) process.exit(result.status || 1);
  }
}
console.log('所有模块语法检查通过。');
