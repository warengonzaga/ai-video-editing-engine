import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  createVideoProject,
  renderTimelineAsync,
  renderTimelineRange,
  renderTimelineRangeAsync,
} from '../src/index.mjs';

const cliPath = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));

test('sync, async, and CLI caption range renders preserve full timed layout', { timeout: 120_000 }, async (context) => {
  const browser = [
    process.env.HYPERFRAMES_BROWSER_PATH,
    process.env.CHROME_PATH,
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].find((candidate) => candidate && existsSync(candidate));
  if (!browser) return context.skip('A local Chromium browser is not installed.');

  const root = mkdtempSync(join(tmpdir(), 'aive-caption-range-'));
  const previousBrowser = process.env.HYPERFRAMES_BROWSER_PATH;
  const previousCache = process.env.HYPERFRAMES_CACHE_DIR;
  process.env.HYPERFRAMES_BROWSER_PATH = browser;
  process.env.HYPERFRAMES_CACHE_DIR = join(root, '.hyperframes-cache');
  try {
    const projectPath = createVideoProject(root, 'caption-range', {
      durationSeconds: 6,
      width: 320,
      height: 180,
      fps: 24,
    });
    const timelinePath = join(projectPath, 'timeline.json');
    const timeline = JSON.parse(readFileSync(timelinePath, 'utf8'));
    const captionTrack = timeline.tracks.find((track) => track.kind === 'overlay');
    captionTrack.clips.push({
      id: 'timed-phrase',
      text: 'One two three four five six seven eight',
      wordTimings: [
        { text: 'One', start: 0, end: 0.5 },
        { text: 'two', start: 0.75, end: 1.25 },
        { text: 'three', start: 1.5, end: 2 },
        { text: 'four', start: 2.25, end: 2.75 },
        { text: 'five', start: 3.25, end: 3.75 },
        { text: 'six', start: 4, end: 4.5 },
        { text: 'seven', start: 4.75, end: 5.25 },
        { text: 'eight', start: 5.5, end: 6 },
      ],
      timelineStart: 0,
      durationSeconds: 6,
      x: 0.1,
      y: 0.35,
      width: 0.8,
      height: 0.3,
      fontSize: 24,
      color: '#ffffff',
      wordWrap: true,
      wordsPerLine: 4,
      wordHighlightColor: '#00ff00',
      wordHighlightAnimation: 'pop',
    });
    writeFileSync(timelinePath, `${JSON.stringify(timeline, null, 2)}\n`);
    const originalTimelineFile = readFileSync(timelinePath);

    const full = await renderTimelineAsync(projectPath, timeline, join(root, 'full-frames'), 'draft', {
      format: 'png-sequence',
      workers: 1,
    });
    const fullFrames = pngFrames(full.output);
    const syncRange = renderTimelineRange(projectPath, timeline, 0.875, 2.875, join(root, 'sync-frames'), 'draft', {
      format: 'png-sequence',
      workers: 1,
    });
    const syncFrames = pngFrames(syncRange.output);
    compareFrame(fullFrames, 21, syncFrames, 0);
    compareFrame(fullFrames, 24, syncFrames, 3);
    compareFrame(fullFrames, 36, syncFrames, 15);
    compareFrame(fullFrames, 48, syncFrames, 27);

    const asyncRange = await renderTimelineRangeAsync(
      projectPath,
      timeline,
      2.5,
      6,
      join(root, 'async-frames'),
      'draft',
      { format: 'png-sequence', workers: 1 },
    );
    const asyncFrames = pngFrames(asyncRange.output);
    for (const frame of [60, 84, 108, 132, 143]) compareFrame(fullFrames, frame, asyncFrames, frame - 60);

    const rangeTimelinePath = join(root, 'range-timeline.json');
    const renderOptionsPath = join(root, 'render-options.json');
    const cliFramesPath = join(root, 'cli-frames');
    writeFileSync(rangeTimelinePath, JSON.stringify(timeline));
    writeFileSync(renderOptionsPath, JSON.stringify({ format: 'png-sequence', workers: 1 }));
    const cli = spawnSync(
      process.execPath,
      [
        cliPath,
        'timeline',
        'render-range',
        projectPath,
        rangeTimelinePath,
        '1',
        '2',
        cliFramesPath,
        'draft',
        renderOptionsPath,
      ],
      { encoding: 'utf8' },
    );
    assert.equal(cli.status, 0, cli.stderr || cli.stdout);
    const cliResult = JSON.parse(cli.stdout.slice(cli.stdout.lastIndexOf('\n{') + 1));
    const cliFrames = pngFrames(cliResult.output);
    compareFrame(fullFrames, 36, cliFrames, 12);

    assert.deepEqual(readFileSync(timelinePath), originalTimelineFile);
    assert.equal(JSON.parse(readFileSync(join(projectPath, 'meta.json'), 'utf8')).durationSeconds, 6);
  } finally {
    if (previousBrowser === undefined) delete process.env.HYPERFRAMES_BROWSER_PATH;
    else process.env.HYPERFRAMES_BROWSER_PATH = previousBrowser;
    if (previousCache === undefined) delete process.env.HYPERFRAMES_CACHE_DIR;
    else process.env.HYPERFRAMES_CACHE_DIR = previousCache;
    rmSync(root, { recursive: true, force: true });
  }
});

function pngFrames(directory) {
  return {
    files: readdirSync(directory)
      .filter((name) => name.endsWith('.png'))
      .sort()
      .map((name) => readFileSync(join(directory, name))),
  };
}

function compareFrame(fullFrames, fullIndex, rangeFrames, rangeIndex) {
  const fullFrame = fullFrames.files[fullIndex];
  const rangeFrame = rangeFrames.files[rangeIndex];
  if (!fullFrame || !rangeFrame) throw new Error(`Missing comparison frame ${fullIndex}/${rangeIndex}`);
  assert.equal(
    createHash('sha256').update(rangeFrame).digest('hex'),
    createHash('sha256').update(fullFrame).digest('hex'),
    `Range frame ${rangeIndex} must match full frame ${fullIndex}`,
  );
}
