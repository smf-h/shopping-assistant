import { readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

// 仅运行版本管理中的正式测试，避免自动发现 tmp/ 下的研究脚本。
const directory = fileURLToPath(new URL('../test/', import.meta.url));
const files = (await readdir(directory)).filter((name) => name.endsWith('.test.mjs')).sort();
if (!files.length) throw new Error('test/ 下没有正式测试');
const result = spawnSync(process.execPath, ['--test', ...files.map((name) => path.join(directory, name))], { stdio: 'inherit' });
if (result.error) throw result.error;
process.exit(result.status ?? 1);
