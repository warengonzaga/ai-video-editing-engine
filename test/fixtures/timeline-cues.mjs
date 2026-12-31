import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  applyTimelineReviewPlan,
  createFrameProof,
  createProjectTimeline,
  createScene3d,
  createVideoProject,
  editTimelineFile,
  inspectScene3d,
  planTimelineCues,
  registerMediaAsset,
  renderTimelineAsync,
  resolveTimelineCues,
} from '../../src/index.mjs';
import { frameToSeconds } from '../../src/media/frame-time.mjs';

const pose = (x) => ({ position: [x, 0, 4], lookAt: [x, 0, 0], fov: 45, focusDistance: 4, rollDegrees: 0 });
const entry = `
export function createScene({ THREE, scene, bindControl }) {
  const portal = new THREE.Mesh(new THREE.PlaneGeometry(1.4, 1.5), new THREE.MeshBasicMaterial({ color: 0x284c66 }));
  portal.position.z = 0;
  scene.add(portal);
  const jamb = new THREE.Mesh(new THREE.BoxGeometry(0.12, 1.65, 0.08), new THREE.MeshBasicMaterial({ color: 0xf1c06a }));
  jamb.position.set(-0.62, 0, 0.12);
  scene.add(jamb);
  const hand = new THREE.Group();
  hand.position.set(0.45, -0.4, 0.24);
  scene.add(hand);
  bindControl('hand', hand);
  const arm = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.08, 0.1), new THREE.MeshBasicMaterial({ color: 0x9d5d47 }));
  arm.position.x = -0.24;
  hand.add(arm);
  const palm = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.14, 0.12), new THREE.MeshBasicMaterial({ color: 0xe1a37e }));
  palm.position.x = -0.54;
  hand.add(palm);
  return {
    renderAt() {},
    dispose() {
      for (const object of [portal, jamb, arm, palm]) {
        object.geometry.dispose();
        object.material.dispose();
      }
    },
  };
}
`;

function makePulseWav() {
  const sampleRate = 48_000;
  const durationSeconds = 1.5;
  const samples = Math.round(sampleRate * durationSeconds);
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + samples * 2, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(samples * 2, 40);
  for (let index = 0; index < samples; index++) {
    const time = index / sampleRate;
    const active = time >= 0.667 && time < 0.72;
    const sample = active ? Math.sin(2 * Math.PI * 880 * (time - 0.667)) * 0.48 : 0;
    wav.writeInt16LE(Math.round(sample * 32767), 44 + index * 2);
  }
  return wav;
}

function readTimeline(projectPath) {
  return JSON.parse(readFileSync(join(projectPath, 'timeline.json'), 'utf8'));
}

function decodedPulseStart(outputPath) {
  const decoded = spawnSync(
    'ffmpeg',
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      outputPath,
      '-map',
      '0:a:0',
      '-vn',
      '-ac',
      '1',
      '-ar',
      '48000',
      '-f',
      'f32le',
      'pipe:1',
    ],
    { encoding: null, maxBuffer: 32 * 1024 * 1024 },
  );
  assert.equal(decoded.status, 0, decoded.stderr?.toString());
  for (let index = 0; index < decoded.stdout.length / 4; index++)
    if (Math.abs(decoded.stdout.readFloatLE(index * 4)) > 0.05) return index / 48_000;
  throw new Error('Decoded mixed preview contained no audible pulse.');
}

export async function renderTimelineCuesSmoke(root) {
  for (const fps of [30, '30000/1001']) {
    const suffix = String(fps).replace('/', '-');
    const workspace = mkdtempSync(join(root, `timeline-cues-${suffix}-`));
    try {
      const projectPath = createVideoProject(workspace, `doorway-${suffix}`, {
        width: 320,
        height: 180,
        fps,
        durationSeconds: frameToSeconds(60, fps),
      });
      const pulsePath = join(workspace, 'original-local-pulse.wav');
      writeFileSync(pulsePath, makePulseWav());
      registerMediaAsset(projectPath, pulsePath, { id: 'pulse' });
      const created = createScene3d(projectPath, 'doorway');
      const descriptor = {
        ...created.descriptor,
        controls: [
          { id: 'camera', kind: 'camera', defaults: { path: pose(0) } },
          { id: 'hand', kind: 'object', defaults: { quaternion: [0, 0, 0, 1] } },
        ],
      };
      writeFileSync(join(projectPath, created.source), `${JSON.stringify(descriptor, null, 2)}\n`);
      writeFileSync(join(projectPath, created.entry), entry);
      const sceneDigest = inspectScene3d(projectPath, 'doorway').sourceDigest;
      const timeline = createProjectTimeline(projectPath);
      const shotStart = frameToSeconds(2, fps);
      const shotDuration = frameToSeconds(58, fps);
      timeline.tracks
        .find(({ id }) => id === 'overlay-main')
        .clips.push({
          id: 'hallway',
          timelineStart: shotStart,
          durationSeconds: shotDuration,
          compositionTimeOffsetSeconds: frameToSeconds(3, fps),
          scene3d: {
            source: created.source,
            keyframes: {
              camera: {
                path: [
                  { time: 0, value: pose(0) },
                  { time: frameToSeconds(12, fps), value: pose(0.5) },
                  { time: frameToSeconds(41, fps), value: pose(1.2), cut: true },
                  { time: frameToSeconds(55, fps), value: pose(1.35) },
                ],
              },
              hand: {
                quaternion: [
                  { time: 0, value: [0, 0, 0, 1] },
                  { time: frameToSeconds(12, fps), value: [0, 0, Math.sin(0.35), Math.cos(0.35)] },
                  { time: frameToSeconds(55, fps), value: [0, 0, 0, 1] },
                ],
              },
            },
          },
        });
      const audio = timeline.assets.find(({ id }) => id === 'pulse');
      timeline.tracks
        .find(({ id }) => id === 'audio-main')
        .clips.push({
          id: 'narration',
          assetId: audio.id,
          sourceIn: 0,
          sourceOut: 1.5,
          timelineStart: frameToSeconds(3, fps),
          durationSeconds: 1.5,
        });
      timeline.markers = [
        { id: 'reveal-in', timeSeconds: frameToSeconds(2, fps), label: 'Doorway approach' },
        { id: 'reveal-cut', timeSeconds: frameToSeconds(40, fps), label: 'Door reveal' },
        { id: 'reveal-out', timeSeconds: frameToSeconds(58, fps), label: 'Reveal hold end' },
      ];
      const cueRequest = {
        schemaVersion: 1,
        shots: [{ id: 'approach', startMarkerId: 'reveal-in', endMarkerId: 'reveal-cut' }],
        cues: [
          {
            id: 'audio-pulse-onset',
            source: {
              kind: 'audio',
              trackId: 'audio-main',
              clipId: 'narration',
              assetId: audio.id,
              sourceSha256: audio.sha256,
              streamIndex: audio.audioStreams[0].streamIndex,
              sourceSeconds: 0.667,
            },
          },
          { id: 'door-reveal', source: { kind: 'marker', markerId: 'reveal-cut' } },
        ],
        bindings: [
          {
            trackId: 'overlay-main',
            clipId: 'hallway',
            target: 'camera',
            property: 'path',
            keyIndex: 1,
            cueId: 'audio-pulse-onset',
          },
          {
            trackId: 'overlay-main',
            clipId: 'hallway',
            target: 'hand',
            property: 'quaternion',
            keyIndex: 1,
            cueId: 'audio-pulse-onset',
          },
        ],
      };
      const initial = resolveTimelineCues(timeline, cueRequest, { projectPath });
      const initialCueFrame = initial.cues.find(({ id }) => id === 'audio-pulse-onset').projectFrame;
      assert.equal(initialCueFrame, fps === 30 ? 24 : 23);
      cueRequest.bindings[0].expectedKeySha256 = initial.bindings[0].persistentKeySha256;
      cueRequest.bindings[1].expectedKeySha256 = initial.bindings[1].persistentKeySha256;
      mkdirSync(join(projectPath, 'cues'));
      const cuePath = join(projectPath, 'cues', 'doorway.json');
      writeFileSync(cuePath, `${JSON.stringify(cueRequest, null, 2)}\n`);
      const initialPlan = planTimelineCues(timeline, cueRequest, { projectPath, requestPath: cuePath });
      assert.ok(
        Math.abs(initialPlan.operations[0].keyframes[1].time - frameToSeconds(fps === 30 ? 25 : 24, fps)) < 1e-9,
      );
      assert.ok(
        Math.abs(initialPlan.operations[1].keyframes[1].time - frameToSeconds(fps === 30 ? 25 : 24, fps)) < 1e-9,
      );
      const timelinePath = join(projectPath, 'timeline.json');
      writeFileSync(timelinePath, `${JSON.stringify(timeline, null, 2)}\n`);
      applyTimelineReviewPlan(timelinePath, initialPlan.preview.reviewPlan);
      const beforeRetiming = readTimeline(projectPath);

      const movedStart = frameToSeconds(6, fps);
      editTimelineFile(timelinePath, {
        type: 'move',
        trackId: 'audio-main',
        clipId: 'narration',
        timelineStart: movedStart,
      });
      const afterAudioMove = readTimeline(projectPath);
      const moved = resolveTimelineCues(afterAudioMove, cueRequest, { projectPath, requestPath: cuePath });
      const movedCueFrame = moved.cues.find(({ id }) => id === 'audio-pulse-onset').projectFrame;
      assert.equal(movedCueFrame, fps === 30 ? 27 : 26);
      const finalPlan = planTimelineCues(afterAudioMove, cueRequest, { projectPath, requestPath: cuePath });
      assert.equal(finalPlan.resolution.bindings[0].persistentKeySha256, initial.bindings[0].persistentKeySha256);
      assert.equal(finalPlan.resolution.bindings[1].persistentKeySha256, initial.bindings[1].persistentKeySha256);
      assert.ok(Math.abs(finalPlan.operations[0].keyframes[1].time - frameToSeconds(fps === 30 ? 28 : 27, fps)) < 1e-9);
      assert.ok(Math.abs(finalPlan.operations[1].keyframes[1].time - frameToSeconds(fps === 30 ? 28 : 27, fps)) < 1e-9);
      applyTimelineReviewPlan(timelinePath, finalPlan.preview.reviewPlan);
      const finalTimeline = readTimeline(projectPath);
      const finalCue = resolveTimelineCues(finalTimeline, cueRequest, { projectPath, requestPath: cuePath }).cues.find(
        ({ id }) => id === 'audio-pulse-onset',
      );
      assert.equal(finalCue.projectFrame, movedCueFrame);

      const cutFrames = [movedCueFrame - 1, movedCueFrame, movedCueFrame + 1, 39, 40, 41];
      const uniqueFrames = [...new Set(cutFrames)].sort((left, right) => left - right);
      const proof = await createFrameProof(
        projectPath,
        finalTimeline,
        join(workspace, 'cue-proof'),
        {
          frames: uniqueFrames,
          replayFrames: [movedCueFrame + 1, movedCueFrame - 1],
          contactSheet: true,
          trustedSceneDigests: [sceneDigest],
          sceneCamera: {
            schemaVersion: 1,
            trackId: 'overlay-main',
            clipId: 'hallway',
            startFrame: Math.min(movedCueFrame - 1, 38),
            endFrameExclusive: 42,
            limits: { maxSpeed: 100, maxAcceleration: 10000, maxJerk: 1000000, maxAngularSpeedDegrees: 1000 },
            intentionalMoves: [],
          },
        },
        { before: beforeRetiming },
      );
      assert.equal(proof.passed, true, JSON.stringify(proof.after.sceneCamera?.violations));
      assert.notEqual(proof.before.timelineSha256, proof.after.timelineSha256);
      assert.deepEqual(
        proof.after.sceneCamera.geometryReplays.map(({ matches }) => matches),
        [true, true],
      );
      assert.equal(
        proof.after.sceneCamera.cuts.some(({ projectFrame }) => projectFrame === 40),
        true,
      );
      const onCue = proof.after.sceneCamera.cameraSamples.find(({ projectFrame }) => projectFrame === movedCueFrame);
      assert.ok(Math.abs(onCue.cameraWorld[12] - 0.5) < 1e-5);
      const beforeCut = proof.after.sceneCamera.cameraSamples.find(({ projectFrame }) => projectFrame === 39);
      const onCut = proof.after.sceneCamera.cameraSamples.find(({ projectFrame }) => projectFrame === 40);
      assert.ok(Math.abs(beforeCut.cameraWorld[12] - 0.5) < 1e-5);
      assert.ok(Math.abs(onCut.cameraWorld[12] - 1.2) < 1e-5);
      assert.ok(proof.after.contactSheet);

      const outputPath = join(workspace, 'doorway-pulse.mp4');
      await renderTimelineAsync(projectPath, finalTimeline, outputPath, 'draft', {
        trustedSceneDigests: [sceneDigest],
      });
      const actualPulseSeconds = decodedPulseStart(outputPath);
      const expectedPulseSeconds = movedStart + 0.667;
      assert.ok(
        Math.abs(actualPulseSeconds - expectedPulseSeconds) <= frameToSeconds(1, fps),
        `Decoded pulse at ${actualPulseSeconds}s differs from the mapped source onset ${expectedPulseSeconds}s at ${fps} fps.`,
      );
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  }
  console.log(
    'Timeline cue smoke passed: rational frame mapping, key retiming, native camera cut, proof replay, and decoded local pulse timing. Pulse timing is not speech verification.',
  );
}
