import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createVideoProject } from '../src/index.mjs';

const cliPath = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
const FRAME_COUNT = 9;

test('independent PNG windows match the full project clock at 30 and 30000/1001 fps', {
  timeout: 180_000,
}, async (t) => {
  const browser = [
    process.env.HYPERFRAMES_BROWSER_PATH,
    process.env.CHROME_PATH,
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].find((candidate) => candidate && existsSync(candidate));
  if (!browser) return t.skip('A local Chromium browser is not installed.');

  const root = mkdtempSync(join(tmpdir(), 'aive-incremental-parity-'));
  const priorBrowser = process.env.HYPERFRAMES_BROWSER_PATH;
  const priorCache = process.env.HYPERFRAMES_CACHE_DIR;
  process.env.HYPERFRAMES_BROWSER_PATH = browser;
  process.env.HYPERFRAMES_CACHE_DIR = join(root, '.hyperframes-cache');
  t.after(() => {
    if (priorBrowser === undefined) delete process.env.HYPERFRAMES_BROWSER_PATH;
    else process.env.HYPERFRAMES_BROWSER_PATH = priorBrowser;
    if (priorCache === undefined) delete process.env.HYPERFRAMES_CACHE_DIR;
    else process.env.HYPERFRAMES_CACHE_DIR = priorCache;
    rmSync(root, { recursive: true, force: true });
  });

  for (const [label, fps, numerator, denominator] of [
    ['30fps', 30, 30, 1],
    ['ntsc', '30000/1001', 30000, 1001],
  ]) {
    await t.test(label, () => {
      const frameDuration = denominator / numerator;
      const duration = FRAME_COUNT * frameDuration;
      const project = createVideoProject(root, `parity-${label}`, {
        width: 320,
        height: 180,
        fps,
        durationSeconds: duration,
        backgroundColor: '#14283c',
      });
      const timelinePath = join(project, 'timeline.json');
      const timeline = JSON.parse(readFileSync(timelinePath, 'utf8'));
      const track = timeline.tracks.find((entry) => entry.kind === 'overlay');
      track.clips.push({
        id: 'frame-clock-label',
        text: 'zero one two three four five six seven eight',
        wordTimings: Array.from({ length: FRAME_COUNT }, (_, frame) => ({
          text: ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight'][frame],
          start: frame * frameDuration,
          end: (frame + 1) * frameDuration,
        })),
        timelineStart: 0,
        durationSeconds: duration,
        x: 0.1,
        y: 0.35,
        width: 0.8,
        height: 0.3,
        fontSize: 30,
        color: '#ffffff',
        wordHighlightColor: '#00ff00',
      });
      writeFileSync(timelinePath, `${JSON.stringify(timeline, null, 2)}\n`);
      const optionsPath = join(root, `${label}-options.json`);
      writeFileSync(optionsPath, JSON.stringify({ format: 'png-sequence', workers: 1 }));

      const render = (action, start, end, output) => {
        const args = [cliPath, 'timeline', action, project, timelinePath];
        if (action === 'render-range') args.push(String(start), String(end));
        args.push(output, 'draft', optionsPath);
        const result = spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 90_000 });
        assert.equal(result.status, 0, result.stderr || result.stdout);
        const jsonStart = result.stdout.lastIndexOf('\n{');
        assert.notEqual(jsonStart, -1, result.stdout);
        return JSON.parse(result.stdout.slice(jsonStart + 1));
      };
      const fullDir = join(root, `${label}-full`);
      const fullResult = render('render', undefined, undefined, fullDir);
      const fullFrames = pngFiles(fullResult.output);
      assert.equal(fullFrames.length, FRAME_COUNT, `${label} full capture must have exactly N frames`);

      for (const frame of [0, 4, FRAME_COUNT - 1]) {
        const start = frame * frameDuration;
        const end = (frame + 1) * frameDuration;
        const output = join(root, `${label}-single-${frame}`);
        const rangeResult = render('render-range', start, end, output);
        const frames = pngFiles(rangeResult.output);
        assert.equal(frames.length, 1, `${label} single-frame window ${frame} must produce one frame`);
        assertFrameEqual(fullFrames[frame], frames[0], `${label} absolute frame ${frame}`);
      }

      const startFrame = 2;
      const endFrame = 7;
      const rangeResult = render(
        'render-range',
        startFrame * frameDuration,
        endFrame * frameDuration,
        join(root, `${label}-middle-window`),
      );
      const middleFrames = pngFiles(rangeResult.output);
      assert.equal(middleFrames.length, endFrame - startFrame, `${label} middle window frame count`);
      middleFrames.forEach((frame, offset) => {
        assertFrameEqual(fullFrames[startFrame + offset], frame, `${label} window frame ${startFrame + offset}`);
      });
    });
  }
});

function pngFiles(directory) {
  return readdirSync(directory)
    .filter((name) => name.endsWith('.png'))
    .sort()
    .map((name) => readFileSync(join(directory, name)));
}

function assertFrameEqual(full, window, label) {
  assert.equal(
    createHash('sha256').update(window).digest('hex'),
    createHash('sha256').update(full).digest('hex'),
    `${label} must match the same full-project frame pixel for pixel`,
  );
}
