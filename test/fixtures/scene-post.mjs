import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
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
  registerMediaAsset,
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
  const transparentGeometry = new THREE.PlaneGeometry(0.7, 0.7);
  const transparentMaterial = new THREE.ShaderMaterial({
    vertexShader: 'void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: 'void main() { gl_FragColor = vec4(8.0, 8.0, 8.0, 0.0); }',
    transparent: false,
    depthTest: true,
    depthWrite: false,
    blending: THREE.NoBlending,
    toneMapped: false,
  });
  const transparentWindow = new THREE.Mesh(transparentGeometry, transparentMaterial);
  transparentWindow.position.set(2.55, 1.0, -2.9);
  scene.add(transparentWindow);
  const productMaterial = new THREE.MeshStandardMaterial({ color: 0xb66e35, roughness: 0.28, metalness: 0.12 });
  const product = new THREE.SphereGeometry(0.82, 32, 24);
  const subject = new THREE.Mesh(product, productMaterial); subject.position.set(0, 0, 0); scene.add(subject);
  const groundGeometry = new THREE.PlaneGeometry(10, 10);
  const ground = new THREE.Mesh(groundGeometry, new THREE.MeshStandardMaterial({ color: 0x404850, roughness: 0.8 }));
  ground.rotation.x = -Math.PI / 2; ground.position.set(0, -1.15, -0.2); scene.add(ground);
  const markerGeometry = new THREE.SphereGeometry(0.16, 16, 12);
  const markerMaterial = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const marker = new THREE.Mesh(markerGeometry, markerMaterial); marker.position.set(-1.8, 1.2, -2.9); scene.add(marker);
  const occluderGeometry = new THREE.BoxGeometry(0.28, 2.2, 0.25);
  const occluderMaterial = new THREE.MeshStandardMaterial({ color: 0x19212b, roughness: 1 });
  const occluder = new THREE.Mesh(occluderGeometry, occluderMaterial); occluder.position.set(1.45, 0, 2.5); scene.add(occluder);
  const blockerBackdropGeometry = new THREE.PlaneGeometry(1.4, 1.4);
  const blockerBackdropMaterial = new THREE.MeshBasicMaterial({ color: 0x18202a });
  const blockerBackdrop = new THREE.Mesh(blockerBackdropGeometry, blockerBackdropMaterial);
  blockerBackdrop.position.set(3.8, 1, -3);
  scene.add(blockerBackdrop);
  const light = new THREE.DirectionalLight(0xffd4a2, 2.4); light.position.set(-2, 3, 4); scene.add(light);
  scene.add(new THREE.HemisphereLight(0x9dc8ff, 0x261d17, 0.7));
  return {
    renderAt(sourceTime) { subject.rotation.y = sourceTime * 0.18; },
    dispose() { scene.clear(); for (const geometry of resources) geometry.dispose(); transparentGeometry.dispose(); transparentMaterial.dispose(); blockerBackdropGeometry.dispose(); blockerBackdropMaterial.dispose(); product.dispose(); productMaterial.dispose(); markerGeometry.dispose(); markerMaterial.dispose(); occluderGeometry.dispose(); occluderMaterial.dispose(); },
  };
}
`;

const activePost = {
  schemaVersion: 1,
  depthOfField: { focusDistance: 'camera', aperture: 0.55, maxRadiusPx: 9 },
  contactShading: { intensity: 0.22, radiusPx: 6, maxDistance: 0.4 },
  bloom: { threshold: 0.62, intensity: 0.22, radiusPx: 6 },
  shafts: { sourceWorld: [-1.8, 1.2, -2.9], color: '#FFDDB0', intensity: 0.08, length: 0.3 },
};

function patchLuminance(pixels, x, y, width, height, exclude) {
  const values = [];
  for (let py = y; py < y + height; py++)
    for (let px = x; px < x + width; px++) {
      if (exclude?.(px, py)) continue;
      const i = (py * 320 + px) * 4;
      values.push(0.2126 * pixels[i] + 0.7152 * pixels[i + 1] + 0.0722 * pixels[i + 2]);
    }
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  return { mean, variance: values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length };
}

function pixel(pixels, x, y) {
  const index = (y * 320 + x) * 4;
  return [...pixels.slice(index, index + 4)];
}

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
    const underlay = join(project, 'post-underlay.mp4');
    execFileSync('ffmpeg', [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      `color=c=0x2448a8:s=320x180:r=30:d=${frameToSeconds(24, fps)}`,
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-threads',
      '1',
      underlay,
    ]);
    registerMediaAsset(project, underlay, { id: 'post-underlay' });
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
      .find(({ kind }) => kind === 'video')
      .clips.push({
        id: 'underlay',
        assetId: 'post-underlay',
        sourceIn: 0,
        sourceOut: frameToSeconds(24, fps),
        timelineStart: 0,
        durationSeconds: frameToSeconds(24, fps),
      });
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
    const zeroLengthShaftTimeline = editTimeline(
      timeline,
      {
        type: 'set-scene-post',
        trackId: 'overlay-main',
        clipId: 'product-shot',
        post: {
          schemaVersion: 1,
          shafts: { sourceWorld: [-1.8, 1.2, -2.9], color: '#FFDDB0', intensity: 0.3, length: 0 },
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
    const zeroLengthShaft = await createFrameProof(
      project,
      zeroLengthShaftTimeline,
      join(root, `scene-post-zero-length-shafts-${suffix}`),
      { ...options, frames: [12], replayFrames: [], contactSheet: false },
    );
    assert.deepEqual(
      noOp.after.frames.map(({ still }) => still.pixelSha256),
      direct.after.frames.map(({ still }) => still.pixelSha256),
    );
    assert.deepEqual(
      zeroLengthShaft.after.frames.map(({ still }) => still.pixelSha256),
      direct.after.frames.filter(({ projectFrame }) => projectFrame === 12).map(({ still }) => still.pixelSha256),
      `Zero-length shafts must preserve direct output at ${fps} fps.`,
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
    const underlayCorner = pixel(directPixels, 0, 0);
    assert.ok(
      underlayCorner[2] > underlayCorner[0] * 2,
      `The transparent scene corner should show the blue video underlay at ${fps} fps.`,
    );
    assert.ok(
      Math.max(
        ...[0, 1, 2].map((channel) => Math.abs(directPixels[corner + channel] - enabledPixels[corner + channel])),
      ) <= 6,
      `Expected effects to avoid broad tint at the far background corner at ${fps} fps.`,
    );
    assert.deepEqual(
      pixel(directPixels, 0, 0).map((value, index) => Math.abs(value - pixel(enabledPixels, 0, 0)[index])),
      [0, 0, 0, 0],
      `Post effects must preserve the transparent scene over the video underlay at ${fps} fps.`,
    );

    const baselineFrame = decodePngRgba(
      readFileSync(join(root, `scene-post-direct-${suffix}`, 'after-frame-000012.png')),
    );
    const renderSingleEffect = async (name, post) => {
      const singleOptions = { ...options, frames: [12], replayFrames: [], contactSheet: false };
      const singleTimeline = editTimeline(
        timeline,
        { type: 'set-scene-post', trackId: 'overlay-main', clipId: 'product-shot', post },
        { projectPath: project },
      );
      await createFrameProof(project, singleTimeline, join(root, `scene-post-${name}-${suffix}`), singleOptions);
      return decodePngRgba(readFileSync(join(root, `scene-post-${name}-${suffix}`, 'after-frame-000012.png')));
    };

    const dofPixels = await renderSingleEffect('dof-only', {
      schemaVersion: 1,
      depthOfField: { focusDistance: 4, aperture: 1, maxRadiusPx: 12 },
    });
    const checkerBaseline = patchLuminance(baselineFrame, 95, 58, 24, 55);
    const checkerDof = patchLuminance(dofPixels, 95, 58, 24, 55);
    assert.ok(
      checkerDof.variance < checkerBaseline.variance * 0.75,
      `DOF must blur the measured distant checker patch at ${fps} fps (${checkerBaseline.variance.toFixed(1)} -> ${checkerDof.variance.toFixed(1)}).`,
    );

    const bloomPixels = await renderSingleEffect('bloom-only', {
      schemaVersion: 1,
      bloom: { threshold: 0.4, intensity: 0.5, radiusPx: 12 },
    });
    const halo = patchLuminance(bloomPixels, 100, 45, 32, 32, (x, y) => (x - 116) ** 2 + (y - 61) ** 2 < 36);
    const haloBaseline = patchLuminance(baselineFrame, 100, 45, 32, 32, (x, y) => (x - 116) ** 2 + (y - 61) ** 2 < 36);
    assert.ok(
      halo.mean > haloBaseline.mean + 1,
      `Bloom should create measurable glow around the practical source at ${fps} fps.`,
    );
    const bloomWindowBase = patchLuminance(baselineFrame, 198, 56, 9, 20);
    const bloomWindow = patchLuminance(bloomPixels, 198, 56, 9, 20);
    assert.deepEqual(
      pixel(bloomPixels, 0, 0),
      pixel(baselineFrame, 0, 0),
      `Bloom must preserve the transparent canvas over the video underlay at ${fps} fps.`,
    );
    assert.ok(
      Math.abs(bloomWindow.mean - bloomWindowBase.mean) < 1.5,
      `Bright zero-alpha neighbors must not bloom into the adjacent opaque patch at ${fps} fps.`,
    );

    const contactPixels = await renderSingleEffect('contact-only', {
      schemaVersion: 1,
      contactShading: { intensity: 0.6, radiusPx: 12, maxDistance: 0.4 },
    });
    const contactBase = patchLuminance(baselineFrame, 148, 112, 14, 8);
    const contactNear = patchLuminance(contactPixels, 148, 112, 14, 8);
    const remoteBase = patchLuminance(baselineFrame, 75, 142, 20, 12);
    const remoteNear = patchLuminance(contactPixels, 75, 142, 20, 12);
    assert.ok(
      contactNear.mean < contactBase.mean - 1,
      `Contact shading should darken the sphere-ground neighborhood at ${fps} fps.`,
    );
    assert.ok(
      Math.abs(remoteNear.mean - remoteBase.mean) < 1.5,
      `Contact shading should leave the remote ground patch nearly unchanged at ${fps} fps.`,
    );

    const shaftPixels = await renderSingleEffect('shafts-only', {
      schemaVersion: 1,
      shafts: { sourceWorld: [-1.8, 1.2, -2.9], color: '#FFDDB0', intensity: 0.3, length: 1 },
    });
    const openBase = patchLuminance(baselineFrame, 128, 55, 14, 18);
    const openShaft = patchLuminance(shaftPixels, 128, 55, 14, 18);
    const blockedBase = patchLuminance(baselineFrame, 258, 68, 8, 16);
    const blockedShaft = patchLuminance(shaftPixels, 258, 68, 8, 16);
    assert.ok(openShaft.mean > openBase.mean + 1, `Shafts should brighten the open beam region at ${fps} fps.`);
    assert.ok(
      Math.abs(blockedShaft.mean - blockedBase.mean) < 1.5,
      `The foreground blocker should suppress shafts at ${fps} fps.`,
    );
  }
}
