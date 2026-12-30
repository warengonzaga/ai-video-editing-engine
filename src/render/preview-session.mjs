import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { editTimeline } from '../timeline/edit.mjs';
import { timelineFingerprint } from '../timeline/fingerprint.mjs';
import { captureTimelineStaticStates } from '../timeline/render.mjs';
import { planCapture } from './incremental-plan.mjs';
import { inspectIncrementalRuntime } from './incremental-runtime.mjs';
import { decodePngRgba } from './incremental-store.mjs';
import { createProjectSnapshot } from './project-snapshot.mjs';

const MAX_STATES = 4;
const MAX_FRAMES = 1800;
const MAX_BYTES = 64 * 1024 * 1024;
const MAX_IDLE_MS = 60_000;

/** Create an opt-in, in-memory static frame preview over an immutable project snapshot. */
export async function createPreviewSession(projectPath, timeline, options = {}) {
  if (typeof projectPath !== 'string' || !projectPath) throw new TypeError('projectPath must be a non-empty path.');
  if (!timeline || typeof timeline !== 'object') throw new TypeError('timeline must be an object.');
  const root = resolve(projectPath);
  let sourceTimeline = structuredClone(timeline);
  const scratch = await mkdtemp(join(tmpdir(), 'aivee-preview-session-'));
  let closed = false;
  let revision = timelineFingerprint(sourceTimeline);
  let plan;
  let runtime;
  let snapshotPath = join(scratch, 'snapshot');
  let stateBuffers = new Map();
  let bytes = 0;
  let captures = 0;
  let hits = 0;
  let tail = Promise.resolve();
  let idleTimer;
  let activeController;
  let closePromise;
  const assertOpen = () => {
    if (closed) throw new Error('Preview session is closed.');
  };
  const serialize = (fn) => {
    const next = tail.then(fn, fn);
    tail = next.catch(() => undefined);
    return next;
  };
  const touch = () => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      void close();
    }, MAX_IDLE_MS);
    idleTimer.unref?.();
  };
  const close = () => {
    if (closePromise) return closePromise;
    closed = true;
    activeController?.abort(new Error('Preview session closed.'));
    clearTimeout(idleTimer);
    closePromise = serialize(async () => {
      stateBuffers.clear();
      bytes = 0;
      await rm(scratch, { recursive: true, force: true });
    });
    return closePromise;
  };
  const buildPlan = (value, runtimeValue = runtime) => {
    const profile = { format: 'png-sequence', quality: 'draft', workers: 1 };
    const renderSpec = { ...profile, width: value.project.width, height: value.project.height, fps: value.project.fps };
    const candidate = planCapture({
      timeline: value,
      renderSpec,
      profile,
      dependencies: {
        environmentDigest: runtimeValue.runtimeDigest,
        assetDigests: runtimeValue.assetDigests,
        revision: timelineFingerprint(value),
      },
    });
    if (!candidate.eligible) throw fallbackError(candidate.reason);
    if (candidate.frameCount > MAX_FRAMES) throw fallbackError('frame-limit');
    const keys = new Set(candidate.staticRuns.map((run) => run.stateKey));
    if (keys.size > MAX_STATES) throw fallbackError('state-limit');
    for (const run of candidate.staticRuns)
      if (run.visibleClips.length > 1) throw fallbackError('multiple-visible-text-occurrences');
    return candidate;
  };
  const fingerprint = (value, expectedRuntime = runtime) => {
    const current = inspectIncrementalRuntime(
      root,
      value,
      {
        format: 'png-sequence',
        quality: 'draft',
        workers: 1,
        width: value.project.width,
        height: value.project.height,
        fps: value.project.fps,
      },
      { scratchRoot: tmpdir() },
    );
    if (!current.available) throw fallbackError(current.reason ?? 'runtime-unavailable');
    if (
      expectedRuntime &&
      (expectedRuntime.runtimeDigest !== current.runtimeDigest ||
        JSON.stringify(expectedRuntime.assetDigests) !== JSON.stringify(current.assetDigests))
    ) {
      stateBuffers.clear();
      bytes = 0;
      throw fallbackError('project-dependencies-changed');
    }
    return current;
  };
  try {
    await createProjectSnapshot(root, sourceTimeline, snapshotPath);
    runtime = inspectIncrementalRuntime(
      root,
      sourceTimeline,
      {
        format: 'png-sequence',
        quality: 'draft',
        workers: 1,
        width: sourceTimeline.project.width,
        height: sourceTimeline.project.height,
        fps: sourceTimeline.project.fps,
      },
      { scratchRoot: tmpdir() },
    );
    if (!runtime.available) throw fallbackError(runtime.reason ?? 'runtime-unavailable');
    plan = buildPlan(sourceTimeline);
    const stateKeys = new Set(plan.staticRuns.map((run) => run.stateKey));
    const captured = await captureTimelineStaticStates({
      timeline: sourceTimeline,
      spans: plan.spans,
      plan,
      snapshotProject: snapshotPath,
      destination: join(scratch, 'initial'),
      signal: requestSignal(options),
    });
    fingerprint(sourceTimeline, runtime);
    if (captured.physicalExposures !== stateKeys.size) throw fallbackError('incomplete-static-capture');
    for (const key of stateKeys) {
      const run = plan.staticRuns.find((item) => item.stateKey === key);
      const span = plan.spans.find((item) => item.start <= run.start && item.end >= run.end);
      const files = captured.filesBySpan.get(span?.key);
      const path = files?.[run.start - span.start];
      if (!path) throw fallbackError('incomplete-static-capture');
      const buffer = await readFile(path);
      const rgba = decodePngRgba(buffer);
      if (rgba.length !== sourceTimeline.project.width * sourceTimeline.project.height * 4)
        throw fallbackError('invalid-captured-png');
      if (bytes + buffer.length > MAX_BYTES) throw fallbackError('memory-limit');
      stateBuffers.set(key, Buffer.from(buffer));
      bytes += buffer.length;
      captures++;
    }
    await rm(join(scratch, 'initial'), { recursive: true, force: true });
  } catch (error) {
    await rm(scratch, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
  touch();

  return Object.freeze({
    async frame(frameIndex, request = {}) {
      return serialize(async () => {
        assertOpen();
        const controller = new AbortController();
        activeController = controller;
        const signal = combineSignal(controller.signal, requestSignal(request));
        try {
          if (!Number.isSafeInteger(frameIndex) || frameIndex < 0 || frameIndex >= plan.frameCount)
            throw new RangeError('frameIndex must be an in-range non-negative integer.');
          if (request.expectedRevision !== undefined && request.expectedRevision !== revision) throw staleRevision();
          signal?.throwIfAborted();
          const run = plan.staticRuns.find((item) => frameIndex >= item.start && frameIndex < item.end);
          const data = stateBuffers.get(run?.stateKey);
          if (!data) throw fallbackError('state-not-retained');
          fingerprint(sourceTimeline);
          signal?.throwIfAborted();
          hits++;
          touch();
          return {
            frameIndex,
            revision,
            width: sourceTimeline.project.width,
            height: sourceTimeline.project.height,
            sha256: createHash('sha256').update(data).digest('hex'),
            source: 'static-state',
            timing: { rendererLaunches: 0 },
            png: Buffer.from(data),
          };
        } finally {
          if (activeController === controller) activeController = undefined;
        }
      });
    },
    async update(operation, request = {}) {
      return serialize(async () => {
        assertOpen();
        const controller = new AbortController();
        activeController = controller;
        const signal = combineSignal(controller.signal, requestSignal(request));
        try {
          if (request.expectedRevision !== revision) throw staleRevision();
          signal?.throwIfAborted();
          if (
            operation?.type !== 'set-overlay' ||
            !operation.properties ||
            Object.keys(operation.properties).length !== 1 ||
            typeof operation.properties.text !== 'string'
          )
            throw new TypeError('Preview sessions only accept set-overlay operations with properties.text.');
          const nextTimeline = editTimeline(sourceTimeline, operation, { projectPath: root });
          const nextSnapshot = join(scratch, `snapshot-${timelineFingerprint(nextTimeline)}`);
          await createProjectSnapshot(root, nextTimeline, nextSnapshot);
          const nextRuntime = inspectIncrementalRuntime(
            root,
            nextTimeline,
            {
              format: 'png-sequence',
              quality: 'draft',
              workers: 1,
              width: nextTimeline.project.width,
              height: nextTimeline.project.height,
              fps: nextTimeline.project.fps,
            },
            { scratchRoot: tmpdir() },
          );
          if (!nextRuntime.available) throw fallbackError(nextRuntime.reason ?? 'runtime-unavailable');
          const nextPlan = buildPlan(nextTimeline, nextRuntime);
          signal?.throwIfAborted();
          const oldBuffers = stateBuffers;
          const nextBuffers = new Map();
          for (const run of nextPlan.staticRuns)
            if (oldBuffers.has(run.stateKey)) nextBuffers.set(run.stateKey, oldBuffers.get(run.stateKey));
          const missing = new Set(
            nextPlan.staticRuns.map((run) => run.stateKey).filter((key) => !nextBuffers.has(key)),
          );
          if (missing.size) {
            const reuseFiles = new Map();
            const reuseDir = join(scratch, `reuse-${timelineFingerprint(nextTimeline)}`);
            await mkdir(reuseDir, { recursive: true, mode: 0o700 });
            for (const [key, buffer] of nextBuffers) {
              const path = join(reuseDir, `${key}.png`);
              await writeFile(path, buffer, { flag: 'wx', mode: 0o600 });
              reuseFiles.set(key, path);
            }
            const spans = nextPlan.spans;
            const captured = await captureTimelineStaticStates({
              timeline: nextTimeline,
              spans,
              plan: nextPlan,
              snapshotProject: nextSnapshot,
              destination: join(scratch, `update-${timelineFingerprint(nextTimeline)}`),
              signal,
              reuseFiles,
            });
            signal?.throwIfAborted();
            for (const key of missing) {
              const run = nextPlan.staticRuns.find((item) => item.stateKey === key);
              const span = spans.find((item) => item.start <= run.start && item.end >= run.end);
              const path = captured.filesBySpan.get(span.key)?.[run.start - span.start];
              if (!path) throw fallbackError('incomplete-static-capture');
              const buffer = await readFile(path);
              decodePngRgba(buffer);
              nextBuffers.set(key, buffer);
            }
          }
          const nextBytes = [...nextBuffers.values()].reduce((sum, buffer) => sum + buffer.length, 0);
          if (nextBuffers.size > MAX_STATES || nextBytes > MAX_BYTES) throw fallbackError('memory-limit');
          fingerprint(nextTimeline, nextRuntime);
          signal?.throwIfAborted();
          stateBuffers = nextBuffers;
          bytes = nextBytes;
          sourceTimeline = nextTimeline;
          plan = nextPlan;
          runtime = nextRuntime;
          snapshotPath = nextSnapshot;
          revision = timelineFingerprint(nextTimeline);
          captures += missing.size;
          touch();
          return { revision, reusedStates: nextBuffers.size - missing.size, capturedStates: missing.size };
        } finally {
          if (activeController === controller) activeController = undefined;
        }
      });
    },
    status() {
      return { revision, cachedStates: stateBuffers.size, bytes, captures, hits, closed };
    },
    close,
  });
}

function fallbackError(reason) {
  const error = new Error(
    `Warm preview unavailable: ${reason}. Use previewTimelineAsync for a cold continuous preview.`,
  );
  error.code = 'PREVIEW_SESSION_UNAVAILABLE';
  error.reason = reason;
  return error;
}
function staleRevision() {
  const error = new Error('Preview session revision is stale.');
  error.code = 'STALE_PREVIEW_REVISION';
  return error;
}
function requestSignal(options = {}) {
  if (options.timeoutSeconds === undefined) return options.signal;
  if (
    typeof options.timeoutSeconds !== 'number' ||
    !Number.isFinite(options.timeoutSeconds) ||
    options.timeoutSeconds <= 0
  )
    throw new TypeError('timeoutSeconds must be greater than zero.');
  const timeout = AbortSignal.timeout(options.timeoutSeconds * 1000);
  return options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
}
function combineSignal(left, right) {
  return right ? AbortSignal.any([left, right]) : left;
}
