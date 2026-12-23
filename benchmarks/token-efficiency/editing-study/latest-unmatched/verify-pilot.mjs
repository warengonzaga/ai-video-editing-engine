import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const path = fileURLToPath(new URL('./pilot-ledger.json', import.meta.url));
const ledger = JSON.parse(readFileSync(path, 'utf8'));
const runs = ledger.runs;
const records = runs.flatMap((run) => run.apiRecords);
const responses = records.filter((record) => record.status === 200);
const accounted = responses.filter((record) => record.usage !== null);
const sums = accounted.reduce((total, record) => {
  total.input += record.usage.inputTokens;
  total.cached += record.usage.cachedInputTokens;
  total.output += record.usage.outputTokens;
  total.cost += record.rateCostUsd;
  return total;
}, { input: 0, cached: 0, output: 0, cost: 0 });

assert.equal(runs.length, 5);
assert.equal(records.length, 58);
assert.equal(responses.length, 57);
assert.equal(accounted.length, 57);
assert.equal(records.filter((record) => record.failed).length, 1);
assert.equal(sums.input, 658_324);
assert.equal(sums.cached, 554_708);
assert.equal(sums.output, 4_731);
assert.ok(Math.abs(sums.cost - 0.01827418) < 1e-10);

const totalsByArm = Object.fromEntries(['aivee', 'kdenlive'].map((arm) => {
  const matching = accounted.filter((record) => record.arm === arm);
  return [arm, matching.reduce((total, record) => {
    total.calls++;
    total.input += record.usage.inputTokens;
    total.cached += record.usage.cachedInputTokens;
    total.output += record.usage.outputTokens;
    total.cost += record.rateCostUsd;
    return total;
  }, { calls: 0, input: 0, cached: 0, output: 0, cost: 0 })];
}));
assert.deepEqual(totalsByArm, {
  aivee: { calls: 16, input: 37_125, cached: 19_470, output: 536, cost: 0.0022282 },
  kdenlive: { calls: 41, input: 621_199, cached: 535_238, output: 4_195, cost: 0.01604598 },
});

const finalRun = runs.at(-1);
assert.equal(finalRun.summary.requestCount, 20);
const finalByArm = Object.fromEntries(['aivee', 'kdenlive'].map((arm) => {
  const matching = finalRun.apiRecords.filter((record) => record.arm === arm && record.status === 200);
  return [arm, matching.reduce((total, record) => {
    total.calls++;
    total.input += record.usage.inputTokens;
    total.cached += record.usage.cachedInputTokens;
    total.output += record.usage.outputTokens;
    total.cost += record.rateCostUsd;
    return total;
  }, { calls: 0, input: 0, cached: 0, output: 0, cost: 0 })];
}));
assert.deepEqual(finalByArm, {
  aivee: { calls: 4, input: 9_506, cached: 4_980, output: 131, cost: 0.0005679 },
  kdenlive: { calls: 16, input: 375_345, cached: 331_334, output: 1_313, cost: 0.00837094 },
});
assert.ok(Math.abs(finalRun.summary.knownPlusUnresolvedUpperBoundUsd - 1.23254163) < 1e-10);
const finalAivee = finalRun.summary.qa.find((item) => item.arm === 'aivee');
const finalGui = finalRun.summary.qa.filter((item) => item.arm === 'kdenlive');
assert.equal(finalAivee.qaPassed, true);
assert.equal(finalAivee.durationSeconds, 4);
assert.equal(finalAivee.sourceContentQa.actualVideoFrames, 120);
assert.equal(finalGui.length, 2);
assert.deepEqual(finalGui.map((item) => [item.durationSeconds, item.sourceContentQa.actualVideoFrames]), [[8, 240], [3.946, 118]]);
assert.ok(finalGui.every((item) => item.qaPassed === false));
const earlierOffset = runs[3].summary.qa.find((item) => item.arm === 'kdenlive').sourceContentQa.audioAgainstSourcePrefix.offsetSeconds;
assert.equal(earlierOffset, 0.05);

console.log(JSON.stringify({
  runs: runs.length,
  responseRecords: records.length,
  httpSuccesses: responses.length,
  failuresWithoutResponse: records.filter((record) => record.failed).length,
  ...sums,
  totalsByArm,
  finalRequestCount: finalRun.summary.requestCount,
  conservativeUpperBoundUsd: finalRun.summary.knownPlusUnresolvedUpperBoundUsd,
  finalByArm,
  finalQa: [finalAivee, ...finalGui].map(({ arm, durationSeconds, qaPassed, sourceContentQa }) => ({
    arm, durationSeconds, qaPassed,
    frames: sourceContentQa.actualVideoFrames,
    audioOffsetSeconds: sourceContentQa.audioAgainstSourcePrefix.offsetSeconds,
  })),
  earlierGuiOffsetSeconds: earlierOffset,
}, null, 2));
