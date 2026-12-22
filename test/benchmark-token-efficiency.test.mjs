import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const runner = join(root, 'scripts', 'benchmark-token-efficiency.mjs');

test('benchmark dry-run validates deterministic fixture without measurement claims', () => {
  const output = execFileSync(process.execPath, [runner, '--dry-run'], { cwd: root, encoding: 'utf8' });
  assert.match(output, /5 deterministic fixture cases/);
  assert.match(output, /no model calls, renders, or benchmark metrics/);
});

test('benchmark entry point requires explicit dry-run mode', () => {
  assert.throws(() => execFileSync(process.execPath, [runner], { cwd: root, encoding: 'utf8' }), {
    status: 2,
  });
});
