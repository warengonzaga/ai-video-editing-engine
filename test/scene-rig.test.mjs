import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import {
  createProjectTimeline,
  createScene3d,
  createVideoProject,
  editTimeline,
  inspectScene3d,
  resolveSceneRig,
  validateSceneRig,
} from '../src/index.mjs';
import { createSceneControls } from '../src/scene/browser-controls.mjs';
import { createBrowserRig } from '../src/scene/browser-rig.mjs';
import { sampleSceneChannel } from '../src/scene/controls.mjs';
import { threeRuntime } from '../src/scene/sources.mjs';

const validRig = () => ({
  schemaVersion: 1,
  id: 'courier',
  joints: [
    { id: 'root', parent: null, offset: [0, 0, 0], restQuaternion: [0, 0, 0, 1] },
    { id: 'arm', parent: 'root', offset: [0.36, 0, 0], restQuaternion: [0, 0, 0, 1] },
  ],
  landmarks: [{ id: 'wrist', joint: 'arm', point: [0, 0, 0] }],
  materialSlots: ['jacket'],
  appearances: [
    { id: 'copper', materials: { jacket: '#a64126' } },
    { id: 'indigo', materials: { jacket: '#314c9e' } },
  ],
  expressions: ['smile'],
});

test('scene rig validates bounded hierarchy, slots and appearance data', () => {
  const rig = validateSceneRig(validRig(), 'courier.rig.json');
  assert.equal(Math.hypot(...rig.joints[1].offset), 0.36);
  for (const bad of [
    {
      ...validRig(),
      joints: [...validRig().joints, { id: 'root2', parent: null, offset: [0, 0, 0], restQuaternion: [0, 0, 0, 1] }],
    },
    { ...validRig(), joints: [validRig().joints[0], { ...validRig().joints[1], parent: 'missing' }] },
    { ...validRig(), joints: [validRig().joints[0], { ...validRig().joints[1], offset: [0, 0, 0] }] },
    { ...validRig(), appearances: [{ id: 'bad', materials: { jacket: 'red' } }] },
  ])
    assert.throws(() => validateSceneRig(bad), TypeError);
});

test('scene descriptor loads local rig bytes into trusted digest and inspect metadata', (context) => {
  const root = mkdtempSync(join(tmpdir(), 'aivee-rig-'));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const project = createVideoProject(root, 'rigged', { width: 320, height: 180, fps: 30, durationSeconds: 2 });
  const scene = createScene3d(project, 'wide');
  const descriptorPath = join(project, scene.source);
  const descriptor = JSON.parse(readFileSync(descriptorPath, 'utf8'));
  descriptor.parameters = {
    appearance: { type: 'string', default: 'copper', maxLength: 64 },
    smile: { type: 'number', default: 0, min: 0, max: 1 },
  };
  descriptor.rig = 'character.rig.json';
  descriptor.controls = validRig().joints.map(({ id, restQuaternion }) => ({
    id,
    kind: 'object',
    defaults: { quaternion: restQuaternion },
  }));
  writeFileSync(join(project, 'scenes/wide/character.rig.json'), JSON.stringify(validRig()));
  writeFileSync(descriptorPath, JSON.stringify(descriptor));
  const first = inspectScene3d(project, 'scenes/wide/scene.json');
  assert.equal(first.rigSha256.length, 64);
  assert.equal(first.rig.id, 'courier');
  assert.equal(first.resolvedRig.appearanceId, 'copper');
  assert.equal(first.resolvedRig.materials.jacket, '#a64126');
  const timeline = createProjectTimeline(project);
  timeline.tracks[2].clips.push({
    id: 'wide',
    timelineStart: 0,
    durationSeconds: 1,
    scene3d: { source: 'scenes/wide/scene.json', parameters: { appearance: 'indigo', smile: 0.5 } },
  });
  const resolved = resolveSceneRig(first.rig, first.descriptor, { appearance: 'indigo', smile: 0.5 });
  assert.equal(resolved.materials.jacket, '#314c9e');
  assert.equal(resolved.expressions.smile, 0.5);
  assert.throws(
    () =>
      editTimeline(
        timeline,
        {
          type: 'set-scene-parameters',
          trackId: 'overlay-main',
          clipId: 'wide',
          parameters: { appearance: 'unknown' },
        },
        { projectPath: project },
      ),
    /Unknown rig appearance/,
  );
  writeFileSync(join(project, 'scenes/wide/character.rig.json'), JSON.stringify({ ...validRig(), id: 'changed' }));
  assert.notEqual(inspectScene3d(project, 'scenes/wide/scene.json').sourceDigest, first.sourceDigest);
});

test('non-rig scene approvals retain the existing digest formula', (context) => {
  const root = mkdtempSync(join(tmpdir(), 'aivee-rig-digest-'));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const project = createVideoProject(root, 'plain', { width: 320, height: 180, fps: 30, durationSeconds: 2 });
  createScene3d(project, 'plain');
  const inspected = inspectScene3d(project, 'plain');
  const expected = createHash('sha256')
    .update(`aivee-scene-v1\0${inspected.descriptorSha256}\0${inspected.entrySha256}\0${threeRuntime.sha256}`)
    .digest('hex');
  assert.equal(inspected.sourceDigest, expected);
  assert.equal(Object.hasOwn(inspected, 'rig'), false);
});

test('browser rig creates fresh fixed pivots, binds existing controls, and protects structure', () => {
  const bundle = readFileSync(new URL('../src/scene/vendor/three-r180.js', import.meta.url), 'utf8');
  const THREE = runInNewContext(`${bundle}\nAIVEE_THREE`, { AbortController });
  const definition = validRig();
  const scene = new THREE.Scene();
  const controls = createSceneControls(
    THREE,
    new THREE.PerspectiveCamera(),
    definition.joints.map(({ id, restQuaternion }) => ({
      id,
      kind: 'object',
      defaults: { quaternion: restQuaternion },
    })),
    { arm: { quaternion: [{ time: 0, value: [0, 0, 0.7071067811865475, 0.7071067811865475] }] } },
    sampleSceneChannel,
  );
  const rig = createBrowserRig(
    THREE,
    scene,
    { ...definition, appearanceId: 'copper', materials: { jacket: '#a64126' }, expressions: {} },
    controls.bindControl,
  );
  const attached = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
  rig.attach('arm', attached);
  assert.equal(attached.parent, scene.children[0].children[0]);
  assert.equal(
    attached.parent.children.some((child) => child.name === 'wrist'),
    true,
  );
  controls.finishSetup();
  controls.restore();
  controls.apply(0);
  rig.assertIntegrity();
  assert(Math.abs(attached.parent.quaternion.z - Math.SQRT1_2) < 1e-12);
  scene.children[0].position.x = 0.1;
  assert.throws(() => rig.assertIntegrity(true), /changed its authored parent, offset, or unit scale/);
  scene.children[0].position.x = 0;
  attached.parent.position.x += 0.1;
  assert.throws(() => rig.assertIntegrity(), /changed its authored parent, offset, or unit scale/);
  attached.parent.position.x -= 0.1;
  attached.parent.scale.x = 0.5;
  assert.throws(() => rig.assertIntegrity(), /changed its authored parent, offset, or unit scale/);
  const otherScene = new THREE.Scene();
  const otherControls = createSceneControls(
    THREE,
    new THREE.PerspectiveCamera(),
    definition.joints.map(({ id, restQuaternion }) => ({
      id,
      kind: 'object',
      defaults: { quaternion: restQuaternion },
    })),
    {},
    sampleSceneChannel,
  );
  createBrowserRig(
    THREE,
    otherScene,
    { ...definition, joints: [...definition.joints].reverse(), materials: {}, expressions: {} },
    otherControls.bindControl,
  );
  assert.notEqual(otherScene.children[0], scene.children[0]);
});
