import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  composeProjectTemplates,
  createVideoProject,
  exportProjectTemplate,
  inspectTimeline,
  instantiateProjectTemplate,
  openProjectPackage,
  previewTimelineEdit,
  probeMedia,
  renderTimelineAsync,
  renderTimelineRange,
  saveProjectPackage,
  setTimelineClipColorGrade,
  setTimelineColorGradePresets,
  validateTimeline,
} from '../src/index.mjs';

const cliPath = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
const cube = 'TITLE "Half red"\nLUT_3D_SIZE 2\n0 0 0\n0.5 0 0\n0 1 0\n0.5 1 0\n0 0 1\n0.5 0 1\n0 1 1\n0.5 1 1\n';
const lutPath = 'assets/half red.cube';
const lut = { path: lutPath, colorSpace: 'srgb' };
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
const writeJson = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
const cli = (...args) => spawnSync(process.execPath, [cliPath, ...args], { encoding: 'utf8', windowsHide: true });

function makeProject(context, durationSeconds = 1) {
  const root = mkdtempSync(join(tmpdir(), 'aive-color-grade-'));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const project = createVideoProject(root, 'grades', { durationSeconds, width: 64, height: 64, fps: 24 });
  const timelinePath = join(project, 'timeline.json');
  return { root, project, timelinePath, timeline: readJson(timelinePath) };
}

function addClip(timeline, assetId, clip = {}) {
  timeline.tracks[0].clips.push({
    id: 'picture',
    assetId,
    timelineStart: 0,
    sourceIn: 0,
    sourceOut: 0.5,
    durationSeconds: 0.5,
    ...clip,
  });
}

test('grades are validated, edited, inspected and carried through portable projects and composition', async (context) => {
  const { root, project, timelinePath, timeline } = makeProject(context);
  const sourceFile = join(project, 'assets', 'picture.png');
  writeFileSync(sourceFile, 'asset fixture');
  timeline.assets.push({ id: 'still', type: 'image', path: 'assets/picture.png' });
  const keys = [{ time: 0, properties: { brightness: 0.9, hueDegrees: 10 } }];
  addClip(timeline, 'still', { keyframes: keys });
  addClip(timeline, 'still', { id: 'inline', timelineStart: 0.5, colorGrade: { lut } });
  const operations = [
    { type: 'set-color-grade-presets', colorGradePresets: { look: { exposure: 0.5, lut } } },
    { type: 'set-color-grade', trackId: 'video-main', clipId: 'picture', colorGrade: 'look' },
  ];
  const preview = previewTimelineEdit(timeline, operations);
  assert.deepEqual(
    preview.changes.map(({ entity }) => entity),
    ['clip', 'colorGradePresets'],
  );
  const edits = join(root, 'edits.json');
  const editedPath = join(root, 'edited.json');
  writeJson(edits, operations);
  writeJson(timelinePath, timeline);
  const edit = cli('timeline', 'edit', timelinePath, edits, editedPath);
  assert.equal(edit.status, 0, edit.stderr);
  const edited = readJson(editedPath);
  const inspection = cli('timeline', 'inspect', editedPath);
  assert.equal(inspection.status, 0, inspection.stderr);
  assert.deepEqual(JSON.parse(inspection.stdout), inspectTimeline(edited));
  assert.equal(inspectTimeline(edited).tracks[0].clips[0].colorGrade, 'look');
  assert.deepEqual(edited.tracks[0].clips[0].keyframes, keys);
  assert.equal(
    setTimelineClipColorGrade(edited, 'video-main', 'picture', null).tracks[0].clips[0].colorGrade,
    undefined,
  );
  assert.throws(() => setTimelineColorGradePresets(edited, null), /unknown preset look/);
  for (const [grade, expected] of [
    [{ exposure: 5 }, /exposure/],
    [{ tint: NaN }, /tint/],
    [{ temperature: null }, /temperature/],
    [{ gamma: [1, 0, 1] }, /gamma/],
    [{ lift: [0, 0] }, /lift/],
    [{ gain: [0, 5, 1] }, /gain/],
    [
      {
        curves: {
          rgb: [
            [0, 0],
            [0.5, 0.4],
            [0.5, 0.5],
            [1, 1],
          ],
        },
      },
      /increase strictly/,
    ],
    [
      {
        curves: {
          red: [
            [0.1, 0],
            [1, 1],
          ],
        },
      },
      /start at input 0/,
    ],
    [{ selectiveHue: [{ centerDegrees: 20, widthDegrees: 0 }] }, /widthDegrees/],
    [{ lut: { ...lut, intensity: 1.01 } }, /intensity/],
    [{ lut: { ...lut, colorSpace: 'log' } }, /colorSpace/],
    ...['../outside.cube', '/outside.cube', 'assets\\outside.cube', 'C:outside.cube', 'assets/../outside.cube'].map(
      (path) => [{ lut: { ...lut, path } }, /safe project-relative/],
    ),
    ['constructor', /unknown preset/],
  ]) {
    assert.throws(() => setTimelineClipColorGrade(edited, 'video-main', 'picture', grade), expected);
  }
  assert.throws(() => {
    const invalid = structuredClone(edited);
    invalid.tracks[0].kind = 'overlay';
    for (const clip of invalid.tracks[0].clips) clip.text = 'Overlay';
    validateTimeline(invalid);
  }, /only on video tracks/);

  writeJson(timelinePath, edited);
  const validate = () => cli('timeline', 'validate', editedPath, project);
  assert.match(validate().stderr, /Color LUT does not exist/);
  const localLut = join(project, lutPath);
  for (const malformed of [
    'LUT_1D_SIZE 2\n0 0 0\n1 1 1\n',
    cube.replace('0.5 0 0', 'NaN 0 0'),
    cube.replace('TITLE "Half red"', 'TITLE malformed'),
    cube.replace('0.5 1 1\n', ''),
    `${cube}1 1 1\n`,
    `DOMAIN_MIN 1 1 1\n${cube}`,
    cube.replace('LUT_3D_SIZE 2', 'LUT_3D_SIZE 66'),
  ]) {
    writeFileSync(localLut, malformed);
    assert.match(validate().stderr, /Invalid color LUT/);
  }

  if (process.platform !== 'win32') {
    rmSync(localLut);
    const target = join(root, 'outside.cube');
    writeFileSync(target, cube);
    symlinkSync(target, localLut);
    assert.match(validate().stderr, /symbolic link/);
    rmSync(localLut);
  }
  writeFileSync(localLut, cube);
  const valid = validate();
  assert.equal(valid.status, 0, valid.stderr);

  const archive = join(root, 'grades.aivee');
  await saveProjectPackage(project, archive);
  const { projectPath: reopened } = await openProjectPackage(archive, 'reopened', { projectsDirectory: root });
  assert.deepEqual(readJson(join(reopened, 'timeline.json')), edited);
  assert.equal(readFileSync(join(reopened, lutPath), 'utf8'), cube);
  const template = join(root, 'template');
  exportProjectTemplate(reopened, template);
  const instance = instantiateProjectTemplate(template, 'instance', {}, { projectsDirectory: root });
  assert.deepEqual(readJson(join(instance, 'timeline.json')).colorGradePresets, edited.colorGradePresets);
  const manifest = join(root, 'compose.json');
  writeJson(manifest, {
    schemaVersion: 1,
    sections: [
      { id: 'one', template: 'template' },
      { id: 'two', template: 'template' },
    ],
  });
  const composed = join(root, 'composed-template');
  composeProjectTemplates(manifest, composed);
  const composedProject = instantiateProjectTemplate(composed, 'composed', {}, { projectsDirectory: root });
  const composedTimeline = readJson(join(composedProject, 'timeline.json'));
  for (const [index, section] of ['one', 'two'].entries()) {
    const [presetClip, inlineClip] = composedTimeline.tracks[index].clips;
    const path = `sections/${section}/${lutPath}`;
    assert.equal(presetClip.colorGrade, `s${index + 1}-${section}-grade-look`);
    assert.equal(composedTimeline.colorGradePresets[presetClip.colorGrade].lut.path, path);
    assert.equal(inlineClip.colorGrade.lut.path, path);
    assert.equal(readFileSync(join(composedProject, path), 'utf8'), cube);
  }
  rmSync(localLut);
  await assert.rejects(saveProjectPackage(project, join(root, 'missing.aivee')), /missing.*half red\.cube/);
  assert.throws(() => exportProjectTemplate(project, join(root, 'missing-template')), /missing.*half red\.cube/);
});

function ffmpeg(...args) {
  const result = spawnSync('ffmpeg', ['-hide_banner', '-v', 'error', ...args], { windowsHide: true });
  assert.equal(result.status, 0, result.stderr.toString());
  return result.stdout;
}

function pngFiles(directory) {
  return readdirSync(directory)
    .filter((name) => name.endsWith('.png'))
    .sort()
    .map((name) => join(directory, name));
}

function nearPixel(frame, x, expected, y = 32) {
  const rgb = ffmpeg('-i', frame, '-vf', `crop=1:1:${x}:${y}`, '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-');
  assert.equal(rgb.length, 3);
  assert.ok(
    expected.every((value, i) => Math.abs(value - rgb[i]) <= 3),
    `expected ${expected}, got ${[...rgb]} in ${frame}`,
  );
}

test('reference frames match grade controls, LUT domain and intensity, and range preview boundaries', {
  timeout: 120_000,
}, async (context) => {
  const browser = [
    process.env.HYPERFRAMES_BROWSER_PATH,
    process.env.CHROME_PATH,
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].find((path) => path && existsSync(path));
  if (!browser) return context.skip('A local Chromium browser is not installed.');
  const looks = [
    [undefined, [64, 64, 64]],
    [{ lut: { ...lut, intensity: 0 } }, [64, 64, 64]],
    [{ exposure: 1 }, [90, 90, 90]],
    [{ temperature: 1 }, [90, 64, 44]],
    [{ tint: 1 }, [76, 44, 76]],
    [{ lift: [0.2, 0, 0] }, [102, 64, 64]],
    [{ gamma: [1, 2, 1] }, [64, 128, 64]],
    [{ gain: [1, 1, 2] }, [64, 64, 128]],
    [
      {
        curves: {
          rgb: [
            [0, 0],
            [0.5, 0.25],
            [1, 1],
          ],
          blue: [
            [0, 0],
            [1, 0.5],
          ],
        },
      },
      [32, 32, 16],
    ],
    [{ selectiveHue: [{ centerDegrees: 350, widthDegrees: 120, hueDegrees: 144, saturation: 0.4 }] }, [64, 64, 64]],
    [{ lut: { ...lut, intensity: 0.5 } }, [48, 64, 64]],
    [{ lut: { ...lut, colorSpace: 'linear-srgb' } }, [44, 64, 64]],
    [{ lut: { ...lut, path: 'assets/domain.cube' } }, [1, 64, 64]],
    ['combined', [40, 81, 81]],
    [undefined, [64, 64, 64]],
  ];
  const fps = 24;
  const totalFrames = looks.length + 2;
  const { root, project, timelinePath, timeline } = makeProject(context, totalFrames / fps);
  const previousBrowser = process.env.HYPERFRAMES_BROWSER_PATH;
  const previousCache = process.env.HYPERFRAMES_CACHE_DIR;
  process.env.HYPERFRAMES_BROWSER_PATH = browser;
  process.env.HYPERFRAMES_CACHE_DIR = join(root, 'cache');
  context.after(() => {
    if (previousBrowser === undefined) delete process.env.HYPERFRAMES_BROWSER_PATH;
    else process.env.HYPERFRAMES_BROWSER_PATH = previousBrowser;
    if (previousCache === undefined) delete process.env.HYPERFRAMES_CACHE_DIR;
    else process.env.HYPERFRAMES_CACHE_DIR = previousCache;
  });
  const raw = Buffer.alloc(64 * 64 * 3, 64);
  for (let y = 0; y < 64; y++)
    for (let x = 0; x < 32; x++) {
      const offset = (y * 64 + x) * 3;
      raw[offset] = 192;
      raw[offset + 1] = 0;
      raw[offset + 2] = 0;
    }
  for (let y = 40; y < 64; y++) raw.fill(60, (y * 64 + 32) * 3, (y + 1) * 64 * 3);
  const still = join(project, 'assets', 'picture.png');
  ffmpeg('-i', writeRaw(root, raw), '-frames:v', '1', '-update', '1', still);
  const video = join(project, 'assets', 'video.mp4');
  ffmpeg(
    '-loop',
    '1',
    '-framerate',
    '24',
    '-i',
    still,
    '-t',
    '1',
    '-vf',
    "drawbox=color=black:t=fill:enable='lt(t,0.25)'",
    '-c:v',
    'libx264rgb',
    '-crf',
    '0',
    video,
  );
  writeFileSync(join(project, lutPath), cube);
  writeFileSync(join(project, 'assets/domain.cube'), `DOMAIN_MIN 0.25 0 0\nDOMAIN_MAX 0.75 1 1\n${cube}`);
  timeline.assets.push(
    { id: 'still', type: 'image', path: 'assets/picture.png' },
    { id: 'video', type: 'video', path: 'assets/video.mp4' },
  );
  timeline.colorGradePresets = { combined: { exposure: 1, lut } };
  let startFrame = 0;
  const referenceFrames = looks.map(([grade], index) => {
    const isVideo = index === looks.length - 2;
    const frames = isVideo ? 3 : 1;
    const durationSeconds = frames / fps;
    const sourceIn = isVideo ? 0.25 : 0;
    addClip(timeline, isVideo ? 'video' : 'still', {
      id: `shot-${index}`,
      timelineStart: startFrame / fps,
      durationSeconds,
      sourceIn,
      sourceOut: sourceIn + durationSeconds,
      ...(grade === undefined ? {} : { colorGrade: grade }),
      ...(isVideo
        ? {
            keyframes: [
              { time: 0, properties: { brightness: 0.8 } },
              { time: 2 / 24, properties: { brightness: 1 } },
            ],
          }
        : {}),
    });
    const reference = startFrame + Math.floor(frames / 2);
    startFrame += frames;
    return reference;
  });
  writeJson(timelinePath, timeline);
  const options = { format: 'png-sequence', workers: 1 };
  const full = await renderTimelineAsync(project, timeline, join(root, 'full'), 'draft', options);
  const frames = pngFiles(full.output);
  assert.equal(frames.length, totalFrames);
  for (const [index, [, expected]] of looks.entries()) nearPixel(frames[referenceFrames[index]], 48, expected);
  nearPixel(frames[referenceFrames[9]], 16, [96, 192, 96]);
  nearPixel(frames[referenceFrames[9]], 48, [60, 60, 60], 48);
  assert.deepEqual(readFileSync(frames[0]), readFileSync(frames[1]));
  const rangeFrameCount = 5;
  const rangeStart = (totalFrames - rangeFrameCount) / fps;
  const rangeDuration = rangeFrameCount / fps;
  const range = renderTimelineRange(
    project,
    timeline,
    rangeStart,
    timeline.project.durationSeconds,
    join(root, 'range'),
    'draft',
    options,
  );
  const rangeFrames = pngFiles(range.output);
  assert.equal(rangeFrames.length, rangeFrameCount);
  for (const [index, frame] of rangeFrames.entries())
    assert.deepEqual(readFileSync(frame), readFileSync(frames[frames.length - rangeFrameCount + index]));
  const withAudio = structuredClone(timeline);
  ffmpeg(
    '-f',
    'lavfi',
    '-i',
    `sine=frequency=440:sample_rate=48000:duration=${rangeDuration}`,
    join(project, 'assets', 'tone.wav'),
  );
  withAudio.assets.push({ id: 'tone', type: 'audio', path: 'assets/tone.wav' });
  withAudio.tracks[1].clips.push({
    id: 'tone',
    assetId: 'tone',
    timelineStart: rangeStart,
    sourceIn: 0,
    sourceOut: rangeDuration,
    durationSeconds: rangeDuration,
  });
  const ungraded = structuredClone(withAudio);
  delete ungraded.colorGradePresets;
  for (const clip of ungraded.tracks[0].clips) delete clip.colorGrade;
  const baseline = renderTimelineRange(
    project,
    ungraded,
    rangeStart,
    timeline.project.durationSeconds,
    join(root, 'baseline.mp4'),
    'draft',
    { workers: 1 },
  );
  const audioTimelinePath = join(root, 'audio-timeline.json');
  const audioOptions = join(root, 'options.json');
  const audioOutput = join(root, 'graded.mp4');
  writeJson(audioTimelinePath, withAudio);
  writeJson(audioOptions, { workers: 1 });
  const ranged = cli(
    'timeline',
    'render-range',
    project,
    audioTimelinePath,
    String(rangeStart),
    String(timeline.project.durationSeconds),
    audioOutput,
    'draft',
    audioOptions,
  );
  assert.equal(ranged.status, 0, ranged.stderr || ranged.stdout);
  const gradedMedia = probeMedia(audioOutput);
  const baselineMedia = probeMedia(baseline.output);
  assert.equal(gradedMedia.durationSeconds, baselineMedia.durationSeconds);
  assert.ok(gradedMedia.hasAudio);
  const pcm = (path) => ffmpeg('-i', path, '-map', '0:a:0', '-f', 's16le', '-');
  assert.deepEqual(pcm(audioOutput), pcm(baseline.output));

  assert.deepEqual(readJson(timelinePath), timeline);
  assert.deepEqual(readdirSync(join(project, 'renders')), []);
});

function writeRaw(root, rgb) {
  const path = join(root, 'picture.ppm');
  writeFileSync(path, Buffer.concat([Buffer.from('P6\n64 64\n255\n'), rgb]));
  return path;
}
