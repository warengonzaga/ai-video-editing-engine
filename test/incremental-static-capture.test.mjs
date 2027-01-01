import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createVideoProject, renderTimelineAsync } from '../src/index.mjs';
import { planCapture } from '../src/render/incremental-plan.mjs';
import { decodePngRgba } from '../src/render/incremental-store.mjs';
import { captureTimelineStaticStates } from '../src/timeline/render.mjs';

const browser = ['/usr/bin/chromium', '/usr/bin/google-chrome', '/usr/bin/chromium-browser'].find((path) =>
  existsSync(path),
);

test('static representatives expand to every full-timeline PNG without writing cache entries', {
  skip: !browser,
  timeout: 180_000,
}, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'aive-static-state-proof-'));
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

  const project = createVideoProject(root, 'static-state-proof', {
    width: 320,
    height: 180,
    fps: 30,
    durationSeconds: 2,
    backgroundColor: '#14283c',
  });
  const timeline = JSON.parse(readFileSync(join(project, 'timeline.json'), 'utf8'));
  const overlay = timeline.tracks.find((track) => track.kind === 'overlay');
  const addTitle = (id, text, startFrame) =>
    overlay.clips.push({
      id,
      text,
      timelineStart: startFrame / 30,
      durationSeconds: 10 / 30,
      x: 0.1,
      y: 0.35,
      width: 0.8,
      height: 0.3,
      fontFamily: 'DejaVu Sans',
      fontSize: 30,
      color: '#ffffff',
    });
  addTitle('alpha-first', 'Repeated alpha', 10);
  addTitle('beta-neighbor', 'Different neighbor', 20);
  addTitle('alpha-second', 'Repeated alpha', 30);
  writeFileSync(join(project, 'timeline.json'), `${JSON.stringify(timeline, null, 2)}\n`);

  const profile = { format: 'png-sequence', quality: 'draft', workers: 1 };
  const plan = planCapture({
    timeline,
    profile,
    renderSpec: profile,
    dependencies: { environmentDigest: 'proof-runtime' },
  });
  assert.equal(plan.eligible, true);
  const continuous = await renderTimelineAsync(project, timeline, join(root, 'continuous'), 'draft', {
    format: 'png-sequence',
    workers: 1,
  });
  const fullFiles = pngFiles(continuous.output);
  assert.equal(fullFiles.length, 60);

  const captured = await captureTimelineStaticStates({
    timeline,
    spans: plan.spans,
    plan,
    snapshotProject: project,
    destination: join(root, 'representative-capture'),
  });
  assert.equal(captured.physicalExposures, 3);
  assert.equal(captured.expandedRepeatedFrames, 57);
  assert.equal(existsSync(join(project, 'renders', '.aivee-cache')), false);

  const expandedFiles = plan.spans.flatMap((span) => captured.filesBySpan.get(span.key));
  assert.equal(expandedFiles.length, 60);
  for (let index = 0; index < fullFiles.length; index++) {
    const expectedBytes = readFileSync(fullFiles[index]);
    const actualBytes = readFileSync(expandedFiles[index]);
    assert.deepEqual(actualBytes, expectedBytes, `PNG bytes at absolute frame ${index}`);
    assert.deepEqual(decodePngRgba(actualBytes), decodePngRgba(expectedBytes), `RGBA at absolute frame ${index}`);
  }
  assert.notEqual(sha(fullFiles[10]), sha(fullFiles[20]));
  assert.equal(sha(fullFiles[10]), sha(fullFiles[30]));
});

function pngFiles(directory) {
  return readdirSync(directory)
    .filter((name) => name.endsWith('.png'))
    .sort()
    .map((name) => join(directory, name));
}

function sha(bytes) {
  return createHash('sha256').update(readFileSync(bytes)).digest('hex');
}
