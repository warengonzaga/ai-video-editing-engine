import { createHash } from 'node:crypto';
import { copyFile, lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';

const STATIC_GROUP_SPAN_BATCH_SIZE = 3;

export async function captureIncremental(context, plan, store, control) {
  const startedAt = performance.now();
  const staging = await mkdtemp(join(dirname(context.outputPath), `.${basename(context.outputPath)}.incremental-`));
  const captureRoot = join(staging, 'capture');
  const stagedOutput = join(staging, 'output');
  await mkdir(captureRoot, { mode: 0o700 });
  let snapshotProject;
  const spanFrames = Array(plan.spans.length);
  let hits = 0;
  let misses = 0;
  let capturedFrames = 0;
  let reusedFrames = 0;
  let physicalExposures = 0;
  let expandedRepeatedFrames = 0;
  let cacheBytes = 0;
  const stageTimes = { cacheVerifyMs: 0, captureMs: 0, commitMs: 0, assemblyMs: 0 };
  try {
    snapshotProject = await createProjectSnapshot(context.projectPath, context.timeline, staging, control);
    await store.prune();
    const missesToCapture = [];
    for (const [spanIndex, span] of plan.spans.entries()) {
      control.assertActive();
      const lookupStarted = performance.now();
      const hit = context.mode === 'refresh' ? { hit: false, reason: 'refresh' } : await store.lookup(span);
      stageTimes.cacheVerifyMs += performance.now() - lookupStarted;
      if (hit.hit) {
        hits += 1;
        reusedFrames += hit.frameCount;
        spanFrames[spanIndex] = hit.files;
        cacheBytes += await sumFileSizes(hit.files);
        continue;
      }
      misses += 1;
      missesToCapture.push({ span, spanIndex });
    }

    const commitFrames = async (span, spanIndex, files) => {
      control.assertActive();
      if (files.length !== span.end - span.start)
        throw incrementalError('backend-mismatch', `Window ${span.start}–${span.end} returned ${files.length} frames.`);
      let committed;
      const commitStarted = performance.now();
      try {
        committed = await store.commit(span, files, {
          jobKey: plan.jobKey,
          fps: plan.fps,
          runtimeDigest: context.runtimeDigest,
        });
      } catch (error) {
        if (error.code === 'CACHE_INVALID_ENTRY')
          throw incrementalError('backend-mismatch', `Captured PNG validation failed: ${error.message}`);
        throw error;
      } finally {
        stageTimes.commitMs += performance.now() - commitStarted;
      }
      if (!committed.hit)
        throw incrementalError('backend-mismatch', `Could not verify captured window ${span.start}–${span.end}.`);
      spanFrames[spanIndex] = committed.files;
      capturedFrames += committed.frameCount;
      cacheBytes += await sumFileSizes(committed.files);
    };

    const consolidatedColdFill = isConsolidatedColdStaticFill(context, plan, hits, missesToCapture);
    if (context.captureStaticGroup && missesToCapture.length) {
      const groups = consolidatedColdFill
        ? [missesToCapture]
        : Array.from({ length: Math.ceil(missesToCapture.length / STATIC_GROUP_SPAN_BATCH_SIZE) }, (_, index) =>
            missesToCapture.slice(index * STATIC_GROUP_SPAN_BATCH_SIZE, (index + 1) * STATIC_GROUP_SPAN_BATCH_SIZE),
          );
      for (const [groupIndex, group] of groups.entries()) {
        control.assertActive();
        const captureStarted = performance.now();
        const capturedGroup = await context.captureStaticGroup(
          group.map(({ span }) => span),
          plan,
          snapshotProject,
          join(captureRoot, `static-${String(groupIndex).padStart(4, '0')}`),
          control,
        );
        stageTimes.captureMs += performance.now() - captureStarted;
        if (consolidatedColdFill) validateConsolidatedColdStaticCapture(capturedGroup, group, consolidatedColdFill);
        physicalExposures += capturedGroup.physicalExposures;
        expandedRepeatedFrames += capturedGroup.expandedRepeatedFrames;
        for (const { span, spanIndex } of group) {
          const files = capturedGroup.filesBySpan.get(span.key);
          if (!files)
            throw incrementalError('backend-mismatch', `Static capture omitted span ${span.start}–${span.end}.`);
          await commitFrames(span, spanIndex, files);
        }
      }
    } else {
      for (const { span, spanIndex } of missesToCapture) {
        const destination = join(captureRoot, `${String(spanIndex).padStart(4, '0')}`);
        const captureStarted = performance.now();
        const captured = await context.captureWindow(span, destination, snapshotProject);
        stageTimes.captureMs += performance.now() - captureStarted;
        physicalExposures += captured.files.length;
        await commitFrames(span, spanIndex, captured.files);
      }
    }
    const orderedFrames = spanFrames.flat();
    if (orderedFrames.length !== plan.frameCount)
      throw incrementalError(
        'backend-mismatch',
        `Assembled frame count ${orderedFrames.length} does not match ${plan.frameCount}.`,
      );
    control.assertActive();
    const assemblyStarted = performance.now();
    await mkdir(stagedOutput, { mode: 0o700 });
    for (let index = 0; index < orderedFrames.length; index++) {
      control.assertActive();
      const source = resolve(orderedFrames[index]);
      const info = await lstat(source);
      if (!info.isFile() || info.isSymbolicLink())
        throw incrementalError('backend-mismatch', 'A verified frame changed before assembly.');
      const data = await readFile(source);
      const filename = `frame_${String(index + 1).padStart(8, '0')}.png`;
      const destination = join(stagedOutput, filename);
      await copyFile(source, destination);
      if (sha256(data) !== sha256(await readFile(destination)))
        throw incrementalError('backend-mismatch', 'A frame changed during assembly.');
    }
    stageTimes.assemblyMs += performance.now() - assemblyStarted;
    return {
      stagedOutput,
      summary: {
        mode: context.mode,
        revision: plan.revision,
        jobKey: plan.jobKey,
        cacheHits: hits,
        cacheMisses: misses,
        capturedFrames,
        reusedFrames,
        logicalFramesRebuilt: capturedFrames,
        physicalExposures,
        expandedRepeatedFrames,
        bytes: cacheBytes,
        stageTimes: { ...stageTimes, totalMs: performance.now() - startedAt },
      },
    };
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
}

function isConsolidatedColdStaticFill(context, plan, hits, missesToCapture) {
  if (
    context.mode !== 'auto' ||
    !context.captureStaticGroup ||
    hits !== 0 ||
    missesToCapture.length !== plan.spans.length ||
    plan.spans.length <= 2 * STATIC_GROUP_SPAN_BATCH_SIZE ||
    plan.spans.length > 15 ||
    plan.frameCount > 1800
  )
    return undefined;

  const logicalFrames = plan.spans.reduce((total, span) => total + span.end - span.start, 0);
  if (logicalFrames !== plan.frameCount) return undefined;

  const representatives = new Map();
  for (const span of plan.spans) {
    if (!Array.isArray(span.staticRuns) || span.staticRuns.length === 0) return undefined;
    for (const run of span.staticRuns) {
      if (typeof run.stateKey !== 'string' || run.stateKey.length === 0 || !Array.isArray(run.visibleClips))
        return undefined;
      if (!representatives.has(run.stateKey)) representatives.set(run.stateKey, run);
    }
  }
  if (representatives.size === 0 || representatives.size > 4) return undefined;

  const representativeClipIds = new Set();
  for (const run of representatives.values()) {
    if (run.visibleClips.length > 1) return undefined;
    const occurrence = run.visibleClips[0];
    if (!occurrence) continue;
    if (
      !Number.isSafeInteger(occurrence.trackIndex) ||
      typeof occurrence.clipId !== 'string' ||
      occurrence.clipId.length === 0 ||
      typeof occurrence.visual?.text !== 'string'
    )
      return undefined;
    const clipIdentity = `${occurrence.trackIndex}\u0000${occurrence.clipId}`;
    if (representativeClipIds.has(clipIdentity)) return undefined;
    representativeClipIds.add(clipIdentity);
  }

  return {
    stateCount: representatives.size,
    logicalFrames,
    expandedRepeatedFrames: logicalFrames - representatives.size,
  };
}

function validateConsolidatedColdStaticCapture(capturedGroup, group, expected) {
  if (
    !(capturedGroup?.filesBySpan instanceof Map) ||
    capturedGroup.filesBySpan.size !== group.length ||
    !Number.isSafeInteger(capturedGroup.physicalExposures) ||
    capturedGroup.physicalExposures !== expected.stateCount ||
    capturedGroup.expandedRepeatedFrames !== expected.expandedRepeatedFrames
  )
    throw incrementalError(
      'backend-mismatch',
      'Consolidated static cold fill returned incomplete or unexpected exposure data.',
    );
  for (const { span } of group) {
    const files = capturedGroup.filesBySpan.get(span.key);
    if (!Array.isArray(files) || files.length !== span.end - span.start)
      throw incrementalError(
        'backend-mismatch',
        `Consolidated static cold fill omitted span ${span.start}–${span.end}.`,
      );
  }
}

async function createProjectSnapshot(sourcePath, timeline, staging, control) {
  const sourceRoot = resolve(sourcePath);
  const destinationRoot = join(staging, 'project');
  await mkdir(destinationRoot, { mode: 0o700 });
  for (const filename of ['meta.json', 'hyperframes.json']) {
    control.assertActive();
    const source = join(sourceRoot, filename);
    const info = await lstat(source);
    if (!info.isFile() || info.isSymbolicLink())
      throw incrementalError('unsupported-profile', `Project ${filename} is not a regular file.`);
    await copyFile(source, join(destinationRoot, filename));
  }
  const gsapSource = join(sourceRoot, 'assets', 'gsap.min.js');
  const gsapInfo = await lstat(gsapSource);
  if (!gsapInfo.isFile() || gsapInfo.isSymbolicLink())
    throw incrementalError('unsupported-profile', 'Project GSAP runtime is unavailable or unsafe.');
  await mkdir(join(destinationRoot, 'assets'), { mode: 0o700 });
  await copyFile(gsapSource, join(destinationRoot, 'assets', 'gsap.min.js'));
  for (const asset of timeline.assets) {
    control.assertActive();
    if (!timeline.tracks.some((track) => track.clips.some((clip) => clip.assetId === asset.id))) continue;
    if (!asset.path || asset.path.startsWith('/') || asset.path.includes('\\'))
      throw incrementalError('unsupported-profile', 'Project asset path is unsafe.');
    const segments = asset.path.split('/');
    const source = resolve(sourceRoot, ...segments);
    const relativeAssetPath = relative(sourceRoot, source);
    if (relativeAssetPath.startsWith('..') || isAbsolute(relativeAssetPath))
      throw incrementalError('unsupported-profile', 'Project asset path escapes the project root.');
    const sourceInfo = await lstat(source);
    if (!sourceInfo.isFile() || sourceInfo.isSymbolicLink())
      throw incrementalError('unsupported-profile', `Project asset ${asset.id} is not a regular file.`);
    const destination = join(destinationRoot, ...segments);
    await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
    await copyFile(source, destination);
  }
  await writeFile(join(destinationRoot, 'timeline.json'), `${JSON.stringify(timeline, null, 2)}\n`, {
    flag: 'wx',
    mode: 0o600,
  });
  return destinationRoot;
}

export async function discardIncrementalOutput(stagedOutput) {
  if (!stagedOutput) return;
  await rm(dirname(stagedOutput), { recursive: true, force: true });
}

export function incrementalError(code, message) {
  const error = new Error(message);
  error.incrementalCode = code;
  return error;
}

function sha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

async function sumFileSizes(paths) {
  let total = 0;
  for (const path of paths) total += (await lstat(path)).size;
  return total;
}
