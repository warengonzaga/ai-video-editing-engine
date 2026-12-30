import { frameRateNumber } from '../media/frame-rate.mjs';
import { frameToSeconds } from '../media/frame-time.mjs';
import { previewTimelineEdit } from '../timeline/edit.mjs';
import { timelineFingerprint } from '../timeline/fingerprint.mjs';
import { validateTimeline } from '../timeline/validate.mjs';
import { easeQuintic, swingArch } from './motion-primitives.mjs';
import { readTimelineScenes } from './sources.mjs';
import {
  add,
  dot,
  hemisphere,
  inverseQuaternion,
  length,
  multiplyQuaternion,
  rotateVector,
  solveTwoLink,
  subtract,
} from './two-link.mjs';

const ID = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/;
const MAX_ACTIONS = 32;
const MAX_FRAMES = 300;
const EPS = 1e-8;
const record = (v) =>
  v !== null &&
  typeof v === 'object' &&
  !Array.isArray(v) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(v));
const vec3 = (v) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
const unitQ = (v) =>
  Array.isArray(v) && v.length === 4 && v.every(Number.isFinite) && Math.abs(Math.hypot(...v) - 1) < 1e-5;
const fail = (message, code = 'SCENE_MOTION_INVALID') => {
  const error = new TypeError(`${code}: ${message}`);
  error.code = code;
  throw error;
};
const interpolateVector = (from, to, amount) => from.map((value, axis) => value + (to[axis] - value) * amount);
const interpolateQuaternion = (from, to, amount) => {
  const target = dot(from, to) < 0 ? to.map((value) => -value) : to;
  const value = from.map((component, index) => component + (target[index] - component) * amount);
  const magnitude = Math.hypot(...value);
  return value.map((component) => component / magnitude);
};
const poseStartValue = (keys, time, fallback) =>
  [...keys].reverse().find((key) => Math.abs(key.time - time) <= EPS)?.value ??
  [...keys].reverse().find((key) => key.time < time - EPS)?.value ??
  fallback;

function validateRequest(request) {
  const allowed = [
    'schemaVersion',
    'trackId',
    'clipId',
    'root',
    'floorY',
    'legs',
    'jointLimits',
    'actions',
    'replaceExisting',
  ];
  if (!record(request) || Object.keys(request).some((key) => !allowed.includes(key)) || request.schemaVersion !== 1)
    fail('request must be a schemaVersion 1 object with supported fields.');
  for (const key of ['trackId', 'clipId', 'root'])
    if (typeof request[key] !== 'string' || !ID.test(request[key])) fail(`${key} must be an identifier.`);
  if (!Number.isFinite(request.floorY) || !Array.isArray(request.legs) || request.legs.length !== 2)
    fail('floorY must be finite and legs must contain exactly two chains.');
  if (!Array.isArray(request.actions) || request.actions.length < 1 || request.actions.length > MAX_ACTIONS)
    fail(`actions must contain 1–${MAX_ACTIONS} entries.`);
  if (request.replaceExisting !== undefined && typeof request.replaceExisting !== 'boolean')
    fail('replaceExisting must be boolean.');
  const legIds = new Set();
  for (const leg of request.legs) {
    if (!record(leg)) fail('each leg must be an object.');
    if (!['left', 'right'].includes(leg.id))
      fail('v1 leg ids must be left and right so alternating steps are unambiguous.');
    if (
      !record(leg) ||
      Object.keys(leg).some((key) => !['id', 'upper', 'lower', 'end', 'heel', 'toe', 'pole'].includes(key)) ||
      ['id', 'upper', 'lower', 'end', 'heel', 'toe'].some(
        (key) => typeof leg[key] !== 'string' || !ID.test(leg[key]),
      ) ||
      !vec3(leg.pole) ||
      Math.hypot(...leg.pole) < EPS ||
      legIds.has(leg.id)
    )
      fail('each leg needs unique ids, declared joint/landmark identifiers and a nonzero pole.');
    legIds.add(leg.id);
  }
  const actionEnds = { lower: -Infinity, upper: -Infinity };
  for (const [index, action] of request.actions.entries()) {
    const group = ['pose', 'gesture', 'reach', 'hold'].includes(action?.type) ? 'upper' : 'lower';
    if (
      !record(action) ||
      !['idle', 'walk', 'run', 'turn', 'pose', 'gesture', 'reach', 'hold'].includes(action.type) ||
      !Number.isInteger(action.startFrame) ||
      !Number.isInteger(action.endFrameExclusive) ||
      action.startFrame < 0 ||
      action.endFrameExclusive <= action.startFrame ||
      action.startFrame < actionEnds[group]
    )
      fail(`action ${index} must be a supported, ordered, nonoverlapping half-open frame interval.`);
    const fields =
      action.type === 'walk' || action.type === 'run'
        ? ['type', 'startFrame', 'endFrameExclusive', 'steps', 'stride', 'lift', 'firstFoot']
        : action.type === 'turn'
          ? ['type', 'startFrame', 'endFrameExclusive', 'yawDegrees', 'firstFoot']
          : action.type === 'reach' || action.type === 'hold'
            ? [
                'type',
                'startFrame',
                'endFrameExclusive',
                'upper',
                'lower',
                'end',
                'pole',
                'target',
                'palmOffset',
                'palm',
                'targetObject',
                'targetPoint',
                'targetQuaternion',
                'expectedRelativeQuaternion',
                ...(action.type === 'hold' ? ['releaseFrames'] : []),
              ]
            : ['type', 'startFrame', 'endFrameExclusive', ...(group === 'upper' ? ['joints'] : [])];
    if (Object.keys(action).some((key) => !fields.includes(key))) fail(`action ${index} contains unsupported fields.`);
    if (
      ['walk', 'run'].includes(action.type) &&
      (!Number.isInteger(action.steps) ||
        action.steps < 1 ||
        !Number.isFinite(action.stride) ||
        action.stride <= 0 ||
        !Number.isFinite(action.lift) ||
        action.lift < 0 ||
        (action.type === 'run' && action.lift === 0) ||
        !['left', 'right'].includes(action.firstFoot))
    )
      fail(`action ${index} needs positive integer steps, positive stride and nonnegative lift.`);
    if (
      action.type === 'turn' &&
      (!Number.isFinite(action.yawDegrees) || !['left', 'right'].includes(action.firstFoot))
    )
      fail(`action ${index} needs finite yawDegrees and firstFoot left or right.`);
    if (
      ['reach', 'hold'].includes(action.type) &&
      (['upper', 'lower', 'end', 'palm', 'targetObject'].some(
        (key) => typeof action[key] !== 'string' || !ID.test(action[key]),
      ) ||
        !vec3(action.pole) ||
        Math.hypot(...action.pole) < EPS ||
        !vec3(action.target) ||
        !vec3(action.palmOffset) ||
        !vec3(action.targetPoint) ||
        !unitQ(action.targetQuaternion) ||
        !unitQ(action.expectedRelativeQuaternion) ||
        (action.type === 'hold' &&
          action.releaseFrames !== undefined &&
          (!Number.isInteger(action.releaseFrames) || action.releaseFrames < 0 || action.releaseFrames > 120)))
    )
      fail(
        `action ${index} needs a valid fixed two-link target, palm marker, target object, unit orientations, and bounded release.`,
      );
    if (
      ['pose', 'gesture'].includes(action.type) &&
      (!record(action.joints) || Object.entries(action.joints).some(([id, q]) => !ID.test(id) || !unitQ(q)))
    )
      fail(`action ${index} needs a joints map of unit quaternions.`);
    actionEnds[group] = action.endFrameExclusive;
  }
  if (
    request.jointLimits !== undefined &&
    (!record(request.jointLimits) ||
      Object.entries(request.jointLimits).some(
        ([id, item]) =>
          !ID.test(id) ||
          !record(item) ||
          Object.keys(item).some((key) => key !== 'maxFromRestDegrees') ||
          !Number.isFinite(item.maxFromRestDegrees) ||
          item.maxFromRestDegrees < 0 ||
          item.maxFromRestDegrees > 180,
      ))
  )
    fail('jointLimits must map joint ids to maxFromRestDegrees in [0,180].');
}

const yawQ = (radians) => [0, Math.sin(radians / 2), 0, Math.cos(radians / 2)];

/** Compile a bounded deterministic locomotion request into ordinary editable scene keyframes. */
export function planSceneMotion(timeline, request, { projectPath } = {}) {
  validateTimeline(timeline);
  validateRequest(request);
  if (typeof projectPath !== 'string' || !projectPath) fail('projectPath is required to resolve the authored rig.');
  const track = timeline.tracks.find(({ id }) => id === request.trackId);
  const clip = track?.clips.find(({ id }) => id === request.clipId);
  if (!clip?.scene3d) fail(`unknown scene occurrence ${request.trackId}/${request.clipId}.`);
  const scene = readTimelineScenes(projectPath, timeline).get(clip.scene3d.source);
  if (!scene?.rig) fail('scene occurrence must declare a validated rig.');
  const descriptor = scene.descriptor;
  const rootJoint = scene.rig.joints.find(({ id }) => id === request.root);
  const rootControl = descriptor.controls.find(({ id }) => id === request.root);
  if (
    !rootJoint ||
    rootJoint.parent !== null ||
    rootJoint.offset.some((v) => Math.abs(v) > EPS) ||
    !rootControl ||
    rootControl.kind !== 'object' ||
    !rootControl.defaults.position ||
    !rootControl.defaults.quaternion
  )
    fail('root must be the rig root with declared position and quaternion channels.');
  const joints = new Map(scene.rig.joints.map((joint) => [joint.id, joint]));
  const landmarks = new Map(scene.rig.landmarks.map((landmark) => [landmark.id, landmark]));
  const legs = request.legs.map((leg) => {
    const upper = joints.get(leg.upper),
      lower = joints.get(leg.lower),
      end = joints.get(leg.end);
    const findControl = (id) => descriptor.controls.find((control) => control.id === id);
    if (
      !upper ||
      !lower ||
      !end ||
      upper.parent !== request.root ||
      lower.parent !== upper.id ||
      end.parent !== lower.id ||
      !findControl(upper.id)?.defaults.quaternion ||
      !findControl(lower.id)?.defaults.quaternion ||
      !findControl(end.id)?.defaults.quaternion ||
      lower.offset[0] <= EPS ||
      Math.abs(lower.offset[1]) > EPS ||
      Math.abs(lower.offset[2]) > EPS ||
      end.offset[0] <= EPS ||
      Math.abs(end.offset[1]) > EPS ||
      Math.abs(end.offset[2]) > EPS ||
      !landmarks.has(leg.heel) ||
      !landmarks.has(leg.toe) ||
      landmarks.get(leg.heel).joint !== end.id ||
      landmarks.get(leg.toe).joint !== end.id
    )
      fail(`leg ${leg.id} must be a fixed positive-X root/upper/lower/end rig with heel and toe on its end joint.`);
    return {
      ...leg,
      upperJoint: upper,
      lowerJoint: lower,
      endJoint: end,
      upperLength: length(lower.offset),
      lowerLength: length(end.offset),
    };
  });
  const armActions = request.actions.filter((action) => action.type === 'reach' || action.type === 'hold');
  const armChains = new Map();
  for (const action of armActions) {
    const upper = joints.get(action.upper),
      lower = joints.get(action.lower),
      end = joints.get(action.end);
    const palm = landmarks.get(action.palm);
    const control = (id) => descriptor.controls.find((item) => item.id === id);
    if (
      !upper ||
      !lower ||
      !end ||
      upper.parent !== request.root ||
      lower.parent !== upper.id ||
      end.parent !== lower.id ||
      lower.offset[0] <= EPS ||
      Math.abs(lower.offset[1]) > EPS ||
      Math.abs(lower.offset[2]) > EPS ||
      end.offset[0] <= EPS ||
      Math.abs(end.offset[1]) > EPS ||
      Math.abs(end.offset[2]) > EPS ||
      palm?.joint !== end.id ||
      palm.point.some((value, index) => Math.abs(value - action.palmOffset[index]) > EPS) ||
      [upper, lower, end].some(({ id }) => !control(id)?.defaults.quaternion)
    )
      fail(
        `arm action ${action.type} must use a fixed positive-X chain and its palm offset must match the authored landmark on the end joint.`,
      );
    const key = `${upper.id}/${lower.id}/${end.id}`;
    const existing = armChains.get(key);
    if (existing && (existing.upper.id !== upper.id || existing.lower.id !== lower.id || existing.end.id !== end.id))
      fail('arm action chain ownership is ambiguous.');
    armChains.set(key, {
      key,
      upper,
      lower,
      end,
      upperLength: length(lower.offset),
      lowerLength: length(end.offset),
      palm: action.palm,
    });
  }
  if (
    request.actions.some(
      (a) =>
        a.endFrameExclusive >
        Math.ceil((clip.timelineStart + clip.durationSeconds) * frameRateNumber(timeline.project.fps) - 1e-8),
    )
  )
    fail('action frame interval extends beyond the scene occurrence.');
  const firstFrame = Math.ceil(clip.timelineStart * frameRateNumber(timeline.project.fps) - 1e-8);
  if (request.actions.some((a) => a.startFrame < firstFrame))
    fail('action frame interval begins before the scene occurrence.');
  if (
    armActions.some(
      (action) =>
        action.type === 'hold' &&
        action.endFrameExclusive + (action.releaseFrames ?? 0) >
          Math.ceil((clip.timelineStart + clip.durationSeconds) * frameRateNumber(timeline.project.fps) - 1e-8),
    )
  )
    fail('hold release extends beyond the scene occurrence.');
  const lastFrame = Math.floor(
    (clip.timelineStart + clip.durationSeconds) * frameRateNumber(timeline.project.fps) + 1e-8,
  );
  const count = lastFrame - firstFrame + 1;
  const hasFractionalEnd =
    Math.abs(frameToSeconds(lastFrame, timeline.project.fps) - (clip.timelineStart + clip.durationSeconds)) > EPS;
  if (count + (hasFractionalEnd ? 1 : 0) > MAX_FRAMES)
    fail(
      `scene occurrence has ${count + (hasFractionalEnd ? 1 : 0)} project-frame and boundary samples; planner limit is ${MAX_FRAMES}.`,
      'SCENE_MOTION_SAMPLE_LIMIT',
    );
  const controls = new Map(descriptor.controls.map((control) => [control.id, control]));
  for (const id of Object.keys(request.jointLimits ?? {}))
    if (!controls.get(id)?.defaults.quaternion) fail(`joint limit references undeclared quaternion control ${id}.`);
  const owned = new Map([[request.root, new Set(['position', 'quaternion'])]]);
  for (const leg of legs) for (const id of [leg.upper, leg.lower, leg.end]) owned.set(id, new Set(['quaternion']));
  for (const chain of armChains.values())
    for (const id of [chain.upper.id, chain.lower.id, chain.end.id]) {
      if (owned.has(id)) fail(`motion joint ${id} is claimed by more than one chain.`);
      owned.set(id, new Set(['quaternion']));
    }
  const chainOwned = new Set(owned.keys());
  for (const action of request.actions)
    for (const id of Object.keys(action.joints ?? {})) {
      if (!controls.get(id)?.defaults.quaternion) fail(`pose joint ${id} has no declared quaternion channel.`);
      if (id === request.root) fail('pose and gesture actions cannot write the root owned by lower-body motion.');
      if (chainOwned.has(id)) fail(`pose joint ${id} conflicts with a locomotion or reach chain.`);
      owned.set(id, new Set(['quaternion']));
    }
  const oldKeys = clip.scene3d.keyframes ?? {};
  const conflicts = [...owned].flatMap(([id, props]) =>
    [...props].filter((prop) => oldKeys[id]?.[prop]?.length).map((prop) => `${id}.${prop}`),
  );
  if (conflicts.length && request.replaceExisting !== true)
    fail(`existing owned curves require replaceExisting: true (${conflicts.join(', ')}).`);
  if ((clip.scene3d.animations ?? []).some(({ target }) => owned.has(target)))
    fail('embedded animation conflicts with a generated motion joint.');

  const qKeys = new Map([...owned.keys()].filter((id) => id !== request.root).map((id) => [id, []]));
  const rootPosKeys = [],
    rootQKeys = [];
  const baseline = new Map();
  for (const leg of legs) {
    const upperDefault = controls.get(leg.upper).defaults.quaternion;
    const lowerDefault = controls.get(leg.lower).defaults.quaternion;
    const endDefault = controls.get(leg.end).defaults.quaternion;
    const rootDefault = rootControl.defaults.quaternion;
    const upperWorld = multiplyQuaternion(rootDefault, upperDefault);
    const lowerWorld = multiplyQuaternion(upperWorld, lowerDefault);
    const endWorld = multiplyQuaternion(lowerWorld, endDefault);
    const pivot = add(
      rootControl.defaults.position,
      add(
        rotateVector(rootDefault, leg.upperJoint.offset),
        add(rotateVector(upperWorld, leg.lowerJoint.offset), rotateVector(lowerWorld, leg.endJoint.offset)),
      ),
    );
    baseline.set(leg.id, {
      pivot,
      orientation: endWorld,
      heel: landmarks.get(leg.heel).point,
      toe: landmarks.get(leg.toe).point,
    });
  }
  const armBaseline = new Map();
  for (const chain of armChains.values()) {
    const upperQ = controls.get(chain.upper.id).defaults.quaternion;
    const lowerQ = controls.get(chain.lower.id).defaults.quaternion;
    const endQ = controls.get(chain.end.id).defaults.quaternion;
    const rootQ = rootControl.defaults.quaternion;
    const upperWorld = multiplyQuaternion(rootQ, upperQ);
    const lowerWorld = multiplyQuaternion(upperWorld, lowerQ);
    const endWorld = multiplyQuaternion(lowerWorld, endQ);
    const wrist = add(
      rootControl.defaults.position,
      add(
        rotateVector(rootQ, chain.upper.offset),
        add(rotateVector(upperWorld, chain.lower.offset), rotateVector(lowerWorld, chain.end.offset)),
      ),
    );
    armBaseline.set(chain.key, { wrist, orientation: endWorld });
  }
  const samples = [];
  const frameNumbers = Array.from({ length: count }, (_, i) => firstFrame + i);
  if (hasFractionalEnd) frameNumbers.push(lastFrame + 1);
  for (const frame of frameNumbers) {
    const lowerAction =
      request.actions.find(
        (a) => !['pose', 'gesture'].includes(a.type) && frame >= a.startFrame && frame < a.endFrameExclusive,
      ) ?? null;
    const projectSeconds =
      frame > lastFrame ? clip.timelineStart + clip.durationSeconds : frameToSeconds(frame, timeline.project.fps);
    const sourceSeconds = (clip.compositionTimeOffsetSeconds ?? 0) + projectSeconds - clip.timelineStart;
    let rootDistance = 0,
      rootLift = 0,
      yaw = 0;
    const footAdvance = new Map(legs.map((leg) => [leg.id, 0]));
    const footLift = new Map(legs.map((leg) => [leg.id, 0]));
    for (const move of request.actions) {
      if (['walk', 'run'].includes(move.type) && frame >= move.startFrame) {
        const phase = Math.max(
          0,
          Math.min(move.steps, ((frame - move.startFrame) / (move.endFrameExclusive - move.startFrame)) * move.steps),
        );
        const completed = Math.min(move.steps, Math.floor(phase));
        const swing = completed < move.steps ? phase - completed : 0;
        const blend = easeQuintic(swing);
        rootDistance += move.stride * 0.5 * (completed + blend);
        if (move.type === 'run' && completed < move.steps) rootLift = Math.max(rootLift, move.lift * swingArch(swing));
        for (const leg of legs) {
          let stepsDone = 0;
          for (let stepIndex = 0; stepIndex < completed; stepIndex++) {
            const owner = stepIndex % 2 === 0 ? move.firstFoot : move.firstFoot === 'left' ? 'right' : 'left';
            if (owner === leg.id) stepsDone++;
          }
          const owner = completed % 2 === 0 ? move.firstFoot : move.firstFoot === 'left' ? 'right' : 'left';
          const active = completed < move.steps && owner === leg.id ? blend : 0;
          footAdvance.set(leg.id, footAdvance.get(leg.id) + move.stride * (stepsDone + active));
          if (active > 0) footLift.set(leg.id, Math.max(footLift.get(leg.id), move.lift * swingArch(swing)));
        }
      }
      if (move.type === 'turn' && frame >= move.startFrame) {
        const amount =
          frame >= move.endFrameExclusive
            ? 1
            : easeQuintic((frame - move.startFrame) / (move.endFrameExclusive - move.startFrame));
        yaw += ((move.yawDegrees * Math.PI) / 180) * amount;
        if (frame < move.endFrameExclusive) {
          const phase = ((frame - move.startFrame) / (move.endFrameExclusive - move.startFrame)) * 2;
          const step = Math.min(1, Math.floor(phase));
          const swing = phase - step;
          const movingLeg = step === 0 ? move.firstFoot : move.firstFoot === 'left' ? 'right' : 'left';
          footLift.set(movingLeg, Math.max(footLift.get(movingLeg), 0.04 * swingArch(swing)));
        }
      }
    }
    const rootPosition = add(rootControl.defaults.position, [rootDistance, rootLift, 0]);
    const rootRotation = multiplyQuaternion(rootControl.defaults.quaternion, yawQ(yaw));
    rootPosKeys.push({ time: sourceSeconds, value: rootPosition });
    rootQKeys.push({ time: sourceSeconds, value: hemisphere(rootRotation, rootQKeys.at(-1)?.value) });
    for (const chain of armChains.values()) {
      const base = armBaseline.get(chain.key);
      const palmOffset = armActions.find(
        (item) => item.upper === chain.upper.id && item.lower === chain.lower.id && item.end === chain.end.id,
      ).palmOffset;
      const homeContact = add(base.wrist, rotateVector(base.orientation, palmOffset));
      const chainActions = armActions.filter(
        (item) => item.upper === chain.upper.id && item.lower === chain.lower.id && item.end === chain.end.id,
      );
      const action = chainActions.filter((item) => item.startFrame <= frame).at(-1);
      let contact = homeContact,
        handOrientation = base.orientation;
      if (action) {
        const targetOrientation = multiplyQuaternion(action.targetQuaternion, action.expectedRelativeQuaternion);
        if (action.type === 'reach') {
          const u = Math.max(
            0,
            Math.min(1, (frame - action.startFrame) / (action.endFrameExclusive - action.startFrame)),
          );
          const amount = easeQuintic(u);
          contact = interpolateVector(homeContact, action.target, amount);
          handOrientation = interpolateQuaternion(base.orientation, targetOrientation, amount);
        } else if (frame < action.endFrameExclusive) {
          contact = action.target;
          handOrientation = targetOrientation;
        } else {
          const release = action.releaseFrames ?? 0;
          const amount =
            release > 0 && frame < action.endFrameExclusive + release
              ? 1 - easeQuintic((frame - action.endFrameExclusive) / release)
              : 0;
          contact = interpolateVector(homeContact, action.target, amount);
          handOrientation = interpolateQuaternion(base.orientation, targetOrientation, amount);
        }
      }
      const wristTarget = subtract(contact, rotateVector(handOrientation, palmOffset));
      const localTarget = rotateVector(inverseQuaternion(rootRotation), subtract(wristTarget, rootPosition));
      const solved = solveTwoLink(
        chain.upper.offset,
        [chain.upperLength, chain.lowerLength],
        action?.pole ?? chainActions[0].pole,
        localTarget,
        sourceSeconds,
      );
      if (solved.rejected)
        fail(`arm ${chain.upper.id} cannot reach frame ${frame}: ${solved.rejected}.`, 'SCENE_MOTION_UNREACHABLE');
      const upperLocal = hemisphere(solved.upperWorld, qKeys.get(chain.upper.id).at(-1)?.value);
      const lowerLocal = hemisphere(solved.lowerLocal, qKeys.get(chain.lower.id).at(-1)?.value);
      const lowerWorld = multiplyQuaternion(multiplyQuaternion(rootRotation, upperLocal), lowerLocal);
      const endLocal = multiplyQuaternion(inverseQuaternion(lowerWorld), handOrientation);
      qKeys.get(chain.upper.id).push({ time: sourceSeconds, value: upperLocal });
      qKeys.get(chain.lower.id).push({ time: sourceSeconds, value: lowerLocal });
      qKeys
        .get(chain.end.id)
        .push({ time: sourceSeconds, value: hemisphere(endLocal, qKeys.get(chain.end.id).at(-1)?.value) });
      const elbow = add(
        rootPosition,
        rotateVector(rootRotation, add(chain.upper.offset, rotateVector(upperLocal, chain.lower.offset))),
      );
      const wrist = add(elbow, rotateVector(lowerWorld, chain.end.offset));
      const actualContact = add(wrist, rotateVector(handOrientation, palmOffset));
      const error = length(subtract(actualContact, contact));
      if (error > 1e-5)
        fail(`arm ${chain.upper.id} palm target error at project frame ${frame}.`, 'SCENE_MOTION_FORWARD_CHECK');
      samples.push({
        frame,
        sourceTimeSeconds: sourceSeconds,
        kind: action?.type ?? 'arm-home',
        leg: chain.upper.id,
        target: contact,
        end: actualContact,
        error,
        planted: false,
      });
    }
    for (const leg of legs) {
      const base = baseline.get(leg.id);
      const targetWorld = add(base.pivot, [footAdvance.get(leg.id), footLift.get(leg.id) + rootLift, 0]);
      const invRoot = inverseQuaternion(rootRotation);
      const localHip = add(leg.upperJoint.offset, [0, 0, 0]);
      const localTarget = rotateVector(invRoot, subtract(targetWorld, rootPosition));
      const solved = solveTwoLink(localHip, [leg.upperLength, leg.lowerLength], leg.pole, localTarget, sourceSeconds);
      if (solved.rejected)
        fail(`leg ${leg.id} cannot reach frame ${frame}: ${solved.rejected}.`, 'SCENE_MOTION_UNREACHABLE');
      let upperLocal = solved.upperWorld;
      let lowerLocal = solved.lowerLocal;
      const upperKeys = qKeys.get(leg.upper),
        lowerKeys = qKeys.get(leg.lower),
        endKeys = qKeys.get(leg.end);
      upperLocal = hemisphere(upperLocal, upperKeys.at(-1)?.value);
      lowerLocal = hemisphere(lowerLocal, lowerKeys.at(-1)?.value);
      const lowerWorld = multiplyQuaternion(multiplyQuaternion(rootRotation, upperLocal), lowerLocal);
      const endLocal = multiplyQuaternion(inverseQuaternion(lowerWorld), base.orientation);
      upperKeys.push({ time: sourceSeconds, value: upperLocal });
      lowerKeys.push({ time: sourceSeconds, value: lowerLocal });
      endKeys.push({ time: sourceSeconds, value: hemisphere(endLocal, endKeys.at(-1)?.value) });
      const check = add(
        rootPosition,
        rotateVector(
          rootRotation,
          add(
            leg.upperJoint.offset,
            add(
              rotateVector(upperLocal, add(leg.lowerJoint.offset, rotateVector(lowerLocal, leg.endJoint.offset))),
              [0, 0, 0],
            ),
          ),
        ),
      );
      if (length(subtract(check, targetWorld)) > 1e-5)
        fail(`forward kinematics failed for ${leg.id} at frame ${frame}.`, 'SCENE_MOTION_FORWARD_CHECK');
      const hipWorld = add(rootPosition, rotateVector(rootRotation, leg.upperJoint.offset));
      const elbowWorld = add(
        hipWorld,
        rotateVector(multiplyQuaternion(rootRotation, upperLocal), leg.lowerJoint.offset),
      );
      const upperLengthError = Math.abs(length(subtract(elbowWorld, hipWorld)) - leg.upperLength);
      const lowerLengthError = Math.abs(length(subtract(check, elbowWorld)) - leg.lowerLength);
      if (upperLengthError > 1e-6 || lowerLengthError > 1e-6)
        fail(`leg ${leg.id} segment length changed at project frame ${frame}.`, 'SCENE_MOTION_SEGMENT_LENGTH');
      const heelWorld = add(check, rotateVector(base.orientation, landmarks.get(leg.heel).point));
      const toeWorld = add(check, rotateVector(base.orientation, landmarks.get(leg.toe).point));
      const soleMinimumY = Math.min(heelWorld[1], toeWorld[1]);
      if (soleMinimumY < request.floorY - 1e-6)
        fail(`leg ${leg.id} sole crosses floorY at project frame ${frame}.`, 'SCENE_MOTION_FLOOR_PENETRATION');
      let planted = true;
      if (lowerAction && ['walk', 'run'].includes(lowerAction.type)) {
        const phase = Math.max(
          0,
          Math.min(
            lowerAction.steps,
            ((frame - lowerAction.startFrame) / (lowerAction.endFrameExclusive - lowerAction.startFrame)) *
              lowerAction.steps,
          ),
        );
        const step = Math.min(lowerAction.steps - 1, Math.floor(phase));
        const movingLeg = step % 2 === 0 ? lowerAction.firstFoot : lowerAction.firstFoot === 'left' ? 'right' : 'left';
        planted = leg.id !== movingLeg && !(lowerAction.type === 'run' && rootLift > 0);
      } else if (lowerAction?.type === 'turn') {
        const phase = ((frame - lowerAction.startFrame) / (lowerAction.endFrameExclusive - lowerAction.startFrame)) * 2;
        const step = Math.min(1, Math.floor(phase));
        const movingLeg = step === 0 ? lowerAction.firstFoot : lowerAction.firstFoot === 'left' ? 'right' : 'left';
        planted = leg.id !== movingLeg;
      }
      samples.push({
        frame,
        sourceTimeSeconds: sourceSeconds,
        leg: leg.id,
        target: targetWorld,
        end: check,
        error: length(subtract(check, targetWorld)),
        upperLengthError,
        lowerLengthError,
        soleMinimumY,
        planted,
      });
    }
    for (const [id, keys] of qKeys) {
      if (
        legs.some((leg) => [leg.upper, leg.lower, leg.end].includes(id)) ||
        [...armChains.values()].some((chain) => [chain.upper.id, chain.lower.id, chain.end.id].includes(id))
      )
        continue;
      const pose = request.actions.find(
        (a) =>
          ['pose', 'gesture'].includes(a.type) &&
          frame >= a.startFrame &&
          frame < a.endFrameExclusive &&
          Object.hasOwn(a.joints, id),
      );
      if (pose) {
        const targetQ = pose.joints[id];
        const actionStartTime =
          (clip.compositionTimeOffsetSeconds ?? 0) +
          frameToSeconds(pose.startFrame, timeline.project.fps) -
          clip.timelineStart;
        const previousAction = request.actions.find(
          (action) =>
            ['pose', 'gesture'].includes(action.type) &&
            action.endFrameExclusive === pose.startFrame &&
            Object.hasOwn(action.joints, id),
        );
        const startQ = previousAction
          ? previousAction.type === 'gesture'
            ? poseStartValue(
                keys,
                (clip.compositionTimeOffsetSeconds ?? 0) +
                  frameToSeconds(previousAction.startFrame, timeline.project.fps) -
                  clip.timelineStart,
                controls.get(id).defaults.quaternion,
              )
            : previousAction.joints[id]
          : poseStartValue(keys, actionStartTime, controls.get(id).defaults.quaternion);
        const u = Math.max(0, Math.min(1, (frame - pose.startFrame) / (pose.endFrameExclusive - pose.startFrame)));
        const weight =
          pose.type === 'gesture'
            ? u < 0.75
              ? easeQuintic(u / 0.75)
              : 1 - easeQuintic((u - 0.75) / 0.25)
            : easeQuintic(u);
        const target = dot(startQ, targetQ) < 0 ? targetQ.map((value) => -value) : targetQ;
        const q = startQ.map((v, i) => v + (target[i] - v) * weight);
        const magnitude = Math.hypot(...q);
        keys.push({
          time: sourceSeconds,
          value: hemisphere(
            q.map((v) => v / magnitude),
            keys.at(-1)?.value,
          ),
        });
      } else {
        const endedPose = request.actions.find(
          (a) => ['pose', 'gesture'].includes(a.type) && a.endFrameExclusive === frame && Object.hasOwn(a.joints, id),
        );
        if (endedPose) {
          const actionStartTime =
            (clip.compositionTimeOffsetSeconds ?? 0) +
            frameToSeconds(endedPose.startFrame, timeline.project.fps) -
            clip.timelineStart;
          const startQ = poseStartValue(keys, actionStartTime, controls.get(id).defaults.quaternion);
          const value = endedPose.type === 'gesture' ? startQ : endedPose.joints[id];
          keys.push({ time: sourceSeconds, value: hemisphere(value, keys.at(-1)?.value) });
        } else if (keys.length < rootPosKeys.length) {
          keys.push({ time: sourceSeconds, value: keys.at(-1)?.value ?? controls.get(id).defaults.quaternion });
        }
      }
    }
  }
  for (const [id, keys] of qKeys) {
    if (keys.length !== frameNumbers.length) fail(`motion output for ${id} is incomplete.`);
    const limit = request.jointLimits?.[id]?.maxFromRestDegrees;
    if (limit !== undefined && !controls.get(id)) fail(`joint limit references undeclared joint ${id}.`);
    if (limit !== undefined)
      for (const [index, key] of keys.entries())
        if (
          (2 * Math.acos(Math.min(1, Math.abs(dot(key.value, controls.get(id).defaults.quaternion)))) * 180) / Math.PI >
          limit + 1e-5
        )
          fail(
            `joint ${id} exceeds maxFromRestDegrees at project frame ${frameNumbers[index]}.`,
            'SCENE_MOTION_JOINT_LIMIT',
          );
  }
  const rootLimit = request.jointLimits?.[request.root]?.maxFromRestDegrees;
  if (rootLimit !== undefined)
    for (const [index, key] of rootQKeys.entries())
      if (
        (2 * Math.acos(Math.min(1, Math.abs(dot(key.value, rootControl.defaults.quaternion)))) * 180) / Math.PI >
        rootLimit + 1e-5
      )
        fail(
          `joint ${request.root} exceeds maxFromRestDegrees at project frame ${frameNumbers[index]}.`,
          'SCENE_MOTION_JOINT_LIMIT',
        );
  const operations = [
    {
      type: 'set-scene-keyframes',
      trackId: request.trackId,
      clipId: request.clipId,
      target: request.root,
      property: 'position',
      keyframes: rootPosKeys,
    },
    {
      type: 'set-scene-keyframes',
      trackId: request.trackId,
      clipId: request.clipId,
      target: request.root,
      property: 'quaternion',
      keyframes: rootQKeys,
    },
    ...[...qKeys].map(([target, keyframes]) => ({
      type: 'set-scene-keyframes',
      trackId: request.trackId,
      clipId: request.clipId,
      target,
      property: 'quaternion',
      keyframes,
    })),
  ];
  const preview = previewTimelineEdit(timeline, operations, { projectPath, includePlan: true });
  const contactFrames = new Map(
    legs.map((leg) => [
      leg.id,
      samples
        .filter(
          (sample) =>
            sample.leg === leg.id &&
            sample.sourceTimeSeconds < (clip.compositionTimeOffsetSeconds ?? 0) + clip.durationSeconds - EPS &&
            sample.planted,
        )
        .map(({ frame }) => frame),
    ]),
  );
  const contacts = [];
  for (const leg of legs) {
    const frames = contactFrames.get(leg.id);
    let start = frames[0],
      previous = start;
    for (let index = 1; index <= frames.length; index++) {
      const frame = frames[index];
      if (frame === previous + 1) {
        previous = frame;
        continue;
      }
      if (start !== undefined && previous - start + 1 >= 2)
        contacts.push({
          id: `${leg.id}-plant-${start}`,
          startFrame: start,
          endFrameExclusive: previous + 1,
          points: [leg.heel, leg.toe],
          maxWorldError: 1e-5,
          maxDriftPx: 0.1,
          requireInFrame: true,
        });
      start = frame;
      previous = frame;
    }
  }
  const contactLandmarks = new Map();
  for (const action of armActions) {
    const targetId = `grip-${action.targetObject}`;
    contactLandmarks.set(action.palm, { id: action.palm, object: action.palm, point: [0, 0, 0] });
    contactLandmarks.set(targetId, { id: targetId, object: action.targetObject, point: action.targetPoint });
    if (action.type === 'hold')
      contacts.push({
        id: `${action.palm}-hold-${action.startFrame}`,
        startFrame: action.startFrame,
        endFrameExclusive: action.endFrameExclusive,
        points: [action.palm],
        target: targetId,
        expectedRelativeQuaternion: action.expectedRelativeQuaternion,
        maxAngleDegrees: 0.1,
        maxWorldError: 1e-5,
        maxDriftPx: 0.1,
        requireInFrame: true,
      });
  }
  if (contacts.length > 32)
    fail('generated planted-contact coverage exceeds 32 contact intervals.', 'SCENE_MOTION_CONTACT_LIMIT');
  const sceneContacts = {
    schemaVersion: 1,
    trackId: request.trackId,
    clipId: request.clipId,
    landmarks: [
      ...legs.flatMap((leg) => [leg.heel, leg.toe]).map((id) => ({ id, object: id, point: [0, 0, 0] })),
      ...contactLandmarks.values(),
    ],
    contacts,
  };
  const movementMetrics = request.actions
    .filter((action) => action.type === 'walk' || action.type === 'run')
    .map((action) => {
      const durationSeconds = frameToSeconds(action.endFrameExclusive - action.startFrame, timeline.project.fps);
      const distance = (action.stride * action.steps) / 2;
      return {
        type: action.type,
        startFrame: action.startFrame,
        endFrameExclusive: action.endFrameExclusive,
        distance,
        durationSeconds,
        averageSpeed: distance / durationSeconds,
        stepsPerMinute: (action.steps * 60) / durationSeconds,
      };
    });
  return {
    schemaVersion: 1,
    type: 'scene-motion-plan',
    reviewRequired: true,
    baseTimelineSha256: timelineFingerprint(timeline),
    operations,
    preview,
    sceneContacts,
    diagnostics: {
      projectFps: timeline.project.fps,
      sampleCount: frameNumbers.length,
      actionCount: request.actions.length,
      sampleRange: [frameNumbers[0], frameNumbers.at(-1)],
      maxForwardError: Math.max(0, ...samples.map(({ error }) => error)),
      maxUpperLengthError: Math.max(0, ...samples.map(({ upperLengthError = 0 }) => upperLengthError)),
      maxLowerLengthError: Math.max(0, ...samples.map(({ lowerLengthError = 0 }) => lowerLengthError)),
      minimumSoleY: Math.min(
        ...samples.flatMap(({ soleMinimumY }) => (Number.isFinite(soleMinimumY) ? [soleMinimumY] : [])),
      ),
      movementMetrics,
      suppliedJointLimits: Object.keys(request.jointLimits ?? {}),
      samples,
      limitations: [
        'Constrained authored Y-up, positive-X rig chains only.',
        'Generated curves are editable; rendered contact still requires sceneContacts frame proof.',
        'No terrain, balance physics, finger solving, or arbitrary skeletal retargeting.',
      ],
    },
  };
}
