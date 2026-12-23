import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  composeProjectTemplates,
  exportProjectTemplate,
  inspectProjectTemplate,
  instantiateProjectTemplate,
  validateProjectTemplate,
} from '../src/index.mjs';
import { registerMediaAsset } from '../src/project/assets.mjs';
import { createVideoProject } from '../src/project/create.mjs';

const cliPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'cli.mjs');

function makeProject(root) {
  const project = createVideoProject(root, 'source-film', { durationSeconds: 4, width: 320, height: 180 });
  const timelinePath = join(project, 'timeline.json');
  const timeline = JSON.parse(readFileSync(timelinePath, 'utf8'));
  timeline.tracks[2].clips.push({ id: 'title-card', text: 'Original title', timelineStart: 0, durationSeconds: 4 });
  writeFileSync(timelinePath, `${JSON.stringify(timeline, null, 2)}\n`);
  return project;
}

test('template API exports, validates, inspects, and instantiates an editable project', () => {
  const root = mkdtempSync(join(tmpdir(), 'aivee-template-'));
  try {
    const source = makeProject(root);
    const template = join(root, 'explainer-template');
    const slots = [
      { id: 'headline', type: 'text', clipId: 'title-card', default: 'Welcome' },
      { id: 'runtime', type: 'duration', default: 5 },
    ];
    assert.deepEqual(
      exportProjectTemplate(source, template, {
        slots,
        renderSettings: { quality: 'high', options: { useProxies: false } },
      }).slots,
      2,
    );
    assert.equal(validateProjectTemplate(template).valid, true);
    assert.equal(inspectProjectTemplate(template).clips, 1);
    const project = instantiateProjectTemplate(
      template,
      'new-film',
      { headline: 'A new subject', runtime: 6 },
      { projectsDirectory: join(root, 'instances') },
    );
    const timeline = JSON.parse(readFileSync(join(project, 'timeline.json'), 'utf8'));
    assert.equal(timeline.project.id, 'new-film');
    assert.equal(timeline.project.durationSeconds, 6);
    assert.equal(timeline.tracks[2].clips[0].text, 'A new subject');
    assert.deepEqual(JSON.parse(readFileSync(join(project, 'render-options.json'), 'utf8')), { useProxies: false });
    assert.equal(inspectProjectTemplate(template).renderSettings.quality, 'high');
    const defaults = instantiateProjectTemplate(
      template,
      'default-film',
      {},
      { projectsDirectory: join(root, 'instances') },
    );
    const defaultsTimeline = JSON.parse(readFileSync(join(defaults, 'timeline.json'), 'utf8'));
    assert.equal(defaultsTimeline.project.durationSeconds, 5);
    assert.equal(defaultsTimeline.tracks[2].clips[0].text, 'Welcome');
    assert.equal(
      JSON.parse(readFileSync(join(source, 'timeline.json'), 'utf8')).tracks[2].clips[0].text,
      'Original title',
    );
    assert.equal(existsSync(join(template, 'project', 'index.html')), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('template media slots register replacement assets only for declared clips', () => {
  const root = mkdtempSync(join(tmpdir(), 'aivee-template-media-'));
  try {
    const source = makeProject(root);
    const originalImage = join(root, 'original.png');
    const replacementImage = join(root, 'replacement.png');
    for (const [path, color] of [
      [originalImage, 'blue'],
      [replacementImage, 'red'],
    ]) {
      const generated = spawnSync('ffmpeg', [
        '-nostdin',
        '-v',
        'error',
        '-y',
        '-f',
        'lavfi',
        '-i',
        `color=c=${color}:s=64x32`,
        '-frames:v',
        '1',
        path,
      ]);
      if (generated.error?.code === 'ENOENT') return test.skip('FFmpeg is not installed.');
      assert.equal(generated.status, 0, generated.stderr.toString());
    }
    const asset = registerMediaAsset(source, originalImage, { id: 'logo' });
    const timelinePath = join(source, 'timeline.json');
    const timeline = JSON.parse(readFileSync(timelinePath, 'utf8'));
    timeline.tracks[0].clips.push({
      id: 'logo-shot',
      assetId: asset.id,
      sourceIn: 0,
      sourceOut: 1,
      timelineStart: 0,
      durationSeconds: 1,
    });
    writeFileSync(timelinePath, `${JSON.stringify(timeline, null, 2)}\n`);
    const template = join(root, 'media-template');
    exportProjectTemplate(source, template, {
      slots: [{ id: 'brand-mark', type: 'image', assetId: 'logo', clipIds: ['logo-shot'] }],
    });
    const instance = instantiateProjectTemplate(
      template,
      'with-new-mark',
      { 'brand-mark': replacementImage },
      { projectsDirectory: join(root, 'instances') },
    );
    const result = JSON.parse(readFileSync(join(instance, 'timeline.json'), 'utf8'));
    assert.equal(result.tracks[0].clips[0].assetId, 'template-brand-mark');
    assert.equal(result.assets.find(({ id }) => id === 'template-brand-mark').type, 'image');
    assert.equal(result.assets.find(({ id }) => id === 'logo').sha256, asset.sha256);
    assert.notEqual(result.assets.find(({ id }) => id === 'template-brand-mark').sha256, asset.sha256);
    rmSync(join(template, 'project', asset.path), { force: true });
    assert.throws(() => validateProjectTemplate(template), /missing or unsafe/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('template validation rejects unlisted native composition sources', () => {
  const root = mkdtempSync(join(tmpdir(), 'aivee-template-composition-'));
  try {
    const source = makeProject(root);
    mkdirSync(join(source, '.hyperframes'), { recursive: true });
    writeFileSync(join(source, '.hyperframes', 'video-state.json'), '{"project":"/home/runner/work/project"}\n');
    const timelinePath = join(source, 'timeline.json');
    const timeline = JSON.parse(readFileSync(timelinePath, 'utf8'));
    timeline.tracks[2].allowOverlap = true;
    timeline.tracks[2].clips.push({
      id: 'template-lower-third',
      composition: 'compositions/lower-third.html',
      timelineStart: 0,
      durationSeconds: 4,
    });
    writeFileSync(timelinePath, `${JSON.stringify(timeline, null, 2)}\n`);
    writeFileSync(join(source, 'compositions', 'lower-third.html'), '<div>title</div>\n');
    const template = join(root, 'template');
    exportProjectTemplate(source, template);
    assert.equal(existsSync(join(template, 'project', '.hyperframes')), false);
    assert.equal(existsSync(join(source, '.hyperframes', 'video-state.json')), true);
    const manifestPath = join(template, 'template.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    manifest.files = manifest.files.filter(({ path }) => path !== 'compositions/lower-third.html');
    const templateTimelinePath = join(template, 'project', 'timeline.json');
    const templateTimeline = readFileSync(templateTimelinePath);
    manifest.files.find(({ path }) => path === 'timeline.json').sha256 = createHash('sha256')
      .update(templateTimeline)
      .digest('hex');
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    assert.throws(() => validateProjectTemplate(template), { code: 'COMPOSITION_SOURCE_NOT_INCLUDED' });
    const cliValidation = spawnSync(process.execPath, [cliPath, 'template', 'validate', template], {
      encoding: 'utf8',
    });
    assert.notEqual(cliValidation.status, 0);
    assert.match(cliValidation.stderr, /COMPOSITION_SOURCE_NOT_INCLUDED/);
    const linkedTemplate = join(root, 'linked-template');
    exportProjectTemplate(source, linkedTemplate);
    const linkedSource = join(linkedTemplate, 'project', 'compositions', 'lower-third.html');
    rmSync(linkedSource);
    symlinkSync(join(root, 'outside.html'), linkedSource);
    assert.throws(
      () => validateProjectTemplate(linkedTemplate),
      (error) => {
        assert.equal(error.code, 'COMPOSITION_SOURCE_SYMLINK');
        assert.equal(error.path, 'compositions/lower-third.html');
        assert.equal(error.trackId, 'overlay-main');
        assert.equal(error.clipId, 'template-lower-third');
        return true;
      },
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('template validation rejects missing files, traversal, incompatible schemas, and forbidden inputs', () => {
  const root = mkdtempSync(join(tmpdir(), 'aivee-template-invalid-'));
  try {
    const source = makeProject(root);
    assert.throws(
      () =>
        exportProjectTemplate(source, join(root, 'credential-template'), {
          renderSettings: { quality: 'high', options: { apiToken: 'private' } },
        }),
      /credential field/,
    );
    writeFileSync(join(source, 'compositions', 'local-path.html'), '<img src="file:///home/editor/brand.png">');
    assert.throws(() => exportProjectTemplate(source, join(root, 'local-path-template')), /machine-local path/);
    rmSync(join(source, 'compositions', 'local-path.html'));
    const template = join(root, 'checked-template');
    exportProjectTemplate(source, template, { slots: [{ id: 'headline', type: 'text', clipId: 'title-card' }] });
    const manifestPath = join(template, 'template.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    manifest.engine.version = '2.0.0';
    writeFileSync(manifestPath, JSON.stringify(manifest));
    assert.throws(() => validateProjectTemplate(template), /requires AIVEE/);
    manifest.engine.version = '0.1.0';
    writeFileSync(manifestPath, JSON.stringify(manifest));
    assert.throws(
      () =>
        instantiateProjectTemplate(
          template,
          'bad-input',
          { headline: 42 },
          { projectsDirectory: join(root, 'instances') },
        ),
      /must be text/,
    );
    assert.throws(
      () =>
        instantiateProjectTemplate(
          template,
          'bad-input',
          { headline: 'ok', other: true },
          { projectsDirectory: join(root, 'instances') },
        ),
      /Unknown template input/,
    );
    assert.throws(
      () => instantiateProjectTemplate(template, '../outside', {}, { projectsDirectory: join(root, 'instances') }),
      /kebab-case/,
    );
    manifest.files[0].path = '../outside';
    writeFileSync(manifestPath, JSON.stringify(manifest));
    assert.throws(() => validateProjectTemplate(template), /Unsafe project-relative path/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('template CLI exports, validates, inspects, and instantiates', () => {
  const root = mkdtempSync(join(tmpdir(), 'aivee-template-cli-'));
  try {
    const project = makeProject(root);
    const slotsPath = join(root, 'slots.json');
    const template = join(root, 'cli-template');
    const inputsPath = join(root, 'inputs.json');
    const projects = join(root, 'projects');
    writeFileSync(
      slotsPath,
      JSON.stringify([{ id: 'headline', type: 'text', clipId: 'title-card', default: 'CLI title' }]),
    );
    writeFileSync(inputsPath, JSON.stringify({ headline: 'CLI instance' }));
    execFileSync(process.execPath, [cliPath, 'template', 'export', project, template, slotsPath]);
    assert.equal(JSON.parse(execFileSync(process.execPath, [cliPath, 'template', 'validate', template])).valid, true);
    assert.equal(
      JSON.parse(execFileSync(process.execPath, [cliPath, 'template', 'inspect', template])).slots.length,
      1,
    );
    const output = JSON.parse(
      execFileSync(process.execPath, [
        cliPath,
        'template',
        'instantiate',
        template,
        'cli-instance',
        inputsPath,
        projects,
      ]),
    );
    assert.equal(
      JSON.parse(readFileSync(join(output.project, 'timeline.json'), 'utf8')).tracks[2].clips[0].text,
      'CLI instance',
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('composition namespaces repeated template instances and preserves parent-clock tracks', () => {
  const root = mkdtempSync(join(tmpdir(), 'aivee-template-compose-'));
  try {
    const source = makeProject(root);
    const bed = join(root, 'bed.wav');
    const generated = spawnSync('ffmpeg', [
      '-nostdin',
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=12',
      bed,
    ]);
    if (generated.error?.code === 'ENOENT') return test.skip('FFmpeg is not installed.');
    assert.equal(generated.status, 0, generated.stderr.toString());
    registerMediaAsset(source, bed, { id: 'bed' });
    const timelinePath = join(source, 'timeline.json');
    const sourceTimeline = JSON.parse(readFileSync(timelinePath, 'utf8'));
    sourceTimeline.tracks[1].clips.push({
      id: 'bed-clip',
      assetId: 'bed',
      sourceIn: 0,
      sourceOut: 4,
      timelineStart: 0,
      durationSeconds: 4,
    });
    writeFileSync(timelinePath, `${JSON.stringify(sourceTimeline, null, 2)}\n`);
    const template = join(root, 'section-template');
    exportProjectTemplate(source, template, {
      slots: [
        { id: 'headline', type: 'text', clipId: 'title-card', default: 'Section' },
        { id: 'runtime', type: 'duration', default: 4 },
      ],
    });
    const bodyTemplate = join(root, 'body-template');
    exportProjectTemplate(source, bodyTemplate, {
      slots: [{ id: 'headline', type: 'text', clipId: 'title-card', default: 'Section' }],
    });
    const manifest = join(root, 'composition.json');
    const output = join(root, 'composed-template');
    writeFileSync(
      manifest,
      JSON.stringify({
        schemaVersion: 1,
        sections: [
          { id: 'hook', template: 'section-template' },
          { id: 'body', template: 'body-template', startFrame: 120, inputs: { headline: 'Body' } },
        ],
        sharedTracks: [{ sectionId: 'hook', trackId: 'audio-main', durationFrames: 360 }],
      }),
    );
    const result = composeProjectTemplates(manifest, output);
    assert.equal(result.durationFrames, 360);
    assert.equal(validateProjectTemplate(output).valid, true);
    const instance = instantiateProjectTemplate(
      output,
      'composed-instance',
      {},
      { projectsDirectory: join(root, 'instances') },
    );
    const timeline = JSON.parse(readFileSync(join(instance, 'timeline.json'), 'utf8'));
    assert.equal(timeline.project.durationSeconds, 12);
    assert.equal(timeline.tracks.find((track) => track.id === 's1-hook-track-overlay-main').clips[0].timelineStart, 0);
    assert.equal(timeline.tracks.find((track) => track.id === 's2-body-track-overlay-main').clips[0].timelineStart, 4);
    assert.equal(new Set(timeline.tracks.map((track) => track.id)).size, timeline.tracks.length);
    assert.ok(timeline.assets.every((asset) => asset.path.startsWith('sections/')));
    const sharedAudio = timeline.tracks.find((track) => track.id === 'shared-s1-hook-track-audio-main');
    assert.equal(sharedAudio.clips[0].timelineStart, 0);
    assert.equal(sharedAudio.clips[0].durationSeconds, 12);
    assert.equal(timeline.tracks.filter((track) => track.kind === 'audio').length, 1);
    assert.equal(JSON.parse(readFileSync(join(template, 'template.json'), 'utf8')).projectId, 'source-film');
    const cliOutput = join(root, 'cli-composed-template');
    const cliResult = JSON.parse(execFileSync(process.execPath, [cliPath, 'template', 'compose', manifest, cliOutput]));
    assert.equal(cliResult.durationFrames, 360);
    assert.equal(validateProjectTemplate(cliOutput).valid, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('composition rejects missing and traversing source components clearly', () => {
  const root = mkdtempSync(join(tmpdir(), 'aivee-template-compose-path-'));
  try {
    const source = makeProject(root);
    const timelinePath = join(source, 'timeline.json');
    const timeline = JSON.parse(readFileSync(timelinePath, 'utf8'));
    timeline.tracks[2].allowOverlap = true;
    timeline.tracks[2].clips.push({
      id: 'unsafe-component',
      composition: '../outside.html',
      timelineStart: 0,
      durationSeconds: 4,
    });
    writeFileSync(timelinePath, `${JSON.stringify(timeline, null, 2)}\n`);
    assert.throws(() => exportProjectTemplate(source, join(root, 'unsafe-template')), {
      code: 'COMPOSITION_SOURCE_INVALID_PATH',
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
