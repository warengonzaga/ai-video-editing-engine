import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  createProjectTimeline,
  createScene3d,
  createVideoProject,
  editTimeline,
  inspectScene3d,
  openProjectPackage,
  previewTimelineEdit,
  saveProjectPackage,
} from '../src/index.mjs';
import { createSceneProcedural } from '../src/scene/browser-procedural.mjs';
import { applyTimelineReviewPlan } from '../src/timeline/history-store.mjs';

function makeThree() {
  class DataTexture {
    constructor(data, width, height, format) {
      Object.assign(this, {
        image: { data, width, height },
        format,
        repeat: {
          set: (x, y) => {
            this.repeat.value = [x, y];
          },
        },
        disposed: 0,
      });
    }
    dispose() {
      this.disposed++;
    }
  }
  class Material {
    constructor(options) {
      Object.assign(this, options, { disposed: 0 });
    }
    dispose() {
      this.disposed++;
    }
  }
  class Geometry {
    constructor(...args) {
      this.args = args;
      this.disposed = 0;
    }
    dispose() {
      this.disposed++;
    }
  }
  class Vector3 {
    set(x, y, z) {
      Object.assign(this, { x, y, z });
      return this;
    }
  }
  class Matrix4 {
    makeScale(x, y, z) {
      this.scale = [x, y, z];
      return this;
    }
    setPosition(position) {
      this.position = [position.x, position.y, position.z];
      return this;
    }
  }
  class InstancedMesh {
    constructor(geometry, material, count) {
      Object.assign(this, { geometry, material, count, matrices: Array(count), instanceMatrix: {}, parent: null });
    }
    setMatrixAt(index, matrix) {
      this.matrices[index] = { scale: [...matrix.scale], position: [...matrix.position] };
    }
  }
  return {
    DataTexture,
    MeshStandardMaterial: Material,
    MeshBasicMaterial: Material,
    SphereGeometry: Geometry,
    InstancedMesh,
    Matrix4,
    Vector3,
    RGBAFormat: 'rgba',
    RepeatWrapping: 'repeat',
    LinearFilter: 'linear',
    LinearMipmapLinearFilter: 'mipmap-linear',
    SRGBColorSpace: 'srgb',
    NoColorSpace: 'none',
  };
}

const surfaceOptions = (seed = 0) => ({
  seed,
  color: '#9d785f',
  variation: 0.45,
  roughness: 0.62,
  roughnessVariation: 0.2,
  scale: 8,
  resolution: 64,
});
const particleOptions = (seed = 9, count = 24) => ({
  preset: 'dust',
  seed,
  count,
  bounds: [2, 1.5, 0.4],
  lifetimeSeconds: 0.2,
  velocity: [0.1, 0.08, 0],
  radius: 0.04,
  color: '#ffe8c8',
  opacity: 0.45,
});

test('procedural surfaces use stable independent seeds and configured linear/sRGB maps', () => {
  const THREE = makeThree();
  const firstScope = createSceneProcedural(THREE);
  const first = firstScope.api.surface(surfaceOptions(0));
  const bytes = [...first.map.image.data];
  const repeatedScope = createSceneProcedural(THREE);
  const repeated = repeatedScope.api.surface(surfaceOptions(0));
  assert.notEqual(repeated.map, first.map, 'separate occurrences must not share mutable texture buffers');
  assert.deepEqual([...repeated.map.image.data], bytes);
  const changedScope = createSceneProcedural(THREE);
  const changed = changedScope.api.surface(surfaceOptions(1));
  assert.notDeepEqual([...changed.map.image.data], bytes);
  assert.equal(first.map.colorSpace, 'srgb');
  assert.equal(first.roughnessMap.colorSpace, 'none');
  assert.equal(first.roughness, 1, 'roughness map encodes the authored value exactly once');
  assert.deepEqual(first.map.repeat.value, [8, 8]);
  firstScope.dispose();
  assert.equal(first.map.disposed, 1);
  assert.equal(first.roughnessMap.disposed, 1);
  assert.equal(first.disposed, 1);
  repeatedScope.dispose();
  changedScope.dispose();
  const plain = createSceneProcedural(THREE);
  const flat = plain.api.surface({ ...surfaceOptions(), variation: 0, roughnessVariation: 0 });
  assert.equal(flat.map, undefined);
  assert.equal(flat.roughnessMap, undefined);
  plain.dispose();
  assert.throws(() => createSceneProcedural(THREE).api.surface({ ...surfaceOptions(), seed: -1 }), /INVALID_OPTIONS/);
  assert.throws(
    () => createSceneProcedural(THREE).api.surface({ ...surfaceOptions(), color: 'brown' }),
    /INVALID_OPTIONS/,
  );
});

test('particle state is absolute-time deterministic, bounded, budgeted, and setup-only', () => {
  const THREE = makeThree();
  const budget = { surfaces: 0, particleFields: 0, particles: 0, texels: 0 };
  const scope = createSceneProcedural(THREE, budget);
  const mesh = scope.api.particles(particleOptions(0));
  scope.seek(0.2);
  const atBoundary = structuredClone(mesh.matrices);
  scope.seek(0.04);
  const earlier = structuredClone(mesh.matrices);
  scope.seek(0.2);
  assert.deepEqual(mesh.matrices, atBoundary);
  assert.notDeepEqual(mesh.matrices, earlier);
  assert.equal(budget.particles, 24);
  assert.throws(() => scope.api.particles(particleOptions(2, 513)), /INVALID_OPTIONS/);
  assert.throws(() => scope.api.particles({ ...particleOptions(), preset: 'mist' }), /INVALID_OPTIONS/);
  scope.finishSetup();
  assert.throws(() => scope.api.surface(surfaceOptions()), /SETUP_CLOSED/);
  assert.throws(() => scope.api.particles(particleOptions()), /SETUP_CLOSED/);
  scope.dispose();
  scope.dispose();
  assert.equal(mesh.geometry.disposed, 1);
  assert.equal(mesh.material.disposed, 1);
  assert.equal(budget.particles, 0);
  assert.equal(budget.particleFields, 0);
  const presets = createSceneProcedural(THREE);
  const dust = presets.api.particles({ ...particleOptions(3), velocity: undefined });
  const snow = presets.api.particles({ ...particleOptions(3), preset: 'snow', velocity: undefined });
  presets.seek(0.05);
  assert.notDeepEqual(dust.matrices, snow.matrices, 'snow uses a distinct downward default drift');
  presets.dispose();
});

test('surface and particle capture budgets reject before allocation and release on failure', () => {
  const THREE = makeThree();
  const budget = { surfaces: 16, particleFields: 0, particles: 0, texels: 0 };
  const scope = createSceneProcedural(THREE, budget);
  assert.throws(() => scope.api.surface(surfaceOptions()), /BUDGET_EXCEEDED/);
  assert.equal(budget.texels, 0);
  const limited = createSceneProcedural(THREE, { surfaces: 0, particleFields: 0, particles: 2040, texels: 0 });
  assert.throws(() => limited.api.particles(particleOptions(1, 16)), /BUDGET_EXCEEDED/);
});

test('scene parameter review plans bind procedural seeds and survive portable reopen', async (context) => {
  const root = join(tmpdir(), `aivee-procedural-${process.pid}-${Date.now()}`);
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const project = createVideoProject(root, 'project', { width: 320, height: 180, fps: 30, durationSeconds: 1 });
  const created = createScene3d(project, 'procedural');
  const descriptorPath = join(project, created.source);
  const descriptor = JSON.parse(readFileSync(descriptorPath, 'utf8'));
  descriptor.parameters = {
    surfaceSeed: { type: 'number', default: 0, min: 0, max: 4_294_967_295 },
    particleSeed: { type: 'number', default: 9, min: 0, max: 4_294_967_295 },
  };
  writeFileSync(descriptorPath, JSON.stringify(descriptor));
  const originalSourceDigest = inspectScene3d(project, 'procedural').sourceDigest;
  const timeline = createProjectTimeline(project);
  const clip = { id: 'shot', timelineStart: 0, durationSeconds: 0.5, scene3d: { source: created.source } };
  timeline.tracks.find(({ id }) => id === 'overlay-main').clips.push(clip);
  const operation = {
    type: 'set-scene-parameters',
    trackId: 'overlay-main',
    clipId: 'shot',
    parameters: { particleSeed: 11 },
  };
  const preview = previewTimelineEdit(timeline, [operation], { projectPath: project, includePlan: true });
  assert.match(preview.reviewPlan.baseSceneSha256, /^[a-f0-9]{64}$/);
  assert.notEqual(preview.reviewPlan.baseSceneSha256, preview.reviewPlan.resultSceneSha256);
  const timelinePath = join(project, 'timeline.json');
  writeFileSync(timelinePath, JSON.stringify(timeline));
  applyTimelineReviewPlan(timelinePath, preview.reviewPlan);
  const edited = JSON.parse(readFileSync(timelinePath, 'utf8'));
  assert.equal(
    inspectScene3d(project, 'procedural').sourceDigest,
    originalSourceDigest,
    'parameter-only edits do not change authored source approval',
  );
  assert.equal(edited.tracks.find(({ id }) => id === 'overlay-main').clips[0].scene3d.parameters.particleSeed, 11);
  const archive = join(root, 'procedural.aivee');
  await saveProjectPackage(project, archive);
  const reopened = await openProjectPackage(archive, 'reopened', { projectsDirectory: root });
  const reopenedTimeline = JSON.parse(readFileSync(join(reopened.projectPath, 'timeline.json'), 'utf8'));
  assert.equal(
    reopenedTimeline.tracks.find(({ id }) => id === 'overlay-main').clips[0].scene3d.parameters.particleSeed,
    11,
  );
  assert.throws(
    () => editTimeline(edited, { ...operation, parameters: { unknown: 1 } }, { projectPath: project }),
    /Unknown scene parameter/,
  );
  const stale = previewTimelineEdit(edited, [{ ...operation, parameters: { particleSeed: 12 } }], {
    projectPath: project,
    includePlan: true,
  });
  writeFileSync(join(project, created.entry), 'export const changed = true;\n');
  assert.throws(() => applyTimelineReviewPlan(timelinePath, stale.reviewPlan), /scene revision changed/);
});
