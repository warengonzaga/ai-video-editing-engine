import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  createProjectTimeline,
  createScene3d,
  createVideoProject,
  editTimelineBatch,
  inspectScene3d,
  planSceneReach,
} from '../src/index.mjs';
import { frameRateNumber, normalizeFrameRate } from '../src/media/frame-rate.mjs';
import { sampleSceneChannel } from '../src/scene/controls.mjs';
import { ffmpeg } from './fixtures/render-media.mjs';

const run = promisify(execFile);
const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
const fps = '30000/1001';
const width = 320;
const height = 180;
const rootPosition = [0, 1.4, 0];
const linkLengths = [0.36, 0.32];
const box = { center: [0.57, 1.15, 0.1], half: [0.03, 0.03, 0.03] };
const endpointRadius = 0.015;

const sceneModule = `
export function createScene({ THREE, scene, camera, bindControl }) {
  const materials = {
    skin: new THREE.MeshStandardMaterial({ color: 0xc98962, roughness: 0.72 }),
    sleeve: new THREE.MeshStandardMaterial({ color: 0x315b78, roughness: 0.82 }),
    table: new THREE.MeshStandardMaterial({ color: 0x5b3827, roughness: 0.9 }),
    prop: new THREE.MeshStandardMaterial({ color: 0xe1a43c, roughness: 0.55 }),
    backdrop: new THREE.MeshStandardMaterial({ color: 0x24323b, roughness: 0.95 }),
  };
  const geometry = [];
  const addBox = (parent, size, position, material) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size), material);
    geometry.push(mesh.geometry);
    mesh.position.set(...position);
    parent.add(mesh);
    return mesh;
  };
  const addLink = (parent, length, radius, material) => {
    const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius * 1.12, length, 14), material);
    geometry.push(mesh.geometry);
    mesh.rotation.z = -Math.PI / 2;
    mesh.position.x = length / 2;
    parent.add(mesh);
    return mesh;
  };

  const table = addBox(scene, [1.8, 0.08, 1.05], [0.18, 0.86, 0], materials.table);
  table.receiveShadow = true;
  addBox(scene, [1.8, 0.03, 0.025], [0.18, 0.82, 0.5], materials.backdrop);
  addBox(scene, [0.18, 0.55, 0.2], [-0.3, 1.16, -0.22], materials.sleeve);

  const prop = addBox(scene, [0.06, 0.06, 0.06], ${JSON.stringify(box.center)}, materials.prop);
  prop.name = 'declared-contact-prop';
  const upper = new THREE.Group();
  upper.position.set(...${JSON.stringify(rootPosition)});
  upper.name = 'authored-upper-pivot';
  scene.add(upper);
  addLink(upper, ${linkLengths[0]}, 0.045, materials.sleeve);

  const lower = new THREE.Group();
  lower.position.x = ${linkLengths[0]};
  lower.name = 'authored-lower-pivot';
  upper.add(lower);
  const elbow = new THREE.Mesh(new THREE.SphereGeometry(0.055, 16, 12), materials.skin);
  geometry.push(elbow.geometry);
  lower.add(elbow);
  addLink(lower, ${linkLengths[1]}, 0.032, materials.skin);
  const wrist = new THREE.Group();
  wrist.position.x = ${linkLengths[1]};
  lower.add(wrist);
  const endpoint = new THREE.Mesh(new THREE.SphereGeometry(${endpointRadius}, 14, 10), materials.skin);
  geometry.push(endpoint.geometry);
  wrist.add(endpoint);
  addBox(wrist, [0.105, 0.06, 0.055], [0.055, 0, 0], materials.skin);
  for (let finger = 0; finger < 3; finger++) {
    addBox(wrist, [0.07, 0.014, 0.012], [0.115, (finger - 1) * 0.022, 0.014], materials.skin);
  }

  const torso = new THREE.Group();
  torso.position.set(-0.28, 1.22, -0.28);
  addBox(torso, [0.24, 0.5, 0.17], [0, 0.16, 0], materials.sleeve);
  scene.add(torso);
  const fill = new THREE.AmbientLight(0xffffff, 1.18);
  const key = new THREE.DirectionalLight(0xffe2b9, 2.15);
  key.position.set(-2.4, 4.1, 3.2);
  scene.add(fill, key);
  bindControl('upper', upper);
  bindControl('lower', lower);
  bindControl('fill', fill);
  bindControl('key', key);

  return {
    renderAt(time) {
      // A small anticipatory torso shift and a restrained wrist roll, both absolute-time derived.
      const anticipation = Math.exp(-(((time - 0.76) / 0.22) ** 2));
      torso.rotation.z = -0.035 * anticipation + 0.008 * Math.sin(time * 1.3);
      wrist.rotation.x = 0.045 * Math.sin((time - 0.25) * 1.8);
    },
    dispose() {
      for (const item of geometry) item.dispose();
      for (const material of Object.values(materials)) material.dispose();
    },
  };
}
`;

const rigAgreement = 'authored-two-link-plus-x-fixed-unit-parent-v1';
const reachRequest = {
  schemaVersion: 1,
  trackId: 'overlay-main',
  clipId: 'tabletop-reach',
  upperTarget: 'upper',
  lowerTarget: 'lower',
  root: rootPosition,
  lengths: linkLengths,
  pole: [0, 1, -1],
  rigAgreement,
  waypoints: [
    { time: 0.25, position: [0.25, 1.05, 0] },
    { time: 0.85, position: [0.46, 1.12, 0.06] },
    { time: 1.4, position: [0.525, 1.15, 0.1] },
    { time: 1.8, position: [0.525, 1.15, 0.1] },
    { time: 2.0, position: [0.46, 1.12, 0.06] },
    { time: 3.05, position: [0.25, 1.05, 0] },
  ],
};

function writeJson(path, value) {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

function meanDifference(left, right) {
  let total = 0;
  for (let index = 0; index < left.length; index++) total += Math.abs(left[index] - right[index]);
  return total / left.length;
}

function signedBoxDistance(point) {
  const delta = point.map((value, axis) => Math.abs(value - box.center[axis]) - box.half[axis]);
  const outside = delta.map((value) => Math.max(value, 0));
  if (outside.some((value) => value > 0)) return Math.hypot(...outside);
  return -Math.min(...delta.map((value) => -value));
}

function rotate(q, v) {
  const u = q.slice(0, 3);
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const uv = cross(u, v);
  const uuv = cross(u, uv);
  return v.map((value, index) => value + 2 * q[3] * uv[index] + 2 * uuv[index]);
}

function forwardWrist(upper, lower) {
  const lowerWorld = [
    upper[3] * lower[0] + upper[0] * lower[3] + upper[1] * lower[2] - upper[2] * lower[1],
    upper[3] * lower[1] - upper[0] * lower[2] + upper[1] * lower[3] + upper[2] * lower[0],
    upper[3] * lower[2] + upper[0] * lower[1] - upper[1] * lower[0] + upper[2] * lower[3],
    upper[3] * lower[3] - upper[0] * lower[0] - upper[1] * lower[1] - upper[2] * lower[2],
  ];
  const elbowOffset = rotate(upper, [linkLengths[0], 0, 0]);
  const wristOffset = rotate(lowerWorld, [linkLengths[1], 0, 0]);
  return {
    elbow: rootPosition.map((value, axis) => value + elbowOffset[axis]),
    wrist: rootPosition.map((value, axis) => value + elbowOffset[axis] + wristOffset[axis]),
  };
}

function contactClearance(point) {
  return signedBoxDistance(point) - endpointRadius;
}

function decodeAllFrames(path) {
  const result = spawnSync(
    'ffmpeg',
    [
      '-nostdin',
      '-hide_banner',
      '-v',
      'error',
      '-i',
      path,
      '-an',
      '-pix_fmt',
      'rgb24',
      '-threads',
      '1',
      '-f',
      'rawvideo',
      'pipe:1',
    ],
    { maxBuffer: 64 * 1024 * 1024, windowsHide: true },
  );
  assert.equal(result.status, 0, result.error?.message ?? result.stderr.toString());
  assert.equal(result.stdout.length % (width * height * 3), 0);
  return result.stdout;
}

function sampleCamera(keys, time) {
  if (time <= keys[0].time) return keys[0].value;
  if (time >= keys.at(-1).time) return keys.at(-1).value;
  const index = keys.findIndex((_, position) => position < keys.length - 1 && time <= keys[position + 1].time);
  const from = keys[index];
  const to = keys[index + 1];
  const amount = (time - from.time) / (to.time - from.time);
  return from.value.map((value, axis) => value + (to.value[axis] - value) * amount);
}

function projectedLandmark(point, position, lookAt, fovDegrees = 38) {
  const subtract = (left, right) => left.map((value, axis) => value - right[axis]);
  const dot = (left, right) => left.reduce((sum, value, axis) => sum + value * right[axis], 0);
  const cross = (left, right) => [
    left[1] * right[2] - left[2] * right[1],
    left[2] * right[0] - left[0] * right[2],
    left[0] * right[1] - left[1] * right[0],
  ];
  const normalize = (value) => {
    const magnitude = Math.hypot(...value);
    return value.map((component) => component / magnitude);
  };
  const forward = normalize(subtract(lookAt, position));
  const right = normalize(cross(forward, [0, 1, 0]));
  const up = normalize(cross(right, forward));
  const relative = subtract(point, position);
  const depth = dot(relative, forward);
  const tangent = Math.tan((fovDegrees * Math.PI) / 360);
  const ndcX = dot(relative, right) / (depth * tangent * (width / height));
  const ndcY = dot(relative, up) / (depth * tangent);
  return [((ndcX + 1) * width) / 2, ((1 - ndcY) * height) / 2];
}

test('articulated reach renders full and range MP4 with sampled contact and camera evidence', {
  timeout: 180_000,
}, async (context) => {
  const root = mkdtempSync(join(tmpdir(), 'aivee-scene-reach-render-'));
  context.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const project = createVideoProject(root, 'tabletop-reach', { width, height, fps, durationSeconds: 4 });
  const scene = createScene3d(project, 'tabletop-arm');
  const controls = [
    { id: 'camera', kind: 'camera', defaults: { position: [1.2, 2, 4.6], lookAt: [0.15, 1.1, 0], fov: 38 } },
    { id: 'fill', kind: 'ambientLight', defaults: { color: '#ffffff', intensity: 1.18 } },
    {
      id: 'key',
      kind: 'directionalLight',
      defaults: { color: '#ffe2b9', intensity: 2.15, position: [-2.4, 4.1, 3.2] },
    },
    { id: 'upper', kind: 'object', defaults: { quaternion: [0, 0, 0, 1] } },
    { id: 'lower', kind: 'object', defaults: { quaternion: [0, 0, 0, 1] } },
  ];
  const descriptor = { ...scene.descriptor, controls, parameters: {} };
  writeJson(join(project, scene.source), descriptor);
  writeFileSync(join(project, scene.entry), sceneModule);
  const timeline = createProjectTimeline(project);
  timeline.tracks[2].clips.push({
    id: 'tabletop-reach',
    timelineStart: 0.5,
    durationSeconds: 2.8,
    compositionTimeOffsetSeconds: 0.25,
    scene3d: { source: scene.source },
  });
  const reach = planSceneReach(timeline, reachRequest, { projectPath: project });
  const cameraOperations = [
    {
      type: 'set-scene-keyframes',
      trackId: 'overlay-main',
      clipId: 'tabletop-reach',
      target: 'camera',
      property: 'position',
      keyframes: [
        { time: 0.25, value: [1.2, 2.0, 4.6] },
        { time: 1.4, value: [0.95, 1.86, 4.35] },
        { time: 1.8, value: [0.9, 1.84, 4.32] },
        { time: 3.05, value: [1.15, 1.98, 4.58] },
      ],
    },
    {
      type: 'set-scene-keyframes',
      trackId: 'overlay-main',
      clipId: 'tabletop-reach',
      target: 'camera',
      property: 'lookAt',
      keyframes: [
        { time: 0.25, value: [0.1, 1.1, 0] },
        { time: 1.4, value: [0.24, 1.14, 0.04] },
        { time: 1.8, value: [0.24, 1.14, 0.04] },
        { time: 3.05, value: [0.1, 1.1, 0] },
      ],
    },
  ];
  const edited = editTimelineBatch(timeline, [...reach.operations, ...cameraOperations], { projectPath: project });
  const timelinePath = join(project, 'timeline.json');
  writeJson(timelinePath, edited);
  const inspected = inspectScene3d(project, 'tabletop-arm');
  const optionsPath = join(root, 'render-options.json');
  writeJson(optionsPath, { trustedSceneDigests: [inspected.sourceDigest], workers: 1 });
  const fullPath = join(root, 'tabletop-reach-full.mp4');
  const rangePath = join(root, 'tabletop-reach-range.mp4');
  const call = (...args) =>
    run('node', [cli, ...args], {
      cwd: root,
      windowsHide: true,
      maxBuffer: 8 * 1024 * 1024,
      env: {
        ...process.env,
        HYPERFRAMES_CACHE_DIR: process.env.HYPERFRAMES_CACHE_DIR ?? join(root, 'hyperframes-cache'),
        ...(process.env.HYPERFRAMES_BROWSER_PATH ? {} : { HYPERFRAMES_BROWSER_PATH: '/usr/bin/chromium' }),
      },
    });
  const fullResult = JSON.parse(
    (await call('timeline', 'render', project, timelinePath, fullPath, 'draft', optionsPath)).stdout,
  );
  const rangeResult = JSON.parse(
    (await call('timeline', 'preview', project, timelinePath, '1.2', '2.4', rangePath, optionsPath)).stdout,
  );
  assert(fullResult.output && rangeResult.output);
  assert(readFileSync(fullPath).length > 10_000);
  assert(readFileSync(rangePath).length > 5_000);

  const frameBytes = width * height * 3;
  const fullRaw = decodeAllFrames(fullPath);
  const rangeRaw = decodeAllFrames(rangePath);
  const fullCount = fullRaw.length / frameBytes;
  const rangeCount = rangeRaw.length / frameBytes;
  assert(Number.isInteger(fullCount) && fullCount > 100);
  assert(Number.isInteger(rangeCount) && rangeCount > 30);
  const firstRangeFrame = Math.round(1.2 * frameRateNumber(fps));
  const parity = [];
  for (let index = 0; index < rangeCount; index++) {
    const fullFrame = fullRaw.subarray(
      (firstRangeFrame + index) * frameBytes,
      (firstRangeFrame + index + 1) * frameBytes,
    );
    const rangeFrame = rangeRaw.subarray(index * frameBytes, (index + 1) * frameBytes);
    if (fullFrame.length !== frameBytes) continue;
    const difference = meanDifference(fullFrame, rangeFrame);
    parity.push(difference);
    assert(difference <= 2, `Full/range RGB difference ${difference} exceeds 2 levels at frame ${index}`);
  }
  assert(parity.length > 25);

  const forwardSamples = reach.diagnostics.samples.map(({ sourceTimeSeconds, target }) => {
    const upper = sampleSceneChannel('quaternion', [0, 0, 0, 1], reach.operations[0].keyframes, sourceTimeSeconds);
    const lower = sampleSceneChannel('quaternion', [0, 0, 0, 1], reach.operations[1].keyframes, sourceTimeSeconds);
    const { elbow, wrist } = forwardWrist(upper, lower);
    const pointDistance = (left, right) => Math.hypot(...left.map((value, axis) => value - right[axis]));
    return {
      sourceTimeSeconds,
      target,
      elbow,
      wrist,
      upperLength: pointDistance(elbow, rootPosition),
      lowerLength: pointDistance(wrist, elbow),
      wristError: pointDistance(wrist, target),
      clearance: contactClearance(wrist),
    };
  });
  const contactSamples = forwardSamples.filter(
    ({ sourceTimeSeconds }) => sourceTimeSeconds >= 1.4 - 1e-8 && sourceTimeSeconds <= 1.8 + 1e-8,
  );
  const clearances = forwardSamples.map(({ clearance }) => clearance);
  assert(contactSamples.length > 10);
  assert(
    clearances.every((value) => value >= -0.002),
    'Endpoint sphere penetrates the declared prop box',
  );
  assert(
    contactSamples.every(({ clearance }) => Math.abs(clearance) <= 0.002),
    'Contact hold misses the declared prop',
  );
  assert(
    forwardSamples.every(
      ({ wristError, upperLength, lowerLength }) =>
        wristError <= 1.5e-8 &&
        Math.abs(upperLength - linkLengths[0]) <= 1.5e-8 &&
        Math.abs(lowerLength - linkLengths[1]) <= 1.5e-8,
    ),
  );

  const sampleFrames = [
    ['anticipation', 0.78],
    ['midpoint', 1.1],
    ['contact', 1.5],
    ['hold', 1.7],
    ['release', 2.0],
    ['return', 2.8],
  ];
  const framePaths = [];
  for (const [index, [label, sourceTime]] of sampleFrames.entries()) {
    const projectTime = 0.5 + sourceTime - 0.25;
    const frame = Math.max(0, Math.round(projectTime * frameRateNumber(fps)));
    const path = join(root, `contact-${String(index + 1).padStart(2, '0')}-${label}.png`);
    ffmpeg(['-i', fullPath, '-vf', `select=eq(n\\,${frame})`, '-frames:v', '1', path]);
    framePaths.push(path);
  }
  const sheetPath = join(root, 'scene-reach-contact-sheet.png');
  ffmpeg([
    '-framerate',
    '1',
    '-pattern_type',
    'glob',
    '-i',
    join(root, 'contact-*.png'),
    '-vf',
    'tile=3x2',
    '-frames:v',
    '1',
    sheetPath,
  ]);
  const closeupPath = join(root, 'scene-reach-contact-closeup.png');
  const contactFrame = Math.round((0.5 + 1.5 - 0.25) * frameRateNumber(fps));
  ffmpeg([
    '-i',
    fullPath,
    '-vf',
    `select=eq(n\\,${contactFrame}),crop=iw/2:ih/2:iw/4:ih/4,scale=640:360`,
    '-frames:v',
    '1',
    closeupPath,
  ]);

  const evidence = {
    schemaVersion: 1,
    sceneSha256: createHash('sha256')
      .update(readFileSync(join(project, scene.source)))
      .update(readFileSync(join(project, scene.entry)))
      .digest('hex'),
    sourceDigest: inspected.sourceDigest,
    timelineSha256: createHash('sha256').update(readFileSync(timelinePath)).digest('hex'),
    renderer: {
      width,
      height,
      fps: normalizeFrameRate(fps),
      quality: 'draft',
      webgl: 'rendered-successfully',
      gpuBackend: 'not-classified-by-render-result',
      trustedSceneDigest: inspected.sourceDigest,
    },
    full: { path: fullPath, frames: fullCount, output: fullResult },
    range: {
      path: rangePath,
      startSeconds: 1.2,
      endSeconds: 2.4,
      frames: rangeCount,
      output: rangeResult,
      maxMeanRgbDifference: Math.max(...parity),
    },
    contactSheet: sheetPath,
    closeup: closeupPath,
    landmarks: sampleFrames.map(([label, sourceTime]) => {
      const sample = forwardSamples.reduce((best, item) =>
        Math.abs(item.sourceTimeSeconds - sourceTime) < Math.abs(best.sourceTimeSeconds - sourceTime) ? item : best,
      );
      return {
        label,
        requestedTimeSeconds: sourceTime,
        ...sample,
        clearance: sample.clearance,
        camera: {
          position: sampleCamera(cameraOperations[0].keyframes, sourceTime),
          lookAt: sampleCamera(cameraOperations[1].keyframes, sourceTime),
        },
        projectedWristPixel: projectedLandmark(
          sample.wrist,
          sampleCamera(cameraOperations[0].keyframes, sourceTime),
          sampleCamera(cameraOperations[1].keyframes, sourceTime),
        ),
      };
    }),
    contact: {
      prop: box,
      endpointRadius,
      minimumClearance: Math.min(...clearances),
      maxWristError: reach.diagnostics.maxWristError,
    },
  };
  writeJson(join(root, 'scene-reach-evidence.json'), evidence);
  assert(framePaths.every((path) => readFileSync(path).length > 1000));
  assert(readFileSync(sheetPath).length > 1000);
  assert(readFileSync(closeupPath).length > 1000);
  if (process.env.AIVEE_REACH_EVIDENCE_DIR) {
    const outputDirectory = process.env.AIVEE_REACH_EVIDENCE_DIR;
    mkdirSync(outputDirectory, { recursive: true });
    const files = [fullPath, rangePath, sheetPath, closeupPath, ...framePaths];
    for (const path of files) copyFileSync(path, join(outputDirectory, path.split('/').at(-1)));
    evidence.full.path = join(outputDirectory, 'tabletop-reach-full.mp4');
    evidence.range.path = join(outputDirectory, 'tabletop-reach-range.mp4');
    evidence.full.output.output = evidence.full.path;
    evidence.range.output.output = evidence.range.path;
    delete evidence.full.output.project;
    delete evidence.range.output.project;
    evidence.contactSheet = join(outputDirectory, 'scene-reach-contact-sheet.png');
    evidence.closeup = join(outputDirectory, 'scene-reach-contact-closeup.png');
    evidence.landmarks = evidence.landmarks.map((item) => ({
      ...item,
      camera: {
        position: sampleCamera(cameraOperations[0].keyframes, item.requestedTimeSeconds),
        lookAt: sampleCamera(cameraOperations[1].keyframes, item.requestedTimeSeconds),
      },
    }));
    writeJson(join(outputDirectory, 'scene-reach-evidence.json'), evidence);
  }
});
