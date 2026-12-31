import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  createFrameProof,
  createProjectTimeline,
  createScene3d,
  createVideoProject,
  editTimeline,
  inspectScene3d,
  previewTimelineEdit,
} from '../../src/index.mjs';
import { frameToSeconds } from '../../src/media/frame-time.mjs';
import { decodePngRgba } from '../../src/render/incremental-store.mjs';

const sceneSource = `
export function createScene({ THREE, scene }) {
  const materials = [
    new THREE.MeshBasicMaterial({ color: 0x172a45 }),
    new THREE.MeshBasicMaterial({ color: 0x6985a3 }),
    new THREE.MeshBasicMaterial({ color: 0x263c59 }),
  ];
  const resources = [];
  for (let y = -3; y < 3; y++) for (let x = -4; x < 4; x++) {
    const geometry = new THREE.PlaneGeometry(0.55, 0.55);
    const tile = new THREE.Mesh(geometry, materials[(x + y + 8) % 2]);
    tile.position.set(x * 0.58, y * 0.58, -3);
    scene.add(tile); resources.push(geometry);
  }
  const background = new THREE.Mesh(new THREE.PlaneGeometry(30, 20), new THREE.MeshBasicMaterial({ color: 0x101820 }));
  background.position.z = -3.1; scene.add(background); resources.push(background.geometry, background.material);
  const productMaterial = new THREE.MeshStandardMaterial({ color: 0xb66e35, roughness: 0.28, metalness: 0.12 });
  const product = new THREE.SphereGeometry(0.82, 32, 24);
  const subject = new THREE.Mesh(product, productMaterial); subject.position.set(0, 0, 0); scene.add(subject);
  const groundGeometry = new THREE.PlaneGeometry(10, 10);
  const ground = new THREE.Mesh(groundGeometry, new THREE.MeshStandardMaterial({ color: 0x404850, roughness: 0.8 }));
  ground.rotation.x = -Math.PI / 2; ground.position.set(0, -1.15, -0.2); scene.add(ground);
  const markerGeometry = new THREE.SphereGeometry(0.16, 16, 12);
  const markerMaterial = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const marker = new THREE.Mesh(markerGeometry, markerMaterial); marker.position.set(-1.8, 1.2, 0); scene.add(marker);
  const occluderGeometry = new THREE.BoxGeometry(0.28, 2.2, 0.25);
  const occluderMaterial = new THREE.MeshStandardMaterial({ color: 0x19212b, roughness: 1 });
  const occluder = new THREE.Mesh(occluderGeometry, occluderMaterial); occluder.position.set(1.45, 0, 2.5); scene.add(occluder);
  const light = new THREE.DirectionalLight(0xffd4a2, 2.4); light.position.set(-2, 3, 4); scene.add(light);
  scene.add(new THREE.HemisphereLight(0x9dc8ff, 0x261d17, 0.7));
  return {
    renderAt(sourceTime) { subject.rotation.y = sourceTime * 0.18; },
    dispose() { scene.clear(); for (const geometry of resources) geometry.dispose(); product.dispose(); productMaterial.dispose(); markerGeometry.dispose(); markerMaterial.dispose(); occluderGeometry.dispose(); occluderMaterial.dispose(); },
  };
}
`;

const activePost = {
  schemaVersion: 1,
  depthOfField: { focusDistance: 'camera', aperture: 0.55, maxRadiusPx: 9 },
  contactShading: { intensity: 0.22, radiusPx: 6, maxDistance: 0.4 },
  bloom: { threshold: 0.62, intensity: 0.22, radiusPx: 6 },
  shafts: { sourceWorld: [-1.8, 1.2, 0], color: '#FFDDB0', intensity: 0.08, length: 0.3 },
};

/** Real Chromium Frame Proof comparison for the disabled, no-op, and enabled post paths. */
export async function renderScenePostSmoke(root) {
  for (const fps of [30, '30000/1001']) {
    const suffix = String(fps).replace('/', '-');
    const project = createVideoProject(root, `scene-post-${suffix}`, {
      width: 320,
      height: 180,
      fps,
      durationSeconds: frameToSeconds(24, fps),
    });
    const created = createScene3d(project, `post-${suffix}`);
    const descriptorPath = join(project, created.source);
    const descriptor = JSON.parse(readFileSync(descriptorPath, 'utf8'));
    descriptor.controls = [
      {
        id: 'camera',
        kind: 'camera',
        defaults: {
          path: {
            position: [0, 0, 6],
            lookAt: [0, 0, 0],
            fov: 45,
            focusDistance: 4,
            rollDegrees: 0,
          },
        },
      },
    ];
    writeFileSync(descriptorPath, `${JSON.stringify(descriptor, null, 2)}\n`);
    writeFileSync(join(project, created.entry), sceneSource);
    const timeline = createProjectTimeline(project);
    timeline.tracks
      .find(({ id }) => id === 'overlay-main')
      .clips.push({
        id: 'product-shot',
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
                  value: {
                    position: [0, 0, 6],
                    lookAt: [0, 0, 0],
                    fov: 45,
                    focusDistance: 4,
                    rollDegrees: 0,
                  },
                },
                {
                  time: frameToSeconds(24, fps),
                  value: {
                    position: [0.3, 0, 6],
                    lookAt: [0.3, 0, 0],
                    fov: 45,
                    focusDistance: 8,
                    rollDegrees: 0,
                  },
                },
              ],
            },
          },
        },
      });
    const trustedSceneDigests = [inspectScene3d(project, `post-${suffix}`).sourceDigest];
    const options = {
      frames: [4, 8, 12, 16, 20],
      replayFrames: [20, 8, 4, 8],
      contactSheet: true,
      trustedSceneDigests,
    };
    const render = (name, projectTimeline) =>
      createFrameProof(project, projectTimeline, join(root, `scene-post-${name}-${suffix}`), options);

    const direct = await render('direct', timeline);
    const noOpTimeline = editTimeline(
      timeline,
      {
        type: 'set-scene-post',
        trackId: 'overlay-main',
        clipId: 'product-shot',
        post: {
          schemaVersion: 1,
          depthOfField: { focusDistance: 'camera', aperture: 0, maxRadiusPx: 12 },
          contactShading: { intensity: 0, radiusPx: 6, maxDistance: 0.4 },
          bloom: { threshold: 0.62, intensity: 0, radiusPx: 6 },
          shafts: { sourceWorld: [-2, 3, -4], color: '#FFDDB0', intensity: 0, length: 0.3 },
        },
      },
      { projectPath: project },
    );
    const preview = previewTimelineEdit(
      timeline,
      [{ type: 'set-scene-post', trackId: 'overlay-main', clipId: 'product-shot', post: activePost }],
      { projectPath: project, includePlan: true },
    );
    assert.match(preview.reviewPlan.baseSceneSha256, /^[a-f0-9]{64}$/);
    assert.match(preview.reviewPlan.resultSceneSha256, /^[a-f0-9]{64}$/);
    const noOp = await render('noop', noOpTimeline);
    assert.deepEqual(
      noOp.after.frames.map(({ still }) => still.pixelSha256),
      direct.after.frames.map(({ still }) => still.pixelSha256),
    );
    const enabledTimeline = editTimeline(
      timeline,
      { type: 'set-scene-post', trackId: 'overlay-main', clipId: 'product-shot', post: activePost },
      { projectPath: project },
    );
    const enabled = await render('enabled', enabledTimeline);
    assert.ok(
      enabled.after.frames.some(
        ({ still }, index) => still.pixelSha256 !== direct.after.frames[index].still.pixelSha256,
      ),
      `Expected active post effects to change decoded output at ${fps} fps.`,
    );
    assert.ok(enabled.after.replay.every(({ matches }) => matches));
    assert.ok(enabled.after.contactSheet);
    assert.ok(enabled.passed);
    const directPixels = decodePngRgba(
      readFileSync(join(root, `scene-post-direct-${suffix}`, 'after-frame-000008.png')),
    );
    const enabledPixels = decodePngRgba(
      readFileSync(join(root, `scene-post-enabled-${suffix}`, 'after-frame-000008.png')),
    );
    const corner = 0;
    assert.ok(
      Math.max(
        ...[0, 1, 2].map((channel) => Math.abs(directPixels[corner + channel] - enabledPixels[corner + channel])),
      ) <= 6,
      `Expected effects to avoid broad tint at the far background corner at ${fps} fps.`,
    );
  }
}
