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
  const upperGeometry = new THREE.BoxGeometry(0.4, 0.12, 0.12);
  const upperArm = new THREE.Mesh(upperGeometry, material);
  upperArm.position.x = 0.2;
  rig.attach('arm', upperArm);
  const palmGeometry = new THREE.BoxGeometry(0.16, 0.12, 0.18);
  const palm = new THREE.Mesh(palmGeometry, material);
  rig.attach('hand', palm);
  const gripMaterial = new THREE.MeshBasicMaterial({ color: '#ffc107' });
  const handleGeometry = new THREE.BoxGeometry(0.12, 0.12, 0.12);
  const handle = new THREE.Mesh(handleGeometry, gripMaterial);
  handle.name = 'handle';
  handle.position.set(0.8, 0, 0);
  scene.add(handle);
  return {
    renderAt() {},
    dispose() {
      upperGeometry.dispose();
      palmGeometry.dispose();
      handleGeometry.dispose();
      material.dispose();
      gripMaterial.dispose();
    },
  };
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
          { id: 'hand', parent: 'arm', offset: [0.4, 0, 0], restQuaternion: [0, 0, 0, 1] },
        ],
        landmarks: [{ id: 'wrist', joint: 'hand', point: [0, 0, 0] }],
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
    { id: 'hand', kind: 'object', defaults: { quaternion: [0, 0, 0, 1] } },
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

  const contactOptions = (clipId, startFrame, endFrameExclusive, gripPoint = [0, 0, 0]) => ({
    frames: [clipId === 'copper-shot' ? 2 : 14],
    trustedSceneDigests: [inspectScene3d(project, 'courier').sourceDigest],
    sceneContacts: {
      schemaVersion: 1,
      trackId: 'overlay-main',
      clipId,
      landmarks: [
        { id: 'wrist', object: 'wrist', point: [0, 0, 0] },
        { id: 'grip', object: 'handle', point: gripPoint },
      ],
      contacts: [
        {
          id: 'neutral-grip',
          startFrame,
          endFrameExclusive,
          points: ['wrist'],
          target: 'grip',
          expectedRelativeQuaternion: [0, 0, 0, 1],
          maxAngleDegrees: 0.1,
          maxWorldError: 1e-5,
          maxDriftPx: 0.1,
          requireInFrame: true,
        },
      ],
    },
  });
  const copperContact = await createFrameProof(
    project,
    timeline,
    join(root, `scene-rig-copper-contact-${suffix}`),
    contactOptions('copper-shot', 0, 8),
  );
  const indigoContact = await createFrameProof(
    project,
    timeline,
    join(root, `scene-rig-indigo-contact-${suffix}`),
    contactOptions('indigo-shot', 12, 20),
  );
  assert.equal(copperContact.passed, true, JSON.stringify(copperContact.after.sceneContacts));
  assert.equal(indigoContact.passed, true, JSON.stringify(indigoContact.after.sceneContacts));
  for (const report of [copperContact.after.sceneContacts, indigoContact.after.sceneContacts]) {
    assert.equal(report.contacts[0].checkedFrames, 8);
    assert.equal(report.contacts[0].worstWorldError.value, 0);
    assert.equal(report.contacts[0].worstAngle.value, 0);
  }
  const badContact = await createFrameProof(
    project,
    timeline,
    join(root, `scene-rig-bad-contact-${suffix}`),
    contactOptions('indigo-shot', 12, 20, [0.1, 0, 0]),
  );
  assert.equal(badContact.passed, false);
  assert.equal(badContact.after.sceneContacts.contacts[0].firstFailure.reason, 'world-error');
}
