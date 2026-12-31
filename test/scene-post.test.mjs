import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  createProjectTimeline,
  createScene3d,
  createVideoProject,
  editTimeline,
  openProjectPackage,
  previewTimelineEdit,
  saveProjectPackage,
} from '../src/index.mjs';
import { SCENE_POST_LIMITS, scenePostEnabled, validateScenePost } from '../src/scene/post.mjs';
import { applyTimelineReviewPlan } from '../src/timeline/history-store.mjs';

const cliPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'cli.mjs');

const valid = {
  schemaVersion: 1,
  depthOfField: { focusDistance: 'camera', aperture: 0.35, maxRadiusPx: 4 },
  contactShading: { intensity: 0.18, radiusPx: 5, maxDistance: 0.25 },
  bloom: { threshold: 0.8, intensity: 0.08, radiusPx: 4 },
  shafts: { sourceWorld: [-2, 3, -4], color: '#FFDDB0', intensity: 0.06, length: 0.25 },
};

test('scene post settings validate strict bounds and zero settings preserve direct rendering', () => {
  assert.deepEqual(validateScenePost(valid), valid);
  assert.equal(scenePostEnabled(valid), true);
  assert.equal(scenePostEnabled({ schemaVersion: 1 }), false);
  assert.equal(
    scenePostEnabled({ schemaVersion: 1, depthOfField: { focusDistance: 'camera', aperture: 0, maxRadiusPx: 12 } }),
    false,
  );
  assert.equal(SCENE_POST_LIMITS.maxTargetPixels, 16_000_000);
  assert.throws(() => validateScenePost({ ...valid, extra: true }), /unknown field/i);
  assert.throws(() => validateScenePost({ ...valid, shafts: { ...valid.shafts, color: 'white' } }), /six-digit/i);
  assert.throws(
    () => validateScenePost({ ...valid, bloom: { ...valid.bloom, intensity: 0.51 } }),
    /between 0 and 0.5/i,
  );
  assert.throws(
    () => validateScenePost({ ...valid, contactShading: { ...valid.contactShading, radiusPx: Number.NaN } }),
    /finite/i,
  );
  assert.throws(
    () => validateScenePost({ schemaVersion: 1, depthOfField: { focusDistance: 0, aperture: 0.2, maxRadiusPx: 4 } }),
    /positive distance/i,
  );
});

test('set-scene-post edits only the selected occurrence and returns a scene-revision review plan', async (context) => {
  const root = mkdtempSync(join(tmpdir(), 'aivee-scene-post-'));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const project = createVideoProject(root, 'post-edit', { width: 320, height: 180, fps: 30, durationSeconds: 2 });
  const scene = createScene3d(project, 'post-test');
  const timeline = createProjectTimeline(project);
  timeline.tracks
    .find(({ id }) => id === 'overlay-main')
    .clips.push({
      id: 'first',
      timelineStart: 0,
      durationSeconds: 1,
      scene3d: { source: scene.source, parameters: { color: '#beef00' } },
    });
  timeline.tracks.push({
    id: 'overlay-secondary',
    order: 3,
    kind: 'overlay',
    clips: [{ id: 'sibling', timelineStart: 0, durationSeconds: 1, scene3d: { source: scene.source } }],
  });
  const operation = { type: 'set-scene-post', trackId: 'overlay-main', clipId: 'first', post: valid };
  const preview = previewTimelineEdit(timeline, [operation], { projectPath: project, includePlan: true });
  const changed = editTimeline(timeline, operation, { projectPath: project });
  assert.match(preview.reviewPlan.baseSceneSha256, /^[a-f0-9]{64}$/);
  assert.match(preview.reviewPlan.resultSceneSha256, /^[a-f0-9]{64}$/);
  const timelinePath = join(project, 'timeline.json');
  writeFileSync(timelinePath, `${JSON.stringify(timeline, null, 2)}\n`);
  const operationPath = join(root, 'post-operation.json');
  writeFileSync(operationPath, JSON.stringify(operation));
  const cliPreview = JSON.parse(
    execFileSync(
      process.execPath,
      [cliPath, 'timeline', 'preview-edit', timelinePath, operationPath, '--plan', project],
      {
        encoding: 'utf8',
      },
    ),
  );
  assert.match(cliPreview.reviewPlan.baseSceneSha256, /^[a-f0-9]{64}$/);
  assert.match(cliPreview.reviewPlan.resultSceneSha256, /^[a-f0-9]{64}$/);
  applyTimelineReviewPlan(timelinePath, preview.reviewPlan);
  assert.deepEqual(JSON.parse(readFileSync(timelinePath, 'utf8')), changed);
  const archivePath = join(root, 'scene-post.aivee');
  await saveProjectPackage(project, archivePath);
  const reopened = await openProjectPackage(archivePath, 'post-reopened', { projectsDirectory: root });
  const reopenedTimeline = JSON.parse(readFileSync(join(reopened.projectPath, 'timeline.json'), 'utf8'));
  assert.deepEqual(
    reopenedTimeline.tracks.find(({ id }) => id === 'overlay-main').clips.find(({ id }) => id === 'first').scene3d.post,
    valid,
  );
  const first = changed.tracks.find(({ id }) => id === 'overlay-main').clips.find(({ id }) => id === 'first');
  assert.deepEqual(first.scene3d.parameters, { color: '#beef00' });
  assert.deepEqual(first.scene3d.post, valid);
  assert.equal(changed.tracks.find(({ id }) => id === 'overlay-secondary').clips[0].scene3d.post, undefined);
  const cleared = editTimeline(changed, { ...operation, post: null }, { projectPath: project });
  const clearedFirst = cleared.tracks.find(({ id }) => id === 'overlay-main').clips.find(({ id }) => id === 'first');
  assert.equal(clearedFirst.scene3d.post, undefined);
  assert.deepEqual(clearedFirst.scene3d.parameters, { color: '#beef00' });
});
