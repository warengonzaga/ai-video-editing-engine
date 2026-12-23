import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  composeProjectTemplates,
  editTimelineFile,
  exportProjectTemplate,
  getTimelineFileHistory,
  inspectProjectTemplate,
  instantiateProjectTemplate,
  listProjectAssets,
  openProjectPackage,
  redoTimelineFile,
  resolveAssetProxies,
  saveProjectPackage,
  undoTimelineFile,
  validateProjectTemplate,
  verifyProjectAssets,
} from '../src/index.mjs';
import { registerMediaAsset } from '../src/project/assets.mjs';
import { createVideoProject } from '../src/project/create.mjs';
import { sampleAudioVolumeKeyframes } from '../src/timeline/audio-volume.mjs';
import { makeComposedMixFixture, makeCompositionFixture, readTimeline } from './fixtures/composed-template.mjs';

const cliPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'cli.mjs');

function makeProject(root) {
  const project = createVideoProject(root, 'source-film', { durationSeconds: 4, width: 320, height: 180 });
  const timelinePath = join(project, 'timeline.json');
  const timeline = JSON.parse(readFileSync(timelinePath, 'utf8'));
  timeline.tracks[2].clips.push({ id: 'title-card', text: 'Original title', timelineStart: 0, durationSeconds: 4 });
  writeFileSync(timelinePath, `${JSON.stringify(timeline, null, 2)}\n`);
  return project;
}

function hashTree(root, current = root) {
  const hashes = new Map();
  for (const entry of readdirSync(current, { withFileTypes: true })) {
    const path = join(current, entry.name);
    if (entry.isDirectory()) {
      for (const [child, hash] of hashTree(root, path)) hashes.set(child, hash);
    } else if (entry.isFile()) {
      const relativePath = path.slice(root.length + 1).replaceAll('\\', '/');
      hashes.set(relativePath, createHash('sha256').update(readFileSync(path)).digest('hex'));
    }
  }
  return hashes;
}

function assertIndependentHistory(project, slug) {
  const timelinePath = join(project, 'timeline.json');
  const initial = getTimelineFileHistory(timelinePath);
  assert.equal(initial.undoDepth, 0);
  assert.equal(initial.redoDepth, 0);
  assert.equal(initial.canUndo, false);
  assert.equal(initial.canRedo, false);
  editTimelineFile(timelinePath, {
    type: 'set-marker',
    marker: { id: 'instance-edit', timeSeconds: 1, label: 'Instance edit' },
  });
  assert.equal(getTimelineFileHistory(timelinePath).undoDepth, 1);
  undoTimelineFile(timelinePath);
  assert.equal(getTimelineFileHistory(timelinePath).undoDepth, 0);
  assert.equal(getTimelineFileHistory(timelinePath).redoDepth, 1);
  redoTimelineFile(timelinePath);
  assert.equal(getTimelineFileHistory(timelinePath).undoDepth, 1);
  assert.ok(JSON.parse(readFileSync(timelinePath, 'utf8')).markers.some(({ id }) => id === 'instance-edit'));
  undoTimelineFile(timelinePath);
  assert.equal(JSON.parse(readFileSync(timelinePath, 'utf8')).project.id, slug);
  assert.equal(getTimelineFileHistory(timelinePath).undoDepth, 0);
}

test('template instances omit generated history state and start independent after persistent source edits', () => {
  const root = mkdtempSync(join(tmpdir(), 'aivee-template-history-'));
  try {
    const source = makeProject(root);
    const timelinePath = join(source, 'timeline.json');
    editTimelineFile(timelinePath, {
      type: 'set-marker',
      marker: { id: 'source-edit', timeSeconds: 2, label: 'Source edit' },
    });
    const nestedSection = join(source, 'sections', 'section-one');
    const nestedTimeline = join(nestedSection, 'timeline.json');
    mkdirSync(nestedSection, { recursive: true });
    writeFileSync(join(nestedSection, '.timeline.json.history.json'), '{"session":"nested"}\n');
    writeFileSync(join(nestedSection, '.timeline.json.history.lock'), '{"pid":1}\n');
    writeFileSync(nestedTimeline, readFileSync(timelinePath));
    writeFileSync(join(source, '.timeline.json.history.lock'), '{"pid":1}\n');
    const sourceHashes = hashTree(source);
    const template = join(root, 'history-template');
    exportProjectTemplate(source, template, { slots: [{ id: 'headline', type: 'text', clipId: 'title-card' }] });
    const manifest = JSON.parse(readFileSync(join(template, 'template.json'), 'utf8'));
    assert.equal(
      manifest.files.some(({ path }) => path.endsWith('.timeline.json.history.json')),
      false,
    );
    assert.equal(
      manifest.files.some(({ path }) => path.endsWith('.timeline.json.history.lock')),
      false,
    );
    assert.deepEqual(hashTree(source), sourceHashes);
    const projectsDirectory = join(root, 'instances');
    const first = instantiateProjectTemplate(template, 'first-instance', { headline: 'First' }, { projectsDirectory });
    const second = instantiateProjectTemplate(
      template,
      'second-instance',
      { headline: 'Second' },
      { projectsDirectory },
    );
    assertIndependentHistory(first, 'first-instance');
    assertIndependentHistory(second, 'second-instance');
    assert.deepEqual(hashTree(source), sourceHashes);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('legacy template manifests are fully checked before session sidecars are omitted', () => {
  const root = mkdtempSync(join(tmpdir(), 'aivee-template-legacy-history-'));
  try {
    const source = makeProject(root);
    editTimelineFile(join(source, 'timeline.json'), {
      type: 'set-marker',
      marker: { id: 'source-edit', timeSeconds: 2, label: 'Source edit' },
    });
    const template = join(root, 'legacy-template');
    exportProjectTemplate(source, template);
    const project = join(template, 'project');
    const historyPath = join(project, '.timeline.json.history.json');
    const lockPath = join(project, '.timeline.json.history.lock');
    cpSync(join(source, '.timeline.json.history.json'), historyPath);
    writeFileSync(lockPath, '{"pid":1}\n');
    const manifestPath = join(template, 'template.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    const hash = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
    manifest.files.push(
      { path: '.timeline.json.history.json', sha256: hash(historyPath) },
      { path: '.timeline.json.history.lock', sha256: hash(lockPath) },
    );
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    writeFileSync(historyPath, '{"tampered":true}\n');
    assert.throws(
      () => instantiateProjectTemplate(template, 'legacy-bad', {}, { projectsDirectory: join(root, 'instances') }),
      /integrity check failed/,
    );
    cpSync(join(source, '.timeline.json.history.json'), historyPath);
    const instance = instantiateProjectTemplate(
      template,
      'legacy-good',
      {},
      { projectsDirectory: join(root, 'instances') },
    );
    assert.equal(existsSync(join(instance, '.timeline.json.history.json')), false);
    assert.equal(existsSync(join(instance, '.timeline.json.history.lock')), false);
    assertIndependentHistory(instance, 'legacy-good');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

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
    timeline.tracks[0].clips.push({
      ...timeline.tracks[0].clips[0],
      id: 'unbound-logo-shot',
      timelineStart: 1,
    });
    writeFileSync(timelinePath, `${JSON.stringify(timeline, null, 2)}\n`);
    const template = join(root, 'media-template');
    exportProjectTemplate(source, template, {
      slots: [{ id: 'brand-mark', type: 'image', assetId: 'logo', clipIds: ['logo-shot'] }],
    });
    assert.throws(
      () => instantiateProjectTemplate(template, 'missing-mark', {}, { root }),
      /must be a media file path/,
    );
    const instance = instantiateProjectTemplate(
      template,
      'with-new-mark',
      { 'brand-mark': replacementImage },
      { projectsDirectory: join(root, 'instances') },
    );
    const result = JSON.parse(readFileSync(join(instance, 'timeline.json'), 'utf8'));
    assert.equal(result.tracks[0].clips[0].assetId, 'template-brand-mark');
    assert.equal(result.tracks[0].clips[1].assetId, 'logo');
    assert.equal(result.assets.find(({ id }) => id === 'template-brand-mark').type, 'image');
    assert.equal(result.assets.find(({ id }) => id === 'logo').sha256, asset.sha256);
    assert.notEqual(result.assets.find(({ id }) => id === 'template-brand-mark').sha256, asset.sha256);
    const rebound = join(root, 'rebound-template');
    exportProjectTemplate(instance, rebound, {
      slots: [
        {
          id: 'brand-mark',
          type: 'image',
          assetId: 'template-brand-mark',
          clipIds: ['logo-shot'],
          defaultAssetId: 'logo',
        },
      ],
    });
    const bundled = instantiateProjectTemplate(rebound, 'bundled-default', {}, { root });
    assert.equal(readTimeline(bundled).tracks[0].clips[0].assetId, 'logo');
    const replaced = instantiateProjectTemplate(
      rebound,
      'bundled-override',
      { 'brand-mark': replacementImage },
      { root },
    );
    assert.equal(readTimeline(replaced).tracks[0].clips[0].assetId, 'template-brand-mark-2');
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
    assert.deepEqual(
      listProjectAssets(instance).assets.map(({ id }) => id),
      timeline.assets.map(({ id }) => id),
    );
    assert.equal(verifyProjectAssets(instance).length, 2);
    assert.ok(verifyProjectAssets(instance).every(({ status }) => status === 'ok'));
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

test('composition retains shared music, section mix rules and gain through CLI and project round trips', {
  timeout: 30_000,
}, async (t) => {
  if (spawnSync('ffmpeg', ['-version']).error?.code === 'ENOENT') return t.skip('FFmpeg is not installed.');
  const root = mkdtempSync(join(tmpdir(), 'aivee-composed-mix-'));
  try {
    const { manifestPath, source, joinTime, atFrame, durationSeconds } = makeComposedMixFixture(root);
    const sourceHashes = hashTree(source);
    const output = join(root, 'composed');
    const cliOutput = join(root, 'cli-composed');
    assert.equal(composeProjectTemplates(manifestPath, output).durationFrames, 240);
    execFileSync(process.execPath, [cliPath, 'template', 'compose', manifestPath, cliOutput]);
    assert.deepEqual(hashTree(output), hashTree(cliOutput));
    const outputHashes = hashTree(output);
    const timeline = readTimeline(join(output, 'project'));
    const bgmId = 'shared-s1-first-track-bgm';
    const firstSpeechId = 's1-first-track-speech';
    const secondSpeechId = 's2-second-track-speech';
    const secondRoomId = 's2-second-track-room';
    const tracks = new Map(timeline.tracks.map((track) => [track.id, track]));
    assert.equal(timeline.project.fps, '30000/1001');
    assert.equal(timeline.project.durationSeconds, durationSeconds);
    assert.equal(tracks.get(bgmId).clips[0].durationSeconds, durationSeconds);
    assert.deepEqual(tracks.get(bgmId).volumeKeyframes, [
      { time: 0, volume: 0.8 },
      { time: 2, volume: 1 },
    ]);
    assert.equal(tracks.has('s2-second-track-bgm'), false);
    assert.equal(tracks.get(firstSpeechId).clips[0].timelineStart, atFrame(30));
    assert.equal(tracks.get(secondSpeechId).clips[0].timelineStart, atFrame(150));
    assert.deepEqual(tracks.get(secondSpeechId).clips[0].volumeKeyframes, [
      { time: 0, volume: 0.8 },
      { time: 0.2, volume: 1 },
    ]);
    const keys = tracks.get(secondRoomId).volumeKeyframes;
    assert.deepEqual(
      keys.map(({ time }) => time),
      [0, joinTime, joinTime + 2],
    );
    assert.deepEqual(
      [joinTime, joinTime + 1, joinTime + 2].map((time) => sampleAudioVolumeKeyframes(keys, time)),
      [0.5, 0.75, 1],
    );
    const edges = (rules) => rules.map(({ sourceTrackId, targetTrackId }) => [sourceTrackId, targetTrackId]);
    assert.deepEqual(edges(timeline.audioMix.ducking), [
      [firstSpeechId, 's1-first-track-room'],
      [secondSpeechId, secondRoomId],
    ]);
    assert.deepEqual(edges(timeline.audioMix.sidechain), [
      [firstSpeechId, bgmId],
      [secondSpeechId, bgmId],
    ]);
    assert.deepEqual(timeline.audioMastering, { integratedLoudnessLUFS: -18, truePeakDBTP: -1.5, loudnessRangeLU: 11 });

    const projectsDirectory = join(root, 'instances');
    const instance = instantiateProjectTemplate(output, 'mixed', {}, { projectsDirectory });
    const archive = join(root, 'mixed.aivee');
    await saveProjectPackage(instance, archive);
    const { projectPath: reopened } = await openProjectPackage(archive, 'reopened', { projectsDirectory });
    const reexport = join(root, 'reexport');
    exportProjectTemplate(reopened, reexport);
    const finalInstance = instantiateProjectTemplate(reexport, 'mixed-again', {}, { projectsDirectory });
    for (const [project, id] of [
      [instance, 'mixed'],
      [reopened, 'mixed'],
      [finalInstance, 'mixed-again'],
    ]) {
      assert.deepEqual(readTimeline(project), { ...timeline, project: { ...timeline.project, id } });
    }
    assert.deepEqual(hashTree(output), outputHashes);
    assert.deepEqual(hashTree(source), sourceHashes);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('composition validates shared mix routing and mastering before publishing', {
  timeout: 30_000,
}, (t) => {
  if (spawnSync('ffmpeg', ['-version']).error?.code === 'ENOENT') return t.skip('FFmpeg is not installed.');
  const root = mkdtempSync(join(tmpdir(), 'aivee-compose-mix-conflicts-'));
  try {
    const { manifestPath, manifest, first, second, exportSection } = makeComposedMixFixture(root);
    const writeManifest = (value) => writeFileSync(manifestPath, JSON.stringify(value));
    const rejected = join(root, 'rejected');
    const single = (section, template) => ({ ...section, template });
    const useSections = (firstTemplate, secondTemplate, extra = {}) => ({
      ...manifest,
      sections: [single(manifest.sections[0], firstTemplate), single(manifest.sections[1], secondTemplate)],
      ...extra,
    });
    const reject = (value, message) => {
      writeManifest(value);
      assert.throws(() => composeProjectTemplates(manifestPath, rejected), message);
      assert.ok(!readdirSync(root).some((path) => path.startsWith('rejected')));
    };
    exportSection({ ...second, audioMastering: { integratedLoudnessLUFS: -16 } }, 'different');
    exportSection({ ...second, audioMastering: undefined }, 'unset');
    exportSection({ ...first, audioMastering: undefined }, 'first-unset');
    reject(useSections('first-template', 'different'), /Sections first and second have incompatible audioMastering/);
    reject(
      useSections('first-template', 'unset'),
      /Section first sets audioMastering but section second leaves it unset/,
    );
    writeManifest(useSections('first-unset', 'unset'));
    const unmastered = join(root, 'unmastered');
    composeProjectTemplates(manifestPath, unmastered);
    assert.equal(readTimeline(join(unmastered, 'project')).audioMastering, undefined);

    reject(
      {
        ...manifest,
        sections: [manifest.sections[0], { ...manifest.sections[1], startFrame: 0 }],
      },
      /Sections first and second have overlapping audio sources routed to shared track bgm/,
    );
    const invalidCli = spawnSync(process.execPath, [cliPath, 'template', 'compose', manifestPath, rejected], {
      encoding: 'utf8',
    });
    assert.notEqual(invalidCli.status, 0);
    assert.match(invalidCli.stderr, /overlapping audio sources/);
    assert.ok(!readdirSync(root).some((path) => path.startsWith('rejected')));

    const sharedTracks = [
      { ...manifest.sharedTracks[0], sectionId: 'second' },
      { sectionId: 'second', trackId: 'speech' },
    ];
    const sharedRule = (timeline) => ({
      ...timeline,
      audioMix: {
        ducking: [{ sourceTrackId: 'speech', targetTrackId: 'bgm', attenuation: 0.5 }],
        sidechain: timeline.audioMix.sidechain,
      },
    });
    const firstShared = sharedRule(first);
    const secondShared = sharedRule(second);
    firstShared.audioMastering = {
      ...first.audioMastering,
      equalizer: [{ frequencyHz: 120, gainDB: 2 }],
    };
    secondShared.audioMastering = {
      ...second.audioMastering,
      equalizer: [{ gainDB: 2, q: 1, frequencyHz: 120 }],
    };
    secondShared.audioMix.ducking[0].releaseSeconds = 0;
    secondShared.audioMix.sidechain = [{ ...secondShared.audioMix.sidechain[0], attackSeconds: 0.01 }];
    exportSection(firstShared, 'first-shared');
    exportSection(secondShared, 'second-shared');
    writeManifest(useSections('first-shared', 'second-shared', { sharedTracks }));
    const sharedOutput = join(root, 'shared-rules');
    composeProjectTemplates(manifestPath, sharedOutput);
    const shared = readTimeline(join(sharedOutput, 'project'));
    const mix = shared.audioMix;
    assert.equal(mix.ducking.length, 1);
    assert.equal(mix.sidechain.length, 1);
    for (const rule of [...mix.ducking, ...mix.sidechain]) {
      assert.equal(rule.sourceTrackId, 'shared-s2-second-track-speech');
      assert.equal(rule.targetTrackId, 'shared-s2-second-track-bgm');
    }
    const bed = shared.tracks.find(({ id }) => id === 'shared-s2-second-track-bgm');
    assert.deepEqual(bed.volumeKeyframes, second.tracks[1].volumeKeyframes);
    assert.equal(bed.clips[0].timelineStart, 0);
    assert.deepEqual(shared.audioMastering, secondShared.audioMastering);
    exportSection({ ...firstShared, audioMix: undefined }, 'no-owner-rule');
    reject(
      useSections('no-owner-rule', 'second-shared', {
        sharedTracks: [manifest.sharedTracks[0], { sectionId: 'first', trackId: 'speech' }],
      }),
      /Section second has ambiguous shared ducking routing.*speech -> bgm/,
    );
    secondShared.audioMix.sidechain[0].ratio = 2;
    exportSection(secondShared, 'conflicting-rule');
    reject(
      useSections('first-shared', 'conflicting-rule', { sharedTracks }),
      /first and second.*conflicting shared sidechain.*speech -> bgm/,
    );

    const incompatible = structuredClone(first);
    incompatible.audioMix = undefined;
    incompatible.tracks[1] = { id: 'bgm', kind: 'overlay', order: 1, clips: [] };
    exportSection(incompatible, 'incompatible-track');
    reject(
      useSections('incompatible-track', 'second-template', {
        sharedTracks: [{ sectionId: 'first', trackId: 'bgm' }],
      }),
      /Section second has ambiguous sidechain routing.*speech -> bgm/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('composition packages resolved media, validates bindings and isolates section overrides after relocation', {
  timeout: 30_000,
}, (t) => {
  if (spawnSync('ffmpeg', ['-version']).error?.code === 'ENOENT') return t.skip('FFmpeg is not installed.');
  const root = mkdtempSync(join(tmpdir(), 'aivee-template-bindings-'));
  try {
    const { sourceDirectory, head, manifestPath, manifest, cleanDirectory, inputs } = makeCompositionFixture(root);
    const sourceHashes = hashTree(sourceDirectory);
    const composed = join(root, 'composed');
    assert.equal(composeProjectTemplates(manifestPath, composed).durationFrames, 192);
    const cliComposed = join(root, 'cli-composed');
    execFileSync(process.execPath, [cliPath, 'template', 'compose', manifestPath, cliComposed]);
    assert.deepEqual(hashTree(cliComposed), hashTree(composed));
    assert.deepEqual(hashTree(sourceDirectory), sourceHashes);
    const composedHashes = hashTree(composed);
    assert.throws(() => composeProjectTemplates(manifestPath, composed), /already exists/);
    assert.deepEqual(hashTree(composed), composedHashes);
    const slots = new Map(inspectProjectTemplate(composed).slots.map((slot) => [slot.id, slot]));
    assert.equal(slots.get('s2-body-slot-headline').default, 'body');
    assert.equal(slots.get('s2-body-slot-logo').defaultAssetId, 's2-body-asset-template-logo');
    const theme = slots.get('s1-head-slot-theme');
    assert.match(theme.clipIds[0], /^shared-/);
    assert.equal(theme.defaultAssetId, 's1-head-asset-template-theme');
    assert.ok(!readFileSync(join(composed, 'template.json'), 'utf8').includes(sourceDirectory));

    const badOutput = join(root, 'bad-composed');
    const badManifestPath = join(sourceDirectory, 'bad.json');
    writeFileSync(
      badManifestPath,
      JSON.stringify({ ...manifest, sharedTracks: [{ sectionId: 'body', trackId: 'shared-theme' }] }),
    );
    assert.throws(() => composeProjectTemplates(badManifestPath, badOutput), /slot theme targets omitted clip theme/);
    assert.ok(!readdirSync(root).some((path) => path.startsWith('bad-composed')));

    const headManifest = join(head, 'template.json');
    const saved = readFileSync(headManifest);
    const badTemplate = JSON.parse(saved);
    const badSlot = badTemplate.slots.find(({ id }) => id === 'logo');
    for (const id of [inputs.head.logo, 'unknown', 'sound']) {
      badSlot.defaultAssetId = id;
      writeFileSync(headManifest, JSON.stringify(badTemplate));
      assert.throws(() => validateProjectTemplate(head), /defaultAssetId must reference a bundled image asset/);
    }
    delete badSlot.defaultAssetId;
    const headTimelinePath = join(head, 'project', 'timeline.json');
    const savedTimeline = readFileSync(headTimelinePath);
    const ambiguous = readTimeline(join(head, 'project'));
    ambiguous.tracks[0].clips[0].id = 'logo';
    const ambiguousJson = JSON.stringify(ambiguous);
    writeFileSync(headTimelinePath, ambiguousJson);
    badTemplate.files.find(({ path }) => path === 'timeline.json').sha256 = createHash('sha256')
      .update(ambiguousJson)
      .digest('hex');
    writeFileSync(headManifest, JSON.stringify(badTemplate));
    assert.throws(
      () => composeProjectTemplates(manifestPath, badOutput),
      /target must identify exactly one clip: logo/,
    );
    assert.ok(!readdirSync(root).some((path) => path.startsWith('bad-composed')));
    writeFileSync(headTimelinePath, savedTimeline);
    writeFileSync(headManifest, saved);
    rmSync(badManifestPath);
    assert.deepEqual(hashTree(sourceDirectory), sourceHashes);

    const moved = join(cleanDirectory, 'template');
    renameSync(composed, moved);
    rmSync(sourceDirectory, { recursive: true });
    assert.equal(validateProjectTemplate(moved).valid, true);
    const projectsDirectory = join(cleanDirectory, 'instances');
    const instance = instantiateProjectTemplate(moved, 'defaults', {}, { projectsDirectory });
    const timeline = readTimeline(instance);
    const catalog = listProjectAssets(instance).assets;
    assert.deepEqual(
      catalog.map(({ id, path }) => ({ id, path })),
      timeline.assets.map(({ id, path }) => ({ id, path })),
    );
    const integrity = verifyProjectAssets(instance);
    assert.equal(integrity.length, catalog.length + 2);
    for (const { path, status, expectedSha256, actualSha256 } of integrity) {
      assert.equal(status, 'ok', path);
      assert.equal(actualSha256, expectedSha256);
    }
    const proxies = resolveAssetProxies(instance, timeline);
    assert.deepEqual([...proxies.keys()], ['s1-head-asset-background', 's2-body-asset-background']);
    assert.match(proxies.get('s2-body-asset-background').path, /^sections\/body\/assets\/proxies\//);
    assert.equal(
      timeline.tracks.flatMap(({ clips }) => clips).find(({ id }) => id === theme.clipIds[0]).assetId,
      theme.defaultAssetId,
    );

    const override = {
      's2-body-slot-headline': 'Changed',
      's2-body-slot-logo': inputs.override.logo,
      's2-body-slot-sound': inputs.override.sound,
    };
    const hashes = hashTree(instance);
    const changed = instantiateProjectTemplate(moved, 'override', override, { projectsDirectory });
    const inputsPath = join(cleanDirectory, 'override.json');
    writeFileSync(inputsPath, JSON.stringify(override));
    const cli = JSON.parse(
      execFileSync(process.execPath, [
        cliPath,
        'template',
        'instantiate',
        moved,
        'override',
        inputsPath,
        join(cleanDirectory, 'cli-instances'),
      ]),
    );
    assert.deepEqual(hashTree(cli.project), hashTree(changed));
    const changedTimeline = readTimeline(changed);
    const headTracks = ({ tracks }) => tracks.filter(({ id }) => id.includes('s1-head-'));
    assert.deepEqual(headTracks(changedTimeline), headTracks(timeline));
    const findClip = ({ tracks }, id) => tracks.flatMap(({ clips }) => clips).find((clip) => clip.id === id);
    assert.equal(findClip(timeline, 's1-head-clip-headline').text, 'head');
    assert.equal(findClip(timeline, 's2-body-clip-headline').text, 'body');
    assert.equal(findClip(changedTimeline, 's2-body-clip-headline').text, 'Changed');
    for (const [slot, path] of [
      ['logo', inputs.override.logo],
      ['sound', inputs.override.sound],
    ]) {
      const id = findClip(changedTimeline, `s2-body-clip-${slot}`).assetId;
      assert.equal(id, `template-s2-body-slot-${slot}`);
      assert.equal(
        listProjectAssets(changed).assets.find((asset) => asset.id === id).sha256,
        createHash('sha256').update(readFileSync(path)).digest('hex'),
      );
    }
    assert.throws(
      () =>
        instantiateProjectTemplate(
          moved,
          'bad-type',
          { 's2-body-slot-logo': inputs.override.sound },
          { projectsDirectory },
        ),
      /must be a file of type image/,
    );
    assert.ok(!readdirSync(projectsDirectory).some((path) => path.includes('bad-type')));
    assert.deepEqual(hashTree(instance), hashes);
    assert.deepEqual(hashTree(moved), composedHashes);
    const nestedManifest = join(cleanDirectory, 'nested.json');
    const nested = join(cleanDirectory, 'nested');
    writeFileSync(
      nestedManifest,
      JSON.stringify({ schemaVersion: 1, sections: [{ id: 'nested', template: 'template' }] }),
    );
    composeProjectTemplates(nestedManifest, nested);
    const nestedInstance = instantiateProjectTemplate(nested, 'nested', {}, { projectsDirectory });
    const nestedTimeline = readTimeline(nestedInstance);
    assert.equal(
      nestedTimeline.tracks.flatMap(({ clips }) => clips).find(({ text }) => text === 'body').timelineStart,
      4,
    );
    assert.ok(verifyProjectAssets(nestedInstance).every(({ status }) => status === 'ok'));
    assert.equal(resolveAssetProxies(nestedInstance, nestedTimeline).size, 2);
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
      code: 'COMPOSITION_SOURCE_ESCAPE',
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
