import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createProjectTimeline, createScene3d, createVideoProject, planSceneMotion } from '../src/index.mjs';
import { frameToSeconds } from '../src/media/frame-time.mjs';
import { validateSceneContacts } from '../src/qa/scene-contacts.mjs';

const q = (degrees) => [0, 0, Math.sin((degrees * Math.PI) / 360), Math.cos((degrees * Math.PI) / 360)];
function fixture(context, fps = 30, durationSeconds = 2) {
  const temp = mkdtempSync(join(tmpdir(), 'aivee-motion-'));
  context.after(() => rmSync(temp, { recursive: true, force: true }));
  const project = createVideoProject(temp, 'motion', { width: 320, height: 180, fps, durationSeconds });
  const created = createScene3d(project, 'courier');
  writeFileSync(
    join(project, 'scenes/courier/scene.mjs'),
    'export function createScene() { return { renderAt() {}, dispose() {} }; }\n',
  );
  const rig = {
    schemaVersion: 1,
    id: 'courier',
    joints: [
      { id: 'root', parent: null, offset: [0, 0, 0], restQuaternion: [0, 0, 0, 1] },
      { id: 'torso', parent: 'root', offset: [0, 0.4, 0], restQuaternion: [0, 0, 0, 1] },
      { id: 'rightUpper', parent: 'root', offset: [0, 1.2, 0.3], restQuaternion: q(60) },
      { id: 'rightLower', parent: 'rightUpper', offset: [0.3, 0, 0], restQuaternion: q(-120) },
      { id: 'rightHand', parent: 'rightLower', offset: [0.3, 0, 0], restQuaternion: [0, 0, 0, 1] },
      { id: 'leftThigh', parent: 'root', offset: [0, 0.8, 0.1], restQuaternion: q(60) },
      { id: 'leftShin', parent: 'leftThigh', offset: [0.3, 0, 0], restQuaternion: q(-120) },
      { id: 'leftFoot', parent: 'leftShin', offset: [0.3, 0, 0], restQuaternion: [0, 0, 0, 1] },
      { id: 'rightThigh', parent: 'root', offset: [0, 0.8, -0.1], restQuaternion: q(60) },
      { id: 'rightShin', parent: 'rightThigh', offset: [0.3, 0, 0], restQuaternion: q(-120) },
      { id: 'rightFoot', parent: 'rightShin', offset: [0.3, 0, 0], restQuaternion: [0, 0, 0, 1] },
    ],
    landmarks: [
      { id: 'palm', joint: 'rightHand', point: [0.05, 0, 0] },
      { id: 'leftHeel', joint: 'leftFoot', point: [-0.08, -0.05, 0] },
      { id: 'leftToe', joint: 'leftFoot', point: [0.12, -0.05, 0] },
      { id: 'rightHeel', joint: 'rightFoot', point: [-0.08, -0.05, 0] },
      { id: 'rightToe', joint: 'rightFoot', point: [0.12, -0.05, 0] },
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
    .clips.push({ id: 'take', timelineStart: 0, durationSeconds: 1, scene3d: { source: created.source } });
  return { project, timeline };
}

const request = (actions = [{ type: 'idle', startFrame: 0, endFrameExclusive: 24 }]) => ({
  schemaVersion: 1,
  trackId: 'overlay-main',
  clipId: 'take',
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
  actions,
});

for (const fps of [30, '30000/1001'])
  test(`motion planner emits deterministic editable keyframes at ${fps}`, (context) => {
    const { project, timeline } = fixture(context, fps);
    const plan = planSceneMotion(
      timeline,
      request([
        { type: 'idle', startFrame: 0, endFrameExclusive: 4 },
        { type: 'walk', startFrame: 4, endFrameExclusive: 20, steps: 2, stride: 0.04, lift: 0.01, firstFoot: 'left' },
        { type: 'gesture', startFrame: 5, endFrameExclusive: 12, joints: { torso: q(18) } },
        { type: 'turn', startFrame: 20, endFrameExclusive: 24, yawDegrees: 8, firstFoot: 'right' },
      ]),
      { projectPath: project },
    );
    assert.equal(plan.type, 'scene-motion-plan');
    assert.equal(plan.reviewRequired, true);
    assert.ok(plan.preview.reviewPlan);
    assert.equal(plan.operations.length, 9);
    const torsoKeys = plan.operations.find((operation) => operation.target === 'torso').keyframes;
    assert.deepEqual(torsoKeys.at(-1).value, [0, 0, 0, 1]);
    assert.ok(plan.diagnostics.maxForwardError < 1e-5);
    assert.ok(plan.sceneContacts.contacts.length > 0);
    assert.equal(validateSceneContacts(timeline, plan.sceneContacts).clip.id, 'take');
    assert.deepEqual(
      plan,
      planSceneMotion(
        timeline,
        request([
          { type: 'idle', startFrame: 0, endFrameExclusive: 4 },
          { type: 'walk', startFrame: 4, endFrameExclusive: 20, steps: 2, stride: 0.04, lift: 0.01, firstFoot: 'left' },
          { type: 'gesture', startFrame: 5, endFrameExclusive: 12, joints: { torso: q(18) } },
          { type: 'turn', startFrame: 20, endFrameExclusive: 24, yawDegrees: 8, firstFoot: 'right' },
        ]),
        { projectPath: project },
      ),
    );
  });

test('motion planner rejects unreachable stride, key conflicts and oversized clips before sampling', (context) => {
  const { project, timeline } = fixture(context);
  assert.throws(
    () =>
      planSceneMotion(
        timeline,
        request([
          { type: 'walk', startFrame: 0, endFrameExclusive: 24, steps: 2, stride: 8, lift: 0.1, firstFoot: 'left' },
        ]),
        { projectPath: project },
      ),
    /cannot reach|unreachable/i,
  );
  assert.throws(() => planSceneMotion(timeline, { ...request(), floorY: 2 }, { projectPath: project }), /floorY/);
  assert.throws(
    () =>
      planSceneMotion(
        timeline,
        { ...request(), jointLimits: { leftThigh: { maxFromRestDegrees: 0 } } },
        { projectPath: project },
      ),
    /maxFromRestDegrees/,
  );
  const conflict = structuredClone(timeline);
  conflict.tracks.find(({ id }) => id === 'overlay-main').clips[0].scene3d.keyframes = {
    leftFoot: { quaternion: [{ time: 0, value: [0, 0, 0, 1] }] },
  };
  assert.throws(() => planSceneMotion(conflict, request(), { projectPath: project }), /replaceExisting/);
  const long = fixture(context, 30, 20);
  const oversized = structuredClone(long.timeline);
  oversized.tracks.find(({ id }) => id === 'overlay-main').clips[0].durationSeconds = 20;
  assert.throws(
    () =>
      planSceneMotion(oversized, request([{ type: 'idle', startFrame: 0, endFrameExclusive: 24 }]), {
        projectPath: long.project,
      }),
    /planner limit/i,
  );
});

test('plan-motion CLI returns the same deterministic operations as the API', (context) => {
  const { project, timeline } = fixture(context, 30);
  const motion = request([{ type: 'idle', startFrame: 0, endFrameExclusive: 24 }]);
  const timelinePath = join(project, 'motion-timeline.json');
  const requestPath = join(project, 'motion-request.json');
  writeFileSync(timelinePath, JSON.stringify(timeline));
  writeFileSync(requestPath, JSON.stringify(motion));
  const cliPath = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
  const result = JSON.parse(
    execFileSync(process.execPath, [cliPath, 'timeline', 'plan-motion', timelinePath, requestPath, project], {
      encoding: 'utf8',
    }),
  );
  const api = planSceneMotion(timeline, motion, { projectPath: project });
  assert.deepEqual(result.operations, api.operations);
  assert.equal(result.baseTimelineSha256, api.baseTimelineSha256);
});

test('reach and hold solve an authored arm chain and emit a target-relative contact request', (context) => {
  const { project, timeline } = fixture(context, 30);
  const armAction = (type, startFrame, endFrameExclusive) => ({
    type,
    startFrame,
    endFrameExclusive,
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
    ...(type === 'hold' ? { releaseFrames: 4 } : {}),
  });
  const plan = planSceneMotion(
    timeline,
    request([
      { type: 'idle', startFrame: 0, endFrameExclusive: 24 },
      armAction('reach', 4, 8),
      armAction('hold', 8, 14),
    ]),
    { projectPath: project },
  );
  assert.ok(plan.operations.some((operation) => operation.target === 'rightHand'));
  assert.ok(plan.sceneContacts.contacts.some((contact) => contact.id === 'palm-hold-8'));
  assert(Number.isFinite(plan.diagnostics.minimumSoleY));
  assert.equal(plan.sceneContacts.landmarks.find((landmark) => landmark.id === 'grip-mugGrip').object, 'mugGrip');
  assert.equal(validateSceneContacts(timeline, plan.sceneContacts).clip.id, 'take');
  assert.throws(
    () =>
      planSceneMotion(timeline, request([{ type: 'hold', ...armAction('hold', 8, 14), palmOffset: [0, 0, 0] }]), {
        projectPath: project,
      }),
    /palm offset.*authored landmark/i,
  );
});

test('motion planner rejects a hold release that extends beyond its scene occurrence', (context) => {
  const { project, timeline } = fixture(context);
  const hold = {
    type: 'hold',
    startFrame: 24,
    endFrameExclusive: 28,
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
  };
  assert.throws(
    () => planSceneMotion(timeline, request([hold]), { projectPath: project }),
    /hold release extends beyond the scene occurrence/,
  );
});

test('adjacent pose and gesture actions keep quaternion continuity at their shared boundary', (context) => {
  const { project, timeline } = fixture(context, 30);
  const pose = q(18);
  const plan = planSceneMotion(
    timeline,
    request([
      { type: 'idle', startFrame: 0, endFrameExclusive: 4 },
      { type: 'pose', startFrame: 4, endFrameExclusive: 12, joints: { torso: pose } },
      { type: 'gesture', startFrame: 12, endFrameExclusive: 18, joints: { torso: q(50) } },
    ]),
    { projectPath: project },
  );
  const keys = plan.operations.find((operation) => operation.target === 'torso').keyframes;
  const boundaryTime = frameToSeconds(12, 30);
  const boundary = keys.find((key) => Math.abs(key.time - boundaryTime) < 1e-8);
  assert.deepEqual(boundary.value, pose);
  assert.deepEqual(keys.at(-1).value, pose);
});
