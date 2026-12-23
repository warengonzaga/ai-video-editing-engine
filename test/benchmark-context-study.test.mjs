import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const verifier = join(root, 'benchmarks', 'token-efficiency', 'context-study', 'verify-results.mjs');

test('context study result verifier recomputes sanitized results offline', () => {
  const output = execFileSync(process.execPath, [verifier], { cwd: root, encoding: 'utf8' });
  const result = JSON.parse(output);
  assert.equal(result.status, 'offline-records-verified');
  assert.equal(result.sourceTextBlocksVerified, 39);
  assert.equal(result.npmRegistryPackageIntegrityMatched, true);
  assert.equal(result.confirmation.perArm.code.input, 1143);
  assert.equal(result.confirmation.perArm.frames.input, 30030);
  assert.equal(result.incompleteCalibrationResponses, 1);
  assert.equal(result.combined.cost, 0.00273145);
  assert.equal(result.reserveUsd, 0.02825404);
  assert.equal(result.renderAndFrameHashesVerifiedLocally, false);
});
