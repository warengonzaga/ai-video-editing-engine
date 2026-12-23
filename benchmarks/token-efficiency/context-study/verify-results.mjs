#!/usr/bin/env node
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const study = JSON.parse(readFileSync(join(root, 'study.json'), 'utf8'));
const confirm = JSON.parse(readFileSync(join(root, 'results-confirmatory.json'), 'utf8'));
const calibration = JSON.parse(readFileSync(join(root, 'results-calibration-truncated.json'), 'utf8'));
const sourceEvidence = JSON.parse(readFileSync(join(root, 'source-block-checks.json'), 'utf8'));
const sourceHashes = JSON.parse(readFileSync(join(root, 'source-hashes.json'), 'utf8'));
const pageExport = readFileSync(join(root, 'raw-evidence-page.md'), 'utf8');
const prices = confirm.pricesUsdPerMillionTokens;
const close = (actual, expected, epsilon = 1e-12) =>
  assert.ok(Math.abs(actual - expected) <= epsilon, `${actual} != ${expected}`);

for (const block of sourceEvidence.blocks) {
  const hash = createHash('sha256').update(block.markdown, 'utf8').digest('hex');
  assert.equal(hash, block.nativeBlockHash, `source evidence block hash mismatch: ${block.id}`);
}
assert.equal(`${sourceEvidence.blocks.map((block) => block.markdown).join('\n\n')}\n`, pageExport);
assert.equal(sourceHashes.publishedPackage.name, 'aivee');
assert.equal(sourceHashes.publishedPackage.version, '0.5.0');
assert.equal(sourceHashes.publishedPackage.npmRegistryIntegrityMatched, true);
assert.equal(sourceHashes.archive.verifiedLocally, false);
assert.ok(sourceHashes.assets.every((asset) => asset.verifiedLocally === false));

function usageCost(usage) {
  assert.ok(Number.isSafeInteger(usage.inputTokens) && usage.inputTokens >= 0);
  assert.ok(Number.isSafeInteger(usage.outputTokens) && usage.outputTokens >= 0);
  assert.ok(Number.isSafeInteger(usage.cachedInputTokens) && usage.cachedInputTokens >= 0);
  assert.ok(usage.cachedInputTokens <= usage.inputTokens);
  return (
    ((usage.inputTokens - usage.cachedInputTokens) * prices.input +
      usage.cachedInputTokens * prices.cachedInput +
      usage.outputTokens * prices.output) /
    1_000_000
  );
}

function scoreResponse(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { parseable: false, exact: 0, textExact: 0, regionExact: 0, total: study.answerKey.length, details: [] };
  }
  if (!Array.isArray(parsed?.samples)) {
    return { parseable: false, exact: 0, textExact: 0, regionExact: 0, total: study.answerKey.length, details: [] };
  }
  const details = study.answerKey.map((expected, index) => {
    const actual = parsed.samples[index];
    const time = study.frames[index]?.timeSeconds;
    const correctTime = actual?.time_seconds === time;
    const textCorrect = correctTime && actual?.text === expected.text;
    const regionCorrect = correctTime && actual?.vertical_region === expected.verticalRegion;
    return { timeSeconds: time, textCorrect, regionCorrect, exactBothCorrect: textCorrect && regionCorrect };
  });
  return {
    parseable: parsed.samples.length === study.answerKey.length,
    exact: details.filter((item) => item.exactBothCorrect).length,
    textExact: details.filter((item) => item.textCorrect).length,
    regionExact: details.filter((item) => item.regionCorrect).length,
    total: study.answerKey.length,
    details,
  };
}

function auditSet(label, data, expectedCount) {
  assert.equal(data.requestCount, expectedCount, `${label}: requestCount`);
  assert.equal(data.results.length, expectedCount, `${label}: result count`);
  const total = { input: 0, cached: 0, output: 0, cost: 0 };
  const perArm = { code: { ...total }, frames: { ...total } };
  for (const result of data.results) {
    assert.equal(result.status, 200, `${label}: HTTP status`);
    assert.equal(result.returnedModel, data.model, `${label}: returned model`);
    assert.ok(result.usage.inputTokens <= data.maxInputTokensPerRequest, `${label}: input envelope`);
    assert.ok(result.usage.outputTokens <= data.maxOutputTokens, `${label}: output envelope`);
    const computedCost = usageCost(result.usage);
    close(computedCost, result.rateCostUsd);
    const score = scoreResponse(result.responseText);
    assert.equal(score.parseable, result.score.parseable, `${label}: parseability`);
    assert.equal(score.exact, result.score.exact, `${label}: exact score`);
    assert.equal(score.textExact, result.score.textExact, `${label}: text score`);
    assert.equal(score.regionExact, result.score.regionExact, `${label}: region score`);
    assert.equal(score.total, result.score.total, `${label}: score denominator`);
    assert.deepEqual(score.details, result.score.details ?? [], `${label}: score details`);
    const bucket = perArm[result.arm];
    assert.ok(bucket, `${label}: known arm`);
    bucket.input += result.usage.inputTokens;
    bucket.cached += result.usage.cachedInputTokens;
    bucket.output += result.usage.outputTokens;
    bucket.cost += computedCost;
    total.input += result.usage.inputTokens;
    total.cached += result.usage.cachedInputTokens;
    total.output += result.usage.outputTokens;
    total.cost += computedCost;
  }
  close(total.cost, data.chargedEstimateUsd);
  return { total, perArm };
}

assert.equal(confirm.model, 'gpt-6-luna');
assert.equal(confirm.reasoningEffort, 'low');
assert.equal(confirm.maxOutputTokens, 800);
const confirmation = auditSet('confirmation', confirm, 6);
assert.deepEqual(
  confirm.results.map((result) => `${result.repeat}:${result.arm}`),
  ['1:code', '1:frames', '2:code', '2:frames', '3:code', '3:frames'],
);
assert.deepEqual(confirmation.perArm.code, {
  input: 1143,
  cached: 0,
  output: 639,
  cost: confirmation.perArm.code.cost,
});
assert.deepEqual(confirmation.perArm.frames, {
  input: 30030,
  cached: 30021,
  output: 285,
  cost: confirmation.perArm.frames.cost,
});
close(confirmation.perArm.code.cost, 0.0004338);
close(confirmation.perArm.frames.cost, 0.00044361);
assert.ok(confirm.results.every((result) => result.score.exact === 4 && result.score.total === 4));

assert.equal(calibration.model, confirm.model);
assert.equal(calibration.reasoningEffort, confirm.reasoningEffort);
assert.equal(calibration.maxOutputTokens, 250);
const calibrationAudit = auditSet('calibration', calibration, 6);
assert.deepEqual(
  calibration.results.map((result) => `${result.repeat}:${result.arm}`),
  ['1:code', '1:frames', '2:code', '2:frames', '3:code', '3:frames'],
);
const incomplete = calibration.results.filter((result) => !result.score.parseable);
assert.equal(incomplete.length, 1);
assert.equal(incomplete[0].arm, 'code');
assert.equal(incomplete[0].usage.outputTokens, 250);
assert.equal(calibration.results.filter((result) => result.score.parseable).length, 5);

const combined = {
  input: confirmation.total.input + calibrationAudit.total.input,
  cached: confirmation.total.cached + calibrationAudit.total.cached,
  output: confirmation.total.output + calibrationAudit.total.output,
  cost: confirmation.total.cost + calibrationAudit.total.cost,
};
assert.deepEqual(combined, { input: 62346, cached: 50035, output: 2000, cost: combined.cost });
close(combined.cost, 0.00273145);
close(confirm.totalReserveUsd, calibration.chargedEstimateUsd + confirm.requestCount * confirm.perCallReservationUsd);
close(confirm.totalReserveUsd, 0.02825404);
assert.equal(calibration.totalReserveUsd, calibration.requestCount * calibration.perCallReservationUsd);

const inputReductionPercent = (1 - confirmation.perArm.code.input / confirmation.perArm.frames.input) * 100;
process.stdout.write(
  `${JSON.stringify(
    {
      status: 'offline-records-verified',
      sourceTextBlocksVerified: sourceEvidence.blocks.length,
      npmRegistryPackageIntegrityMatched: sourceHashes.publishedPackage.npmRegistryIntegrityMatched,
      confirmation: { ...confirmation, inputReductionPercent },
      calibration: calibrationAudit,
      incompleteCalibrationResponses: incomplete.length,
      combined,
      reserveUsd: confirm.totalReserveUsd,
      mediaBytesAvailable: false,
      renderAndFrameHashesVerifiedLocally: false,
    },
    null,
    2,
  )}\n`,
);
