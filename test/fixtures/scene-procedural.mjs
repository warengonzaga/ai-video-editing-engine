import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  createFrameProof,
  createProjectTimeline,
  createScene3d,
  createVideoProject,
  editTimeline,
  inspectScene3d,
  openProjectPackage,
  saveProjectPackage,
} from '../../src/index.mjs';
import { frameToSeconds } from '../../src/media/frame-time.mjs';
import { decodePngRgba } from '../../src/render/incremental-store.mjs';

const source = `
export function createScene({ THREE, scene, camera, parameters, procedural }) {
  camera.position.set(0, 0, 5);
  camera.lookAt(0, 0, 0);
  const backdropGeometry = new THREE.PlaneGeometry(5, 3.2);
  const backdropMaterial = new THREE.MeshBasicMaterial({ color: '#183553' });
  const backdrop = new THREE.Mesh(backdropGeometry, backdropMaterial);
  backdrop.position.z = -1.5;
  scene.add(backdrop);
  const panelGeometry = new THREE.PlaneGeometry(1.5, 1.45);
  const panelMaterial = procedural.surface({
    seed: parameters.surfaceSeed,
    color: '#9d785f',
    variation: parameters.surfaceVariation,
    roughness: 0.78,
    roughnessVariation: 0.24,
    scale: 8,
    resolution: 64
  });
  const panel = new THREE.Mesh(panelGeometry, panelMaterial);
  panel.position.set(-0.82, 0, 0.1);
  scene.add(panel);
  const dust = procedural.particles({
    preset: 'dust',
    seed: parameters.particleSeed,
    count: parameters.count,
    bounds: [1.05, 1.25, 0.18],
    lifetimeSeconds: 0.18,
    velocity: [0.12, 0.06, 0],
    radius: 0.034,
    color: '#ffe8c8',
    opacity: 0.8
  });
  dust.position.set(0.88, 0, 0.25);
  scene.add(dust);
  const fill = new THREE.AmbientLight(0xffffff, 0.72);
  scene.add(fill);
  const key = new THREE.DirectionalLight(0xffddbd, 1.5);
  key.position.set(-2, 3, 4);
  scene.add(key);
  return {
    renderAt() {},
    dispose() {
      backdropGeometry.dispose(); backdropMaterial.dispose();
      panelGeometry.dispose();
    }
  };
}
`;

function region(pixels, { x, y, width, height }) {
  const bytes = new Uint8Array(width * height * 4);
  for (let row = 0; row < height; row++) {
    const start = ((y + row) * 320 + x) * 4;
    bytes.set(pixels.subarray(start, start + width * 4), row * width * 4);
  }
  return bytes;
}

function hash(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function warmCoverage(pixels) {
  let hits = 0;
  for (let y = 36; y < 146; y++)
    for (let x = 176; x < 270; x++) {
      const index = (y * 320 + x) * 4;
      if (pixels[index] > 150 && pixels[index + 1] > 120 && pixels[index + 2] > 100) hits++;
    }
  return hits;
}

function regionVariance(pixels) {
  let count = 0;
  let sum = 0;
  let sumSquared = 0;
  for (let y = 65; y < 113; y++)
    for (let x = 100; x < 148; x++) {
      const value = pixels[(y * 320 + x) * 4];
      count++;
      sum += value;
      sumSquared += value * value;
    }
  return Math.sqrt(sumSquared / count - (sum / count) ** 2);
}

async function proof(project, timeline, out, digest, frames, replayFrames = []) {
  return createFrameProof(project, timeline, out, {
    frames,
    replayFrames,
    contactSheet: replayFrames.length > 0,
    trustedSceneDigests: [digest],
  });
}

function withParameters(timeline, project, parameters) {
  return editTimeline(
    timeline,
    {
      type: 'set-scene-parameters',
      trackId: 'overlay-main',
      clipId: 'procedural-shot',
      parameters,
    },
    { projectPath: project },
  );
}

/** Real WebGL2 plus decoded PNG determinism and seed-isolation checks. */
export async function renderSceneProceduralSmoke(root) {
  for (const fps of [30, '30000/1001']) {
    const suffix = String(fps).replace('/', '-');
    const project = createVideoProject(root, `scene-procedural-${suffix}`, {
      width: 320,
      height: 180,
      fps,
      durationSeconds: frameToSeconds(14, fps),
    });
    const created = createScene3d(project, `procedural-${suffix}`);
    writeFileSync(join(project, created.entry), source);
    const descriptorPath = join(project, created.source);
    const descriptor = JSON.parse(readFileSync(descriptorPath, 'utf8'));
    descriptor.parameters = {
      surfaceSeed: { type: 'number', default: 0, min: 0, max: 4_294_967_295 },
      particleSeed: { type: 'number', default: 9, min: 0, max: 4_294_967_295 },
      count: { type: 'number', default: 48, min: 0, max: 512 },
      surfaceVariation: { type: 'number', default: 0.65, min: 0, max: 1 },
    };
    writeFileSync(descriptorPath, JSON.stringify(descriptor, null, 2));
    const timeline = createProjectTimeline(project);
    timeline.tracks
      .find(({ id }) => id === 'overlay-main')
      .clips.push({
        id: 'procedural-shot',
        timelineStart: frameToSeconds(2, fps),
        durationSeconds: frameToSeconds(12, fps),
        compositionTimeOffsetSeconds: frameToSeconds(3, fps),
        scene3d: {
          source: created.source,
          parameters: { surfaceSeed: 0, particleSeed: 9, count: 48, surfaceVariation: 0.65 },
        },
      });
    writeFileSync(join(project, 'timeline.json'), `${JSON.stringify(timeline, null, 2)}\n`);
    const digest = inspectScene3d(project, `procedural-${suffix}`).sourceDigest;
    const baseline = await proof(
      project,
      timeline,
      join(root, `procedural-proof-${suffix}`),
      digest,
      [4, 8, 12],
      [12, 4],
    );
    assert.ok(
      baseline.after.replay.every(({ matches }) => matches),
      `Repeated/range replay must match at ${fps} fps.`,
    );
    const baselineFrames = baseline.after.frames.map(({ projectFrame }) =>
      decodePngRgba(
        readFileSync(
          join(root, `procedural-proof-${suffix}`, `after-frame-${String(projectFrame).padStart(6, '0')}.png`),
        ),
      ),
    );
    assert.deepEqual(
      region(baselineFrames[0], { x: 84, y: 55, width: 70, height: 70 }),
      region(baselineFrames[1], { x: 84, y: 55, width: 70, height: 70 }),
      `Static surface pixels must not change over time at ${fps} fps.`,
    );
    assert.ok(warmCoverage(baselineFrames[0]) > 0, `Seeded particles should be visible at ${fps} fps.`);
    assert.notEqual(
      warmCoverage(baselineFrames[0]),
      warmCoverage(baselineFrames[2]),
      `Absolute-time particles should move across frames at ${fps} fps.`,
    );
    const flatTimeline = withParameters(timeline, project, { count: 0, surfaceVariation: 0 });
    const flat = await proof(project, flatTimeline, join(root, `procedural-empty-${suffix}`), digest, [8]);
    const flatPixels = decodePngRgba(readFileSync(join(root, `procedural-empty-${suffix}`, 'after-frame-000008.png')));
    assert.equal(warmCoverage(flatPixels), 0, `Zero particle count must remove particle coverage at ${fps} fps.`);
    assert.ok(
      regionVariance(baselineFrames[1]) > regionVariance(flatPixels) + 1,
      `Zero surface variation must remove measurable grain at ${fps} fps.`,
    );
    assert.ok(flat.after.frames[0].still.pixelSha256.length === 64);

    if (fps === 30) {
      const changedSurfaceTimeline = withParameters(timeline, project, { surfaceSeed: 1 });
      const changedSurface = await proof(
        project,
        changedSurfaceTimeline,
        join(root, 'procedural-surface-seed'),
        digest,
        [8],
      );
      assert.equal(changedSurface.after.frames.length, 1);
      const changedSurfacePixels = decodePngRgba(
        readFileSync(join(root, 'procedural-surface-seed', 'after-frame-000008.png')),
      );
      const baselinePixels = baselineFrames[1];
      assert.notEqual(
        hash(region(baselinePixels, { x: 84, y: 55, width: 70, height: 70 })),
        hash(region(changedSurfacePixels, { x: 84, y: 55, width: 70, height: 70 })),
        'Changing the surface seed must change the surface region.',
      );
      assert.deepEqual(
        region(baselinePixels, { x: 176, y: 36, width: 94, height: 110 }),
        region(changedSurfacePixels, { x: 176, y: 36, width: 94, height: 110 }),
        'Changing the surface seed must not move the particles.',
      );
      const changedParticleTimeline = withParameters(timeline, project, { particleSeed: 10 });
      const changedParticle = await proof(
        project,
        changedParticleTimeline,
        join(root, 'procedural-particle-seed'),
        digest,
        [8],
      );
      assert.equal(changedParticle.after.frames.length, 1);
      const changedParticlePixels = decodePngRgba(
        readFileSync(join(root, 'procedural-particle-seed', 'after-frame-000008.png')),
      );
      assert.deepEqual(
        region(baselinePixels, { x: 84, y: 55, width: 70, height: 70 }),
        region(changedParticlePixels, { x: 84, y: 55, width: 70, height: 70 }),
        'Changing the particle seed must not alter the surface.',
      );
      assert.notEqual(
        hash(region(baselinePixels, { x: 176, y: 36, width: 94, height: 110 })),
        hash(region(changedParticlePixels, { x: 176, y: 36, width: 94, height: 110 })),
        'Changing the particle seed must change the particle field.',
      );
      const archive = join(root, 'scene-procedural.aivee');
      await saveProjectPackage(project, archive);
      const reopened = await openProjectPackage(archive, 'scene-procedural-reopened', { projectsDirectory: root });
      const reopenedTimeline = JSON.parse(readFileSync(join(reopened.projectPath, 'timeline.json'), 'utf8'));
      const reopenedDigest = inspectScene3d(reopened.projectPath, `procedural-${suffix}`).sourceDigest;
      const reopenedProof = await proof(
        reopened.projectPath,
        reopenedTimeline,
        join(root, 'procedural-reopened-proof'),
        reopenedDigest,
        [8],
      );
      assert.equal(
        reopenedProof.after.frames[0].still.pixelSha256,
        baseline.after.frames.find(({ projectFrame }) => projectFrame === 8).still.pixelSha256,
        'Portable reopen must reproduce the selected pixels.',
      );
      assert.equal(digest, reopenedDigest, 'Portable packaging must preserve the reviewed scene source bytes.');
    }
  }
}
