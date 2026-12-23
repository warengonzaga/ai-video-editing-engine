import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const cliPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'cli.mjs');
const timeline = {
  schemaVersion: 1,
  project: { id: 'cli-edit', width: 1920, height: 1080, fps: 30, durationSeconds: 8 },
  assets: [
    {
      id: 'camera',
      path: 'assets/camera.mp4',
      type: 'video',
      hasAudio: true,
      audioStreams: [
        {
          index: 0,
          streamIndex: 1,
          codec: 'aac',
          channels: 2,
          channelLayout: 'stereo',
          sampleRate: 48000,
          startSeconds: 0,
          durationSeconds: 10,
          timeBase: '1/48000',
          language: 'eng',
          title: 'Narration',
        },
        {
          index: 1,
          streamIndex: 2,
          codec: 'aac',
          channels: 1,
          channelLayout: 'mono',
          sampleRate: 44100,
          startSeconds: 0,
          durationSeconds: 10,
          timeBase: '1/44100',
          language: 'spa',
          title: 'Spanish',
        },
      ],
    },
  ],
  tracks: [
    {
      id: 'video-main',
      kind: 'video',
      order: 0,
      clips: [
        { id: 'clip-one', assetId: 'camera', sourceIn: 0, sourceOut: 3, timelineStart: 0, durationSeconds: 3 },
        { id: 'clip-two', assetId: 'camera', sourceIn: 5, sourceOut: 10, timelineStart: 3, durationSeconds: 5 },
      ],
    },
  ],
};

function runTimelineEdit(root, operation, name) {
  const inputPath = join(root, `${name}-input.json`);
  const operationPath = join(root, `${name}-operation.json`);
  const outputPath = join(root, `${name}-output.json`);
  writeFileSync(inputPath, JSON.stringify(timeline));
  writeFileSync(operationPath, JSON.stringify(operation));
  execFileSync(process.execPath, [cliPath, 'timeline', 'edit', inputPath, operationPath, outputPath], {
    encoding: 'utf8',
  });
  return JSON.parse(readFileSync(outputPath, 'utf8'));
}

test('timeline CLI inserts a synchronized gap and writes the edited timeline', () => {
  const root = mkdtempSync(join(tmpdir(), 'aive-timeline-cli-'));
  try {
    const result = runTimelineEdit(root, { type: 'insert-gap', timelineStart: 1.5, durationSeconds: 2 }, 'gap');
    assert.equal(result.project.durationSeconds, 10);
    assert.equal(result.tracks[0].clips[1].id, 'clip-one-gap-right-ripple-right');
    assert.equal(result.tracks[0].clips[2].timelineStart, 5);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('timeline CLI slips source media without changing timeline placement', () => {
  const root = mkdtempSync(join(tmpdir(), 'aive-timeline-cli-'));
  try {
    const result = runTimelineEdit(
      root,
      { type: 'slip', trackId: 'video-main', clipId: 'clip-one', sourceDelta: 1.25 },
      'slip',
    );
    const clip = result.tracks[0].clips[0];
    assert.equal(clip.sourceIn, 1.25);
    assert.equal(clip.sourceOut, 4.25);
    assert.equal(clip.timelineStart, 0);
    assert.equal(clip.durationSeconds, 3);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('timeline CLI sets and clears masked visual effects', () => {
  const root = mkdtempSync(join(tmpdir(), 'aive-timeline-cli-'));
  try {
    const effect = {
      type: 'pixelate',
      mask: { type: 'rect', x: 0.2, y: 0.3, width: 0.25, height: 0.2 },
      blockSizePixels: 10,
    };
    const edited = runTimelineEdit(
      root,
      {
        type: 'set-region-effects',
        trackId: 'video-main',
        clipId: 'clip-one',
        regionEffects: [effect],
      },
      'region-effect',
    );
    assert.deepEqual(edited.tracks[0].clips[0].regionEffects, [effect]);

    const clearedInput = join(root, 'cleared-input.json');
    const clearOperation = join(root, 'clear-operation.json');
    const clearedOutput = join(root, 'cleared-output.json');
    writeFileSync(clearedInput, JSON.stringify(edited));
    writeFileSync(
      clearOperation,
      JSON.stringify({
        type: 'set-region-effects',
        trackId: 'video-main',
        clipId: 'clip-one',
        regionEffects: null,
      }),
    );
    execFileSync(process.execPath, [cliPath, 'timeline', 'edit', clearedInput, clearOperation, clearedOutput], {
      encoding: 'utf8',
    });
    assert.equal(
      Object.hasOwn(JSON.parse(readFileSync(clearedOutput, 'utf8')).tracks[0].clips[0], 'regionEffects'),
      false,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('timeline CLI previews an edit plan without writing or changing the timeline', () => {
  const root = mkdtempSync(join(tmpdir(), 'aive-timeline-cli-'));
  try {
    const inputPath = join(root, 'timeline.json');
    const operationPath = join(root, 'operation.json');
    const outputPath = join(root, 'preview.json');
    const originalText = JSON.stringify(timeline, null, 2);
    writeFileSync(inputPath, originalText);
    writeFileSync(
      operationPath,
      JSON.stringify({ type: 'move', trackId: 'video-main', clipId: 'clip-two', timelineStart: 4 }),
    );

    const stdout = execFileSync(process.execPath, [cliPath, 'timeline', 'preview-edit', inputPath, operationPath], {
      encoding: 'utf8',
    });
    const preview = JSON.parse(stdout);
    assert.equal(preview.durationBeforeSeconds, 8);
    assert.equal(preview.durationAfterSeconds, 9);
    assert.ok(preview.changes.some((change) => change.clipId === 'clip-two' && change.after.timelineStart === 4));
    assert.equal(readFileSync(inputPath, 'utf8'), originalText);
    assert.equal(existsSync(outputPath), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('timeline CLI includes an opt-in review plan that applies through the existing stale check', () => {
  const root = mkdtempSync(join(tmpdir(), 'aive-timeline-cli-'));
  try {
    const inputPath = join(root, 'timeline.json');
    const operationPath = join(root, 'operation.json');
    const planPath = join(root, 'plan.json');
    const originalText = JSON.stringify(timeline, null, 2);
    writeFileSync(inputPath, originalText);
    writeFileSync(
      operationPath,
      JSON.stringify({ type: 'set-marker', marker: { id: 'review-cue', timeSeconds: 1, label: 'Review' } }),
    );

    const stdout = execFileSync(
      process.execPath,
      [cliPath, 'timeline', 'preview-edit', inputPath, operationPath, '--plan'],
      { encoding: 'utf8' },
    );
    const preview = JSON.parse(stdout);
    assert.equal(preview.reviewPlan.reviewRequired, true);
    assert.equal(preview.reviewPlan.baseTimelineSha256, preview.baseTimelineSha256);
    assert.equal(readFileSync(inputPath, 'utf8'), originalText);

    writeFileSync(planPath, JSON.stringify(preview.reviewPlan));
    execFileSync(process.execPath, [cliPath, 'timeline', 'apply-plan', inputPath, planPath], { encoding: 'utf8' });
    const applied = JSON.parse(readFileSync(inputPath, 'utf8'));
    assert.deepEqual(applied.markers, [{ id: 'review-cue', timeSeconds: 1, label: 'Review' }]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('timeline CLI rejects a stale preview plan without writing partial changes', () => {
  const root = mkdtempSync(join(tmpdir(), 'aive-timeline-cli-'));
  try {
    const inputPath = join(root, 'timeline.json');
    const operationPath = join(root, 'operation.json');
    const planPath = join(root, 'plan.json');
    writeFileSync(inputPath, JSON.stringify(timeline));
    writeFileSync(
      operationPath,
      JSON.stringify({ type: 'set-marker', marker: { id: 'review-cue', timeSeconds: 1, label: 'Review' } }),
    );
    const preview = JSON.parse(
      execFileSync(process.execPath, [cliPath, 'timeline', 'preview-edit', inputPath, operationPath, '--plan'], {
        encoding: 'utf8',
      }),
    );
    writeFileSync(planPath, JSON.stringify(preview.reviewPlan));
    writeFileSync(inputPath, JSON.stringify({ ...timeline, project: { ...timeline.project, width: 1280 } }));
    const changedText = readFileSync(inputPath, 'utf8');

    assert.throws(
      () =>
        execFileSync(process.execPath, [cliPath, 'timeline', 'apply-plan', inputPath, planPath], { encoding: 'utf8' }),
      /Review plan is stale because the timeline changed/,
    );
    assert.equal(readFileSync(inputPath, 'utf8'), changedText);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('timeline CLI moves a clip to another compatible layer', () => {
  const root = mkdtempSync(join(tmpdir(), 'aive-timeline-cli-'));
  try {
    const inputPath = join(root, 'timeline.json');
    const operationPath = join(root, 'operation.json');
    const outputPath = join(root, 'edited.json');
    const inputTimeline = structuredClone(timeline);
    inputTimeline.tracks.push({ id: 'video-broll', kind: 'video', order: 1, clips: [] });
    writeFileSync(inputPath, JSON.stringify(inputTimeline));
    writeFileSync(
      operationPath,
      JSON.stringify({
        type: 'move-track',
        trackId: 'video-main',
        clipId: 'clip-one',
        targetTrackId: 'video-broll',
        timelineStart: 1,
      }),
    );

    execFileSync(process.execPath, [cliPath, 'timeline', 'edit', inputPath, operationPath, outputPath], {
      encoding: 'utf8',
    });
    const result = JSON.parse(readFileSync(outputPath, 'utf8'));
    assert.equal(
      result.tracks.find((track) => track.id === 'video-main').clips.some((clip) => clip.id === 'clip-one'),
      false,
    );
    const moved = result.tracks.find((track) => track.id === 'video-broll').clips[0];
    assert.equal(moved.id, 'clip-one');
    assert.equal(moved.timelineStart, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('timeline CLI reorders a track and preserves its clips', () => {
  const root = mkdtempSync(join(tmpdir(), 'aive-timeline-cli-'));
  try {
    const inputPath = join(root, 'timeline.json');
    const operationPath = join(root, 'operation.json');
    const outputPath = join(root, 'edited.json');
    const inputTimeline = structuredClone(timeline);
    inputTimeline.tracks.push({
      id: 'overlay',
      kind: 'overlay',
      order: 1,
      clips: [{ id: 'title', text: 'Title', timelineStart: 0, durationSeconds: 2 }],
    });
    writeFileSync(inputPath, JSON.stringify(inputTimeline));
    writeFileSync(operationPath, JSON.stringify({ type: 'reorder-track', trackId: 'overlay', order: 0 }));

    execFileSync(process.execPath, [cliPath, 'timeline', 'edit', inputPath, operationPath, outputPath], {
      encoding: 'utf8',
    });
    const result = JSON.parse(readFileSync(outputPath, 'utf8'));
    assert.equal(result.tracks[0].id, 'overlay');
    assert.equal(result.tracks[0].order, 0);
    assert.equal(result.tracks[0].clips[0].text, 'Title');
    assert.equal(inputTimeline.tracks[1].order, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('timeline CLI duplicates a clip at the requested timeline position', () => {
  const root = mkdtempSync(join(tmpdir(), 'aive-timeline-cli-'));
  try {
    const inputPath = join(root, 'timeline.json');
    const operationPath = join(root, 'operation.json');
    const outputPath = join(root, 'edited.json');
    writeFileSync(inputPath, JSON.stringify(timeline));
    writeFileSync(
      operationPath,
      JSON.stringify({
        type: 'duplicate-clip',
        trackId: 'video-main',
        clipId: 'clip-one',
        newClipId: 'clip-one-copy',
        timelineStart: 8,
      }),
    );

    execFileSync(process.execPath, [cliPath, 'timeline', 'edit', inputPath, operationPath, outputPath], {
      encoding: 'utf8',
    });
    const result = JSON.parse(readFileSync(outputPath, 'utf8'));
    const copy = result.tracks[0].clips.find((clip) => clip.id === 'clip-one-copy');
    assert.equal(copy.timelineStart, 8);
    assert.equal(copy.durationSeconds, 3);
    assert.equal(result.project.durationSeconds, 11);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('timeline CLI applies an edit plan as one atomic batch', () => {
  const root = mkdtempSync(join(tmpdir(), 'aive-timeline-cli-'));
  try {
    const result = runTimelineEdit(
      root,
      [
        { type: 'move', trackId: 'video-main', clipId: 'clip-two', timelineStart: 3.5 },
        { type: 'move', trackId: 'video-main', clipId: 'clip-two', timelineStart: 4 },
      ],
      'batch',
    );
    assert.equal(result.tracks[0].clips[1].timelineStart, 4);

    const inputPath = join(root, 'invalid-input.json');
    const operationPath = join(root, 'invalid-operation.json');
    const outputPath = join(root, 'invalid-output.json');
    writeFileSync(inputPath, JSON.stringify(timeline));
    writeFileSync(
      operationPath,
      JSON.stringify([
        { type: 'move', trackId: 'video-main', clipId: 'clip-two', timelineStart: 3.5 },
        { type: 'move', trackId: 'video-main', clipId: 'missing', timelineStart: 5 },
      ]),
    );
    assert.throws(() =>
      execFileSync(process.execPath, [cliPath, 'timeline', 'edit', inputPath, operationPath, outputPath], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }),
    );
    assert.equal(existsSync(outputPath), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('timeline CLI detaches a video clip audio range to a new track', () => {
  const root = mkdtempSync(join(tmpdir(), 'aive-timeline-cli-'));
  try {
    const result = runTimelineEdit(
      root,
      {
        type: 'detach-audio',
        trackId: 'video-main',
        clipId: 'clip-one',
        audioTrackId: 'camera-audio',
        audioClipId: 'clip-one-audio',
        audioStreamIndex: 1,
      },
      'detach-audio',
    );
    const track = result.tracks.find((candidate) => candidate.id === 'camera-audio');
    assert.equal(track.kind, 'audio');
    assert.equal(track.clips[0].audioStreamIndex, 1);
    assert.deepEqual(
      {
        assetId: track.clips[0].assetId,
        sourceIn: track.clips[0].sourceIn,
        sourceOut: track.clips[0].sourceOut,
        timelineStart: track.clips[0].timelineStart,
        durationSeconds: track.clips[0].durationSeconds,
      },
      { assetId: 'camera', sourceIn: 0, sourceOut: 3, timelineStart: 0, durationSeconds: 3 },
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('timeline captions CLI applies keyword emphasis options', () => {
  const root = mkdtempSync(join(tmpdir(), 'aive-timeline-cli-'));
  try {
    const transcriptPath = join(root, 'transcript.json');
    const optionsPath = join(root, 'options.json');
    const outputPath = join(root, 'captions.json');
    writeFileSync(
      transcriptPath,
      JSON.stringify({
        schemaVersion: 1,
        durationSeconds: 2,
        words: [
          { text: 'Use', start: 0.2, end: 0.5 },
          { text: 'open-source', start: 0.5, end: 1.1 },
          { text: 'tools.', start: 1.1, end: 1.6 },
        ],
      }),
    );
    writeFileSync(
      optionsPath,
      JSON.stringify({
        emphasisWords: ['Open-Source'],
        emphasisColor: '#ff8800',
        emphasisWeight: 700,
        layoutPreset: 'social',
      }),
    );
    execFileSync(process.execPath, [cliPath, 'timeline', 'captions', transcriptPath, outputPath, optionsPath], {
      encoding: 'utf8',
    });
    const track = JSON.parse(readFileSync(outputPath, 'utf8'));
    assert.equal(track.clips[0].text, 'Use open-source tools.');
    assert.deepEqual(track.clips[0].emphasisWords, ['Open-Source']);
    assert.equal(track.clips[0].emphasisColor, '#ff8800');
    assert.equal(track.clips[0].emphasisWeight, 700);
    assert.equal(track.clips[0].fontWeight, 800);
    const invalidOptionsPath = join(root, 'invalid-options.json');
    const invalidOutputPath = join(root, 'invalid-captions.json');
    writeFileSync(invalidOptionsPath, JSON.stringify({ emphasisColor: 'red; color: url(https://example.test)' }));
    assert.throws(() =>
      execFileSync(
        process.execPath,
        [cliPath, 'timeline', 'captions', transcriptPath, invalidOutputPath, invalidOptionsPath],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
      ),
    );
    assert.equal(existsSync(invalidOutputPath), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
