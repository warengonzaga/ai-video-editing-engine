import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createVideoProject, renderTimelineAsync } from '../src/index.mjs';

test('cold and warm incremental timeline PNG renders preserve pixels and reuse a clean local cache', {
  timeout: 300_000,
}, async (context) => {
  const browser = [
    process.env.HYPERFRAMES_BROWSER_PATH,
    process.env.CHROME_PATH,
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].find((candidate) => {
    if (!candidate || !existsSync(candidate)) return false;
    try {
      const info = lstatSync(candidate);
      return info.isFile() && !info.isSymbolicLink();
    } catch {
      return false;
    }
  });
  if (!browser) return context.skip('A local Chromium browser is not installed.');

  const root = mkdtempSync(join(tmpdir(), 'aive-incremental-render-'));
  const previousBrowser = process.env.HYPERFRAMES_BROWSER_PATH;
  const previousCache = process.env.HYPERFRAMES_CACHE_DIR;
  process.env.HYPERFRAMES_BROWSER_PATH = browser;
  process.env.HYPERFRAMES_CACHE_DIR = join(root, '.hyperframes-cache');
  context.after(() => {
    if (previousBrowser === undefined) delete process.env.HYPERFRAMES_BROWSER_PATH;
    else process.env.HYPERFRAMES_BROWSER_PATH = previousBrowser;
    if (previousCache === undefined) delete process.env.HYPERFRAMES_CACHE_DIR;
    else process.env.HYPERFRAMES_CACHE_DIR = previousCache;
    rmSync(root, { recursive: true, force: true });
  });

  const project = createVideoProject(root, 'incremental-render', {
    width: 320,
    height: 180,
    fps: 30,
    durationSeconds: 12,
    backgroundColor: '#14283c',
  });
  const timelinePath = join(project, 'timeline.json');
  const timeline = JSON.parse(readFileSync(timelinePath, 'utf8'));
  timeline.tracks[2].clips.push({
    id: 'title',
    text: 'A stable title',
    timelineStart: 5,
    durationSeconds: 20 / 30,
    x: 0.1,
    y: 0.35,
    width: 0.8,
    height: 0.3,
    fontFamily: 'DejaVu Sans',
    fontSize: 28,
    color: '#ffffff',
  });
  writeTimeline(timelinePath, timeline);
  const continuous = await renderTimelineAsync(project, timeline, join(root, 'continuous'), 'draft', {
    format: 'png-sequence',
    workers: 1,
  });
  const originalHtml = readFileSync(join(project, 'index.html'));
  const originalMeta = readFileSync(join(project, 'meta.json'));
  const cold = await renderTimelineAsync(project, timeline, join(root, 'cold'), 'draft', {
    format: 'png-sequence',
    workers: 1,
    incremental: 'auto',
  });
  assert.equal(cold.incremental.mode, 'auto', JSON.stringify(cold.incremental));
  assert.equal(cold.incremental.capturedFrames, 360);
  assert.equal(cold.incremental.physicalExposures, 2);
  assert.equal(cold.incremental.expandedRepeatedFrames, 358);
  assert.equal(cold.incremental.reusedFrames, 0);
  assert.equal(
    readdirSync(root).some((entry) => entry.startsWith('.cold.incremental-')),
    false,
  );
  assert.deepEqual(readFileSync(join(project, 'index.html')), originalHtml);
  assert.deepEqual(readFileSync(join(project, 'meta.json')), originalMeta);
  compareDirectories(continuous.output, cold.output);

  const warm = await renderTimelineAsync(project, timeline, join(root, 'warm'), 'draft', {
    format: 'png-sequence',
    workers: 1,
    incremental: 'auto',
  });
  assert.equal(warm.incremental.cacheHits, 3);
  assert.equal(warm.incremental.reusedFrames, 360);
  assert.equal(warm.incremental.capturedFrames, 0);
  assert.equal(warm.incremental.physicalExposures, 0);
  compareDirectories(continuous.output, warm.output);

  const cacheEntries = join(project, 'renders', '.aivee-cache', 'v1', 'entries');
  const firstCacheEntry = readdirSync(cacheEntries).find((name) => /^[a-f0-9]{64}$/.test(name));
  assert.ok(firstCacheEntry);
  const cachedFrame = join(cacheEntries, firstCacheEntry, '00000000.png');
  writeFileSync(cachedFrame, Buffer.concat([readFileSync(cachedFrame), Buffer.from('corrupt')]));
  const repaired = await renderTimelineAsync(project, timeline, join(root, 'repaired'), 'draft', {
    format: 'png-sequence',
    workers: 1,
    incremental: 'auto',
  });
  assert.equal(repaired.incremental.cacheHits, 2);
  assert.equal(repaired.incremental.cacheMisses, 1);
  assert.equal(repaired.incremental.capturedFrames, 120);
  assert.ok(repaired.incremental.physicalExposures >= 1 && repaired.incremental.physicalExposures <= 2);
  assert.equal(repaired.incremental.expandedRepeatedFrames, 120 - repaired.incremental.physicalExposures);
  assert.equal(repaired.incremental.reusedFrames, 240);
  compareDirectories(continuous.output, repaired.output);

  timeline.tracks[2].clips[0].text = 'A revised title';
  writeTimeline(timelinePath, timeline);
  const continuousEdited = await renderTimelineAsync(project, timeline, join(root, 'continuous-edited'), 'draft', {
    format: 'png-sequence',
    workers: 1,
  });
  const edited = await renderTimelineAsync(project, timeline, join(root, 'edited'), 'draft', {
    format: 'png-sequence',
    workers: 1,
    incremental: 'auto',
  });
  assert.equal(edited.incremental.cacheHits, 2);
  assert.equal(edited.incremental.cacheMisses, 1);
  assert.equal(edited.incremental.capturedFrames, 120);
  assert.equal(edited.incremental.physicalExposures, 2);
  assert.equal(edited.incremental.expandedRepeatedFrames, 118);
  assert.equal(edited.incremental.reusedFrames, 240);
  compareDirectories(continuousEdited.output, edited.output);
});

function writeTimeline(path, timeline) {
  writeFileSync(path, `${JSON.stringify(timeline, null, 2)}\n`);
}

function compareDirectories(expectedPath, actualPath) {
  const files = (directory) =>
    readdirSync(directory)
      .filter((name) => name.endsWith('.png'))
      .sort()
      .map((name) => readFileSync(join(directory, name)));
  const expected = files(expectedPath);
  const actual = files(actualPath);
  assert.equal(actual.length, expected.length);
  for (let index = 0; index < expected.length; index++) {
    assert.equal(
      createHash('sha256').update(actual[index]).digest('hex'),
      createHash('sha256').update(expected[index]).digest('hex'),
    );
  }
}
