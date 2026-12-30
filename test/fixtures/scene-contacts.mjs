import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  createFrameProof,
  createProjectTimeline,
  createScene3d,
  createVideoProject,
  inspectScene3d,
} from '../../src/index.mjs';
import { frameRateNumber } from '../../src/media/frame-rate.mjs';
import { frameToSeconds } from '../../src/media/frame-time.mjs';
import { sampleSceneContacts } from '../../src/qa/scene-contact-sampling.mjs';
import { evaluateSceneContacts } from '../../src/qa/scene-contacts.mjs';

const source = `
export function createScene({ THREE, scene, camera, parameters }) {
  const foot = new THREE.Group(); foot.name = 'foot'; foot.position.set(0, -0.5, 0); scene.add(foot);
  const heel = new THREE.Mesh(new THREE.SphereGeometry(0.035, 12, 8), new THREE.MeshBasicMaterial({ color: 0xffee22 }));
  heel.name = 'heel'; heel.position.x = -0.1; foot.add(heel);
  const toe = new THREE.Mesh(new THREE.SphereGeometry(0.035, 12, 8), new THREE.MeshBasicMaterial({ color: 0xffee22 }));
  toe.name = 'toe'; toe.position.x = 0.1; foot.add(toe);
  const handle = new THREE.Group(); handle.name = 'handle'; scene.add(handle);
  const handleMesh = new THREE.Mesh(new THREE.TorusGeometry(0.08, 0.018, 8, 20), new THREE.MeshBasicMaterial({ color: 0x22ddff }));
  handle.add(handleMesh);
  const palm = new THREE.Group(); palm.name = 'palm'; scene.add(palm);
  const palmMesh = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.07, 0.04), new THREE.MeshBasicMaterial({ color: 0xff8844 }));
  palm.add(palmMesh);
  let duplicate;
  if (parameters.fault === 'ambiguous' || parameters.fault === 'combined') {
    duplicate = new THREE.Group(); duplicate.name = parameters.fault === 'combined' ? 'other' : 'heel'; scene.add(duplicate);
  }
  if (parameters.fault === 'blocker' || parameters.fault === 'combined') {
    const blocker = new THREE.Mesh(new THREE.BoxGeometry(1, 0.7, 0.1), new THREE.MeshBasicMaterial({ color: 0x888888 }));
    blocker.name = 'opaque-blocker'; blocker.position.set(0, -0.4, 2); scene.add(blocker);
  }
  return {
    renderAt(time) {
      const frame = Math.round(time * parameters.fps);
      if (parameters.fault === 'combined' && duplicate) duplicate.name = frame === 11 ? 'heel' : 'other';
      camera.position.set(time * 0.1, 0, 4); camera.lookAt(time * 0.1, 0, 0);
      const x = 0.4 + time * 0.08;
      handle.position.set(x, 0.2, 0);
      palm.position.set(x, 0.2, 0);
      palm.rotation.z = parameters.fault === 'rotate' && frame === 11 ? Math.PI / 2 : 0;
      if (parameters.fault === 'miss' && frame === 12) palm.position.x += 0.1;
      foot.position.x = parameters.fault === 'foot' && frame === 9 ? 0.1 : 0;
      foot.visible = !(parameters.fault === 'hidden' && frame === 9) && !(parameters.fault === 'combined' && frame === 9);
      foot.position.z = (parameters.fault === 'behind' && frame === 9) || (parameters.fault === 'combined' && frame === 10) ? 5 : 0;
      palm.scale.x = parameters.fault === 'mirror' || parameters.fault === 'combined' ? -1 : 1;
    },
    dispose() { scene.clear(); }
  };
}
`;

export function makeSceneContactsFixture(root, fps, fault = 'none') {
  const frameRate = frameRateNumber(fps);
  const durationSeconds = frameToSeconds(16, fps);
  const project = createVideoProject(root, `scene-contacts-${String(fps).replace('/', '-')}`, {
    width: 320,
    height: 180,
    fps,
    durationSeconds,
  });
  const created = createScene3d(project, 'contact-fixture');
  writeFileSync(join(project, created.entry), source);
  const descriptorPath = join(project, created.source);
  const descriptor = JSON.parse(readFileSync(descriptorPath, 'utf8'));
  descriptor.parameters = {
    fps: { type: 'number', default: frameRate, min: 1, max: 60 },
    fault: { type: 'string', default: 'none', maxLength: 16 },
  };
  writeFileSync(descriptorPath, `${JSON.stringify(descriptor, null, 2)}\n`);
  const timeline = createProjectTimeline(project);
  const clip = {
    id: 'contact-shot',
    timelineStart: frameToSeconds(2, fps),
    durationSeconds: frameToSeconds(12, fps),
    compositionTimeOffsetSeconds: frameToSeconds(3, fps),
    scene3d: { source: created.source, parameters: { fps: frameRate, fault } },
  };
  timeline.tracks.find(({ id }) => id === 'overlay-main').clips.push(clip);
  return { project, timeline, created, frameRate };
}

export function sceneContactRequest() {
  return {
    schemaVersion: 1,
    trackId: 'overlay-main',
    clipId: 'contact-shot',
    landmarks: [
      { id: 'heel', object: 'heel', point: [0, 0, 0] },
      { id: 'toe', object: 'toe', point: [0, 0, 0] },
      { id: 'palm', object: 'palm', point: [0, 0, 0] },
      { id: 'grip', object: 'handle', point: [0, 0, 0] },
    ],
    contacts: [
      {
        id: 'left-plant',
        startFrame: 4,
        endFrameExclusive: 12,
        points: ['heel', 'toe'],
        maxWorldError: 0.01,
        maxDriftPx: 2,
        requireInFrame: true,
      },
      {
        id: 'right-grip',
        startFrame: 4,
        endFrameExclusive: 12,
        points: ['palm'],
        target: 'grip',
        expectedRelativeQuaternion: [0, 0, 0, 1],
        maxAngleDegrees: 5,
        maxWorldError: 0.01,
        maxDriftPx: 2,
        requireInFrame: true,
      },
    ],
  };
}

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

function decodedYellowCentroid(path) {
  const decoded = spawnSync(
    'ffmpeg',
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      path,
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
    if (red > 200 && green > 160 && blue < 100 && alpha > 200) {
      x += (offset / 4) % 320;
      y += Math.floor(offset / 4 / 320);
      count++;
    }
  }
  assert(count > 0, 'Decoded fixture contains the bright yellow heel/toe marker');
  return [x / count, y / count];
}

/** Original, primitive-only native WebGL good/bad fixture used by render-smoke. */
export async function renderSceneContactsSmoke(root) {
  const browser = process.env.HYPERFRAMES_BROWSER_PATH || process.env.PRODUCER_HEADLESS_SHELL_PATH;
  assert(browser, 'Set an explicit HyperFrames Chromium path for scene contact smoke.');
  const projectRoot = join(root, 'scene-contacts');
  mkdirSync(projectRoot, { recursive: true });
  const good = makeSceneContactsFixture(join(projectRoot, 'good-30'), 30);
  const request = sceneContactRequest();
  const digest = inspectScene3d(good.project, 'contact-fixture').sourceDigest;
  const goodOutput = join(root, 'scene-contacts-good-proof');
  const goodProof = await createFrameProof(good.project, good.timeline, goodOutput, {
    frames: [4, 8, 10, 11, 12],
    replayFrames: [11, 8, 4, 8],
    contactSheet: true,
    trustedSceneDigests: [digest],
    sceneContacts: request,
  });
  assert.equal(goodProof.passed, true, JSON.stringify(goodProof.after.sceneContacts));
  assert.equal(goodProof.after.sceneContacts.contacts[0].checkedFrames, 8);
  assert.equal(goodProof.after.sceneContacts.contacts[1].checkedFrames, 8);
  assert(goodProof.after.sceneContacts.contacts.every(({ passed }) => passed === true));
  assert(goodProof.after.replay.every(({ matches }) => matches));
  assert.deepEqual(
    goodProof.after.sceneContacts.geometryReplays,
    [11, 8, 4, 8].map((projectFrame) => ({ projectFrame, matches: true })),
  );
  assert(
    goodProof.after.sceneContacts.decodedFrameProofs.every(({ replay }) => replay.every(({ matches }) => matches)),
  );
  const frameFour = goodProof.after.frames.find(({ projectFrame }) => projectFrame === 4);
  const cameraFour = goodProof.after.sceneContacts.cameraSamples.find(({ projectFrame }) => projectFrame === 4);
  const projectedFeetCenter = projectPoint([0, -0.5, 0], cameraFour);
  const decodedFeetCenter = decodedYellowCentroid(join(goodOutput, frameFour.still.file));
  assert(
    Math.hypot(decodedFeetCenter[0] - projectedFeetCenter[0], decodedFeetCenter[1] - projectedFeetCenter[1]) <= 1.5,
    `Decoded marker centroid ${decodedFeetCenter} differs from projection ${projectedFeetCenter}`,
  );

  const bad = makeSceneContactsFixture(join(projectRoot, 'bad-30'), 30, 'foot');
  const badDigest = inspectScene3d(bad.project, 'contact-fixture').sourceDigest;
  const badRequest = sceneContactRequest();
  const badOutput = join(root, 'scene-contacts-bad-proof');
  const timelinePath = join(root, 'scene-contacts-bad-timeline.json');
  const optionsPath = join(root, 'scene-contacts-bad-options.json');
  writeFileSync(timelinePath, JSON.stringify(bad.timeline));
  writeFileSync(
    optionsPath,
    JSON.stringify({
      frames: [4, 8, 10, 11, 12],
      trustedSceneDigests: [badDigest],
      sceneContacts: badRequest,
    }),
  );
  const cli = new URL('../../src/cli.mjs', import.meta.url).pathname;
  const cliCommand = spawnSync(
    process.execPath,
    [cli, 'qa', 'proof', bad.project, timelinePath, badOutput, optionsPath],
    {
      encoding: 'utf8',
      timeout: 180_000,
    },
  );
  assert.equal(cliCommand.status, 1, cliCommand.stderr || cliCommand.stdout);
  assert(
    existsSync(join(badOutput, 'manifest.json')),
    `CLI did not retain proof evidence: ${cliCommand.stderr}\n${cliCommand.stdout}`,
  );
  const badProof = JSON.parse(readFileSync(join(badOutput, 'manifest.json'), 'utf8'));
  const plant = badProof.after.sceneContacts.contacts.find(({ id }) => id === 'left-plant');
  assert.equal(plant.passed, false);
  assert.equal(plant.firstFailure.projectFrame, 8);
  assert(Math.abs(plant.worstWorldError.value - 0.1) < 1e-8);
  assert(Math.abs(plant.worstDrift.value - 5.43) < 0.15);
  assert.equal(badProof.after.sceneContacts.contacts.find(({ id }) => id === 'right-grip').passed, true);

  const diagnostic = makeSceneContactsFixture(join(projectRoot, 'diagnostic-30'), 30, 'combined');
  const diagnosticRequest = sceneContactRequest();
  diagnosticRequest.blockers = ['opaque-blocker'];
  diagnosticRequest.contacts = [
    {
      id: 'hidden',
      startFrame: 8,
      endFrameExclusive: 9,
      points: ['heel'],
      target: 'grip',
      maxWorldError: 1,
      maxDriftPx: 100,
      requireInFrame: true,
    },
    {
      id: 'behind',
      startFrame: 9,
      endFrameExclusive: 10,
      points: ['heel'],
      target: 'grip',
      maxWorldError: 1,
      maxDriftPx: 100,
      requireInFrame: true,
    },
    {
      id: 'ambiguous',
      startFrame: 10,
      endFrameExclusive: 11,
      points: ['heel'],
      target: 'grip',
      maxWorldError: 1,
      maxDriftPx: 100,
      requireInFrame: true,
    },
    {
      id: 'occluded',
      startFrame: 11,
      endFrameExclusive: 12,
      points: ['heel'],
      target: 'grip',
      maxWorldError: 1,
      maxDriftPx: 100,
      requireInFrame: true,
    },
    {
      id: 'mirrored-grip',
      startFrame: 4,
      endFrameExclusive: 12,
      points: ['palm'],
      target: 'grip',
      expectedRelativeQuaternion: [0, 0, 0, 1],
      maxAngleDegrees: 5,
      maxWorldError: 0.01,
      maxDriftPx: 2,
      requireInFrame: true,
    },
  ];
  const diagnosticSamples = await sampleSceneContacts(
    diagnostic.project,
    diagnostic.timeline,
    diagnosticRequest,
    [inspectScene3d(diagnostic.project, 'contact-fixture').sourceDigest],
    AbortSignal.timeout(90_000),
  );
  const diagnosticReport = evaluateSceneContacts(diagnosticRequest, diagnosticSamples.samples, {
    width: 320,
    height: 180,
  });
  assert.deepEqual(
    diagnosticReport.contacts.map((contact) => [contact.id, contact.passed, contact.frames[0].reason]),
    [
      ['hidden', null, 'hidden-ancestor'],
      ['behind', null, 'behind-camera'],
      ['ambiguous', null, 'ambiguous-object'],
      ['occluded', null, 'occluded-by-declared-blocker'],
      ['mirrored-grip', null, 'mirrored-basis'],
    ],
  );

  for (const fps of [30, '30000/1001']) {
    const rational = makeSceneContactsFixture(join(projectRoot, `timing-${String(fps).replace('/', '-')}`), fps);
    const { samples: observations } = await sampleSceneContacts(
      rational.project,
      rational.timeline,
      sceneContactRequest(),
      [inspectScene3d(rational.project, 'contact-fixture').sourceDigest],
      AbortSignal.timeout(90_000),
    );
    assert.equal(observations.length, 8);
    assert.equal(observations[0].projectFrame, 4);
    assert(Math.abs(observations[0].sourceTimeSeconds - frameToSeconds(5, fps)) < 1e-6);
  }
  console.log(
    'Scene contact smoke passed (world holds, moving-camera compensation, grip orientation, CLI failure, replay parity, 30 and 30000/1001 fps).',
  );
}
