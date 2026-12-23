import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = new URL('.', import.meta.url);
const ledger = JSON.parse(readFileSync(fileURLToPath(new URL('./ledger.json', root)), 'utf8'));
const prior = JSON.parse(readFileSync(fileURLToPath(new URL('../latest-unmatched/pilot-ledger.json', root)), 'utf8'));
const records = ledger.apiRecords;
const responses = records.filter((record) => record.status === 200);
const expectedByArm = {
  aivee: { calls: 5, inputTokens: 9_034, cachedInputTokens: 5_405, outputTokens: 258, rateCostUsd: 0.00054595 },
  kdenlive: { calls: 5, inputTokens: 41_503, cachedInputTokens: 27_932, outputTokens: 278, rateCostUsd: 0.00177542 },
};
assert.equal(ledger.study.model, 'gpt-6-luna');
assert.ok(ledger.study.tasks[0].endsWith(ledger.preRegistration.task));
assert.equal(ledger.preRegistration.limits.max_total_requests, 10);
assert.equal(ledger.study.reasoningEffort, 'low');
assert.equal(records.length, 10);
assert.equal(responses.length, 10);
assert.deepEqual(ledger.byArm, expectedByArm);
for (const [arm, expected] of Object.entries(expectedByArm)) {
  const matching = responses.filter((record) => record.arm === arm);
  assert.equal(matching.length, expected.calls);
  assert.equal(matching.reduce((sum, record) => sum + record.usage.inputTokens, 0), expected.inputTokens);
  assert.equal(matching.reduce((sum, record) => sum + record.usage.cachedInputTokens, 0), expected.cachedInputTokens);
  assert.equal(matching.reduce((sum, record) => sum + record.usage.outputTokens, 0), expected.outputTokens);
  const cost = matching.reduce((sum, record) => sum + record.rateCostUsd, 0);
  assert.ok(Math.abs(cost - expected.rateCostUsd) < 1e-10);
}
const qa = ledger.summary.qa;
const aivee = qa.find((item) => item.arm === 'aivee');
const gui = qa.find((item) => item.arm === 'kdenlive');
assert.equal(qa.length, 2);
for (const item of qa) {
  assert.equal(item.qaPassed, true);
  assert.equal(item.sourceContentQa.actualDurationSeconds, 8);
  assert.equal(item.sourceContentQa.expectedFrames, 240);
  assert.equal(item.sourceContentQa.actualVideoFrames, 240);
  assert.ok(item.sourceContentQa.ssimAgainstSource.All >= 0.98);
}
assert.equal(aivee.sourceContentQa.audio, null);
const savedAiveeTimeline = ledger.actions.find((action) => action.arm === 'aivee' && action.name === 'save_current').result.timeline;
assert.equal(savedAiveeTimeline.project.durationSeconds, 8);
for (const trackId of ['video-main', 'audio-main']) {
  const clips = savedAiveeTimeline.tracks.find((track) => track.id === trackId).clips;
  assert.equal(clips.length, 1);
  assert.equal(clips[0].timelineStart, 0);
  assert.equal(clips[0].sourceIn, 0);
  assert.equal(clips[0].sourceOut, 8);
  assert.equal(clips[0].durationSeconds, 8);
}
assert.equal(gui.sourceContentQa.audio.sampleRate, 48_000);
assert.equal(gui.sourceContentQa.audio.durationSeconds, 8);
assert.ok(gui.sourceContentQa.audio.rmsDbfs <= -60);
assert.equal(ledger.summary.requestCount, 10);
assert.equal(ledger.summary.screenshotCount, 5);
assert.equal(ledger.summary.error, 'Request-count ceiling reached before request.');

const inputReductionPct = (1 - expectedByArm.aivee.inputTokens / expectedByArm.kdenlive.inputTokens) * 100;
const aiveeTotal = expectedByArm.aivee.inputTokens + expectedByArm.aivee.outputTokens;
const guiTotal = expectedByArm.kdenlive.inputTokens + expectedByArm.kdenlive.outputTokens;
const totalTokenReductionPct = (1 - aiveeTotal / guiTotal) * 100;
const rateCostReductionPct = (1 - expectedByArm.aivee.rateCostUsd / expectedByArm.kdenlive.rateCostUsd) * 100;
assert.equal(Number(inputReductionPct.toFixed(2)), 78.23);
assert.equal(Number(totalTokenReductionPct.toFixed(2)), 77.76);
assert.equal(Number(rateCostReductionPct.toFixed(2)), 69.25);

const priorRecords = prior.runs.flatMap((run) => run.apiRecords);
const priorResponses = priorRecords.filter((record) => record.status === 200 && record.usage);
const currentInput = responses.reduce((sum, record) => sum + record.usage.inputTokens, 0);
const currentCached = responses.reduce((sum, record) => sum + record.usage.cachedInputTokens, 0);
const currentOutput = responses.reduce((sum, record) => sum + record.usage.outputTokens, 0);
const currentCost = responses.reduce((sum, record) => sum + record.rateCostUsd, 0);
assert.equal(priorResponses.length + responses.length, 67);
assert.equal(priorResponses.reduce((sum, record) => sum + record.usage.inputTokens, 0) + currentInput, 708_861);
assert.equal(priorResponses.reduce((sum, record) => sum + record.usage.cachedInputTokens, 0) + currentCached, 588_045);
assert.equal(priorResponses.reduce((sum, record) => sum + record.usage.outputTokens, 0) + currentOutput, 5_267);
const priorCost = priorResponses.reduce((sum, record) => sum + record.rateCostUsd, 0);
assert.ok(Math.abs(priorCost + currentCost - 0.02059555) < 1e-10);

console.log(JSON.stringify({
  requests: responses.length,
  byArm: expectedByArm,
  reductionsPercent: {
    input: Number(inputReductionPct.toFixed(2)),
    inputPlusOutput: Number(totalTokenReductionPct.toFixed(2)),
    rateEstimatedCost: Number(rateCostReductionPct.toFixed(2)),
  },
  qa: qa.map(({ arm, qaPassed, renderElapsedMs, sourceContentQa }) => ({
    arm, qaPassed, renderElapsedMs,
    durationSeconds: sourceContentQa.actualDurationSeconds,
    frames: sourceContentQa.actualVideoFrames,
    ssim: sourceContentQa.ssimAgainstSource.All,
    audio: sourceContentQa.audio,
  })),
  latestEditingGroup: {
    httpSuccesses: 67,
    inputTokens: 708_861,
    cachedInputTokens: 588_045,
    outputTokens: 5_267,
    rateEstimatedUsd: Number((priorCost + currentCost).toFixed(8)),
  },
  knownPlusUnresolvedBoundUsd: ledger.summary.knownPlusUnresolvedUpperBoundUsd,
  responseElapsedMsByArm: Object.fromEntries(['aivee', 'kdenlive'].map((arm) => [arm, responses.filter((record) => record.arm === arm).reduce((sum, record) => sum + record.elapsedMs, 0)])),
}, null, 2));
