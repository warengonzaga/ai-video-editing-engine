import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'node:test';
import {
  composeProjectTemplates,
  createProjectTimeline,
  createScene3d,
  createVideoProject,
  editTimeline,
  exportProjectTemplate,
  inspectProjectTemplate,
  inspectScene3d,
  inspectTimeline,
  instantiateProjectTemplate,
  openProjectPackage,
  previewTimelineAsync,
  previewTimelineEdit,
  renderTimelineAsync,
  saveProjectPackage,
  validateProjectTemplate,
  validateScene3d,
  validateTimeline,
} from '../src/index.mjs';

const roots = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { force: true, recursive: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'aivee-scene-test-'));
  roots.push(root);
  const project = createVideoProject(root, 'scenes', { width: 320, height: 180, fps: 12, durationSeconds: 3 });
  const scene = createScene3d(project, 'example');
  const timeline = createProjectTimeline(project);
  const clip = {
    id: 'cube',
    timelineStart: 0.5,
    durationSeconds: 2,
    scene3d: { source: scene.source, parameters: { color: '#abcdef' } },
  };
  timeline.tracks[2].clips.push(clip);
  return { root, project, scene, timeline, clip };
}

test('scene edits merge only supplied parameters and preserve the source descriptor', () => {
  const { project, scene, timeline, clip } = fixture();
  const operation = {
    type: 'set-scene-parameters',
    trackId: 'overlay-main',
    clipId: 'cube',
    parameters: { rotationSpeed: 2 },
  };
  const options = { projectPath: project };
  const preview = previewTimelineEdit(timeline, operation, { ...options, includePlan: true });
  const edited = editTimeline(timeline, operation, options);
  assert.equal(preview.changes[0].after.scene3d.parameters.rotationSpeed, 2);
  assert.deepEqual(edited.tracks[2].clips[0].scene3d.parameters, { color: '#abcdef', rotationSpeed: 2 });
  assert.deepEqual(clip.scene3d.parameters, { color: '#abcdef' });
  assert.deepEqual(inspectScene3d(project, 'example'), scene);
  assert.match(JSON.stringify(inspectTimeline(edited)), /"mediaType":"scene3d"/);
  for (const parameters of [{ rotationSpeed: 11 }, { color: false }, { unknown: 1 }, []]) {
    assert.throws(() => editTimeline(timeline, { ...operation, parameters }, options), /scene parameter/i);
  }
  assert.throws(() => editTimeline(timeline, operation), /requires projectPath/);
  clip.text = 'Conflicting payload';
  assert.throws(() => validateTimeline(timeline), /exactly one/);
  delete clip.text;
  timeline.tracks[2].locked = true;
  assert.throws(() => editTimeline(timeline, operation, options), /locked/);
});

test('source validation rejects escapes, imports, missing entries, symlinks and incompatible revisions', () => {
  const { project, scene } = fixture();
  const descriptor = join(project, scene.source);
  const entry = join(project, scene.entry);
  const original = readFileSync(entry, 'utf8');
  assert.equal(validateScene3d(project, 'example').valid, true);
  writeFileSync(descriptor, JSON.stringify({ ...scene.descriptor, entry: '../scene.mjs' }));
  assert.throws(() => inspectScene3d(project, 'example'), { code: 'SCENE_ENTRY_INVALID' });
  writeFileSync(descriptor, JSON.stringify({ ...scene.descriptor, threeRevision: '179' }));
  assert.throws(() => inspectScene3d(project, 'example'), { code: 'SCENE_REVISION_UNSUPPORTED' });
  writeFileSync(descriptor, JSON.stringify(scene.descriptor));
  for (const source of [
    "import './other.mjs';",
    "export { createScene } from './other.mjs';",
    "export function createScene() { return import('./other.mjs'); }",
    'export function broken(',
  ]) {
    writeFileSync(entry, source);
    assert.throws(() => inspectScene3d(project, 'example'), { code: 'SCENE_ENTRY_INVALID' });
  }
  rmSync(entry);
  assert.throws(() => inspectScene3d(project, 'example'), { code: 'SCENE_SOURCE_MISSING' });
  if (process.platform !== 'win32') {
    const other = join(project, 'outside.mjs');
    writeFileSync(other, original);
    symlinkSync(other, entry);
    assert.throws(() => inspectScene3d(project, 'example'), { code: 'SCENE_SOURCE_SYMLINK' });
  }
});

test('scene source stays data across inspection, packages, templates and untrusted execution', async () => {
  const { root, project, scene, timeline, clip } = fixture();
  const entry = join(project, scene.entry);
  const sentinel = "throw new Error('scene-sentinel-executed');\n";
  writeFileSync(entry, sentinel);
  timeline.trustedSceneDigests = [inspectScene3d(project, 'example').sourceDigest];
  writeFileSync(join(project, 'timeline.json'), `${JSON.stringify(timeline, null, 2)}\n`);
  const archive = join(root, 'scenes.aivee');
  const template = join(root, 'template');
  await saveProjectPackage(project, archive);
  const { projectPath: reopened } = await openProjectPackage(archive, 'reopened');
  exportProjectTemplate(project, template);
  assert.equal(validateProjectTemplate(template).valid, true);
  assert.equal(inspectProjectTemplate(template).clips, 1);
  const instance = instantiateProjectTemplate(template, 'instantiated', {}, { projectsDirectory: root });
  const composedManifest = join(root, 'compose.json');
  writeFileSync(
    composedManifest,
    JSON.stringify({ schemaVersion: 1, sections: [{ id: 'intro', template: 'template' }] }),
  );
  const { template: composed } = composeProjectTemplates(composedManifest, join(root, 'composed'));
  assert.equal(readFileSync(join(composed, 'project/sections/intro', scene.entry), 'utf8'), sentinel);
  for (const destination of [reopened, instance]) {
    assert.equal(readFileSync(join(destination, scene.entry), 'utf8'), sentinel);
    assert.deepEqual(JSON.parse(readFileSync(join(destination, 'timeline.json'), 'utf8')).tracks[2].clips[0], clip);
  }
  const output = join(root, 'untrusted.mp4');
  await assert.rejects(previewTimelineAsync(project, timeline, 1, 2, output), { code: 'SCENE_TRUST_REQUIRED' });
  await assert.rejects(
    renderTimelineAsync(project, timeline, output, 'draft', {
      trustedSceneDigests: [scene.sourceDigest],
    }),
    { code: 'SCENE_TRUST_REQUIRED' },
  );
  rmSync(entry);
  await assert.rejects(saveProjectPackage(project, join(root, 'missing.aivee')), { code: 'SCENE_SOURCE_MISSING' });
  assert.throws(() => exportProjectTemplate(project, join(root, 'missing-template')), { code: 'SCENE_SOURCE_MISSING' });
});

test('capture rechecks scene approval after progress callbacks and cleans staged files', async () => {
  const { root, project, scene, timeline } = fixture();
  writeFileSync(join(project, 'timeline.json'), `${JSON.stringify(timeline, null, 2)}\n`);
  let changed = false;
  const output = join(root, 'changed-at-launch.mp4');
  await assert.rejects(
    renderTimelineAsync(project, timeline, output, 'draft', {
      trustedSceneDigests: [scene.sourceDigest],
      onProgress(event) {
        if (event.stage === 'capture' && event.phase === 'started') {
          writeFileSync(join(project, scene.entry), "throw new Error('changed-before-launch');\n");
          changed = true;
        }
      },
    }),
    { code: 'SCENE_TRUST_REQUIRED' },
  );
  assert(changed);
  assert(!existsSync(output));
  assert(readdirSync(project).every((path) => !path.startsWith('aivee-capture.tmp-')));
});
