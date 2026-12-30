import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  createFrameProof,
  createProjectTimeline,
  createScene3d,
  createVideoProject,
  inspectScene3d,
} from '../../src/index.mjs';
import { frameToSeconds } from '../../src/media/frame-time.mjs';

const entry = `
export function createScene({ THREE, scene, camera, rig }) {
  camera.position.set(0, 0, 4);
  camera.lookAt(0, 0, 0);
  const material = new THREE.MeshBasicMaterial({ color: rig.materials.jacket });
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.8, 0.2), material);
  rig.attach('arm', mesh);
  return { renderAt() {}, dispose() { material.dispose(); } };
}
`;

function colorPixels(path, color) {
  const decoded = spawnSync(
    'ffmpeg',
    ['-hide_banner', '-loglevel', 'error', '-i', path, '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1'],
    {
      encoding: null,
      maxBuffer: 2_000_000,
    },
  );
  assert.equal(decoded.status, 0, decoded.stderr?.toString());
  let count = 0;
  for (let index = 0; index < decoded.stdout.length; index += 4) {
    const [red, green, blue, alpha] = decoded.stdout.subarray(index, index + 4);
    if (alpha > 200 && color(red, green, blue)) count++;
  }
  return count;
}

export async function renderSceneRigSmoke(root, fps = 30) {
  const suffix = String(fps).replace('/', '-');
  const project = createVideoProject(root, `scene-rig-smoke-${suffix}`, {
    width: 320,
    height: 180,
    fps,
    durationSeconds: frameToSeconds(24, fps),
  });
  const created = createScene3d(project, 'courier');
  writeFileSync(join(project, created.entry), entry);
  writeFileSync(
    join(project, 'scenes/courier/character.rig.json'),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        id: 'courier',
        joints: [
          { id: 'root', parent: null, offset: [0, 0, 0], restQuaternion: [0, 0, 0, 1] },
          { id: 'arm', parent: 'root', offset: [0.4, 0, 0], restQuaternion: [0, 0, 0, 1] },
        ],
        landmarks: [{ id: 'wrist', joint: 'arm', point: [0.4, 0, 0] }],
        materialSlots: ['jacket'],
        appearances: [
          { id: 'copper', materials: { jacket: '#e53935' } },
          { id: 'indigo', materials: { jacket: '#3949ab' } },
        ],
        expressions: [],
      },
      null,
      2,
    )}\n`,
  );
  const descriptorPath = join(project, created.source);
  const descriptor = JSON.parse(readFileSync(descriptorPath, 'utf8'));
  descriptor.rig = 'character.rig.json';
  descriptor.parameters = { appearance: { type: 'string', default: 'copper', maxLength: 64 } };
  descriptor.controls = [
    { id: 'root', kind: 'object', defaults: { quaternion: [0, 0, 0, 1] } },
    { id: 'arm', kind: 'object', defaults: { quaternion: [0, 0, 0, 1] } },
  ];
  writeFileSync(descriptorPath, `${JSON.stringify(descriptor, null, 2)}\n`);
  const timeline = createProjectTimeline(project);
  const track = timeline.tracks.find(({ id }) => id === 'overlay-main');
  track.clips.push(
    {
      id: 'copper-shot',
      timelineStart: 0,
      durationSeconds: frameToSeconds(8, fps),
      scene3d: { source: created.source, parameters: { appearance: 'copper' } },
    },
    {
      id: 'indigo-shot',
      timelineStart: frameToSeconds(12, fps),
      durationSeconds: frameToSeconds(8, fps),
      scene3d: { source: created.source, parameters: { appearance: 'indigo' } },
    },
  );
  const proof = await createFrameProof(project, timeline, join(root, `scene-rig-proof-${suffix}`), {
    frames: [2, 14],
    contactSheet: true,
    trustedSceneDigests: [inspectScene3d(project, 'courier').sourceDigest],
  });
  assert.equal(proof.passed, true, JSON.stringify(proof));
  const [copper, indigo] = proof.after.frames.map(({ still }) => join(root, `scene-rig-proof-${suffix}`, still.file));
  const redPixels = colorPixels(copper, (red, green, blue) => red > green * 1.6 && red > blue * 1.6);
  const bluePixels = colorPixels(indigo, (red, green, blue) => blue > red * 1.3 && blue > green * 1.2);
  assert.ok(redPixels > 100, `Copper appearance rendered ${redPixels} red pixels.`);
  assert.ok(bluePixels > 100, `Indigo appearance rendered ${bluePixels} blue pixels.`);
  assert.ok(proof.after.contactSheet);
}
