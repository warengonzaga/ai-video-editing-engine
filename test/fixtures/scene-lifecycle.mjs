import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import {
  createProjectTimeline,
  createScene3d,
  createVideoProject,
  inspectScene3d,
  renderTimelineAsync,
} from '../../src/index.mjs';
import { createSceneCapture } from '../../src/scene/capture.mjs';
import { readTimelineScenes } from '../../src/scene/sources.mjs';

const require = createRequire(import.meta.url);
const hyperframes = require.resolve('hyperframes/package.json');
const browserRequire = createRequire(hyperframes);

const source = `
export async function createScene({ THREE, scene, camera, parameters }) {
  const geometry = new THREE.BoxGeometry();
  const material = new THREE.MeshBasicMaterial({ color: parameters.color });
  const object = new THREE.Mesh(geometry, material);
  camera.position.z = 4;
  scene.add(object);
  window.instanceEvents.push('setup:' + parameters.color);
  if (parameters.color === 'blue') await new Promise((resolve) => { window.finishSetup = resolve; });
  return {
    async renderAt(time, signal) {
      if (time === 2) {
        await new Promise((resolve) => signal.addEventListener('abort', () => {
          window.instanceEvents.push('abort:' + parameters.color);
          resolve();
        }, { once: true }));
        return;
      }
      object.position.x = time - 1;
      object.rotation.y = time;
      window.instanceEvents.push('draw:' + parameters.color + ':' + time);
    },
    dispose() {
      window.instanceEvents.push('dispose:' + parameters.color);
      geometry.dispose();
      material.dispose();
    },
  };
}
`;

export async function renderSceneLifecycleSmoke(root) {
  const project = createVideoProject(root, 'scene-lifecycle', { width: 320, height: 180, fps: 12, durationSeconds: 3 });
  const scene = createScene3d(project, 'cube');
  writeFileSync(join(project, scene.entry), source);
  const timeline = createProjectTimeline(project);
  const sceneClip = {
    id: 'cube',
    timelineStart: 0,
    durationSeconds: 3,
    scene3d: { source: scene.source, parameters: { color: 'red' } },
  };
  timeline.tracks[2].clips.push(sceneClip);
  timeline.tracks.push({
    id: 'upper',
    kind: 'overlay',
    order: 3,
    clips: [
      {
        ...sceneClip,
        scene3d: { source: scene.source, parameters: { color: 'blue' } },
      },
    ],
  });
  const capture = createSceneCapture(project, readTimelineScenes(project, timeline, undefined, { includeBytes: true }));
  const hosts = timeline.tracks.slice(2).map((track, index) => {
    const clip = track.clips[0];
    const { id } = capture.addInstance(track, clip, clip);
    return `<div class="clip" id="${id}" data-composition-id="${id}" data-no-timeline data-start="0" data-duration="3"
data-track-index="${index + 1}" style="position:absolute;left:${index * 160}px"><canvas width="160" height="90"></canvas></div>`;
  });

  const browserPath =
    process.env.HYPERFRAMES_BROWSER_PATH ??
    spawnSync(process.execPath, [join(dirname(hyperframes), 'bin/hyperframes.mjs'), 'browser', 'path'], {
      encoding: 'utf8',
    }).stdout.trim();
  const runtime = readFileSync(join(dirname(hyperframes), 'dist/hyperframe.runtime.iife.js'), 'utf8');
  const gsap = readFileSync(join(project, 'assets/gsap.min.js'), 'utf8');
  capture.write('');
  const bundlePath = readdirSync(project).find((file) => file.startsWith('aivee-capture.tmp-') && file.endsWith('.js'));
  const bundle = readFileSync(join(project, bundlePath), 'utf8');
  capture.dispose();

  const pageHtml = (beforeAdapter = '') => `<!doctype html><html><head><title>Scene lifecycle fixture</title>
<script>${runtime}</script><script>${gsap}</script><script data-aivee-three>${bundle}</script></head><body>
<div id="root" data-composition-id="root" data-start="0" data-duration="3" data-width="320" data-height="180">
${hosts.join('')}</div><script>window.__timelines.root = gsap.timeline({paused:true}); window.instanceEvents = [];</script>
${beforeAdapter}${capture.script(160, 90)}</body></html>`;
  // The production render smoke uses HyperFrames to launch Chromium. Here the test
  // drives the same runtime barrier directly so it can issue discontinuous seeks.
  const { launch } = browserRequire('puppeteer-core');
  const browser = await launch({
    executablePath: browserPath,
    args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  try {
    const page = await browser.newPage();
    await page.setContent(pageHtml());
    await page.waitForFunction(() => window.finishSetup && window.__playerReady);
    const before = await page.evaluate(() => {
      const renders = document.querySelectorAll('script[data-aivee-three]').length;
      return { renders, setup: window.instanceEvents.filter((event) => event.startsWith('setup:')).sort() };
    });
    assert.deepEqual(before, { renders: 1, setup: ['setup:blue', 'setup:red'] });
    await page.evaluate(() => {
      window.__player.renderSeek(0);
      window.pendingFrame = window.__hfWaitForSeekCompletion({ timeoutMs: 5000 });
    });
    assert(!(await page.evaluate(() => window.instanceEvents.includes('draw:blue:0'))));
    await page.evaluate(async () => {
      window.finishSetup();
      await window.pendingFrame;
    });
    const snapshots = [];
    for (const time of [0, 1.5, 0.25, 1.5]) {
      snapshots.push(
        await page.evaluate(async (seek) => {
          window.__player.renderSeek(seek);
          await window.__hfWaitForSeekCompletion({ timeoutMs: 5000 });
          return [...document.querySelectorAll('canvas')].map((canvas) => canvas.toDataURL());
        }, time),
      );
    }
    assert.deepEqual(snapshots[1], snapshots[3], 'Repeated source time gives identical canvas pixels');
    assert.notDeepEqual(snapshots[0], snapshots[1], 'Seeking changes the scene');
    assert.notEqual(snapshots[1][0], snapshots[1][1], 'Overlapping instances have separate parameters and canvases');

    await page.evaluate(async () => {
      window.__player.renderSeek(2);
      await Promise.resolve();
      await Promise.resolve();
      for (const canvas of document.querySelectorAll('canvas')) canvas.parentNode.remove();
      await window.__hfWaitForSeekCompletion({ timeoutMs: 5000 });
    });
    const events = await page.evaluate(() => window.instanceEvents);
    assert.deepEqual(events.filter((event) => event.startsWith('abort:')).sort(), ['abort:blue', 'abort:red']);
    assert.deepEqual(events.filter((event) => event.startsWith('dispose:')).sort(), ['dispose:blue', 'dispose:red']);
    await page.close();

    const unavailable = await browser.newPage();
    await unavailable.setContent(pageHtml('<script>HTMLCanvasElement.prototype.getContext = () => null;</script>'));
    await unavailable.waitForFunction(() => window.__playerReady);
    await assert.rejects(
      unavailable.evaluate(() => window.__hfWaitForSeekCompletion({ timeoutMs: 5000 })),
      /SCENE_WEBGL_UNAVAILABLE/,
    );
    await unavailable.close();
  } finally {
    await browser.close();
  }

  // Verify the engine publishes no file when setup, draw, or a live context fails.
  timeline.tracks.pop();
  writeFileSync(
    join(project, 'timeline.json'),
    `${JSON.stringify(timeline, null, 2)}
`,
  );
  for (const [body, code] of [
    ["throw new Error('fixture setup failed');", 'SCENE_SETUP_FAILED'],
    ["return { renderAt() { throw new Error('fixture draw failed'); }, dispose() {} };", 'SCENE_DRAW_FAILED'],
    [
      `return { renderAt() { document.querySelector('canvas').getContext('webgl2')
      .getExtension('WEBGL_lose_context').loseContext(); }, dispose() {} };`,
      'SCENE_CONTEXT_LOST',
    ],
  ]) {
    writeFileSync(join(project, scene.entry), `export async function createScene() { ${body} }\n`);
    const output = join(root, `${code.toLowerCase()}.mp4`);
    await assert.rejects(
      renderTimelineAsync(project, timeline, output, 'draft', {
        workers: 1,
        timeoutSeconds: 60,
        trustedSceneDigests: [inspectScene3d(project, 'cube').sourceDigest],
      }),
      { code },
    );
    assert.equal(existsSync(output), false);
  }

  const originalTimeline = JSON.stringify(createProjectTimeline(project), null, 2);
  writeFileSync(join(project, 'timeline.json'), `${originalTimeline}\n`);
  const twoD = createProjectTimeline(project);
  let checked2d = false;
  await renderTimelineAsync(project, twoD, join(root, 'scene-smoke-2d.mp4'), 'draft', {
    workers: 1,
    onProgress(event) {
      if (event.stage === 'capture' && event.phase === 'started') {
        checked2d =
          !readFileSync(join(project, 'index.html'), 'utf8').includes('data-aivee-three') &&
          readdirSync(project).every((name) => !name.startsWith('aivee-capture.tmp-'));
      }
    },
  });
  assert(checked2d, 'The 2D capture document loads zero Three.js bundles');
  console.log(
    'Scene lifecycle smoke passed (seek identity, two instances, late setup, cancellation, cleanup, and typed failures).',
  );
}
