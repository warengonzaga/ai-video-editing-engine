import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  createProjectTimeline,
  createScene3d,
  createVideoProject,
  editTimeline,
  openProjectPackage,
  previewTimelineEdit,
  saveProjectPackage,
  sceneSampleTimes,
  sceneSamplingEnabled,
  validateSceneSampling,
} from '../src/index.mjs';
import { createSceneSampling } from '../src/scene/browser-sampling.mjs';
import { applyTimelineReviewPlan } from '../src/timeline/history-store.mjs';

const three = { numerator: 30, denominator: 1 };
const ntsc = { numerator: 30000, denominator: 1001 };
const valid = { schemaVersion: 1, temporalSamples: 3, shutterDegrees: 360, spatialScale: 2 };

test('scene sampling validates strict bounded settings and preserves its exact no-op form', () => {
  assert.deepEqual(validateSceneSampling(valid), valid);
  assert.equal(
    sceneSamplingEnabled({ schemaVersion: 1, temporalSamples: 1, shutterDegrees: 0, spatialScale: 1 }),
    false,
  );
  assert.equal(sceneSamplingEnabled(valid), true);
  for (const settings of [
    { ...valid, temporalSamples: 2 },
    { ...valid, shutterDegrees: 0 },
    { ...valid, spatialScale: 3 },
    { ...valid, temporalSamples: 5, spatialScale: 2 },
    { ...valid, extra: true },
    { ...valid, cutTimesSeconds: [1, 0.5] },
    { ...valid, cutTimesSeconds: [1, 1] },
    { ...valid, cutTimesSeconds: Array.from({ length: 65 }, (_, index) => index + 1) },
  ])
    assert.throws(() => validateSceneSampling(settings));
  assert.throws(() => validateSceneSampling({ ...valid, cutTimesSeconds: [Number.NaN] }), /sorted, unique/);
});

test('scene shutter samples use absolute rational frames, stable order, and exact cuts', () => {
  for (const fps of [three, ntsc]) {
    const frame = 5;
    const start = (2 * fps.denominator) / fps.numerator;
    const offset = (3 * fps.denominator) / fps.numerator;
    const duration = (12 * fps.denominator) / fps.numerator;
    const nominal = offset + (frame * fps.denominator) / fps.numerator - start;
    const times = sceneSampleTimes(nominal, start, offset, duration, fps, valid);
    assert.equal(times.length, 3);
    assert.ok(times[0] < times[2]);
    assert.ok(times[1] > times[2]);
    assert.ok(Math.abs(times[0] + times[1] - 2 * nominal) < 1e-10);
    assert.equal(times[2], nominal, 'The exact center draw is last.');
    const cutSource = offset + (8 * fps.denominator) / fps.numerator - start;
    assert.deepEqual(sceneSampleTimes(cutSource, start, offset, duration, fps, valid, [cutSource]), [cutSource]);
    const rangeReplay = sceneSampleTimes(nominal, start, offset, duration, fps, valid);
    assert.deepEqual(rangeReplay, times);
  }
});

function samplingRuntime({ framebufferStatus = 0x8cd5, compileError } = {}) {
  const disposed = [];
  class WebGLRenderTarget {
    constructor(width, height) {
      this.width = width;
      this.height = height;
      this.texture = {};
    }
    dispose() {
      disposed.push('target');
    }
  }
  class Scene {
    add() {}
    remove() {}
  }
  class Mesh {}
  class Vector2 {}
  class OrthographicCamera {}
  class ShaderMaterial {
    constructor(config) {
      this.uniforms = config.uniforms;
    }
    dispose() {
      disposed.push('material');
    }
  }
  class PlaneGeometry {
    dispose() {
      disposed.push('geometry');
    }
  }
  const gl = {
    MAX_TEXTURE_SIZE: 0x0d33,
    FRAMEBUFFER: 0x8d40,
    FRAMEBUFFER_COMPLETE: 0x8cd5,
    getParameter: () => 4096,
    checkFramebufferStatus: () => framebufferStatus,
  };
  let target = 'previous';
  const renderer = {
    outputColorSpace: 'previous-color',
    toneMapping: 'previous-tone',
    getContext: () => gl,
    getRenderTarget: () => target,
    setRenderTarget(value) {
      target = value;
    },
    clear() {},
    render() {},
    compile() {
      if (compileError) throw new Error(compileError);
    },
  };
  const THREE = {
    WebGLRenderTarget,
    Scene,
    Mesh,
    Vector2,
    OrthographicCamera,
    ShaderMaterial,
    PlaneGeometry,
    RGBAFormat: 1,
    UnsignedByteType: 2,
    LinearFilter: 3,
    LinearSRGBColorSpace: 'linear',
    NoBlending: 0,
    NoToneMapping: 0,
  };
  return { THREE, renderer, disposed, getTarget: () => target };
}

test('scene sampling restores renderer state and disposes targets on framebuffer, shader, and draw failures', async () => {
  const framebuffer = samplingRuntime({ framebufferStatus: 0 });
  assert.throws(
    () => createSceneSampling(framebuffer.THREE, framebuffer.renderer, 320, 180, valid, 3),
    /SCENE_SAMPLING_FRAMEBUFFER_INCOMPLETE/,
  );
  assert.deepEqual(framebuffer.disposed, ['target']);
  assert.equal(framebuffer.getTarget(), 'previous');

  const shader = samplingRuntime({ compileError: 'shader failed' });
  assert.throws(
    () => createSceneSampling(shader.THREE, shader.renderer, 320, 180, valid, 3),
    /SCENE_SAMPLING_SETUP_FAILED/,
  );
  assert.equal(shader.disposed.filter((item) => item === 'target').length, 3);
  assert.ok(shader.disposed.includes('geometry') && shader.disposed.includes('material'));
  assert.equal(shader.getTarget(), 'previous');

  const draw = samplingRuntime();
  const sampling = createSceneSampling(draw.THREE, draw.renderer, 320, 180, valid, 3);
  await assert.rejects(
    sampling.render([0, 0.1, 0.2], async () => {
      throw new Error('draw failed');
    }),
    /draw failed/,
  );
  assert.equal(draw.getTarget(), 'previous');
  assert.equal(draw.renderer.outputColorSpace, 'previous-color');
  assert.equal(draw.renderer.toneMapping, 'previous-tone');
  sampling.dispose();
  assert.equal(draw.disposed.filter((item) => item === 'target').length, 3);
});

test('set-scene-sampling edits one occurrence, binds review plans, and survives portable reopen', async (context) => {
  const project = mkdtempSync(join(tmpdir(), 'aivee-scene-sampling-'));
  context.after(() => rmSync(project, { recursive: true, force: true }));
  const created = createVideoProject(project, 'sampling-edit', {
    width: 320,
    height: 180,
    fps: 30,
    durationSeconds: 1,
  });
  const source = createScene3d(created, 'sampling-test').source;
  const timeline = createProjectTimeline(created);
  const overlay = timeline.tracks.find(({ id }) => id === 'overlay-main');
  overlay.clips.push({ id: 'shot', timelineStart: 0, durationSeconds: 0.5, scene3d: { source } });
  const operation = { type: 'set-scene-sampling', trackId: overlay.id, clipId: 'shot', sampling: valid };
  const preview = previewTimelineEdit(timeline, [operation], { projectPath: created, includePlan: true });
  assert.match(preview.reviewPlan.baseSceneSha256, /^[a-f0-9]{64}$/);
  assert.match(preview.reviewPlan.resultSceneSha256, /^[a-f0-9]{64}$/);
  const changed = editTimeline(timeline, operation, { projectPath: created });
  assert.deepEqual(changed.tracks.find(({ id }) => id === overlay.id).clips[0].scene3d.sampling, valid);
  const cleared = editTimeline(changed, { ...operation, sampling: null }, { projectPath: created });
  assert.equal(cleared.tracks.find(({ id }) => id === overlay.id).clips[0].scene3d.sampling, undefined);
  const path = join(created, 'timeline.json');
  writeFileSync(path, JSON.stringify(timeline));
  applyTimelineReviewPlan(path, preview.reviewPlan);
  const applied = JSON.parse(readFileSync(path, 'utf8'));
  assert.deepEqual(applied.tracks.find(({ id }) => id === overlay.id).clips[0].scene3d.sampling, valid);
  const archive = join(project, 'sampling.aivee');
  await saveProjectPackage(created, archive);
  const reopened = await openProjectPackage(archive, 'sampling-reopened', { projectsDirectory: project });
  const reopenedTimeline = JSON.parse(readFileSync(join(reopened.projectPath, 'timeline.json'), 'utf8'));
  assert.deepEqual(reopenedTimeline.tracks.find(({ id }) => id === overlay.id).clips[0].scene3d.sampling, valid);
});
