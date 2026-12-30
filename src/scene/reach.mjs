import { frameRateNumber } from '../media/frame-rate.mjs';
import { frameToSeconds } from '../media/frame-time.mjs';
import { previewTimelineEdit } from '../timeline/edit.mjs';
import { timelineFingerprint } from '../timeline/fingerprint.mjs';
import { validateTimeline } from '../timeline/validate.mjs';
import { sampleSceneChannel } from './controls.mjs';
import { readTimelineScenes } from './sources.mjs';

const MAX_WAYPOINTS = 256;
const MAX_SAMPLES = 1000;
const EPSILON = 1e-9;
const RIG_AGREEMENT = 'authored-two-link-plus-x-fixed-unit-parent-v1';
const ID = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/;

function fail(message, code = 'SCENE_REACH_INVALID') {
  const error = new TypeError(`${code}: ${message}`);
  error.code = code;
  throw error;
}

function record(value) {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value))
  );
}

function vector(value, size = 3) {
  return Array.isArray(value) && value.length === size && value.every(Number.isFinite);
}

function dot(a, b) {
  return a.reduce((sum, value, index) => sum + value * b[index], 0);
}

function add(a, b) {
  return a.map((value, index) => value + b[index]);
}

function subtract(a, b) {
  return a.map((value, index) => value - b[index]);
}

function scale(a, amount) {
  return a.map((value) => value * amount);
}

function cross(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function length(a) {
  return Math.hypot(...a);
}

function normalize(a, label) {
  const magnitude = length(a);
  if (!Number.isFinite(magnitude) || magnitude <= EPSILON) fail(`${label} is singular.`);
  return scale(a, 1 / magnitude);
}

function frameQuaternion(xAxis, pole, label) {
  const x = normalize(xAxis, `${label} direction`);
  const projectedPole = subtract(pole, scale(x, dot(pole, x)));
  const y = normalize(projectedPole, `${label} pole projection`);
  const z = normalize(cross(x, y), `${label} frame`);
  // Rotation matrix whose columns are the authored +X, +Y and +Z axes.
  const m00 = x[0],
    m01 = y[0],
    m02 = z[0];
  const m10 = x[1],
    m11 = y[1],
    m12 = z[1];
  const m20 = x[2],
    m21 = y[2],
    m22 = z[2];
  const trace = m00 + m11 + m22;
  let q;
  if (trace > 0) {
    const s = Math.sqrt(trace + 1) * 2;
    q = [(m21 - m12) / s, (m02 - m20) / s, (m10 - m01) / s, s / 4];
  } else if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1 + m00 - m11 - m22) * 2;
    q = [s / 4, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s];
  } else if (m11 > m22) {
    const s = Math.sqrt(1 + m11 - m00 - m22) * 2;
    q = [(m01 + m10) / s, s / 4, (m12 + m21) / s, (m02 - m20) / s];
  } else {
    const s = Math.sqrt(1 + m22 - m00 - m11) * 2;
    q = [(m02 + m20) / s, (m12 + m21) / s, s / 4, (m10 - m01) / s];
  }
  return normalize(q, `${label} quaternion`);
}

function multiplyQuaternion(a, b) {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
}

function inverseQuaternion(q) {
  const squared = dot(q, q);
  return [-q[0] / squared, -q[1] / squared, -q[2] / squared, q[3] / squared];
}

function rotateVector(q, value) {
  const u = q.slice(0, 3);
  const uv = cross(u, value);
  const uuv = cross(u, uv);
  return add(value, add(scale(uv, 2 * q[3]), scale(uuv, 2)));
}

function hemisphere(q, previous) {
  return previous && dot(q, previous) < 0 ? scale(q, -1) : q;
}

function samplePosition(waypoints, time) {
  if (time <= waypoints[0].time) return waypoints[0].position;
  if (time >= waypoints.at(-1).time) return waypoints.at(-1).position;
  let index = 0;
  while (waypoints[index + 1].time < time) index++;
  const from = waypoints[index];
  const to = waypoints[index + 1];
  if (to.position.every((value, axis) => value === from.position[axis])) return from.position;
  const u = (time - from.time) / (to.time - from.time);
  const eased = 10 * u ** 3 - 15 * u ** 4 + 6 * u ** 5;
  return from.position.map((value, axis) => value + (to.position[axis] - value) * eased);
}

function sourceTimes(timeline, clip) {
  const fps = frameRateNumber(timeline.project.fps);
  const offset = clip.compositionTimeOffsetSeconds ?? 0;
  const start = offset;
  const end = offset + clip.durationSeconds;
  const firstFrame = Math.ceil(clip.timelineStart * fps - 1e-8);
  const lastFrame = Math.floor((clip.timelineStart + clip.durationSeconds) * fps + 1e-8);
  const values = [start, end];
  for (let frame = firstFrame; frame <= lastFrame; frame++) {
    const projectTime = frameToSeconds(frame, timeline.project.fps);
    if (
      projectTime >= clip.timelineStart - EPSILON &&
      projectTime <= clip.timelineStart + clip.durationSeconds + EPSILON
    )
      values.push(offset + projectTime - clip.timelineStart);
  }
  return [...new Set(values.map((time) => Number(time.toFixed(12))))].sort((a, b) => a - b);
}

function projectFrameCount(timeline, clip) {
  const fps = frameRateNumber(timeline.project.fps);
  const firstFrame = Math.ceil(clip.timelineStart * fps - 1e-8);
  const lastFrame = Math.floor((clip.timelineStart + clip.durationSeconds) * fps + 1e-8);
  return Math.max(0, lastFrame - firstFrame + 1);
}

function solvePose(root, lengths, pole, target, time) {
  const [upperLength, lowerLength] = lengths;
  const delta = subtract(target, root);
  const distance = length(delta);
  const min = Math.abs(upperLength - lowerLength);
  const max = upperLength + lowerLength;
  if (distance <= min + 1e-7 || distance >= max - 1e-7) {
    return { time, target, rejected: 'target is at or outside the nonsingular two-link reach interval', distance };
  }
  const axis = scale(delta, 1 / distance);
  let polePlane = subtract(pole, scale(axis, dot(pole, axis)));
  const poleMagnitude = length(polePlane);
  if (poleMagnitude <= 1e-7) return { time, target, rejected: 'pole is parallel to the target direction', distance };
  polePlane = scale(polePlane, 1 / poleMagnitude);
  const along = (upperLength ** 2 - lowerLength ** 2 + distance ** 2) / (2 * distance);
  const heightSquared = upperLength ** 2 - along ** 2;
  if (heightSquared <= 1e-12) return { time, target, rejected: 'elbow triangle is singular', distance };
  const elbow = add(root, add(scale(axis, along), scale(polePlane, Math.sqrt(heightSquared))));
  const upperWorld = frameQuaternion(subtract(elbow, root), polePlane, 'upper link');
  let lowerWorld;
  try {
    lowerWorld = frameQuaternion(subtract(target, elbow), polePlane, 'lower link');
  } catch {
    return { time, target, rejected: 'pole projection is singular on the lower link', distance };
  }
  const lowerLocal = multiplyQuaternion(inverseQuaternion(upperWorld), lowerWorld);
  return { time, target, elbow, upperWorld, lowerLocal, distance };
}

function validateRequest(request) {
  const fields = new Set([
    'schemaVersion',
    'trackId',
    'clipId',
    'upperTarget',
    'lowerTarget',
    'root',
    'lengths',
    'pole',
    'waypoints',
    'rigAgreement',
    'replaceExisting',
  ]);
  if (!record(request) || Object.keys(request).some((key) => !fields.has(key)) || request.schemaVersion !== 1)
    fail('request must be a schemaVersion 1 object with only supported fields.');
  for (const key of ['trackId', 'clipId', 'upperTarget', 'lowerTarget'])
    if (typeof request[key] !== 'string' || !ID.test(request[key])) fail(`${key} must be a scene identifier.`);
  if (request.upperTarget === request.lowerTarget) fail('upperTarget and lowerTarget must be distinct controls.');
  if (request.rigAgreement !== RIG_AGREEMENT)
    fail(`rigAgreement must explicitly equal ${JSON.stringify(RIG_AGREEMENT)}.`);
  if (request.replaceExisting !== undefined && typeof request.replaceExisting !== 'boolean')
    fail('replaceExisting must be a boolean when supplied.');
  if (
    !vector(request.root) ||
    !vector(request.pole) ||
    !Array.isArray(request.lengths) ||
    request.lengths.length !== 2 ||
    !request.lengths.every((value) => Number.isFinite(value) && value > 0 && value <= 1000)
  )
    fail('root and pole must be finite 3D vectors and lengths must contain two positive finite values.');
  if (length(request.pole) <= EPSILON) fail('pole must be nonzero.');
  if (!Array.isArray(request.waypoints) || request.waypoints.length < 2 || request.waypoints.length > MAX_WAYPOINTS)
    fail(`waypoints must contain from 2 to ${MAX_WAYPOINTS} points.`);
  let previous = -Infinity;
  for (const [index, waypoint] of request.waypoints.entries()) {
    if (
      !record(waypoint) ||
      Object.keys(waypoint).some((key) => !['time', 'position'].includes(key)) ||
      !Number.isFinite(waypoint.time) ||
      waypoint.time < 0 ||
      waypoint.time <= previous ||
      !vector(waypoint.position)
    )
      fail(`waypoint ${index} must have a strictly increasing nonnegative time and a finite 3D position.`);
    previous = waypoint.time;
  }
}

/** Create a validated, revision-bound two-link reach edit plan without mutating the timeline. */
export function planSceneReach(timeline, request, { projectPath } = {}) {
  validateTimeline(timeline);
  validateRequest(request);
  if (typeof projectPath !== 'string' || !projectPath)
    fail('projectPath is required to inspect the declared rig controls.');
  const track = timeline.tracks.find(({ id }) => id === request.trackId);
  const clip = track?.clips.find(({ id }) => id === request.clipId);
  if (!clip?.scene3d) fail(`unknown scene occurrence ${request.trackId}/${request.clipId}.`);
  const sources = readTimelineScenes(projectPath, timeline);
  const sceneSource = sources.get(clip.scene3d.source);
  const descriptor = sceneSource?.descriptor;
  const controls = descriptor?.controls ?? [];
  for (const target of [request.upperTarget, request.lowerTarget]) {
    const control = controls.find(({ id }) => id === target);
    if (control?.kind !== 'object' || !Array.isArray(control.defaults?.quaternion))
      fail(`control ${target} must be a declared object with a quaternion channel.`);
  }
  const upperControl = controls.find(({ id }) => id === request.upperTarget);
  const lowerControl = controls.find(({ id }) => id === request.lowerTarget);
  const matchesVector = (actual, expected) =>
    Array.isArray(actual) &&
    actual.length === expected.length &&
    actual.every((value, axis) => Math.abs(value - expected[axis]) <= 1e-9);
  if (upperControl.defaults.position && !matchesVector(upperControl.defaults.position, request.root))
    fail('declared upper-control position does not match root.');
  if (lowerControl.defaults.position && !matchesVector(lowerControl.defaults.position, [request.lengths[0], 0, 0]))
    fail('declared lower-control position does not match the upper link pivot offset.');
  for (const control of [upperControl, lowerControl])
    if (control.defaults.scale && !matchesVector(control.defaults.scale, [1, 1, 1]))
      fail(`declared control ${control.id} must use unit scale for the agreed rig.`);
  if (sceneSource.rig) {
    const rootJoint = sceneSource.rig.joints.find(({ parent }) => parent === null);
    const upperJoint = sceneSource.rig.joints.find(({ id }) => id === request.upperTarget);
    const lowerJoint = sceneSource.rig.joints.find(({ id }) => id === request.lowerTarget);
    const wristJoints = sceneSource.rig.joints.filter(
      ({ parent, offset }) => parent === request.lowerTarget && matchesVector(offset, [request.lengths[1], 0, 0]),
    );
    if (
      !rootJoint ||
      upperJoint?.parent !== rootJoint.id ||
      lowerJoint?.parent !== upperJoint.id ||
      !matchesVector(upperJoint.offset, request.root) ||
      !matchesVector(lowerJoint.offset, [request.lengths[0], 0, 0]) ||
      wristJoints.length !== 1
    )
      fail('rig joint parents and offsets do not match the agreed root, two-link lengths, and wrist pivot.');
  }
  const existing = clip.scene3d.keyframes ?? {};
  const movingRigChannels = [request.upperTarget, request.lowerTarget].flatMap((target) =>
    ['position', 'scale']
      .filter((property) => Array.isArray(existing[target]?.[property]) && existing[target][property].length > 0)
      .map((property) => `${target}.${property}`),
  );
  if (movingRigChannels.length)
    fail(
      `existing position or scale curves for ${movingRigChannels.join(', ')} violate the fixed-pivot, unit-scale rig agreement.`,
      'SCENE_REACH_RIG_CURVE_CONFLICT',
    );
  const conflicts = [request.upperTarget, request.lowerTarget].filter((target) => existing[target]?.quaternion?.length);
  if (conflicts.length && request.replaceExisting !== true)
    fail(`existing quaternion curves for ${conflicts.join(', ')} require replaceExisting: true.`);
  if (
    (clip.scene3d.animations ?? []).some((animation) =>
      [request.upperTarget, request.lowerTarget].includes(animation.target),
    )
  )
    fail('embedded animation and articulated control declarations may not address the same model binding.');

  const offset = clip.compositionTimeOffsetSeconds ?? 0;
  const start = offset;
  const end = offset + clip.durationSeconds;
  const first = request.waypoints[0].time;
  const last = request.waypoints.at(-1).time;
  if (
    Math.abs(first - start) > 1e-8 ||
    Math.abs(last - end) > 1e-8 ||
    request.waypoints.some(({ time }) => time < start || time > end)
  )
    fail(`waypoints must cover the scene occurrence source range ${start} through ${end} seconds.`);
  const maximumPossibleSamples = projectFrameCount(timeline, clip) + request.waypoints.length + 2;
  if (maximumPossibleSamples > MAX_SAMPLES)
    fail(
      `scene occurrence requires at least ${maximumPossibleSamples} bounded frame and waypoint samples; the limit is ${MAX_SAMPLES}.`,
      'SCENE_REACH_SAMPLE_LIMIT',
    );
  const times = sourceTimes(timeline, clip);
  for (const { time } of request.waypoints) times.push(time);
  const sampleTimes = [...new Set(times.map((time) => Number(time.toFixed(12))))].sort((a, b) => a - b);
  if (sampleTimes.length > MAX_SAMPLES)
    fail(
      `scene occurrence requires ${sampleTimes.length} samples; the bounded limit is ${MAX_SAMPLES}.`,
      'SCENE_REACH_SAMPLE_LIMIT',
    );

  const poses = sampleTimes.map((time) =>
    solvePose(request.root, request.lengths, request.pole, samplePosition(request.waypoints, time), time),
  );
  const rejectedSamples = poses
    .filter(({ rejected }) => rejected)
    .map(({ time, target, rejected, distance }) => ({ time, target, reason: rejected, distance }));
  if (rejectedSamples.length) {
    const error = new TypeError(
      `SCENE_REACH_UNREACHABLE: ${rejectedSamples.length} sampled targets are singular or unreachable.`,
    );
    error.code = 'SCENE_REACH_UNREACHABLE';
    error.diagnostics = { rejectedSamples };
    throw error;
  }
  let previousUpper;
  let previousLower;
  let minimumUpperHemisphereDot = 1;
  let minimumLowerHemisphereDot = 1;
  for (const pose of poses) {
    pose.upperWorld = hemisphere(pose.upperWorld, previousUpper);
    pose.lowerLocal = hemisphere(pose.lowerLocal, previousLower);
    if (previousUpper)
      minimumUpperHemisphereDot = Math.min(minimumUpperHemisphereDot, dot(pose.upperWorld, previousUpper));
    if (previousLower)
      minimumLowerHemisphereDot = Math.min(minimumLowerHemisphereDot, dot(pose.lowerLocal, previousLower));
    previousUpper = pose.upperWorld;
    previousLower = pose.lowerLocal;
  }
  if (minimumUpperHemisphereDot < -1e-10 || minimumLowerHemisphereDot < -1e-10)
    fail('generated quaternion keys contain an antipodal sign discontinuity.', 'SCENE_REACH_QUATERNION_DISCONTINUITY');
  const upperKeys = poses.map(({ time, upperWorld }) => ({ time, value: upperWorld }));
  const lowerKeys = poses.map(({ time, lowerLocal }) => ({ time, value: lowerLocal }));
  const sampledUpper = (time) => sampleSceneChannel('quaternion', [0, 0, 0, 1], upperKeys, time);
  const sampledLower = (time) => sampleSceneChannel('quaternion', [0, 0, 0, 1], lowerKeys, time);
  const samples = poses.map(({ time, target }) => {
    const upper = sampledUpper(time);
    const lower = multiplyQuaternion(upper, sampledLower(time));
    const wrist = add(
      request.root,
      add(rotateVector(upper, [request.lengths[0], 0, 0]), rotateVector(lower, [request.lengths[1], 0, 0])),
    );
    const elbow = add(request.root, rotateVector(upper, [request.lengths[0], 0, 0]));
    const wristError = length(subtract(wrist, target));
    return {
      sourceTimeSeconds: time,
      target,
      elbow,
      wrist,
      upperLength: length(subtract(elbow, request.root)),
      lowerLength: length(subtract(wrist, elbow)),
      wristError,
    };
  });
  const maxWristError = Math.max(...samples.map(({ wristError }) => wristError));
  const maxUpperLengthError = Math.max(...samples.map(({ upperLength }) => Math.abs(upperLength - request.lengths[0])));
  const maxLowerLengthError = Math.max(...samples.map(({ lowerLength }) => Math.abs(lowerLength - request.lengths[1])));
  if (
    ![maxWristError, maxUpperLengthError, maxLowerLengthError].every(Number.isFinite) ||
    maxWristError > 1.5e-8 ||
    maxUpperLengthError > 1.5e-8 ||
    maxLowerLengthError > 1.5e-8
  )
    fail(
      'forward evaluation of generated quaternion curves exceeded the 1.5e-8 unit tolerance.',
      'SCENE_REACH_FORWARD_CHECK',
    );

  const operations = [
    {
      type: 'set-scene-keyframes',
      trackId: request.trackId,
      clipId: request.clipId,
      target: request.upperTarget,
      property: 'quaternion',
      keyframes: upperKeys,
    },
    {
      type: 'set-scene-keyframes',
      trackId: request.trackId,
      clipId: request.clipId,
      target: request.lowerTarget,
      property: 'quaternion',
      keyframes: lowerKeys,
    },
  ];
  const preview = previewTimelineEdit(timeline, operations, { projectPath, includePlan: true });
  return {
    schemaVersion: 1,
    type: 'scene-reach-plan',
    reviewRequired: true,
    baseTimelineSha256: timelineFingerprint(timeline),
    operations,
    preview,
    diagnostics: {
      sampleCount: samples.length,
      sourceTimeRange: [start, end],
      projectFps: timeline.project.fps,
      maxWristError,
      maxUpperLengthError,
      maxLowerLengthError,
      minimumUpperHemisphereDot,
      minimumLowerHemisphereDot,
      samples,
      rejectedSamples: [],
      rigAgreement: RIG_AGREEMENT,
      rigHierarchyVerified: false,
      rigDeclarationVerified: Boolean(sceneSource.rig),
      note: 'Descriptor controls cannot prove authored Object3D hierarchy, parent transforms, axis alignment, or unit scale; verify the declared rig before applying this review plan.',
    },
  };
}
