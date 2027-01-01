import { frameRateNumber } from '../media/frame-rate.mjs';

/** @typedef {{ id: string, object: string, point: [number, number, number] }} SceneContactLandmark */
/** @typedef {{ id: string, startFrame: number, endFrameExclusive: number, points: string[], target?: string, expectedRelativeQuaternion?: [number, number, number, number], maxWorldError: number, maxDriftPx: number, maxAngleDegrees?: number, requireInFrame?: boolean }} SceneContactInterval */
/** @typedef {{ schemaVersion: 1, trackId: string, clipId: string, landmarks: SceneContactLandmark[], contacts: SceneContactInterval[], blockers?: string[] }} SceneContactsRequest */
/** @typedef {{ schemaVersion: 1, passed: boolean | null, contacts: object[] }} SceneContactsReport */

const REQUEST_KEYS = new Set(['schemaVersion', 'trackId', 'clipId', 'landmarks', 'contacts', 'blockers']);
const LANDMARK_KEYS = new Set(['id', 'object', 'point']);
const CONTACT_KEYS = new Set([
  'id',
  'startFrame',
  'endFrameExclusive',
  'points',
  'target',
  'expectedRelativeQuaternion',
  'maxWorldError',
  'maxDriftPx',
  'maxAngleDegrees',
  'requireInFrame',
]);

function fail(message) {
  throw new TypeError(`sceneContacts ${message}`);
}

function keysOnly(value, allowed, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`${label} must be an object.`);
  for (const key of Object.keys(value)) if (!allowed.has(key)) fail(`${label} has unknown field "${key}".`);
}

function id(value, label) {
  if (typeof value !== 'string' || !/^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/.test(value))
    fail(`${label} must be a stable identifier.`);
}

function vector(value, label, length = 3) {
  if (!Array.isArray(value) || value.length !== length || value.some((item) => !Number.isFinite(item)))
    fail(`${label} must contain ${length} finite numbers.`);
}

function nonnegative(value, label) {
  if (!Number.isFinite(value) || value < 0) fail(`${label} must be finite and nonnegative.`);
}

/** @param {object} timeline @param {SceneContactsRequest} request @returns {{ clip: object, fps: number, occurrenceStart: number, occurrenceEnd: number }} */
export function validateSceneContacts(timeline, request) {
  keysOnly(request, REQUEST_KEYS, 'request');
  if (request.schemaVersion !== 1) fail('schemaVersion must be 1.');
  id(request.trackId, 'trackId');
  id(request.clipId, 'clipId');
  const tracks = timeline.tracks.filter((track) => track.id === request.trackId);
  if (tracks.length !== 1) fail(`trackId "${request.trackId}" must resolve to one track.`);
  const clips = tracks[0].clips.filter((clip) => clip.id === request.clipId);
  if (clips.length !== 1 || !clips[0].scene3d)
    fail(`clipId "${request.clipId}" must resolve to one scene3d occurrence.`);
  const clip = clips[0];
  const fps = frameRateNumber(timeline.project.fps);
  const occurrenceStart = Math.ceil(clip.timelineStart * fps - 1e-8);
  const occurrenceEnd = Math.ceil((clip.timelineStart + clip.durationSeconds) * fps - 1e-8);
  if (!Array.isArray(request.landmarks) || request.landmarks.length < 1 || request.landmarks.length > 32)
    fail('landmarks must contain 1–32 entries.');
  const landmarkIds = new Set();
  for (const [index, landmark] of request.landmarks.entries()) {
    keysOnly(landmark, LANDMARK_KEYS, `landmarks[${index}]`);
    id(landmark.id, `landmarks[${index}].id`);
    id(landmark.object, `landmarks[${index}].object`);
    vector(landmark.point, `landmarks[${index}].point`);
    if (landmarkIds.has(landmark.id)) fail(`landmark id "${landmark.id}" is duplicated.`);
    landmarkIds.add(landmark.id);
  }
  if (!Array.isArray(request.contacts) || request.contacts.length < 1 || request.contacts.length > 32)
    fail('contacts must contain 1–32 entries.');
  const contactIds = new Set();
  for (const [index, contact] of request.contacts.entries()) {
    keysOnly(contact, CONTACT_KEYS, `contacts[${index}]`);
    id(contact.id, `contacts[${index}].id`);
    if (contactIds.has(contact.id)) fail(`contact id "${contact.id}" is duplicated.`);
    contactIds.add(contact.id);
    if (
      !Number.isSafeInteger(contact.startFrame) ||
      !Number.isSafeInteger(contact.endFrameExclusive) ||
      contact.startFrame < occurrenceStart ||
      contact.endFrameExclusive > occurrenceEnd ||
      contact.endFrameExclusive <= contact.startFrame
    )
      fail(`contact "${contact.id}" must use a nonempty integer half-open interval inside its occurrence.`);
    if (
      !Array.isArray(contact.points) ||
      contact.points.length < 1 ||
      contact.points.some((point) => !landmarkIds.has(point))
    )
      fail(`contact "${contact.id}" points must name declared landmarks.`);
    if (contact.target !== undefined && !landmarkIds.has(contact.target))
      fail(`contact "${contact.id}" target is unknown.`);
    if (contact.target !== undefined && contact.points.length !== 1)
      fail(`grip contact "${contact.id}" must name one point.`);
    if (contact.target === undefined && contact.endFrameExclusive - contact.startFrame < 2)
      fail(`plant contact "${contact.id}" must cover at least two frames.`);
    nonnegative(contact.maxWorldError, `contact "${contact.id}" maxWorldError`);
    nonnegative(contact.maxDriftPx, `contact "${contact.id}" maxDriftPx`);
    if (contact.requireInFrame !== undefined && typeof contact.requireInFrame !== 'boolean')
      fail(`contact "${contact.id}" requireInFrame must be boolean.`);
    if (contact.expectedRelativeQuaternion !== undefined) {
      vector(contact.expectedRelativeQuaternion, `contact "${contact.id}" expectedRelativeQuaternion`, 4);
      const magnitude = Math.hypot(...contact.expectedRelativeQuaternion);
      if (magnitude < 1e-12 || Math.abs(magnitude - 1) > 1e-6)
        fail(`contact "${contact.id}" expectedRelativeQuaternion must be normalized.`);
      nonnegative(contact.maxAngleDegrees, `contact "${contact.id}" maxAngleDegrees`);
    }
  }
  const intervals = request.contacts
    .map(({ startFrame, endFrameExclusive }) => [startFrame, endFrameExclusive])
    .sort(([leftStart, leftEnd], [rightStart, rightEnd]) => leftStart - rightStart || leftEnd - rightEnd);
  let coveredFrames = 0;
  let intervalStart;
  let intervalEnd;
  for (const [startFrame, endFrameExclusive] of intervals) {
    if (intervalEnd === undefined) {
      intervalStart = startFrame;
      intervalEnd = endFrameExclusive;
    } else if (startFrame <= intervalEnd) intervalEnd = Math.max(intervalEnd, endFrameExclusive);
    else {
      coveredFrames += intervalEnd - intervalStart;
      intervalStart = startFrame;
      intervalEnd = endFrameExclusive;
    }
    if (coveredFrames + intervalEnd - intervalStart > 300)
      fail('contact intervals may sample at most 300 unique project frames.');
  }
  coveredFrames += intervalEnd - intervalStart;
  if (coveredFrames > 300) fail('contact intervals may sample at most 300 unique project frames.');
  if (
    request.blockers !== undefined &&
    (!Array.isArray(request.blockers) ||
      request.blockers.length > 16 ||
      request.blockers.some((name) => typeof name !== 'string' || name.length < 1 || name.length > 128))
  )
    fail('blockers must contain up to 16 authored object names.');
  return { clip, fps, occurrenceStart, occurrenceEnd };
}

function multiply4(matrix, point) {
  const [x, y, z] = point;
  const w = 1;
  const out = [0, 0, 0, 0];
  for (let row = 0; row < 4; row++)
    out[row] = matrix[row] * x + matrix[4 + row] * y + matrix[8 + row] * z + matrix[12 + row] * w;
  return out;
}

function project(point, sample, width, height) {
  const view = multiply4(sample.cameraView, point);
  const clip = multiply4(sample.cameraProjection, view);
  if (!Number.isFinite(clip[3]) || Math.abs(clip[3]) < 1e-12) return undefined;
  const ndc = clip.slice(0, 3).map((value) => value / clip[3]);
  return { ndc, pixel: [((ndc[0] + 1) * width) / 2, ((1 - ndc[1]) * height) / 2] };
}

function distance(left, right) {
  return Math.hypot(left[0] - right[0], left[1] - right[1], left[2] - right[2]);
}

function quaternionAngle(actual, expected) {
  const dot = Math.abs(actual.reduce((sum, value, index) => sum + value * expected[index], 0));
  return (2 * Math.acos(Math.max(0, Math.min(1, dot))) * 180) / Math.PI;
}

function relativeQuaternion(point, target) {
  const [x, y, z, w] = point;
  const [a, b, c, d] = target;
  return [
    -a * w + d * x - c * y + b * z,
    -b * w + c * x + d * y - a * z,
    -c * w - b * x + a * y + d * z,
    d * w + a * x + b * y + c * z,
  ];
}

function worst(previous, current) {
  return !previous ||
    current.value > previous.value ||
    (current.value === previous.value && current.projectFrame < previous.projectFrame)
    ? current
    : previous;
}

/** @param {SceneContactsRequest} request @param {object[]} samples @param {{ width: number, height: number }} canvas @returns {SceneContactsReport} */
export function evaluateSceneContacts(request, samples, { width, height }) {
  const sampleByFrame = new Map(samples.map((sample) => [sample.projectFrame, sample]));
  const reports = request.contacts.map((contact) => {
    const expectedFrames = contact.endFrameExclusive - contact.startFrame;
    const anchorSample = sampleByFrame.get(contact.startFrame);
    const anchorPositions = new Map();
    if (anchorSample)
      for (const pointId of contact.target ? [] : contact.points) {
        const observed = anchorSample.points.find((point) => point.id === pointId && point.world);
        if (observed) anchorPositions.set(pointId, observed.world);
      }
    let checkedFrames = 0;
    let unobservableFrames = 0;
    let firstFailure;
    let worldWorst;
    let driftWorst;
    let angleWorst;
    const frames = [];
    for (let projectFrame = contact.startFrame; projectFrame < contact.endFrameExclusive; projectFrame++) {
      const sample = sampleByFrame.get(projectFrame);
      const observations = new Map((sample?.points ?? []).map((point) => [point.id, point]));
      const frame = { projectFrame, sourceTimeSeconds: sample?.sourceTimeSeconds, status: 'checked', points: [] };
      if (!sample?.cameraProjection || !sample.cameraView) {
        frame.status = 'unobservable';
        frame.reason = 'missing-frame-observation';
        unobservableFrames++;
        frames.push(frame);
        continue;
      }
      let failed = false;
      for (const pointId of contact.points) {
        const observed = observations.get(pointId);
        const target = contact.target ? observations.get(contact.target) : undefined;
        if (!observed?.world || (contact.target && !target?.world)) {
          frame.status = 'unobservable';
          frame.reason = observed?.reason ?? target?.reason ?? 'missing-object';
          unobservableFrames++;
          failed = true;
          break;
        }
        if (observed.visible === false || observed.inFrustum === false || observed.behindCamera) {
          const reason =
            observed.visible === false
              ? 'hidden-ancestor'
              : observed.behindCamera
                ? 'behind-camera'
                : 'outside-frustum';
          frame.points.push({ id: pointId, reason });
          if (contact.requireInFrame) {
            frame.status = 'unobservable';
            frame.reason = reason;
            unobservableFrames++;
            failed = true;
            break;
          }
        }
        if (contact.requireInFrame && observed.occlusion && observed.occlusion !== 'clear') {
          frame.status = 'unobservable';
          frame.reason = observed.occlusion === 'blocked' ? 'occluded-by-declared-blocker' : 'unsupported-blocker';
          unobservableFrames++;
          failed = true;
          break;
        }
        const expected = contact.target ? target.world : anchorPositions.get(pointId);
        if (!expected) {
          frame.status = 'unobservable';
          frame.reason = 'missing-contact-anchor';
          unobservableFrames++;
          failed = true;
          break;
        }
        const worldError = distance(observed.world, expected);
        const actualPixel = project(observed.world, sample, width, height)?.pixel;
        const expectedPixel = project(expected, sample, width, height)?.pixel;
        if (!actualPixel || !expectedPixel) {
          frame.status = 'unobservable';
          frame.reason = 'singular-camera-projection';
          unobservableFrames++;
          failed = true;
          break;
        }
        const driftPx = Math.hypot(actualPixel[0] - expectedPixel[0], actualPixel[1] - expectedPixel[1]);
        const metrics = {
          id: pointId,
          worldError,
          driftPx,
          worldThreshold: contact.maxWorldError,
          driftThresholdPx: contact.maxDriftPx,
          visible: observed.visible,
          inFrustum: observed.inFrustum,
          behindCamera: observed.behindCamera,
          ...(observed.occlusion ? { occlusion: observed.occlusion } : {}),
        };
        frame.points.push(metrics);
        const worldRecord = {
          projectFrame,
          sourceTimeSeconds: sample.sourceTimeSeconds,
          value: worldError,
          unit: 'world-units',
          threshold: contact.maxWorldError,
        };
        const driftRecord = {
          projectFrame,
          sourceTimeSeconds: sample.sourceTimeSeconds,
          value: driftPx,
          unit: 'pixels',
          threshold: contact.maxDriftPx,
        };
        worldWorst = worst(worldWorst, worldRecord);
        driftWorst = worst(driftWorst, driftRecord);
        if (worldError > contact.maxWorldError || driftPx > contact.maxDriftPx) {
          failed = true;
          if (!firstFailure)
            firstFailure = {
              projectFrame,
              sourceTimeSeconds: sample.sourceTimeSeconds,
              reason: worldError > contact.maxWorldError ? 'world-error' : 'screen-drift',
            };
        }
        if (contact.expectedRelativeQuaternion) {
          if (
            observed.singular ||
            observed.sheared ||
            observed.mirrored ||
            target?.singular ||
            target?.sheared ||
            target?.mirrored
          ) {
            frame.status = 'unobservable';
            frame.reason =
              observed.mirrored || target?.mirrored
                ? 'mirrored-basis'
                : observed.sheared || target?.sheared
                  ? 'sheared-basis'
                  : 'singular-basis';
            unobservableFrames++;
            failed = true;
            break;
          }
          const actual = contact.target
            ? relativeQuaternion(observed.worldQuaternion, target.worldQuaternion)
            : observed.worldQuaternion;
          const angleDegrees = quaternionAngle(actual, contact.expectedRelativeQuaternion);
          frame.points.at(-1).angleDegrees = angleDegrees;
          frame.points.at(-1).angleThresholdDegrees = contact.maxAngleDegrees;
          const angleRecord = {
            projectFrame,
            sourceTimeSeconds: sample.sourceTimeSeconds,
            value: angleDegrees,
            unit: 'degrees',
            threshold: contact.maxAngleDegrees,
          };
          angleWorst = worst(angleWorst, angleRecord);
          if (angleDegrees > contact.maxAngleDegrees) {
            failed = true;
            if (!firstFailure)
              firstFailure = { projectFrame, sourceTimeSeconds: sample.sourceTimeSeconds, reason: 'orientation-error' };
          }
        }
      }
      if (frame.status === 'checked') checkedFrames++;
      else if (!failed) unobservableFrames++;
      if (failed && frame.status === 'checked') frame.status = 'failed';
      frames.push(frame);
    }
    const incomplete = checkedFrames !== expectedFrames;
    const passed = firstFailure ? false : incomplete ? null : true;
    const suggestedProofFrames = [worldWorst, driftWorst, angleWorst]
      .filter(Boolean)
      .map(({ projectFrame }) => projectFrame);
    return {
      id: contact.id,
      startFrame: contact.startFrame,
      endFrameExclusive: contact.endFrameExclusive,
      expectedFrames,
      checkedFrames,
      unobservableFrames,
      passed,
      ...(firstFailure ? { firstFailure } : {}),
      ...(worldWorst ? { worstWorldError: worldWorst } : {}),
      ...(driftWorst ? { worstDrift: driftWorst } : {}),
      ...(angleWorst ? { worstAngle: angleWorst } : {}),
      suggestedProofFrames: [...new Set(suggestedProofFrames)].sort((a, b) => a - b),
      frames,
    };
  });
  const passed = reports.some((report) => report.passed === false)
    ? false
    : reports.every((report) => report.passed === true)
      ? true
      : null;
  return { schemaVersion: 1, passed, contacts: reports };
}
