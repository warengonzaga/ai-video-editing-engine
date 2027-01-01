import { frameRateNumber } from '../media/frame-rate.mjs';
import { frameToSeconds } from '../media/frame-time.mjs';

const REQUEST_KEYS = new Set([
  'schemaVersion',
  'trackId',
  'clipId',
  'startFrame',
  'endFrameExclusive',
  'limits',
  'intentionalMoves',
  'cutFrames',
]);
const METRICS = ['maxSpeed', 'maxAcceleration', 'maxJerk', 'maxAngularSpeedDegrees'];

function record(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function fail(message) {
  throw new TypeError(`sceneCamera ${message}`);
}

function identifier(value, label) {
  if (typeof value !== 'string' || !/^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/.test(value))
    fail(`${label} must be a stable identifier.`);
}

function validateLimits(value, label, { allowPartial = false } = {}) {
  if (!record(value) || Object.keys(value).some((key) => !METRICS.includes(key)))
    fail(`${label} contains invalid metric limits.`);
  if (!allowPartial && METRICS.some((metric) => !Object.hasOwn(value, metric)))
    fail(`${label} must specify maxSpeed, maxAcceleration, maxJerk, and maxAngularSpeedDegrees.`);
  for (const [metric, limit] of Object.entries(value))
    if (!Number.isFinite(limit) || limit < 0) fail(`${label}.${metric} must be finite and nonnegative.`);
  if (allowPartial && !Object.keys(value).length) fail(`${label} must replace at least one motion limit.`);
}

function occurrenceRange(timeline, trackId, clipId) {
  const tracks = timeline.tracks.filter((track) => track.id === trackId);
  if (tracks.length !== 1) fail(`trackId "${trackId}" must resolve to one track.`);
  const clips = tracks[0].clips.filter((clip) => clip.id === clipId);
  if (clips.length !== 1 || !clips[0].scene3d) fail(`clipId "${clipId}" must resolve to one scene3d occurrence.`);
  const fps = frameRateNumber(timeline.project.fps);
  return {
    clip: clips[0],
    fps,
    start: Math.ceil(clips[0].timelineStart * fps - 1e-8),
    end: Math.ceil((clips[0].timelineStart + clips[0].durationSeconds) * fps - 1e-8),
  };
}

function derivedPathCuts(clip, keys, fps) {
  const offset = clip.compositionTimeOffsetSeconds ?? 0;
  return keys.filter((key) => key.cut).map((key) => Math.ceil((key.time + clip.timelineStart - offset) * fps - 1e-8));
}

/** Validate a bounded camera motion request and resolve occurrence-relative cut frames. */
export function validateSceneCamera(timeline, request, pathKeys) {
  if (!record(request) || Object.keys(request).some((key) => !REQUEST_KEYS.has(key)))
    fail('request must be an object with only supported schema fields.');
  if (request.schemaVersion !== 1) fail('schemaVersion must be 1.');
  identifier(request.trackId, 'trackId');
  identifier(request.clipId, 'clipId');
  const occurrence = occurrenceRange(timeline, request.trackId, request.clipId);
  if (
    !Number.isSafeInteger(request.startFrame) ||
    !Number.isSafeInteger(request.endFrameExclusive) ||
    request.startFrame < occurrence.start ||
    request.endFrameExclusive > occurrence.end ||
    request.endFrameExclusive <= request.startFrame ||
    request.endFrameExclusive - request.startFrame > 300
  )
    fail('must use a nonempty half-open interval of at most 300 project frames inside its occurrence.');
  validateLimits(request.limits, 'limits');
  if (!Array.isArray(request.intentionalMoves) || request.intentionalMoves.length > 32)
    fail('intentionalMoves must contain at most 32 intervals.');
  if (request.intentionalMoves.some((move) => !record(move))) fail('intentionalMoves entries must be objects.');
  const moves = [...request.intentionalMoves].sort((left, right) => left.startFrame - right.startFrame);
  let previousEnd = -1;
  for (const [index, move] of moves.entries()) {
    if (
      !record(move) ||
      Object.keys(move).some((key) => !['startFrame', 'endFrameExclusive', 'reason', ...METRICS].includes(key)) ||
      !Number.isSafeInteger(move.startFrame) ||
      !Number.isSafeInteger(move.endFrameExclusive) ||
      move.startFrame < request.startFrame ||
      move.endFrameExclusive > request.endFrameExclusive ||
      move.endFrameExclusive <= move.startFrame ||
      move.startFrame < previousEnd ||
      typeof move.reason !== 'string' ||
      !move.reason.trim() ||
      move.reason.length > 240
    )
      fail(`intentionalMoves[${index}] must be a nonoverlapping in-range interval with a reason.`);
    const replacements = Object.fromEntries(
      METRICS.filter((metric) => Object.hasOwn(move, metric)).map((metric) => [metric, move[metric]]),
    );
    validateLimits(replacements, `intentionalMoves[${index}] limits`, { allowPartial: true });
    previousEnd = move.endFrameExclusive;
  }
  if (request.cutFrames !== undefined) {
    if (
      !Array.isArray(request.cutFrames) ||
      request.cutFrames.some(
        (frame, index) =>
          !Number.isSafeInteger(frame) ||
          frame < request.startFrame ||
          frame >= request.endFrameExclusive ||
          (index > 0 && frame <= request.cutFrames[index - 1]),
      )
    )
      fail('cutFrames must be unique increasing in-range project frame indexes.');
  }
  const allCuts =
    pathKeys === undefined
      ? (request.cutFrames ?? [])
      : [
          ...new Set(
            derivedPathCuts(occurrence.clip, pathKeys, occurrence.fps).filter(
              (frame) => frame >= occurrence.start && frame < occurrence.end,
            ),
          ),
        ].sort((left, right) => left - right);
  const requestedCuts = allCuts.filter((frame) => frame >= request.startFrame && frame < request.endFrameExclusive);
  if (
    pathKeys !== undefined &&
    request.cutFrames !== undefined &&
    JSON.stringify(requestedCuts) !== JSON.stringify(request.cutFrames)
  )
    fail('cutFrames cannot contradict cuts authored in the camera path.');
  return {
    clip: occurrence.clip,
    fps: occurrence.fps,
    occurrenceStart: occurrence.start,
    occurrenceEnd: occurrence.end,
    cuts: allCuts,
  };
}

function vectorDifference(left, right, seconds) {
  return left.map((value, index) => (value - right[index]) / seconds);
}

function vectorMagnitude(vector) {
  return Math.hypot(...vector);
}

function quaternionRotationDegrees(left, right) {
  const dot = Math.abs(left.reduce((sum, value, index) => sum + value * right[index], 0));
  return (2 * Math.acos(Math.max(0, Math.min(1, dot))) * 180) / Math.PI;
}

function poseFromMatrix(matrix) {
  return [matrix[12], matrix[13], matrix[14]];
}

function greatest(previous, current) {
  return !previous ||
    current.value > previous.value ||
    (current.value === previous.value && current.projectFrame < previous.projectFrame)
    ? current
    : previous;
}

function appliedLimits(request, projectFrame) {
  const move = request.intentionalMoves.find(
    ({ startFrame, endFrameExclusive }) => projectFrame >= startFrame && projectFrame < endFrameExclusive,
  );
  const limits = { ...request.limits };
  if (move) for (const metric of METRICS) if (move[metric] !== undefined) limits[metric] = move[metric];
  return { limits, move };
}

/** Evaluate actual camera poses and shot-local frame derivatives against authored thresholds. */
export function evaluateSceneCamera(request, samples, fps, cuts = []) {
  const samplesByFrame = new Map(samples.map((sample) => [sample.projectFrame, sample]));
  const cutSet = new Set(cuts);
  const shotStartByFrame = new Map();
  let currentShotStart =
    cuts.filter((frame) => frame < request.startFrame).at(-1) ??
    Math.min(request.startFrame, samples[0]?.projectFrame ?? request.startFrame);
  for (let frame = request.startFrame; frame < request.endFrameExclusive; frame++) {
    if (cutSet.has(frame)) currentShotStart = frame;
    shotStartByFrame.set(frame, currentShotStart);
  }
  const frames = [];
  const maxima = { speed: null, acceleration: null, jerk: null, angularSpeedDegrees: null };
  const violations = [];
  let unobservableFrames = 0;
  for (let projectFrame = request.startFrame; projectFrame < request.endFrameExclusive; projectFrame++) {
    const sample = samplesByFrame.get(projectFrame);
    const cameraPosition = sample?.cameraWorld && poseFromMatrix(sample.cameraWorld);
    const cameraQuaternion = sample?.cameraWorldQuaternion;
    const observable =
      sample &&
      Array.isArray(cameraPosition) &&
      cameraPosition.length === 3 &&
      cameraPosition.every(Number.isFinite) &&
      Array.isArray(cameraQuaternion) &&
      cameraQuaternion.length === 4 &&
      cameraQuaternion.every(Number.isFinite) &&
      Number.isFinite(sample.cameraFov) &&
      Number.isFinite(sample.cameraFocus);
    const { limits, move } = appliedLimits(request, projectFrame);
    const frame = {
      projectFrame,
      projectTimeSeconds: sample?.projectTimeSeconds,
      sourceTimeSeconds: sample?.sourceTimeSeconds,
      observable: Boolean(observable),
      cut: cutSet.has(projectFrame),
      intentionalMove: move
        ? { startFrame: move.startFrame, endFrameExclusive: move.endFrameExclusive, reason: move.reason }
        : null,
      limits: { original: request.limits, applied: limits },
      camera: observable
        ? {
            position: cameraPosition,
            quaternion: cameraQuaternion,
            fov: sample.cameraFov,
            focusDistance: sample.cameraFocus,
          }
        : null,
      metrics: {},
      violations: [],
    };
    if (!observable) {
      frame.reason = 'missing-camera-observation';
      unobservableFrames++;
      frames.push(frame);
      continue;
    }
    if (cutSet.has(projectFrame)) {
      frame.reason = 'shot-cut';
      frames.push(frame);
      continue;
    }
    const historyCount = Math.min(3, projectFrame - shotStartByFrame.get(projectFrame));
    const history = Array.from({ length: historyCount }, (_, index) => samplesByFrame.get(projectFrame - index - 1));
    const usableHistory = history.every(
      (previous) =>
        previous?.cameraWorld &&
        previous.cameraWorldQuaternion &&
        Number.isFinite(previous.cameraFov) &&
        Number.isFinite(previous.cameraFocus),
    );
    if (!usableHistory) {
      frame.reason = 'insufficient-history';
      frames.push(frame);
      continue;
    }
    const deltaTime = frameToSeconds(projectFrame + 1, fps) - frameToSeconds(projectFrame, fps);
    const positions = [cameraPosition, ...history.map(({ cameraWorld }) => poseFromMatrix(cameraWorld))];
    const velocities = positions.length >= 2 ? [vectorDifference(positions[0], positions[1], deltaTime)] : [];
    const accelerations =
      positions.length >= 3
        ? [vectorDifference(velocities[0], vectorDifference(positions[1], positions[2], deltaTime), deltaTime)]
        : [];
    const jerks =
      positions.length >= 4
        ? [
            vectorDifference(
              accelerations[0],
              vectorDifference(
                vectorDifference(positions[1], positions[2], deltaTime),
                vectorDifference(positions[2], positions[3], deltaTime),
                deltaTime,
              ),
              deltaTime,
            ),
          ]
        : [];
    const metrics = [
      ['speed', velocities[0], limits.maxSpeed],
      ['acceleration', accelerations[0], limits.maxAcceleration],
      ['jerk', jerks[0], limits.maxJerk],
    ];
    for (const [name, vector, limit] of metrics) {
      if (!vector) {
        frame.metrics[name] = { value: null, reason: 'insufficient-history', limit };
        continue;
      }
      const measurement = { value: vectorMagnitude(vector), vector, projectFrame, limit };
      frame.metrics[name] = measurement;
      maxima[name] = greatest(maxima[name], measurement);
      if (measurement.value > limit) {
        frame.violations.push(name);
        violations.push({ metric: name, projectFrame, value: measurement.value, limit });
      }
    }
    const prior = history[0];
    if (prior) {
      const rotationStep = quaternionRotationDegrees(cameraQuaternion, prior.cameraWorldQuaternion);
      const angularSpeed = rotationStep / deltaTime;
      frame.metrics.rotationStepDegrees = rotationStep;
      frame.metrics.angularSpeedDegrees = { value: angularSpeed, projectFrame, limit: limits.maxAngularSpeedDegrees };
      maxima.angularSpeedDegrees = greatest(maxima.angularSpeedDegrees, frame.metrics.angularSpeedDegrees);
      if (angularSpeed > limits.maxAngularSpeedDegrees) {
        frame.violations.push('angularSpeedDegrees');
        violations.push({
          metric: 'angularSpeedDegrees',
          projectFrame,
          value: angularSpeed,
          limit: limits.maxAngularSpeedDegrees,
        });
      }
    } else
      frame.metrics.angularSpeedDegrees = {
        value: null,
        reason: 'insufficient-history',
        limit: limits.maxAngularSpeedDegrees,
      };
    frames.push(frame);
  }
  const coveredFrames = frames.filter(({ observable }) => observable).length;
  return {
    passed: unobservableFrames ? null : violations.length === 0,
    requestedFrames: request.endFrameExclusive - request.startFrame,
    coveredFrames,
    unobservableFrames,
    cuts: cuts.map((projectFrame) => ({ projectFrame, projectTimeSeconds: frameToSeconds(projectFrame, fps) })),
    units: {
      speed: 'world units per second',
      acceleration: 'world units per second squared',
      jerk: 'world units per second cubed',
      angularSpeedDegrees: 'degrees per second',
      rotationStepDegrees: 'degrees per frame',
    },
    limits: { original: request.limits, intentionalMoves: request.intentionalMoves },
    maxima,
    violations,
    frames,
  };
}
