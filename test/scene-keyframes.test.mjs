import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { runInNewContext } from 'node:vm';
import {
  applyTimelineReviewPlan,
  createProjectTimeline,
  createScene3d,
  createVideoProject,
  editTimeline,
  extractTimelineRange,
  frameToSeconds,
  inspectScene3d,
  inspectTimeline,
  openProjectPackage,
  previewTimelineEdit,
  redoTimelineFile,
  registerMediaAsset,
  saveProjectPackage,
  undoTimelineFile,
} from '../src/index.mjs';
import { createSceneControls } from '../src/scene/browser-controls.mjs';
import { sampleCameraPath } from '../src/scene/camera-path.mjs';
import { sampleSceneChannel, validateSceneChannels } from '../src/scene/controls.mjs';
import { fixtureGlb, modelScene } from './fixtures/model-glb.mjs';

const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
const run = promisify(execFile);
const camera = { id: 'camera', kind: 'camera', defaults: { position: [0, 1, 6], lookAt: [0, 1, 0], fov: 45 } };
const light = { id: 'fill', kind: 'ambientLight', defaults: { color: '#808080', intensity: 1 } };
const actor = {
  id: 'actor',
  kind: 'object',
  defaults: { position: [0, 0, 0], quaternion: [0, 0, 0, 1], visible: true },
};
const edit = {
  type: 'set-scene-keyframes',
  trackId: 'overlay-main',
  clipId: 'first',
  target: 'camera',
  property: 'position',
  keyframes: [
    { time: 0.5, value: [0, 1, 6] },
    { time: 2.5, value: [2, 1, 4] },
  ],
};
const selection = { schemaVersion: 1, view: 'scene-controls', trackId: edit.trackId, clipId: edit.clipId };

function fixture(context) {
  const root = mkdtempSync(join(tmpdir(), 'aivee-scene-keyframes-'));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const project = createVideoProject(root, 'controls', {
    width: 320,
    height: 180,
    fps: '30000/1001',
    durationSeconds: 4,
  });
  const model = join(root, 'actor.glb');
  writeFileSync(model, fixtureGlb());
  const asset = registerMediaAsset(project, model, { id: 'actor-model' });
  const scaffold = createScene3d(project, 'controlled');
  const descriptor = { ...scaffold.descriptor, controls: [camera, light, actor] };
  const descriptorPath = join(project, scaffold.source);
  writeFileSync(descriptorPath, JSON.stringify(descriptor));
  writeFileSync(join(project, scaffold.entry), 'throw new Error("authored code executed during inspection");\n');
  const timeline = createProjectTimeline(project);
  const scene3d = modelScene(scaffold.source);
  delete scene3d.parameters;
  const occurrence = {
    id: 'first',
    timelineStart: frameToSeconds(30, timeline.project.fps),
    durationSeconds: 2,
    compositionTimeOffsetSeconds: 0.25,
    scene3d,
  };
  timeline.tracks[2].clips.push(occurrence);
  timeline.tracks.push({
    kind: 'overlay',
    order: 3,
    id: 'other',
    clips: [{ ...structuredClone(occurrence), id: 'second' }],
  });
  const projectPath = project;
  return {
    root,
    project,
    options: { projectPath },
    timeline,
    descriptor,
    descriptorPath,
    asset,
    source: scaffold.source,
  };
}

function writeJson(path, value) {
  writeFileSync(path, JSON.stringify(value));
  return path;
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

test('CLI and JS review and edit one channel, keep its neighbor and support undo/redo', {
  timeout: 45_000,
}, async (context) => {
  const { root, project, options, timeline, source } = fixture(context);
  const paths = ['timeline.json', 'cli.json'].map((name) => writeJson(join(project, name), timeline));
  const input = writeJson(join(root, 'operation.json'), edit);
  const call = (...args) => run(process.execPath, [cli, 'timeline', ...args]);
  const readScene = () => inspectScene3d(project, source);
  const original = readScene();
  const preview = previewTimelineEdit(timeline, edit, { ...options, includePlan: true });
  const cliPreview = JSON.parse((await call('preview-edit', paths[1], input, '--plan')).stdout);
  assert.deepEqual(cliPreview, preview);
  assert.deepEqual(
    preview.changes.map(({ entity, trackId, clipId, target, property }) => ({
      entity,
      trackId,
      clipId,
      target,
      property,
    })),
    [
      {
        entity: 'scene-keyframes',
        trackId: edit.trackId,
        clipId: edit.clipId,
        target: edit.target,
        property: edit.property,
      },
    ],
  );
  const expected = editTimeline(timeline, edit, options);
  assert.deepEqual(expected.tracks[3], timeline.tracks[3]);
  const detached = join(root, 'direct-edit.json');
  await call('edit', paths[1], input, detached);
  assert.deepEqual(readJson(detached), expected);
  const planPath = writeJson(join(root, 'plan.json'), cliPreview.reviewPlan);
  applyTimelineReviewPlan(paths[0], preview.reviewPlan);
  await call('apply-plan', paths[1], planPath);
  for (const path of paths) assert.deepEqual(readJson(path), expected);
  undoTimelineFile(paths[0]);
  await call('undo', paths[1]);
  for (const path of paths) assert.deepEqual(readJson(path), timeline);
  redoTimelineFile(paths[0]);
  await call('redo', paths[1]);
  for (const path of paths) assert.deepEqual(readJson(path), expected);
  assert.deepEqual(readScene(), original);

  const sceneQuery = { ...selection, sourceTimeSeconds: 1.5, target: 'camera', property: 'position' };
  const inspection = inspectTimeline(expected, sceneQuery, options);
  const queryPath = writeJson(join(root, 'query.json'), sceneQuery);
  assert.deepEqual(JSON.parse((await call('inspect', detached, queryPath, project)).stdout), inspection);
  assert.deepEqual(inspection.matches[0].controls[0].channels.position, {
    defaultValue: [0, 1, 6],
    effectiveValue: [1, 1, 5],
    keyCount: 2,
    firstKeyTime: 0.5,
    lastKeyTime: 2.5,
    keyframes: edit.keyframes,
  });
  assert.equal(inspection.sceneRevision.sources[0].sourceDigest, original.sourceDigest);
  const summaries = inspectTimeline(expected, { ...selection, sourceTimeSeconds: 0.25 }, options);
  assert.doesNotMatch(JSON.stringify(summaries), /"keyframes"|authored code executed/);
  assert.doesNotMatch(JSON.stringify(inspectTimeline(expected)), /"keyframes"/);
  const cleared = editTimeline(expected, { ...edit, keyframes: [] }, options);
  assert.deepEqual(cleared, timeline);
  assert.deepEqual(
    inspectTimeline(cleared, sceneQuery, options).matches[0].controls[0].channels.position.effectiveValue,
    [0, 1, 6],
  );

  const start = frameToSeconds(45, timeline.project.fps);
  const window = extractTimelineRange(expected, start, frameToSeconds(75, timeline.project.fps));
  const clip = window.tracks[2].clips[0];
  assert.equal(clip.compositionTimeOffsetSeconds, 0.25 + (start - timeline.tracks[2].clips[0].timelineStart));
  assert.deepEqual(clip.scene3d.keyframes.camera.position, edit.keyframes);
  assert.deepEqual(inspectTimeline(window, sceneQuery, options).matches[0].controls, inspection.matches[0].controls);
});

test('review plans detect stale descriptors, sources and bound assets before writing history', (context) => {
  const { project, options, timeline, descriptor, descriptorPath, asset, source } = fixture(context);
  const path = writeJson(join(project, 'timeline.json'), timeline);
  const { reviewPlan } = previewTimelineEdit(timeline, edit, { ...options, includePlan: true });
  const entry = join(project, inspectScene3d(project, source).entry);
  for (const [file, replacement] of [
    [
      descriptorPath,
      JSON.stringify({
        ...descriptor,
        controls: [{ ...camera, defaults: { ...camera.defaults, fov: 60 } }, light, actor],
      }),
    ],
    [entry, 'throw new Error("changed source");'],
    [
      join(project, asset.path),
      fixtureGlb((gltf) => {
        gltf.nodes[0].name = 'Changed';
      }),
    ],
  ]) {
    const original = readFileSync(file);
    writeFileSync(file, replacement);
    assert.throws(() => applyTimelineReviewPlan(path, reviewPlan), /stale.*scene revision/);
    assert.deepEqual(readJson(path), timeline);
    writeFileSync(file, original);
  }
  const { baseSceneSha256: _, ...unbound } = reviewPlan;
  assert.throws(() => applyTimelineReviewPlan(path, unbound), /requires base and result scene revision/);
});

test('invalid scene declarations, paths and keyframe values fail at the data boundary', (context) => {
  const { project, options, timeline, descriptor, descriptorPath, source } = fixture(context);
  const apply = (operation) => editTimeline(timeline, { ...edit, ...operation }, options);
  for (const operation of [
    { target: 'unknown' },
    { target: 'fill', property: 'fov' },
    { keyframes: [{ time: 1, value: [0, 0, Infinity] }] },
    { keyframes: [{ time: 1, value: new Array(3) }] },
    { keyframes: [{ time: -1, value: [0, 0, 3] }] },
    { keyframes: [...edit.keyframes].reverse() },
    { keyframes: [edit.keyframes[0], edit.keyframes[0]] },
    { target: 'actor', property: 'quaternion', keyframes: [{ time: 1, value: [0, 0, 0, 0] }] },
    { property: 'fov', keyframes: [{ time: 0, value: 0 }] },
    { property: 'fov', keyframes: [{ time: 0, value: 180 }] },
    { target: 'fill', property: 'intensity', keyframes: [{ time: 0, value: -1 }] },
    { target: 'fill', property: 'color', keyframes: [{ time: 0, value: '#abc' }] },
    { keyframes: [{ time: 0, value: [0, 1, 0] }] },
    {
      keyframes: [
        { time: 0, value: [0, 1, 1] },
        { time: 1, value: [0, 1, -1] },
      ],
    },
    { keyframes: Array.from({ length: 1025 }, (_, time) => ({ time, value: [0, 1, 6] })) },
  ])
    assert.throws(() => apply(operation), /scene channel|valid values|nonzero direction|supported channel/);
  for (const controls of [[camera, camera], [{ ...light, id: 'camera' }], [{ ...light, kind: ['ambientLight'] }]]) {
    writeJson(descriptorPath, { ...descriptor, controls });
    assert.throws(() => inspectScene3d(project, source), { code: 'SCENE_DESCRIPTOR_INVALID' });
  }
});

test('camera path edits remain occurrence-local and inspection samples the rendered pose', async (context) => {
  const { root, project, options, timeline, descriptor, descriptorPath } = fixture(context);
  const pathCamera = {
    id: 'camera',
    kind: 'camera',
    defaults: {
      path: { position: [0, 1, 6], lookAt: [0, 1, 0], fov: 45, focusDistance: 6, rollDegrees: 350 },
    },
  };
  writeJson(descriptorPath, { ...descriptor, controls: [pathCamera, light, actor] });
  const keyframes = [
    { time: 0, value: { position: [0, 1, 6], lookAt: [0, 1, 0], fov: 45, focusDistance: 6, rollDegrees: 350 } },
    { time: 1, value: { position: [1, 1, 5], lookAt: [1, 1, 0], fov: 42, focusDistance: 5, rollDegrees: 370 } },
    {
      time: 2,
      value: { position: [-3, 2, 4], lookAt: [2, 1, 0], fov: 50, focusDistance: 6.4, rollDegrees: 0 },
      cut: true,
    },
  ];
  const timelinePath = writeJson(join(project, 'timeline.json'), timeline);
  const operation = { ...edit, property: 'path', keyframes };
  const applied = editTimeline(timeline, operation, options);
  assert.deepEqual(applied.tracks[2].clips[0].scene3d.keyframes.camera.path, keyframes);
  assert.equal(applied.tracks[3].clips[0].scene3d.keyframes, undefined);
  const result = inspectTimeline(applied, { ...selection, sourceTimeSeconds: 1.5 }, options);
  const channel = result.matches[0].controls.find(({ id }) => id === 'camera').channels.path;
  assert.deepEqual(channel.effectiveValue, sampleCameraPath(pathCamera.defaults.path, keyframes, 1.5));
  assert.equal(channel.shotStartKeyTime, 0);
  assert.equal(channel.nextCutKeyTime, 2);
  assert.equal(channel.keyCount, 3);
  const review = previewTimelineEdit(timeline, operation, { ...options, includePlan: true });
  assert.match(review.reviewPlan.baseSceneSha256, /^[a-f0-9]{64}$/);
  assert.match(review.reviewPlan.resultSceneSha256, /^[a-f0-9]{64}$/);
  applyTimelineReviewPlan(timelinePath, review.reviewPlan);
  assert.deepEqual(readJson(timelinePath), applied);
  undoTimelineFile(timelinePath);
  assert.equal(readJson(timelinePath).tracks[2].clips[0].scene3d.keyframes, undefined);
  redoTimelineFile(timelinePath);
  assert.deepEqual(readJson(timelinePath), applied);
  const archive = join(root, 'camera-path.aivee');
  await saveProjectPackage(project, archive);
  const reopened = await openProjectPackage(archive, 'camera-path-reopened', { projectsDirectory: root });
  const reopenedTimeline = readJson(join(reopened.projectPath, 'timeline.json'));
  assert.deepEqual(reopenedTimeline.tracks[2].clips[0].scene3d.keyframes.camera.path, keyframes);
  assert.equal(
    editTimeline(applied, { ...operation, keyframes: [] }, options).tracks[2].clips[0].scene3d.keyframes,
    undefined,
  );
  assert.throws(
    () => editTimeline(applied, { ...operation, property: 'fov', keyframes: [{ time: 0, value: 50 }] }, options),
    /no declared scene channel camera\.fov/,
  );
  assert.throws(
    () =>
      validateSceneChannels([pathCamera], { camera: { path: keyframes, fov: [{ time: 0, value: 50 }] } }, 'fixture'),
    /no declared scene channel|cannot mix camera path/,
  );
  assert.deepEqual(readJson(timelinePath), applied);
});

test('capture restores defaults and applies projection, shortest-path rotation, color and visibility on each seek', () => {
  const bundle = readFileSync(new URL('../src/scene/vendor/three-r180.js', import.meta.url), 'utf8');
  const THREE = runInNewContext(`${bundle}\nAIVEE_THREE`, { AbortController });
  const view = new THREE.PerspectiveCamera();
  const lamp = new THREE.AmbientLight();
  const mesh = new THREE.Group();
  const keys = {
    camera: {
      fov: [
        { time: 0.5, value: 60 },
        { time: 2.5, value: 120 },
      ],
    },
    fill: {
      color: [
        { time: 0.5, value: '#000000' },
        { time: 2.5, value: '#ffffff' },
      ],
    },
    actor: {
      quaternion: [
        { time: 0.5, value: [0, 0, 0, 2] },
        { time: 2.5, value: [0, 0, -Math.SQRT2, -Math.SQRT2] },
      ],
      visible: [
        { time: 0.5, value: true },
        { time: 2.5, value: false },
      ],
    },
  };
  const runtime = createSceneControls(THREE, view, [camera, light, actor], keys, sampleSceneChannel);
  assert.throws(() => runtime.bindControl('actor', lamp), /requires a Three.js object/);
  runtime.bindControl('actor', mesh);
  assert.throws(() => runtime.finishSetup(), /Missing binding.*fill/);
  const controls = createSceneControls(THREE, view, [camera, light, actor], keys, sampleSceneChannel);
  controls.bindControl('actor', mesh);
  controls.bindControl('fill', lamp);
  controls.finishSetup();
  for (const [time, fov, visible, red, angle] of [
    [2.5, 120, false, 1, Math.PI / 2],
    [1.5, 90, true, 0.5, Math.PI / 4],
    [0, 45, true, 0.21586050011389923, 0],
    [0.5, 60, true, 0, 0],
    [20, 120, false, 1, Math.PI / 2],
    [1.5, 90, true, 0.5, Math.PI / 4],
  ]) {
    controls.restore();
    assert.equal(view.fov, 45);
    assert.equal(mesh.visible, true);
    assert.equal(mesh.quaternion.w, 1);
    // Simulate authored writes between restoring the defaults and applying the channels.
    view.fov = 15;
    mesh.visible = !visible;
    lamp.color.setRGB(1, 0, 0);
    controls.apply(time);
    assert.equal(view.fov, fov);
    assert(Math.abs(view.projectionMatrix.elements[5] - 1 / Math.tan((fov * Math.PI) / 360)) < 1e-12);
    assert.equal(mesh.visible, visible);
    assert(Math.abs(lamp.color.r - red) < 1e-12);
    const direction = new THREE.Vector3(1, 0, 0).applyQuaternion(mesh.quaternion);
    assert(Math.abs(direction.x - Math.cos(angle)) < 1e-12 && Math.abs(direction.y - Math.sin(angle)) < 1e-12);
  }
});
