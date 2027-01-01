import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  applyTimelineReviewPlan,
  createProjectTimeline,
  createScene3d,
  createVideoProject,
  planSceneReach,
} from '../src/index.mjs';
import { sampleSceneChannel } from '../src/scene/controls.mjs';

const run = promisify(execFile);
const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
const rigAgreement = 'authored-two-link-plus-x-fixed-unit-parent-v1';

function makeFixture(context, fps = '30000/1001') {
  const root = mkdtempSync(join(tmpdir(), 'aivee-scene-reach-'));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const project = createVideoProject(root, 'reach', { width: 320, height: 180, fps, durationSeconds: 5 });
  const source = createScene3d(project, 'arm');
  const controls = [
    { id: 'upper', kind: 'object', defaults: { position: [0, 1.4, 0], quaternion: [0, 0, 0, 1], scale: [1, 1, 1] } },
    { id: 'lower', kind: 'object', defaults: { position: [0.36, 0, 0], quaternion: [0, 0, 0, 1], scale: [1, 1, 1] } },
  ];
  writeFileSync(join(project, source.source), JSON.stringify({ ...source.descriptor, controls }));
  writeFileSync(
    join(project, source.entry),
    'export function createScene() { return { renderAt() {}, dispose() {} }; }\n',
  );
  const timeline = createProjectTimeline(project);
  timeline.tracks[2].clips.push({
    id: 'arm-take',
    timelineStart: 0.5,
    durationSeconds: 2.8,
    compositionTimeOffsetSeconds: 0.25,
    scene3d: { source: source.source },
  });
  return { root, project, timeline };
}

function request(overrides = {}) {
  return {
    schemaVersion: 1,
    trackId: 'overlay-main',
    clipId: 'arm-take',
    upperTarget: 'upper',
    lowerTarget: 'lower',
    root: [0, 1.4, 0],
    lengths: [0.36, 0.32],
    pole: [0, 1, -1],
    rigAgreement,
    waypoints: [
      { time: 0.25, position: [0.25, 1.05, 0] },
      { time: 0.85, position: [0.5, 1.15, 0.08] },
      { time: 1.45, position: [0.5, 1.15, 0.08] },
      { time: 1.65, position: [0.55, 1.2, 0.1] },
      { time: 3.05, position: [0.25, 1.05, 0] },
    ],
    ...overrides,
  };
}

test('scene reach samples rational project frames and waypoint boundaries into two revision-bound operations', async (context) => {
  const { project, timeline, root } = makeFixture(context);
  const plan = planSceneReach(timeline, request(), { projectPath: project });
  assert.equal(plan.operations.length, 2);
  assert.deepEqual(
    plan.operations.map(({ target, property }) => [target, property]),
    [
      ['upper', 'quaternion'],
      ['lower', 'quaternion'],
    ],
  );
  assert.equal(plan.reviewRequired, true);
  assert.equal(plan.preview.reviewPlan.baseTimelineSha256, plan.baseTimelineSha256);
  assert.equal(plan.diagnostics.projectFps, '30000/1001');
  assert(plan.diagnostics.sampleCount > 80);
  assert(plan.diagnostics.samples.some(({ sourceTimeSeconds }) => sourceTimeSeconds === 0.85));
  assert(plan.diagnostics.samples.some(({ sourceTimeSeconds }) => sourceTimeSeconds === 1.45));
  assert(plan.diagnostics.maxWristError < 1.5e-8);
  assert(plan.diagnostics.minimumUpperHemisphereDot >= 0);
  assert(plan.diagnostics.minimumLowerHemisphereDot >= 0);
  assert(
    plan.diagnostics.samples.every(
      ({ upperLength, lowerLength, wristError }) =>
        Math.abs(upperLength - 0.36) < 1.5e-8 && Math.abs(lowerLength - 0.32) < 1.5e-8 && wristError < 1.5e-8,
    ),
  );
  assert.equal(plan.diagnostics.rigHierarchyVerified, false);
  assert.equal(plan.diagnostics.rejectedSamples.length, 0);
  const upperKeys = plan.operations[0].keyframes;
  const lowerKeys = plan.operations[1].keyframes;
  const reversedTimes = [...plan.diagnostics.samples].reverse().map(({ sourceTimeSeconds }) => sourceTimeSeconds);
  for (const time of [...reversedTimes, ...reversedTimes]) {
    const upper = sampleSceneChannel('quaternion', [0, 0, 0, 1], upperKeys, time);
    const lower = sampleSceneChannel('quaternion', [0, 0, 0, 1], lowerKeys, time);
    assert(upper.every((component) => Number.isFinite(component)));
    assert(lower.every((component) => Number.isFinite(component)));
    assert.deepEqual(upper, sampleSceneChannel('quaternion', [0, 0, 0, 1], upperKeys, time));
    assert.deepEqual(lower, sampleSceneChannel('quaternion', [0, 0, 0, 1], lowerKeys, time));
  }

  const timelinePath = join(root, 'timeline.json');
  const requestPath = join(root, 'request.json');
  writeFileSync(timelinePath, JSON.stringify(timeline));
  writeFileSync(requestPath, JSON.stringify(request()));
  const cliPlan = JSON.parse(
    (await run(process.execPath, [cli, 'timeline', 'plan-reach', timelinePath, requestPath, project])).stdout,
  );
  assert.deepEqual(cliPlan, plan);
  writeFileSync(join(project, 'timeline.json'), `${JSON.stringify(timeline, null, 2)}\n`);
  const descriptorPath = join(project, 'scenes/arm/scene.json');
  const descriptor = JSON.parse(readFileSync(descriptorPath, 'utf8'));
  writeFileSync(
    descriptorPath,
    `${JSON.stringify({ ...descriptor, parameters: { ...descriptor.parameters, color: { ...descriptor.parameters.color, default: '#8899aa' } } }, null, 2)}\n`,
  );
  assert.throws(
    () => applyTimelineReviewPlan(join(project, 'timeline.json'), plan.preview.reviewPlan),
    /stale.*scene revision/i,
  );
  assert.deepEqual(JSON.parse(readFileSync(join(project, 'timeline.json'), 'utf8')), timeline);
});

test('scene reach rejects unsupported rigs, conflicting curves, occurrence gaps and unreachable sampled targets', (context) => {
  const { project, timeline } = makeFixture(context, 30);
  const plan = (scene, input = request()) => planSceneReach(scene, input, { projectPath: project });
  assert.throws(() => plan(timeline, request({ rigAgreement: undefined })), /rigAgreement must explicitly/);
  assert.throws(() => plan(timeline, request({ upperTarget: 'missing' })), /declared object with a quaternion channel/);
  assert.throws(
    () => plan(timeline, request({ waypoints: request().waypoints.slice(1) })),
    /must cover the scene occurrence source range/,
  );

  const conflicted = structuredClone(timeline);
  conflicted.tracks[2].clips[0].scene3d.keyframes = {
    upper: { quaternion: [{ time: 0.25, value: [0, 0, 0, 1] }] },
  };
  assert.throws(() => plan(conflicted), /require replaceExisting: true/);
  const replaced = plan(conflicted, request({ replaceExisting: true }));
  assert.equal(replaced.operations.length, 2);

  for (const target of ['upper', 'lower']) {
    for (const property of ['position', 'scale']) {
      const movingRig = structuredClone(timeline);
      movingRig.tracks[2].clips[0].scene3d.keyframes = {
        [target]: { [property]: [{ time: 0.25, value: property === 'position' ? [0, 0, 0] : [1, 1, 1] }] },
      };
      assert.throws(
        () => plan(movingRig, request({ replaceExisting: true })),
        (error) =>
          error.code === 'SCENE_REACH_RIG_CURVE_CONFLICT' && new RegExp(`${target}\\.${property}`).test(error.message),
      );
    }
  }

  const descriptorPath = join(project, 'scenes/arm/scene.json');
  const originalDescriptor = readFileSync(descriptorPath);
  const descriptor = JSON.parse(originalDescriptor);
  descriptor.controls[0].defaults.position = [1, 0, 0];
  writeFileSync(descriptorPath, JSON.stringify(descriptor));
  assert.throws(() => plan(timeline), /upper-control position does not match root/);
  writeFileSync(descriptorPath, originalDescriptor);

  const impossible = request({
    waypoints: [
      { time: 0.25, position: [0, 1.4, 0] },
      { time: 0.85, position: [0.5, 1.15, 0.08] },
      { time: 1.45, position: [0.5, 1.15, 0.08] },
      { time: 1.65, position: [0.55, 1.2, 0.1] },
      { time: 3.05, position: [0.25, 1.05, 0] },
    ],
  });
  assert.throws(
    () => plan(timeline, impossible),
    (error) => {
      assert.equal(error.code, 'SCENE_REACH_UNREACHABLE');
      assert(error.diagnostics.rejectedSamples.length > 0);
      return true;
    },
  );
});

test('scene reach preflights long legal clips before constructing project frame samples', (context) => {
  const { project, timeline } = makeFixture(context, 30);
  timeline.project.durationSeconds = 101;
  timeline.tracks[2].clips[0].durationSeconds = 100;
  assert.throws(
    () =>
      planSceneReach(
        timeline,
        request({
          waypoints: [
            { time: 0.25, position: [0.25, 1.05, 0] },
            { time: 100.25, position: [0.25, 1.05, 0] },
          ],
        }),
        { projectPath: project },
      ),
    (error) => error.code === 'SCENE_REACH_SAMPLE_LIMIT' && /bounded frame and waypoint samples/.test(error.message),
  );
});

test('scene reach also uses integer 30 fps frame samples', (context) => {
  const { project, timeline } = makeFixture(context, 30);
  const plan = planSceneReach(timeline, request(), { projectPath: project });
  assert.equal(plan.diagnostics.projectFps, 30);
  assert(plan.diagnostics.sampleCount > 80);
  assert.equal(plan.diagnostics.maxWristError < 1.5e-8, true);
});

test('scene reach checks declared rig parentage and exact two-link offsets when a rig is present', (context) => {
  const { project, timeline } = makeFixture(context);
  const scenePath = join(project, 'scenes/arm/scene.json');
  const descriptor = JSON.parse(readFileSync(scenePath, 'utf8'));
  descriptor.rig = 'arm.rig.json';
  descriptor.controls = ['base', 'upper', 'lower', 'hand'].map((id) => ({
    id,
    kind: 'object',
    defaults: { quaternion: [0, 0, 0, 1] },
  }));
  writeFileSync(scenePath, JSON.stringify(descriptor));
  const rigPath = join(project, 'scenes/arm/arm.rig.json');
  const rig = {
    schemaVersion: 1,
    id: 'arm',
    joints: [
      { id: 'base', parent: null, offset: [0, 0, 0], restQuaternion: [0, 0, 0, 1] },
      { id: 'upper', parent: 'base', offset: [0, 1.4, 0], restQuaternion: [0, 0, 0, 1] },
      { id: 'lower', parent: 'upper', offset: [0.36, 0, 0], restQuaternion: [0, 0, 0, 1] },
      { id: 'hand', parent: 'lower', offset: [0.32, 0, 0], restQuaternion: [0, 0, 0, 1] },
    ],
    landmarks: [],
    materialSlots: ['body'],
    appearances: [{ id: 'default', materials: { body: '#a64126' } }],
    expressions: [],
  };
  writeFileSync(rigPath, JSON.stringify(rig));
  const plan = planSceneReach(timeline, request(), { projectPath: project });
  assert.equal(plan.diagnostics.rigDeclarationVerified, true);
  rig.joints[3].offset = [0.31, 0, 0];
  writeFileSync(rigPath, JSON.stringify(rig));
  assert.throws(() => planSceneReach(timeline, request(), { projectPath: project }), /two-link lengths, and wrist/);
});
