import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  createCaptionTrack,
  createProjectTimeline,
  createScene3d,
  createVideoProject,
  editTimeline,
  inspectScene3d,
  openProjectPackage,
  registerMediaAsset,
  renderTimelineAsync,
  renderTimelineRangeAsync,
  saveProjectPackage,
} from '../../src/index.mjs';

const width = 320;
const height = 180;
const frameBytes = width * height * 3;
const sceneModule = `
export async function createScene({ THREE, scene, camera, parameters }) {
  await Promise.resolve();
  const geometry = new THREE.BoxGeometry();
  const material = new THREE.MeshStandardMaterial({ color: parameters.color });
  const cube = new THREE.Mesh(geometry, material);
  cube.name = 'cube';
  const light = new THREE.DirectionalLight(0xffffff, 2.5);
  light.position.set(3, 3, 4);
  scene.add(light, new THREE.HemisphereLight(0xffffff, 0x885522, 1.8), cube);
  camera.position.z = 4;
  const key = new THREE.VectorKeyframeTrack('cube.position', [0, 2], [-1.3, 0, 0, 1.3, 0, 0]);
  const mixer = new THREE.AnimationMixer(scene);
  mixer.clipAction(new THREE.AnimationClip('translate', 2, [key])).play();
  return {
    async renderAt(time) {
      await Promise.resolve();
      mixer.setTime(time);
      cube.rotation.set(0.3, time * parameters.rotationSpeed, 0);
    },
    dispose() {
      mixer.stopAllAction();
      mixer.uncacheRoot(scene);
      geometry.dispose();
      material.dispose();
    },
  };
}
`;

export async function renderMixedSceneSmoke(root) {
  const project = createVideoProject(root, 'mixed-scene', { width, height, fps: 12, durationSeconds: 3 });
  const blue = join(root, 'mixed-scene-blue.mp4');
  const tone = join(root, 'mixed-scene-tone.wav');
  ffmpeg([
    '-f',
    'lavfi',
    '-i',
    'color=c=0x1637dc:size=320x180:rate=12:duration=3',
    '-an',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    blue,
  ]);
  ffmpeg(['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=3', tone]);
  registerMediaAsset(project, blue, { id: 'blue' });
  registerMediaAsset(project, tone, { id: 'tone' });
  const scaffold = createScene3d(project, 'box');
  writeFileSync(join(project, scaffold.entry), sceneModule);
  const { source, sourceDigest } = inspectScene3d(project, 'box');
  const timeline = createProjectTimeline(project);
  const [video, audio, overlay] = timeline.tracks;
  video.clips.push({ id: 'blue', assetId: 'blue', timelineStart: 0, durationSeconds: 3, sourceIn: 0, sourceOut: 3 });
  audio.clips.push({ id: 'tone', assetId: 'tone', timelineStart: 0, durationSeconds: 3, sourceIn: 0, sourceOut: 3 });
  overlay.clips.push({
    id: 'box',
    timelineStart: 0.5,
    durationSeconds: 2,
    scene3d: { source },
    transitionIn: { schemaVersion: 1, type: 'fade', durationSeconds: 0.25 },
  });
  timeline.tracks.push({
    id: 'titles',
    kind: 'overlay',
    order: 3,
    clips: [
      {
        id: 'label',
        text: 'E',
        timelineStart: 0,
        durationSeconds: 3,
        x: 0.44,
        y: 0.38,
        width: 0.12,
        height: 0.22,
        fontSize: 34,
        fontFamily: 'Arial',
        fontWeight: 'bold',
        color: '#ffffff',
        textAlign: 'center',
        verticalAlign: 'center',
      },
    ],
  });
  const edited = editTimeline(
    timeline,
    {
      type: 'set-scene-parameters',
      trackId: overlay.id,
      clipId: 'box',
      parameters: { rotationSpeed: 1.2 },
    },
    { projectPath: project },
  );
  const timelinePath = join(project, 'timeline.json');
  writeFileSync(timelinePath, `${JSON.stringify(edited, null, 2)}\n`);
  const options = { workers: 1, trustedSceneDigests: [sourceDigest] };
  const fullPath = join(root, 'mixed-scene-full.mp4');
  const rangePath = join(root, 'mixed-scene-range.mp4');
  const originalHtml = readFileSync(join(project, 'index.html'));
  await renderTimelineAsync(project, edited, fullPath, 'draft', options);
  await renderTimelineRangeAsync(project, edited, 1, 2, rangePath, 'draft', options);
  assert.deepEqual(readFileSync(join(project, 'index.html')), originalHtml);
  const full = decodeFrames(fullPath, 36);
  const range = decodeFrames(rangePath, 12);
  assertTone(fullPath);
  assertTone(rangePath);
  const margin = (frame) => frame.subarray((10 * width + 10) * 3, (10 * width + 11) * 3);
  const background = margin(full[0]);
  assert(background[2] > 180 && background[0] < 50, 'Blue video is visible below the scene');
  for (const frame of full) assert.deepEqual(margin(frame), background, 'Transparent canvas preserves blue corner');
  assert.equal(scenePixels(full[4]).count, 0, 'Scene is hidden before its in-point');
  assert.equal(scenePixels(full[6]).count, 0, 'Scene starts fully faded out');
  assert(scenePixels(full[9]).count > 1000, 'Scene is visible after fade-in');
  const fadePixel = (frame) => frame.subarray((90 * width + 104) * 3, (90 * width + 105) * 3);
  const [transparent, faint, opaque] = [6, 7, 9].map((index) => fadePixel(full[index]));
  assert(
    faint[0] > transparent[0] + 40 &&
      faint[0] < opaque[0] - 70 &&
      faint[2] < transparent[2] - 40 &&
      faint[2] > opaque[2] + 70,
    'Intermediate fade frame blends the cube with the video',
  );
  assert(scenePixels(full[9]).x < scenePixels(full[25]).x - 45, 'Cube moves across the frame');
  assert(scenePixels(full[18]).text > 100, 'White text appears over the cube');
  assert.equal(scenePixels(full[31]).count, 0, 'Scene is hidden after its out-point');
  const worst = assertMatchingFrames(full.slice(12, 24), range);
  const cutFade = join(root, 'mixed-scene-fade-range.mp4');
  await renderTimelineRangeAsync(project, edited, 7 / 12, 10 / 12, cutFade, 'draft', options);
  assertMatchingFrames(full.slice(7, 10), decodeFrames(cutFade, 3));

  const archive = join(root, 'mixed-scene.aivee');
  await saveProjectPackage(project, archive);
  const relocated = join(root, 'relocated-scene');
  mkdirSync(relocated);
  const reopened = await openProjectPackage(archive, 'project', { projectsDirectory: relocated });
  const restored = JSON.parse(readFileSync(join(reopened.projectPath, 'timeline.json'), 'utf8'));
  assert.deepEqual(restored, edited);
  const relocatedPath = join(root, 'mixed-scene-relocated.mp4');
  await assert.rejects(renderTimelineRangeAsync(reopened.projectPath, restored, 1, 2, relocatedPath), {
    code: 'SCENE_TRUST_REQUIRED',
  });
  const approved = inspectScene3d(reopened.projectPath, 'box').sourceDigest;
  assert.equal(approved, sourceDigest);
  await renderTimelineRangeAsync(reopened.projectPath, restored, 1, 2, relocatedPath, 'draft', {
    ...options,
    trustedSceneDigests: [approved],
  });
  assert.deepEqual(decodeFrames(relocatedPath, 12), range);

  const captions = structuredClone(edited);
  const caption = createCaptionTrack(
    {
      schemaVersion: 1,
      durationSeconds: 3,
      words: [
        { text: 'caption', start: 1.1, end: 1.5 },
        { text: 'test', start: 1.5, end: 1.9 },
      ],
    },
    {
      trackId: 'captions',
      wordHighlight: true,
      order: 4,
      fontSize: 28,
      wordHighlightColor: '#ff0202',
    },
  );
  captions.tracks.push(caption);
  const captionPath = join(root, 'mixed-scene-caption.mp4');
  await renderTimelineRangeAsync(project, captions, 1, 2, captionPath, 'draft', options);
  const captionFrames = decodeFrames(captionPath, 12);
  assert(
    captionFrames.some((frame) => {
      for (let offset = frameBytes * 0.76; offset < frameBytes; offset += 3)
        if (frame[offset] > 170 && frame[offset + 1] < 55 && frame[offset + 2] < 55) return true;
      return false;
    }),
    'Word-highlight captions render alongside the WebGL scene.',
  );
  console.log(`Mixed scene smoke passed (36/12 frames, worst mean RGB error ${worst.toFixed(3)}/255).`);
}

function ffmpeg(args) {
  const result = spawnSync('ffmpeg', ['-nostdin', '-hide_banner', '-v', 'error', ...args], {
    maxBuffer: 8 * 1024 * 1024,
    windowsHide: true,
  });
  assert.equal(result.status, 0, result.error?.message ?? result.stderr.toString());
  return result.stdout;
}

function decodeFrames(path, count) {
  const rgb = ffmpeg(['-i', path, '-an', '-pix_fmt', 'rgb24', '-threads', '1', '-f', 'rawvideo', 'pipe:1']);
  assert.equal(rgb.length, count * frameBytes, `Expected ${count} decoded frames in ${path}`);
  return Array.from({ length: count }, (_, index) => rgb.subarray(index * frameBytes, (index + 1) * frameBytes));
}

function assertTone(path) {
  const pcm = ffmpeg(['-i', path, '-vn', '-ac', '1', '-ar', '48000', '-f', 's16le', 'pipe:1']);
  assert(pcm.length > 48000, 'Rendered audio spans the requested window');
  let crossings = 0;
  let energy = 0;
  let previous = 0;
  for (let sample = 4800; sample < 28800; sample++) {
    const value = pcm.readInt16LE(sample * 2);
    if (value > 0 && previous <= 0) crossings++;
    energy += value ** 2;
    previous = value;
  }
  assert(Math.abs(crossings * 2 - 440) <= 4 && energy > 1e9, 'Rendered audio contains the 440 Hz tone');
}

function scenePixels(rgb, minRed = 130, maxBlue = 130) {
  let count = 0;
  let x = 0;
  let y = 0;
  let text = 0;
  for (let index = 0; index < rgb.length; index += 3) {
    const red = rgb[index];
    const green = rgb[index + 1];
    const blue = rgb[index + 2];
    if (red > 194 && green > 194 && blue > 194) text++;
    if (red > minRed && blue < maxBlue && red > blue * 1.3) {
      count++;
      x += (index / 3) % width;
      y += Math.floor(index / 3 / width);
    }
  }
  return { count, x: x / count, y: y / count, text };
}

function assertMatchingFrames(reference, actual) {
  let worst = 0;
  for (const [index, frame] of reference.entries()) {
    const other = actual[index];
    let absoluteError = 0;
    for (let byte = 0; byte < frame.length; byte++) absoluteError += Math.abs(frame[byte] - other[byte]);
    const mean = absoluteError / frameBytes;
    worst = Math.max(mean, worst);
    assert(mean <= 2, `Frame ${index} mean RGB error ${mean} exceeded 2/255`);
    const a = scenePixels(frame, 100, 165);
    const b = scenePixels(other, 100, 165);
    if (a.count > 100)
      assert(Math.hypot(a.x - b.x, a.y - b.y) <= 1, `Frame ${index} object centers differ by over 1px`);
  }
  return worst;
}
