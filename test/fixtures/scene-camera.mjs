import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createFrameProof,
  createProjectTimeline,
  createScene3d,
  createVideoProject,
  inspectScene3d,
} from '../../src/index.mjs';
import { frameToSeconds } from '../../src/media/frame-time.mjs';

const entry = `
export function createScene({ THREE, scene }) {
  const target = new THREE.Mesh(new THREE.SphereGeometry(0.18, 16, 12), new THREE.MeshBasicMaterial({ color: 0xffdd22 }));
  target.name = 'camera-proof-target';
  scene.add(target);
  const marker = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.4, 0.03), new THREE.MeshBasicMaterial({ color: 0xee33aa }));
  marker.position.set(0.8, 0, 0);
  scene.add(marker);
  return { renderAt() {}, dispose() { scene.clear(); } };
}
`;
const cli = fileURLToPath(new URL('../../src/cli.mjs', import.meta.url));

function projectPoint(point, sample) {
  const multiply = (matrix, vector) => {
    const output = [0, 0, 0, 0];
    for (let row = 0; row < 4; row++)
      output[row] =
        matrix[row] * vector[0] +
        matrix[row + 4] * vector[1] +
        matrix[row + 8] * vector[2] +
        matrix[row + 12] * vector[3];
    return output;
  };
  const view = multiply(sample.cameraView, [...point, 1]);
  const clip = multiply(sample.cameraProjection, view);
  return [(clip[0] / clip[3] + 1) * 160, (1 - clip[1] / clip[3]) * 90];
}

function decodedMarkerCentroid(file) {
  const decoded = spawnSync(
    'ffmpeg',
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      file,
      '-frames:v',
      '1',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgba',
      'pipe:1',
    ],
    { encoding: null, maxBuffer: 10_000_000 },
  );
  assert.equal(decoded.status, 0, decoded.stderr?.toString());
  let x = 0;
  let y = 0;
  let count = 0;
  for (let offset = 0; offset < decoded.stdout.length; offset += 4) {
    const red = decoded.stdout[offset];
    const green = decoded.stdout[offset + 1];
    const blue = decoded.stdout[offset + 2];
    const alpha = decoded.stdout[offset + 3];
    if (red > 180 && green < 120 && blue > 120 && alpha > 200) {
      x += (offset / 4) % 320;
      y += Math.floor(offset / 4 / 320);
      count++;
    }
  }
  assert.ok(count > 0, 'Decoded scene contains the asymmetric magenta marker.');
  return [x / count, y / count];
}

export async function renderSceneCameraSmoke(root) {
  for (const fps of [30, '30000/1001']) {
    const suffix = String(fps).replace('/', '-');
    const project = createVideoProject(root, `scene-camera-smoke-${suffix}`, {
      width: 320,
      height: 180,
      fps,
      durationSeconds: frameToSeconds(24, fps),
    });
    const created = createScene3d(project, 'camera-path');
    writeFileSync(join(project, created.entry), entry);
    const descriptorPath = join(project, created.source);
    const descriptor = JSON.parse(readFileSync(descriptorPath, 'utf8'));
    descriptor.controls = [
      {
        id: 'camera',
        kind: 'camera',
        defaults: {
          path: {
            position: [0, 0, 4],
            lookAt: [0, 0, 0],
            fov: 45,
            focusDistance: 4,
            rollDegrees: 0,
          },
        },
      },
    ];
    writeFileSync(descriptorPath, `${JSON.stringify(descriptor, null, 2)}\n`);
    const timeline = createProjectTimeline(project);
    timeline.tracks
      .find(({ id }) => id === 'overlay-main')
      .clips.push({
        id: 'camera-shot',
        timelineStart: frameToSeconds(2, fps),
        durationSeconds: frameToSeconds(20, fps),
        compositionTimeOffsetSeconds: frameToSeconds(3, fps),
        scene3d: {
          source: created.source,
          keyframes: {
            camera: {
              path: [
                {
                  time: 0,
                  value: { position: [0, 0, 4], lookAt: [0, 0, 0], fov: 45, focusDistance: 4, rollDegrees: 0 },
                },
                {
                  time: frameToSeconds(15, fps),
                  value: { position: [0.5, 0, 4], lookAt: [0.5, 0, 0], fov: 42, focusDistance: 4, rollDegrees: 10 },
                },
                {
                  time: frameToSeconds(18, fps),
                  value: { position: [0.8, 0, 4], lookAt: [0.8, 0, 0], fov: 50, focusDistance: 4.2, rollDegrees: 0 },
                  cut: true,
                },
                {
                  time: frameToSeconds(24, fps),
                  value: { position: [1, 0, 4], lookAt: [1, 0, 0], fov: 48, focusDistance: 4.1, rollDegrees: -5 },
                },
              ],
            },
          },
        },
      });
    const trustedSceneDigests = [inspectScene3d(project, 'camera-path').sourceDigest];
    const sceneCamera = {
      schemaVersion: 1,
      trackId: 'overlay-main',
      clipId: 'camera-shot',
      startFrame: 2,
      endFrameExclusive: 22,
      limits: { maxSpeed: 2, maxAcceleration: 100, maxJerk: 10000, maxAngularSpeedDegrees: 360 },
      intentionalMoves: [],
    };
    const goodOptions = {
      frames: [2, 8, 16, 17, 18],
      replayFrames: [16, 17, 18, 8],
      contactSheet: true,
      trustedSceneDigests,
      sceneCamera,
    };
    let good;
    if (fps === 30) {
      const timelinePath = join(root, 'camera-timeline.json');
      const optionsPath = join(root, 'camera-proof-options.json');
      const outputPath = join(root, `camera-good-${suffix}`);
      writeFileSync(timelinePath, `${JSON.stringify(timeline, null, 2)}\n`);
      writeFileSync(optionsPath, `${JSON.stringify(goodOptions, null, 2)}\n`);
      const result = spawnSync(process.execPath, [cli, 'qa', 'proof', project, timelinePath, outputPath, optionsPath], {
        encoding: 'utf8',
        timeout: 180_000,
      });
      assert.equal(result.status, 0, result.stderr || result.stdout);
      good = JSON.parse(result.stdout);
    } else {
      good = await createFrameProof(project, timeline, join(root, `camera-good-${suffix}`), goodOptions);
    }
    assert.equal(good.passed, true, JSON.stringify(good.after.sceneCamera?.violations));
    assert.equal(
      good.after.sceneCamera.cuts.some(({ projectFrame }) => projectFrame === 17),
      true,
    );
    const beforeCut = good.after.sceneCamera.cameraSamples.find(({ projectFrame }) => projectFrame === 16);
    const onCut = good.after.sceneCamera.cameraSamples.find(({ projectFrame }) => projectFrame === 17);
    assert.ok(Math.abs(beforeCut.cameraWorld[12] - 0.5) < 1e-6);
    assert.ok(Math.abs(onCut.cameraWorld[12] - 0.8) < 1e-6);
    assert.ok(Math.abs(onCut.sourceTimeSeconds - frameToSeconds(18, fps)) < 1e-6);
    assert.equal(beforeCut.cameraFov, 42);
    assert.equal(onCut.cameraFov, 50);
    assert.equal(onCut.cameraFocus, 4.2);
    assert.deepEqual(
      good.after.sceneCamera.geometryReplays.map(({ matches }) => matches),
      [true, true, true, true],
    );
    assert.ok(good.after.contactSheet);
    const proofFrame = good.after.frames.find(({ projectFrame }) => projectFrame === 8);
    const cameraSample = good.after.sceneCamera.cameraSamples.find(({ projectFrame }) => projectFrame === 8);
    const projectedMarker = projectPoint([0.8, 0, 0], cameraSample);
    const decodedMarker = decodedMarkerCentroid(join(root, `camera-good-${suffix}`, proofFrame.still.file));
    assert.ok(
      Math.hypot(decodedMarker[0] - projectedMarker[0], decodedMarker[1] - projectedMarker[1]) <= 1.5,
      `Decoded marker centroid ${decodedMarker} differs from camera projection ${projectedMarker} at ${fps} fps.`,
    );
    const partial = await createFrameProof(project, timeline, join(root, `camera-partial-${suffix}`), {
      frames: [8, 12],
      trustedSceneDigests,
      sceneCamera: { ...sceneCamera, startFrame: 8, endFrameExclusive: 14 },
    });
    assert.equal(partial.passed, true);
    assert.equal(partial.after.sceneCamera.frames.length, 6);
    assert.notEqual(partial.after.sceneCamera.frames[0].metrics.speed.value, null);
    const bad = await createFrameProof(project, timeline, join(root, `camera-bad-${suffix}`), {
      frames: [2, 8, 16, 17, 18],
      trustedSceneDigests,
      sceneCamera: { ...sceneCamera, limits: { ...sceneCamera.limits, maxSpeed: 0.1 } },
    });
    assert.equal(bad.passed, false);
    assert.equal(
      bad.after.sceneCamera.violations.some(({ metric }) => metric === 'speed'),
      true,
    );
  }
  console.log(
    'Scene camera smoke passed (native path, rational clocks, cuts, proof sheet, replay parity and thresholds).',
  );
}
