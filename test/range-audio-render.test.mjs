import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  createVideoProject,
  renderTimelineAsync,
  renderTimelineRange,
  renderTimelineRangeAsync,
  resetTimelineFileHistory,
} from '../src/index.mjs';

const cliPath = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));

test('range audio previews preserve inactive sidechain windows across APIs and CLI', {
  timeout: 120_000,
}, async (context) => {
  const browser = [
    process.env.HYPERFRAMES_BROWSER_PATH,
    process.env.CHROME_PATH,
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].find((candidate) => candidate && existsSync(candidate));
  if (!browser) return context.skip('A local Chromium browser is not installed.');
  const root = mkdtempSync(join(tmpdir(), 'aivee-range-audio-'));
  const previousBrowser = process.env.HYPERFRAMES_BROWSER_PATH;
  const previousCache = process.env.HYPERFRAMES_CACHE_DIR;
  process.env.HYPERFRAMES_BROWSER_PATH = browser;
  process.env.HYPERFRAMES_CACHE_DIR = join(root, '.hyperframes-cache');
  try {
    const projectPath = createVideoProject(root, 'range-audio', {
      durationSeconds: 5,
      width: 320,
      height: 180,
      fps: 30,
    });
    const assetsPath = join(projectPath, 'assets');
    mkdirSync(assetsPath, { recursive: true });
    const musicPath = join(assetsPath, 'music.wav');
    const voicePath = join(assetsPath, 'voice.wav');
    const music = runFfmpeg([
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=220:sample_rate=48000:duration=5',
      '-af',
      'volume=0.2',
      '-c:a',
      'pcm_s16le',
      musicPath,
    ]);
    if (music.error?.code === 'ENOENT') return context.skip('FFmpeg is not installed.');
    assert.equal(music.status, 0, music.stderr);
    const voice = runFfmpeg([
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=880:sample_rate=48000:duration=1',
      '-af',
      'volume=1.5',
      '-c:a',
      'pcm_s16le',
      voicePath,
    ]);
    assert.equal(voice.status, 0, voice.stderr);

    const timelinePath = join(projectPath, 'timeline.json');
    const timeline = JSON.parse(readFileSync(timelinePath, 'utf8'));
    const firstAudioOrder = Math.max(-1, ...timeline.tracks.map((track) => track.order)) + 1;
    timeline.assets.push(
      { id: 'music-asset', path: 'assets/music.wav', type: 'audio', durationSeconds: 5 },
      { id: 'voice-asset', path: 'assets/voice.wav', type: 'audio', durationSeconds: 1 },
    );
    timeline.tracks.push(
      {
        id: 'music',
        kind: 'audio',
        order: firstAudioOrder,
        clips: [
          { id: 'music-bed', assetId: 'music-asset', sourceIn: 0, sourceOut: 5, timelineStart: 0, durationSeconds: 5 },
        ],
      },
      {
        id: 'voice',
        kind: 'audio',
        order: firstAudioOrder + 1,
        clips: [
          { id: 'voice-line', assetId: 'voice-asset', sourceIn: 0, sourceOut: 1, timelineStart: 0, durationSeconds: 1 },
        ],
      },
    );
    timeline.audioMix = {
      ducking: [],
      sidechain: [
        {
          sourceTrackId: 'voice',
          targetTrackId: 'music',
          thresholdDb: -30,
          ratio: 8,
          attackSeconds: 0.01,
          releaseSeconds: 0.1,
        },
      ],
    };
    writeFileSync(timelinePath, `${JSON.stringify(timeline, null, 2)}\n`);
    const originalTimelineFile = readFileSync(timelinePath);
    const originalProjectHtml = readFileSync(join(projectPath, 'index.html'));
    const full = await renderTimelineAsync(projectPath, timeline, join(root, 'full.mp4'), 'draft', { format: 'mp4' });
    assert.deepEqual(
      readFileSync(join(projectPath, 'index.html')),
      originalProjectHtml,
      'A full render with temporary sidechain assets must restore the project HTML before cleaning those assets.',
    );
    const fullRms = decodeRms(full.output, 0.2, 0.8);
    const originalHtml = '<!doctype html><html><body>range-render-project-state</body></html>\n';
    const indexPath = join(projectPath, 'index.html');
    writeFileSync(indexPath, originalHtml);
    resetTimelineFileHistory(timelinePath);
    const historyPath = join(projectPath, '.timeline.json.history.json');
    const originalHistory = readFileSync(historyPath);
    const originalMeta = readFileSync(join(projectPath, 'meta.json'));
    const originalAssets = readdirSync(assetsPath).sort();

    const abortController = new AbortController();
    const cancelledOutput = join(root, 'cancelled-range.mp4');
    await assert.rejects(
      renderTimelineRangeAsync(projectPath, timeline, 0, 1, cancelledOutput, 'draft', {
        format: 'mp4',
        signal: abortController.signal,
        onProgress: (event) => {
          if (event.stage === 'sidechain-processing' && event.phase === 'started') abortController.abort();
        },
      }),
    );
    assert.equal(existsSync(cancelledOutput), false);
    assert.deepEqual(readdirSync(assetsPath).sort(), originalAssets, 'Cancellation must clean temporary audio assets.');
    assert.equal(readFileSync(indexPath, 'utf8'), originalHtml);
    assert.deepEqual(readFileSync(historyPath), originalHistory);
    assert.deepEqual(readFileSync(join(projectPath, 'meta.json')), originalMeta);

    const asyncRange = await renderTimelineRangeAsync(
      projectPath,
      timeline,
      0,
      1,
      join(root, 'async-range.mp4'),
      'draft',
      { format: 'mp4' },
    );
    assertActiveRangeDiagnostics(asyncRange);
    assertRmsMatches(fullRms, decodeRms(asyncRange.output, 0.2, 0.8), 'async API');

    const syncRange = renderTimelineRange(projectPath, timeline, 0, 1, join(root, 'sync-range.mp4'), 'draft', {
      format: 'mp4',
    });
    assertActiveRangeDiagnostics(syncRange);
    assertRmsMatches(fullRms, decodeRms(syncRange.output, 0.2, 0.8), 'sync API');

    const rangeTimelinePath = join(root, 'range-timeline.json');
    const renderOptionsPath = join(root, 'render-options.json');
    const cliOutput = join(root, 'cli-range.mp4');
    writeFileSync(rangeTimelinePath, JSON.stringify(timeline));
    writeFileSync(renderOptionsPath, JSON.stringify({ format: 'mp4' }));
    const cli = spawnSync(
      process.execPath,
      [
        cliPath,
        'timeline',
        'render-range',
        projectPath,
        rangeTimelinePath,
        '0',
        '1',
        cliOutput,
        'draft',
        renderOptionsPath,
      ],
      { encoding: 'utf8' },
    );
    assert.equal(cli.status, 0, cli.stderr || cli.stdout);
    const cliResult = JSON.parse(cli.stdout.slice(cli.stdout.lastIndexOf('\n{') + 1));
    assertActiveRangeDiagnostics(cliResult);
    assertRmsMatches(fullRms, decodeRms(cliResult.output, 0.2, 0.8), 'CLI');

    const masteringEvents = [];
    const masteredTimeline = structuredClone(timeline);
    masteredTimeline.audioMastering = { integratedLoudnessLUFS: -20 };
    const masteredRange = await renderTimelineRangeAsync(
      projectPath,
      masteredTimeline,
      0,
      1,
      join(root, 'mastered-range.mp4'),
      'draft',
      { format: 'mp4', onProgress: (event) => masteringEvents.push(`${event.stage}:${event.phase}`) },
    );
    assert.ok(masteredRange.rangeDiagnostics.limitations.includes('mastering-reanalyzed-on-range'));
    assert.ok(masteringEvents.includes('mastering:completed'));
    assert.ok(!masteringEvents.includes('mastering:skipped'));

    const afterRelease = await renderTimelineRangeAsync(
      projectPath,
      timeline,
      4,
      5,
      join(root, 'after-release.mp4'),
      'draft',
      { format: 'mp4' },
    );
    assertSkippedRangeDiagnostics(afterRelease, 'voice');

    const silentTimeline = structuredClone(timeline);
    silentTimeline.audioMastering = { integratedLoudnessLUFS: -16 };
    for (const track of silentTimeline.tracks.filter((item) => item.kind === 'audio')) {
      for (const clip of track.clips) {
        clip.sourceOut = 1;
        clip.durationSeconds = 1;
      }
    }
    const silentRange = await renderTimelineRangeAsync(
      projectPath,
      silentTimeline,
      4,
      5,
      join(root, 'silent-range.mp4'),
      'draft',
      { format: 'mp4' },
    );
    assert.equal(silentRange.rangeDiagnostics.silentAudioWindow, true);
    assert.ok(silentRange.rangeDiagnostics.limitations.includes('mastering-skipped-no-active-audio'));
    assert.equal(silentRange.audioMastering, undefined);
    const audioStreams = spawnSync(
      'ffprobe',
      [
        '-v',
        'error',
        '-select_streams',
        'a',
        '-show_entries',
        'stream=codec_type',
        '-of',
        'csv=p=0',
        silentRange.output,
      ],
      { encoding: 'utf8', windowsHide: true },
    );
    assert.equal(audioStreams.status, 0, audioStreams.stderr);
    assert.equal(audioStreams.stdout.trim(), '', 'A range with no active audio must not invent an audio stream.');
    assert.deepEqual(readFileSync(timelinePath), originalTimelineFile);
    assert.equal(JSON.parse(readFileSync(join(projectPath, 'meta.json'), 'utf8')).durationSeconds, 5);
    assert.equal(readFileSync(indexPath, 'utf8'), originalHtml);
    assert.deepEqual(readFileSync(historyPath), originalHistory);
  } finally {
    if (previousBrowser === undefined) delete process.env.HYPERFRAMES_BROWSER_PATH;
    else process.env.HYPERFRAMES_BROWSER_PATH = previousBrowser;
    if (previousCache === undefined) delete process.env.HYPERFRAMES_CACHE_DIR;
    else process.env.HYPERFRAMES_CACHE_DIR = previousCache;
    rmSync(root, { recursive: true, force: true });
  }
});

function runFfmpeg(args) {
  return spawnSync('ffmpeg', ['-nostdin', '-hide_banner', '-v', 'error', '-y', ...args], {
    encoding: 'utf8',
    windowsHide: true,
  });
}

function decodeRms(path, startSeconds, endSeconds) {
  const decoded = spawnSync(
    'ffmpeg',
    [
      '-nostdin',
      '-hide_banner',
      '-v',
      'error',
      '-ss',
      String(startSeconds),
      '-i',
      path,
      '-t',
      String(endSeconds - startSeconds),
      '-map',
      '0:a:0',
      '-ac',
      '1',
      '-f',
      'f32le',
      '-acodec',
      'pcm_f32le',
      'pipe:1',
    ],
    { encoding: null, windowsHide: true },
  );
  assert.equal(decoded.status, 0, decoded.stderr?.toString());
  const samples = new Float32Array(
    decoded.stdout.buffer,
    decoded.stdout.byteOffset,
    Math.floor(decoded.stdout.byteLength / 4),
  );
  assert.ok(samples.length > 20_000, `Expected decoded PCM samples, got ${samples.length}`);
  return Math.sqrt(samples.reduce((sum, sample) => sum + sample ** 2, 0) / samples.length);
}

function assertActiveRangeDiagnostics(result) {
  assert.equal(result.rangeDiagnostics.status, 'approximate');
  assert.ok(result.rangeDiagnostics.limitations.includes('sidechain-compressor-context-is-range-local'));
  assert.equal(result.rangeDiagnostics.skippedRuleCount, 0);
}

function assertSkippedRangeDiagnostics(result, sourceTrackId) {
  assert.equal(result.rangeDiagnostics.status, 'approximate');
  assert.ok(result.rangeDiagnostics.limitations.includes('inactive-audio-mix-rules-omitted'));
  assert.equal(result.rangeDiagnostics.skippedRuleCount, 1);
  assert.equal(result.rangeDiagnostics.skippedRules[0].sourceTrackId, sourceTrackId);
  assert.equal(result.rangeDiagnostics.skippedRules[0].inactive[0].reason, 'no-enabled-clips-in-range');
}

function assertRmsMatches(expected, actual, label) {
  const relativeDifference = Math.abs(actual - expected) / expected;
  assert.ok(
    relativeDifference <= 0.03,
    `${label} PCM RMS differs by ${(relativeDifference * 100).toFixed(2)}% (full=${expected}, range=${actual})`,
  );
}
