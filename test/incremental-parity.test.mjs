import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { availableParallelism, cpus, tmpdir, totalmem } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createVideoProject } from '../src/index.mjs';
import { decodePngRgba } from '../src/render/incremental-store.mjs';
import { runProcess } from '../src/render/process.mjs';

const cliPath = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
const FRAME_COUNT = 9;
const require = createRequire(import.meta.url);
const hyperframesVersion = JSON.parse(readFileSync(require.resolve('hyperframes/package.json'), 'utf8')).version;
const timingPath =
  process.env.AIVEE_PARITY_TIMINGS_PATH ??
  new URL('../benchmarks/incremental-render/parity-timing-samples.json', import.meta.url).pathname;

test('independent PNG windows match the full project clock at 30 and 30000/1001 fps', {
  timeout: 180_000,
}, async (t) => {
  const browser = [
    process.env.HYPERFRAMES_BROWSER_PATH,
    process.env.CHROME_PATH,
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].find((candidate) => candidate && existsSync(candidate));
  if (!browser) return t.skip('A local Chromium browser is not installed.');

  const root = mkdtempSync(join(tmpdir(), 'aive-incremental-parity-'));
  const measurements = {
    schemaVersion: 1,
    head: process.env.GITHUB_SHA ?? 'local',
    testTimeoutMs: 180_000,
    childTimeoutMs: 90_000,
    cleanupAbortGuardMsBeforeTestTimeout: 5_000,
    environment: {
      browser,
      hyperframesVersion,
      platform: process.platform,
      release: process.release?.name,
      availableParallelism: availableParallelism(),
      logicalCpus: cpus().length,
      totalMemoryBytes: totalmem(),
      cachePath: join(root, '.hyperframes-cache'),
    },
    startedAt: new Date().toISOString(),
    stages: [],
    renders: [],
    outcome: 'running',
  };
  const persistMeasurements = () => {
    const temporaryPath = `${timingPath}.${process.pid}.tmp`;
    writeFileSync(temporaryPath, `${JSON.stringify(measurements, null, 2)}\n`);
    renameSync(temporaryPath, timingPath);
  };
  persistMeasurements();
  const priorBrowser = process.env.HYPERFRAMES_BROWSER_PATH;
  const priorCache = process.env.HYPERFRAMES_CACHE_DIR;
  const testStarted = performance.now();
  const aggregateController = new AbortController();
  const aggregateDeadline = setTimeout(() => {
    const error = new Error('The complete ten-render parity gate exceeded its unchanged 180-second budget.');
    error.name = 'TimeoutError';
    aggregateController.abort(error);
  }, measurements.testTimeoutMs - 5_000);
  process.env.HYPERFRAMES_BROWSER_PATH = browser;
  process.env.HYPERFRAMES_CACHE_DIR = join(root, '.hyperframes-cache');
  t.after(() => {
    if (measurements.outcome === 'running') {
      measurements.outcome = 'timed-out-or-interrupted';
      measurements.failure = 'Test ended before the aggregate completed; completed render records below remain valid.';
      measurements.completedAt = new Date().toISOString();
      measurements.aggregateElapsedMs = performance.now() - testStarted;
      persistMeasurements();
    }
    clearTimeout(aggregateDeadline);
    if (priorBrowser === undefined) delete process.env.HYPERFRAMES_BROWSER_PATH;
    else process.env.HYPERFRAMES_BROWSER_PATH = priorBrowser;
    if (priorCache === undefined) delete process.env.HYPERFRAMES_CACHE_DIR;
    else process.env.HYPERFRAMES_CACHE_DIR = priorCache;
    const cleanupStarted = performance.now();
    rmSync(root, { recursive: true, force: true });
    measurements.stages.push({ stage: 'fixture-cleanup', elapsedMs: performance.now() - cleanupStarted });
    persistMeasurements();
  });

  try {
    for (const [label, fps, numerator, denominator] of [
      ['30fps', 30, 30, 1],
      ['ntsc', '30000/1001', 30000, 1001],
    ]) {
      await t.test(label, async () => {
        const projectStarted = performance.now();
        const frameDuration = denominator / numerator;
        const duration = FRAME_COUNT * frameDuration;
        const project = createVideoProject(root, `parity-${label}`, {
          width: 320,
          height: 180,
          fps,
          durationSeconds: duration,
          backgroundColor: '#14283c',
        });
        measurements.stages.push({ stage: 'project-setup', label, elapsedMs: performance.now() - projectStarted });
        persistMeasurements();
        const timelinePath = join(project, 'timeline.json');
        const timeline = JSON.parse(readFileSync(timelinePath, 'utf8'));
        const track = timeline.tracks.find((entry) => entry.kind === 'overlay');
        track.clips.push({
          id: 'frame-clock-label',
          text: 'zero one two three four five six seven eight',
          wordTimings: Array.from({ length: FRAME_COUNT }, (_, frame) => ({
            text: ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight'][frame],
            start: frame * frameDuration,
            end: (frame + 1) * frameDuration,
          })),
          timelineStart: 0,
          durationSeconds: duration,
          x: 0.1,
          y: 0.35,
          width: 0.8,
          height: 0.3,
          fontSize: 30,
          color: '#ffffff',
          wordHighlightColor: '#00ff00',
        });
        writeFileSync(timelinePath, `${JSON.stringify(timeline, null, 2)}\n`);
        const optionsPath = join(root, `${label}-options.json`);
        writeFileSync(optionsPath, JSON.stringify({ format: 'png-sequence', workers: 1 }));

        const render = async (action, start, end, output) => {
          const args = [cliPath, 'timeline', action, project, timelinePath];
          if (action === 'render-range') args.push(String(start), String(end));
          args.push(output, 'draft', optionsPath);
          const started = performance.now();
          const controller = new AbortController();
          const deadline = setTimeout(() => {
            const error = new Error(`Parity child exceeded ${measurements.childTimeoutMs} ms.`);
            error.name = 'TimeoutError';
            controller.abort(error);
          }, measurements.childTimeoutMs);
          try {
            const result = await runProcess(process.execPath, args, {
              stdio: 'capture',
              signal: AbortSignal.any([controller.signal, aggregateController.signal]),
              env: process.env,
            });
            const elapsedMs = performance.now() - started;
            const jsonStart = result.stdout.lastIndexOf('\n{');
            assert.notEqual(jsonStart, -1, result.stdout);
            const rendered = /rendered in ([0-9.]+)s/.exec(result.stdout);
            const stages =
              /compile ([0-9.]+)s · extract ([0-9.]+)s · audio ([0-9.]+)s · probe ([0-9.]+)s · setup ([0-9.]+)s · capture ([0-9.]+)s · encode ([0-9.]+)s/.exec(
                result.stdout,
              );
            const record = {
              label,
              action,
              absoluteStartSeconds: start,
              absoluteEndSeconds: end,
              elapsedMs,
              rendererReportedSeconds: rendered ? Number(rendered[1]) : undefined,
              cliStartupAndShutdownMs: rendered ? elapsedMs - Number(rendered[1]) * 1000 : undefined,
              rendererStagesSeconds: stages
                ? {
                    compile: Number(stages[1]),
                    extract: Number(stages[2]),
                    audio: Number(stages[3]),
                    probe: Number(stages[4]),
                    setup: Number(stages[5]),
                    capture: Number(stages[6]),
                    encode: Number(stages[7]),
                  }
                : undefined,
              browserRoute: /software gpu/i.test(result.stdout) ? 'software-gpu' : 'not-reported',
              output: JSON.parse(result.stdout.slice(jsonStart + 1)).output,
            };
            measurements.renders.push(record);
            persistMeasurements();
            return JSON.parse(result.stdout.slice(jsonStart + 1));
          } catch (error) {
            const failure = aggregateController.signal.aborted ? 'aggregate-timeout' : 'child-failed';
            measurements.renders.push({
              label,
              action,
              elapsedMs: performance.now() - started,
              failure,
              error: error.message,
            });
            measurements.outcome = failure;
            persistMeasurements();
            throw error;
          } finally {
            clearTimeout(deadline);
          }
        };
        const fullDir = join(root, `${label}-full`);
        const fullResult = await render('render', undefined, undefined, fullDir);
        const fullFrames = pngFiles(fullResult.output);
        assert.equal(fullFrames.length, FRAME_COUNT, `${label} full capture must have exactly N frames`);

        for (const frame of [0, 4, FRAME_COUNT - 1]) {
          const start = frame * frameDuration;
          const end = (frame + 1) * frameDuration;
          const output = join(root, `${label}-single-${frame}`);
          const rangeResult = await render('render-range', start, end, output);
          const frames = pngFiles(rangeResult.output);
          assert.equal(frames.length, 1, `${label} single-frame window ${frame} must produce one frame`);
          assertFrameEqualMeasured(
            fullFrames[frame],
            frames[0],
            `${label} absolute frame ${frame}`,
            measurements,
            persistMeasurements,
          );
        }
        assert.notEqual(
          createHash('sha256').update(fullFrames[0]).digest('hex'),
          createHash('sha256').update(fullFrames[4]).digest('hex'),
          `${label} clock fixture must visibly change between frame 0 and 4`,
        );
        assert.notEqual(
          createHash('sha256').update(fullFrames[4]).digest('hex'),
          createHash('sha256').update(fullFrames[8]).digest('hex'),
          `${label} clock fixture must visibly change between frame 4 and 8`,
        );

        const startFrame = 2;
        const endFrame = 7;
        const rangeResult = await render(
          'render-range',
          startFrame * frameDuration,
          endFrame * frameDuration,
          join(root, `${label}-middle-window`),
        );
        const middleFrames = pngFiles(rangeResult.output);
        assert.equal(middleFrames.length, endFrame - startFrame, `${label} middle window frame count`);
        middleFrames.forEach((frame, offset) => {
          assertFrameEqualMeasured(
            fullFrames[startFrame + offset],
            frame,
            `${label} window frame ${startFrame + offset}`,
            measurements,
            persistMeasurements,
          );
        });
      });
    }
    if (aggregateController.signal.aborted) {
      measurements.outcome = 'aggregate-timeout';
      measurements.failure = aggregateController.signal.reason.message;
      measurements.completedAt = new Date().toISOString();
      measurements.aggregateElapsedMs = performance.now() - testStarted;
      persistMeasurements();
      throw aggregateController.signal.reason;
    }
    measurements.outcome = 'passed';
    measurements.completedAt = new Date().toISOString();
    measurements.elapsedMs = measurements.renders.reduce((sum, entry) => sum + (entry.elapsedMs ?? 0), 0);
    persistMeasurements();
  } catch (error) {
    if (measurements.outcome === 'running') measurements.outcome = 'failed';
    measurements.failure = error.message;
    measurements.completedAt = new Date().toISOString();
    persistMeasurements();
    throw error;
  }
});

function pngFiles(directory) {
  return readdirSync(directory)
    .filter((name) => name.endsWith('.png'))
    .sort()
    .map((name) => readFileSync(join(directory, name)));
}

function assertFrameEqualMeasured(full, window, label, measurements, persistMeasurements) {
  const started = performance.now();
  try {
    assert.equal(
      createHash('sha256').update(window).digest('hex'),
      createHash('sha256').update(full).digest('hex'),
      `${label} PNG bytes must match the same full-project frame`,
    );
    assert.deepEqual(decodePngRgba(window), decodePngRgba(full), `${label} decoded RGBA pixels`);
  } finally {
    measurements.stages.push({ stage: 'png-byte-rgba-compare', label, elapsedMs: performance.now() - started });
    persistMeasurements();
  }
}
