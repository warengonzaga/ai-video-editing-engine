import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { registerMediaAsset } from '../src/project/assets.mjs';
import { createVideoProject } from '../src/project/create.mjs';
import { createProjectTimeline } from '../src/timeline/project.mjs';
import { renderTimelineAsync } from '../src/timeline/render.mjs';

test('MP4 incremental requests use continuous audio rendering with exact decoded parity at both project clocks', {
  timeout: 300_000,
}, async (context) => {
  const root = mkdtempSync(join(tmpdir(), 'aivee-mp4-fallback-'));
  context.after(() => rmSync(root, { recursive: true, force: true }));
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
  const previousBrowser = process.env.HYPERFRAMES_BROWSER_PATH;
  const previousCache = process.env.HYPERFRAMES_CACHE_DIR;
  process.env.HYPERFRAMES_BROWSER_PATH = browser;
  process.env.HYPERFRAMES_CACHE_DIR = join(root, '.hyperframes-cache');
  context.after(() => {
    if (previousBrowser === undefined) delete process.env.HYPERFRAMES_BROWSER_PATH;
    else process.env.HYPERFRAMES_BROWSER_PATH = previousBrowser;
    if (previousCache === undefined) delete process.env.HYPERFRAMES_CACHE_DIR;
    else process.env.HYPERFRAMES_CACHE_DIR = previousCache;
  });
  const voicePath = join(root, 'voice.wav');
  const sfxPath = join(root, 'sfx.wav');
  writeTone(voicePath, 440);
  writeTone(sfxPath, 880);

  for (const { name, fps, durationSeconds, expectedFrames } of [
    { name: '30fps', fps: 30, durationSeconds: 1, expectedFrames: 30 },
    { name: '30000/1001fps', fps: '30000/1001', durationSeconds: (30 * 1001) / 30000, expectedFrames: 30 },
  ]) {
    await context.test(name, async () => {
      const outputLabel = name.replaceAll('/', '-');
      const project = createVideoProject(root, `mp4-fallback-${outputLabel.toLowerCase()}`, {
        width: 320,
        height: 180,
        fps,
        durationSeconds,
      });
      registerMediaAsset(project, voicePath, { id: 'voice' });
      registerMediaAsset(project, sfxPath, { id: 'sfx' });
      const timeline = createProjectTimeline(project);
      timeline.tracks[2].clips.push({
        id: 'transition-title',
        text: 'Transition timing',
        timelineStart: 0,
        durationSeconds: 0.5,
        x: 0.1,
        y: 0.35,
        width: 0.8,
        height: 0.3,
        fontFamily: 'DejaVu Sans',
        fontSize: 16,
        color: '#ffffff',
        transitionIn: { schemaVersion: 1, type: 'fade', durationSeconds: 0.25 },
      });
      timeline.tracks[1].clips.push({
        id: 'narration',
        assetId: 'voice',
        sourceIn: 0,
        sourceOut: durationSeconds,
        timelineStart: 0,
        durationSeconds,
      });
      timeline.tracks.push({
        id: 'sfx',
        kind: 'audio',
        order: 3,
        clips: [
          {
            id: 'cue',
            assetId: 'sfx',
            sourceIn: 0,
            sourceOut: durationSeconds / 2,
            timelineStart: durationSeconds / 2,
            durationSeconds: durationSeconds / 2,
            volume: 0.5,
          },
        ],
      });
      timeline.audioMix = {
        sidechain: [
          {
            sourceTrackId: 'audio-main',
            targetTrackId: 'sfx',
            thresholdDb: -30,
            ratio: 8,
            attackSeconds: 0.01,
            releaseSeconds: 0.1,
          },
        ],
      };
      timeline.audioMastering = {
        integratedLoudnessLUFS: -16,
        truePeakDBTP: -1.5,
        loudnessRangeLU: 11,
      };
      writeFileSync(join(project, 'timeline.json'), `${JSON.stringify(timeline, null, 2)}\n`);

      const continuousPath = join(root, `${outputLabel}-continuous.mp4`);
      const requestedPath = join(root, `${outputLabel}-incremental-request.mp4`);
      const continuous = await renderTimelineAsync(project, timeline, continuousPath, 'draft', {
        format: 'mp4',
        workers: 1,
      });
      const requested = await renderTimelineAsync(project, timeline, requestedPath, 'draft', {
        format: 'mp4',
        workers: 1,
        incremental: 'auto',
      });

      assert.equal(requested.incremental?.mode, 'continuous');
      assert.equal(requested.incremental.reason, 'unsupported-profile');
      assert.equal(continuous.frameRate, requested.frameRate);
      assertFrameTiming(requestedPath, expectedFrames, fps);
      assert.deepEqual(
        decode(continuousPath, ['-map', '0:v:0', '-pix_fmt', 'rgba', '-f', 'rawvideo']),
        decode(requestedPath, ['-map', '0:v:0', '-pix_fmt', 'rgba', '-f', 'rawvideo']),
      );
      const decodedVideo = decode(requestedPath, ['-map', '0:v:0', '-pix_fmt', 'rgba', '-f', 'rawvideo']);
      assert.equal(decodedVideo.length / (320 * 180 * 4), expectedFrames);
      assert.deepEqual(
        decode(continuousPath, ['-map', '0:a:0', '-ar', '48000', '-ac', '2', '-f', 's16le']),
        decode(requestedPath, ['-map', '0:a:0', '-ar', '48000', '-ac', '2', '-f', 's16le']),
      );
      const audioSamples = decode(requestedPath, ['-map', '0:a:0', '-ar', '48000', '-ac', '2', '-f', 's16le']);
      assert.ok(audioSamples.length > 0);
      assert.equal(audioSamples.length % 4, 0, 'decoded stereo PCM must contain complete sample frames');
      assert.ok(
        Math.abs(audioSamples.length / 4 - Math.round(durationSeconds * 48_000)) <= 1024,
        'decoded AAC may include at most one packet of padding',
      );
      const streams = probeStreams(requestedPath);
      const audioStream = streams.find((stream) => stream.codec_type === 'audio');
      assert.ok(audioStream, 'MP4 must retain its audio stream');
      assert.ok(Math.abs(Number(audioStream.start_time)) <= 1 / 48_000, 'audio must start at the project origin');
      assert.ok(Math.abs(Number(audioStream.duration) - durationSeconds) <= 1 / 48_000);
    });
  }
});

function writeTone(path, frequency) {
  const result = spawnSync(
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
      `sine=frequency=${frequency}:sample_rate=48000:duration=2`,
      '-c:a',
      'pcm_s16le',
      path,
    ],
    { encoding: 'utf8', windowsHide: true },
  );
  assert.equal(result.status, 0, result.stderr || result.error?.message);
}

function decode(path, args) {
  const result = spawnSync('ffmpeg', ['-nostdin', '-hide_banner', '-v', 'error', '-i', path, ...args, 'pipe:1'], {
    encoding: null,
    windowsHide: true,
    maxBuffer: 128 * 1024 * 1024,
  });
  assert.equal(result.status, 0, result.stderr?.toString() || result.error?.message);
  return result.stdout;
}

function assertFrameTiming(path, expectedFrames, fps) {
  const result = spawnSync(
    'ffprobe',
    ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'frame=best_effort_timestamp_time', '-of', 'json', path],
    { encoding: 'utf8', windowsHide: true },
  );
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  const frames = JSON.parse(result.stdout).frames.map((frame) => Number(frame.best_effort_timestamp_time));
  assert.equal(frames.length, expectedFrames);
  assert.ok(Math.abs(frames[0]) < 1e-6, 'the first video frame must start at time zero');
  const frameDuration = typeof fps === 'number' ? 1 / fps : 1001 / 30_000;
  for (let index = 1; index < frames.length; index++) {
    assert.ok(frames[index] > frames[index - 1], `frame ${index} timestamp must advance`);
    assert.ok(Math.abs(frames[index] - frames[index - 1] - frameDuration) < 1e-6);
  }
}

function probeStreams(path) {
  const result = spawnSync(
    'ffprobe',
    ['-v', 'error', '-show_entries', 'stream=codec_type,start_time,duration', '-of', 'json', path],
    { encoding: 'utf8', windowsHide: true },
  );
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  return JSON.parse(result.stdout).streams;
}
