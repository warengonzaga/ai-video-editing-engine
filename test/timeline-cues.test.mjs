import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { frameToSeconds } from '../src/media/frame-time.mjs';
import { createVideoProject } from '../src/project/create.mjs';
import { createScene3d } from '../src/scene/sources.mjs';
import { planTimelineCues, resolveTimelineCues } from '../src/timeline/cues.mjs';
import { moveTimelineClip } from '../src/timeline/edit.mjs';
import { applyTimelineReviewPlan, redoTimelineFile, undoTimelineFile } from '../src/timeline/history-store.mjs';
import { createProjectTimeline } from '../src/timeline/project.mjs';
import { validateTimeline } from '../src/timeline/validate.mjs';

const pose = (x = 0) => ({ position: [x, 0, 4], lookAt: [x, 0, 0], fov: 45, focusDistance: 4, rollDegrees: 0 });
const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));

function makeFixture(fps = 30) {
  const root = mkdtempSync(join(tmpdir(), 'aivee-cues-test-'));
  const projectPath = createVideoProject(root, `cue-fixture-${String(fps).replace('/', '-')}`, {
    width: 320,
    height: 180,
    fps,
    durationSeconds: frameToSeconds(60, fps),
  });
  const scene = createScene3d(projectPath, 'cue-scene');
  const descriptorPath = join(projectPath, scene.source);
  const descriptor = JSON.parse(requireText(descriptorPath));
  descriptor.controls = [{ id: 'camera', kind: 'camera', defaults: { path: pose() } }];
  writeFileSync(descriptorPath, `${JSON.stringify(descriptor, null, 2)}\n`);
  const timeline = createProjectTimeline(projectPath);
  const start = frameToSeconds(2, fps);
  const offset = frameToSeconds(3, fps);
  timeline.tracks
    .find(({ id }) => id === 'overlay-main')
    .clips.push({
      id: 'doorway',
      timelineStart: start,
      durationSeconds: frameToSeconds(58, fps),
      compositionTimeOffsetSeconds: offset,
      scene3d: {
        source: scene.source,
        keyframes: {
          camera: {
            path: [
              { time: 0, value: pose() },
              { time: frameToSeconds(20, fps), value: pose(0.45) },
              { time: frameToSeconds(40, fps), value: pose(0.9), cut: true },
            ],
          },
        },
      },
    });
  timeline.tracks.push({
    id: 'captions',
    kind: 'overlay',
    order: 3,
    allowOverlap: true,
    clips: [
      {
        id: 'caption-one',
        timelineStart: start,
        durationSeconds: frameToSeconds(30, fps),
        text: 'Open, the door!',
        wordHighlightColor: '#ffcc33',
        wordTimings: [
          { text: 'Open,', start: 0.1, end: 0.24 },
          { text: 'the', start: 0.3, end: 0.42 },
          { text: 'door!', start: 0.5, end: 0.72 },
        ],
      },
    ],
  });
  timeline.markers = [
    { id: 'shot-in', timeSeconds: frameToSeconds(2, fps), label: 'Doorway' },
    { id: 'reveal', timeSeconds: frameToSeconds(42, fps), label: 'Reveal' },
    { id: 'shot-out', timeSeconds: frameToSeconds(58, fps), label: 'End' },
  ];
  const audioPath = join(projectPath, 'assets', 'voice.wav');
  const audioBytes = Buffer.from('cue audio source test');
  writeFileSync(audioPath, audioBytes);
  const audioSha = createHash('sha256').update(audioBytes).digest('hex');
  timeline.assets.push({
    id: 'voice',
    path: 'assets/voice.wav',
    type: 'audio',
    durationSeconds: 1.5,
    hasAudio: true,
    sha256: audioSha,
    audioStreams: [
      {
        index: 0,
        streamIndex: 0,
        codec: 'pcm_s16le',
        channels: 1,
        sampleRate: 48000,
        startSeconds: 0,
        durationSeconds: 1.5,
        timeBase: '1/48000',
      },
    ],
  });
  timeline.tracks
    .find(({ id }) => id === 'audio-main')
    .clips.push({
      id: 'narration',
      assetId: 'voice',
      sourceIn: 0,
      sourceOut: 1.5,
      timelineStart: frameToSeconds(3, fps),
      durationSeconds: 1.5,
    });
  validateTimeline(timeline);
  writeFileSync(join(projectPath, 'timeline.json'), `${JSON.stringify(timeline, null, 2)}\n`);
  const transcriptPath = join(projectPath, 'cues');
  mkdirSync(transcriptPath);
  const transcript = {
    schemaVersion: 1,
    durationSeconds: 1.5,
    granularity: 'word',
    words: [
      { text: 'Open', start: 0.667, end: 0.8 },
      { text: 'the', start: 0.82, end: 0.9 },
      { text: 'door.', start: 0.92, end: 1.1 },
      { text: 'then', start: 1.12, end: 1.25 },
      { text: 'open', start: 1.27, end: 1.35 },
      { text: 'the', start: 1.36, end: 1.4 },
      { text: 'door', start: 1.41, end: 1.49 },
    ],
  };
  const transcriptFile = join(transcriptPath, 'words.json');
  writeFileSync(transcriptFile, `${JSON.stringify(transcript, null, 2)}\n`);
  const transcriptSha = createHash('sha256')
    .update(`${JSON.stringify(transcript, null, 2)}\n`)
    .digest('hex');
  return {
    root,
    projectPath,
    timeline,
    audioSha,
    transcriptFile,
    transcriptSha,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

function markerRequest() {
  return {
    schemaVersion: 1,
    shots: [
      { id: 'doorway', startMarkerId: 'shot-in', endMarkerId: 'reveal' },
      { id: 'reveal-shot', startMarkerId: 'reveal', endMarkerId: 'shot-out' },
    ],
    cues: [{ id: 'reveal-cut', source: { kind: 'marker', markerId: 'reveal' } }],
    bindings: [],
  };
}

function transcriptRequest(fixture, extra = {}) {
  return {
    schemaVersion: 1,
    shots: [{ id: 'doorway', startMarkerId: 'shot-in', endMarkerId: 'reveal' }],
    cues: [
      {
        id: 'open-door',
        source: {
          kind: 'transcript',
          trackId: 'audio-main',
          clipId: 'narration',
          assetId: 'voice',
          sourceSha256: fixture.audioSha,
          streamIndex: 0,
          transcriptPath: 'cues/words.json',
          transcriptSha256: fixture.transcriptSha,
        },
        phrase: ['OPEN,', 'the', 'door!'],
        edge: 'start',
        occurrence: 1,
        ...extra,
      },
    ],
    bindings: [
      {
        trackId: 'overlay-main',
        clipId: 'doorway',
        target: 'camera',
        property: 'path',
        keyIndex: 1,
        cueId: 'open-door',
      },
    ],
  };
}

test('resolves shots, marker/caption/transcript/audio timing on integer and rational project clocks', () => {
  for (const fps of [30, '30000/1001']) {
    const fixture = makeFixture(fps);
    try {
      const marker = resolveTimelineCues(fixture.timeline, markerRequest(), { projectPath: fixture.projectPath });
      assert.deepEqual(
        marker.shots.map(({ startFrame, endFrameExclusive }) => [startFrame, endFrameExclusive]),
        [
          [2, 42],
          [42, 58],
        ],
      );
      assert.equal(marker.cues[0].projectFrame, 42);
      const endBoundary = structuredClone(fixture.timeline);
      endBoundary.markers.push({ id: 'project-end', timeSeconds: endBoundary.project.durationSeconds, label: 'End' });
      const endCue = resolveTimelineCues(
        endBoundary,
        {
          schemaVersion: 1,
          shots: [],
          cues: [{ id: 'end', source: { kind: 'marker', markerId: 'project-end' } }],
          bindings: [],
        },
        { projectPath: fixture.projectPath },
      );
      assert.equal(endCue.cues[0].projectFrame, 60);
      assert.equal(endCue.cues[0].drawable, false);
      const requestPath = join(fixture.projectPath, 'cues', 'markers.json');
      writeFileSync(requestPath, `${JSON.stringify(markerRequest(), null, 2)}\n`);
      const api = resolveTimelineCues(fixture.timeline, markerRequest(), {
        projectPath: fixture.projectPath,
        requestPath,
      });
      const cliResult = spawnSync(
        process.execPath,
        [
          cli,
          'timeline',
          'resolve-cues',
          join(fixture.projectPath, 'timeline.json'),
          relative(fixture.projectPath, requestPath),
          fixture.projectPath,
        ],
        { encoding: 'utf8' },
      );
      assert.equal(cliResult.status, 0, cliResult.stderr);
      assert.deepEqual(JSON.parse(cliResult.stdout), api);
      const caption = resolveTimelineCues(
        fixture.timeline,
        {
          schemaVersion: 1,
          shots: [],
          cues: [
            {
              id: 'caption',
              source: { kind: 'caption', trackId: 'captions', clipId: 'caption-one' },
              phrase: ['OPEN', 'the,', 'door'],
              edge: 'end',
            },
          ],
          bindings: [],
        },
        { projectPath: fixture.projectPath },
      );
      assert.equal(caption.cues[0].projectSeconds, frameToSeconds(2, fps) + 0.72);
      const transcript = resolveTimelineCues(fixture.timeline, transcriptRequest(fixture), {
        projectPath: fixture.projectPath,
      });
      assert.equal(transcript.cues[0].projectFrame, fps === 30 ? 24 : 23);
      assert.equal(transcript.bindings[0].targetFrame, transcript.cues[0].projectFrame);
      assert.ok(Math.abs(transcript.bindings[0].sceneSourceSeconds - frameToSeconds(fps === 30 ? 25 : 24, fps)) < 1e-8);
      const audio = resolveTimelineCues(
        fixture.timeline,
        {
          schemaVersion: 1,
          shots: [],
          cues: [
            {
              id: 'pulse',
              source: {
                kind: 'audio',
                trackId: 'audio-main',
                clipId: 'narration',
                assetId: 'voice',
                sourceSha256: fixture.audioSha,
                streamIndex: 0,
                sourceSeconds: 0.667,
              },
            },
          ],
          bindings: [],
        },
        { projectPath: fixture.projectPath },
      );
      assert.equal(audio.cues[0].projectFrame, fps === 30 ? 24 : 23);
    } finally {
      fixture.cleanup();
    }
  }
});

test('rejects ambiguous phrase, mismatched source identity, disabled occurrence, overlap, bad timing, and unsafe inputs', () => {
  const fixture = makeFixture();
  try {
    const ambiguous = transcriptRequest(fixture, { occurrence: undefined });
    ambiguous.cues[0].phrase = ['door'];
    assert.throws(
      () => resolveTimelineCues(fixture.timeline, ambiguous, { projectPath: fixture.projectPath }),
      /ambiguous/,
    );
    const wrongHash = transcriptRequest(fixture);
    wrongHash.cues[0].source.sourceSha256 = '0'.repeat(64);
    assert.throws(
      () => resolveTimelineCues(fixture.timeline, wrongHash, { projectPath: fixture.projectPath }),
      /digest is stale/,
    );
    const offsetStream = structuredClone(fixture.timeline);
    offsetStream.assets.find(({ id }) => id === 'voice').audioStreams[0].startSeconds = 0.125;
    assert.throws(
      () => resolveTimelineCues(offsetStream, transcriptRequest(fixture), { projectPath: fixture.projectPath }),
      /nonzero selected audio stream start offsets/,
    );
    const offsetContainer = structuredClone(fixture.timeline);
    offsetContainer.assets.find(({ id }) => id === 'voice').streamTiming = { containerStartSeconds: 0.25 };
    assert.throws(
      () => resolveTimelineCues(offsetContainer, transcriptRequest(fixture), { projectPath: fixture.projectPath }),
      /nonzero container start offsets/,
    );
    const disabled = structuredClone(fixture.timeline);
    disabled.tracks.find(({ id }) => id === 'audio-main').muted = true;
    assert.throws(
      () => resolveTimelineCues(disabled, transcriptRequest(fixture), { projectPath: fixture.projectPath }),
      /Unknown cue track/,
    );
    const overlapping = markerRequest();
    overlapping.shots.push({ id: 'overlap', startMarkerId: 'shot-in', endMarkerId: 'shot-out' });
    assert.throws(
      () => resolveTimelineCues(fixture.timeline, overlapping, { projectPath: fixture.projectPath }),
      /overlap/,
    );
    const subframeOverlap = structuredClone(fixture.timeline);
    subframeOverlap.markers.push({
      id: 'near-reveal',
      timeSeconds: fixture.timeline.markers.find(({ id }) => id === 'reveal').timeSeconds - 0.25 / 30,
      label: 'Overlapping boundary',
    });
    const subframeShots = markerRequest();
    subframeShots.shots[1].startMarkerId = 'near-reveal';
    assert.throws(
      () => resolveTimelineCues(subframeOverlap, subframeShots, { projectPath: fixture.projectPath }),
      /overlap/,
    );
    assert.throws(
      () =>
        resolveTimelineCues(
          fixture.timeline,
          { ...markerRequest(), extra: true },
          { projectPath: fixture.projectPath },
        ),
      /unsupported field/,
    );
    const symlinkRequest = { ...markerRequest() };
    assert.throws(
      () =>
        resolveTimelineCues(fixture.timeline, symlinkRequest, {
          projectPath: fixture.projectPath,
          requestPath: '../outside.json',
        }),
      /inside the project/,
    );
    const badWords = structuredClone(fixture.timeline);
    badWords.tracks.find(({ id }) => id === 'captions').clips[0].wordTimings[1].start = 0.2;
    const captionRequest = {
      schemaVersion: 1,
      shots: [],
      cues: [
        {
          id: 'c',
          source: { kind: 'caption', trackId: 'captions', clipId: 'caption-one' },
          phrase: ['Open'],
          edge: 'start',
        },
      ],
      bindings: [],
    };
    assert.throws(() => resolveTimelineCues(badWords, captionRequest), /non-monotonic, or overlapping/);
  } finally {
    fixture.cleanup();
  }
});

test('plans one camera-channel edit, preserves key identity and rejects stale source files at apply time', () => {
  const fixture = makeFixture(30);
  try {
    const request = transcriptRequest(fixture);
    const firstResolution = resolveTimelineCues(fixture.timeline, request, { projectPath: fixture.projectPath });
    request.bindings[0].expectedKeySha256 = firstResolution.bindings[0].persistentKeySha256;
    const neighborChanged = structuredClone(fixture.timeline);
    neighborChanged.tracks.find(({ id }) => id === 'overlay-main').clips[0].scene3d.keyframes.camera.path[2].time =
      frameToSeconds(41, 30);
    assert.throws(
      () => resolveTimelineCues(neighborChanged, request, { projectPath: fixture.projectPath }),
      /key identity changed/,
    );
    const saved = join(fixture.projectPath, 'cues', 'request.json');
    writeFileSync(saved, `${JSON.stringify(request, null, 2)}\n`);
    const plan = planTimelineCues(fixture.timeline, request, { projectPath: fixture.projectPath, requestPath: saved });
    const cliPlan = spawnSync(
      process.execPath,
      [
        cli,
        'timeline',
        'plan-cues',
        join(fixture.projectPath, 'timeline.json'),
        relative(fixture.projectPath, saved),
        fixture.projectPath,
      ],
      { encoding: 'utf8' },
    );
    assert.equal(cliPlan.status, 0, cliPlan.stderr);
    assert.deepEqual(JSON.parse(cliPlan.stdout), plan);
    assert.equal(plan.changed, true);
    assert.equal(plan.operations.length, 1);
    assert.equal(plan.operations[0].type, 'set-scene-keyframes');
    assert.equal(plan.operations[0].keyframes[1].time, frameToSeconds(25, 30));
    assert.equal(plan.operations[0].keyframes[2].cut, true);
    assert.equal(plan.resolution.bindings[0].persistentKeySha256.length, 64);
    const audioMoved = moveTimelineClip(fixture.timeline, 'audio-main', 'narration', frameToSeconds(6, 30));
    const movedResolution = resolveTimelineCues(audioMoved, request, { projectPath: fixture.projectPath });
    assert.equal(movedResolution.bindings[0].targetFrame, plan.resolution.bindings[0].targetFrame + 3);
    assert.equal(movedResolution.bindings[0].persistentKeySha256, plan.resolution.bindings[0].persistentKeySha256);
    const movedPlan = planTimelineCues(audioMoved, request, { projectPath: fixture.projectPath });
    assert.equal(movedPlan.operations[0].keyframes[1].time, frameToSeconds(28, 30));
    const sceneMovedTimeline = {
      ...fixture.timeline,
      tracks: fixture.timeline.tracks.map((track) =>
        track.id !== 'overlay-main'
          ? track
          : {
              ...track,
              clips: track.clips.map((clip) =>
                clip.id !== 'doorway'
                  ? clip
                  : {
                      ...clip,
                      scene3d: {
                        ...clip.scene3d,
                        keyframes: {
                          camera: {
                            path: [
                              { time: 0, value: pose() },
                              { time: frameToSeconds(25, 30), value: pose(0.45) },
                              { time: frameToSeconds(40, 30), value: pose(0.9), cut: true },
                            ],
                          },
                        },
                      },
                    },
              ),
            },
      ),
    };
    const unchanged = planTimelineCues(sceneMovedTimeline, request, { projectPath: fixture.projectPath });
    assert.equal(unchanged.changed, false);
    assert.equal(unchanged.preview, null);
    const requestPlan = planTimelineCues(fixture.timeline, request, {
      projectPath: fixture.projectPath,
      requestPath: saved,
    });
    const originalTranscript = readFileSync(fixture.transcriptFile);
    writeFileSync(join(fixture.projectPath, 'timeline.json'), `${JSON.stringify(fixture.timeline, null, 2)}\n`);
    writeFileSync(
      fixture.transcriptFile,
      `${JSON.stringify({ schemaVersion: 1, durationSeconds: 1.5, words: [{ text: 'changed', start: 0.1, end: 0.2 }] }, null, 2)}\n`,
    );
    assert.throws(
      () => applyTimelineReviewPlan(join(fixture.projectPath, 'timeline.json'), requestPlan.preview.reviewPlan),
      /Cue review input changed/,
    );
    writeFileSync(fixture.transcriptFile, originalTranscript);
    const timelinePath = join(fixture.projectPath, 'timeline.json');
    applyTimelineReviewPlan(timelinePath, requestPlan.preview.reviewPlan);
    assert.equal(
      JSON.parse(readFileSync(timelinePath, 'utf8')).tracks.find(({ id }) => id === 'overlay-main').clips[0].scene3d
        .keyframes.camera.path[1].time,
      frameToSeconds(25, 30),
    );
    undoTimelineFile(timelinePath);
    assert.equal(
      JSON.parse(readFileSync(timelinePath, 'utf8')).tracks.find(({ id }) => id === 'overlay-main').clips[0].scene3d
        .keyframes.camera.path[1].time,
      frameToSeconds(20, 30),
    );
    redoTimelineFile(timelinePath);
    assert.equal(
      JSON.parse(readFileSync(timelinePath, 'utf8')).tracks.find(({ id }) => id === 'overlay-main').clips[0].scene3d
        .keyframes.camera.path[1].time,
      frameToSeconds(25, 30),
    );
  } finally {
    fixture.cleanup();
  }
});

function requireText(path) {
  return readFileSync(path, 'utf8');
}
