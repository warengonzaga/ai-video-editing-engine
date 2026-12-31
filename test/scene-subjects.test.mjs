import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateSceneSubjects, measureSubjectRegion, validateSceneSubjects } from '../src/qa/scene-subjects.mjs';

function timeline() {
  return {
    project: { width: 8, height: 6, fps: '30/1' },
    tracks: [{ id: 'overlay', clips: [{ id: 'shot', scene3d: {}, timelineStart: 0, durationSeconds: 1 }] }],
  };
}

function request() {
  return {
    schemaVersion: 1,
    trackId: 'overlay',
    clipId: 'shot',
    landmarks: [{ id: 'head', object: 'headCenter', point: [0, 0, 0] }],
    regions: [
      {
        id: 'face',
        anchor: 'head',
        widthPx: 6,
        heightPx: 6,
        mask: { minRGB: [0, 100, 100], maxRGB: [20, 255, 255] },
        minPixels: 4,
      },
    ],
    checks: [
      { id: 'visible', type: 'visibility', region: 'face', minPixels: 4 },
      { id: 'shape', type: 'aspect-ratio', region: 'face', min: 0.5, max: 2 },
      { id: 'framing', type: 'framing', region: 'face', inside: { unit: 'pixel', x: 0, y: 0, width: 8, height: 6 } },
    ],
  };
}

function pixels() {
  const rgba = Buffer.alloc(8 * 6 * 4);
  for (let y = 1; y <= 3; y++)
    for (let x = 2; x <= 4; x++) {
      const offset = (y * 8 + x) * 4;
      rgba.set([0, 180, 220, 255], offset);
    }
  return rgba;
}

test('scene subject request validates occurrence, strict fields and selected frame bounds', () => {
  const value = request();
  assert.deepEqual(validateSceneSubjects(timeline(), value, [0]).frames, [0]);
  assert.throws(() => validateSceneSubjects(timeline(), { ...value, extra: true }, [0]), /unknown field/);
  assert.throws(() => validateSceneSubjects(timeline(), { ...value, frames: [1] }, [0]), /selected project frames/);
  assert.throws(
    () =>
      validateSceneSubjects(
        timeline(),
        { ...value, frames: [0], checks: [{ ...value.checks[0], frames: [1] }, ...value.checks.slice(1)] },
        [0],
      ),
    /selected frames inside the occurrence/,
  );
  assert.throws(
    () =>
      validateSceneSubjects(
        timeline(),
        { ...value, checks: [{ ...value.checks[0], reference: 'unused' }, ...value.checks.slice(1)] },
        [0],
      ),
    /does not apply to visibility/,
  );
  assert.throws(() => validateSceneSubjects(timeline(), { ...value, clipId: 'missing' }, [0]), /scene3d occurrence/);
});

test('decoded RGBA mask measures foreground silhouette and luminance from bytes', () => {
  const value = request();
  const result = measureSubjectRegion(pixels(), 8, 6, value.regions[0], { pixel: [3, 3] });
  assert.equal(result.pixelCount, 9);
  assert.deepEqual(result.bounds, { x: 2, y: 1, width: 3, height: 3 });
  assert.equal(result.aspectRatio, 1);
  assert(result.meanLuminance > 25);
  assert.equal(result.windowClipped, false);
});

test('subject checks distinguish pass, measured failure and incomplete evidence', () => {
  const value = request();
  const observations = [
    {
      projectFrame: 0,
      sourceTimeSeconds: 0,
      cameraView: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      cameraProjection: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      points: [{ id: 'head', world: [-0.25, 0, 0], visible: true, inFrustum: true, behindCamera: false }],
    },
  ];
  const decoded = [{ projectFrame: 0, rgba: pixels() }];
  const pass = evaluateSceneSubjects(value, observations, decoded, { width: 8, height: 6 });
  assert.equal(pass.passed, true);
  const failRequest = structuredClone(value);
  failRequest.checks[0].minPixels = 20;
  assert.equal(evaluateSceneSubjects(failRequest, observations, decoded, { width: 8, height: 6 }).passed, false);
  assert.equal(evaluateSceneSubjects(value, [], decoded, { width: 8, height: 6 }).passed, null);
});

test('decoded pixel buffer and region windows must be bounded and complete', () => {
  const value = request();
  assert.throws(() => measureSubjectRegion(Buffer.alloc(7), 8, 6, value.regions[0], { pixel: [3, 2] }), /byte count/);
  const oversized = structuredClone(value);
  oversized.regions[0].widthPx = 1_001;
  oversized.regions[0].heightPx = 1_000;
  assert.throws(() => validateSceneSubjects(timeline(), oversized, [0]), /one million pixels/);
});

test('same-sized disconnected foreground components are reported as ambiguous', () => {
  const rgba = Buffer.alloc(8 * 6 * 4);
  for (const [x, y] of [
    [1, 1],
    [2, 1],
    [5, 1],
    [6, 1],
  ])
    rgba.set([0, 180, 220, 255], (y * 8 + x) * 4);
  const measured = measureSubjectRegion(
    rgba,
    8,
    6,
    {
      id: 'face',
      anchor: 'head',
      widthPx: 8,
      heightPx: 6,
      mask: { minRGB: [0, 100, 100], maxRGB: [20, 255, 255] },
    },
    { pixel: [3.5, 1] },
  );
  assert.equal(measured.componentCount, 2);
  assert.equal(measured.ambiguous, true);
});
