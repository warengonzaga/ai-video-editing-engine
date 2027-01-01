import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  cpSync,
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { mkdir as mkdirAsync, rename as renameAsync, rm } from 'node:fs/promises';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { hasFfmpegEncoder, hasFfmpegFilter, listFfmpegFilters } from '../media/ffmpeg-capabilities.mjs';
import { frameRateNumber } from '../media/frame-rate.mjs';
import { probeMedia, probeMediaAsync } from '../media/probe.mjs';
import { resolveAssetProxies, resolveAssetProxiesAsync } from '../project/assets.mjs';
import { readTimelineColorLuts } from '../project/color-luts.mjs';
import {
  resolveColorProfile,
  resolveEncoderArgs,
  resolveProfileEncoder,
  resolveRenderControlArgs,
  resolveRenderFormat,
  resolveVideoEncoder,
} from '../render/formats.mjs';
import { createRenderCheckpointFingerprint, renderProject, renderProjectAsync } from '../render/hyperframes.mjs';
import { captureIncremental, discardIncrementalOutput, incrementalError } from '../render/incremental-capture.mjs';
import { planCapture } from '../render/incremental-plan.mjs';
import { inspectIncrementalRuntime } from '../render/incremental-runtime.mjs';
import { openStore } from '../render/incremental-store.mjs';
import { runProcess } from '../render/process.mjs';
import { emitRenderProgress } from '../render/progress.mjs';
import { createTimelineRenderControl } from '../render/timeline-control.mjs';
import { createSceneCapture, readTrustedScenes, sceneCaptureRevision } from '../scene/capture.mjs';
import { sceneError } from '../scene/sources.mjs';
import { audioClipEffectRequirements, buildAudioClipEffectFilters } from './audio-effects.mjs';
import { masterAudioFile, masterAudioFileAsync, validateAudioMastering } from './audio-mastering.mjs';
import { buildAudioVolumeAutomation } from './audio-mix.mjs';
import { applyAudioTrackEffectProxies, applyAudioTrackEffectProxiesAsync } from './audio-track-effects.mjs';
import { blendModeStyle } from './blend-mode.mjs';
import { buildCaptionTextMarkup, CAPTION_HIGHLIGHT_SCRIPT, CAPTION_WORD_CSS } from './captions.mjs';
import { applyColorGradeProxies, applyColorGradeProxiesAsync } from './color-grade-render.mjs';
import { extractTimelineRangeForRender } from './edit.mjs';
import { timelineFingerprint } from './fingerprint.mjs';
import { assignRenderTrackIndices } from './layers.mjs';
import { visualMaskClipPath } from './mask.mjs';
import { prepareRangeAudioTimeline } from './range-audio.mjs';
import { applySidechainDuckingProxies, applySidechainDuckingProxiesAsync } from './sidechain-render.mjs';
import { resolveSourceFit } from './source-fit.mjs';
import { buildSpeedRampAudioAutomation, speedRampPtsExpression } from './speed-ramp.mjs';
import { timelineForRender } from './track-state.mjs';
import { transitionClipPath } from './transition.mjs';
import { validateTimeline } from './validate.mjs';

const escapeAttr = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char],
  );
const escapeCssString = (value) =>
  String(value).replace(/[\\"\n\r\f]/g, (char) => `\\${char.codePointAt(0).toString(16)} `);
const RENDER_TIMELINE_RANGE = Symbol('renderTimelineRange');
const RENDER_RANGE_VISUAL_CONTEXT = Symbol('renderRangeVisualContext');
const RENDER_RANGE_DIAGNOSTICS = Symbol('renderRangeDiagnostics');

function parseIncrementalMode(value) {
  if (value === undefined || value === 'off') return 'off';
  if (value === 'auto' || value === 'refresh') return value;
  throw new TypeError('incremental must be off, auto, or refresh.');
}

export function renderTimeline(projectPath, timeline, outputPath, quality = 'draft', options = {}) {
  const {
    [RENDER_TIMELINE_RANGE]: isRangeRender = false,
    [RENDER_RANGE_VISUAL_CONTEXT]: rangeVisualContext,
    [RENDER_RANGE_DIAGNOSTICS]: rangeDiagnostics,
    incremental,
    ...renderOptions
  } = options;
  if (parseIncrementalMode(incremental) !== 'off')
    throw new TypeError('Incremental timeline rendering requires renderTimelineAsync.');
  if (renderOptions.signal !== undefined || renderOptions.timeoutSeconds !== undefined) {
    throw new TypeError('Cancellation and render timeouts require renderTimelineAsync.');
  }
  if (renderOptions.onProgress !== undefined)
    throw new TypeError('Render progress callbacks require renderTimelineAsync.');
  return renderTimelineWith(
    projectPath,
    timeline,
    outputPath,
    quality,
    renderOptions,
    renderProject,
    undefined,
    undefined,
    isRangeRender,
    rangeVisualContext,
    rangeDiagnostics,
  );
}

export async function renderTimelineAsync(projectPath, timeline, outputPath, quality = 'draft', options = {}) {
  const {
    timeoutSeconds,
    signal,
    onProgress,
    [RENDER_TIMELINE_RANGE]: isRangeRender = false,
    [RENDER_RANGE_VISUAL_CONTEXT]: rangeVisualContext,
    [RENDER_RANGE_DIAGNOSTICS]: rangeDiagnostics,
    incremental,
    ...renderOptions
  } = options;
  if (onProgress !== undefined && typeof onProgress !== 'function')
    throw new TypeError('Render onProgress must be a function.');
  const renderControl = createTimelineRenderControl(signal, timeoutSeconds);
  let prepared;
  try {
    const incrementalMode = parseIncrementalMode(incremental);
    if (isRangeRender && incremental !== undefined)
      throw new TypeError('Incremental mode cannot be used with timeline range or preview APIs.');
    if (incrementalMode !== 'off' && renderOptions.resumeCheckpoint === true)
      throw new TypeError('Incremental rendering cannot be combined with v1 render checkpoints.');
    if (!['draft', 'standard', 'high'].includes(quality))
      throw new TypeError('Quality must be draft, standard, or high.');
    const { useProxies, trustedSceneDigests, ...formatOptions } = renderOptions;
    if (useProxies !== undefined && typeof useProxies !== 'boolean')
      throw new TypeError('useProxies must be a boolean.');
    resolveRenderControlArgs(formatOptions);
    const outputFormat = resolveRenderFormat(outputPath, formatOptions.format);
    validateTimeline(timeline);
    preflightOutputCapabilities(outputFormat, formatOptions);
    const renderTimeline = timelineForRender(timeline);
    const sceneRevision = sceneCaptureRevision(readTrustedScenes(projectPath, renderTimeline, trustedSceneDigests));
    const audioMastering = validateAudioMastering(renderTimeline);
    if (audioMastering && ['gif', 'png-sequence'].includes(outputFormat))
      throw new TypeError(`Timeline audioMastering cannot be used with ${outputFormat} output.`);
    if (
      ['gif', 'png-sequence'].includes(outputFormat) &&
      renderTimeline.tracks.some((track) => track.kind === 'audio' && track.clips.length > 0)
    )
      throw new TypeError(`${outputFormat} output cannot include audio clips.`);
    let incrementalFallback;
    if (incrementalMode !== 'off') {
      const outcome = await attemptIncrementalTimelineRender({
        projectPath,
        timeline,
        outputPath,
        quality,
        mode: incrementalMode,
        outputFormat,
        renderOptions: formatOptions,
        useProxies,
        renderControl,
        onProgress,
      });
      if (outcome.result) return outcome.result;
      incrementalFallback = outcome.fallback;
    }
    const colorLuts = readTimelineColorLuts(resolve(projectPath), timeline);
    const checkpointFingerprint =
      renderOptions.resumeCheckpoint === true
        ? await createRenderCheckpointFingerprint(
            projectPath,
            {
              timeline,
              sceneRevision,
              sceneRangeContext:
                sceneRevision && rangeVisualContext
                  ? [...rangeVisualContext.clips].filter(([, clip]) => clip.scene3d)
                  : undefined,
              sceneRangeLayers:
                sceneRevision && rangeVisualContext?.orderedLayers ? [...rangeVisualContext.orderedLayers] : undefined,
              quality,
              format: outputFormat,
              fps: timeline.project.fps,
              width: timeline.project.width,
              height: timeline.project.height,
              durationSeconds: timeline.project.durationSeconds,
              renderOptions: {
                ...formatOptions,
                useProxies,
                lowMemoryMode: renderOptions.lowMemoryMode ?? process.env.PRODUCER_LOW_MEMORY_MODE ?? 'default',
              },
            },
            { normalizeGeneratedAssetPaths: true },
          )
        : undefined;
    emitRenderProgress(onProgress, 'preprocessing', 'started');
    prepared = await prepareTimelineRenderAsync(
      projectPath,
      timeline,
      renderOptions,
      renderControl,
      onProgress,
      colorLuts,
    );
    prepared.checkpointFingerprint = checkpointFingerprint;
    prepared.sceneRevision = sceneRevision;
    emitRenderProgress(onProgress, 'preprocessing', 'completed');
    const rendered = await renderTimelineWith(
      projectPath,
      timeline,
      outputPath,
      quality,
      { ...renderOptions, ...(onProgress ? { onProgress } : {}), signal: renderControl.signal },
      renderProjectAsync,
      renderControl,
      prepared,
      isRangeRender,
      rangeVisualContext,
      rangeDiagnostics,
    );
    return incrementalFallback ? { ...rendered, incremental: incrementalFallback } : rendered;
  } finally {
    if (prepared) await cleanupTemporaryAssetsAsync(prepared.temporaryAssets);
    renderControl.dispose();
  }
}

async function attemptIncrementalTimelineRender({
  projectPath,
  timeline,
  outputPath,
  quality,
  mode,
  outputFormat,
  renderOptions,
  useProxies,
  renderControl,
}) {
  const profile = { format: outputFormat, quality, workers: renderOptions.workers };
  const renderSpec = {
    ...profile,
    width: timeline.project.width,
    height: timeline.project.height,
    fps: timeline.project.fps,
    durationSeconds: timeline.project.durationSeconds,
    backgroundColor: timeline.project.backgroundColor,
    sourceFit: timeline.project.sourceFit,
    useProxies: Boolean(useProxies),
    colorProfile: renderOptions.colorProfile,
    encoder: renderOptions.encoder,
    lowMemoryMode: renderOptions.lowMemoryMode,
  };
  const fallback = (reason, detail) => ({
    fallback: {
      mode: 'continuous',
      requestedMode: mode,
      reason,
      ...(detail ? { detail } : {}),
      cacheHits: 0,
      cacheMisses: 0,
      capturedFrames: 0,
      reusedFrames: 0,
      bytes: 0,
      stageTimes: {},
    },
  });

  const preliminary = planCapture({ timeline, renderSpec, profile });
  if (!preliminary.eligible) return fallback(mapIncrementalFallback(preliminary.reason), preliminary.reason);
  const runtime = inspectIncrementalRuntime(projectPath, timeline, renderSpec);
  if (!runtime.available) return fallback(mapIncrementalFallback(runtime.reason), runtime.reason);
  const revision = timelineFingerprint(timeline);
  const plan = planCapture({
    timeline,
    renderSpec,
    profile,
    dependencies: { environmentDigest: runtime.runtimeDigest, assetDigests: runtime.assetDigests, revision },
  });
  if (!plan.eligible) return fallback(mapIncrementalFallback(plan.reason), plan.reason);

  const root = resolve(projectPath);
  const timelinePath = join(root, 'timeline.json');
  if (!existsSync(timelinePath)) return fallback('unsupported-profile', 'project-timeline-not-saved');
  const savedTimeline = readFileSync(timelinePath, 'utf8');
  const expectedTimeline = `${JSON.stringify(timeline, null, 2)}\n`;
  if (savedTimeline !== expectedTimeline)
    throw new Error('Project already has a different timeline.json; use a new project to preserve prior edits.');

  const output = resolve(outputPath ?? join(root, 'renders', 'draft.png-sequence'));
  if (existsSync(output)) throw new Error(`Output already exists: ${output}`);
  await mkdirAsync(dirname(output), { recursive: true });
  const storeRoot = join(root, 'renders', '.aivee-cache', 'v1');
  let store;
  let stagedOutput;
  try {
    try {
      store = await openStore(storeRoot, undefined, renderControl.signal);
    } catch (error) {
      if (error.name === 'AbortError' || error.name === 'TimeoutError') throw error;
      return fallback('cache-unavailable', error.message);
    }
    const captured = await captureIncremental(
      {
        mode,
        projectPath: root,
        timeline,
        outputPath: output,
        runtimeDigest: runtime.runtimeDigest,
        captureStaticGroup: (spans, staticPlan, snapshotProject, destination, control) =>
          captureTimelineStaticStates({
            timeline,
            spans,
            plan: staticPlan,
            snapshotProject,
            destination,
            signal: control.signal,
          }),
        captureWindow: async (span, destination, snapshotProject) => {
          const start = (span.readStart * plan.fps.denominator) / plan.fps.numerator;
          const end = (span.readEnd * plan.fps.denominator) / plan.fps.numerator;
          const result = await renderTimelineRangeAsync(snapshotProject, timeline, start, end, destination, 'draft', {
            format: 'png-sequence',
            workers: 1,
            signal: renderControl.signal,
          });
          const files = readdirSync(result.output, { withFileTypes: true })
            .filter((entry) => entry.isFile() && !entry.isSymbolicLink() && entry.name.toLowerCase().endsWith('.png'))
            .map((entry) => join(result.output, entry.name))
            .sort();
          return { files };
        },
      },
      plan,
      store,
      renderControl,
    );
    stagedOutput = captured.stagedOutput;
    renderControl.assertActive();
    if (readFileSync(timelinePath, 'utf8') !== savedTimeline)
      throw incrementalError('inputs-changed', 'Project timeline changed during incremental rendering.');
    const finalRuntime = inspectIncrementalRuntime(root, timeline, renderSpec);
    if (
      !finalRuntime.available ||
      finalRuntime.runtimeDigest !== runtime.runtimeDigest ||
      JSON.stringify(finalRuntime.assetDigests) !== JSON.stringify(runtime.assetDigests)
    )
      throw incrementalError('inputs-changed', 'Incremental render inputs changed during capture.');
    if (existsSync(output)) throw new Error(`Output already exists: ${output}`);
    renderControl.assertActive();
    await renameAsync(stagedOutput, output);
    await discardIncrementalOutput(stagedOutput).catch(() => undefined);
    stagedOutput = undefined;
    const result = {
      project: root,
      output,
      format: 'png-sequence',
      durationSeconds: timeline.project.durationSeconds,
      width: timeline.project.width,
      height: timeline.project.height,
      frameRate: plan.fps.numerator / plan.fps.denominator,
      frameCount: plan.frameCount,
      incremental: { ...captured.summary, reason: undefined },
    };
    return { result };
  } catch (error) {
    if (stagedOutput) await discardIncrementalOutput(stagedOutput);
    const reason = error.incrementalCode;
    if (['unsupported-profile', 'unsafe-boundary', 'cache-unavailable', 'backend-mismatch'].includes(reason))
      return fallback(reason, error.message);
    throw error;
  } finally {
    await store?.close();
  }
}

/** Capture one PNG exposure for each unique certified static visual state, without touching the cache. */
export async function captureTimelineStaticStates({
  timeline,
  spans,
  plan,
  snapshotProject,
  destination,
  signal,
  reuseFiles = new Map(),
}) {
  const captureProject = join(destination, 'project');
  mkdirSync(destination, { recursive: true, mode: 0o700 });
  cpSync(snapshotProject, captureProject, { recursive: true, errorOnExist: true, force: false });

  const representatives = new Map();
  const retained = join(destination, 'retained');
  for (const [stateKey, sourcePath] of reuseFiles) {
    const target = join(retained, `${stateKey}.png`);
    mkdirSync(retained, { recursive: true, mode: 0o700 });
    cpSync(sourcePath, target, { errorOnExist: true, force: false });
    representatives.set(stateKey, { path: target });
  }
  for (const span of spans) {
    for (const run of span.staticRuns ?? []) {
      if (!representatives.has(run.stateKey)) representatives.set(run.stateKey, { run });
    }
  }
  if (!representatives.size)
    throw incrementalError('backend-mismatch', 'Static-state group contains no representative frames.');

  const frameSeconds = plan.fps.denominator / plan.fps.numerator;
  const states = [...representatives.entries()].filter(([, value]) => value.run);
  const captureTimeline = structuredClone(timeline);
  captureTimeline.project.durationSeconds = states.length * frameSeconds;
  captureTimeline.assets = [];
  captureTimeline.tracks = captureTimeline.tracks.map((track) => ({ ...track, clips: [] }));
  for (const [representativeIndex, [, entry]] of states.entries()) {
    const run = entry.run;
    signal?.throwIfAborted();
    for (const occurrence of run.visibleClips) {
      const sourceTrack = timeline.tracks[occurrence.trackIndex];
      const sourceClip = sourceTrack?.clips.find((clip) => clip.id === occurrence.clipId);
      if (!sourceClip || sourceClip.text === undefined)
        throw incrementalError('unsupported-profile', 'Static-state representative no longer resolves to text.');
      const targetTrack = captureTimeline.tracks[occurrence.trackIndex];
      targetTrack.clips.push({
        ...structuredClone(sourceClip),
        timelineStart: representativeIndex * frameSeconds,
        durationSeconds: frameSeconds,
      });
    }
  }

  const timelinePath = join(captureProject, 'timeline.json');
  writeFileSync(timelinePath, `${JSON.stringify(captureTimeline, null, 2)}\n`);
  const result = await renderTimelineAsync(
    captureProject,
    captureTimeline,
    join(destination, 'representatives'),
    'draft',
    { format: 'png-sequence', workers: 1, signal },
  );
  signal?.throwIfAborted();
  const representativeFiles = readdirSync(result.output, { withFileTypes: true })
    .filter((entry) => entry.isFile() && !entry.isSymbolicLink() && entry.name.toLowerCase().endsWith('.png'))
    .map((entry) => join(result.output, entry.name))
    .sort();
  if (representativeFiles.length !== states.length)
    throw incrementalError(
      'backend-mismatch',
      `Static capture returned ${representativeFiles.length} representatives; expected ${states.length}.`,
    );

  const stateIndex = new Map(states.map(([key], index) => [key, representativeFiles[index]]));
  for (const [key, entry] of representatives) if (entry.path) stateIndex.set(key, entry.path);
  const filesBySpan = new Map();
  let logicalFrames = 0;
  for (const span of spans) {
    const files = Array(span.end - span.start);
    for (const run of span.staticRuns ?? []) {
      const representativeFile = stateIndex.get(run.stateKey);
      if (representativeFile === undefined)
        throw incrementalError('backend-mismatch', `Missing representative for static state ${run.stateKey}.`);
      for (let frame = run.start; frame < run.end; frame++) files[frame - span.start] = representativeFile;
    }
    if (files.some((file) => !file))
      throw incrementalError(
        'backend-mismatch',
        `Static state expansion left a frame hole in ${span.start}–${span.end}.`,
      );
    logicalFrames += files.length;
    filesBySpan.set(span.key, files);
  }
  return {
    filesBySpan,
    physicalExposures: representativeFiles.length,
    expandedRepeatedFrames: logicalFrames - representatives.size,
  };
}

function mapIncrementalFallback(reason) {
  if (reason === 'unsafe-boundary' || reason === 'non-frame-aligned-duration') return 'unsafe-boundary';
  return 'unsupported-profile';
}

/** Render a selected project-time window without changing the source timeline. */
export function renderTimelineRange(
  projectPath,
  timeline,
  startSeconds,
  endSeconds,
  outputPath,
  quality = 'draft',
  options = {},
) {
  const {
    timeline: rangeTimeline,
    visualContext,
    rangeDiagnostics,
  } = buildRangeRenderTimeline(timeline, startSeconds, endSeconds);
  return renderTimeline(projectPath, rangeTimeline, outputPath, quality, {
    ...options,
    [RENDER_TIMELINE_RANGE]: true,
    [RENDER_RANGE_VISUAL_CONTEXT]: visualContext,
    [RENDER_RANGE_DIAGNOSTICS]: rangeDiagnostics,
  });
}

/** Async, cancellable counterpart to renderTimelineRange. */
export function renderTimelineRangeAsync(
  projectPath,
  timeline,
  startSeconds,
  endSeconds,
  outputPath,
  quality = 'draft',
  options = {},
) {
  const {
    timeline: rangeTimeline,
    visualContext,
    rangeDiagnostics,
  } = buildRangeRenderTimeline(timeline, startSeconds, endSeconds);
  return renderTimelineAsync(projectPath, rangeTimeline, outputPath, quality, {
    ...options,
    [RENDER_TIMELINE_RANGE]: true,
    [RENDER_RANGE_VISUAL_CONTEXT]: visualContext,
    [RENDER_RANGE_DIAGNOSTICS]: rangeDiagnostics,
  });
}

/** Render a headless draft preview using the same mixed timeline and trust checks as export. */
export function previewTimelineAsync(projectPath, timeline, startSeconds, endSeconds, outputPath, options = {}) {
  return renderTimelineRangeAsync(projectPath, timeline, startSeconds, endSeconds, outputPath, 'draft', options);
}

function buildRangeRenderTimeline(timeline, startSeconds, endSeconds) {
  validateTimeline(timeline);
  const extractedRange = extractTimelineRangeForRender(timeline, startSeconds, endSeconds);
  const { timeline: rangeTimeline, diagnostics: rangeDiagnostics } = prepareRangeAudioTimeline(
    timeline,
    extractedRange,
    startSeconds,
    endSeconds,
  );
  const visualContext = new Map();
  const orderedLayers = timeline.tracks.some((track) => track.clips.some((clip) => clip.scene3d))
    ? assignRenderTrackIndices(timelineForRender(timeline))
    : undefined;
  for (const track of timeline.tracks) {
    if (track.kind !== 'overlay') continue;
    const rangeTrack = rangeTimeline.tracks.find((candidate) => candidate.id === track.id);
    for (const clip of track.clips) {
      if (clip.scene3d) {
        visualContext.set(`${track.id}/${clip.id}`, clip);
        continue;
      }
      if (clip.text === undefined || !clip.wordTimings) continue;
      const overlapStart = Math.max(startSeconds, clip.timelineStart);
      const overlapEnd = Math.min(endSeconds, clip.timelineStart + clip.durationSeconds);
      if (overlapEnd <= overlapStart) continue;

      visualContext.set(`${track.id}/${clip.id}`, {
        ...structuredClone(clip),
        timelineStart: clip.timelineStart - startSeconds,
      });
      let rangeClip = rangeTrack.clips.find((candidate) => candidate.id === clip.id);
      if (!rangeClip) {
        rangeClip = {
          ...structuredClone(clip),
          timelineStart: overlapStart - startSeconds,
          durationSeconds: overlapEnd - overlapStart,
        };
        for (const field of ['keyframes', 'fadeInSeconds', 'fadeOutSeconds', 'transitionIn', 'transitionOut']) {
          delete rangeClip[field];
        }
        rangeTrack.clips.push(rangeClip);
      }
      delete rangeClip.wordTimings;
      delete rangeClip.wordHighlightColor;
      delete rangeClip.wordHighlightAnimation;
      rangeClip.text = clip.text;
    }
  }
  return { timeline: rangeTimeline, visualContext: { clips: visualContext, orderedLayers }, rangeDiagnostics };
}

function renderTimelineWith(
  projectPath,
  timeline,
  outputPath,
  quality,
  options,
  renderProjectFunction,
  renderControl,
  prepared,
  isRangeRender = false,
  rangeVisualContext,
  rangeDiagnostics,
) {
  const root = resolve(projectPath);
  if (options.useProxies !== undefined && typeof options.useProxies !== 'boolean')
    throw new TypeError('useProxies must be a boolean.');
  const { useProxies, onProgress, trustedSceneDigests, ...renderOptions } = options;
  validateTimeline(timeline);
  const renderTimeline = timelineForRender(timeline);
  const trustedScenes = readTrustedScenes(root, renderTimeline, trustedSceneDigests);
  const proxyRecords = prepared?.proxyRecords ?? (useProxies ? resolveAssetProxies(root, renderTimeline) : new Map());
  const metaPath = join(root, 'meta.json');
  if (!existsSync(metaPath)) throw new Error(`Not an Engine project: ${root}`);
  const originalMeta = readFileSync(metaPath);
  const meta = JSON.parse(originalMeta.toString('utf8'));
  for (const field of ['width', 'height'])
    if (Math.abs(meta[field] - timeline.project[field]) > 1e-6)
      throw new TypeError(`Timeline project ${field} must match the Engine project.`);
  if (Math.abs(frameRateNumber(meta.fps) - frameRateNumber(timeline.project.fps)) > 1e-9)
    throw new TypeError('Timeline project fps must match the Engine project.');
  const updateDuration = Math.abs(meta.durationSeconds - timeline.project.durationSeconds) > 1e-6;
  const temporaryMeta = updateDuration
    ? `${JSON.stringify({ ...meta, durationSeconds: timeline.project.durationSeconds }, null, 2)}\n`
    : undefined;
  const restoreProjectMeta = () => {
    if (temporaryMeta && !sceneCapture) writeFileAtomically(metaPath, originalMeta);
  };
  const format = resolveRenderFormat(outputPath, options.format);
  if (!prepared) preflightOutputCapabilities(format, renderOptions);
  const audioMastering = validateAudioMastering(renderTimeline);
  if (audioMastering && ['gif', 'png-sequence'].includes(format))
    throw new TypeError(`Timeline audioMastering cannot be used with ${format} output.`);
  if (
    ['gif', 'png-sequence'].includes(format) &&
    renderTimeline.tracks.some((track) => track.kind === 'audio' && track.clips.length > 0)
  )
    throw new TypeError(`${format} output cannot include audio clips.`);
  const assetPath = (relative) => {
    const absolute = resolve(root, relative);
    if (absolute !== root && !absolute.startsWith(`${root}${sep}`))
      throw new TypeError(`Asset escapes project: ${relative}`);
    if (!existsSync(absolute)) throw new Error(`Timeline asset does not exist: ${relative}`);
    return relative.split(sep).join('/');
  };
  for (const asset of timeline.assets) assetPath(asset.path);
  const temporaryAssets = prepared?.temporaryAssets ?? [];
  let deferTemporaryCleanup = false;
  let restoreProjectHtml = () => {};
  const restoreRenderHtml =
    isRangeRender ||
    renderTimeline.tracks.some((track) => track.clips.some((clip) => clip.colorGrade !== undefined)) ||
    (renderTimeline.audioMix?.sidechain?.length ?? 0) > 0;
  const sceneCapture = trustedScenes.scenes.size
    ? createSceneCapture(root, trustedScenes.scenes, trustedScenes.models)
    : undefined;
  const sceneRevision = sceneCaptureRevision(trustedScenes);
  if (prepared?.sceneRevision && JSON.stringify(prepared.sceneRevision) !== JSON.stringify(sceneRevision))
    throw sceneError('SCENE_SOURCE_CHANGED', 'Scene source changed during render preparation.');
  const assertSceneRevision = () => {
    const currentRevision = sceneCaptureRevision(readTrustedScenes(root, renderTimeline, trustedSceneDigests));
    if (JSON.stringify(currentRevision) !== JSON.stringify(prepared?.sceneRevision ?? sceneRevision))
      throw sceneError('SCENE_SOURCE_CHANGED', 'Scene source changed during render preparation.');
  };
  const cleanupTemporaryAssets = () => {
    for (const asset of temporaryAssets) rmSync(asset, { force: true });
  };
  try {
    renderControl?.assertActive();
    let renderSpec = prepared?.renderSpec;
    if (!renderSpec) {
      validateTimelineFfmpegRequirements(renderTimeline);
      const colorLuts = readTimelineColorLuts(root, timeline);
      const proxiedTimeline = applyPersistentVideoProxies(renderTimeline, proxyRecords);
      const gradedTimeline = applyColorGradeProxies(root, proxiedTimeline, colorLuts, temporaryAssets);
      const playbackTimeline = applyPlaybackRateProxies(
        root,
        alignOffsetAudioAssets(root, gradedTimeline, temporaryAssets),
        temporaryAssets,
      );
      const effectedTimeline = applyAudioTrackEffectProxies(root, playbackTimeline, temporaryAssets);
      renderSpec = applySidechainDuckingProxies(root, effectedTimeline, temporaryAssets);
    }
    const renderTrackIndices = assignRenderTrackIndices(renderSpec);
    const clips = renderSpec.tracks
      .flatMap((track) => track.clips.map((clip) => ({ track, clip })))
      .sort((a, b) => a.track.order - b.track.order || a.clip.timelineStart - b.clip.timelineStart);
    const usedVideoAssetIds = new Set(
      renderSpec.tracks.flatMap((track) => (track.kind === 'video' ? track.clips.map((clip) => clip.assetId) : [])),
    );
    const imagePreloads = renderSpec.assets
      .filter((asset) => asset.type === 'image' && usedVideoAssetIds.has(asset.id))
      .map((asset) => `<link rel="preload" as="image" href="${escapeAttr(assetPath(asset.path))}">`)
      .join('');
    const body = clips
      .map(({ track, clip }, clipIndex) => {
        const layerKey = `${track.id}/${clip.id}`;
        const renderTrackIndex = rangeVisualContext?.orderedLayers?.get(layerKey) ?? renderTrackIndices.get(layerKey);
        const animatedMask = clip.keyframes?.some((frame) => frame.properties.maskProgress !== undefined) ?? false;
        const maskStyle = clip.mask ? `clip-path:${visualMaskClipPath(clip.mask, animatedMask)};` : '';
        const wipe =
          clip.transitionIn?.type === 'wipe'
            ? clip.transitionIn
            : clip.transitionOut?.type === 'wipe'
              ? clip.transitionOut
              : undefined;
        const transitionStyle = wipe ? `clip-path:${transitionClipPath(wipe.direction)};` : '';
        const blendStyle = blendModeStyle(clip);
        const transitionData = `${clip.transitionIn ? ` data-transition-in="${escapeAttr(JSON.stringify(clip.transitionIn))}"` : ''}${clip.transitionOut ? ` data-transition-out="${escapeAttr(JSON.stringify(clip.transitionOut))}"` : ''}`;
        const effects = clip.keyframes?.some((frame) =>
          ['brightness', 'contrast', 'saturation', 'blurPixels', 'hueDegrees'].some(
            (property) => frame.properties[property] !== undefined,
          ),
        );
        const bubble = clip.bubble;
        const bubbleClass = bubble ? ` speech-bubble speech-bubble-${bubble.tailSide}` : '';
        const common = `id="${escapeAttr(clip.id)}" class="clip${track.kind === 'video' ? ' media-window' : ''}${effects ? ' visual-effects' : ''}${bubbleClass}" data-start="${clip.timelineStart}" data-duration="${clip.durationSeconds}" data-track-index="${renderTrackIndex}"${transitionData}${keyframeAttributes(clip)}`;
        if (track.kind === 'overlay') {
          if (clip.scene3d) {
            const original = rangeVisualContext?.clips.get(layerKey) ?? clip;
            const { id, wipe } = sceneCapture.addInstance(track, clip, original);
            const sceneWipeStyle = wipe ? `clip-path:${transitionClipPath(wipe.direction)};` : '';
            const offset = clip.compositionTimeOffsetSeconds ?? 0;
            return `<div id="${id}" class="clip${effects ? ' visual-effects' : ''}" data-composition-id="${id}" data-no-timeline data-start="${clip.timelineStart}" data-duration="${clip.durationSeconds}" data-track-index="${renderTrackIndex}" data-playback-start="${offset}"${keyframeAttributes(clip)} style="position:absolute;inset:0;width:100%;height:100%;${maskStyle}${sceneWipeStyle}${blendStyle}"><canvas width="${meta.width}" height="${meta.height}" style="display:block;width:100%;height:100%;opacity:var(--aivee-scene-opacity,1)"></canvas></div>`;
          }
          if (clip.text !== undefined) {
            const x = (clip.x ?? 0.08) * 100,
              y = (clip.y ?? 0.76) * 100;
            const width = (clip.width ?? 0.84) * 100,
              height = (clip.height ?? 0.16) * 100;
            const fontSize = clip.fontSize ?? 54;
            const color = escapeAttr(clip.color ?? '#ffffff');
            const backgroundColor = escapeAttr(clip.backgroundColor ?? 'transparent');
            const textAlign = clip.textAlign ?? 'center';
            const verticalAlign = clip.verticalAlign ?? 'center';
            const alignContent =
              verticalAlign === 'top' ? 'flex-start' : verticalAlign === 'bottom' ? 'flex-end' : 'center';
            const alignItems = clip.wordWrap ? 'center' : alignContent;
            const fontFamily = escapeAttr(clip.fontFamily ?? 'system-ui, sans-serif');
            const fontWeight = clip.fontWeight ?? 400;
            const lineHeight = clip.lineHeight ?? 1.15;
            const whiteSpace = clip.wordWrap === false ? 'pre' : 'pre-wrap';
            const paddingPixels = clip.paddingPixels ?? 0;
            const outline = clip.textOutline
              ? `-webkit-text-stroke:${clip.textOutline.widthPixels}px ${escapeAttr(clip.textOutline.color)};`
              : '';
            const shadow = clip.textShadow
              ? `text-shadow:${clip.textShadow.offsetXPixels}px ${clip.textShadow.offsetYPixels}px ${clip.textShadow.blurPixels}px ${escapeAttr(clip.textShadow.color)};`
              : '';
            const bubbleStyle = bubble
              ? `--bubble-tail-size:${bubble.tailSizePixels}px;--bubble-tail-position:${bubble.tailPosition * 100}%;--bubble-color:${backgroundColor};`
              : '';
            const caption = rangeVisualContext?.clips.get(layerKey) ?? clip;
            const textMarkup = buildCaptionTextMarkup(caption, textAlign);
            const highlightAttributes = caption.wordTimings
              ? ` data-word-base-color="${escapeAttr(caption.color ?? '#ffffff')}" data-word-highlight-color="${escapeAttr(caption.wordHighlightColor)}" data-word-highlight-animation="${escapeAttr(caption.wordHighlightAnimation ?? 'scale')}"`
              : '';
            const display = clip.wordsPerLine === undefined ? 'flex' : 'flex;flex-direction:column;row-gap:0.08em';
            const flexWrap = clip.wordsPerLine !== undefined ? 'nowrap' : clip.wordWrap ? 'wrap' : 'nowrap';
            const itemAlignment = clip.wordsPerLine !== undefined ? 'stretch' : alignItems;
            const bubbleContent = bubble
              ? `<span class="speech-bubble-content" style="display:block;position:relative;z-index:2;width:100%">${textMarkup}</span>`
              : textMarkup;
            const bubblePanel = bubble
              ? `<span class="speech-bubble-panel" style="position:absolute;inset:0;z-index:1;border-radius:${bubble.cornerRadiusPixels}px;background:${backgroundColor}"></span>`
              : '';
            return `<div ${common}${fadeAttributes(clip)}${highlightAttributes} role="text" aria-label="${escapeAttr(caption.text)}" style="position:absolute;display:${display};flex-wrap:${flexWrap};align-items:${itemAlignment};align-content:${alignContent};column-gap:${clip.wordWrap ? '0.25em' : '0'};justify-content:${textAlign === 'left' ? 'flex-start' : textAlign === 'right' ? 'flex-end' : 'center'};left:${x}%;top:${y}%;width:${width}%;height:${height}%;padding:${paddingPixels}px;font-family:${fontFamily};font-size:${fontSize}px;font-weight:${fontWeight};line-height:${lineHeight};color:${color};background:${bubble ? 'transparent' : backgroundColor};text-align:${textAlign};white-space:${whiteSpace};${bubbleStyle}${outline}${shadow}${maskStyle}${transitionStyle}${blendStyle}">${bubblePanel}${bubbleContent}</div>`;
          }
          const comp = assetPath(clip.composition);
          const compositionTimeOffset = clip.compositionTimeOffsetSeconds ?? 0;
          const compositionTimeOffsetAttribute =
            compositionTimeOffset > 0 ? ` data-playback-start="${compositionTimeOffset}"` : '';
          return `<div ${common}${fadeAttributes(clip)} data-composition-id="${escapeAttr(clip.id)}" data-composition-src="${escapeAttr(comp)}"${compositionTimeOffsetAttribute} style="position:absolute;left:0;top:0;width:100%;height:100%;${maskStyle}${transitionStyle}${blendStyle}"></div>`;
        }
        const asset = renderSpec.assets.find((item) => item.id === clip.assetId);
        const assetRelativePath = assetPath(asset.path);
        const src = escapeAttr(assetRelativePath);
        if (track.kind === 'audio') {
          const automation = escapeAttr(JSON.stringify(buildAudioVolumeAutomation(renderTimeline, track, clip)));
          return `<audio ${common} src="${src}" data-media-start="${clip.sourceIn}" data-volume-automation="${automation}"></audio>`;
        }
        const fit = resolveSourceFit(timeline.project, clip, meta.sourceFit);
        const x = Number.isFinite(clip.x) ? clip.x * 100 : 0;
        const y = Number.isFinite(clip.y) ? clip.y * 100 : 0;
        const width = Number.isFinite(clip.width) ? clip.width * 100 : 100;
        const height = Number.isFinite(clip.height) ? clip.height * 100 : 100;
        const objectPosition =
          'object-position:var(--engine-object-position-x,50%) var(--engine-object-position-y,50%)';
        const windowStyle = `position:absolute;left:${x}%;top:${y}%;width:${width}%;height:${height}%;overflow:hidden;${maskStyle}${transitionStyle}${blendStyle}`;
        if (asset.type === 'image') {
          const stillSource = escapeAttr(`url("${escapeCssString(assetRelativePath)}")`);
          const stillFit = fit === 'fill' ? '100% 100%' : fit;
          const stillCommon = common.replace('class="clip media-window', 'class="clip media-window still-window');
          return `<div ${stillCommon}${fadeAttributes(clip)} data-still-image="true" style="${windowStyle}--engine-still-source:${stillSource};--engine-still-fit:${stillFit};"></div>`;
        }
        const engineKeyframes =
          clip.keyframes === undefined ? '' : ` data-engine-keyframes="${escapeAttr(JSON.stringify(clip.keyframes))}"`;
        const engineFades = `${clip.fadeInSeconds !== undefined ? ` data-engine-fade-in-seconds="${clip.fadeInSeconds}"` : ''}${clip.fadeOutSeconds !== undefined ? ` data-engine-fade-out-seconds="${clip.fadeOutSeconds}"` : ''}`;
        const engineTransitions = `${clip.transitionIn ? ` data-engine-transition-in="${escapeAttr(JSON.stringify(clip.transitionIn))}"` : ''}${clip.transitionOut ? ` data-engine-transition-out="${escapeAttr(JSON.stringify(clip.transitionOut))}"` : ''}`;
        const regionEffectVideos = (clip.regionEffects ?? [])
          .map((effect, index) => {
            const effectId = `_aive-region-effect-${clipIndex}-${index}`;
            const mask = visualMaskClipPath(effect.mask);
            const pixelate = effect.type === 'pixelate';
            const mediaStyle = `position:absolute;inset:0;width:100%;height:100%;object-fit:${fit};${objectPosition};${pixelate ? '' : `filter:blur(${effect.blurPixels}px);`}`;
            const video = `<video id="${escapeAttr(effectId)}" src="${src}" muted playsinline data-start="${clip.timelineStart}" data-duration="${clip.durationSeconds}" data-track-index="${renderTrackIndex}" data-media-start="${clip.sourceIn}" data-has-audio="false" data-source-fit="${fit}" style="${mediaStyle}"></video>`;
            const output = pixelate
              ? renderPixelatedRegion(`_aive-pixelation-${clipIndex}-${index}`, effect.blockSizePixels, video)
              : video;
            return `<div class="region-effect-window" style="position:absolute;inset:0;overflow:hidden;clip-path:${mask};">${output}</div>`;
          })
          .join('');
        return `<div id="${escapeAttr(clip.id)}-window" class="engine-clip media-window${effects ? ' visual-effects' : ''}" data-engine-start="${clip.timelineStart}" data-engine-duration="${clip.durationSeconds}"${engineKeyframes}${engineFades}${engineTransitions} style="${windowStyle}"><video id="${escapeAttr(clip.id)}" src="${src}" muted playsinline data-start="${clip.timelineStart}" data-duration="${clip.durationSeconds}" data-track-index="${renderTrackIndex}" data-media-start="${clip.sourceIn}" data-has-audio="false" data-source-fit="${fit}" style="width:100%;height:100%;object-fit:${fit};${objectPosition}"></video>${regionEffectVideos}</div>`;
      })
      .join('\n');
    const rootBackground =
      timeline.project.backgroundColor === undefined ? '#000000' : (timeline.project.backgroundColor ?? 'transparent');
    const bubbleCss =
      '.speech-bubble{isolation:isolate;filter:drop-shadow(0 8px 16px #17223626)}.speech-bubble:after{content:"";position:absolute;width:var(--bubble-tail-size);height:var(--bubble-tail-size);background:var(--bubble-color);border-radius:2px;z-index:0}.speech-bubble-bottom:after{left:var(--bubble-tail-position);bottom:0;transform:translate(-50%,50%) rotate(45deg)}.speech-bubble-top:after{left:var(--bubble-tail-position);top:0;transform:translate(-50%,-50%) rotate(45deg)}.speech-bubble-left:after{left:0;top:var(--bubble-tail-position);transform:translate(-50%,-50%) rotate(45deg)}.speech-bubble-right:after{right:0;top:var(--bubble-tail-position);transform:translate(50%,-50%) rotate(45deg)}';
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=${meta.width},height=${meta.height}"><title>${escapeAttr(timeline.project.id)}</title><link rel="icon" href="data:,">${imagePreloads}<script src="assets/gsap.min.js"></script>${sceneCapture?.bundleTag ?? ''}<style>*{box-sizing:border-box}html,body,#root{margin:0;width:${meta.width}px;height:${meta.height}px;overflow:hidden;background:${escapeAttr(rootBackground)}}#root{position:relative;isolation:isolate}.engine-clip{visibility:hidden}${CAPTION_WORD_CSS}${bubbleCss}.media-window img,.media-window video{transform:scale(var(--engine-zoom,1));transform-origin:var(--engine-object-position-x,50%) var(--engine-object-position-y,50%)}.still-window:before{content:"";position:absolute;inset:0;background-image:var(--engine-still-source);background-repeat:no-repeat;background-size:var(--engine-still-fit);background-position:var(--engine-object-position-x,50%) var(--engine-object-position-y,50%);transform:scale(var(--engine-zoom,1));transform-origin:var(--engine-object-position-x,50%) var(--engine-object-position-y,50%)}.visual-effects{filter:brightness(var(--engine-brightness,1)) contrast(var(--engine-contrast,1)) saturate(var(--engine-saturation,1)) blur(var(--engine-blur,0px)) hue-rotate(var(--engine-hue,0deg))}</style></head><body><div id="root" data-composition-id="root" data-start="0" data-duration="${timeline.project.durationSeconds}" data-width="${meta.width}" data-height="${meta.height}">${body}</div><script>window.__timelines=window.__timelines||{};const timeline=gsap.timeline({paused:true});function visualProps(properties){const result={};for(const [key,value] of Object.entries(properties)){if(key==='x')result.left=(value*100)+'%';else if(key==='y')result.top=(value*100)+'%';else if(key==='width'||key==='height')result[key]=(value*100)+'%';else if(key==='rotationDegrees')result.rotation=value;else if(key==='zoom')result['--engine-zoom']=value;else if(key==='maskProgress')result['--engine-mask-progress']=value;else if(key==='objectPositionX')result['--engine-object-position-x']=(value*100)+'%';else if(key==='objectPositionY')result['--engine-object-position-y']=(value*100)+'%';else if(key==='brightness')result['--engine-brightness']=value;else if(key==='contrast')result['--engine-contrast']=value;else if(key==='saturation')result['--engine-saturation']=value;else if(key==='blurPixels')result['--engine-blur']=value+'px';else if(key==='hueDegrees')result['--engine-hue']=value+'deg';else result[key]=value}return result}function easeValue(ease){if(typeof ease==='string')return ease;const base=gsap.parseEase(ease.name),from=base(ease.from),to=base(ease.to);return progress=>(base(ease.from+(ease.to-ease.from)*progress)-from)/(to-from)}function addTransition(el,spec,edge,start,duration){if(!spec)return;const entering=edge==='in',from=entering?0:1,to=entering?1:0,offset=entering?start:start+duration-spec.durationSeconds,property=spec.type==='fade'?'opacity':'--engine-transition-progress';timeline.set(el,{[property]:from},offset).to(el,{[property]:to,duration:spec.durationSeconds,ease:'none'},offset)}for(const el of document.querySelectorAll('.clip,.engine-clip')){const engineClip=el.classList.contains('engine-clip'),start=Number(engineClip?el.dataset.engineStart:el.dataset.start),duration=Number(engineClip?el.dataset.engineDuration:el.dataset.duration),fadeIn=Number(engineClip?el.dataset.engineFadeInSeconds||0:el.dataset.fadeInSeconds||0),fadeOut=Number(engineClip?el.dataset.engineFadeOutSeconds||0:el.dataset.fadeOutSeconds||0);if(el instanceof HTMLAudioElement){const automation=JSON.parse(el.dataset.volumeAutomation||'[]');if(automation.length){timeline.set(el,{volume:automation[0].volume},automation[0].time);for(let i=1;i<automation.length;i++){const previous=automation[i-1],next=automation[i],span=next.time-previous.time;if(span>0)timeline.to(el,{volume:next.volume,duration:span,ease:'none'},previous.time)}}continue}const keyframes=JSON.parse(engineClip?el.dataset.engineKeyframes||'[]':el.dataset.keyframes||'[]');if(engineClip)timeline.set(el,{visibility:'visible'},start).set(el,{visibility:'hidden'},start+duration);if(keyframes.length){timeline.set(el,visualProps(keyframes[0].properties),start);const propertyTimes=Object.fromEntries(Object.keys(keyframes[0].properties).map(property=>[property,0]));for(let i=1;i<keyframes.length;i++){const next=keyframes[i];for(const [property,value] of Object.entries(next.properties)){const previousTime=propertyTimes[property]??0,span=next.time-previousTime;if(span>0)timeline.to(el,{...visualProps({[property]:value}),duration:span,ease:easeValue(next.eases?.[property]||next.ease||'none')},start+previousTime);else timeline.set(el,visualProps({[property]:value}),start+next.time);propertyTimes[property]=next.time}}}if(fadeIn>0||fadeOut>0){timeline.set(el,{opacity:fadeIn>0?0:1},start);if(fadeIn>0)timeline.to(el,{opacity:1,duration:fadeIn,ease:'none'},start);if(fadeOut>0)timeline.to(el,{opacity:0,duration:fadeOut,ease:'none'},start+duration-fadeOut)}${CAPTION_HIGHLIGHT_SCRIPT}const transitionIn=JSON.parse(engineClip?el.dataset.engineTransitionIn||'null':el.dataset.transitionIn||'null'),transitionOut=JSON.parse(engineClip?el.dataset.engineTransitionOut||'null':el.dataset.transitionOut||'null');addTransition(el,transitionIn,'in',start,duration);addTransition(el,transitionOut,'out',start,duration)}window.__timelines.root=timeline;</script>${sceneCapture?.script(meta.width, meta.height, undefined, timeline.project.fps) ?? ''}</body></html>`;
    const indexPath = join(root, 'index.html');
    const recordPath = join(root, 'timeline.json');
    const serializedTimeline = `${JSON.stringify(timeline, null, 2)}\n`;
    const recordExists = existsSync(recordPath);
    const indexExisted = existsSync(indexPath);
    const originalHtml = indexExisted ? readFileSync(indexPath) : undefined;
    restoreProjectHtml = () => {
      if (sceneCapture) {
        sceneCapture.dispose();
        return;
      }
      if (originalHtml) writeFileAtomically(indexPath, originalHtml);
      else if (existsSync(indexPath)) unlinkSync(indexPath);
    };
    let renderedOutput;
    if (!isRangeRender) {
      if (recordExists) {
        if (readFileSync(recordPath, 'utf8') !== serializedTimeline)
          throw new Error('Project already has a different timeline.json; use a new project to preserve prior edits.');
      } else {
        writeNewFileAtomically(recordPath, serializedTimeline);
      }
    }
    try {
      if (sceneCapture) {
        sceneCapture.write(html);
      } else {
        if (temporaryMeta) writeFileAtomically(metaPath, temporaryMeta);
        writeFileAtomically(indexPath, html);
      }
      const finishResultSync = (result) => {
        renderedOutput = result.output;
        const expectsAudio =
          format !== 'gif' && renderTimeline.tracks.some((track) => track.kind === 'audio' && track.clips.length > 0);
        if (format !== 'png-sequence') {
          const rendered = probeMedia(result.output);
          if (rendered.hasAudio !== expectsAudio)
            throw new Error(
              `Rendered audio stream ${rendered.hasAudio ? 'exists' : 'is missing'}, but the timeline ${expectsAudio ? 'contains' : 'has no'} audio clips.`,
            );
        }
        if (audioMastering) {
          const mastered = masterAudioFile(result.output, format, audioMastering, timeline.project.fps);
          result = {
            ...result,
            durationSeconds: mastered.durationSeconds,
            audioMastering: { ...audioMastering, mode: mastered.loudnessMode },
          };
        }
        return rangeDiagnostics ? { ...result, rangeDiagnostics } : result;
      };
      const finishResultAsync = async (result) => {
        renderedOutput = result.output;
        renderControl.assertActive();
        const expectsAudio =
          format !== 'gif' && renderTimeline.tracks.some((track) => track.kind === 'audio' && track.clips.length > 0);
        if (format !== 'png-sequence') {
          emitRenderProgress(onProgress, 'timeline-validation', 'started', { target: 'audio-streams' });
          const rendered = await probeMediaAsync(result.output, { signal: renderControl.signal });
          renderControl.assertActive();
          if (rendered.hasAudio !== expectsAudio)
            throw new Error(
              `Rendered audio stream ${rendered.hasAudio ? 'exists' : 'is missing'}, but the timeline ${expectsAudio ? 'contains' : 'has no'} audio clips.`,
            );
          emitRenderProgress(onProgress, 'timeline-validation', 'completed', { target: 'audio-streams' });
        } else {
          emitRenderProgress(onProgress, 'timeline-validation', 'skipped', {
            reason: 'png-sequence-has-no-audio-stream',
          });
        }
        if (audioMastering) {
          emitRenderProgress(onProgress, 'mastering', 'started', { target: 'audio' });
          const mastered = await masterAudioFileAsync(
            result.output,
            format,
            audioMastering,
            timeline.project.fps,
            renderControl.signal,
            onProgress,
          );
          renderControl.assertActive();
          emitRenderProgress(onProgress, 'mastering', 'completed', { target: 'audio' });
          result = {
            ...result,
            durationSeconds: mastered.durationSeconds,
            audioMastering: { ...audioMastering, mode: mastered.loudnessMode },
          };
        } else {
          emitRenderProgress(onProgress, 'mastering', 'skipped', { reason: 'audio-mastering-not-configured' });
        }
        return rangeDiagnostics ? { ...result, rangeDiagnostics } : result;
      };
      renderControl?.assertActive();
      const rendered = renderProjectFunction(
        root,
        outputPath,
        quality,
        {
          ...renderOptions,
          ...(onProgress ? { onProgress } : {}),
        },
        prepared?.checkpointFingerprint,
        sceneCapture
          ? {
              entry: sceneCapture.entry,
              durationSeconds: timeline.project.durationSeconds,
              beforeLaunch: assertSceneRevision,
            }
          : undefined,
      );
      if (rendered && typeof rendered.then === 'function') {
        deferTemporaryCleanup = true;
        return rendered
          .then((result) => {
            return finishResultAsync(result).finally(() => {
              if (restoreRenderHtml || sceneCapture) restoreProjectHtml();
              restoreProjectMeta();
            });
          })
          .catch(async (error) => {
            if (renderedOutput && existsSync(renderedOutput))
              await rm(renderedOutput, { recursive: true, force: true });
            if (!isRangeRender && !recordExists && existsSync(recordPath)) unlinkSync(recordPath);
            restoreProjectHtml();
            restoreProjectMeta();
            throw error;
          });
      }
      return finishResultSync(rendered);
    } catch (error) {
      if (renderedOutput && existsSync(renderedOutput)) rmSync(renderedOutput, { recursive: true, force: true });
      if (!isRangeRender && !recordExists && existsSync(recordPath)) unlinkSync(recordPath);
      restoreProjectHtml();
      restoreProjectMeta();
      throw error;
    }
  } finally {
    if (!deferTemporaryCleanup) {
      if (!renderControl) cleanupTemporaryAssets();
      if (restoreRenderHtml || sceneCapture) restoreProjectHtml();
      restoreProjectMeta();
    }
  }
}

// Each tile encodes the offsets back to its top-left in the red (x) and
// green (y) channels. Sample after fit, pan and zoom so tile size is in
// output pixels, including on the last partial tile.
function renderPixelatedRegion(id, blockSize, video) {
  const tile = `<svg xmlns="http://www.w3.org/2000/svg" width="${blockSize}" height="${blockSize}" color-interpolation="sRGB"><defs><linearGradient id="x" gradientUnits="userSpaceOnUse" x1="0.5" x2="${blockSize + 0.5}"><stop stop-color="#800000"/><stop offset="1" stop-color="#000"/></linearGradient><linearGradient id="y" gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="0.5" y2="${blockSize + 0.5}"><stop stop-color="#008000"/><stop offset="1" stop-color="#000"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#x)"/><rect width="100%" height="100%" fill="url(#y)" style="mix-blend-mode:screen"/></svg>`;
  // An anchor outside the visible source gets an opaque blur fallback.
  // Restore source alpha so this does not draw over letterbox pixels.
  const filter = `<filter id="${id}" x="0%" y="0%" width="100%" height="100%" color-interpolation-filters="sRGB"><feImage href="data:image/svg+xml,${encodeURIComponent(tile)}" x="0" y="0" width="${blockSize}" height="${blockSize}"/><feTile result="grid"/><feDisplacementMap in="SourceGraphic" in2="grid" scale="${blockSize * 2}" xChannelSelector="R" yChannelSelector="G" result="blocks"/><feGaussianBlur in="SourceGraphic" stdDeviation="${blockSize / 3}" result="blurred"/><feColorMatrix in="blurred" type="matrix" values="1 0 0 0 0 0 1 0 0 0 0 0 1 0 0 0 0 0 0 1" result="fallback"/><feComposite in="blocks" in2="fallback" operator="over"/><feComposite in2="SourceAlpha" operator="in"/></filter>`;
  return `<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs>${filter}</defs></svg><div style="position:absolute;inset:0;overflow:hidden;filter:url(#${id});">${video}</div>`;
}

async function prepareTimelineRenderAsync(projectPath, timeline, options, renderControl, onProgress, colorLuts) {
  const root = resolve(projectPath);
  if (options.useProxies !== undefined && typeof options.useProxies !== 'boolean')
    throw new TypeError('useProxies must be a boolean.');
  validateTimeline(timeline);
  const renderTimeline = timelineForRender(timeline);
  let proxyRecords;
  if (options.useProxies) {
    proxyRecords = await runProgressStage(onProgress, 'proxy-resolution', () =>
      resolveAssetProxiesAsync(root, renderTimeline, { signal: renderControl.signal }),
    );
  } else {
    emitRenderProgress(onProgress, 'proxy-resolution', 'skipped', { reason: 'proxies-disabled' });
    proxyRecords = new Map();
  }
  const temporaryAssets = [];
  try {
    renderControl.assertActive();
    validateTimelineFfmpegRequirements(renderTimeline);
    const proxiedTimeline = applyPersistentVideoProxies(renderTimeline, proxyRecords);
    const gradedTimeline = await applyColorGradeProxiesAsync(
      root,
      proxiedTimeline,
      colorLuts,
      temporaryAssets,
      renderControl,
    );
    const alignedTimeline = await runProgressStage(onProgress, 'audio-alignment', () =>
      alignOffsetAudioAssetsAsync(root, gradedTimeline, temporaryAssets, renderControl),
    );
    const playbackTimeline = await runProgressStage(onProgress, 'playback-processing', () =>
      applyPlaybackRateProxiesAsync(root, alignedTimeline, temporaryAssets, renderControl),
    );
    const effectedTimeline = await runProgressStage(onProgress, 'audio-effects', () =>
      applyAudioTrackEffectProxiesAsync(root, playbackTimeline, temporaryAssets, renderControl),
    );
    const renderSpec = await runProgressStage(onProgress, 'sidechain-processing', () =>
      applySidechainDuckingProxiesAsync(root, effectedTimeline, temporaryAssets, renderControl),
    );
    renderControl.assertActive();
    return { renderSpec, temporaryAssets, proxyRecords };
  } catch (error) {
    await cleanupTemporaryAssetsAsync(temporaryAssets);
    throw error;
  }
}

async function runProgressStage(onProgress, stage, operation) {
  emitRenderProgress(onProgress, stage, 'started');
  const result = await operation();
  emitRenderProgress(onProgress, stage, 'completed');
  return result;
}

async function cleanupTemporaryAssetsAsync(temporaryAssets) {
  await Promise.all(temporaryAssets.map((asset) => rm(asset, { force: true })));
}

function writeNewFileAtomically(path, content) {
  const temporaryPath = join(dirname(path), `.timeline-render-${randomUUID()}.tmp`);
  try {
    writeFileSync(temporaryPath, content, { flag: 'wx' });
    // Hard-link publication is atomic and refuses an existing timeline record.
    linkSync(temporaryPath, path);
  } finally {
    rmSync(temporaryPath, { force: true });
  }
}

function writeFileAtomically(path, content) {
  const temporaryPath = join(dirname(path), `.${basename(path)}.${randomUUID()}.tmp`);
  try {
    writeFileSync(temporaryPath, content, { flag: 'wx' });
    renameSync(temporaryPath, path);
  } finally {
    rmSync(temporaryPath, { force: true });
  }
}

async function alignOffsetAudioAssetsAsync(root, timeline, temporaryAssets, renderControl) {
  const next = structuredClone(timeline);
  const proxies = new Map();
  const startIndex = temporaryAssets.length;
  try {
    for (const track of next.tracks.filter((item) => item.kind === 'audio')) {
      for (const clip of track.clips) {
        const asset = next.assets.find((item) => item.id === clip.assetId);
        if (!['audio', 'video'].includes(asset?.type) || (asset.type === 'video' && !asset.hasAudio)) continue;
        const streamIndex = clip.audioStreamIndex ?? 0;
        const selectedStream = asset.audioStreams?.[streamIndex];
        const streamTiming = asset.streamTiming ?? {};
        const alignmentStart = asset.type === 'audio' ? 0 : (streamTiming.videoStartSeconds ?? 0);
        const audioStartSeconds =
          selectedStream?.startSeconds ?? (streamIndex === 0 ? streamTiming.audioStartSeconds : undefined) ?? 0;
        const videoDurationSeconds = streamTiming.videoDurationSeconds;
        const audioDurationSeconds =
          selectedStream?.durationSeconds ?? (streamIndex === 0 ? streamTiming.audioDurationSeconds : undefined);
        const startsMatch = Math.abs(alignmentStart - audioStartSeconds) <= 1e-6;
        const durationTolerance = Math.max(0.05, 1 / frameRateNumber(timeline.project.fps));
        const durationsMatch =
          asset.type === 'audio' ||
          !Number.isFinite(videoDurationSeconds) ||
          !Number.isFinite(audioDurationSeconds) ||
          Math.abs(videoDurationSeconds - audioDurationSeconds) <= durationTolerance;
        if (streamIndex === 0 && startsMatch && durationsMatch) {
          delete clip.audioStreamIndex;
          continue;
        }
        const proxyKey = `${asset.id}/${streamIndex}`;
        let proxy = proxies.get(proxyKey);
        if (!proxy) {
          renderControl.assertActive();
          const id =
            streamIndex === 0 ? `${asset.id}-aligned-audio` : `${asset.id}-audio-stream-${streamIndex}-aligned`;
          if (next.assets.some((item) => item.id === id))
            throw new TypeError(`Timeline already contains the reserved audio alignment asset id: ${id}`);
          const relativePath = `assets/${id}-${randomUUID()}.wav`;
          const absolutePath = join(root, ...relativePath.split('/'));
          const duration = asset.durationSeconds;
          if (!Number.isFinite(duration) || duration <= 0)
            throw new TypeError(`Asset ${asset.id} needs a known duration to align its offset audio stream.`);
          const filter = `asetpts=PTS-${alignmentStart}/TB,aresample=async=1:first_pts=0,apad=whole_dur=${duration},atrim=duration=${duration}`;
          temporaryAssets.push(absolutePath);
          await runTimelineFfmpeg(
            root,
            [
              '-copyts',
              '-i',
              join(root, ...asset.path.split('/')),
              '-map',
              `0:a:${streamIndex}`,
              '-vn',
              '-af',
              filter,
              '-c:a',
              'pcm_s16le',
              absolutePath,
            ],
            `Could not prepare audio stream ${streamIndex} for ${asset.id}`,
            renderControl,
          );
          proxy = { id, path: relativePath, type: 'audio', hasAudio: true, durationSeconds: duration };
          proxies.set(proxyKey, proxy);
          next.assets.push(proxy);
        }
        clip.assetId = proxy.id;
        delete clip.audioStreamIndex;
      }
    }
    validateTimeline(next);
    return next;
  } catch (error) {
    for (const asset of temporaryAssets.splice(startIndex)) rmSync(asset, { force: true });
    throw error;
  }
}

export function alignOffsetAudioAssets(root, timeline, temporaryAssets, renderControl) {
  const next = structuredClone(timeline);
  const proxies = new Map();
  try {
    for (const track of next.tracks.filter((item) => item.kind === 'audio')) {
      for (const clip of track.clips) {
        const asset = next.assets.find((item) => item.id === clip.assetId);
        if (!['audio', 'video'].includes(asset?.type) || (asset.type === 'video' && !asset.hasAudio)) continue;
        const streamIndex = clip.audioStreamIndex ?? 0;
        const selectedStream = asset.audioStreams?.[streamIndex];
        const streamTiming = asset.streamTiming ?? {};
        const alignmentStart = asset.type === 'audio' ? 0 : (streamTiming.videoStartSeconds ?? 0);
        const audioStartSeconds =
          selectedStream?.startSeconds ?? (streamIndex === 0 ? streamTiming.audioStartSeconds : undefined) ?? 0;
        const videoDurationSeconds = streamTiming.videoDurationSeconds;
        const audioDurationSeconds =
          selectedStream?.durationSeconds ?? (streamIndex === 0 ? streamTiming.audioDurationSeconds : undefined);
        const startsMatch = Math.abs(alignmentStart - audioStartSeconds) <= 1e-6;
        const durationTolerance = Math.max(0.05, 1 / frameRateNumber(timeline.project.fps));
        const durationsMatch =
          asset.type === 'audio' ||
          !Number.isFinite(videoDurationSeconds) ||
          !Number.isFinite(audioDurationSeconds) ||
          Math.abs(videoDurationSeconds - audioDurationSeconds) <= durationTolerance;
        if (streamIndex === 0 && startsMatch && durationsMatch) {
          delete clip.audioStreamIndex;
          continue;
        }
        const proxyKey = `${asset.id}/${streamIndex}`;
        let proxy = proxies.get(proxyKey);
        if (!proxy) {
          renderControl?.assertActive();
          const id =
            streamIndex === 0 ? `${asset.id}-aligned-audio` : `${asset.id}-audio-stream-${streamIndex}-aligned`;
          if (next.assets.some((item) => item.id === id))
            throw new TypeError(`Timeline already contains the reserved audio alignment asset id: ${id}`);
          const relativePath = `assets/${id}-${randomUUID()}.wav`;
          const absolutePath = join(root, ...relativePath.split('/'));
          const duration = asset.durationSeconds;
          if (!Number.isFinite(duration) || duration <= 0)
            throw new TypeError(`Asset ${asset.id} needs a known duration to align its offset audio stream.`);
          const filter = `asetpts=PTS-${alignmentStart}/TB,aresample=async=1:first_pts=0,apad=whole_dur=${duration},atrim=duration=${duration}`;
          temporaryAssets.push(absolutePath);
          const extraction = spawnSync(
            'ffmpeg',
            [
              '-nostdin',
              '-hide_banner',
              '-v',
              'error',
              '-y',
              '-copyts',
              '-i',
              join(root, ...asset.path.split('/')),
              '-map',
              `0:a:${streamIndex}`,
              '-vn',
              '-af',
              filter,
              '-c:a',
              'pcm_s16le',
              absolutePath,
            ],
            { encoding: 'utf8', windowsHide: true, ...(renderControl ? { timeout: renderControl.timeoutMs() } : {}) },
          );
          renderControl?.assertActive();
          if (extraction.error || extraction.status !== 0) {
            const error = renderControl?.processError(extraction.error);
            throw (
              error ??
              new Error(
                `Could not prepare audio stream ${streamIndex} for ${asset.id}: ${extraction.error?.message ?? extraction.stderr.trim()}`,
              )
            );
          }
          proxy = { id, path: relativePath, type: 'audio', hasAudio: true, durationSeconds: duration };
          proxies.set(proxyKey, proxy);
          next.assets.push(proxy);
        }
        clip.assetId = proxy.id;
        delete clip.audioStreamIndex;
      }
    }
    validateTimeline(next);
    return next;
  } catch (error) {
    for (const asset of temporaryAssets) rmSync(asset, { force: true });
    temporaryAssets.length = 0;
    throw error;
  }
}

function applyPersistentVideoProxies(timeline, proxyRecords) {
  if (proxyRecords.size === 0) return timeline;
  const next = structuredClone(timeline);
  const aliases = new Map();
  for (const track of next.tracks.filter((item) => item.kind === 'video')) {
    for (const clip of track.clips) {
      if (clip.videoStreamIndex !== undefined) continue;
      const proxy = proxyRecords.get(clip.assetId);
      if (!proxy) continue;
      let aliasId = aliases.get(clip.assetId);
      if (!aliasId) {
        const source = next.assets.find((asset) => asset.id === clip.assetId);
        const sourceMetadata = { ...source };
        delete sourceMetadata.proxies;
        aliasId = `proxy-${source.id}-${randomUUID().slice(0, 8)}`;
        aliases.set(clip.assetId, aliasId);
        next.assets.push({
          ...sourceMetadata,
          id: aliasId,
          path: proxy.path,
          width: proxy.width,
          height: proxy.height,
          frameRate: proxy.frameRate ?? source.frameRate,
          nominalFrameRate: proxy.nominalFrameRate ?? proxy.frameRate ?? source.nominalFrameRate,
          videoCodec: 'h264',
          hasAudio: false,
          audioCodec: null,
          sha256: proxy.sha256,
          sizeBytes: proxy.sizeBytes,
          streamTiming: {
            ...source.streamTiming,
            videoStartSeconds: proxy.streamTiming.videoStartSeconds,
            videoDurationSeconds: proxy.streamTiming.videoDurationSeconds,
            videoTimeBase: proxy.streamTiming.videoTimeBase,
            audioStartSeconds: null,
            audioDurationSeconds: null,
            audioTimeBase: null,
          },
        });
      }
      clip.assetId = aliasId;
    }
  }
  validateTimeline(next);
  return next;
}

function applyPlaybackRateProxies(root, timeline, temporaryAssets, renderControl) {
  const next = structuredClone(timeline);
  try {
    for (const track of next.tracks.filter((item) => item.kind === 'video' || item.kind === 'audio')) {
      for (const clip of track.clips) {
        const rate = clip.playbackRate ?? 1;
        const hasSpeedRamp = clip.speedRamp !== undefined;
        const reverse = clip.reverse === true;
        const isVideo = track.kind === 'video';
        const videoStreamIndex = isVideo ? clip.videoStreamIndex : undefined;
        const effectFilters = isVideo ? [] : buildAudioClipEffectFilters(clip.audioEffects);
        if (!hasSpeedRamp && rate === 1 && !reverse && effectFilters.length === 0 && videoStreamIndex === undefined)
          continue;
        renderControl?.assertActive();
        const source = next.assets.find((item) => item.id === clip.assetId);
        const operation = hasSpeedRamp
          ? 'ramp'
          : reverse
            ? 'reverse'
            : effectFilters.length
              ? 'effects'
              : videoStreamIndex !== undefined
                ? 'video-stream'
                : 'rate';
        const id = `${operation}-${track.id}-${clip.id}-${randomUUID().slice(0, 8)}`;
        if (next.assets.some((item) => item.id === id))
          throw new TypeError(`Timeline already contains the reserved playback proxy asset id: ${id}`);
        const extension = isVideo ? '.mp4' : '.wav';
        const relativePath = `assets/${id}-${randomUUID()}${extension}`;
        const absolutePath = join(root, ...relativePath.split('/'));
        const input = join(root, ...source.path.split('/'));
        let filters;
        if (hasSpeedRamp && isVideo) {
          filters = [
            '-vf',
            speedRampPtsExpression(clip.speedRamp),
            '-an',
            '-fps_mode',
            'vfr',
            '-c:v',
            'libx264',
            '-preset',
            'ultrafast',
            '-crf',
            '18',
            '-pix_fmt',
            'yuv420p',
          ];
        } else if (hasSpeedRamp) {
          const commandRelativePath = `assets/.${id}-${randomUUID()}.txt`;
          const commandAbsolutePath = join(root, ...commandRelativePath.split('/'));
          const automation = buildSpeedRampAudioAutomation(clip.speedRamp, commandRelativePath);
          writeFileSync(commandAbsolutePath, automation.commandContents, { flag: 'wx' });
          temporaryAssets.push(commandAbsolutePath);
          const audioFilter = `atrim=start=${clip.sourceIn}:end=${clip.sourceOut},asetpts=PTS-STARTPTS,${automation.filters},aresample=48000${effectFilters.length ? `,${effectFilters.join(',')}` : ''},apad=whole_dur=${clip.durationSeconds},atrim=duration=${clip.durationSeconds}`;
          filters = ['-af', audioFilter, '-vn', '-c:a', 'pcm_s16le'];
        } else {
          filters = isVideo
            ? [
                '-vf',
                `${reverse ? 'reverse,' : ''}setpts=(PTS-STARTPTS)/${rate}`,
                '-an',
                '-fps_mode',
                'vfr',
                '-c:v',
                'libx264',
                '-preset',
                'ultrafast',
                '-crf',
                '18',
                '-pix_fmt',
                'yuv420p',
              ]
            : [
                '-af',
                `atrim=start=${clip.sourceIn}:end=${clip.sourceOut},asetpts=PTS-STARTPTS,${reverse ? 'areverse,' : ''}${atempoFilter(rate)},aresample=48000${effectFilters.length ? `,${effectFilters.join(',')}` : ''}`,
                '-vn',
                '-c:a',
                'pcm_s16le',
              ];
        }
        temporaryAssets.push(absolutePath);
        const extraction = spawnSync(
          'ffmpeg',
          [
            '-nostdin',
            '-hide_banner',
            '-v',
            'error',
            '-y',
            ...(isVideo ? ['-ss', String(clip.sourceIn)] : []),
            '-i',
            input,
            ...(isVideo
              ? ['-t', String(clip.sourceOut - clip.sourceIn), '-map', `0:v:${videoStreamIndex ?? 0}`]
              : ['-map', `0:a:${clip.audioStreamIndex ?? 0}`]),
            ...filters,
            absolutePath,
          ],
          {
            encoding: 'utf8',
            windowsHide: true,
            cwd: root,
            ...(renderControl ? { timeout: renderControl.timeoutMs() } : {}),
          },
        );
        renderControl?.assertActive();
        if (extraction.error || extraction.status !== 0) {
          const error = renderControl?.processError(extraction.error);
          throw (
            error ??
            new Error(
              `Could not create playback proxy for clip ${clip.id}: ${extraction.error?.message ?? extraction.stderr.trim()}`,
            )
          );
        }
        next.assets.push({
          id,
          path: relativePath,
          type: isVideo ? 'video' : 'audio',
          hasAudio: !isVideo,
          durationSeconds: clip.durationSeconds,
        });
        clip.assetId = id;
        clip.sourceIn = 0;
        clip.sourceOut = clip.durationSeconds;
        delete clip.playbackRate;
        delete clip.speedRamp;
        delete clip.reverse;
        delete clip.videoStreamIndex;
        delete clip.audioEffects;
      }
    }
    validateTimeline(next);
    return next;
  } catch (error) {
    for (const asset of temporaryAssets) rmSync(asset, { force: true });
    temporaryAssets.length = 0;
    throw error;
  }
}

async function applyPlaybackRateProxiesAsync(root, timeline, temporaryAssets, renderControl) {
  const next = structuredClone(timeline);
  const startIndex = temporaryAssets.length;
  try {
    for (const track of next.tracks.filter((item) => item.kind === 'video' || item.kind === 'audio')) {
      for (const clip of track.clips) {
        const rate = clip.playbackRate ?? 1;
        const hasSpeedRamp = clip.speedRamp !== undefined;
        const reverse = clip.reverse === true;
        const isVideo = track.kind === 'video';
        const videoStreamIndex = isVideo ? clip.videoStreamIndex : undefined;
        const effectFilters = isVideo ? [] : buildAudioClipEffectFilters(clip.audioEffects);
        if (!hasSpeedRamp && rate === 1 && !reverse && effectFilters.length === 0 && videoStreamIndex === undefined)
          continue;
        renderControl.assertActive();
        const source = next.assets.find((item) => item.id === clip.assetId);
        const operation = hasSpeedRamp
          ? 'ramp'
          : reverse
            ? 'reverse'
            : effectFilters.length
              ? 'effects'
              : videoStreamIndex !== undefined
                ? 'video-stream'
                : 'rate';
        const id = `${operation}-${track.id}-${clip.id}-${randomUUID().slice(0, 8)}`;
        if (next.assets.some((item) => item.id === id))
          throw new TypeError(`Timeline already contains the reserved playback proxy asset id: ${id}`);
        const extension = isVideo ? '.mp4' : '.wav';
        const relativePath = `assets/${id}-${randomUUID()}${extension}`;
        const absolutePath = join(root, ...relativePath.split('/'));
        const input = join(root, ...source.path.split('/'));
        let filters;
        if (hasSpeedRamp && isVideo) {
          filters = [
            '-vf',
            speedRampPtsExpression(clip.speedRamp),
            '-an',
            '-fps_mode',
            'vfr',
            '-c:v',
            'libx264',
            '-preset',
            'ultrafast',
            '-crf',
            '18',
            '-pix_fmt',
            'yuv420p',
          ];
        } else if (hasSpeedRamp) {
          const commandRelativePath = `assets/.${id}-${randomUUID()}.txt`;
          const commandAbsolutePath = join(root, ...commandRelativePath.split('/'));
          const automation = buildSpeedRampAudioAutomation(clip.speedRamp, commandRelativePath);
          writeFileSync(commandAbsolutePath, automation.commandContents, { flag: 'wx' });
          temporaryAssets.push(commandAbsolutePath);
          const audioFilter = `atrim=start=${clip.sourceIn}:end=${clip.sourceOut},asetpts=PTS-STARTPTS,${automation.filters},aresample=48000${effectFilters.length ? `,${effectFilters.join(',')}` : ''},apad=whole_dur=${clip.durationSeconds},atrim=duration=${clip.durationSeconds}`;
          filters = ['-af', audioFilter, '-vn', '-c:a', 'pcm_s16le'];
        } else {
          filters = isVideo
            ? [
                '-vf',
                `${reverse ? 'reverse,' : ''}setpts=(PTS-STARTPTS)/${rate}`,
                '-an',
                '-fps_mode',
                'vfr',
                '-c:v',
                'libx264',
                '-preset',
                'ultrafast',
                '-crf',
                '18',
                '-pix_fmt',
                'yuv420p',
              ]
            : [
                '-af',
                `atrim=start=${clip.sourceIn}:end=${clip.sourceOut},asetpts=PTS-STARTPTS,${reverse ? 'areverse,' : ''}${atempoFilter(rate)},aresample=48000${effectFilters.length ? `,${effectFilters.join(',')}` : ''}`,
                '-vn',
                '-c:a',
                'pcm_s16le',
              ];
        }
        const args = [
          ...(isVideo ? ['-ss', String(clip.sourceIn)] : []),
          '-i',
          input,
          ...(isVideo
            ? ['-t', String(clip.sourceOut - clip.sourceIn), '-map', `0:v:${videoStreamIndex ?? 0}`]
            : ['-map', `0:a:${clip.audioStreamIndex ?? 0}`]),
          ...filters,
          absolutePath,
        ];
        temporaryAssets.push(absolutePath);
        await runTimelineFfmpeg(root, args, `Could not create playback proxy for clip ${clip.id}`, renderControl);
        next.assets.push({
          id,
          path: relativePath,
          type: isVideo ? 'video' : 'audio',
          hasAudio: !isVideo,
          durationSeconds: clip.durationSeconds,
        });
        clip.assetId = id;
        clip.sourceIn = 0;
        clip.sourceOut = clip.durationSeconds;
        delete clip.playbackRate;
        delete clip.speedRamp;
        delete clip.reverse;
        delete clip.videoStreamIndex;
        delete clip.audioEffects;
      }
    }
    validateTimeline(next);
    return next;
  } catch (error) {
    for (const asset of temporaryAssets.splice(startIndex)) rmSync(asset, { force: true });
    throw error;
  }
}

async function runTimelineFfmpeg(root, args, message, renderControl) {
  try {
    renderControl.assertActive();
    await runProcess('ffmpeg', ['-nostdin', '-hide_banner', '-v', 'error', '-y', ...args], {
      cwd: root,
      signal: renderControl.signal,
      stdio: 'capture',
    });
  } catch (error) {
    if (renderControl.signal.aborted) throw renderControl.signal.reason ?? error;
    throw new Error(`${message}: ${error.message}`, { cause: error });
  }
}

function validateTimelineFfmpegRequirements(timeline) {
  const requiredFilters = new Set();
  if (timeline.audioMix?.sidechain?.length) requiredFilters.add('sidechaincompress');
  if (timeline.audioMastering) {
    requiredFilters.add('loudnorm');
    if (timeline.audioMastering.equalizer?.length) requiredFilters.add('equalizer');
    if (timeline.audioMastering.limiter) requiredFilters.add('alimiter');
    if (timeline.audioMastering.channelLayout) requiredFilters.add('aresample');
  }
  for (const track of timeline.tracks) {
    if (track.kind !== 'video' && track.kind !== 'audio') continue;
    for (const clip of track.clips) {
      if (clip.reverse === true) requiredFilters.add(track.kind === 'video' ? 'reverse' : 'areverse');
      if (track.kind === 'audio') {
        for (const filter of audioClipEffectRequirements([...(clip.audioEffects ?? []), ...(track.audioEffects ?? [])]))
          requiredFilters.add(filter);
        if (clip.speedRamp) requiredFilters.add('rubberband');
      }
    }
  }
  if (requiredFilters.size === 0) return;
  const availableFilters = listFfmpegFilters();
  for (const filter of requiredFilters) {
    if (!availableFilters.has(filter)) {
      const feature =
        {
          rubberband: 'pitch-preserving audio speed ramps',
          afftdn: 'audio denoise',
          stereotools: 'audio stereo balance',
          equalizer: 'audio equalization',
          highpass: 'audio high-pass filtering',
          lowpass: 'audio low-pass filtering',
          acompressor: 'audio compression',
          sidechaincompress: 'signal-aware sidechain compression',
          loudnorm: 'audio loudness mastering',
          alimiter: 'audio peak limiting',
          aresample: 'audio output channel mapping',
          reverse: 'video reverse playback',
          areverse: 'audio reverse playback',
        }[filter] ?? 'the requested audio/video effect';
      throw new Error(`${feature} requires the FFmpeg ${filter} filter, but it is unavailable in the current build.`);
    }
  }
}

function preflightOutputCapabilities(format, options) {
  const encoderSettings = options.encoder ?? {};
  const videoEncoder = resolveVideoEncoder(format, encoderSettings);
  const colorProfile = resolveColorProfile(options.colorProfile, format);
  const finalEncoder = colorProfile ? resolveProfileEncoder(format, videoEncoder, colorProfile) : videoEncoder;
  if (finalEncoder.codec) hasFfmpegEncoder(finalEncoder.codec);
  if (colorProfile && !hasFfmpegFilter(colorProfile.requiredFilter)) {
    throw new Error(
      `The ${colorProfile.id} color profile requires an FFmpeg build with the ${colorProfile.requiredFilter} filter.`,
    );
  }
  resolveEncoderArgs(format, encoderSettings);
}

function atempoFilter(playbackRate) {
  const filters = [];
  let remaining = playbackRate;
  while (remaining > 2) {
    filters.push('atempo=2');
    remaining /= 2;
  }
  while (remaining < 0.5) {
    filters.push('atempo=0.5');
    remaining /= 0.5;
  }
  filters.push(`atempo=${remaining}`);
  return filters.join(',');
}

function fadeAttributes(clip) {
  return `${clip.fadeInSeconds !== undefined ? ` data-fade-in-seconds="${clip.fadeInSeconds}"` : ''}${clip.fadeOutSeconds !== undefined ? ` data-fade-out-seconds="${clip.fadeOutSeconds}"` : ''}`;
}

function keyframeAttributes(clip) {
  return clip.keyframes === undefined ? '' : ` data-keyframes="${escapeAttr(JSON.stringify(clip.keyframes))}"`;
}
