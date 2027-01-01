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
  registerMediaAsset,
} from '../../src/index.mjs';
import { frameToSeconds } from '../../src/media/frame-time.mjs';
import { sampleSceneFrames } from '../../src/qa/scene-sampling.mjs';
import { decodePngRgba } from '../../src/render/incremental-store.mjs';

const sceneSource = (cut) => `
export function createScene({ THREE, scene, camera }) {
  camera.position.set(0, 0, 6);
  camera.lookAt(0, 0, 0);
  const patchGeometry = new THREE.PlaneGeometry(2.4, 1.45);
  const patchMaterial = new THREE.MeshBasicMaterial({ color: 0xff2020 });
  const patch = new THREE.Mesh(patchGeometry, patchMaterial);
  patch.position.z = -1.5;
  scene.add(patch);
  const barGeometry = new THREE.PlaneGeometry(0.07, 0.95);
  const barMaterial = new THREE.MeshBasicMaterial({ color: 0x00ff30 });
  const bar = new THREE.Mesh(barGeometry, barMaterial);
  bar.name = 'sampling-bar';
  scene.add(bar);
  const diagonalGeometry = new THREE.PlaneGeometry(0.018, 1.0);
  const diagonalMaterial = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const diagonal = new THREE.Mesh(diagonalGeometry, diagonalMaterial);
  diagonal.position.set(-1.35, 0, 0.2);
  diagonal.rotation.z = 0.55;
  scene.add(diagonal);
  const translucentGeometry = new THREE.PlaneGeometry(0.65, 0.65);
  const translucentMaterial = new THREE.MeshBasicMaterial({ color: 0xff8000, transparent: true, opacity: 0.5, depthWrite: false });
  const translucent = new THREE.Mesh(translucentGeometry, translucentMaterial);
  translucent.position.set(2.1, -1.8, 0.3);
  scene.add(translucent);
  const cutTime = ${JSON.stringify(cut)};
  return {
    renderAt(sourceTime) {
      const frames = sourceTime * 30;
      bar.position.x = -1 + (frames - 3) * 0.18;
      bar.position.y = 1.0;
      patchMaterial.color.setHex(sourceTime >= cutTime ? 0x2040ff : 0xff2020);
    },
    dispose() { patchGeometry.dispose(); patchMaterial.dispose(); barGeometry.dispose(); barMaterial.dispose(); diagonalGeometry.dispose(); diagonalMaterial.dispose(); translucentGeometry.dispose(); translucentMaterial.dispose(); },
  };
}
`;

function range(pixels, x, y, width, predicate) {
  const hits = [];
  for (let px = x; px < x + width; px++) if (predicate(pixels, (y * 320 + px) * 4)) hits.push(px);
  return hits.length ? [hits[0], hits.at(-1)] : null;
}

function makeSamplingTimeline(timeline, trackId, clipId, sampling) {
  return editTimeline(timeline, { type: 'set-scene-sampling', trackId, clipId, sampling });
}

/** Real browser and decoded-output comparison at both supported project clocks. */
export async function renderSceneSamplingSmoke(root) {
  for (const fps of [30, '30000/1001']) {
    const suffix = String(fps).replace('/', '-');
    const project = createVideoProject(root, `scene-sampling-${suffix}`, {
      width: 320,
      height: 180,
      fps,
      durationSeconds: frameToSeconds(14, fps),
    });
    const underlay = join(project, 'sampling-underlay.mp4');
    execFileSync('ffmpeg', [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      `color=c=0x2448a8:s=320x180:r=30:d=${frameToSeconds(14, fps)}`,
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-threads',
      '1',
      underlay,
    ]);
    registerMediaAsset(project, underlay, { id: 'sampling-underlay' });
    const created = createScene3d(project, `sampling-${suffix}`);
    const timeline = createProjectTimeline(project);
    timeline.tracks
      .find(({ kind }) => kind === 'video')
      .clips.push({
        id: 'underlay',
        assetId: 'sampling-underlay',
        sourceIn: 0,
        sourceOut: frameToSeconds(14, fps),
        timelineStart: 0,
        durationSeconds: frameToSeconds(14, fps),
      });
    const trackId = 'overlay-main';
    const start = frameToSeconds(2, fps);
    const offset = frameToSeconds(3, fps);
    const sourceCut = offset + frameToSeconds(8, fps) - start;
    writeFileSync(join(project, created.entry), sceneSource(sourceCut));
    const clipId = 'sample-shot';
    timeline.tracks
      .find(({ id }) => id === trackId)
      .clips.push({
        id: clipId,
        timelineStart: start,
        durationSeconds: frameToSeconds(12, fps),
        compositionTimeOffsetSeconds: offset,
        scene3d: { source: created.source },
      });
    const trustedSceneDigests = [inspectScene3d(project, `sampling-${suffix}`).sourceDigest];
    const options = { frames: [5, 7, 8], replayFrames: [8, 5], contactSheet: true, trustedSceneDigests };
    const baselineOptions = { ...options, frames: [5], replayFrames: [], contactSheet: false };
    const direct = await createFrameProof(
      project,
      timeline,
      join(root, `scene-sampling-direct-${suffix}`),
      baselineOptions,
    );
    const noOpTimeline = makeSamplingTimeline(timeline, trackId, clipId, {
      schemaVersion: 1,
      temporalSamples: 1,
      shutterDegrees: 0,
      spatialScale: 1,
    });
    const noOp = await createFrameProof(
      project,
      noOpTimeline,
      join(root, `scene-sampling-noop-${suffix}`),
      baselineOptions,
    );
    assert.deepEqual(
      noOp.after.frames.map(({ still }) => still.pixelSha256),
      direct.after.frames.map(({ still }) => still.pixelSha256),
      `No-op sampling must retain direct decoded hashes at ${fps} fps.`,
    );

    const spatialTimeline = makeSamplingTimeline(timeline, trackId, clipId, {
      schemaVersion: 1,
      temporalSamples: 1,
      shutterDegrees: 0,
      spatialScale: 2,
    });
    const spatialOnly = await createFrameProof(
      project,
      spatialTimeline,
      join(root, `scene-sampling-spatial-${suffix}`),
      baselineOptions,
    );
    assert.equal(spatialOnly.after.frames.length, baselineOptions.frames.length);

    const sampling = {
      schemaVersion: 1,
      temporalSamples: 3,
      shutterDegrees: 360,
      spatialScale: 2,
      cutTimesSeconds: [sourceCut],
    };
    const sampledTimeline = makeSamplingTimeline(timeline, trackId, clipId, sampling);
    const enabledTimeline = editTimeline(sampledTimeline, {
      type: 'set-scene-post',
      trackId,
      clipId,
      post: { schemaVersion: 1, depthOfField: { focusDistance: 'camera', aperture: 0.08, maxRadiusPx: 2 } },
    });
    const enabled = await createFrameProof(
      project,
      enabledTimeline,
      join(root, `scene-sampling-enabled-${suffix}`),
      options,
    );
    assert.ok(enabled.after.replay.every(({ matches }) => matches));
    const directPath = join(root, `scene-sampling-direct-${suffix}`, 'after-frame-000005.png');
    const sampledPath = join(root, `scene-sampling-enabled-${suffix}`, 'after-frame-000005.png');
    const directPixels = decodePngRgba(readFileSync(directPath));
    const sampledPixels = decodePngRgba(readFileSync(sampledPath));
    const spatialPixels = decodePngRgba(
      readFileSync(join(root, `scene-sampling-spatial-${suffix}`, 'after-frame-000005.png')),
    );
    const green = (pixels, index) => pixels[index + 1] > 100 && pixels[index + 2] < 160 && pixels[index] < 80;
    const directBar = range(directPixels, 80, 40, 160, green);
    const sampledBar = range(sampledPixels, 80, 40, 160, green);
    assert.ok(directBar && sampledBar, `Expected the moving bar in both renders at ${fps} fps.`);
    assert.ok(directBar[1] - directBar[0] <= 3, `Direct rendering is the sharp negative control at ${fps} fps.`);
    assert.ok(
      sampledBar[1] - sampledBar[0] >= directBar[1] - directBar[0] + 3,
      `Shutter sampling should widen moving-bar coverage at ${fps} fps (${directBar} -> ${sampledBar}).`,
    );
    assert.ok(
      Math.abs(sampledBar[0] + sampledBar[1] - (directBar[0] + directBar[1])) <= 2,
      `Motion sampling should preserve the moving-bar centroid at ${fps} fps.`,
    );
    const corner = (x, y) => [...sampledPixels.slice((y * 320 + x) * 4, (y * 320 + x) * 4 + 4)];
    assert.deepEqual(
      corner(0, 0),
      [...directPixels.slice(0, 4)],
      `Transparent scene edges must preserve the underlay at ${fps} fps.`,
    );
    const pixelAt = (pixels, x, y) => [...pixels.slice((y * 320 + x) * 4, (y * 320 + x) * 4 + 4)];
    const directBlend = pixelAt(directPixels, 240, 155);
    const spatialBlend = pixelAt(spatialPixels, 240, 155);
    const postBlend = pixelAt(sampledPixels, 240, 155);
    assert.ok(
      directBlend[0] > 90 && directBlend[2] < 130 && directBlend[3] === 255,
      `The half-transparent orange mesh should composite over the blue video underlay at ${fps} fps (${directBlend}).`,
    );
    for (const [label, blend] of [
      ['spatial resolve', spatialBlend],
      ['post plus sampling', postBlend],
    ])
      assert.ok(
        blend.slice(0, 3).every((channel, index) => Math.abs(channel - directBlend[index]) <= 3) && blend[3] === 255,
        `${label} must preserve a static semitransparent mesh over video without alpha darkening at ${fps} fps (${directBlend} -> ${blend}).`,
      );

    const diagonalCoverage = (pixels) => {
      let area = 0;
      for (let y = 72; y < 108; y++)
        for (let x = 96; x < 124; x++) {
          const red = pixels[(y * 320 + x) * 4];
          area += Math.max(0, Math.min(1, (red - 36) / (255 - 36)));
        }
      return area;
    };
    const scalePixelsPerUnit = 180 / (2 * Math.tan(Math.PI / 8) * 5.8);
    const expectedDiagonalCoverage = 0.018 * scalePixelsPerUnit ** 2;
    const directEdgeError = Math.abs(diagonalCoverage(directPixels) - expectedDiagonalCoverage);
    const spatialEdgeError = Math.abs(diagonalCoverage(spatialPixels) - expectedDiagonalCoverage);
    assert.ok(
      spatialEdgeError < directEdgeError,
      `Spatial-only 2× resolve should improve decoded thin-diagonal area coverage at ${fps} fps (expected ${expectedDiagonalCoverage.toFixed(2)} px²; errors ${directEdgeError.toFixed(2)} -> ${spatialEdgeError.toFixed(2)} px²).`,
    );

    const readCutPatch = (frame) => {
      const pixels = decodePngRgba(
        readFileSync(
          join(root, `scene-sampling-enabled-${suffix}`, `after-frame-${String(frame).padStart(6, '0')}.png`),
        ),
      );
      let red = 0;
      let blue = 0;
      for (let y = 60; y < 120; y++)
        for (let x = 110; x < 210; x++) {
          const index = (y * 320 + x) * 4;
          if (pixels[index] > 180 && pixels[index + 2] < 80) red++;
          if (pixels[index + 2] > 180 && pixels[index] < 80) blue++;
        }
      return { red, blue };
    };
    assert.ok(
      readCutPatch(7).red > 100 && readCutPatch(7).blue === 0,
      `Pre-cut exposure must not leak incoming pixels at ${fps} fps.`,
    );
    assert.ok(
      readCutPatch(8).blue > 100 && readCutPatch(8).red === 0,
      `Cut frame must contain only incoming pixels at ${fps} fps.`,
    );

    const missingCut = { ...sampling, cutTimesSeconds: [] };
    const missingCutTimeline = makeSamplingTimeline(timeline, trackId, clipId, missingCut);
    await createFrameProof(project, missingCutTimeline, join(root, `scene-sampling-missing-cut-${suffix}`), {
      ...baselineOptions,
      frames: [8],
    });
    const unbounded = decodePngRgba(
      readFileSync(join(root, `scene-sampling-missing-cut-${suffix}`, 'after-frame-000008.png')),
    );
    const leaked = (() => {
      let red = 0;
      let blue = 0;
      for (let y = 60; y < 120; y++)
        for (let x = 110; x < 210; x++) {
          const index = (y * 320 + x) * 4;
          if (unbounded[index] > 80 && unbounded[index + 2] > 100) red++;
          if (unbounded[index + 2] > 180 && unbounded[index] < 80) blue++;
        }
      return { red, blue };
    })();
    assert.ok(leaked.red > 0 && leaked.blue > 0, `An omitted internal cut must show a mixed frame at ${fps} fps.`);

    const observation = await sampleSceneFrames(project, enabledTimeline, {
      trackId,
      clipId,
      projectFrames: [5],
      landmarks: [{ id: 'bar', object: 'sampling-bar', point: [0, 0, 0] }],
      trustedSceneDigests,
    });
    assert.equal(
      observation.samples.length,
      1,
      'Sampling must publish only one nominal geometry observation per output frame.',
    );
  }
}
