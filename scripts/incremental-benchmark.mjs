import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { createVideoProject, renderTimelineAsync } from '../src/index.mjs';

const sample = Number(process.argv[2] ?? 1);
const checkpointPath = resolve(process.argv[3] ?? 'benchmarks/incremental-render/cache-fill-raw-samples.json');
if (!Number.isSafeInteger(sample) || sample < 1 || sample > 5)
  throw new TypeError('Sequential paired samples must be numbered from 1 through 5.');
if (process.env.AIVEE_BENCHMARK_CONCURRENCY && process.env.AIVEE_BENCHMARK_CONCURRENCY !== '1')
  throw new TypeError('The benchmark only supports one sequential process at a time.');

const browser = [
  process.env.HYPERFRAMES_BROWSER_PATH,
  process.env.CHROME_PATH,
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].find((candidate) => {
  if (!candidate || !existsSync(candidate)) return false;
  try {
    const info = lstatSync(candidate);
    return info.isFile() && !info.isSymbolicLink();
  } catch {
    return false;
  }
});
if (!browser) throw new Error('Chromium is required for this benchmark.');

mkdirSync(join(checkpointPath, '..'), { recursive: true });
const savedRows = existsSync(checkpointPath) ? JSON.parse(readFileSync(checkpointPath, 'utf8')) : [];
if (!Array.isArray(savedRows)) throw new TypeError(`Invalid benchmark checkpoint: ${checkpointPath}`);
if (savedRows.some((row) => row.sample === sample && row.completed))
  throw new Error(`Sample ${sample} already completed in ${checkpointPath}`);
const priorRows = savedRows.filter((row) => row.sample !== sample);

const root = mkdtempSync(join(tmpdir(), `aivee-incremental-paired-${sample}-`));
const previousBrowser = process.env.HYPERFRAMES_BROWSER_PATH;
const previousCache = process.env.HYPERFRAMES_CACHE_DIR;
process.env.HYPERFRAMES_BROWSER_PATH = browser;
process.env.HYPERFRAMES_CACHE_DIR = join(root, '.hyperframes-cache');
const controller = new AbortController();
const interrupt = () => controller.abort(new Error('Benchmark interrupted.'));
process.once('SIGINT', interrupt);
process.once('SIGTERM', interrupt);

try {
  const project = createVideoProject(root, `incremental-paired-${sample}`, {
    width: 320,
    height: 180,
    fps: 30,
    durationSeconds: 12,
    backgroundColor: '#14283c',
  });
  const base = readTimeline(project);
  for (let index = 0; index < 3; index++) {
    base.tracks[2].clips.push({
      id: `title-${index + 1}`,
      text: `Stable title ${index + 1}`,
      timelineStart: index * 4 + 1,
      durationSeconds: 20 / 30,
      x: 0.1,
      y: 0.35,
      width: 0.8,
      height: 0.3,
      fontFamily: 'DejaVu Sans',
      fontSize: 28,
      color: '#ffffff',
    });
  }
  const edit1 = structuredClone(base);
  edit1.tracks[2].clips[0].text = 'First successive edit';
  const edit2 = structuredClone(edit1);
  edit2.tracks[2].clips[1].text = 'Second successive edit';
  const edit3 = structuredClone(edit2);
  edit3.tracks[2].clips[2].text = 'Third successive edit';

  const pairs = [
    { stage: 'baseline-cold', timeline: base, expected: { capturedFrames: 360, reusedFrames: 0 } },
    { stage: 'baseline-warm', timeline: base, expected: { capturedFrames: 0, reusedFrames: 360 } },
    { stage: 'edit-1', timeline: edit1, expected: { capturedFrames: 120, reusedFrames: 240 } },
    { stage: 'edit-2', timeline: edit2, expected: { capturedFrames: 120, reusedFrames: 240 } },
    { stage: 'edit-3', timeline: edit3, expected: { capturedFrames: 120, reusedFrames: 240 } },
  ];
  const pairOrder = sample % 2 === 0 ? ['continuous', 'incremental'] : ['incremental', 'continuous'];
  const measurements = [];
  const pairResults = {};
  const data = {
    sample,
    matrixVersion: 'paired-sequential-cache-fill-v3',
    profile: { width: 320, height: 180, fps: 30, durationSeconds: 12, frames: 360, quality: 'draft', workers: 1 },
    pairOrder,
    memoryMeasurement: 'runner process lifetime maxRSS; parent process only, not per-case process-tree peak',
    measurements,
    pairs: pairResults,
    completed: false,
  };

  for (const pair of pairs) {
    const measured = {};
    for (const mode of pairOrder) {
      const incremental = mode === 'incremental';
      const condition = `${pair.stage}-${mode}`;
      const timelinePath = join(project, 'timeline.json');
      writeFileSync(timelinePath, `${JSON.stringify(pair.timeline, null, 2)}\n`);
      const outputPath = join(root, `render-${condition}`);
      const started = performance.now();
      const rendered = await renderTimelineAsync(project, pair.timeline, outputPath, 'draft', {
        format: 'png-sequence',
        workers: 1,
        timeoutSeconds: 240,
        signal: controller.signal,
        ...(incremental ? { incremental: 'auto' } : {}),
      });
      const elapsedMs = performance.now() - started;
      const output = pngManifest(rendered.output);
      const row = {
        sample,
        condition,
        stage: pair.stage,
        lane: mode,
        elapsedMs,
        runnerLifetimePeakRssKiB: process.resourceUsage().maxRSS,
        pngCount: output.count,
        pngBytes: output.bytes,
        sha256: output.sha256,
        incremental: rendered.incremental,
      };
      measurements.push(row);
      measured[mode] = { sha256: output.sha256, pngCount: output.count, elapsedMs };
      writeCheckpoint(checkpointPath, [...priorRows, data]);
      rmSync(outputPath, { recursive: true, force: true });
      console.log(JSON.stringify(row));

      if (output.count !== 360) throw new Error(`${condition} returned ${output.count} frames; expected 360.`);
      if (incremental) {
        if (
          rendered.incremental?.mode !== 'auto' ||
          rendered.incremental.capturedFrames !== pair.expected.capturedFrames ||
          rendered.incremental.reusedFrames !== pair.expected.reusedFrames
        )
          throw new Error(`${condition} has unexpected cache counters: ${JSON.stringify(rendered.incremental)}`);
        const expectedCaptureStrategy =
          pair.stage === 'baseline-cold'
            ? 'continuous-cache-fill'
            : pair.stage === 'baseline-warm'
              ? 'cache-hit'
              : 'range-capture';
        if (rendered.incremental.captureStrategy !== expectedCaptureStrategy)
          throw new Error(
            `${condition} used ${rendered.incremental.captureStrategy}; expected ${expectedCaptureStrategy}.`,
          );
      }
    }
    const parity = measured.continuous.sha256 === measured.incremental.sha256;
    pairResults[pair.stage] = {
      runOrder: pairOrder,
      continuous: measured.continuous,
      incremental: measured.incremental,
      outputMatches: parity,
      deltaIncrementalMinusContinuousMs: measured.incremental.elapsedMs - measured.continuous.elapsedMs,
    };
    writeCheckpoint(checkpointPath, [...priorRows, data]);
    if (!parity) throw new Error(`${pair.stage} incremental PNG bytes differ from its continuous pair.`);
  }

  const endToEndStages = ['baseline-cold', 'edit-1', 'edit-2', 'edit-3'];
  const continuousLaneMs = endToEndStages.reduce((sum, stage) => sum + pairResults[stage].continuous.elapsedMs, 0);
  const incrementalLaneMs = endToEndStages.reduce((sum, stage) => sum + pairResults[stage].incremental.elapsedMs, 0);
  data.endToEnd = {
    stages: endToEndStages,
    continuousLaneMs,
    incrementalLaneMs,
    deltaIncrementalMinusContinuousMs: incrementalLaneMs - continuousLaneMs,
    warmFullHitPairMs: pairResults['baseline-warm'].incremental.elapsedMs,
  };
  data.completed = true;
  writeCheckpoint(checkpointPath, [...priorRows, data]);
  console.log(JSON.stringify({ sample, endToEnd: data.endToEnd, checkpointPath }));
} finally {
  process.removeListener('SIGINT', interrupt);
  process.removeListener('SIGTERM', interrupt);
  controller.abort();
  if (previousBrowser === undefined) delete process.env.HYPERFRAMES_BROWSER_PATH;
  else process.env.HYPERFRAMES_BROWSER_PATH = previousBrowser;
  if (previousCache === undefined) delete process.env.HYPERFRAMES_CACHE_DIR;
  else process.env.HYPERFRAMES_CACHE_DIR = previousCache;
  rmSync(root, { recursive: true, force: true });
}

function readTimeline(project) {
  return JSON.parse(readFileSync(join(project, 'timeline.json'), 'utf8'));
}

function pngManifest(directory) {
  const files = readdirSync(directory)
    .filter((name) => name.endsWith('.png'))
    .sort();
  const hash = createHash('sha256');
  let bytes = 0;
  for (const name of files) {
    const content = readFileSync(join(directory, name));
    bytes += content.length;
    hash.update(String(content.length)).update(':').update(content);
  }
  return { count: files.length, bytes, sha256: hash.digest('hex') };
}

function writeCheckpoint(path, value) {
  const temp = `${path}.tmp-${process.pid}`;
  writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(temp, path);
}
