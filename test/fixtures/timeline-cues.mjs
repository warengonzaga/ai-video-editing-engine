import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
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
// Original offline libflite test speech. The three utterances were concatenated
// at 48 kHz with 0.667 s pre-roll and 0.08 s word gaps. Transcript edges use
// those exact PCM sample boundaries; this fixture checks cue timing, not ASR.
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

function readTimeline(projectPath) {
  return JSON.parse(readFileSync(join(projectPath, 'timeline.json'), 'utf8'));
}

function decodedSpokenOnset(outputPath) {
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
  const windowSamples = 480;
  for (let start = 0; start + windowSamples <= decoded.stdout.length / 4; start += windowSamples) {
    let energy = 0;
    for (let offset = 0; offset < windowSamples; offset++) {
      const sample = decoded.stdout.readFloatLE((start + offset) * 4);
      energy += sample * sample;
    }
    if (Math.sqrt(energy / windowSamples) > 0.04) return start / 48_000;
  }
  throw new Error('Decoded mixed preview contained no audible spoken phrase.');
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
        durationSeconds: frameToSeconds(90, fps),
      });
      const spokenPath = fileURLToPath(new URL('./assets/open-the-door-flite.wav', import.meta.url));
      const audio = registerMediaAsset(projectPath, spokenPath, { id: 'spoken-cue' });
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
      const shotDuration = frameToSeconds(88, fps);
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
      timeline.tracks
        .find(({ id }) => id === 'audio-main')
        .clips.push({
          id: 'narration',
          assetId: audio.id,
          sourceIn: 0,
          sourceOut: 2.8,
          timelineStart: frameToSeconds(3, fps),
          durationSeconds: 2.8,
        });
      timeline.markers = [
        { id: 'reveal-in', timeSeconds: frameToSeconds(2, fps), label: 'Doorway approach' },
        { id: 'reveal-cut', timeSeconds: frameToSeconds(40, fps), label: 'Door reveal' },
        { id: 'reveal-out', timeSeconds: frameToSeconds(88, fps), label: 'Reveal hold end' },
      ];
      const wordTimings = [
        { text: 'Open', start: 0.667, end: 1.4093541666666667 },
        { text: 'the', start: 1.4893541666666668, end: 1.9005833333333333 },
        { text: 'door.', start: 1.9805833333333334, end: 2.6259375 },
      ];
      const transcript = {
        schemaVersion: 1,
        durationSeconds: audio.durationSeconds,
        granularity: 'word',
        words: wordTimings,
      };
      const transcriptPath = join(projectPath, 'cues', 'open-the-door.words.json');
      mkdirSync(join(projectPath, 'cues'));
      const transcriptBytes = `${JSON.stringify(transcript, null, 2)}\n`;
      writeFileSync(transcriptPath, transcriptBytes);
      const transcriptSha256 = createHash('sha256').update(transcriptBytes).digest('hex');
      const cueRequest = {
        schemaVersion: 1,
        shots: [{ id: 'approach', startMarkerId: 'reveal-in', endMarkerId: 'reveal-cut' }],
        cues: [
          {
            id: 'spoken-open-onset',
            source: {
              kind: 'transcript',
              trackId: 'audio-main',
              clipId: 'narration',
              assetId: audio.id,
              sourceSha256: audio.sha256,
              streamIndex: audio.audioStreams[0].streamIndex,
              transcriptPath: 'cues/open-the-door.words.json',
              transcriptSha256,
            },
            phrase: ['open', 'the', 'door'],
            edge: 'start',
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
            cueId: 'spoken-open-onset',
          },
          {
            trackId: 'overlay-main',
            clipId: 'hallway',
            target: 'hand',
            property: 'quaternion',
            keyIndex: 1,
            cueId: 'spoken-open-onset',
          },
        ],
      };
      const initial = resolveTimelineCues(timeline, cueRequest, { projectPath });
      const initialCueFrame = initial.cues.find(({ id }) => id === 'spoken-open-onset').projectFrame;
      assert.equal(initialCueFrame, fps === 30 ? 24 : 23);
      cueRequest.bindings[0].expectedKeySha256 = initial.bindings[0].persistentKeySha256;
      cueRequest.bindings[1].expectedKeySha256 = initial.bindings[1].persistentKeySha256;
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
      const movedCueFrame = moved.cues.find(({ id }) => id === 'spoken-open-onset').projectFrame;
      assert.equal(movedCueFrame, fps === 30 ? 27 : 26);
      const finalPlan = planTimelineCues(afterAudioMove, cueRequest, { projectPath, requestPath: cuePath });
      assert.equal(finalPlan.resolution.bindings[0].persistentKeySha256, initial.bindings[0].persistentKeySha256);
      assert.equal(finalPlan.resolution.bindings[1].persistentKeySha256, initial.bindings[1].persistentKeySha256);
      assert.ok(Math.abs(finalPlan.operations[0].keyframes[1].time - frameToSeconds(fps === 30 ? 28 : 27, fps)) < 1e-9);
      assert.ok(Math.abs(finalPlan.operations[1].keyframes[1].time - frameToSeconds(fps === 30 ? 28 : 27, fps)) < 1e-9);
      applyTimelineReviewPlan(timelinePath, finalPlan.preview.reviewPlan);
      const finalTimeline = readTimeline(projectPath);
      const finalCue = resolveTimelineCues(finalTimeline, cueRequest, { projectPath, requestPath: cuePath }).cues.find(
        ({ id }) => id === 'spoken-open-onset',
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

      const outputPath = join(workspace, 'doorway-spoken-cue.mp4');
      await renderTimelineAsync(projectPath, finalTimeline, outputPath, 'draft', {
        trustedSceneDigests: [sceneDigest],
      });
      const actualSpokenSeconds = decodedSpokenOnset(outputPath);
      const expectedSpokenSeconds = movedStart + wordTimings[0].start;
      assert.ok(
        Math.abs(actualSpokenSeconds - expectedSpokenSeconds) <= frameToSeconds(1, fps),
        `Decoded spoken onset at ${actualSpokenSeconds}s differs from the mapped word timing ${expectedSpokenSeconds}s at ${fps} fps.`,
      );
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  }
  console.log(
    'Timeline cue smoke passed: 48 kHz offline spoken-word timing, rational frame mapping, key retiming, native camera cut, proof replay, and decoded mixed speech onset at both clocks.',
  );
}
