import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createVideoProject } from '../src/project/create.mjs';
import { editTimeline, previewTimelineEdit } from '../src/timeline/edit.mjs';
import { timelineFingerprint } from '../src/timeline/fingerprint.mjs';
import { inspectTimeline } from '../src/timeline/inspect.mjs';
import { createProjectTimeline } from '../src/timeline/project.mjs';
import { renderTimelineAsync } from '../src/timeline/render.mjs';

const cliPath = join(import.meta.dirname, '..', 'src', 'cli.mjs');
const fps = '30000/1001';
const frameSeconds = 1001 / 30000;

function syntheticTimeline() {
  const clips = Array.from({ length: 1000 }, (_, index) => ({
    id: `clip-${String(index).padStart(4, '0')}`,
    assetId: 'source',
    sourceIn: 0,
    sourceOut: frameSeconds,
    timelineStart: index * frameSeconds,
    durationSeconds: frameSeconds,
  }));
  clips.push({
    id: 'after-window',
    assetId: 'source',
    sourceIn: 0,
    sourceOut: frameSeconds,
    timelineStart: 1000 * frameSeconds,
    durationSeconds: frameSeconds,
  });
  return {
    schemaVersion: 1,
    project: { id: 'inspect-test', width: 1280, height: 720, fps, durationSeconds: 40 },
    assets: [
      {
        id: 'source',
        path: 'assets/private/source.mov',
        privateHostPath: '/home/agent/private/source.mov',
        type: 'video',
        durationSeconds: 40,
        videoStreams: [{ index: 0, streamIndex: 0, codec: 'h264' }],
        audioStreams: [
          { index: 0, streamIndex: 1, codec: 'aac' },
          { index: 1, streamIndex: 2, codec: 'opus' },
        ],
      },
    ],
    tracks: [
      { id: 'video-main', kind: 'video', order: 0, clips },
      {
        id: 'video-overlay',
        kind: 'overlay',
        order: 1,
        clips: [
          {
            id: 'clip-0000',
            text: 'Caption',
            wordWrap: false,
            wordsPerLine: 2,
            timelineStart: 0,
            durationSeconds: frameSeconds,
          },
        ],
      },
      {
        id: 'audio-main',
        kind: 'audio',
        order: 2,
        clips: [
          {
            id: 'clip-0000',
            assetId: 'source',
            sourceIn: 0,
            sourceOut: frameSeconds,
            audioStreamIndex: 1,
            timelineStart: 0,
            durationSeconds: frameSeconds,
          },
        ],
      },
    ],
  };
}

test('summary and detail return bounded path-free inspection data and preserve the legacy view', () => {
  const timeline = syntheticTimeline();
  const oldView = inspectTimeline(timeline);
  assert.equal(oldView.tracks.length, 3);
  const summary = inspectTimeline(timeline, { schemaVersion: 1, view: 'summary' });
  assert.equal(summary.summary.clipCount, 1003);
  assert.equal(summary.totalMatches, 1003);
  assert.equal(summary.continuation, null);
  assert.equal(JSON.stringify(summary).includes('assets/private/source.mov'), false);
  assert.equal(JSON.stringify(summary).includes('/home/agent/private/source.mov'), false);

  const detail = inspectTimeline(timeline, {
    schemaVersion: 1,
    view: 'detail',
    trackId: 'video-overlay',
    clipId: 'clip-0000',
  });
  assert.equal(detail.matches[0].clip.wordWrap, false);
  assert.equal(detail.matches[0].clip.wordsPerLine, 2);
  assert.equal(detail.matches[0].clip.composition, undefined);
  assert.equal(detail.assets.length, 0);
  assert.equal(
    inspectTimeline(timeline, { schemaVersion: 1, view: 'detail', trackId: 'audio-main', clipId: 'clip-0000' })
      .matches[0].clip.audioStreamIndex,
    1,
  );
  assert.equal(JSON.stringify(detail).includes('assets/private/source.mov'), false);
  assert.throws(
    () => inspectTimeline(timeline, { schemaVersion: 1, view: 'detail', trackId: 'missing', clipId: 'clip-0000' }),
    /Unknown track/,
  );
  assert.throws(
    () => inspectTimeline(timeline, { schemaVersion: 1, view: 'detail', trackId: 'video-main', clipId: 'missing' }),
    /Unknown clip/,
  );
});

test('frame windows use deterministic ordering, half-open bounds, and stable paging across duplicate IDs', () => {
  const timeline = syntheticTimeline();
  const base = { schemaVersion: 1, view: 'window', startFrame: 0, endFrame: 1000, limit: 100 };
  const first = inspectTimeline(timeline, base);
  const serializedPageBytes = Buffer.byteLength(JSON.stringify(first));
  assert.equal(serializedPageBytes, Buffer.byteLength(JSON.stringify(inspectTimeline(timeline, base))));
  assert.ok(serializedPageBytes < 100_000);
  assert.equal(first.totalMatches, 1002);
  assert.equal(first.matches.length, 100);
  assert.equal(first.truncated, true);
  assert.equal(first.matches[0].clip.id, 'clip-0000');
  assert.equal(first.matches[0].track.id, 'video-main');
  assert.equal(first.matches.at(-1).clip.id, 'clip-0099');
  const pages = [first];
  while (pages.at(-1).continuation) {
    pages.push(inspectTimeline(timeline, { ...base, continuation: pages.at(-1).continuation }));
  }
  const matches = pages.flatMap((page) => page.matches);
  assert.equal(matches.length, 1002);
  assert.equal(new Set(matches.map(({ track, clip }) => `${track.id}/${clip.id}`)).size, 1002);
  assert.deepEqual(
    matches.slice(0, 1000).map(({ clip }) => clip.id),
    timeline.tracks[0].clips.slice(0, 1000).map(({ id }) => id),
  );
  assert.equal(matches.at(-1).track.id, 'audio-main');
  assert.deepEqual(
    inspectTimeline(timeline, { schemaVersion: 1, view: 'window', startFrame: 1000, endFrame: 1001 }).matches.map(
      ({ clip }) => clip.id,
    ),
    ['after-window'],
  );
  assert.equal(first.assets.length, 1);
  assert.equal('path' in first.assets[0], false);
  assert.equal(
    inspectTimeline(timeline, { schemaVersion: 1, view: 'window', startFrame: 0, endFrame: 1000 }).matches.length,
    50,
  );
  assert.equal(
    inspectTimeline(timeline, { schemaVersion: 1, view: 'window', startFrame: 0, endFrame: 1000, limit: 200 }).matches
      .length,
    200,
  );
});

test('continuations reject changed timelines and changed queries; invalid bounds and limits fail clearly', () => {
  const timeline = syntheticTimeline();
  const query = { schemaVersion: 1, view: 'window', startFrame: 0, endFrame: 1001, limit: 1 };
  const first = inspectTimeline(timeline, query);
  const staleTimeline = structuredClone(timeline);
  staleTimeline.project.backgroundColor = '#010203';
  assert.throws(
    () => inspectTimeline(staleTimeline, { ...query, continuation: first.continuation }),
    /stale.*fingerprint/,
  );
  assert.throws(
    () => inspectTimeline(timeline, { ...query, endFrame: 1000, continuation: first.continuation }),
    /does not match this query/,
  );
  for (const invalid of [
    { ...query, startFrame: -1 },
    { ...query, endFrame: 0 },
    { ...query, limit: 0 },
    { ...query, limit: 201 },
    { ...query, unknown: true },
  ])
    assert.throws(() => inspectTimeline(timeline, invalid));
  assert.throws(() => inspectTimeline(timeline, { ...query, continuation: 'bad-token!' }), /continuation is invalid/);
});

test('CLI and JavaScript API return identical query results without writing files', () => {
  const root = mkdtempSync(join(tmpdir(), 'aivee-inspect-query-'));
  try {
    const timelinePath = join(root, 'timeline.json');
    const queryPath = join(root, 'query.json');
    const timeline = syntheticTimeline();
    const query = { schemaVersion: 1, view: 'window', startFrame: 0, endFrame: 20, limit: 5 };
    writeFileSync(timelinePath, JSON.stringify(timeline));
    writeFileSync(queryPath, JSON.stringify(query));
    const output = execFileSync(process.execPath, [cliPath, 'timeline', 'inspect', timelinePath, queryPath], {
      encoding: 'utf8',
    });
    assert.deepEqual(JSON.parse(output), inspectTimeline(timeline, query));
    assert.deepEqual(JSON.parse(readFileSync(timelinePath, 'utf8')), timeline);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('an inspected clip ID previews, applies, and renders a caption revision without changing a neighbor frame', {
  timeout: 120_000,
}, async (context) => {
  const browser = [process.env.HYPERFRAMES_BROWSER_PATH, '/usr/bin/chromium'].find(
    (candidate) => candidate && existsSync(candidate),
  );
  if (!browser) return context.skip('A local Chromium browser is not installed.');
  const root = mkdtempSync(join(tmpdir(), 'aivee-inspect-render-'));
  const previousBrowser = process.env.HYPERFRAMES_BROWSER_PATH;
  const previousCache = process.env.HYPERFRAMES_CACHE_DIR;
  process.env.HYPERFRAMES_BROWSER_PATH = browser;
  process.env.HYPERFRAMES_CACHE_DIR = join(root, '.hyperframes-cache');
  try {
    const project = createVideoProject(root, 'inspect-render', { width: 160, height: 90, fps: 24, durationSeconds: 3 });
    const afterProject = createVideoProject(root, 'inspect-render-after', {
      width: 160,
      height: 90,
      fps: 24,
      durationSeconds: 3,
    });
    const timeline = createProjectTimeline(project);
    timeline.tracks
      .find((track) => track.id === 'overlay-main')
      .clips.push({
        id: 'caption-one',
        text: 'Before',
        timelineStart: 0,
        durationSeconds: 1.5,
        fontSize: 20,
        color: '#ffffff',
      });
    writeFileSync(join(project, 'timeline.json'), `${JSON.stringify(timeline, null, 2)}\n`);
    const detail = inspectTimeline(timeline, {
      schemaVersion: 1,
      view: 'detail',
      trackId: 'overlay-main',
      clipId: 'caption-one',
    });
    const operation = {
      type: 'set-overlay',
      trackId: detail.matches[0].track.id,
      clipId: detail.matches[0].clip.id,
      properties: { text: 'After' },
    };
    const preview = previewTimelineEdit(timeline, operation);
    const applied = editTimeline(timeline, operation);
    assert.equal(preview.resultTimelineSha256, timelineFingerprint(applied));
    assert.equal(
      inspectTimeline(applied, { schemaVersion: 1, view: 'detail', trackId: 'overlay-main', clipId: 'caption-one' })
        .matches[0].clip.text,
      'After',
    );

    const beforeRender = await renderTimelineAsync(project, timeline, join(root, 'before'), 'draft', {
      format: 'png-sequence',
      workers: 1,
    });
    const afterTimeline = structuredClone(applied);
    afterTimeline.project.id = 'inspect-render-after';
    writeFileSync(join(afterProject, 'timeline.json'), `${JSON.stringify(afterTimeline, null, 2)}\n`);
    const afterRender = await renderTimelineAsync(afterProject, afterTimeline, join(root, 'after'), 'draft', {
      format: 'png-sequence',
      workers: 1,
    });
    const frameHash = (directory, frame) => {
      const files = readdirSync(directory)
        .filter((name) => name.endsWith('.png'))
        .sort();
      return createHash('sha256')
        .update(readFileSync(join(directory, files[frame])))
        .digest('hex');
    };
    assert.notEqual(frameHash(beforeRender.output, 12), frameHash(afterRender.output, 12));
    assert.equal(frameHash(beforeRender.output, 48), frameHash(afterRender.output, 48));
  } finally {
    if (previousBrowser === undefined) delete process.env.HYPERFRAMES_BROWSER_PATH;
    else process.env.HYPERFRAMES_BROWSER_PATH = previousBrowser;
    if (previousCache === undefined) delete process.env.HYPERFRAMES_CACHE_DIR;
    else process.env.HYPERFRAMES_CACHE_DIR = previousCache;
    rmSync(root, { recursive: true, force: true });
  }
});
