import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createPreviewSession, createVideoProject, renderTimelineAsync } from '../src/index.mjs';
import { decodePngRgba } from '../src/render/incremental-store.mjs';

const browserCandidate = ['/usr/bin/chromium', '/usr/bin/google-chrome', '/usr/bin/chromium-browser'].find((path) => {
  return existsSync(path);
});
const browser = browserCandidate ? realpathSync(browserCandidate) : undefined;

test('warm static frame PNGs match independent continuous rendering', {
  skip: !browser,
  timeout: 180_000,
}, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'aivee-preview-parity-test-'));
  const priorBrowser = process.env.HYPERFRAMES_BROWSER_PATH;
  const priorCache = process.env.HYPERFRAMES_CACHE_DIR;
  process.env.HYPERFRAMES_BROWSER_PATH = browser;
  process.env.HYPERFRAMES_CACHE_DIR = join(root, 'hyperframes-cache');
  t.after(() => {
    if (priorBrowser === undefined) delete process.env.HYPERFRAMES_BROWSER_PATH;
    else process.env.HYPERFRAMES_BROWSER_PATH = priorBrowser;
    if (priorCache === undefined) delete process.env.HYPERFRAMES_CACHE_DIR;
    else process.env.HYPERFRAMES_CACHE_DIR = priorCache;
    rmSync(root, { recursive: true, force: true });
  });
  const project = createVideoProject(root, 'parity', {
    width: 160,
    height: 90,
    fps: 30,
    durationSeconds: 1,
    backgroundColor: '#102030',
  });
  const timeline = JSON.parse(readFileSync(join(project, 'timeline.json'), 'utf8'));
  const overlayTrack = timeline.tracks.find((track) => track.id === 'overlay-main');
  for (const [id, text, startFrame] of [
    ['title-a1', 'State A', 0],
    ['title-b', 'State B', 10],
    ['title-a2', 'State A', 20],
  ])
    overlayTrack.clips.push({
      id,
      text,
      timelineStart: startFrame / 30,
      durationSeconds: 10 / 30,
      x: 0.1,
      y: 0.3,
      width: 0.8,
      height: 0.4,
      fontFamily: 'DejaVu Sans',
      fontSize: 24,
      color: '#ffffff',
    });
  writeFileSync(join(project, 'timeline.json'), `${JSON.stringify(timeline, null, 2)}\n`);
  const continuous = await renderTimelineAsync(project, timeline, join(root, 'continuous'), 'draft', {
    format: 'png-sequence',
    workers: 1,
  });
  const files = readdirSync(continuous.output)
    .filter((name) => name.endsWith('.png'))
    .sort();
  const session = await createPreviewSession(project, timeline);
  try {
    for (const index of [0, 9, 10, 19, 20, 29]) {
      const warm = (await session.frame(index)).png;
      const cold = readFileSync(join(continuous.output, files[index]));
      assert.deepEqual(warm, cold, `PNG frame ${index}`);
      assert.deepEqual(decodePngRgba(warm), decodePngRgba(cold), `RGBA frame ${index}`);
    }
    assert.equal(session.status().captures, 2);
  } finally {
    await session.close();
  }
});

test('warm static frame lookup follows the 30000/1001 project clock', {
  skip: !browser,
  timeout: 180_000,
}, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'aivee-preview-rational-test-'));
  const priorBrowser = process.env.HYPERFRAMES_BROWSER_PATH;
  const priorCache = process.env.HYPERFRAMES_CACHE_DIR;
  process.env.HYPERFRAMES_BROWSER_PATH = browser;
  process.env.HYPERFRAMES_CACHE_DIR = join(root, 'hyperframes-cache');
  t.after(() => {
    if (priorBrowser === undefined) delete process.env.HYPERFRAMES_BROWSER_PATH;
    else process.env.HYPERFRAMES_BROWSER_PATH = priorBrowser;
    if (priorCache === undefined) delete process.env.HYPERFRAMES_CACHE_DIR;
    else process.env.HYPERFRAMES_CACHE_DIR = priorCache;
    rmSync(root, { recursive: true, force: true });
  });
  const frameSeconds = 1001 / 30000;
  const project = createVideoProject(root, 'rational', {
    width: 160,
    height: 90,
    fps: '30000/1001',
    durationSeconds: 30 * frameSeconds,
    backgroundColor: '#102030',
  });
  const timeline = JSON.parse(readFileSync(join(project, 'timeline.json'), 'utf8'));
  timeline.tracks
    .find((track) => track.id === 'overlay-main')
    .clips.push({
      id: 'title',
      text: 'Rational clock',
      timelineStart: 10 * frameSeconds,
      durationSeconds: 10 * frameSeconds,
      x: 0.1,
      y: 0.3,
      width: 0.8,
      height: 0.4,
      fontFamily: 'DejaVu Sans',
      fontSize: 24,
      color: '#ffffff',
    });
  writeFileSync(join(project, 'timeline.json'), `${JSON.stringify(timeline, null, 2)}\n`);
  const continuous = await renderTimelineAsync(project, timeline, join(root, 'continuous'), 'draft', {
    format: 'png-sequence',
    workers: 1,
  });
  const files = readdirSync(continuous.output)
    .filter((name) => name.endsWith('.png'))
    .sort();
  const session = await createPreviewSession(project, timeline);
  try {
    assert.equal(files.length, 30);
    for (const index of [0, 9, 10, 19, 20, 29])
      assert.deepEqual(
        (await session.frame(index)).png,
        readFileSync(join(continuous.output, files[index])),
        `rational frame ${index}`,
      );
  } finally {
    await session.close();
  }
});
