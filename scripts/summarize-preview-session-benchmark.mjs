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

const summary = { schemaVersion: 1, expectedTrialsPerLane: 5, createdAt: new Date().toISOString(), lanes: [] };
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
  const exact = valid && laneTrials.every((trial) => trial.result.exactReference && trial.result.warm.captures <= 5);
  const eligible = exact && wins >= 4 && medianColdMs > medianWarmMs && medianRatio >= 2;
  summary.lanes.push({
    profile: key,
    trials: trialResults,
    exactReferenceAndCaptureBound: exact,
    wins,
    medianColdMs,
    medianWarmMs,
    medianColdToWarmRatio: medianRatio,
    medianOfPairedRatios: medianTrialRatio,
    eligible,
  });
}
summary.evidenceComplete = evidenceComplete;
summary.allProfilesEligible = summary.lanes.every((lane) => lane.eligible);
await writeFile(outputPath, `${JSON.stringify(summary, null, 2)}\n`);
const rows = [
  '# Warm preview qualification',
  '',
  '| Profile | Evidence | Wins | Median cold/warm | Eligibility |',
  '| --- | ---: | ---: | ---: | --- |',
  ...summary.lanes.map(
    (lane) =>
      `| ${lane.profile} | ${lane.trials.length}/5 | ${lane.wins}/5 | ${format(lane.medianColdMs)} / ${format(lane.medianWarmMs)} ms (${format(lane.medianColdToWarmRatio)}×) | ${lane.eligible ? 'qualified' : 'not qualified'} |`,
  ),
  '',
  'The measured warm score includes session setup, 12 nonsequential exact-checked requests, four text updates (three edits and a revert) with inspected frames, and close. Full continuous references and edit references are recorded separately and excluded from timing. Caches are isolated per reference, cold lane, warm lane, and trial.',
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
