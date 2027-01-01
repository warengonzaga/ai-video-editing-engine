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

const cli = fileURLToPath(new URL('../../src/cli.mjs', import.meta.url));

const source = `
export function createScene({ THREE, scene, parameters }) {
  if (parameters.fault === 'overlay') {
    const cover = new THREE.Mesh(new THREE.PlaneGeometry(2.2, 2.2), new THREE.MeshBasicMaterial({ color: 0x07111f }));
    cover.position.z = 2; scene.add(cover);
    return { renderAt() {}, dispose() { scene.clear(); } };
  }
  const background = new THREE.Mesh(new THREE.PlaneGeometry(20, 20), new THREE.MeshBasicMaterial({ color: 0x07111f }));
  background.position.z = -1; scene.add(background);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.68, 32, 24), new THREE.MeshBasicMaterial({ color: 0x00c8e8 }));
  head.name = 'headCenter'; head.position.y = 0.05; head.scale.x = parameters.fault === 'wide' ? 1.5 : 1; scene.add(head);
  const rim = new THREE.Mesh(new THREE.SphereGeometry(0.15, 12, 8), new THREE.MeshBasicMaterial({ color: parameters.fault === 'dim' ? 0x074050 : 0xffffc0 }));
  rim.name = 'rimSample'; rim.position.set(-0.42, 0.48, 0.44); scene.add(rim);
  const cheek = new THREE.Mesh(new THREE.SphereGeometry(0.06, 12, 8), new THREE.MeshBasicMaterial({ color: 0x15506a }));
  cheek.name = 'cheekSample'; cheek.position.set(0.35, -0.12, 0.62); scene.add(cheek);
  const occluder = new THREE.Mesh(new THREE.PlaneGeometry(0.55, 0.7), new THREE.MeshBasicMaterial({ color: 0x07111f }));
  occluder.position.z = 0.2; scene.add(occluder);
  return { renderAt(time) { const projectFrame = Math.round(time * parameters.fps) - 1; occluder.visible = parameters.fault === 'occluded' && projectFrame === 12; if (parameters.fault === 'offscreen') head.position.x = 1.7; }, dispose() { scene.clear(); } };
}
`;

function request() {
  return {
    schemaVersion: 1,
    trackId: 'overlay-main',
    clipId: 'portrait-shot',
    landmarks: [
      { id: 'head', object: 'headCenter', point: [0, 0, 0] },
      { id: 'rim', object: 'rimSample', point: [0, 0, 0] },
      { id: 'cheek', object: 'cheekSample', point: [0, 0, 0] },
    ],
    regions: [
      {
        id: 'face',
        anchor: 'head',
        widthPx: 100,
        heightPx: 100,
        mask: { minRGB: [0, 130, 160], maxRGB: [20, 230, 255] },
        minPixels: 900,
      },
      { id: 'edge', anchor: 'rim', widthPx: 15, heightPx: 15 },
      { id: 'skin', anchor: 'cheek', widthPx: 15, heightPx: 15 },
    ],
    checks: [
      { id: 'visible-face', type: 'visibility', region: 'face', minPixels: 900 },
      { id: 'head-shape', type: 'aspect-ratio', region: 'face', min: 0.82, max: 1.15 },
      {
        id: 'subject-in-frame',
        type: 'framing',
        region: 'face',
        inside: { unit: 'fraction', x: 0.1, y: 0.08, width: 0.8, height: 0.84 },
      },
      { id: 'rim-light', type: 'luminance-ratio', region: 'edge', reference: 'skin', min: 1.2 },
    ],
  };
}

export async function renderSceneSubjectsSmoke(root) {
  for (const fps of [30, '30000/1001']) {
    const suffix = String(fps).replace('/', '-');
    const project = createVideoProject(root, `scene-subjects-${suffix}`, {
      width: 320,
      height: 180,
      fps,
      durationSeconds: frameToSeconds(24, fps),
    });
    const created = createScene3d(project, 'subject-portrait');
    const descriptorPath = join(project, created.source);
    const descriptor = JSON.parse(readFileSync(descriptorPath, 'utf8'));
    descriptor.controls = [
      { id: 'camera', kind: 'camera', defaults: { position: [0, 0, 4], lookAt: [0, 0, 0], fov: 45 } },
    ];
    descriptor.parameters = {
      fps: { type: 'number', default: typeof fps === 'number' ? fps : 30000 / 1001, min: 1, max: 60 },
      fault: { type: 'string', default: 'none', maxLength: 16 },
    };
    writeFileSync(descriptorPath, `${JSON.stringify(descriptor, null, 2)}\n`);
    writeFileSync(join(project, created.entry), source);
    const timeline = createProjectTimeline(project);
    timeline.tracks
      .find(({ id }) => id === 'overlay-main')
      .clips.push({
        id: 'portrait-shot',
        timelineStart: frameToSeconds(2, fps),
        durationSeconds: frameToSeconds(20, fps),
        compositionTimeOffsetSeconds: frameToSeconds(3, fps),
        scene3d: {
          source: created.source,
          parameters: { fps: typeof fps === 'number' ? fps : 30000 / 1001, fault: 'none' },
        },
      });
    const trustedSceneDigests = [inspectScene3d(project, 'subject-portrait').sourceDigest];
    const proof = async (fault, name, expected, addOverlay = false) => {
      const changed = structuredClone(timeline);
      changed.tracks.find(({ id }) => id === 'overlay-main').clips[0].scene3d.parameters.fault = fault;
      if (addOverlay) {
        const order = Math.max(...changed.tracks.map((track) => track.order)) + 1;
        changed.tracks.push({
          id: 'subject-cover',
          order,
          kind: 'overlay',
          clips: [
            {
              id: 'cover-occurrence',
              timelineStart: frameToSeconds(2, fps),
              durationSeconds: frameToSeconds(20, fps),
              scene3d: {
                source: created.source,
                parameters: { fps: typeof fps === 'number' ? fps : 30000 / 1001, fault: 'overlay' },
              },
            },
          ],
        });
      }
      const output = join(root, `${name}-${suffix}`);
      const options = {
        frames: [4, 8, 12, 16],
        replayFrames: fault === 'none' && !addOverlay ? [16, 8, 4, 8] : [],
        contactSheet: true,
        trustedSceneDigests,
        sceneSubjects: request(),
      };
      let manifest;
      if (fps === 30 && fault === 'none' && !addOverlay) {
        const timelinePath = join(root, 'subjects-timeline.json');
        const optionsPath = join(root, 'subjects-options.json');
        writeFileSync(timelinePath, `${JSON.stringify(changed, null, 2)}\n`);
        writeFileSync(optionsPath, `${JSON.stringify(options, null, 2)}\n`);
        const command = spawnSync(process.execPath, [cli, 'qa', 'proof', project, timelinePath, output, optionsPath], {
          encoding: 'utf8',
          timeout: 180_000,
        });
        assert.equal(command.status, 0, command.stderr || command.stdout);
        manifest = JSON.parse(command.stdout);
      } else manifest = await createFrameProof(project, changed, output, options);
      assert.equal(manifest.passed, expected, JSON.stringify(manifest.after.sceneSubjects.checks));
      assert.match(manifest.after.sceneSubjects.evidenceSha256, /^[a-f0-9]{64}$/);
      assert.equal(manifest.after.sceneSubjects.decodedFrameProofs.length, 4);
      assert(manifest.after.replay.every(({ matches }) => matches));
      return manifest.after.sceneSubjects;
    };
    const good = await proof('none', 'subjects-good', true);
    assert.equal(good.frames.flatMap(({ checks }) => checks).find(({ id }) => id === 'rim-light').passed, true);
    if (fps === 30) {
      const covered = await proof('none', 'subjects-covered', false, true);
      assert(covered.frames.some(({ checks }) => checks.some(({ id, passed }) => id === 'visible-face' && !passed)));
      const goodStill = readFileSync(join(root, `subjects-good-${suffix}`, 'after-frame-000004.png'));
      const coveredStill = readFileSync(join(root, `subjects-covered-${suffix}`, 'after-frame-000004.png'));
      assert.notDeepEqual(goodStill, coveredStill, 'A final composited overlay changes measured decoded pixels');
      assert.deepEqual(covered.cameraSamples, good.cameraSamples, 'The selected occurrence geometry stays unchanged');
      const wide = await proof('wide', 'subjects-wide', false);
      assert(wide.frames.some(({ checks }) => checks.some(({ id, passed }) => id === 'head-shape' && !passed)));
      const dim = await proof('dim', 'subjects-dim', false);
      assert(dim.frames.some(({ checks }) => checks.some(({ id, passed }) => id === 'rim-light' && !passed)));
      const stale = await createFrameProof(project, timeline, join(root, 'subjects-stale'), {
        frames: [4, 8, 12, 16],
        trustedSceneDigests,
        sceneSubjects: { ...request(), expectedEvidenceSha256: '0'.repeat(64) },
      });
      assert.equal(stale.after.sceneSubjects.evidenceGuard.passed, false);
      assert.equal(stale.passed, false);
    }
  }
}
