import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateSceneContacts, validateSceneContacts } from '../src/qa/scene-contacts.mjs';

const timeline = {
  project: { fps: '30000/1001' },
  tracks: [
    {
      id: 'visuals',
      kind: 'overlay',
      clips: [
        {
          id: 'shot',
          timelineStart: (2 * 1001) / 30000,
          durationSeconds: (12 * 1001) / 30000,
          scene3d: { source: 'scenes/shot/scene.json' },
        },
      ],
    },
  ],
};

function request() {
  return {
    schemaVersion: 1,
    trackId: 'visuals',
    clipId: 'shot',
    landmarks: [
      { id: 'heel', object: 'heel', point: [0, 0, 0] },
      { id: 'toe', object: 'toe', point: [0, 0, 0] },
      { id: 'palm', object: 'palm', point: [0, 0, 0] },
      { id: 'grip', object: 'handle', point: [0.2, 0, 0] },
    ],
    contacts: [
      {
        id: 'plant',
        startFrame: 4,
        endFrameExclusive: 12,
        points: ['heel', 'toe'],
        maxWorldError: 0.01,
        maxDriftPx: 2,
        requireInFrame: true,
      },
      {
        id: 'grip',
        startFrame: 4,
        endFrameExclusive: 12,
        points: ['palm'],
        target: 'grip',
        expectedRelativeQuaternion: [0, 0, 0, 1],
        maxAngleDegrees: 5,
        maxWorldError: 0.01,
        maxDriftPx: 2,
        requireInFrame: true,
      },
    ],
  };
}

const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const projection = [1.358, 0, 0, 0, 0, 2.414, 0, 0, 0, 0, -1.0002, -1, 0, 0, -0.20002, 0];

function samples({ footFrame, rotateFrame, missFrame, reasonFrame } = {}) {
  return Array.from({ length: 8 }, (_, index) => {
    const projectFrame = index + 4;
    const moved = projectFrame === footFrame;
    const rotated = projectFrame === rotateFrame;
    const missed = projectFrame === missFrame;
    const view = [...identity];
    view[12] = -projectFrame * 0.02;
    view[14] = -4;
    const quaternion = rotated ? [0, 0, Math.SQRT1_2, Math.SQRT1_2] : [0, 0, 0, 1];
    const common = {
      visible: true,
      inFrustum: true,
      behindCamera: false,
      singular: false,
      sheared: false,
      mirrored: false,
    };
    const points = [
      { id: 'heel', world: [-0.1 + (moved ? 0.1 : 0), -0.4, 0], worldQuaternion: [0, 0, 0, 1], ...common },
      { id: 'toe', world: [0.1 + (moved ? 0.1 : 0), -0.4, 0], worldQuaternion: [0, 0, 0, 1], ...common },
      { id: 'palm', world: [0.2 + (missed ? 0.1 : 0), 0.2, 0], worldQuaternion: quaternion, ...common },
      { id: 'grip', world: [0.2, 0.2, 0], worldQuaternion: [0, 0, 0, 1], ...common },
    ];
    if (projectFrame === reasonFrame) points[0] = { id: 'heel', reason: 'ambiguous-object' };
    return {
      projectFrame,
      sourceTimeSeconds: (projectFrame * 1001) / 30000,
      cameraView: view,
      cameraProjection: projection,
      points,
    };
  });
}

test('scene contacts validate unique bounded landmarks and half-open occurrence intervals', () => {
  assert.equal(validateSceneContacts(timeline, request()).clip.id, 'shot');
  assert.throws(() => validateSceneContacts(timeline, { ...request(), extra: true }), /unknown field/);
  const invalid = request();
  invalid.contacts[0].endFrameExclusive = 15;
  assert.throws(() => validateSceneContacts(timeline, invalid), /inside its occurrence/);
  const repeated = request();
  repeated.landmarks.push(repeated.landmarks[0]);
  assert.throws(() => validateSceneContacts(timeline, repeated), /duplicated/);
  const oversizedTimeline = structuredClone(timeline);
  oversizedTimeline.tracks[0].clips[0].durationSeconds = (400 * 1001) / 30000;
  const oversizedRequest = request();
  oversizedRequest.contacts = [{ ...oversizedRequest.contacts[0], startFrame: 2, endFrameExclusive: 303 }];
  assert.throws(() => validateSceneContacts(oversizedTimeline, oversizedRequest), /at most 300 unique project frames/);
});

test('contact diagnostics compensate camera motion, find planted slip and orientation or grip errors at exact frames', () => {
  const input = request();
  const good = evaluateSceneContacts(input, samples(), { width: 320, height: 180 });
  assert.equal(good.passed, true, JSON.stringify(good));
  assert(good.contacts.every(({ worstDrift }) => worstDrift.value < 1e-9));

  const slip = evaluateSceneContacts(input, samples({ footFrame: 8 }), { width: 320, height: 180 });
  const plant = slip.contacts.find(({ id }) => id === 'plant');
  assert.equal(plant.passed, false);
  assert.equal(plant.firstFailure.projectFrame, 8);
  assert(Math.abs(plant.worstWorldError.value - 0.1) < 1e-12);
  assert(Math.abs(plant.worstDrift.value - 5.43) < 0.02);

  const orientation = evaluateSceneContacts(input, samples({ rotateFrame: 10 }), { width: 320, height: 180 });
  const grip = orientation.contacts.find(({ id }) => id === 'grip');
  assert.equal(grip.firstFailure.projectFrame, 10);
  assert(Math.abs(grip.worstAngle.value - 90) < 1e-8);

  const miss = evaluateSceneContacts(input, samples({ missFrame: 11 }), { width: 320, height: 180 });
  assert.equal(miss.contacts.find(({ id }) => id === 'grip').firstFailure.projectFrame, 11);
  assert.equal(evaluateSceneContacts(input, samples({ reasonFrame: 8 }), { width: 320, height: 180 }).passed, null);
  assert.equal(evaluateSceneContacts(input, samples({ missFrame: 12 }), { width: 320, height: 180 }).passed, true);

  for (const [field, value, reason] of [
    ['visible', false, 'hidden-ancestor'],
    ['behindCamera', true, 'behind-camera'],
    ['occlusion', 'blocked', 'occluded-by-declared-blocker'],
    ['occlusion', 'unsupported-blocker', 'unsupported-blocker'],
  ]) {
    const unobservable = samples();
    unobservable[0].points[0][field] = value;
    const report = evaluateSceneContacts(input, unobservable, { width: 320, height: 180 });
    assert.equal(report.passed, null);
    assert.equal(report.contacts[0].frames[0].reason, reason);
  }

  const mirrored = samples({ rotateFrame: 10 });
  const palm = mirrored[6].points.find(({ id }) => id === 'palm');
  palm.mirrored = true;
  assert.equal(evaluateSceneContacts(input, mirrored, { width: 320, height: 180 }).contacts[1].passed, null);
});
