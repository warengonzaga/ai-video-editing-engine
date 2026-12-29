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
const checkpointPath = resolve(process.argv[3] ?? 'benchmarks/incremental-render/raw-samples.json');
if (!Number.isSafeInteger(sample) || sample < 1) throw new TypeError('Sample number must be a positive integer.');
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
const rows = existsSync(checkpointPath) ? JSON.parse(readFileSync(checkpointPath, 'utf8')) : [];
if (!Array.isArray(rows)) throw new TypeError(`Invalid benchmark checkpoint: ${checkpointPath}`);
if (rows.some((row) => row.sample === sample && row.completed))
  throw new Error(`Sample ${sample} already completed in ${checkpointPath}`);
const priorRows = rows.filter((row) => row.sample !== sample);
const root = mkdtempSync(join(tmpdir(), `aivee-incremental-bench-${sample}-`));
const previousBrowser = process.env.HYPERFRAMES_BROWSER_PATH;
const previousCache = process.env.HYPERFRAMES_CACHE_DIR;
process.env.HYPERFRAMES_BROWSER_PATH = browser;
process.env.HYPERFRAMES_CACHE_DIR = join(root, '.hyperframes-cache');
const controller = new AbortController();
const interrupt = () => controller.abort(new Error('Benchmark interrupted.'));
process.once('SIGINT', interrupt);
process.once('SIGTERM', interrupt);

try {
  const project = createVideoProject(root, `incremental-bench-${sample}`, {
    width: 320,
    height: 180,
    fps: 30,
    durationSeconds: 12,
    backgroundColor: '#14283c',
  });
  const base = JSON.parse(readFileSync(join(project, 'timeline.json'), 'utf8'));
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
  const cases = [
    { name: 'baseline-continuous', timeline: base, incremental: false, compare: false },
    { name: 'cold-cache', timeline: base, incremental: true, compare: 'baseline-continuous' },
    { name: 'warm-full-hit', timeline: base, incremental: true, compare: 'baseline-continuous' },
  ];
  const oneEdit = structuredClone(base);
  oneEdit.tracks[2].clips[0].text = 'One local edit';
  cases.push(
    { name: 'one-edit-continuous', timeline: oneEdit, incremental: false, compare: false },
    { name: 'one-local-edit', timeline: oneEdit, incremental: true, compare: 'one-edit-continuous' },
  );
  const threeEdits = structuredClone(oneEdit);
  threeEdits.tracks[2].clips[1].text = 'Second local edit';
  threeEdits.tracks[2].clips[2].text = 'Third local edit';
  cases.push(
    { name: 'three-edits-continuous', timeline: threeEdits, incremental: false, compare: false },
    {
      name: 'three-cumulative-edits',
      timeline: threeEdits,
      incremental: true,
      compare: 'three-edits-continuous',
    },
  );

  const measured = new Map();
  const measurements = [];
  for (const item of cases) {
    writeFileSync(join(project, 'timeline.json'), `${JSON.stringify(item.timeline, null, 2)}\n`);
    const outputPath = join(root, `render-${item.name}`);
    const start = performance.now();
    const result = await renderTimelineAsync(project, item.timeline, outputPath, 'draft', {
      format: 'png-sequence',
      workers: 1,
      timeoutSeconds: 240,
      signal: controller.signal,
      ...(item.incremental ? { incremental: 'auto' } : {}),
    });
    const elapsedMs = performance.now() - start;
    const output = pngManifest(result.output);
    const expectedHash = typeof item.compare === 'string' ? measured.get(item.compare).sha256 : undefined;
    const row = {
      sample,
      condition: item.name,
      profile: { width: 320, height: 180, fps: 30, durationSeconds: 12, frames: 360, quality: 'draft', workers: 1 },
      elapsedMs,
      maxRssKiB: process.resourceUsage().maxRSS,
      pngCount: output.count,
      pngBytes: output.bytes,
      sha256: output.sha256,
      comparedToContinuous: expectedHash,
      outputMatchesContinuous: expectedHash === undefined ? undefined : output.sha256 === expectedHash,
      incremental: result.incremental,
    };
    measurements.push(row);
    measured.set(item.name, output);
    writeCheckpoint(checkpointPath, [
      ...priorRows,
      { sample, measurements: structuredClone(measurements), completed: false },
    ]);
    rmSync(outputPath, { recursive: true, force: true });
    console.log(JSON.stringify(row));
    if (output.count !== 360) throw new Error(`${item.name} returned ${output.count} frames; expected 360.`);
    if (expectedHash !== undefined && row.outputMatchesContinuous !== true)
      throw new Error(`${item.name} PNG bytes differ from ${item.compare}: ${output.sha256} != ${expectedHash}.`);
    if (item.incremental && item.name === 'cold-cache' && result.incremental?.capturedFrames !== 360)
      throw new Error(`Cold cache did not capture 360 frames: ${JSON.stringify(result.incremental)}`);
    if (item.name === 'warm-full-hit' && result.incremental?.reusedFrames !== 360)
      throw new Error(`Warm cache did not reuse 360 frames: ${JSON.stringify(result.incremental)}`);
    if (item.name === 'one-local-edit' && result.incremental?.capturedFrames !== 120)
      throw new Error(
        `One local edit did not recapture exactly one 120-frame span: ${JSON.stringify(result.incremental)}`,
      );
    if (
      item.name === 'three-cumulative-edits' &&
      (result.incremental?.capturedFrames !== 240 || result.incremental?.reusedFrames !== 120)
    )
      throw new Error(
        `Three cumulative local edits must recapture two spans and reuse the first edited span: ${JSON.stringify(result.incremental)}`,
      );
  }
  writeCheckpoint(checkpointPath, [...priorRows, { sample, measurements, completed: true }]);
  console.log(`Completed sample ${sample}; raw checkpoint: ${checkpointPath}`);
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
