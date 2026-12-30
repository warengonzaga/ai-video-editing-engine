import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const evidenceDir = process.env.AIVEE_PREVIEW_EVIDENCE_DIR;
const outputPath = process.env.AIVEE_PREVIEW_SUMMARY_PATH;
if (!evidenceDir || !outputPath) throw new Error('Evidence directory and summary output path are required.');
const lanes = ['450-30', '450-30000-1001', '1800-30', '1800-30000-1001'];
const files = (await readdir(evidenceDir)).filter((name) => name.endsWith('.json'));
const trials = [];
for (const file of files) {
  try {
    trials.push(JSON.parse(await readFile(join(evidenceDir, file), 'utf8')));
  } catch (error) {
    trials.push({ evidenceFile: file, failure: { message: `Could not read trial evidence: ${error.message}` } });
  }
}

const summary = { schemaVersion: 2, expectedTrialsPerLane: 5, createdAt: new Date().toISOString(), lanes: [] };
let evidenceComplete = true;
for (const key of lanes) {
  const laneTrials = trials.filter((trial) => {
    const profile = trial.profile;
    return profile && `${profile.frames}-${String(profile.fps).replace('/', '-')}` === key;
  });
  const trialResults = laneTrials.map((trial) => ({
    trial: trial.trial,
    order: trial.order,
    coldMs: trial.result?.cold?.totalMs ?? null,
    warmMs: trial.result?.warm?.totalMs ?? null,
    ratio: trial.result?.coldToWarmRatio ?? null,
    coldFrameRequestMs: trial.result?.cold?.frameMs ?? [],
    warmFrameHitMs: trial.result?.warm?.frameMs ?? [],
    coldEditedFrameRequestMs: trial.result?.cold?.editFrameMs ?? [],
    warmEditedFrameHitMs: trial.result?.warm?.editFrameMs ?? [],
    coldUnchangedNeighborRequestMs: trial.result?.cold?.editNeighborMs ?? [],
    warmUnchangedNeighborHitMs: trial.result?.warm?.editNeighborMs ?? [],
    warmEditOperationMs: trial.result?.warm?.editOperationMs ?? [],
    warmSetupMs: trial.result?.warm?.setupMs ?? null,
    warmCaptures: trial.result?.warm?.captures ?? null,
    warmHits: trial.result?.warm?.hits ?? null,
    warmBytes: trial.result?.warm?.retainedBytes ?? null,
    warmStress100Ms: trial.result?.warm?.stress100Ms ?? null,
    warmCancel100Ms: trial.result?.warm?.cancel100Ms ?? null,
    failure: trial.failure ?? null,
  }));
  const valid = laneTrials.length === 5 && laneTrials.every((trial) => !trial.failure && trial.result);
  if (!valid) evidenceComplete = false;
  const ratios = trialResults.map((trial) => trial.ratio).filter(Number.isFinite);
  const cold = trialResults.map((trial) => trial.coldMs).filter(Number.isFinite);
  const warm = trialResults.map((trial) => trial.warmMs).filter(Number.isFinite);
  const wins = trialResults.filter((trial) => Number.isFinite(trial.coldMs) && trial.coldMs > trial.warmMs).length;
  const medianColdMs = median(cold);
  const medianWarmMs = median(warm);
  const medianTrialRatio = median(ratios);
  const medianRatio = medianColdMs / medianWarmMs;
  const coldRequests = laneTrials.flatMap((trial) => [
    ...(trial.result?.cold?.frameMs ?? []),
    ...(trial.result?.cold?.editFrameMs ?? []),
    ...(trial.result?.cold?.editNeighborMs ?? []),
  ]);
  const warmHits = laneTrials.flatMap((trial) => [
    ...(trial.result?.warm?.frameMs ?? []),
    ...(trial.result?.warm?.editFrameMs ?? []),
    ...(trial.result?.warm?.editNeighborMs ?? []),
  ]);
  const medianColdRequestMs = median(coldRequests);
  const medianWarmHitMs = median(warmHits);
  const medianColdRequestToWarmHitRatio = medianColdRequestMs / medianWarmHitMs;
  const baselineColdRequests = laneTrials.flatMap((trial) => trial.result?.cold?.frameMs ?? []);
  const baselineWarmHits = laneTrials.flatMap((trial) => trial.result?.warm?.frameMs ?? []);
  const medianBaselineColdRequestMs = median(baselineColdRequests);
  const medianBaselineWarmHitMs = median(baselineWarmHits);
  const medianBaselineColdToWarmHitRatio = medianBaselineColdRequestMs / medianBaselineWarmHitMs;
  const exact = valid && laneTrials.every((trial) => trial.result.exactReference && trial.result.warm.captures <= 5);
  const requestEvidenceComplete =
    laneTrials.length === 5 &&
    laneTrials.every(
      (trial) =>
        trial.result?.cold?.frameMs?.length === 12 &&
        trial.result?.warm?.frameMs?.length === 12 &&
        trial.result?.cold?.editFrameMs?.length === 4 &&
        trial.result?.warm?.editFrameMs?.length === 4 &&
        trial.result?.cold?.editNeighborMs?.length === 8 &&
        trial.result?.warm?.editNeighborMs?.length === 8 &&
        trial.result?.warm?.editOperationMs?.length === 4,
    );
  const eligible =
    exact &&
    requestEvidenceComplete &&
    wins >= 4 &&
    medianColdMs > medianWarmMs &&
    medianColdRequestToWarmHitRatio >= 2;
  summary.lanes.push({
    profile: key,
    trials: trialResults,
    exactReferenceAndCaptureBound: exact,
    wins,
    medianColdMs,
    medianWarmMs,
    medianColdToWarmRatio: medianRatio,
    medianOfPairedRatios: medianTrialRatio,
    requestEvidenceComplete,
    medianColdSingleFrameRequestMs: medianColdRequestMs,
    medianWarmFrameHitMs: medianWarmHitMs,
    medianColdRequestToWarmHitRatio,
    medianBaselineColdRequestMs,
    medianBaselineWarmFrameHitMs: medianBaselineWarmHitMs,
    medianBaselineColdToWarmHitRatio,
    eligible,
  });
}
summary.evidenceComplete = evidenceComplete;
summary.allProfilesEligible = summary.lanes.every((lane) => lane.eligible);
await writeFile(outputPath, `${JSON.stringify(summary, null, 2)}\n`);
const rows = [
  '# Warm preview qualification',
  '',
  '| Profile | Evidence | Wins | Median E2E cold/warm | Median request cold/hit | Eligibility |',
  '| --- | ---: | ---: | ---: | ---: | --- |',
  ...summary.lanes.map(
    (lane) =>
      `| ${lane.profile} | ${lane.trials.length}/5 | ${lane.wins}/5 | ${format(lane.medianColdMs)} / ${format(lane.medianWarmMs)} ms (${format(lane.medianColdToWarmRatio)}×) | ${format(lane.medianColdRequestMs)} / ${format(lane.medianWarmHitMs)} ms (${format(lane.medianColdRequestToWarmHitRatio)}×) | ${lane.eligible ? 'qualified' : 'cold fallback'} |`,
  ),
  '',
  'The 2× gate uses the median of all scored cold single-frame requests divided by the median warm frame-hit latency; the baseline-only ratio is also reported. End-to-end qualification separately requires positive median savings and at least four of five paired trial wins. Warm end-to-end includes session setup, 12 nonsequential exact-checked requests, four text updates (three edits and a revert) with changed-state and unchanged-neighbor inspection, and close. Full continuous references are independent and excluded from timing. Each trial uses a fresh project and isolated cache directories.',
];
if (process.env.GITHUB_STEP_SUMMARY) await writeFile(process.env.GITHUB_STEP_SUMMARY, `${rows.join('\n')}\n`);
process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
if (!evidenceComplete) process.exitCode = 1;

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function format(value) {
  return Number.isFinite(value) ? value.toFixed(1) : 'n/a';
}
