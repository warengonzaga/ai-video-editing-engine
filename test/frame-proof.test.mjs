import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createFrameProof, createVideoProject } from '../src/index.mjs';

const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));

function fixture(context) {
  const root = mkdtempSync(join(tmpdir(), 'aivee-proof-test-'));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const project = createVideoProject(root, 'proof-fixture', {
    width: 320,
    height: 180,
    fps: '30000/1001',
    durationSeconds: (4 * 1001) / 30000,
  });
  const timelinePath = join(project, 'timeline.json');
  const initial = readFileSync(timelinePath, 'utf8');
  const before = JSON.parse(initial);
  const after = structuredClone(before);
  after.tracks
    .find(({ kind }) => kind === 'overlay')
    .clips.push({
      id: 'title',
      text: 'Proof',
      timelineStart: 1001 / 30000,
      durationSeconds: (3 * 1001) / 30000,
      x: 0.1,
      y: 0.1,
      width: 0.5,
      height: 0.5,
      fontSize: 24,
      color: '#ffffff',
    });
  const beforePath = join(root, 'before.json');
  const afterPath = join(root, 'after.json');
  const optionsPath = join(root, 'options.json');
  writeFileSync(beforePath, JSON.stringify(before));
  writeFileSync(afterPath, JSON.stringify(after));
  return { root, project, initial, after, timelinePath, beforePath, afterPath, optionsPath };
}

test('proof rejects invalid frame indexes, crops and output inside a project before capture', async (t) => {
  const { root, project, after } = fixture(t);
  const output = join(root, 'evidence');
  await assert.rejects(createFrameProof(project, after, output, { frames: [4] }), /in-range/);
  await assert.rejects(
    createFrameProof(project, after, output, { frames: [0], crop: { x: 319, y: 0, width: 2, height: 1 } }),
    /within the canvas/,
  );
  await assert.rejects(createFrameProof(project, after, join(project, 'evidence'), { frames: [0] }), /outside/);
});

test('CLI proves rational frame indexes, before and after, crops and ordered independent replays', {
  timeout: 180_000,
}, (t) => {
  const browser = process.env.HYPERFRAMES_BROWSER_PATH || process.env.PRODUCER_HEADLESS_SHELL_PATH;
  if (!browser) return t.skip('Set HYPERFRAMES_BROWSER_PATH to run frame proof capture.');
  const { root, project, initial, timelinePath, beforePath, afterPath, optionsPath } = fixture(t);
  const originalIndex = readFileSync(join(project, 'index.html'), 'utf8');
  const output = join(root, 'evidence');
  const replayFrames = [3, 1, 0, 1, 3, 0];
  writeFileSync(
    optionsPath,
    JSON.stringify({
      frames: [3, 0, 1],
      replayFrames,
      crop: { x: 21, y: 17, width: 101, height: 61 },
      contactSheet: true,
    }),
  );
  const args = [cli, 'qa', 'proof', project, afterPath, output, optionsPath, beforePath];
  const command = spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 170_000 });
  assert.equal(command.status, 0, command.stderr || command.stdout);
  const manifest = JSON.parse(command.stdout);
  assert.deepEqual(manifest, JSON.parse(readFileSync(join(output, 'manifest.json'), 'utf8')));
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.canvas.fps, '30000/1001');
  assert.deepEqual(
    manifest.after.frames.map(({ projectFrame }) => projectFrame),
    [0, 1, 3],
  );
  assert.equal(manifest.after.frames[1].timeSeconds, 1001 / 30000);
  assert.deepEqual(
    manifest.after.replay.map(({ projectFrame, matches }) => [projectFrame, matches]),
    replayFrames.map((frame) => [frame, true]),
  );
  assert.deepEqual(
    manifest.comparison.map(({ changed }) => changed),
    [false, true, true],
  );
  assert.equal(manifest.after.contactSheet.width, 720);
  assert.equal(manifest.after.frames[0].crop.width, 101);
  assert.match(manifest.after.frames[0].crop.sha256, /^[a-f0-9]{64}$/);
  assert.equal(readdirSync(output).length, 15);
  assert.equal(readFileSync(timelinePath, 'utf8'), initial);
  assert.equal(readFileSync(join(project, 'index.html'), 'utf8'), originalIndex);
  const duplicate = spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 10_000 });
  assert.equal(duplicate.status, 1);
  assert.match(duplicate.stderr, /Output already exists/);
});

test('CLI capabilities and guide publish proof requirements and capture limits', () => {
  const env = { ...process.env };
  delete env.HYPERFRAMES_BROWSER_PATH;
  delete env.PRODUCER_HEADLESS_SHELL_PATH;
  const run = (command) => {
    const result = spawnSync(process.execPath, [cli, command], { encoding: 'utf8', env });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  const capability = JSON.parse(run('capabilities'));
  const { frameProof, outputs } = capability.render;
  assert.equal(capability.media.sceneCameraPath.maxKeys, 256);
  assert.equal(capability.media.sceneCameraPath.channel, 'scene3d.keyframes.camera.path');
  assert.equal(frameProof.sceneCamera.schemaVersion, 1);
  assert.equal(frameProof.sceneCamera.maxFrames, 300);
  assert.equal(frameProof.sceneSubjects.schemaVersion, 1);
  assert.equal(frameProof.sceneSubjects.maxRegions, 16);
  assert.equal(frameProof.sceneSubjects.maxAnalyzedPixelsPerRequest, 16_000_000);
  assert.equal(frameProof.available, false);
  assert.equal(frameProof.browser.configured, false);
  assert.deepEqual(frameProof.browser.environmentVariables, [
    'HYPERFRAMES_BROWSER_PATH',
    'PRODUCER_HEADLESS_SHELL_PATH',
  ]);
  assert.equal(frameProof.manifestSchemaVersion, 1);
  assert.equal(frameProof.wholeFrameDurationRequired, true);
  assert.equal(frameProof.maxFramesPerRevision, 300);
  assert.equal(frameProof.maxCapturePixelsPerRevision, 250_000_000);
  assert.equal(frameProof.maxSelectedFrames, 16);
  assert.equal(frameProof.maxReplayRequestsPerRevision, 24);
  assert.equal(frameProof.timeoutSeconds, 300);
  assert.equal(typeof outputs.mp4.defaultCodecAvailable, 'boolean');

  const guide = run('guide');
  for (const field of [
    'qa proof',
    'render.frameProof',
    'HYPERFRAMES_BROWSER_PATH',
    '250 million',
    '4 seconds',
    'replayFrames',
  ])
    assert(guide.includes(field), `Guide is missing ${field}`);
});
