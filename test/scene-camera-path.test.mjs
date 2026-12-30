import assert from 'node:assert/strict';
import test from 'node:test';
import { sampleCameraPath, validateCameraPath } from '../src/scene/camera-path.mjs';

const pose = (x, y = 0, { fov = 45, focusDistance = 4, rollDegrees = 0 } = {}) => ({
  position: [x, y, 4],
  lookAt: [x, 0, 0],
  fov,
  focusDistance,
  rollDegrees,
});

test('camera paths preserve keys, hold their ends, interpolate two-key shots, and repeat deterministically', () => {
  const keys = [
    { time: 0, value: pose(0) },
    { time: 1, value: pose(1, 0, { fov: 50, rollDegrees: 350 }) },
    { time: 3, value: pose(5, 1, { fov: 60, rollDegrees: 370 }) },
  ];
  validateCameraPath(keys);
  assert.deepEqual(sampleCameraPath(pose(-1), keys, 0), keys[0].value);
  assert.deepEqual(sampleCameraPath(pose(-1), keys, 1), keys[1].value);
  assert.deepEqual(sampleCameraPath(pose(-1), keys, 3), keys[2].value);
  assert.deepEqual(sampleCameraPath(pose(-1), keys, 4), keys[2].value);
  const middle = sampleCameraPath(pose(-1), keys, 2);
  assert.ok(middle.position[0] > 1 && middle.position[0] < 5);
  assert.ok(middle.fov > 50 && middle.fov < 60);
  assert.ok(middle.rollDegrees > 350 && middle.rollDegrees < 370);
  assert.deepEqual(sampleCameraPath(pose(-1), keys, 2), middle);
});

test('camera path cuts hold the previous shot and begin the next shot at the cut key', () => {
  const keys = [
    { time: 0, value: pose(0) },
    { time: 1, value: pose(1) },
    { time: 2, value: pose(8), cut: true },
    { time: 3, value: pose(9) },
  ];
  assert.deepEqual(sampleCameraPath(pose(-1), keys, 1.5), keys[1].value);
  assert.deepEqual(sampleCameraPath(pose(-1), keys, 2), keys[2].value);
  assert.equal(sampleCameraPath(pose(-1), keys, 2.5).position[0], 8.5);
});

test('camera path validation rejects ambiguous times, singular aim, unknown keys, and invalid cuts', () => {
  const valid = [
    { time: 0, value: pose(0) },
    { time: 1, value: pose(1) },
  ];
  assert.throws(() => validateCameraPath([{ ...valid[0], time: 0.1 }]), /begin at time zero/);
  assert.throws(() => validateCameraPath([valid[0], { ...valid[1], time: 0 }]), /strictly increasing/);
  assert.throws(() => validateCameraPath([{ time: 0, value: pose(0, 0, { fov: 180 }) }]), /fov/);
  assert.throws(() => validateCameraPath([{ time: 0, value: { ...pose(0), unknown: 1 } }]), /only position/);
  assert.throws(() => validateCameraPath([{ ...valid[0], cut: true }]), /without a cut/);
  assert.throws(() => validateCameraPath([{ time: 0, value: { ...pose(0), lookAt: [0, 9, 4] } }]), /near vertical/);
});
