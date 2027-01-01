import { createHash, randomBytes } from 'node:crypto';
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
import { createRequire } from 'node:module';
import { availableParallelism, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { createVideoProject, renderTimelineAsync } from '../src/index.mjs';

const require = createRequire(import.meta.url);
let data;

const sample = Number(process.argv[2] ?? 1);
const profileName = process.argv[3] ?? 'small-360';
const checkpointPath = resolve(process.argv[4] ?? `benchmarks/incremental-render/static-state-${profileName}-raw.json`);
const profiles = {
  'small-360': { width: 320, height: 180, frames: 360, fps: 30 },
  'portrait-450': { width: 1080, height: 1920, frames: 450, fps: 30 },
  'portrait-1800': { width: 1080, height: 1920, frames: 1800, fps: 30 },
  'portrait-ntsc-450': { width: 1080, height: 1920, frames: 450, fps: '30000/1001' },
  'portrait-ntsc-1800': { width: 1080, height: 1920, frames: 1800, fps: '30000/1001' },
};
const profile = profiles[profileName];
if (!Number.isSafeInteger(sample) || sample < 1 || sample > 5)
  throw new TypeError('Static-state trials are numbered from 1 through 5.');
if (!profile) throw new TypeError(`Unknown profile ${profileName}.`);
if (process.env.AIVEE_BENCHMARK_CONCURRENCY && process.env.AIVEE_BENCHMARK_CONCURRENCY !== '1')
  throw new TypeError('Static-state benchmarks only support one sequential process at a time.');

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
if (!browser) throw new Error('Chromium is required for static-state qualification.');
mkdirSync(join(checkpointPath, '..'), { recursive: true });
const savedRows = existsSync(checkpointPath) ? JSON.parse(readFileSync(checkpointPath, 'utf8')) : [];
if (!Array.isArray(savedRows)) throw new TypeError(`Invalid checkpoint ${checkpointPath}.`);
if (savedRows.some((row) => row.sample === sample && row.completed))
  throw new Error(`Sample ${sample} already completed in ${checkpointPath}.`);
const priorRows = savedRows.filter((row) => row.sample !== sample);

const seed = randomBytes(16).toString('hex');
const root = mkdtempSync(join(tmpdir(), `aivee-static-${profileName}-${sample}-`));
const previousBrowser = process.env.HYPERFRAMES_BROWSER_PATH;
const previousCache = process.env.HYPERFRAMES_CACHE_DIR;
process.env.HYPERFRAMES_BROWSER_PATH = browser;
process.env.HYPERFRAMES_CACHE_DIR = join(root, '.hyperframes-cache');
const controller = new AbortController();
const interrupt = () => controller.abort(new Error('Static-state benchmark interrupted.'));
process.once('SIGINT', interrupt);
process.once('SIGTERM', interrupt);

function writeCheckpoint(row) {
  const temporary = `${checkpointPath}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify([...priorRows, row], null, 2)}\n`);
  renameSync(temporary, checkpointPath);
}

try {
  const fps = typeof profile.fps === 'number' ? { numerator: profile.fps, denominator: 1 } : parseRate(profile.fps);
  const durationSeconds = (profile.frames * fps.denominator) / fps.numerator;
  const project = createVideoProject(root, `static-${profileName}-${sample}`, {
    width: profile.width,
    height: profile.height,
    fps: profile.fps,
    durationSeconds,
    backgroundColor: '#14283c',
  });
  const base = readTimeline(project);
  const starts = [
    Math.floor(profile.frames / 10),
    Math.floor((profile.frames * 4) / 10),
    Math.floor((profile.frames * 7) / 10),
  ];
  for (let index = 0; index < 3; index++) {
    base.tracks[2].clips.push({
      id: `title-${index + 1}`,
      text: `Static-state benchmark title ${index + 1}`,
      timelineStart: (starts[index] * fps.denominator) / fps.numerator,
      durationSeconds: (20 * fps.denominator) / fps.numerator,
      x: 0.1,
      y: 0.35,
      width: 0.8,
      height: 0.3,
      fontFamily: 'DejaVu Sans',
      fontSize: 28,
      color: '#ffffff',
    });
  }
  const edited = [structuredClone(base), structuredClone(base), structuredClone(base)];
  edited[0].tracks[2].clips[0].text = 'First static-state edit';
  edited[1].tracks[2].clips[0].text = 'First static-state edit';
  edited[1].tracks[2].clips[1].text = 'Second static-state edit';
  edited[2].tracks[2].clips[0].text = 'First static-state edit';
  edited[2].tracks[2].clips[1].text = 'Second static-state edit';
  edited[2].tracks[2].clips[2].text = 'Third static-state edit';

  const pairs = [
    { stage: 'baseline-cold', timeline: base, expectedCaptured: profile.frames, expectedReused: 0 },
    { stage: 'baseline-warm', timeline: base, expectedCaptured: 0, expectedReused: profile.frames },
    {
      stage: 'edit-1',
      timeline: edited[0],
      expectedCaptured: spanFrames(profile.frames),
      expectedReused: profile.frames - spanFrames(profile.frames),
    },
    {
      stage: 'edit-2',
      timeline: edited[1],
      expectedCaptured: spanFrames(profile.frames),
      expectedReused: profile.frames - spanFrames(profile.frames),
    },
    {
      stage: 'edit-3',
      timeline: edited[2],
      expectedCaptured: spanFrames(profile.frames),
      expectedReused: profile.frames - spanFrames(profile.frames),
    },
  ];
  const pairOrder = sample % 2 === 1 ? ['continuous', 'incremental'] : ['incremental', 'continuous'];
  data = {
    schemaVersion: 1,
    matrixVersion: 'static-state-paired-v1',
    sample,
    seed,
    profile: { ...profile, durationSeconds, quality: 'draft', workers: 1, titleFrameStarts: starts },
    environment: {
      browser,
      hyperframesVersion: JSON.parse(readFileSync(require.resolve('hyperframes/package.json'), 'utf8')).version,
      availableParallelism: availableParallelism(),
      captureMode: 'software via --no-browser-gpu',
      memoryScope:
        'sampled RSS sum of benchmark runner and recursive child processes using /proc parent IDs every 100ms',
    },
    pairOrder,
    measurements: [],
    pairs: {},
    completed: false,
  };
  writeCheckpoint(data);

  const warmupPath = join(root, 'render-warmup');
  writeTimeline(join(project, 'timeline.json'), base);
  const warmupSampler = startProcessTreeSampler(process.pid);
  const warmupStarted = performance.now();
  const warmup = await renderTimelineAsync(project, base, warmupPath, 'draft', {
    format: 'png-sequence',
    workers: 1,
    timeoutSeconds: 240,
    signal: controller.signal,
  });
  const warmupMemory = warmupSampler.stop();
  const warmupOutput = pngManifest(warmup.output);
  data.warmup = {
    lane: 'continuous',
    elapsedMs: performance.now() - warmupStarted,
    processTreePeakRssBytes: warmupMemory.peakBytes,
    processTreePeakProcessCount: warmupMemory.peakProcessCount,
    processTreeMemorySamples: warmupMemory.samples,
    pngCount: warmupOutput.count,
    sha256: warmupOutput.sha256,
  };
  writeCheckpoint(data);
  rmSync(warmupPath, { recursive: true, force: true });
  if (warmupOutput.count !== profile.frames) throw new Error(`Warmup returned ${warmupOutput.count} frames.`);

  for (const pair of pairs) {
    const measured = {};
    for (const lane of pairOrder) {
      controller.signal.throwIfAborted();
      const incremental = lane === 'incremental';
      const condition = `${pair.stage}-${lane}`;
      writeTimeline(join(project, 'timeline.json'), pair.timeline);
      const outputPath = join(root, `render-${condition}`);
      const sampler = startProcessTreeSampler(process.pid);
      const started = performance.now();
      try {
        const rendered = await renderTimelineAsync(project, pair.timeline, outputPath, 'draft', {
          format: 'png-sequence',
          workers: 1,
          timeoutSeconds: 240,
          signal: controller.signal,
          ...(incremental ? { incremental: 'auto' } : {}),
        });
        const elapsedMs = performance.now() - started;
        const memory = sampler.stop();
        const output = pngManifest(rendered.output);
        const row = {
          condition,
          stage: pair.stage,
          lane,
          elapsedMs,
          processTreePeakRssBytes: memory.peakBytes,
          processTreePeakProcessCount: memory.peakProcessCount,
          processTreeMemorySamples: memory.samples,
          pngCount: output.count,
          pngBytes: output.bytes,
          sha256: output.sha256,
          incremental: rendered.incremental,
        };
        data.measurements.push(row);
        measured[lane] = {
          sha256: output.sha256,
          pngCount: output.count,
          frameSha256s: output.frameSha256s,
          elapsedMs,
        };
        writeCheckpoint(data);
        console.log(JSON.stringify(row));
        rmSync(outputPath, { recursive: true, force: true });
        if (output.count !== profile.frames)
          throw new Error(`${condition} returned ${output.count} frames; expected ${profile.frames}.`);
        if (incremental) {
          if (
            rendered.incremental?.mode !== 'auto' ||
            rendered.incremental.capturedFrames !== pair.expectedCaptured ||
            rendered.incremental.reusedFrames !== pair.expectedReused
          )
            throw new Error(`${condition} cache counters are wrong: ${JSON.stringify(rendered.incremental)}`);
        }
      } catch (error) {
        const memory = sampler.stop();
        const row = {
          condition,
          stage: pair.stage,
          lane,
          elapsedMs: performance.now() - started,
          processTreePeakRssBytes: memory.peakBytes,
          processTreePeakProcessCount: memory.peakProcessCount,
          processTreeMemorySamples: memory.samples,
          failure: error.message,
        };
        data.measurements.push(row);
        data.failure = row;
        writeCheckpoint(data);
        throw error;
      }
    }
    const mismatchFrames = measured.continuous.frameSha256s.flatMap((digest, index) =>
      digest === measured.incremental.frameSha256s[index] ? [] : [index],
    );
    const outputMatches = measured.continuous.pngCount === measured.incremental.pngCount && mismatchFrames.length === 0;
    data.pairs[pair.stage] = {
      runOrder: pairOrder,
      continuous: measured.continuous,
      incremental: measured.incremental,
      outputMatches,
      mismatchFrames,
      deltaIncrementalMinusContinuousMs: measured.incremental.elapsedMs - measured.continuous.elapsedMs,
    };
    writeCheckpoint(data);
    if (!outputMatches) throw new Error(`${pair.stage} static-state output differs from its continuous pair.`);
  }
  const endToEndStages = ['baseline-cold', 'edit-1', 'edit-2', 'edit-3'];
  const continuousLaneMs = endToEndStages.reduce((sum, stage) => sum + data.pairs[stage].continuous.elapsedMs, 0);
  const incrementalLaneMs = endToEndStages.reduce((sum, stage) => sum + data.pairs[stage].incremental.elapsedMs, 0);
  data.endToEnd = {
    stages: endToEndStages,
    continuousLaneMs,
    incrementalLaneMs,
    deltaIncrementalMinusContinuousMs: incrementalLaneMs - continuousLaneMs,
    warmPairDeltaMs: data.pairs['baseline-warm'].deltaIncrementalMinusContinuousMs,
  };
  data.completed = true;
  writeCheckpoint(data);
} catch (error) {
  const failed = data ?? {
    sample,
    seed,
    profile: { name: profileName, ...profile },
    measurements: [],
    pairs: {},
    completed: false,
  };
  failed.completed = false;
  failed.failure = error.message;
  writeCheckpoint(failed);
  throw error;
} finally {
  process.removeListener('SIGINT', interrupt);
  process.removeListener('SIGTERM', interrupt);
  if (previousBrowser === undefined) delete process.env.HYPERFRAMES_BROWSER_PATH;
  else process.env.HYPERFRAMES_BROWSER_PATH = previousBrowser;
  if (previousCache === undefined) delete process.env.HYPERFRAMES_CACHE_DIR;
  else process.env.HYPERFRAMES_CACHE_DIR = previousCache;
  rmSync(root, { recursive: true, force: true });
}

function parseRate(value) {
  const [numerator, denominator] = value.split('/').map(Number);
  return { numerator, denominator };
}

function spanFrames(frameCount) {
  return Math.min(120, frameCount);
}

function readTimeline(project) {
  return JSON.parse(readFileSync(join(project, 'timeline.json'), 'utf8'));
}

function writeTimeline(path, timeline) {
  writeFileSync(path, `${JSON.stringify(timeline, null, 2)}\n`);
}

function pngManifest(directory) {
  const files = readdirSync(directory)
    .filter((name) => name.toLowerCase().endsWith('.png'))
    .sort();
  const digest = createHash('sha256');
  const frameSha256s = [];
  let bytes = 0;
  for (const name of files) {
    const frame = readFileSync(join(directory, name));
    bytes += frame.length;
    digest.update(frame);
    frameSha256s.push(createHash('sha256').update(frame).digest('hex'));
  }
  return { count: files.length, bytes, sha256: digest.digest('hex'), frameSha256s };
}

function startProcessTreeSampler(rootPid) {
  let peak = processTreeSnapshot(rootPid) ?? { bytes: 0, processCount: 0 };
  let samples = 1;
  const timer = setInterval(() => {
    const current = processTreeSnapshot(rootPid);
    if (current === undefined) return;
    samples += 1;
    if (current.bytes > peak.bytes) peak = current;
  }, 100);
  timer.unref();
  return {
    stop() {
      clearInterval(timer);
      const current = processTreeSnapshot(rootPid);
      if (current !== undefined) {
        samples += 1;
        if (current.bytes > peak.bytes) peak = current;
      }
      return { peakBytes: peak.bytes, peakProcessCount: peak.processCount, samples };
    },
  };
}

function processTreeSnapshot(rootPid) {
  if (process.platform !== 'linux') return undefined;
  const processInfo = new Map();
  for (const entry of readdirSync('/proc', { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^\d+$/.test(entry.name)) continue;
    try {
      const stat = readFileSync(`/proc/${entry.name}/stat`, 'utf8');
      const fields = stat
        .slice(stat.lastIndexOf(')') + 2)
        .trim()
        .split(/\s+/);
      processInfo.set(Number(entry.name), {
        parentPid: Number(fields[1]),
        rssBytes: Number(fields[21]) * 4096,
      });
    } catch {
      // A process can exit while the sampling table is read.
    }
  }
  const childrenByParent = new Map();
  for (const [pid, info] of processInfo) {
    const children = childrenByParent.get(info.parentPid) ?? [];
    children.push(pid);
    childrenByParent.set(info.parentPid, children);
  }
  let total = 0;
  const stack = [rootPid];
  const visited = new Set();
  while (stack.length) {
    const pid = stack.pop();
    if (visited.has(pid)) continue;
    visited.add(pid);
    const info = processInfo.get(pid);
    if (!info) continue;
    total += info.rssBytes;
    stack.push(...(childrenByParent.get(pid) ?? []));
  }
  return total ? { bytes: total, processCount: visited.size } : undefined;
}
