import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { registerMediaAsset } from '../src/project/assets.mjs';
import { createVideoProject } from '../src/project/create.mjs';
import {
  fingerprintRenderProject,
  prepareRenderCheckpoint,
  pruneExpiredRenderCheckpoints,
  restoreRenderCheckpoint,
  saveRenderCheckpoint,
} from '../src/render/checkpoints.mjs';
import { resolveRenderControlArgs } from '../src/render/formats.mjs';
import { createRenderCheckpointFingerprint, renderProject } from '../src/render/hyperframes.mjs';
import { createProjectTimeline } from '../src/timeline/project.mjs';
import { renderTimelineAsync } from '../src/timeline/render.mjs';

test('fingerprints render inputs but excludes render outputs', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'aive-checkpoint-fingerprint-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'assets'));
  mkdirSync(join(root, 'renders'));
  writeFileSync(join(root, 'index.html'), '<div>scene</div>');
  writeFileSync(join(root, 'assets', 'source.bin'), 'source');
  writeFileSync(join(root, 'renders', 'old.mp4'), 'prior output');
  const profile = { quality: 'draft', format: 'mp4', fps: 30 };
  const before = await fingerprintRenderProject(root, profile);
  writeFileSync(join(root, 'renders', 'new.mp4'), 'another output');
  assert.equal(await fingerprintRenderProject(root, profile), before);
  writeFileSync(join(root, 'assets', 'source.bin'), 'changed source');
  assert.notEqual(await fingerprintRenderProject(root, profile), before);

  const timed = await fingerprintRenderProject(root, { ...profile, timeline: { durationSeconds: 1 } });
  assert.notEqual(await fingerprintRenderProject(root, { ...profile, timeline: { durationSeconds: 2 } }), timed);
  const setting = await fingerprintRenderProject(root, { ...profile, encoder: { codec: 'h264', crf: 26 } });
  assert.notEqual(await fingerprintRenderProject(root, { ...profile, encoder: { codec: 'h264', crf: 27 } }), setting);
  mkdirSync(join(root, 'compositions'));
  writeFileSync(join(root, 'compositions', 'title.html'), '<div>first</div>');
  const composition = await fingerprintRenderProject(root, profile);
  writeFileSync(join(root, 'compositions', 'title.html'), '<div>second</div>');
  assert.notEqual(await fingerprintRenderProject(root, profile), composition);

  mkdirSync(join(root, '.hyperframes'));
  writeFileSync(join(root, '.hyperframes', 'video-state.json'), '{"historyClock":1}');
  writeFileSync(
    join(root, 'index.html'),
    '<audio src="assets/rate-audio-main-tone-clip-a1b2c3d4-00000000-0000-4000-8000-000000000001.wav">',
  );
  const generated = await fingerprintRenderProject(root, profile, { normalizeGeneratedAssetPaths: true });
  writeFileSync(
    join(root, 'index.html'),
    '<audio src="assets/rate-audio-main-tone-clip-b2c3d4e5-00000000-0000-4000-8000-000000000002.wav">',
  );
  writeFileSync(join(root, '.hyperframes', 'video-state.json'), '{"historyClock":2}');
  assert.equal(await fingerprintRenderProject(root, profile, { normalizeGeneratedAssetPaths: true }), generated);
});

test('resumes an interrupted final encode for plain and rate-adjusted timelines', { timeout: 180_000 }, async (t) => {
  for (const playbackRate of [undefined, 2]) {
    await t.test(playbackRate === undefined ? 'plain audio' : '2x audio', { timeout: 90_000 }, async (t) => {
      const root = mkdtempSync(join(tmpdir(), 'aive-checkpoint-render-'));
      t.after(() => rmSync(root, { recursive: true, force: true }));
      const project = createVideoProject(root, 'checkpoint-render', {
        width: 320,
        height: 180,
        fps: 24,
        durationSeconds: 1,
      });
      const source = join(root, 'tone.wav');
      const fixture = spawnSync(
        'ffmpeg',
        [
          '-nostdin',
          '-hide_banner',
          '-v',
          'error',
          '-y',
          '-f',
          'lavfi',
          '-i',
          'sine=frequency=440:sample_rate=48000:duration=2',
          '-c:a',
          'pcm_s16le',
          source,
        ],
        { encoding: 'utf8', windowsHide: true },
      );
      if (fixture.error?.code === 'ENOENT') return t.skip('FFmpeg is not installed.');
      assert.equal(fixture.status, 0, fixture.stderr);
      registerMediaAsset(project, source, { id: 'tone' });
      const timeline = createProjectTimeline(project);
      timeline.tracks[1].clips.push({
        id: 'tone-clip',
        assetId: 'tone',
        sourceIn: 0,
        sourceOut: playbackRate === undefined ? 1 : 2,
        timelineStart: 0,
        durationSeconds: 1,
        ...(playbackRate === undefined ? {} : { playbackRate }),
      });
      writeFileSync(join(project, 'timeline.json'), `${JSON.stringify(timeline, null, 2)}\n`);

      const encoder = { codec: 'h264', crf: 26 };
      const checkpointProfile = {
        timeline,
        quality: 'draft',
        format: 'mp4',
        fps: timeline.project.fps,
        width: timeline.project.width,
        height: timeline.project.height,
        durationSeconds: timeline.project.durationSeconds,
        renderOptions: { encoder, resumeCheckpoint: true, lowMemoryMode: 'default' },
      };
      const reference = await renderTimelineAsync(
        project,
        timeline,
        join(project, 'renders', 'reference.mp4'),
        'draft',
        { encoder },
      );
      const output = join(project, 'renders', 'resumed.mp4');
      const checkpointRoot = join(project, 'renders', '.aive-checkpoints');
      const interruptedEvents = [];
      const controller = new AbortController();
      const abortReason = new DOMException('stop after capture', 'AbortError');
      const firstFingerprint = await createRenderCheckpointFingerprint(project, checkpointProfile, {
        normalizeGeneratedAssetPaths: true,
      });
      await assert.rejects(
        renderTimelineAsync(project, timeline, output, 'draft', {
          encoder,
          resumeCheckpoint: true,
          signal: controller.signal,
          onProgress: (event) => {
            interruptedEvents.push(event);
            if (event.stage === 'encoding' && event.phase === 'started') controller.abort(abortReason);
          },
        }),
        (error) => {
          assert.equal(error.name, 'AbortError');
          assert.match(error.message, /completed capture is preserved for resume/);
          return true;
        },
      );
      assert.equal(existsSync(output), false, 'an interrupted encode must not publish a partial output');
      assert.ok(interruptedEvents.some((event) => event.stage === 'encoding' && event.phase === 'started'));
      assert.equal(
        await createRenderCheckpointFingerprint(project, checkpointProfile, { normalizeGeneratedAssetPaths: true }),
        firstFingerprint,
        'interrupted preprocessing must leave the source fingerprint stable',
      );
      const checkpointDirectories = readdirSync(checkpointRoot);
      assert.equal(checkpointDirectories.length, 1);
      const checkpointDirectory = join(checkpointRoot, checkpointDirectories[0]);
      assert.ok(existsSync(join(checkpointDirectory, 'checkpoint.json')));
      assert.ok(existsSync(join(checkpointDirectory, 'capture.mp4')));

      const retryEvents = [];
      const resumed = await renderTimelineAsync(project, timeline, output, 'draft', {
        encoder,
        resumeCheckpoint: true,
        onProgress: (event) => retryEvents.push(event),
      });
      assert.equal(resumed.resumedFromCheckpoint, true, JSON.stringify(retryEvents));
      assert.ok(
        retryEvents.some(
          (event) => event.stage === 'capture' && event.phase === 'skipped' && event.reason === 'checkpoint-resume',
        ),
      );
      assert.equal(existsSync(join(checkpointDirectory, 'checkpoint.json')), false);
      assert.equal(existsSync(join(checkpointDirectory, 'capture.mp4')), false);
      assert.equal(existsSync(output), true);

      const decode = (path, stream, format, pixelFormat) => {
        const args = ['-nostdin', '-hide_banner', '-v', 'error', '-i', path, '-map', `0:${stream}`, '-f', format];
        if (pixelFormat) args.push('-pix_fmt', pixelFormat);
        args.push('pipe:1');
        const decoded = spawnSync('ffmpeg', args, { maxBuffer: 16 * 1024 * 1024 });
        assert.equal(decoded.status, 0, decoded.stderr.toString());
        return decoded.stdout;
      };
      assert.deepEqual(
        decode(output, 'v:0', 'rawvideo', 'yuv420p'),
        decode(reference.output, 'v:0', 'rawvideo', 'yuv420p'),
      );
      assert.deepEqual(decode(output, 'a:0', 's16le'), decode(reference.output, 'a:0', 's16le'));
    });
  }
});

test('stores, restores, rejects corrupted, and expires completed render checkpoints', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'aive-checkpoint-cache-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const output = join(root, 'renders', 'final.mp4');
  const capture = join(root, 'capture.mp4');
  mkdirSync(join(root, 'renders'));
  writeFileSync(capture, 'synthetic completed capture');
  const checkpoint = await prepareRenderCheckpoint(output, 'a'.repeat(64), { maxBytes: 1024 * 1024, maxAgeHours: 72 });
  assert.equal(await saveRenderCheckpoint(checkpoint, capture), checkpoint.artifact);
  assert.equal(await restoreRenderCheckpoint(checkpoint), checkpoint.artifact);

  writeFileSync(checkpoint.artifact, 'corrupted capture');
  assert.equal(await restoreRenderCheckpoint(checkpoint), undefined);
  assert.equal(await restoreRenderCheckpoint(checkpoint), undefined);

  assert.equal(await saveRenderCheckpoint(checkpoint, capture), checkpoint.artifact);
  const recordPath = checkpoint.manifest;
  const record = JSON.parse(readFileSync(recordPath, 'utf8'));
  record.createdAt = Date.now() - 73 * 60 * 60 * 1000;
  writeFileSync(recordPath, `${JSON.stringify(record)}\n`);
  await pruneExpiredRenderCheckpoints(checkpoint.root, 72);
  assert.equal(await restoreRenderCheckpoint(checkpoint), undefined);
});

test('validates checkpoint resource limits and async-only render control', () => {
  assert.deepEqual(
    resolveRenderControlArgs({
      resumeCheckpoint: true,
      checkpointMaxBytes: 2 * 1024 * 1024,
      checkpointMaxAgeHours: 12,
    }),
    [],
  );
  assert.throws(() => resolveRenderControlArgs({ resumeCheckpoint: 'yes' }), /resumeCheckpoint must be a boolean/);
  assert.throws(() => resolveRenderControlArgs({ checkpointMaxBytes: 1024 }), /checkpointMaxBytes/);
  assert.throws(() => resolveRenderControlArgs({ checkpointMaxAgeHours: 721 }), /checkpointMaxAgeHours/);
  assert.throws(() => renderProject('.', undefined, 'draft', { resumeCheckpoint: true }), /require renderProjectAsync/);
});

test('refuses to prune a checkpoint root that is a directory symlink', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'aive-checkpoint-symlink-'));
  const outside = mkdtempSync(join(tmpdir(), 'aive-checkpoint-target-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });
  const protectedFile = join(outside, 'keep.txt');
  writeFileSync(protectedFile, 'preserve');
  try {
    symlinkSync(outside, join(root, '.aive-checkpoints'), 'junction');
  } catch (error) {
    if (['EPERM', 'EACCES', 'ENOSYS'].includes(error.code)) {
      t.skip('The current platform account cannot create directory symlinks.');
      return;
    }
    throw error;
  }

  await assert.rejects(pruneExpiredRenderCheckpoints(join(root, '.aive-checkpoints')), /must be a real directory/);
  assert.equal(readFileSync(protectedFile, 'utf8'), 'preserve');
});

test('refuses to prune a checkpoint root that is not a directory', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'aive-checkpoint-file-root-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, '.aive-checkpoints');
  writeFileSync(path, 'keep');

  await assert.rejects(pruneExpiredRenderCheckpoints(path), /must be a real directory/);
  assert.equal(readFileSync(path, 'utf8'), 'keep');
});
