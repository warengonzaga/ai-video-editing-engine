import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import yazl from 'yazl';
import {
  createVideoProject,
  editTimelineFile,
  getTimelineFileHistory,
  openProjectPackage,
  registerMediaAsset,
  renderTimelineAsync,
  saveProjectPackage,
  verifyProjectAssets,
} from '../src/index.mjs';

import { fixtureGlb } from './fixtures/model-glb.mjs';

const root = mkdtempSync(join(tmpdir(), 'aivee-package-'));

function writeZip(path, items) {
  return new Promise((resolve, reject) => {
    const zip = new yazl.ZipFile();
    for (const [name, data, options] of items)
      zip.addBuffer(Buffer.from(data), name === 'manifest.json' ? name : `project/${name}`, {
        mode: 0o100644,
        ...options,
      });
    zip.end();
    zip.outputStream.pipe(createWriteStream(path).on('finish', resolve).on('error', reject));
  });
}

function runCli(args) {
  return spawnSync(process.execPath, ['src/cli.mjs', ...args], {
    cwd: new URL('..', import.meta.url),
    encoding: 'utf8',
  });
}

test('saves and opens a generic project with studio data, then continues editing through CLI', async () => {
  const projects = join(root, 'projects');
  const project = createVideoProject(root, 'original', { width: 320, height: 180, fps: 24, durationSeconds: 3 });
  const sourceImage = join(root, 'studio-source.png');
  const image = spawnSync(
    'ffmpeg',
    [
      '-nostdin',
      '-hide_banner',
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=red:s=16x16:d=1',
      '-frames:v',
      '1',
      sourceImage,
    ],
    { encoding: 'utf8' },
  );
  assert.equal(image.status, 0, image.stderr);
  registerMediaAsset(project, sourceImage, { id: 'studio-poster' });
  mkdirSync(join(project, 'studio-data', 'explainer-studio'), { recursive: true });
  mkdirSync(join(project, 'captions'), { recursive: true });
  writeFileSync(
    join(project, 'studio-data', 'explainer-studio', 'opaque.json'),
    '{"owner":"studio","custom":{"version":9}}\n',
  );
  chmodSync(join(project, 'studio-data', 'explainer-studio', 'opaque.json'), 0o750);
  writeFileSync(join(project, 'captions', 'captions.json'), '{"captions":[{"text":"hello"}]}\n');
  writeFileSync(join(project, 'renders', 'ignored.mp4'), 'render output');
  const timelinePath = join(project, 'timeline.json');
  editTimelineFile(timelinePath, {
    type: 'add-track',
    track: { id: 'music-bed', kind: 'audio', order: 3, clips: [] },
  });
  const archive = join(root, 'original.aivee');
  const originalBefore = readFileSync(join(project, 'timeline.json'));
  const saved = await saveProjectPackage(project, archive);
  assert.equal(saved.fileCount >= 6, true);
  const opened = await openProjectPackage(archive, 'reopened', { projectsDirectory: projects });
  assert.equal(readFileSync(join(opened.projectPath, 'timeline.json'), 'utf8'), originalBefore.toString());
  assert.equal(
    readFileSync(join(opened.projectPath, 'studio-data', 'explainer-studio', 'opaque.json'), 'utf8'),
    '{"owner":"studio","custom":{"version":9}}\n',
  );
  if (process.platform !== 'win32')
    assert.equal(
      statSync(join(opened.projectPath, 'studio-data', 'explainer-studio', 'opaque.json')).mode & 0o777,
      0o750,
    );
  assert.deepEqual(
    verifyProjectAssets(opened.projectPath).map(({ id, status }) => ({ id, status })),
    [{ id: 'studio-poster', status: 'ok' }],
  );
  assert.equal(getTimelineFileHistory(join(opened.projectPath, 'timeline.json')).undoDepth, 1);
  assert.equal(existsSync(join(opened.projectPath, 'renders', 'ignored.mp4')), false);
  assert.equal(existsSync(join(opened.projectPath, '.timeline.json.history.json')), true);
  editTimelineFile(join(opened.projectPath, 'timeline.json'), {
    type: 'add-track',
    track: { id: 'reopened-mix', kind: 'audio', order: 4, clips: [] },
  });
  assert.equal(
    JSON.parse(readFileSync(join(opened.projectPath, 'timeline.json'))).tracks.some(
      (track) => track.id === 'reopened-mix',
    ),
    true,
  );
  const operation = join(root, 'operation.json');
  writeFileSync(
    operation,
    JSON.stringify({ type: 'add-track', track: { id: 'voiceover', kind: 'audio', order: 5, clips: [] } }),
  );
  const outputTimeline = join(opened.projectPath, 'timeline-edited.json');
  const edit = runCli(['timeline', 'edit', join(opened.projectPath, 'timeline.json'), operation, outputTimeline]);
  assert.equal(edit.status, 0, edit.stderr);
  assert.equal(
    JSON.parse(readFileSync(outputTimeline)).tracks.some((track) => track.id === 'voiceover'),
    true,
  );
  assert.equal(readFileSync(join(project, 'timeline.json')).toString(), originalBefore.toString());
});

test('rejects unsafe, duplicate, colliding, incompatible, corrupt, and mismatched archives without partial projects', async () => {
  const projects = join(root, 'rejected');
  const validFiles = [
    ['meta.json', '{"schemaVersion":1,"id":"x"}'],
    [
      'timeline.json',
      JSON.stringify({
        project: { id: 'x', width: 320, height: 180, fps: 30, durationSeconds: 1 },
        tracks: [],
        assets: [],
      }),
    ],
  ];
  const make = async (name, files = validFiles, version = 1, badHash = false) => {
    const records = files.map(([path, data], index) => ({
      path,
      size: Buffer.byteLength(data),
      mode: 0o644,
      sha256: badHash && index === files.length - 1 ? '0'.repeat(64) : createHash('sha256').update(data).digest('hex'),
    }));
    const manifest = JSON.stringify({ format: 'aivee-project', formatVersion: version, files: records });
    const path = join(root, name);
    await writeZip(path, [['manifest.json', manifest], ...files]);
    return path;
  };
  const makeUnsafePath = async (archiveName, unsafeName) => {
    const archive = await make(archiveName, [...validFiles, ['evilx', 'bad']]);
    const bytes = readFileSync(archive);
    const safeName = Buffer.from('evilx');
    const encodedUnsafe = Buffer.from(unsafeName);
    for (
      let offset = bytes.indexOf(safeName);
      offset !== -1;
      offset = bytes.indexOf(safeName, offset + safeName.length)
    )
      encodedUnsafe.copy(bytes, offset);
    writeFileSync(archive, bytes);
    return archive;
  };
  for (const [name, files, version] of [
    ['traversal.aivee', '../xx'],
    ['absolute.aivee', '/evil'],
    ['backslash.aivee', '..\\xx'],
    ['duplicate.aivee', [...validFiles, ['meta.json', '{}']]],
    ['collision.aivee', [...validFiles, ['META.JSON', '{}']]],
    ['prefix-collision.aivee', [...validFiles, ['source', 'file'], ['source/data.json', '{}']]],
    ['unsupported.aivee', validFiles, 99],
    [
      'invalid-timeline.aivee',
      [
        ['meta.json', '{}'],
        ['timeline.json', '{}'],
      ],
    ],
  ]) {
    const archive = typeof files === 'string' ? await makeUnsafePath(name, files) : await make(name, files, version);
    await assert.rejects(openProjectPackage(archive, name.replace('.aivee', ''), { projectsDirectory: projects }));
    assert.equal(existsSync(join(projects, name.replace('.aivee', ''))), false);
  }
  const symlinkFiles = [...validFiles, ['unsafe-link', 'target']];
  const symlink = join(root, 'symlink.aivee');
  const symlinkRecords = symlinkFiles.map(([path, data]) => ({
    path,
    size: Buffer.byteLength(data),
    mode: 0o644,
    sha256: createHash('sha256').update(data).digest('hex'),
  }));
  const symlinkZip = new yazl.ZipFile();
  symlinkZip.addBuffer(
    Buffer.from(JSON.stringify({ format: 'aivee-project', formatVersion: 1, files: symlinkRecords })),
    'manifest.json',
  );
  symlinkZip.addBuffer(Buffer.from(symlinkFiles[0][1]), `project/${symlinkFiles[0][0]}`);
  symlinkZip.addBuffer(Buffer.from(symlinkFiles[1][1]), `project/${symlinkFiles[1][0]}`);
  symlinkZip.addBuffer(Buffer.from(symlinkFiles[2][1]), `project/${symlinkFiles[2][0]}`, { mode: 0o120777 });
  symlinkZip.end();
  await new Promise((resolve, reject) =>
    symlinkZip.outputStream.pipe(createWriteStream(symlink).on('finish', resolve).on('error', reject)),
  );
  await assert.rejects(openProjectPackage(symlink, 'symlink', { projectsDirectory: projects }), /symbolic link/);
  const mismatch = await make('mismatch.aivee', [...validFiles, ['studio-data/data.json', '{"safe":true}']], 1, true);
  await assert.rejects(openProjectPackage(mismatch, 'mismatch', { projectsDirectory: projects }), /Integrity/);
  assert.equal(existsSync(join(projects, 'mismatch')), false);
});

test('rejects existing destinations and secret files; save and open refuse collisions', async () => {
  const project = createVideoProject(root, 'secret-test');
  writeFileSync(join(project, '.env'), 'TOKEN=super-secret-value\n');
  const archive = join(root, 'secret.aivee');
  await assert.rejects(saveProjectPackage(project, archive), /credentials/);
  assert.equal(existsSync(archive), false);
  const cleanProject = createVideoProject(root, 'clean-test');
  const cleanArchive = join(root, 'clean.aivee');
  await saveProjectPackage(cleanProject, cleanArchive);
  const projects = join(root, 'collisions');
  await openProjectPackage(cleanArchive, 'copy', { projectsDirectory: projects });
  await assert.rejects(openProjectPackage(cleanArchive, 'copy', { projectsDirectory: projects }), /already exists/);
  await assert.rejects(saveProjectPackage(cleanProject, cleanArchive), /already exists/);
});

test('refuses npm authentication config and token assignments before packaging', async () => {
  const project = createVideoProject(root, 'npm-auth-config');
  const authConfig = join(project, '.npmrc');
  writeFileSync(authConfig, '//registry.npmjs.org/:_authToken=npm_SYNTHETIC_TOKEN_FOR_TEST_ONLY\n');
  const archive = join(root, 'npm-auth-config.aivee');
  await assert.rejects(saveProjectPackage(project, archive), /credentials/);
  assert.equal(existsSync(archive), false);
});

test('validates native composition sources before save and staged open without executing source', async () => {
  const projects = join(root, 'composition-projects');
  const project = createVideoProject(root, 'composition-source', { durationSeconds: 1, width: 160, height: 90 });
  const timelinePath = join(project, 'timeline.json');
  const originalTimeline = readFileSync(timelinePath);
  const timeline = JSON.parse(originalTimeline);
  timeline.tracks[2].clips.push({
    id: 'lower-third',
    composition: 'compositions/nested/lower-third.html',
    timelineStart: 0,
    durationSeconds: 1,
  });
  writeFileSync(timelinePath, `${JSON.stringify(timeline, null, 2)}\n`);
  mkdirSync(join(project, 'compositions', 'nested'), { recursive: true });
  const source =
    '<div id="lower-third" data-composition-id="lower-third" data-start="0" data-duration="1" data-width="160" data-height="90" style="position:absolute;inset:0;background:rgb(180,20,35)"></div><script>globalThis.__aiveeCompositionSideEffect = true;</script>\n';
  writeFileSync(join(project, 'compositions', 'nested', 'lower-third.html'), source);
  const archive = join(root, 'composition-source.aivee');
  const saved = await saveProjectPackage(project, archive);
  assert.ok(saved.fileCount > 0);
  assert.equal(readFileSync(timelinePath, 'utf8'), `${JSON.stringify(timeline, null, 2)}\n`);
  assert.equal(globalThis.__aiveeCompositionSideEffect, undefined);
  const movedProjects = join(root, 'composition-moved-projects');
  const opened = await openProjectPackage(archive, 'moved', { projectsDirectory: movedProjects });
  assert.equal(readFileSync(join(opened.projectPath, 'compositions/nested/lower-third.html'), 'utf8'), source);
  assert.equal(globalThis.__aiveeCompositionSideEffect, undefined);
  const rejectedProject = createVideoProject(root, 'invalid-composition', { durationSeconds: 1 });
  const rejectedTimelinePath = join(rejectedProject, 'timeline.json');
  const before = readFileSync(rejectedTimelinePath);
  const baseTimeline = JSON.parse(before);
  const cases = [
    ['missing', 'compositions/absent.html', 'COMPOSITION_SOURCE_MISSING'],
    ['excluded', 'renders/excluded.html', 'COMPOSITION_SOURCE_NOT_INCLUDED'],
    ['directory', 'compositions/source-directory', 'COMPOSITION_SOURCE_INVALID_ENTRY'],
    ['escape', '../outside.html', 'COMPOSITION_SOURCE_ESCAPE'],
    ['invalid', 'compositions//invalid.html', 'COMPOSITION_SOURCE_INVALID_PATH'],
  ];
  mkdirSync(join(rejectedProject, 'compositions', 'source-directory'), { recursive: true });
  mkdirSync(join(rejectedProject, 'renders'), { recursive: true });
  writeFileSync(join(rejectedProject, 'renders', 'excluded.html'), '<div>ignored by package</div>');
  for (const [name, composition, code] of cases) {
    const candidate = structuredClone(baseTimeline);
    candidate.tracks[2].clips.push({ id: `bad-${name}`, composition, timelineStart: 0, durationSeconds: 1 });
    writeFileSync(rejectedTimelinePath, `${JSON.stringify(candidate, null, 2)}\n`);
    const rejectedArchive = join(root, `bad-${name}.aivee`);
    await assert.rejects(saveProjectPackage(rejectedProject, rejectedArchive), (error) => {
      assert.equal(error.code, code);
      assert.match(error.message, /track .* clip/);
      return true;
    });
    assert.equal(existsSync(rejectedArchive), false);
    assert.equal(existsSync(join(projects, `bad-${name}`)), false);
    if (name === 'missing') {
      const cliArchive = join(root, 'bad-cli-composition.aivee');
      const cliResult = runCli(['project', 'save', rejectedProject, cliArchive]);
      assert.notEqual(cliResult.status, 0);
      assert.match(cliResult.stderr, /COMPOSITION_SOURCE_MISSING/);
      assert.equal(existsSync(cliArchive), false);
    }
  }
  const symlinkSource = join(rejectedProject, 'compositions', 'linked.html');
  try {
    symlinkSync(join(project, 'compositions', 'nested', 'lower-third.html'), symlinkSource);
    const candidate = structuredClone(baseTimeline);
    candidate.tracks[2].clips.push({
      id: 'bad-symlink',
      composition: 'compositions/linked.html',
      timelineStart: 0,
      durationSeconds: 1,
    });
    writeFileSync(rejectedTimelinePath, `${JSON.stringify(candidate, null, 2)}\n`);
    await assert.rejects(saveProjectPackage(rejectedProject, join(root, 'bad-symlink.aivee')), (error) => {
      assert.equal(error.code, 'COMPOSITION_SOURCE_SYMLINK');
      assert.equal(error.path, 'compositions/linked.html');
      assert.equal(error.trackId, 'overlay-main');
      assert.equal(error.clipId, 'bad-symlink');
      return true;
    });
  } finally {
    writeFileSync(rejectedTimelinePath, before);
  }
  assert.equal(readFileSync(rejectedTimelinePath).toString(), before.toString());
});

test('trusted native composition renders matching frames after package move and open', {
  timeout: 30_000,
}, async (context) => {
  const browser = [
    process.env.HYPERFRAMES_BROWSER_PATH,
    process.env.CHROME_PATH,
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].find((candidate) => candidate && existsSync(candidate));
  if (!browser) return context.skip('A local Chromium browser is not installed.');
  const previousBrowser = process.env.HYPERFRAMES_BROWSER_PATH;
  const previousCache = process.env.HYPERFRAMES_CACHE_DIR;
  process.env.HYPERFRAMES_BROWSER_PATH = browser;
  process.env.HYPERFRAMES_CACHE_DIR = join(root, '.hyperframes-cache');
  try {
    const project = createVideoProject(root, 'composition-render-source', {
      durationSeconds: 1,
      width: 160,
      height: 90,
    });
    const timelinePath = join(project, 'timeline.json');
    const timeline = JSON.parse(readFileSync(timelinePath, 'utf8'));
    timeline.tracks[2].clips.push({
      id: 'portable-lower-third',
      composition: 'compositions/lower-third.html',
      timelineStart: 0,
      durationSeconds: 1,
    });
    writeFileSync(timelinePath, `${JSON.stringify(timeline, null, 2)}\n`);
    mkdirSync(join(project, 'compositions'), { recursive: true });
    writeFileSync(
      join(project, 'compositions', 'lower-third.html'),
      '<div id="lower-third" data-composition-id="lower-third" data-start="0" data-duration="1" data-width="160" data-height="90" style="position:absolute;inset:0;background:rgb(180,20,35)"></div>\n',
    );
    const archive = join(root, 'composition-render.aivee');
    await saveProjectPackage(project, archive);
    const opened = await openProjectPackage(archive, 'composition-render-copy', {
      projectsDirectory: join(root, 'composition-render-projects'),
    });
    const originalRender = await renderTimelineAsync(
      project,
      timeline,
      join(project, 'renders', 'original-frames'),
      'draft',
      { format: 'png-sequence', workers: 1 },
    );
    const movedTimeline = JSON.parse(readFileSync(join(opened.projectPath, 'timeline.json'), 'utf8'));
    const movedRender = await renderTimelineAsync(
      opened.projectPath,
      movedTimeline,
      join(opened.projectPath, 'renders', 'moved-frames'),
      'draft',
      { format: 'png-sequence', workers: 1 },
    );
    const firstFrame = (directory) =>
      readdirSync(directory)
        .filter((name) => name.endsWith('.png'))
        .sort()[0];
    const originalFrame = readFileSync(join(originalRender.output, firstFrame(originalRender.output)));
    const movedFrame = readFileSync(join(movedRender.output, firstFrame(movedRender.output)));
    assert.equal(
      createHash('sha256').update(originalFrame).digest('hex'),
      createHash('sha256').update(movedFrame).digest('hex'),
    );
  } finally {
    if (previousBrowser === undefined) delete process.env.HYPERFRAMES_BROWSER_PATH;
    else process.env.HYPERFRAMES_BROWSER_PATH = previousBrowser;
    if (previousCache === undefined) delete process.env.HYPERFRAMES_CACHE_DIR;
    else process.env.HYPERFRAMES_CACHE_DIR = previousCache;
  }
});

test('staged open rejects an unresolved composition in an otherwise coherent archive', async () => {
  const archiveProject = createVideoProject(root, 'archive-composition', {
    durationSeconds: 1,
    width: 160,
    height: 90,
  });
  const timeline = JSON.parse(readFileSync(join(archiveProject, 'timeline.json'), 'utf8'));
  timeline.tracks[2].clips.push({
    id: 'missing-lower-third',
    composition: 'compositions/absent.html',
    timelineStart: 0,
    durationSeconds: 1,
  });
  const files = [
    ['meta.json', readFileSync(join(archiveProject, 'meta.json'), 'utf8')],
    ['timeline.json', `${JSON.stringify(timeline, null, 2)}\n`],
    ['compositions/available.html', '<main>present</main>\n'],
  ];
  const records = files.map(([path, data]) => ({
    path,
    size: Buffer.byteLength(data),
    mode: 0o644,
    sha256: createHash('sha256').update(data).digest('hex'),
  }));
  const manifest = JSON.stringify({ format: 'aivee-project', formatVersion: 1, files: records });
  const archive = join(root, 'coherent-missing-composition.aivee');
  await writeZip(archive, [['manifest.json', manifest], ...files]);
  const projects = join(root, 'coherent-missing-opened');
  await assert.rejects(openProjectPackage(archive, 'missing-native-source', { projectsDirectory: projects }), {
    code: 'COMPOSITION_SOURCE_MISSING',
  });
  assert.equal(existsSync(join(projects, 'missing-native-source')), false);
  assert.deepEqual((await import('node:fs')).readdirSync(projects), []);
});

test('staged open rejects an archive with a stale project GLB digest', async () => {
  const project = createVideoProject(root, 'archive-model', { durationSeconds: 1, width: 160, height: 90 });
  const modelFile = join(root, 'archive-model.glb');
  writeFileSync(modelFile, fixtureGlb());
  const model = registerMediaAsset(project, modelFile);
  const changed = fixtureGlb((gltf) => {
    gltf.meshes[0].weights = [0.5];
  });
  const files = ['meta.json', 'timeline.json', 'assets/manifest.json'].map((path) => [
    path,
    readFileSync(join(project, path)),
  ]);
  files.push([model.path, changed]);
  const archive = join(root, 'coherent-stale-model.aivee');
  const projectsDirectory = join(root, 'coherent-stale-model-opened');
  const manifest = JSON.stringify({
    format: 'aivee-project',
    formatVersion: 1,
    files: files.map(([path, data]) => ({
      path,
      size: data.length,
      mode: 0o644,
      sha256: createHash('sha256').update(data).digest('hex'),
    })),
  });
  await writeZip(archive, [['manifest.json', manifest], ...files]);
  await assert.rejects(openProjectPackage(archive, 'stale-model', { projectsDirectory }), {
    code: 'MODEL_INTEGRITY',
    assetId: model.id,
  });
  assert.equal(existsSync(join(projectsDirectory, 'stale-model')), false);
});

test('rejects missing referenced assets and exercises CLI package save and open', async () => {
  const invalidTimeline = JSON.parse(
    JSON.stringify({
      schemaVersion: 1,
      project: { id: 'missing-source', width: 320, height: 180, fps: 30, durationSeconds: 1 },
      tracks: [],
      assets: [{ id: 'source', path: 'assets/source.mp4' }],
    }),
  );
  const files = [
    ['meta.json', '{"schemaVersion":1,"id":"missing-source"}'],
    ['timeline.json', JSON.stringify(invalidTimeline)],
  ];
  const records = files.map(([path, data]) => ({
    path,
    size: Buffer.byteLength(data),
    mode: 0o644,
    sha256: createHash('sha256').update(data).digest('hex'),
  }));
  const archive = join(root, 'missing-asset.aivee');
  await writeZip(archive, [
    ['manifest.json', JSON.stringify({ format: 'aivee-project', formatVersion: 1, files: records })],
    ...files,
  ]);
  await assert.rejects(
    openProjectPackage(archive, 'missing-asset', { projectsDirectory: join(root, 'missing-projects') }),
    /missing registered timeline asset/,
  );

  const sourceProject = createVideoProject(root, 'cli-source');
  const cliArchive = join(root, 'cli-source.aivee');
  const save = runCli(['project', 'save', sourceProject, cliArchive]);
  assert.equal(save.status, 0, save.stderr);
  const openedDirectory = join(root, 'cli-opened');
  const open = runCli(['project', 'open', cliArchive, 'copy', openedDirectory]);
  assert.equal(open.status, 0, open.stderr);
  assert.equal(existsSync(join(openedDirectory, 'copy', 'timeline.json')), true);
});

test('rejects entries that exceed the extraction size bound before writing a destination', async () => {
  const files = [
    ['meta.json', '{"schemaVersion":1,"id":"large-entry"}'],
    [
      'timeline.json',
      JSON.stringify({
        schemaVersion: 1,
        project: { id: 'large-entry', width: 320, height: 180, fps: 30, durationSeconds: 1 },
        tracks: [],
        assets: [],
      }),
    ],
    ['large.bin', 'small bytes'],
  ];
  const records = files.map(([path, data]) => ({
    path,
    size: Buffer.byteLength(data),
    mode: 0o644,
    sha256: createHash('sha256').update(data).digest('hex'),
  }));
  const archive = join(root, 'oversized-entry.aivee');
  await writeZip(archive, [
    ['manifest.json', JSON.stringify({ format: 'aivee-project', formatVersion: 1, files: records })],
    ...files,
  ]);
  const bytes = readFileSync(archive);
  const entryName = Buffer.from('project/large.bin');
  const nameOffset = bytes.indexOf(entryName);
  const localOffset = nameOffset - 30;
  const centralOffset = bytes.indexOf(entryName, nameOffset + entryName.length) - 46;
  assert.equal(bytes.readUInt32LE(localOffset), 0x04034b50);
  assert.equal(bytes.readUInt32LE(centralOffset), 0x02014b50);
  bytes.writeUInt32LE(0x80000001, localOffset + 22);
  bytes.writeUInt32LE(0x80000001, centralOffset + 24);
  writeFileSync(archive, bytes);
  const projectsDirectory = join(root, 'size-bomb-target');
  await assert.rejects(openProjectPackage(archive, 'large-entry', { projectsDirectory }), /2 GiB file limit/);
  assert.equal(existsSync(join(projectsDirectory, 'large-entry')), false);
});
