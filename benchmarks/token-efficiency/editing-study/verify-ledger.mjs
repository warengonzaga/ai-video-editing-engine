import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const path = fileURLToPath(new URL('./ledger.json', import.meta.url));
const ledger = JSON.parse(readFileSync(path, 'utf8'));
const calls = ledger.runs.flatMap((run) => run.calls ?? []);
const http200 = calls.filter((call) => call.http === 200);
const usage = http200.filter((call) => call.usage);
const sums = usage.reduce(
  (acc, call) => {
    acc.input += call.usage.inputTokens;
    acc.cached += call.usage.cachedInputTokens ?? 0;
    acc.output += call.usage.outputTokens;
    acc.cost += call.rateCostUsd ?? 0;
    return acc;
  },
  { input: 0, cached: 0, output: 0, cost: 0 },
);

assert.equal(http200.length, 128);
assert.equal(usage.length, 127);
assert.equal(sums.input, 1_427_353);
assert.equal(sums.cached, 1_167_543);
assert.equal(sums.output, 10_148);
assert.ok(Math.abs(sums.cost - 0.04273043) < 1e-10);
const missing = http200.filter((call) => !call.usage);
assert.equal(missing.length, 1);
assert.equal(missing[0].arm, 'kdenlive');
assert.equal(missing[0].task, 2);
console.log(
  JSON.stringify(
    {
      runs: ledger.runs.length,
      calls: calls.length,
      http200: http200.length,
      usageRecords: usage.length,
      ...sums,
      missingUsage: missing.length,
    },
    null,
    2,
  ),
);
