import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { editTimeline } from '../timeline/edit.mjs';
import { timelineFingerprint } from '../timeline/fingerprint.mjs';
import { captureTimelineStaticStates } from '../timeline/render.mjs';
import { planCapture } from './incremental-plan.mjs';
import { inspectIncrementalRuntime } from './incremental-runtime.mjs';
import { decodePngRgba } from './incremental-store.mjs';
import { createProjectSnapshot, projectSnapshotManifest } from './project-snapshot.mjs';

const MAX_STATES = 4;
const MAX_FRAMES = 1800;
const MAX_BYTES = 64 * 1024 * 1024;
const MAX_IDLE_MS = 60_000;

/** Create an opt-in, in-memory static frame preview over an immutable project snapshot. */
export async function createPreviewSession(projectPath, timeline, options = {}) {
  if (typeof projectPath !== 'string' || !projectPath) throw new TypeError('projectPath must be a non-empty path.');
  if (!timeline || typeof timeline !== 'object') throw new TypeError('timeline must be an object.');
  const initializationSignal = requestSignal(options);
  const idleTimeoutMs = options.idleTimeoutMs ?? MAX_IDLE_MS;
  if (!Number.isSafeInteger(idleTimeoutMs) || idleTimeoutMs < 1 || idleTimeoutMs > MAX_IDLE_MS)
    throw new RangeError(`idleTimeoutMs must be an integer from 1 to ${MAX_IDLE_MS}.`);
  const root = resolve(projectPath);
  let sourceTimeline = structuredClone(timeline);
  let revision = timelineFingerprint(sourceTimeline);
  const scratch = await mkdtemp(join(tmpdir(), 'aivee-preview-session-'));
  let closed = false;
  let plan;
  let runtime;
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
  const enqueue = (fn) => {
    clearTimeout(idleTimer);
    return serialize(async () => {
      try {
        return await fn();
      } finally {
        if (!closed) touch();
      }
    });
  };
  const touch = () => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      void close();
    }, idleTimeoutMs);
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
  let projectTimelineDigest;
  const fingerprint = async (value, expectedRuntime = runtime) => {
    const currentTimelineDigest = await readProjectTimelineDigest(root);
    if (projectTimelineDigest !== currentTimelineDigest) {
      stateBuffers.clear();
      bytes = 0;
      throw fallbackError('project-timeline-changed');
    }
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
    initializationSignal?.throwIfAborted();
    projectTimelineDigest = await readProjectTimelineDigest(root);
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
    const sourceManifest = await projectSnapshotManifest(root, sourceTimeline);
    const initialSnapshot = join(scratch, 'snapshot');
    await createProjectSnapshot(root, sourceTimeline, initialSnapshot, {
      assertActive: () => initializationSignal?.throwIfAborted(),
    });
    await verifySnapshot(root, sourceTimeline, initialSnapshot, sourceManifest, projectTimelineDigest);
    initializationSignal?.throwIfAborted();
    plan = buildPlan(sourceTimeline);
    const stateKeys = new Set(plan.staticRuns.map((run) => run.stateKey));
    const captured = await captureTimelineStaticStates({
      timeline: sourceTimeline,
      spans: plan.spans,
      plan,
      snapshotProject: initialSnapshot,
      destination: join(scratch, 'initial'),
      signal: initializationSignal,
    });
    await fingerprint(sourceTimeline, runtime);
    initializationSignal?.throwIfAborted();
    await verifySnapshot(root, sourceTimeline, initialSnapshot, sourceManifest, projectTimelineDigest);
    if (captured.physicalExposures !== stateKeys.size) throw fallbackError('incomplete-static-capture');
    for (const key of stateKeys) {
      const run = plan.staticRuns.find((item) => item.stateKey === key);
      const span = plan.spans.find((item) => item.start <= run.start && item.end >= run.end);
      const files = captured.filesBySpan.get(span?.key);
      const path = files?.[run.start - span.start];
      if (!path) throw fallbackError('incomplete-static-capture');
      const buffer = await readFile(path);
      verifyCapturedPng(buffer, sourceTimeline.project.width, sourceTimeline.project.height);
      if (bytes + buffer.length > MAX_BYTES) throw fallbackError('memory-limit');
      stateBuffers.set(key, Buffer.from(buffer));
      bytes += buffer.length;
      captures++;
    }
    await rm(join(scratch, 'initial'), { recursive: true, force: true });
    await rm(initialSnapshot, { recursive: true, force: true });
  } catch (error) {
    await rm(scratch, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
  touch();

  return Object.freeze({
    async frame(frameIndex, request = {}) {
      const requestAbort = requestSignal(request);
      return enqueue(async () => {
        assertOpen();
        const controller = new AbortController();
        activeController = controller;
        const signal = combineSignal(controller.signal, requestAbort);
        try {
          if (!Number.isSafeInteger(frameIndex) || frameIndex < 0 || frameIndex >= plan.frameCount)
            throw new RangeError('frameIndex must be an in-range non-negative integer.');
          if (request.expectedRevision !== undefined && request.expectedRevision !== revision) throw staleRevision();
          signal?.throwIfAborted();
          const run = plan.staticRuns.find((item) => frameIndex >= item.start && frameIndex < item.end);
          const data = stateBuffers.get(run?.stateKey);
          if (!data) throw fallbackError('state-not-retained');
          await fingerprint(sourceTimeline);
          signal?.throwIfAborted();
          hits++;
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
      const requestAbort = requestSignal(request);
      return enqueue(async () => {
        assertOpen();
        const controller = new AbortController();
        activeController = controller;
        const signal = combineSignal(controller.signal, requestAbort);
        try {
          if (request.expectedRevision !== revision) throw staleRevision();
          signal?.throwIfAborted();
          const currentRuntime = await fingerprint(sourceTimeline);
          if (
            operation?.type !== 'set-overlay' ||
            !operation.properties ||
            Object.keys(operation.properties).length !== 1 ||
            typeof operation.properties.text !== 'string'
          )
            throw new TypeError('Preview sessions only accept set-overlay operations with properties.text.');
          const nextTimeline = editTimeline(sourceTimeline, operation, { projectPath: root });
          const updateToken = randomUUID();
          const transaction = join(scratch, `update-${updateToken}`);
          const nextSnapshot = join(transaction, 'snapshot');
          try {
            const sourceManifest = await projectSnapshotManifest(root, nextTimeline);
            await createProjectSnapshot(root, nextTimeline, nextSnapshot, {
              assertActive: () => signal?.throwIfAborted(),
            });
            await verifySnapshot(root, nextTimeline, nextSnapshot, sourceManifest, projectTimelineDigest);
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
            await fingerprint(nextTimeline, currentRuntime);
            await fingerprint(nextTimeline, nextRuntime);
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
              const reuseDir = join(transaction, 'reuse');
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
                destination: join(transaction, 'capture'),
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
                verifyCapturedPng(buffer, nextTimeline.project.width, nextTimeline.project.height);
                nextBuffers.set(key, buffer);
              }
            }
            const nextBytes = [...nextBuffers.values()].reduce((sum, buffer) => sum + buffer.length, 0);
            if (nextBuffers.size > MAX_STATES || nextBytes > MAX_BYTES) throw fallbackError('memory-limit');
            await fingerprint(nextTimeline, nextRuntime);
            await verifySnapshot(root, nextTimeline, nextSnapshot, sourceManifest, projectTimelineDigest);
            signal?.throwIfAborted();
            stateBuffers = nextBuffers;
            bytes = nextBytes;
            sourceTimeline = nextTimeline;
            plan = nextPlan;
            runtime = nextRuntime;
            revision = timelineFingerprint(nextTimeline);
            captures += missing.size;
            return { revision, reusedStates: nextBuffers.size - missing.size, capturedStates: missing.size };
          } finally {
            await rm(transaction, { recursive: true, force: true });
          }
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
async function verifySnapshot(projectPath, timeline, snapshotPath, expectedManifest, expectedTimelineDigest) {
  const currentTimelineDigest = await readProjectTimelineDigest(projectPath);
  if (currentTimelineDigest !== expectedTimelineDigest) throw fallbackError('project-timeline-changed');
  const [sourceManifest, snapshotManifest, snapshotTimelineText] = await Promise.all([
    projectSnapshotManifest(projectPath, timeline),
    projectSnapshotManifest(snapshotPath, timeline),
    readFile(join(snapshotPath, 'timeline.json'), 'utf8'),
  ]);
  if (
    JSON.stringify(sourceManifest) !== JSON.stringify(expectedManifest) ||
    JSON.stringify(snapshotManifest) !== JSON.stringify(expectedManifest)
  )
    throw fallbackError('project-changed-during-snapshot');
  let snapshotTimeline;
  try {
    snapshotTimeline = JSON.parse(snapshotTimelineText);
  } catch {
    throw fallbackError('snapshot-timeline-invalid');
  }
  if (timelineFingerprint(snapshotTimeline) !== timelineFingerprint(timeline))
    throw fallbackError('snapshot-timeline-mismatch');
}
async function readProjectTimelineDigest(projectPath) {
  const path = join(projectPath, 'timeline.json');
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.isSymbolicLink()) return 'unsafe';
    return createHash('sha256')
      .update(await readFile(path))
      .digest('hex');
  } catch (error) {
    if (error.code === 'ENOENT') return 'missing';
    throw error;
  }
}
function verifyCapturedPng(buffer, width, height) {
  if (
    buffer.length < 24 ||
    !buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ||
    buffer.toString('ascii', 12, 16) !== 'IHDR' ||
    buffer.readUInt32BE(16) !== width ||
    buffer.readUInt32BE(20) !== height
  )
    throw fallbackError('invalid-captured-png-dimensions');
  const rgba = decodePngRgba(buffer);
  if (rgba.length !== width * height * 4) throw fallbackError('invalid-captured-png');
}
