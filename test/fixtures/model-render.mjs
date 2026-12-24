import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { fixtureGlb, modelScene, modelSceneSource } from './model-glb.mjs';
import { assertTone, decodeFrames, ffmpeg } from './render-media.mjs';

const run = promisify(execFile);
const width = 320;
const height = 180;
const fps = 8;
const duration = 3;
const planePixelsPerUnit = height / (8 * Math.tan(Math.PI / 8));

export async function renderModelSmoke(root, src = new URL('../../src/', import.meta.url)) {
  const load = (file) => import(new URL(file, src));
  const engine = await load('index.mjs');
  const cli = async (...args) => {
    try {
      const { stdout } = await run(process.execPath, [fileURLToPath(new URL('cli.mjs', src)), ...args], {
        cwd: root,
        windowsHide: true,
        maxBuffer: 4 * 1024 * 1024,
      });
      return JSON.parse(stdout);
    } catch (error) {
      throw new Error(`Model smoke CLI failed: ${error.stderr ?? error.message}`, { cause: error });
    }
  };
  const project = engine.createVideoProject(root, 'animated-model', { width, height, fps, durationSeconds: duration });
  const model = join(root, 'tile.glb');
  writeFileSync(
    model,
    fixtureGlb((gltf) => gltf.scenes.push({ nodes: [0] })),
  );
  const media = join(root, 'blue.mp4');
  const audio = join(root, 'tone.wav');
  ffmpeg([
    '-f',
    'lavfi',
    '-i',
    'color=c=0x1637dc:size=320x180:rate=8:duration=3',
    '-an',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    media,
  ]);
  ffmpeg(['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=3', audio]);
  await cli('asset', 'register', project, model, 'actor-model');
  engine.registerMediaAsset(project, media, { id: 'blue' });
  engine.registerMediaAsset(project, audio, { id: 'tone' });
  const scaffold = engine.createScene3d(project, 'tile');
  writeFileSync(
    join(project, scaffold.source),
    JSON.stringify({
      ...scaffold.descriptor,
      parameters: { y: { type: 'number', default: 0, min: -1, max: 1 } },
    }),
  );
  writeFileSync(join(project, scaffold.entry), modelSceneSource);
  const { source, sourceDigest } = engine.inspectScene3d(project, 'tile');
  const timeline = engine.createProjectTimeline(project);
  for (const [track, assetId] of [
    [timeline.tracks[0], 'blue'],
    [timeline.tracks[1], 'tone'],
  ])
    track.clips.push({
      id: assetId,
      assetId,
      timelineStart: 0,
      durationSeconds: duration,
      sourceIn: 0,
      sourceOut: duration,
    });
  timeline.tracks[2].clips.push({
    id: 'upper',
    timelineStart: 0,
    durationSeconds: duration,
    scene3d: modelScene(source, 0.65),
  });
  timeline.tracks.push(
    {
      id: 'lower-scene',
      kind: 'overlay',
      order: 3,
      clips: [
        {
          id: 'lower',
          timelineStart: 0,
          durationSeconds: duration,
          scene3d: modelScene(source, -0.65, {
            startSeconds: 0.25,
            sourceOffsetSeconds: 0.125,
            rate: 1.5,
            loop: 'hold',
          }),
        },
      ],
    },
    {
      id: 'label-track',
      kind: 'overlay',
      order: 4,
      clips: [
        {
          id: 'label',
          text: 'GLB',
          timelineStart: 0,
          durationSeconds: duration,
          x: 0.4,
          y: 0.44,
          width: 0.2,
          height: 0.12,
          color: '#ffffff',
          textAlign: 'center',
          fontSize: 16,
        },
      ],
    },
  );
  const timelinePath = join(project, 'timeline.json');
  writeFileSync(
    timelinePath,
    `${JSON.stringify(timeline, null, 2)}
`,
  );
  const optionsPath = join(root, 'model-render-options.json');
  const opts = { workers: 1, trustedSceneDigests: [sourceDigest] };
  writeFileSync(optionsPath, JSON.stringify(opts));
  const render = (projectPath, output, options = optionsPath) =>
    cli('timeline', 'render', projectPath, join(projectPath, 'timeline.json'), output, 'draft', options);
  const renderRange = (projectPath, output) =>
    cli(
      'timeline',
      'render-range',
      projectPath,
      join(projectPath, 'timeline.json'),
      '0.625',
      '1.625',
      output,
      'draft',
      optionsPath,
    );
  const fullPath = join(root, 'model-full.mp4');
  const rangePath = join(root, 'model-range.mp4');
  const relocatedPath = join(root, 'model-relocated.mp4');
  await render(project, fullPath);
  await renderRange(project, rangePath);
  const archive = join(root, 'model.aivee');
  await cli('project', 'save', project, archive);
  const { projectPath: relocated } = await cli('project', 'open', archive, 'model-reopened', join(root, 'relocated'));
  await renderRange(relocated, relocatedPath);
  const full = decodeFrames(fullPath, 24);
  const range = decodeFrames(rangePath, 8);
  const reopened = decodeFrames(relocatedPath, 8);

  let worstPose = 0;
  for (const { index, upper, lower } of [
    { index: 0, upper: 0.125, lower: 0.125 },
    { index: 6, upper: 0.5, lower: 0.875 },
    { index: 10, upper: 0, lower: 1 },
    { index: 22, upper: 0.5, lower: 1 },
  ]) {
    worstPose = Math.max(worstPose, poseError(full[index], 0.65, upper), poseError(full[index], -0.65, lower));
  }
  assert(full[6][2] > 160, 'Regular widescreen video remains visible below the model canvas');
  assert(
    full[6].some((red, index, rgb) => index % 3 === 0 && red > 205 && rgb[index + 1] > 205 && rgb[index + 2] > 205),
    'White text is rendered alongside the model',
  );
  const worstRgb = compareRange(full.slice(5, 13), range);
  const relocatedRgb = compareRange(range, reopened);
  for (const path of [fullPath, rangePath, relocatedPath]) assertTone(path);

  const template = join(root, 'model-template');
  engine.exportProjectTemplate(project, template);
  const composeSpec = join(root, 'model-compose.json');
  writeFileSync(
    composeSpec,
    JSON.stringify({
      schemaVersion: 1,
      sections: [
        { id: 'first', template: 'model-template' },
        { id: 'second', template: 'model-template' },
      ],
    }),
  );
  engine.composeProjectTemplates(composeSpec, join(root, 'model-composed'));
  const nestedSpec = join(root, 'model-nested.json');
  writeFileSync(
    nestedSpec,
    JSON.stringify({ schemaVersion: 1, sections: [{ id: 'outer', template: 'model-composed' }] }),
  );
  const nested = engine.composeProjectTemplates(nestedSpec, join(root, 'model-nested'));
  const nestedProject = join(nested.template, 'project');
  const nestedTimeline = JSON.parse(readFileSync(join(nestedProject, 'timeline.json'), 'utf8'));
  const bound = nestedTimeline.tracks.flatMap(({ id, clips }) =>
    clips.filter(({ scene3d }) => scene3d).map((clip) => ({ id, clip })),
  );
  const first = bound.find(({ clip }) => clip.id.endsWith('first-clip-upper'));
  const second = bound.find(({ clip }) => clip.id.endsWith('second-clip-upper'));
  assert.notEqual(first.clip.scene3d.assets.actor.assetId, second.clip.scene3d.assets.actor.assetId);
  for (const { clip } of bound) {
    const details = engine.inspectModelAsset(nestedProject, clip.scene3d.assets.actor.assetId);
    assert(details.path.startsWith('sections/outer/sections/'));
    assert.equal(engine.inspectScene3d(nestedProject, clip.scene3d.source).sourceDigest, sourceDigest);
  }
  const nestedTimelinePath = join(nestedProject, 'timeline.json');
  const { id: bindingId, ...animation } = second.clip.scene3d.animations[0];
  engine.editTimelineFile(nestedTimelinePath, {
    type: 'set-scene-binding',
    trackId: second.id,
    clipId: second.clip.id,
    bindingId,
    animation: { ...animation, sourceOffsetSeconds: 0.25 },
  });
  const composedOutput = join(root, 'model-composed.mp4');
  await render(nestedProject, composedOutput);
  const composite = decodeFrames(composedOutput, 48);
  worstPose = Math.max(
    worstPose,
    poseError(composite[6], 0.65, 0.5),
    poseError(composite[30], 0.65, 0.75),
    poseError(composite[6], -0.65, 0.875),
    poseError(composite[30], -0.65, 0.875),
  );
  assertTone(composedOutput);
  const secondSection = join(root, 'model-composed-second.mp4');
  ffmpeg(['-ss', '3', '-i', composedOutput, '-map', '0:a:0', '-c', 'copy', secondSection]);
  assertTone(secondSection);

  await checkSeeks(project, timeline, opts, src, load);
  console.log(
    `GLB smoke passed (24/8/8/48 frames, max landmark error ${worstPose.toFixed(3)}px, ` +
      `range mean RGB ${worstRgb.toFixed(3)}/255, relocated ${relocatedRgb.toFixed(3)}/255, 440 Hz audio).`,
  );
}

function position(rgb, y) {
  let sum = 0;
  let green = 0;
  let red = 0;
  const centerY = height / 2 - y * planePixelsPerUnit;
  for (let row = Math.floor(centerY - 13); row <= centerY + 13; row++) {
    for (let x = 40; x < width - 40; x++) {
      const index = (row * width + x) * 3;
      const [r, g, b] = rgb.subarray(index, index + 3);
      if (r > 170 && g < 125 && b < 120) {
        red++;
        sum += x;
      }
      if (g > 150 && r < 135 && b < 130) {
        green++;
        sum += x;
      }
    }
  }
  assert(red > 250 && green > 250, `Both RGB texture patches must be visible, found red=${red}, green=${green}`);
  return sum / (red + green) + 0.5;
}

function poseError(frame, y, weight) {
  const x = width / 2 + (-0.95 + 1.9 * weight) * planePixelsPerUnit;
  const actual = position(frame, y);
  const error = Math.abs(actual - x);
  assert(
    error <= 1.5,
    `Expected projected landmark x=${x.toFixed(3)} at weight ${weight}, received ${actual.toFixed(3)}`,
  );
  return error;
}

function compareRange(expected, actual) {
  assert.equal(expected.length, actual.length);
  let worst = 0;
  for (const [index, reference] of expected.entries()) {
    const frame = actual[index];
    let error = 0;
    for (let pixel = 0; pixel < frame.length; pixel++) error += Math.abs(frame[pixel] - reference[pixel]);
    worst = Math.max(worst, error / frame.length);
    for (const y of [0.65, -0.65])
      assert(Math.abs(position(reference, y) - position(frame, y)) <= 1, `Range frame ${index} shifted a landmark`);
  }
  assert(worst <= 2, `Worst frame mean RGB error ${worst} exceeds 2/255`);
  return worst;
}

async function checkSeeks(project, timeline, options, src, load) {
  const { createSceneCapture, readTrustedScenes } = await load('scene/capture.mjs');
  const { scenes, models } = readTrustedScenes(project, timeline, options.trustedSceneDigests);
  const capture = createSceneCapture(project, scenes, models);
  const hosts = timeline.tracks.slice(2, 4).map((track, index) => {
    const clip = track.clips[0];
    const { id } = capture.addInstance(track, clip, clip);
    return `<div id="${id}" class="clip" data-composition-id="${id}" data-no-timeline data-start="0"
      data-duration="3" data-track-index="${index + 1}"><canvas width="320" height="180"></canvas></div>`;
  });
  capture.write('');
  let bundled;
  try {
    bundled = [...capture.bundleTag.matchAll(/src="([^"]+)"/g)]
      .map(([, file]) => readFileSync(join(project, file), 'utf8'))
      .map((code) => `<script>${code}</script>`)
      .join('');
  } finally {
    capture.dispose();
  }
  assert(!readdirSync(project).some((path) => path.startsWith('aivee-capture.tmp-')));
  const require = createRequire(new URL('index.mjs', src));
  const hyperframesPackage = require.resolve('hyperframes/package.json');
  const { launch } = createRequire(hyperframesPackage)('puppeteer-core');
  const browserPath =
    process.env.HYPERFRAMES_BROWSER_PATH ??
    spawnSync(process.execPath, [join(dirname(hyperframesPackage), 'bin/hyperframes.mjs'), 'browser', 'path'], {
      encoding: 'utf8',
    }).stdout.trim();
  const browser = await launch({
    executablePath: browserPath,
    args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  try {
    const page = await browser.newPage();
    await page.setRequestInterception(true);
    const outbound = [];
    page.on('request', (request) => {
      if (/^https?:/i.test(request.url())) {
        outbound.push(request.url());
        return request.abort();
      }
      return request.continue();
    });
    const runtime = readFileSync(join(dirname(hyperframesPackage), 'dist/hyperframe.runtime.iife.js'), 'utf8');
    const gsap = readFileSync(join(project, 'assets/gsap.min.js'), 'utf8');
    await page.setContent(`<!doctype html><div id="root" data-composition-id="root" data-start="0" data-duration="3"
      data-width="320" data-height="180" data-fps="${fps}">${hosts.join('')}</div><script>${runtime}</script><script>${gsap}</script>${bundled}
      <script>window.__timelines.root = gsap.timeline({paused:true});</script>${capture.script(width, height)}`);
    await page.waitForFunction(() => window.__playerReady);
    const poses = [];
    for (const time of [0, 0.75, 1.25, 2.75, 0, 0.75]) {
      poses.push(
        await page.evaluate(async (seconds) => {
          window.__player.renderSeek(seconds);
          await window.__hfWaitForSeekCompletion({ timeoutMs: 5000 });
          return {
            weights: [window.modelWeights[0.65], window.modelWeights[-0.65]],
            canvases: [...document.querySelectorAll('canvas')].map((canvas) => canvas.toDataURL()),
          };
        }, time),
      );
    }
    assert.deepEqual(
      poses.map(({ weights }) => weights),
      [
        [0.125, 0.125],
        [0.5, 0.875],
        [0, 1],
        [0.5, 1],
        [0.125, 0.125],
        [0.5, 0.875],
      ],
    );
    assert.deepEqual(poses[0].canvases, poses[4].canvases);
    assert.deepEqual(poses[1].canvases, poses[5].canvases);
    assert.deepEqual(outbound, []);
  } finally {
    await browser.close();
  }
}

if (process.env.AIVEE_MODEL_SMOKE_ROOT && process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const packedSrc = process.env.AIVEE_MODEL_SMOKE_PACKAGE;
  assert(existsSync(process.env.AIVEE_MODEL_SMOKE_ROOT));
  await renderModelSmoke(
    process.env.AIVEE_MODEL_SMOKE_ROOT,
    packedSrc ? pathToFileURL(`${join(packedSrc, 'src')}/`) : undefined,
  );
}
