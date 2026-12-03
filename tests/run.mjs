// Keio Music test runner: node tests/run.mjs
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const result = spawnSync(process.execPath, [
  '--test',
  join(here, 'roman.test.mjs'),
  join(here, 'logic.test.mjs'),
], { stdio: 'inherit' });
process.exit(result.status ?? 1);
