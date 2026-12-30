import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateSceneCamera, validateSceneCamera } from '../src/qa/scene-camera.mjs';

const timeline = {
  project: { fps: 30 },
  tracks: [
    {
      id: 'overlay-main',
      clips: [{ id: 'shot', timelineStart: 0, durationSeconds: 1, scene3d: { source: 'scene.json' } }],
    },
  ],
};
const request = (overrides = {}) => ({
  schemaVersion: 1,
  trackId: 'overlay-main',
  clipId: 'shot',
  startFrame: 0,
  endFrameExclusive: 12,
  limits: { maxSpeed: 8, maxAcceleration: 40, maxJerk: 300, maxAngularSpeedDegrees: 120 },
  intentionalMoves: [],
  ...overrides,
});
const observation = (projectFrame, x = 0, quaternion = [0, 0, 0, 1]) => ({
  projectFrame,
  projectTimeSeconds: projectFrame / 30,
  sourceTimeSeconds: projectFrame / 30,
  cameraWorld: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0, 4, 1],
  cameraWorldQuaternion: quaternion,
  cameraFov: 45,
  cameraFocus: 4,
});
const samples = (count, position = () => 0, rotation = () => [0, 0, 0, 1]) =>
  Array.from({ length: count }, (_, frame) => observation(frame, position(frame), rotation(frame)));

test('camera motion QA passes static motion and reports consistent excessive speed', () => {
  const staticReport = evaluateSceneCamera(request(), samples(12), 30);
  assert.equal(staticReport.passed, true);
  assert.equal(staticReport.maxima.speed.value, 0);
  const fast = samples(12, (frame) => frame / 3);
  const movingReport = evaluateSceneCamera(request(), fast, 30);
  assert.equal(movingReport.passed, false);
  assert.ok(Math.abs(movingReport.maxima.speed.value - 10) < 1e-8);
  assert.ok(movingReport.maxima.acceleration.value < 1e-8);
  assert.ok(movingReport.violations.some(({ metric, projectFrame }) => metric === 'speed' && projectFrame === 1));
});

test('camera motion QA measures a one-frame jitter and aim jump at their ending frames', () => {
  const report = evaluateSceneCamera(
    request(),
    samples(12, (frame) => (frame === 8 ? 0.1 : 0)),
    30,
  );
  assert.equal(report.passed, false);
  assert.equal(report.maxima.speed.projectFrame, 8);
  assert.ok(
    Math.abs(report.frames.find(({ projectFrame }) => projectFrame === 8).metrics.acceleration.value - 90) < 1e-8,
  );
  assert.ok(Math.abs(report.frames.find(({ projectFrame }) => projectFrame === 8).metrics.jerk.value - 2700) < 1e-8);
  assert.ok(report.maxima.acceleration.value >= 180);
  assert.ok(report.maxima.jerk.value >= 8100);
  assert.ok(Math.abs(report.maxima.speed.value - 3) < 1e-8);
  assert.ok(report.maxima.acceleration.value >= 180);
  assert.ok(report.maxima.jerk.value >= 8100);
  const angle = (degrees) => [0, 0, Math.sin((degrees * Math.PI) / 360), Math.cos((degrees * Math.PI) / 360)];
  const turn = evaluateSceneCamera(
    request(),
    samples(
      12,
      () => 0,
      (frame) => (frame === 8 ? angle(30) : [0, 0, 0, 1]),
    ),
    30,
  );
  assert.equal(turn.maxima.angularSpeedDegrees.projectFrame, 8);
  assert.ok(Math.abs(turn.maxima.angularSpeedDegrees.value - 900) < 1e-8);
});

test('camera motion QA resets derivatives at cuts and marks missing observations incomplete', () => {
  const requestWithCut = request({ startFrame: 6, endFrameExclusive: 12, cutFrames: [8] });
  const values = samples(12, (frame) => (frame >= 8 ? 10 : 0));
  const report = evaluateSceneCamera(requestWithCut, values, 30, [8]);
  assert.equal(report.frames.find(({ projectFrame }) => projectFrame === 8).reason, 'shot-cut');
  assert.equal(report.frames.find(({ projectFrame }) => projectFrame === 9).metrics.speed.value, 0);
  assert.equal(report.passed, true);
  const incomplete = evaluateSceneCamera(
    request(),
    samples(12).filter(({ projectFrame }) => projectFrame !== 5),
    30,
  );
  assert.equal(incomplete.passed, null);
  assert.equal(incomplete.unobservableFrames, 1);
});

test('camera request validation resolves authored cuts and rejects mixed annotations', () => {
  const path = [
    { time: 0, value: {} },
    { time: 0.2, value: {}, cut: true },
  ];
  const resolved = validateSceneCamera(timeline, request({ startFrame: 0, endFrameExclusive: 12 }), path);
  assert.deepEqual(resolved.cuts, [6]);
  assert.throws(
    () => validateSceneCamera(timeline, request({ startFrame: 0, endFrameExclusive: 12, cutFrames: [7] }), path),
    /cannot contradict/,
  );
  assert.throws(
    () =>
      validateSceneCamera(
        timeline,
        request({ intentionalMoves: [{ startFrame: 2, endFrameExclusive: 5, reason: 'fast' }] }),
      ),
    /replace at least one/,
  );
});
