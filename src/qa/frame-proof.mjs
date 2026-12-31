import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, cp, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashFileSync } from '../files.mjs';
import { frameRateNumber, normalizeFrameRate } from '../media/frame-rate.mjs';
import { frameToSeconds } from '../media/frame-time.mjs';
import { fingerprintRenderProject } from '../render/checkpoints.mjs';
import { FRAME_PROOF_BROWSER_ENV, FRAME_PROOF_LIMITS } from '../render/frame-proof-limits.mjs';
import { runProcess } from '../render/process.mjs';
import { readTrustedScenes, sceneCaptureRevision } from '../scene/capture.mjs';
import { renderTimelineAsync, renderTimelineRangeAsync } from '../timeline/render.mjs';
import { validateTimeline } from '../timeline/validate.mjs';
import { evaluateSceneCamera, validateSceneCamera } from './scene-camera.mjs';
import { evaluateSceneContacts, validateSceneContacts } from './scene-contacts.mjs';
import { sampleSceneFrames } from './scene-sampling.mjs';
import { evaluateSceneSubjects, validateSceneSubjects } from './scene-subjects.mjs';

const require = createRequire(import.meta.url);
const EXCLUDED = new Set(['.git', '.aive-checkpoints', '.hyperframes', 'node_modules', 'renders']);
const PROFILE = { quality: 'draft', format: 'png-sequence', workers: 1, lowMemoryMode: false, useProxies: false };

/**
 * Capture local visual evidence from an isolated copy of an Engine project.
 * Optional scene reports attach revision-bound geometry and decoded output-pixel diagnostics.
 */
export async function createFrameProof(projectPath, timeline, outputPath, options, { before, signal } = {}) {
  const settings = proofSettings(timeline, options);
  if (settings.sceneCamera) {
    const occurrence = timeline.tracks
      .find(({ id }) => id === settings.sceneCamera.trackId)
      ?.clips.find(({ id }) => id === settings.sceneCamera.clipId);
    const trusted = readTrustedScenes(projectPath, timeline, settings.trustedSceneDigests);
    const descriptor = trusted.scenes.get(occurrence.scene3d.source).descriptor;
    const control = descriptor.controls?.find(({ kind }) => kind === 'camera');
    const pathKeys =
      control && Object.hasOwn(control.defaults, 'path')
        ? (occurrence.scene3d.keyframes?.camera?.path ?? [])
        : undefined;
    validateSceneCamera(timeline, settings.sceneCamera, pathKeys);
  }
  const beforeOptions = { ...options };
  delete beforeOptions.sceneContacts;
  delete beforeOptions.sceneCamera;
  delete beforeOptions.sceneSubjects;
  const baseline = before === undefined ? undefined : proofSettings(before, beforeOptions);
  if (baseline) {
    if (baseline.fps !== settings.fps || baseline.width !== settings.width || baseline.height !== settings.height)
      throw new TypeError('Before and after must have the same canvas and frame rate.');
  }
  const project = await realpath(projectPath);
  const output = join(await realpath(dirname(resolve(outputPath))), basename(resolve(outputPath)));
  const inside = relative(project, output);
  if (inside === '' || (!isAbsolute(inside) && inside !== '..' && !inside.startsWith(`..${sep}`)))
    throw new TypeError('Frame proof output must be outside the source project.');
  try {
    await lstat(output);
    throw new Error(`Output already exists: ${output}`);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  const control = AbortSignal.timeout(FRAME_PROOF_LIMITS.timeoutSeconds * 1000);
  const deadline = signal ? AbortSignal.any([signal, control]) : control;
  const runtime = await readRuntime(deadline);
  const work = await mkdtemp(join(tmpdir(), 'aivee-proof-'));
  const snapshot = join(work, 'project');
  const artifacts = join(work, 'artifacts');
  try {
    await cp(project, snapshot, {
      recursive: true,
      mode: constants.COPYFILE_FICLONE,
      filter: async (source) => {
        deadline.throwIfAborted();
        const path = relative(project, source);
        if (path && (EXCLUDED.has(path.split(sep).at(-1)) || path.split(sep).at(-1).startsWith('aivee-capture.tmp-')))
          return false;
        const info = await lstat(source);
        if (!info.isDirectory() && !info.isFile()) throw new Error(`Unsupported proof project entry: ${path}`);
        return true;
      },
    });
    // The supplied timeline defines this proof, independent of the project's saved timeline.
    await rm(join(snapshot, 'timeline.json'), { force: true });
    const projectSha256 = await fingerprintRenderProject(snapshot, { kind: 'frame-proof-input-v1' });
    await mkdir(artifacts);
    const sceneRevisionBeforeCapture =
      settings.sceneContacts || settings.sceneCamera || settings.sceneSubjects
        ? sceneCaptureRevision(readTrustedScenes(snapshot, timeline, settings.trustedSceneDigests))
        : undefined;
    const afterResult = await captureRevision('after', timeline, snapshot, work, settings, deadline);
    if (settings.sceneContacts || settings.sceneCamera || settings.sceneSubjects) {
      const beforeRevision = sceneCaptureRevision(readTrustedScenes(snapshot, timeline, settings.trustedSceneDigests));
      if (JSON.stringify(sceneRevisionBeforeCapture) !== JSON.stringify(beforeRevision))
        throw new Error(
          'SCENE_SOURCE_CHANGED: scene sources, models, or occurrence overrides changed during frame proof capture.',
        );
      const contactRequest = settings.sceneContacts;
      const cameraRequest = settings.sceneCamera;
      const subjectRequest = settings.sceneSubjects;
      const requests = [contactRequest, cameraRequest, subjectRequest].filter(Boolean);
      if (requests.some((request) => request.trackId !== requests[0].trackId || request.clipId !== requests[0].clipId))
        throw new TypeError(
          'sceneContacts, sceneCamera and sceneSubjects must select the same scene occurrence in v1.',
        );
      const selectedTrackId = requests[0].trackId;
      const selectedClipId = requests[0].clipId;
      const selectedTrack = timeline.tracks.find(({ id }) => id === selectedTrackId);
      const selectedClip = selectedTrack.clips.find(({ id }) => id === selectedClipId);
      const trusted = readTrustedScenes(snapshot, timeline, settings.trustedSceneDigests);
      const scene = trusted.scenes.get(selectedClip.scene3d.source);
      const cameraControl = scene.descriptor.controls?.find(({ kind }) => kind === 'camera');
      const pathKeys =
        cameraControl && Object.hasOwn(cameraControl.defaults, 'path')
          ? (selectedClip.scene3d.keyframes?.camera?.path ?? [])
          : undefined;
      const cameraValidation = cameraRequest && validateSceneCamera(timeline, cameraRequest, pathKeys);
      const contactFrames = contactRequest
        ? [
            ...new Set(
              contactRequest.contacts.flatMap(({ startFrame, endFrameExclusive }) =>
                Array.from({ length: endFrameExclusive - startFrame }, (_, index) => startFrame + index),
              ),
            ),
          ]
        : [];
      const cameraFrames = cameraRequest
        ? Array.from(
            { length: cameraRequest.endFrameExclusive - cameraRequest.startFrame },
            (_, index) => cameraRequest.startFrame + index,
          )
        : [];
      const subjectValidation = subjectRequest && validateSceneSubjects(timeline, subjectRequest, settings.frames);
      const subjectFrames = subjectValidation?.frames ?? [];
      if (cameraRequest) {
        const lastCutBefore = cameraValidation.cuts.filter((frame) => frame < cameraRequest.startFrame).at(-1);
        const occurrenceFirst = cameraValidation.occurrenceStart;
        const contextStart = Math.max(occurrenceFirst, lastCutBefore ?? occurrenceFirst, cameraRequest.startFrame - 3);
        for (let frame = contextStart; frame < cameraRequest.startFrame; frame++) cameraFrames.push(frame);
      }
      const projectFrames = [...new Set([...contactFrames, ...cameraFrames, ...subjectFrames])].sort(
        (left, right) => left - right,
      );
      if (projectFrames.length > 303)
        throw new TypeError(
          'Combined scene proof sampling supports at most 300 requested frames plus three camera context frames.',
        );
      const replayFrames = settings.replayFrames.filter((frame) => projectFrames.includes(frame));
      const landmarks = [];
      for (const item of [contactRequest, subjectRequest].filter(Boolean).flatMap((request) => request.landmarks)) {
        const previous = landmarks.find((candidate) => candidate.id === item.id);
        if (previous && JSON.stringify(previous) !== JSON.stringify(item))
          throw new TypeError(`Scene proof landmark "${item.id}" has conflicting definitions.`);
        if (!previous) landmarks.push(item);
      }
      if (landmarks.length > 32) throw new TypeError('Combined scene proof sampling supports at most 32 landmarks.');
      const { samples, geometryReplays } = await sampleSceneFrames(snapshot, timeline, {
        trackId: selectedTrackId,
        clipId: selectedClipId,
        projectFrames,
        landmarks,
        blockers: contactRequest?.blockers ?? [],
        trustedSceneDigests: settings.trustedSceneDigests,
        signal: deadline,
        replayFrames,
      });
      const afterRevision = sceneCaptureRevision(readTrustedScenes(snapshot, timeline, settings.trustedSceneDigests));
      if (JSON.stringify(beforeRevision) !== JSON.stringify(afterRevision))
        throw new Error(
          'SCENE_SOURCE_CHANGED: scene sources, models, or occurrence overrides changed during scene sampling.',
        );
      const selected = new Map(afterResult.frames.map((frame) => [frame.projectFrame, frame]));
      const commonReport = {
        schemaVersion: 1,
        projectSha256,
        timelineSha256: afterResult.timelineSha256,
        sceneRevision: beforeRevision,
        canvas: { width: settings.width, height: settings.height, fps: settings.fps },
        occurrence: { trackId: selectedTrackId, clipId: selectedClipId },
        decodedFrameProofs: samples
          .filter(({ projectFrame }) => selected.has(projectFrame))
          .map(({ projectFrame }) => ({
            projectFrame,
            pixelSha256: selected.get(projectFrame).still.pixelSha256,
            replay: afterResult.replay.filter((item) => item.projectFrame === projectFrame),
          })),
        geometryReplays,
      };
      if (contactRequest) {
        const contactReplays = geometryReplays.filter(({ projectFrame }) => contactFrames.includes(projectFrame));
        const report = evaluateSceneContacts(contactRequest, samples, {
          width: settings.width,
          height: settings.height,
        });
        report.sampler = 'aivee-object3d-contact-sampler-v1';
        report.requestSha256 = createHash('sha256')
          .update(JSON.stringify(contactRequest, sortObjectKeys))
          .digest('hex');
        report.cameraSamples = samples.map(
          ({ projectFrame, sourceTimeSeconds, cameraWorld, cameraView, cameraProjection }) => ({
            projectFrame,
            sourceTimeSeconds,
            cameraWorld,
            cameraView,
            cameraProjection,
          }),
        );
        Object.assign(report, commonReport, { geometryReplays: contactReplays });
        if (contactReplays.some(({ matches }) => !matches) && report.passed === true) report.passed = false;
        afterResult.sceneContacts = report;
      }
      if (cameraRequest) {
        const cameraReplays = geometryReplays.filter(
          ({ projectFrame }) =>
            projectFrame >= cameraRequest.startFrame && projectFrame < cameraRequest.endFrameExclusive,
        );
        const report = evaluateSceneCamera(cameraRequest, samples, timeline.project.fps, cameraValidation.cuts);
        report.cameraSamples = samples
          .filter(
            ({ projectFrame }) =>
              projectFrame >= cameraRequest.startFrame && projectFrame < cameraRequest.endFrameExclusive,
          )
          .map(
            ({
              projectFrame,
              sourceTimeSeconds,
              cameraWorld,
              cameraWorldQuaternion,
              cameraView,
              cameraProjection,
              cameraFov,
              cameraFocus,
            }) => ({
              projectFrame,
              sourceTimeSeconds,
              cameraWorld,
              cameraWorldQuaternion,
              cameraView,
              cameraProjection,
              cameraFov,
              cameraFocus,
            }),
          );
        report.sampler = 'aivee-native-camera-motion-sampler-v1';
        report.requestSha256 = createHash('sha256').update(JSON.stringify(cameraRequest, sortObjectKeys)).digest('hex');
        const boundaries = [
          ...new Set(
            [cameraRequest.startFrame, ...cameraValidation.cuts, cameraRequest.endFrameExclusive].filter(
              (frame) => frame >= cameraRequest.startFrame && frame <= cameraRequest.endFrameExclusive,
            ),
          ),
        ].sort((left, right) => left - right);
        report.shotIntervals = boundaries.slice(0, -1).map((startFrame, index) => ({
          startFrame,
          endFrameExclusive: boundaries[index + 1],
        }));
        report.suggestedProofFrames = Object.values(report.maxima)
          .filter(Boolean)
          .map(({ projectFrame }) => projectFrame)
          .filter((projectFrame) => !selected.has(projectFrame));
        report.decodedFrameProofs = commonReport.decodedFrameProofs.filter(
          ({ projectFrame }) =>
            projectFrame >= cameraRequest.startFrame && projectFrame < cameraRequest.endFrameExclusive,
        );
        Object.assign(report, commonReport, {
          decodedFrameProofs: report.decodedFrameProofs,
          geometryReplays: cameraReplays,
        });
        if (cameraReplays.some(({ matches }) => !matches) && report.passed === true) report.passed = false;
        afterResult.sceneCamera = report;
      }
      if (subjectRequest) {
        const subjectSamples = samples.filter(({ projectFrame }) => subjectFrames.includes(projectFrame));
        const decodedFrames = [];
        const evaluatedFrames = [];
        const evaluatedChecks = new Map();
        let subjectFailed = false;
        let subjectIncomplete = false;
        const selectedByFrame = new Map(afterResult.frames.map((frame) => [frame.projectFrame, frame]));
        for (const projectFrame of subjectFrames) {
          const selectedFrame = selectedByFrame.get(projectFrame);
          if (!selectedFrame) throw new Error(`Selected subject frame ${projectFrame} has no captured PNG.`);
          const fullPath = join(artifacts, selectedFrame.still.file);
          if (hashFileSync(fullPath) !== selectedFrame.still.sha256)
            throw new Error(`SUBJECT_EVIDENCE_INTEGRITY: PNG file hash changed for frame ${projectFrame}.`);
          const rgba = await decodeRgba(fullPath, settings.width, settings.height, deadline);
          const pixelSha256 = createHash('sha256').update(rgba).digest('hex');
          if (pixelSha256 !== selectedFrame.still.pixelSha256)
            throw new Error(
              `SUBJECT_EVIDENCE_INTEGRITY: decoded RGBA hash differs from frame proof for frame ${projectFrame}.`,
            );
          decodedFrames.push({ projectFrame, pixelSha256, fileSha256: selectedFrame.still.sha256 });
          const evaluated = evaluateSceneSubjects(
            { ...subjectRequest, frames: [projectFrame] },
            subjectSamples.filter((sample) => sample.projectFrame === projectFrame),
            [{ projectFrame, rgba }],
            { width: settings.width, height: settings.height },
          );
          evaluatedFrames.push(...evaluated.frames);
          for (const item of evaluated.checks) {
            const previous = evaluatedChecks.get(item.id);
            if (!previous) evaluatedChecks.set(item.id, structuredClone(item));
            else {
              previous.expectedFrames += item.expectedFrames;
              previous.checkedFrames += item.checkedFrames;
              previous.unobservableFrames += item.unobservableFrames;
              if (item.passed === false) previous.passed = false;
              else if (item.passed === null && previous.passed !== false) previous.passed = null;
              if (
                item.firstFailure &&
                (!previous.firstFailure || item.firstFailure.projectFrame < previous.firstFailure.projectFrame)
              )
                previous.firstFailure = item.firstFailure;
              if (
                item.worstFrame &&
                (!previous.worstFrame ||
                  item.worstFrame.score > previous.worstFrame.score ||
                  (item.worstFrame.score === previous.worstFrame.score &&
                    item.worstFrame.projectFrame < previous.worstFrame.projectFrame))
              )
                previous.worstFrame = item.worstFrame;
            }
          }
          if (evaluated.passed === false) subjectFailed = true;
          else if (evaluated.passed === null) subjectIncomplete = true;
        }
        const report = {
          schemaVersion: 1,
          evaluator: 'aivee-decoded-scene-subjects-v1',
          passed: subjectFailed ? false : subjectIncomplete ? null : true,
          checkedFrames: evaluatedFrames.length,
          checks: [...evaluatedChecks.values()],
          frames: evaluatedFrames,
        };
        const requestForDigest = { ...subjectRequest };
        delete requestForDigest.expectedEvidenceSha256;
        report.sampler = 'aivee-object3d-subject-sampler-v1';
        report.requestSha256 = createHash('sha256')
          .update(JSON.stringify(requestForDigest, sortObjectKeys))
          .digest('hex');
        report.cameraSamples = subjectSamples.map(
          ({ projectFrame, sourceTimeSeconds, cameraWorld, cameraView, cameraProjection, cameraFov, cameraFocus }) => ({
            projectFrame,
            sourceTimeSeconds,
            cameraWorld,
            cameraView,
            cameraProjection,
            cameraFov,
            cameraFocus,
          }),
        );
        report.decodedFrameProofs = decodedFrames.map(({ projectFrame, pixelSha256, fileSha256 }) => ({
          projectFrame,
          pixelSha256,
          fileSha256,
          replay: afterResult.replay.filter((item) => item.projectFrame === projectFrame),
        }));
        report.geometryReplays = geometryReplays.filter(({ projectFrame }) => subjectFrames.includes(projectFrame));
        if (report.geometryReplays.some(({ matches }) => !matches) && report.passed === true) report.passed = false;
        const evidenceSha256 = createHash('sha256')
          .update(
            JSON.stringify(
              {
                schemaVersion: 1,
                evaluator: report.evaluator,
                projectSha256,
                timelineSha256: afterResult.timelineSha256,
                requestSha256: report.requestSha256,
                sceneRevision: beforeRevision,
                canvas: { width: settings.width, height: settings.height, fps: settings.fps },
                renderer: PROFILE,
                runtime,
                occurrence: { trackId: selectedTrackId, clipId: selectedClipId },
                frames: decodedFrames.map(({ projectFrame, pixelSha256, fileSha256 }) => ({
                  projectFrame,
                  pixelSha256,
                  fileSha256,
                  camera: subjectSamples.find((sample) => sample.projectFrame === projectFrame),
                })),
              },
              sortObjectKeys,
            ),
          )
          .digest('hex');
        report.evidenceSha256 = evidenceSha256;
        if (subjectRequest.expectedEvidenceSha256 && subjectRequest.expectedEvidenceSha256 !== evidenceSha256) {
          report.passed = false;
          report.evidenceGuard = {
            passed: false,
            expected: subjectRequest.expectedEvidenceSha256,
            actual: evidenceSha256,
            reason: 'stale-evidence',
          };
        } else report.evidenceGuard = { passed: true };
        Object.assign(report, commonReport, {
          decodedFrameProofs: report.decodedFrameProofs,
          geometryReplays: report.geometryReplays,
          evidenceSha256,
        });
        afterResult.sceneSubjects = report;
      }
    }
    const beforeResult = baseline && (await captureRevision('before', before, snapshot, work, baseline, deadline));
    const comparison =
      beforeResult &&
      afterResult.frames.map((frame, index) => ({
        projectFrame: frame.projectFrame,
        beforePixelSha256: beforeResult.frames[index].capturePixelSha256,
        afterPixelSha256: frame.capturePixelSha256,
        changed: beforeResult.frames[index].capturePixelSha256 !== frame.capturePixelSha256,
      }));
    const manifest = {
      schemaVersion: 1,
      kind: 'frame-proof',
      passed: [afterResult, beforeResult]
        .filter(Boolean)
        .every(
          ({ replay, sceneContacts, sceneCamera, sceneSubjects }) =>
            replay.every(({ matches }) => matches) &&
            (sceneContacts === undefined || sceneContacts.passed === true) &&
            (sceneCamera === undefined || sceneCamera.passed === true) &&
            (sceneSubjects === undefined || sceneSubjects.passed === true),
        ),
      canvas: { width: settings.width, height: settings.height, fps: settings.fps },
      crop: settings.crop ?? null,
      projectSha256,
      profile: PROFILE,
      runtime,
      after: afterResult,
      ...(beforeResult ? { before: beforeResult, comparison } : {}),
    };
    deadline.throwIfAborted();
    await publishProof(artifacts, output, manifest, deadline);
    return manifest;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

function proofSettings(timeline, options) {
  validateTimeline(timeline);
  const { width, height, fps: rate, durationSeconds } = timeline.project;
  const durationFrames = durationSeconds * frameRateNumber(rate);
  const frameCount = Math.round(durationFrames);
  if (Math.abs(durationFrames - frameCount) > 1e-6)
    throw new TypeError('Frame proof requires a project duration aligned to a whole number of frames.');
  if (
    frameCount < 1 ||
    frameCount > FRAME_PROOF_LIMITS.maxFramesPerRevision ||
    width * height * frameCount > FRAME_PROOF_LIMITS.maxCapturePixelsPerRevision
  )
    throw new TypeError('Frame proof supports 1–300 project frames and up to 250 million capture pixels per revision.');
  if (!options || typeof options !== 'object' || Array.isArray(options))
    throw new TypeError('Frame proof requires an options object.');
  for (const key of Object.keys(options)) {
    if (
      ![
        'frames',
        'crop',
        'contactSheet',
        'replayFrames',
        'trustedSceneDigests',
        'sceneContacts',
        'sceneCamera',
        'sceneSubjects',
      ].includes(key)
    )
      throw new TypeError(`Unknown frame proof option: ${key}`);
  }
  const {
    frames,
    crop,
    contactSheet = false,
    replayFrames = [],
    trustedSceneDigests,
    sceneContacts,
    sceneCamera,
    sceneSubjects,
  } = options;
  if (
    !Array.isArray(frames) ||
    frames.length < 1 ||
    frames.length > FRAME_PROOF_LIMITS.maxSelectedFrames ||
    new Set(frames).size !== frames.length ||
    frames.some((frame) => !Number.isSafeInteger(frame) || frame < 0 || frame >= frameCount)
  )
    throw new TypeError('Frame proof frames must contain 1–16 unique in-range project frame indexes.');
  if (
    !Array.isArray(replayFrames) ||
    replayFrames.length > FRAME_PROOF_LIMITS.maxReplayRequestsPerRevision ||
    replayFrames.some((frame) => !frames.includes(frame))
  )
    throw new TypeError('replayFrames must contain up to 24 selected frame indexes in request order.');
  if (typeof contactSheet !== 'boolean') throw new TypeError('contactSheet must be a boolean.');
  if (sceneContacts !== undefined) validateSceneContacts(timeline, sceneContacts);
  if (sceneCamera !== undefined) validateSceneCamera(timeline, sceneCamera);
  if (sceneSubjects !== undefined) validateSceneSubjects(timeline, sceneSubjects, frames ?? []);
  if (sceneSubjects && width * height > 16_000_000)
    throw new TypeError('sceneSubjects supports at most 16 million pixels per decoded frame.');
  if (sceneSubjects) {
    const clip = timeline.tracks
      .find(({ id }) => id === sceneSubjects.trackId)
      ?.clips.find(({ id }) => id === sceneSubjects.clipId);
    const unsupportedProperties = new Set(['x', 'y', 'width', 'height', 'rotationDegrees', 'opacity', 'maskProgress']);
    const animated = clip?.keyframes?.some((keyframe) =>
      Object.keys(keyframe.properties ?? {}).some((property) => unsupportedProperties.has(property)),
    );
    if (animated)
      throw new TypeError(
        'sceneSubjects does not support animated 2D placement, rotation, opacity, or masking on the selected scene occurrence.',
      );
  }
  if (
    sceneContacts &&
    sceneCamera &&
    (sceneContacts.trackId !== sceneCamera.trackId || sceneContacts.clipId !== sceneCamera.clipId)
  )
    throw new TypeError('sceneContacts and sceneCamera must select the same scene occurrence in v1.');
  for (const report of [sceneCamera, sceneSubjects].filter(Boolean)) {
    if (sceneContacts && (sceneContacts.trackId !== report.trackId || sceneContacts.clipId !== report.clipId))
      throw new TypeError('All scene proof reports must select the same scene occurrence in v1.');
  }
  if (
    sceneCamera &&
    sceneSubjects &&
    (sceneCamera.trackId !== sceneSubjects.trackId || sceneCamera.clipId !== sceneSubjects.clipId)
  )
    throw new TypeError('All scene proof reports must select the same scene occurrence in v1.');
  if (sceneContacts && sceneCamera) {
    const contactFrames = new Set(
      sceneContacts.contacts.flatMap(({ startFrame, endFrameExclusive }) =>
        Array.from({ length: endFrameExclusive - startFrame }, (_, index) => startFrame + index),
      ),
    );
    const union = new Set(contactFrames);
    for (let frame = sceneCamera.startFrame; frame < sceneCamera.endFrameExclusive; frame++) union.add(frame);
    const previous = Math.min(sceneCamera.startFrame - 3, ...contactFrames);
    const occurrence = validateSceneContacts(timeline, sceneContacts);
    for (let frame = Math.max(occurrence.occurrenceStart, previous); frame < sceneCamera.startFrame; frame++)
      union.add(frame);
    if (union.size > 303)
      throw new TypeError(
        'Combined scene proof sampling supports at most 300 requested frames plus three camera context frames.',
      );
  }
  if (
    crop !== undefined &&
    (!crop ||
      typeof crop !== 'object' ||
      Array.isArray(crop) ||
      Object.keys(crop).length !== 4 ||
      !['x', 'y', 'width', 'height'].every((key) => Number.isSafeInteger(crop[key])) ||
      crop.x < 0 ||
      crop.y < 0 ||
      crop.width < 1 ||
      crop.height < 1 ||
      crop.x + crop.width > width ||
      crop.y + crop.height > height)
  )
    throw new TypeError('Frame proof crop must have integer x, y, width and height within the canvas.');
  return {
    width,
    height,
    fps: normalizeFrameRate(rate),
    frameCount,
    frames: [...frames].sort((a, b) => a - b),
    crop: crop && { x: crop.x, y: crop.y, width: crop.width, height: crop.height },
    contactSheet,
    replayFrames,
    trustedSceneDigests,
    sceneContacts,
    sceneCamera,
    sceneSubjects,
  };
}

async function readRuntime(signal) {
  const [override, producerOverride] = FRAME_PROOF_BROWSER_ENV.map((key) => process.env[key]);
  if (!override && !producerOverride)
    throw new TypeError('Set HYPERFRAMES_BROWSER_PATH to an installed Chromium binary for frame proof.');
  const browser = await realpath(override ?? producerOverride);
  if (override && producerOverride && browser !== (await realpath(producerOverride)))
    throw new TypeError('Frame proof requires both browser overrides to name the same binary.');
  const [chrome, ffmpeg, hyperframes, engine, engineSourceSha256] = await Promise.all([
    runProcess(browser, ['--version'], { signal, stdio: 'capture' }),
    runProcess('ffmpeg', ['-version'], { signal, stdio: 'capture' }),
    readFile(require.resolve('hyperframes/package.json'), 'utf8'),
    readFile(new URL('../../package.json', import.meta.url), 'utf8'),
    fingerprintRenderProject(fileURLToPath(new URL('../', import.meta.url)), { kind: 'frame-proof-engine-v1' }),
  ]);
  return {
    engine: JSON.parse(engine).version,
    engineSourceSha256,
    hyperframes: JSON.parse(hyperframes).version,
    platform: process.platform,
    arch: process.arch,
    node: process.version,
    chromium: chrome.stdout.trim() || chrome.stderr.trim(),
    chromiumSha256: hashFileSync(browser),
    ffmpeg: ffmpeg.stdout.split('\n')[0],
  };
}

async function captureRevision(label, timeline, snapshot, work, settings, signal) {
  const visual = structuredClone(timeline);
  visual.tracks = visual.tracks.filter(({ kind }) => kind !== 'audio');
  delete visual.audioMastering;
  const { fps, frameCount, frames, crop, contactSheet, replayFrames, trustedSceneDigests } = settings;
  const { quality, ...profile } = PROFILE;
  const renderOptions = { ...profile, trustedSceneDigests, signal, onProgress() {} };
  const sequence = join(work, `${label}-sequence`);
  const artifacts = join(work, 'artifacts');
  const index = join(snapshot, 'index.html');
  const originalIndex = await readFile(index);
  await renderTimelineAsync(snapshot, visual, sequence, quality, renderOptions);
  await writeFile(index, originalIndex);
  await rm(join(snapshot, 'timeline.json'));
  await validateSequence(sequence, frameCount);
  const records = [];
  for (const projectFrame of frames) {
    const input = join(sequence, sequenceName(projectFrame));
    const file = `${label}-frame-${String(projectFrame).padStart(6, '0')}.png`;
    await copyFile(input, join(artifacts, file));
    const still = await describePng(artifacts, file, settings, signal);
    let cropArtifact;
    if (crop) {
      const cropFile = file.replace('.png', '-crop.png');
      await ffmpeg(
        [
          '-i',
          input,
          '-vf',
          `format=rgba,crop=${crop.width}:${crop.height}:${crop.x}:${crop.y}:exact=1`,
          '-frames:v',
          '1',
          '-threads',
          '1',
          join(artifacts, cropFile),
        ],
        signal,
      );
      cropArtifact = await describePng(artifacts, cropFile, crop, signal);
    }
    records.push({
      projectFrame,
      timeSeconds: frameToSeconds(projectFrame, fps),
      capturePixelSha256: still.pixelSha256,
      still,
      ...(cropArtifact ? { crop: cropArtifact } : {}),
    });
  }
  const replay = [];
  for (const projectFrame of replayFrames) {
    const directory = join(work, 'replay');
    const start = frameToSeconds(projectFrame, fps);
    const end = Math.min(timeline.project.durationSeconds, frameToSeconds(projectFrame + 1, fps));
    await renderTimelineRangeAsync(snapshot, visual, start, end, directory, quality, renderOptions);
    await validateSequence(directory, 1);
    const { pixelSha256 } = await describePng(directory, sequenceName(0), settings, signal);
    const matches = records.find((record) => record.projectFrame === projectFrame).capturePixelSha256 === pixelSha256;
    replay.push({ projectFrame, pixelSha256, matches });
    await rm(directory, { recursive: true });
  }
  const sheet = contactSheet && (await writeSheet(label, records, artifacts, signal));
  const timelineSha256 = createHash('sha256').update(JSON.stringify(timeline, sortObjectKeys)).digest('hex');
  return { timelineSha256, frameCount, frames: records, replay, ...(sheet ? { contactSheet: sheet } : {}) };
}

function sortObjectKeys(_key, value) {
  if (value && typeof value === 'object' && !Array.isArray(value))
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, value[key]]),
    );
  return value;
}

function sequenceName(index) {
  return `frame_${String(index + 1).padStart(6, '0')}.png`;
}

async function validateSequence(directory, count) {
  const files = (await readdir(directory)).sort();
  if (files.length !== count || files.some((name, index) => name !== sequenceName(index)))
    throw new Error('Frame proof capture did not return the expected contiguous PNG sequence.');
}

async function writeSheet(label, records, directory, signal) {
  const cellWidth = 240;
  const cellHeight = 144;
  const columns = Math.min(records.length, 4);
  const height = Math.ceil(records.length / columns) * cellHeight;
  const width = columns * cellWidth;
  const inputs = records.flatMap(({ still }) => ['-i', join(directory, still.file)]);
  const cells = records.map(
    (_, index) =>
      `[${index}:v]format=rgba,scale=${cellWidth}:${cellHeight}:force_original_aspect_ratio=decrease,pad=${cellWidth}:${cellHeight}:(ow-iw)/2:(oh-ih)/2,setsar=1[c${index}]`,
  );
  const layout = records.map(
    (_, index) => `${(index % columns) * cellWidth}_${Math.floor(index / columns) * cellHeight}`,
  );
  const stack =
    records.length > 1
      ? `;${records.map((_, index) => `[c${index}]`).join('')}xstack=inputs=${records.length}:layout=${layout.join('|')}:fill=black[sheet]`
      : '';
  const file = `${label}-contact-sheet.png`;
  await ffmpeg(
    [
      ...inputs,
      '-filter_complex',
      cells.join(';') + stack,
      '-map',
      stack ? '[sheet]' : '[c0]',
      '-frames:v',
      '1',
      '-threads',
      '1',
      join(directory, file),
    ],
    signal,
  );
  return describePng(directory, file, { width, height }, signal);
}

async function describePng(directory, file, { width, height }, signal) {
  const fullPath = join(directory, file);
  const { stdout } = await ffmpeg(
    [
      '-i',
      fullPath,
      '-map',
      '0:v:0',
      '-vf',
      'format=rgba',
      '-frames:v',
      '1',
      '-threads',
      '1',
      '-f',
      'framehash',
      '-hash',
      'sha256',
      '-',
    ],
    signal,
  );
  const row = stdout.split('\n').find((line) => /^0\s*,/.test(line));
  const hash = /,\s*([a-f0-9]{64})$/.exec(row ?? '')?.[1];
  if (!hash || !stdout.split('\n').includes(`#dimensions 0: ${width}x${height}`))
    throw new Error(`Invalid decoded frame dimensions or pixel hash for ${file}.`);
  return { file, width, height, sha256: hashFileSync(fullPath), pixelSha256: hash };
}

function ffmpeg(args, signal) {
  return runProcess(
    'ffmpeg',
    ['-hide_banner', '-loglevel', 'error', '-nostdin', '-filter_threads', '1', '-filter_complex_threads', '1', ...args],
    { signal, stdio: 'capture' },
  );
}

async function decodeRgba(file, width, height, signal) {
  const expectedBytes = width * height * 4;
  if (!Number.isSafeInteger(expectedBytes) || expectedBytes > 64_000_000)
    throw new TypeError('Decoded scene subject frame exceeds the 16-million-pixel memory limit.');
  const chunks = [];
  let length = 0;
  let overflow = false;
  await runProcess(
    'ffmpeg',
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-nostdin',
      '-i',
      file,
      '-map',
      '0:v:0',
      '-vf',
      'format=rgba',
      '-frames:v',
      '1',
      '-threads',
      '1',
      '-f',
      'rawvideo',
      'pipe:1',
    ],
    {
      signal,
      stdio: 'capture',
      onStdout(chunk) {
        length += chunk.length;
        if (length > expectedBytes) overflow = true;
        else chunks.push(Buffer.from(chunk));
      },
    },
  );
  if (overflow || length !== expectedBytes)
    throw new Error(`Decoded subject frame has ${length} bytes; expected exactly ${expectedBytes}.`);
  return Buffer.concat(chunks, expectedBytes);
}

async function publishProof(artifacts, output, manifest, signal) {
  await mkdir(output, { mode: 0o700 });
  try {
    for (const file of await readdir(artifacts)) {
      signal.throwIfAborted();
      await copyFile(join(artifacts, file), join(output, file), constants.COPYFILE_EXCL);
    }
    signal.throwIfAborted();
    await writeFile(join(output, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, {
      flag: 'wx',
      mode: 0o600,
    });
  } catch (error) {
    await rm(output, { recursive: true, force: true });
    throw error;
  }
}
