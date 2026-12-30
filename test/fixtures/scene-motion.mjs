import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  createFrameProof,
  createProjectTimeline,
  createScene3d,
  createVideoProject,
  editTimelineBatch,
  planSceneMotion,
} from '../../src/index.mjs';
import { frameToSeconds } from '../../src/media/frame-time.mjs';
import { inspectScene3d } from '../../src/scene/sources.mjs';

const q = (degrees) => [0, 0, Math.sin((degrees * Math.PI) / 360), Math.cos((degrees * Math.PI) / 360)];

export async function renderSceneMotionSmoke(root, fps = 30) {
  const browser = process.env.HYPERFRAMES_BROWSER_PATH || process.env.PRODUCER_HEADLESS_SHELL_PATH;
  assert(browser, 'Set an explicit HyperFrames Chromium path for scene motion smoke.');
  const project = createVideoProject(root, `motion-smoke-${String(fps).replace('/', '-')}`, {
    width: 320,
    height: 180,
    fps,
    durationSeconds: frameToSeconds(30, fps),
  });
  const created = createScene3d(project, 'courier');
  writeFileSync(
    join(project, created.entry),
    `
export function createScene({ THREE, scene, camera, rig }) {
  camera.position.set(0, 1.2, 4); camera.lookAt(0, 0.8, 0);
  const material = new THREE.MeshBasicMaterial({ color: 0xd85b38 });
  for (const [joint, size] of [['leftThigh', [0.3,0.08,0.08]], ['leftShin', [0.3,0.07,0.07]], ['leftFoot', [0.2,0.06,0.12]], ['rightThigh', [0.3,0.08,0.08]], ['rightShin', [0.3,0.07,0.07]], ['rightFoot', [0.2,0.06,0.12]], ['rightUpper', [0.3,0.08,0.08]], ['rightLower', [0.3,0.07,0.07]], ['rightHand', [0.12,0.08,0.1]]]) {
    const geometry = new THREE.BoxGeometry(...size); const mesh = new THREE.Mesh(geometry, material);
    mesh.position.x = size[0] / 2; rig.attach(joint, mesh);
  }
  const grip = new THREE.Group(); grip.name = 'mugGrip'; grip.position.set(0.45, 1.4, 0.3); scene.add(grip);
  const gripGeometry = new THREE.TorusGeometry(0.08, 0.018, 8, 20);
  grip.add(new THREE.Mesh(gripGeometry, new THREE.MeshBasicMaterial({ color: 0xffc857 })));
  return { renderAt() {}, dispose() { material.dispose(); gripGeometry.dispose(); } };
}
`,
  );
  const rig = {
    schemaVersion: 1,
    id: 'courier',
    joints: [
      { id: 'root', parent: null, offset: [0, 0, 0], restQuaternion: [0, 0, 0, 1] },
      { id: 'rightUpper', parent: 'root', offset: [0, 1.2, 0.3], restQuaternion: q(60) },
      { id: 'rightLower', parent: 'rightUpper', offset: [0.3, 0, 0], restQuaternion: q(-120) },
      { id: 'rightHand', parent: 'rightLower', offset: [0.3, 0, 0], restQuaternion: [0, 0, 0, 1] },
      ...['left', 'right'].flatMap((side) => [
        { id: `${side}Thigh`, parent: 'root', offset: [0, 0.8, side === 'left' ? 0.1 : -0.1], restQuaternion: q(60) },
        { id: `${side}Shin`, parent: `${side}Thigh`, offset: [0.3, 0, 0], restQuaternion: q(-120) },
        { id: `${side}Foot`, parent: `${side}Shin`, offset: [0.3, 0, 0], restQuaternion: [0, 0, 0, 1] },
      ]),
    ],
    landmarks: [
      { id: 'palm', joint: 'rightHand', point: [0.05, 0, 0] },
      ...['left', 'right'].flatMap((side) => [
        { id: `${side}Heel`, joint: `${side}Foot`, point: [-0.08, -0.05, 0] },
        { id: `${side}Toe`, joint: `${side}Foot`, point: [0.12, -0.05, 0] },
      ]),
    ],
    materialSlots: [],
    appearances: [{ id: 'plain', materials: {} }],
    expressions: [],
  };
  const descriptorPath = join(project, created.source);
  const descriptor = JSON.parse(readFileSync(descriptorPath, 'utf8'));
  descriptor.rig = 'courier.rig.json';
  descriptor.controls = [
    { id: 'root', kind: 'object', defaults: { position: [0, 0.2, 0], quaternion: [0, 0, 0, 1] } },
    ...rig.joints
      .filter(({ parent }) => parent !== null)
      .map(({ id, restQuaternion }) => ({ id, kind: 'object', defaults: { quaternion: restQuaternion } })),
  ];
  writeFileSync(descriptorPath, JSON.stringify(descriptor));
  writeFileSync(join(project, 'scenes/courier/courier.rig.json'), JSON.stringify(rig));
  const timeline = createProjectTimeline(project);
  timeline.tracks
    .find(({ id }) => id === 'overlay-main')
    .clips.push({
      id: 'motion-shot',
      timelineStart: 0,
      durationSeconds: frameToSeconds(24, fps),
      scene3d: { source: created.source },
    });
  const request = {
    schemaVersion: 1,
    trackId: 'overlay-main',
    clipId: 'motion-shot',
    root: 'root',
    floorY: 0,
    legs: [
      {
        id: 'left',
        upper: 'leftThigh',
        lower: 'leftShin',
        end: 'leftFoot',
        heel: 'leftHeel',
        toe: 'leftToe',
        pole: [0, 0, 1],
      },
      {
        id: 'right',
        upper: 'rightThigh',
        lower: 'rightShin',
        end: 'rightFoot',
        heel: 'rightHeel',
        toe: 'rightToe',
        pole: [0, 0, -1],
      },
    ],
    actions: [
      { type: 'idle', startFrame: 0, endFrameExclusive: 4 },
      { type: 'walk', startFrame: 4, endFrameExclusive: 20, steps: 2, stride: 0.04, lift: 0.01, firstFoot: 'left' },
      {
        type: 'reach',
        startFrame: 4,
        endFrameExclusive: 8,
        upper: 'rightUpper',
        lower: 'rightLower',
        end: 'rightHand',
        pole: [0, 0, 1],
        target: [0.45, 1.4, 0.3],
        palmOffset: [0.05, 0, 0],
        palm: 'palm',
        targetObject: 'mugGrip',
        targetPoint: [0, 0, 0],
        targetQuaternion: [0, 0, 0, 1],
        expectedRelativeQuaternion: [0, 0, 0, 1],
      },
      {
        type: 'hold',
        startFrame: 8,
        endFrameExclusive: 14,
        upper: 'rightUpper',
        lower: 'rightLower',
        end: 'rightHand',
        pole: [0, 0, 1],
        target: [0.45, 1.4, 0.3],
        palmOffset: [0.05, 0, 0],
        palm: 'palm',
        targetObject: 'mugGrip',
        targetPoint: [0, 0, 0],
        targetQuaternion: [0, 0, 0, 1],
        expectedRelativeQuaternion: [0, 0, 0, 1],
        releaseFrames: 4,
      },
      { type: 'idle', startFrame: 20, endFrameExclusive: 24 },
    ],
  };
  const plan = planSceneMotion(timeline, request, { projectPath: project });
  const applied = editTimelineBatch(timeline, plan.operations, { projectPath: project });
  const digest = inspectScene3d(project, created.source).sourceDigest;
  const proof = await createFrameProof(project, applied, join(root, `motion-proof-${String(fps).replace('/', '-')}`), {
    frames: [2, 8, 12, 19, 23],
    replayFrames: [19, 8, 12, 8],
    contactSheet: true,
    trustedSceneDigests: [digest],
    sceneContacts: plan.sceneContacts,
  });
  assert.equal(proof.passed, true, JSON.stringify(proof.after.sceneContacts));
  assert(proof.after.sceneContacts.contacts.length > 0);
  assert(proof.after.sceneContacts.contacts.some((contact) => contact.id === 'palm-hold-8' && contact.passed === true));
  assert(proof.after.sceneContacts.contacts.every(({ passed }) => passed === true));
  assert(proof.after.replay.every(({ matches }) => matches));

  if (fps === 30) {
    const rootPosition = plan.operations.find(
      (operation) => operation.target === 'root' && operation.property === 'position',
    );
    const faultKeys = structuredClone(rootPosition.keyframes);
    const atEight = faultKeys.find((key) => Math.abs(key.time - frameToSeconds(8, fps)) < 1e-8);
    atEight.value[0] += 0.1;
    const badTimeline = editTimelineBatch(
      timeline,
      plan.operations.map((operation) =>
        operation === rootPosition ? { ...operation, keyframes: faultKeys } : operation,
      ),
      { projectPath: project },
    );
    const badPlan = planSceneMotion(timeline, request, { projectPath: project });
    const badContacts = badPlan.sceneContacts;
    const bad = await createFrameProof(project, badTimeline, join(root, 'motion-proof-bad'), {
      frames: [8, 12],
      contactSheet: true,
      trustedSceneDigests: [digest],
      sceneContacts: badContacts,
    });
    assert.equal(bad.passed, false);
    assert(bad.after.sceneContacts.contacts.some((contact) => contact.passed === false));
  }
  return { fps, plan, proof };
}
