import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createPreviewSession, createVideoProject } from '../src/index.mjs';

const browserCandidate = ['/usr/bin/chromium', '/usr/bin/google-chrome', '/usr/bin/chromium-browser'].find((path) => {
  return existsSync(path);
});
const browser = browserCandidate ? realpathSync(browserCandidate) : undefined;

test('preview session isolates PNG buffers, checks revisions and closes idempotently', {
  skip: !browser,
  timeout: 180_000,
}, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'aivee-preview-session-test-'));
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
  const project = createVideoProject(root, 'session', {
    width: 160,
    height: 90,
    fps: 30,
    durationSeconds: 1,
    backgroundColor: '#102030',
  });
  const timelinePath = join(project, 'timeline.json');
  const timeline = JSON.parse(readFileSync(timelinePath, 'utf8'));
  timeline.tracks
    .find((track) => track.id === 'overlay-main')
    .clips.push({
      id: 'title',
      text: 'Phase four',
      timelineStart: 0,
      durationSeconds: 1,
      x: 0.1,
      y: 0.3,
      width: 0.8,
      height: 0.4,
      fontFamily: 'DejaVu Sans',
      fontSize: 24,
      color: '#ffffff',
    });
  writeFileSync(timelinePath, `${JSON.stringify(timeline, null, 2)}\n`);
  const original = readFileSync(timelinePath);
  const session = await createPreviewSession(project, timeline);
  const revision = session.status().revision;
  const first = await session.frame(0, { expectedRevision: revision });
  const repeated = await session.frame(29, { expectedRevision: revision });
  assert.deepEqual(first.png, repeated.png);
  assert.equal(first.source, 'static-state');
  assert.equal(first.width, 160);
  assert.equal(first.height, 90);
  assert.equal(first.sha256, createHash('sha256').update(first.png).digest('hex'));
  first.png.fill(0);
  assert.notEqual((await session.frame(0)).png[0], 0);
  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(session.frame(0, { signal: aborted.signal }), (error) => error.name === 'AbortError');
  await assert.rejects(session.frame(-1), RangeError);
  await assert.rejects(session.frame(1.5), RangeError);
  await assert.rejects(session.frame(30), RangeError);
  const update = await session.update(
    { type: 'set-overlay', trackId: 'overlay-main', clipId: 'title', properties: { text: 'Edited text' } },
    { expectedRevision: revision },
  );
  assert.notEqual(update.revision, revision);
  assert.equal(update.capturedStates, 1);
  const isolatedTimeline = structuredClone(timeline);
  isolatedTimeline.tracks.find((track) => track.id === 'overlay-main').clips[0].text = 'Separate session';
  const isolated = await createPreviewSession(project, isolatedTimeline);
  try {
    assert.notDeepEqual((await isolated.frame(0)).png, (await session.frame(0)).png);
  } finally {
    await isolated.close();
  }
  await assert.rejects(
    session.frame(0, { expectedRevision: revision }),
    (error) => error.code === 'STALE_PREVIEW_REVISION',
  );
  await assert.rejects(
    session.update(
      { type: 'set-overlay', trackId: 'overlay-main', clipId: 'title', properties: { color: '#ff0000' } },
      { expectedRevision: update.revision },
    ),
    /properties\.text/,
  );
  const metaPath = join(project, 'meta.json');
  writeFileSync(metaPath, `${readFileSync(metaPath, 'utf8')}\n`);
  await assert.rejects(session.frame(0), (error) => error.reason === 'project-dependencies-changed');
  assert.equal(session.status().cachedStates, 0);
  assert.deepEqual(readFileSync(timelinePath), original);
  await session.close();
  await session.close();
  assert.equal(session.status().closed, true);
  await assert.rejects(session.frame(0), /closed/);
});
